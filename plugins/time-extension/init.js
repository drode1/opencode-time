const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const {
	historyDays,
	duration,
	runsSince,
	activeMs,
	questionWaits,
} = require("./tracks");

module.exports = plugin.defineWindow((ctx) => {
	const i18n = ctx.GetService("I18n");
	const tr = (key) => i18n.T(key);
	const dialogs = ctx.GetService("Dialog");
	const sessions = ctx.GetService("Sessions");
	const server = ctx.GetService("Server");
	const system = ctx.GetService("System");
	const cutoffs = ctx.GetService("Store").Value("cutoffs", {});
	const markersStore = ctx.GetService("Store").Value("markers", {});
	const markerTypes = "user,assistant,compaction,synthetic,idle";
	const sessionKey = (session) =>
		JSON.stringify([session.serverId, session.id]);

	const histories = new Map();
	const expanded = new Map();
	function history(session) {
		const key = sessionKey(session);
		// A question and its answer can both arrive while the session stays busy.
		const version = JSON.stringify([session.status, session.messagesVersion]);
		let state = histories.get(key);
		if (!state || (state.version !== version && !state.loading)) {
			state = { ...state, version, loading: true, error: false };
			histories.set(key, state);
			load(session, state.markers ?? markersStore.Get()[key])
				.then(
					({ markers, runs }) => {
						state.markers = markers;
						markersStore.Set({
							...markersStore.Get(),
							[key]: markers,
						});
						state.source = runs;
						state.runs = undefined;
						state.groupedRuns = undefined;
						state.days = undefined;
					},
					() => {
						state.error = true;
					},
				)
				.finally(() => {
					state.loading = false;
					pill.Refresh();
					dialog.Refresh();
				});
		}
		const saved = cutoffs.Get()[key] ?? 0;
		const cutoff = JSON.stringify(saved);
		if (state.source && (!state.runs || cutoff !== state.cutoff)) {
			state.runs = runsSince(
				state.source,
				saved.since ?? saved,
				new Set(saved.removed || []),
			);
			state.cutoff = cutoff;
		}
		return state;
	}
	// Messages older than a finished run no longer change, so a reload stops
	// at the newest cached idle marker and keeps everything before it.
	function pushMarker(markers, message) {
		const { type, id, time, text, content } = message;
		if (time?.created == null) return markers;
		const waits =
			type === "user" || type === "assistant" ? questionWaits(content) : [];
		return markers.concat({
			type,
			id: type === "idle" ? id : undefined,
			at: time.created,
			text:
				type === "user"
					? text?.trimStart().slice(0, 101).split("\n", 1)[0]?.trim()
					: undefined,
			waits,
		});
	}
	async function load(session, known = []) {
		const anchors = new Map(known.flatMap((m, i) => (m.id ? [[m.id, i]] : [])));
		let anchor;
		const scope = { server: session.serverId, directory: session.directory };
		const base = `/api/session/${server.EncodeUri(session.id)}/message?limit=100&types=${markerTypes}`;
		let markers = [];
		let cursor;
		const seen = new Set();
		do {
			const page = await server.RequestAsync(
				"GET",
				base + (cursor ? `&cursor=${server.EncodeUri(cursor)}` : "&order=desc"),
				undefined,
				scope,
			);
			if (!page.ok || !Array.isArray(page.json?.data))
				throw Error("Session history unavailable");
			const data = page.json.data;
			for (let i = 0; i < data.length; i++) {
				const message = data[i];
				if (message.type === "idle") anchor = anchors.get(message.id);
				if (anchor !== undefined) {
					markers = markers.concat(known.slice(anchor));
					break;
				}
				if (
					message.type === "user" ||
					message.type === "assistant" ||
					message.type === "compaction" ||
					message.type === "synthetic" ||
					message.type === "idle"
				)
					markers = pushMarker(markers, message);
			}
			cursor = page.json.cursor?.next;
			if (cursor && seen.has(cursor)) throw Error("Repeated history cursor");
			if (cursor) seen.add(cursor);
		} while (cursor && anchor === undefined);
		const completed = [];
		let start;
		let waits = [];
		let prompt;
		let hasUser = false;
		let hasSynthetic = false;
		for (const m of [...markers].reverse()) {
			if (m.type === "synthetic") {
				hasSynthetic = true;
			} else if (m.type !== "idle") {
				start ??= m.at;
				waits.push(...m.waits);
				if (m.type === "user") {
					hasUser = true;
					prompt ??= m.text;
				}
			} else {
				if (start !== undefined)
					completed.push({
						id: m.id || `${start}:${m.at}`,
						startedAt: start,
						endedAt: Math.max(start, m.at),
						waits,
						prompt: prompt?.length > 100 ? `${prompt.slice(0, 99)}…` : prompt,
						background: hasSynthetic && !hasUser,
					});
				start = undefined;
				waits = [];
				prompt = undefined;
				hasUser = false;
				hasSynthetic = false;
			}
		}
		const total = completed.reduce(
			(sum, r) => sum + activeMs(r.startedAt, r.endedAt, r.waits),
			0,
		);
		return { markers, runs: { completed, waits, start, total } };
	}
	const open = ({ sessionId }) => {
		const session = sessions.Get(sessionId);
		if (session) histories.delete(sessionKey(session));
		expanded.clear();
		dialogs.Open("history", { sessionId });
	};
	const pill = ctx.AddComposerPill({
		id: "time",
		show: ({ sessionId }) => {
			const session = sessions.Get(sessionId);
			const runs = session && history(session).runs;
			const live =
				runs &&
				(session.busy || session.status === "waiting-question") &&
				runs.start !== undefined
					? activeMs(runs.start, system.Now(), runs.waits)
					: 0;
			return {
				icon: "session-clock",
				label: runs
					? runs.total + live < 1000
						? `0 ${tr("ч")}`
						: duration(runs.total + live, tr)
					: "—",
				title: tr("title"),
			};
		},
		run: open,
	});
	ctx.AddCommand({
		id: "open",
		title: tr("open"),
		slash: { name: "time" },
		requiresSession: true,
		run: () => {
			const session = sessions.Routed();
			if (session) open({ sessionId: session.id });
		},
	});
	const ink = { color: "text-strong", weight: "regular", size: 14 };
	function cross(view, label, action, destructive = true) {
		return ui.iconButton({
			icon: "close",
			label,
			help: label,
			size: "small",
			variant: "ghost",
			color: destructive ? "status-danger" : "icon-strong",
			onPress: view.Handler(action),
		});
	}
	async function remove(session, day, entry) {
		const key = sessionKey(session);
		const action = entry ? "deleteEntry" : day ? "deleteDay" : "clearAll";
		const body = entry
			? `${day.title} · ${entry.interval} · ${duration(entry.elapsed, tr)}`
			: day
				? `${day.title} · ${duration(day.total, tr)}`
				: tr("clearBody");
		if (
			!(await dialogs.ConfirmAsync({
				title: tr(action),
				body,
				destructive: true,
				confirmLabel: tr("delete"),
				cancelLabel: tr("cancel"),
			}))
		)
			return;
		const values = cutoffs.Get();
		if (!day) {
			cutoffs.Set({ ...values, [key]: system.Now() });
			expanded.clear();
		} else {
			const current = values[key] ?? 0;
			const removed = new Set(current.removed || []);
			for (const item of entry ? [entry] : day.entries) removed.add(item.id);
			cutoffs.Set({
				...values,
				[key]: { since: current.since ?? current, removed: [...removed] },
			});
		}
		pill.Refresh();
		dialog.Refresh();
	}
	function renderRows(view, session, state) {
		if (
			state.groupedRuns !== state.runs ||
			state.language !== tr("backgroundRun")
		) {
			state.days = historyDays(
				state.runs.completed,
				(at) => system.UtcOffset(at),
				tr,
			);
			state.groupedRuns = state.runs;
			state.language = tr("backgroundRun");
		}
		const days = state.days;
		const rows = [];
		for (const [index, day] of days.entries()) {
			const visible = expanded.get(day.date) ?? days.length === 1;
			rows.push({ day, index, visible });
			if (visible)
				for (const [i, entry] of day.entries.entries())
					rows.push({ day, index: i, entry });
		}
		return ui.virtualList({
			w: "full",
			grow: 1,
			minH: 0,
			shrink: true,
			scrollY: true,
			count: rows.length,
			gap: 6,
			estimatedRowHeight: 40,
			version: ++revision,
			rowKey: (i) => rows[i].entry?.id ?? rows[i].day.date,
			renderRow: (i) => {
				const { day, index, visible, entry } = rows[i];
				const base = {
					w: "full",
					radius: 8,
					border: "border-weak",
					align: "center",
					gap: 8,
					pl: 10,
					pr: 4,
					py: 6,
					shrink: false,
				};
				if (entry)
					return ui.row(
						{ ...base, fill: index % 2 ? "surface-2" : "surface-1" },
						[
							ui.text(entry.interval, { ...ink, w: 103, wrap: true }),
							ui.text(duration(entry.elapsed, tr), {
								...ink,
								w: 78,
								wrap: true,
							}),
							ui.text(entry.title, {
								...ink,
								grow: 1,
								shrink: true,
								minW: 0,
								wrap: true,
							}),
							cross(view, `${tr("deleteEntry")} ${entry.interval}`, () =>
								remove(session, day, entry),
							),
						],
					);
				return ui.row(
					{ ...base, fill: index % 2 ? "surface-2" : "surface-3" },
					[
						ui.row(
							{
								grow: 1,
								shrink: true,
								minW: 0,
								align: "center",
								gap: 8,
								focusable: true,
								role: "button",
								label: day.title,
								onPress: view.Handler(() => {
									expanded.set(day.date, !visible);
									dialog.Refresh();
								}),
							},
							[
								ui.icon(visible ? "chevron-down" : "chevron-right", {
									size: 16,
									color: "icon-strong",
								}),
								ui.text(day.title, { ...ink, weight: "semibold", grow: 1 }),
								ui.text(duration(day.total, tr), ink),
							],
						),
						cross(view, `${tr("deleteDay")} ${day.title}`, () =>
							remove(session, day),
						),
					],
				);
			},
		});
	}
	let revision = 0;
	const dialog = ctx.AddDialog({
		id: "history",
		title: tr("title"),
		size: "large",
		radius: 11,
		render: (view, props) => {
			const session = sessions.Get(props.data.sessionId);
			const state = session && history(session);
			const loading = state && !state.error && !state.runs;
			const available = state && !state.error && state.runs;
			const message = !state
				? "missing"
				: state.error
					? "error"
					: loading
						? "loading"
						: "empty";
			return ui.col(
				{ w: "full", h: "full", shrink: true, minH: 0, px: 12, gap: 8, py: 12 },
				[
					ui.row({ align: "center", shrink: false, gap: 8, pl: 4, pr: 4 }, [
						ui.icon("session-clock", { size: 17, color: "icon-strong" }),
						ui.text(tr("title"), {
							...ink,
							size: 17,
							weight: "semibold",
							role: "heading",
							grow: 1,
						}),
						cross(view, tr("close"), () => dialogs.Close(), false),
					]),
					available?.completed.length
						? renderRows(view, session, state)
						: ui.row(
								{
									align: "center",
									minH: 64,
									grow: 1,
									justify: "center",
									gap: 8,
								},
								[
									loading && ui.loader({ w: 16, h: 16 }),
									ui.text(tr(message), ink),
								],
							),
					ui.row({ justify: "end", shrink: false, pr: 4 }, [
						ui.button({
							text: tr("clear"),
							variant: "danger",
							h: 31,
							disabled:
								!available ||
								(!available.completed.length && available.start === undefined),
							onPress: view.Handler(() => remove(session)),
						}),
					]),
				],
			);
		},
	});
	let ticker;
	function refresh() {
		if (sessions.Routed()?.busy) {
			if (ticker === undefined)
				ticker = setInterval(() => pill.Refresh(), 1000);
		} else if (ticker !== undefined) {
			clearInterval(ticker);
			ticker = undefined;
		}
		pill.Refresh();
		dialog.Refresh();
	}
	cutoffs.Changed.Connect(refresh);
	sessions.Changed.Connect(refresh);
	sessions.RoutedChanged.Connect(refresh);
	refresh();
});
