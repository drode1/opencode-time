const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const {
	historyLines,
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
	const sessionKey = (session) =>
		JSON.stringify([session.serverId, session.id]);
	const trackHeight = 19;
	const histories = new Map();
	function history(session) {
		const key = sessionKey(session);
		// A question and its answer can both arrive while the session stays busy.
		const version = JSON.stringify([session.status, session.messagesVersion]);
		let state = histories.get(key);
		if (!state || (state.version !== version && !state.loading)) {
			state = { ...state, version, loading: true, error: false };
			histories.set(key, state);
			load(session)
				.then(
					(runs) => {
						state.source = runs;
						state.runs = undefined;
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
		const cutoff = cutoffs.Get()[key] ?? 0;
		if (state.source && (!state.runs || cutoff !== state.cutoff)) {
			state.runs = runsSince(state.source, cutoff);
			state.cutoff = cutoff;
		}
		return state;
	}
	async function load(session) {
		const scope = { server: session.serverId, directory: session.directory };
		const path = `/api/session/${server.EncodeUri(session.id)}/message?limit=100`;
		const markers = [];
		let cursor;
		const seen = new Set();
		do {
			const page = await server.RequestAsync(
				"GET",
				path + (cursor ? `&cursor=${server.EncodeUri(cursor)}` : "&order=desc"),
				undefined,
				scope,
			);
			if (!page.ok || !Array.isArray(page.json?.data))
				throw Error("Session history unavailable");
			for (const m of page.json.data) {
				if (
					["user", "assistant", "compaction", "synthetic", "idle"].includes(
						m.type,
					)
				)
					markers.push({
						type: m.type,
						at: m.time.created,
						text: m.type === "user" ? m.text : undefined,
						waits: questionWaits(m.content),
					});
			}
			cursor = page.json.cursor?.next;
			if (cursor && seen.has(cursor)) throw Error("Repeated history cursor");
			seen.add(cursor);
		} while (cursor);
		const completed = [];
		let start;
		let waits = [];
		let prompt;
		let hasUser = false;
		let hasSynthetic = false;
		for (const m of markers.reverse()) {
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
						startedAt: start,
						endedAt: Math.max(start, m.at),
						waits,
						prompt,
						background: hasSynthetic && !hasUser,
					});
				start = undefined;
				waits = [];
				prompt = undefined;
				hasUser = false;
				hasSynthetic = false;
			}
		}
		return {
			completed,
			waits,
			start,
			total: completed.reduce(
				(sum, r) => sum + activeMs(r.startedAt, r.endedAt, r.waits),
				0,
			),
		};
	}
	const open = ({ sessionId }) => {
		const session = sessions.Get(sessionId);
		if (session) histories.delete(sessionKey(session));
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
				label: runs ? `⏱ ${duration(runs.total + live, tr)}` : "⏱ —",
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
	const dialog = ctx.AddDialog({
		id: "history",
		title: tr("title"),
		size: "normal",
		render: (view, props) => {
			const session = sessions.Get(props.data.sessionId);
			const state = session && history(session);
			let lines = [];
			let message = tr("missing");
			let loading = false;
			if (state) {
				if (state.error) message = tr("error");
				else if (!state.runs) {
					message = tr("loading");
					loading = true;
				} else {
					lines = historyLines(
						state.runs.completed,
						(at) => system.UtcOffset(at),
						tr,
					);
					message = tr("empty");
				}
			}
			return ui.col({ w: "full" }, [
				ui.dialogHeader({ title: tr("title") }),
				ui.col(
					{ scrollY: true, maxH: 360, shrink: true, minH: 0, px: 16, py: 8 },
					loading
						? [
								ui.row({ gap: 8, align: "center" }, [
									ui.loader({ w: 16, h: 16 }),
									ui.text(message, { size: 14.52 }),
								]),
							]
						: lines.length
							? lines.map(({ heading, text }, i) =>
									ui.text(text, {
										w: "full",
										mono: true,
										wrap: true,
										shrink: false,
										size: heading ? 15.972 : 14.52,
										role: heading ? "heading" : undefined,
										weight: heading ? "semibold" : "regular",
										lineHeight: heading ? 23 : trackHeight,
										mt: heading && i > 0 ? trackHeight : 0,
									}),
								)
							: [ui.text(message, { size: 14.52 })],
				),
				ui.row({ justify: "end", shrink: false, gap: 8, px: 16, py: 8 }, [
					ui.button({
						text: tr("clear"),
						disabled: !session,
						onPress: view.Handler(() => {
							if (!session) return;
							cutoffs.Set({
								...cutoffs.Get(),
								[sessionKey(session)]: system.Now(),
							});
						}),
					}),
				]),
			]);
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
