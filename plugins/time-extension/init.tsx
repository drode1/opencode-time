import plugin from "@opencode/plugin";
import {
	activeMs,
	duration,
	type HistoryDay,
	type HistoryEntry,
	historyDays,
	type MessagePart,
	questionWaits,
	type Runs,
	runsSince,
	type Wait,
} from "./tracks";

/** What the pill keeps of one message: enough to rebuild the runs. */
interface Marker {
	type: string;
	id?: string;
	at: number;
	text?: string;
	waits: Wait[];
}
/** The part of an OpenCode message that time tracking reads. */
interface HistoryMessage {
	type: string;
	id: string;
	time?: { created?: number };
	text?: string;
	content?: MessagePart[];
}
interface HistoryPage {
	data?: HistoryMessage[];
	cursor?: { next?: string };
}
/** Runs up to `since` are hidden, and so are the runs named in `removed`. */
type Cutoff = number | { since: number; removed?: string[] };
interface HistoryState {
	version: string;
	status?: string;
	requestedAt: number;
	loading: boolean;
	error: boolean;
	markers?: Marker[];
	source?: Runs;
	runs?: Runs;
	cutoff?: string;
	days?: HistoryDay[];
	groupedRuns?: Runs;
	language?: string;
}
type Row = { day: HistoryDay; index: number } & (
	| { visible: boolean; entry?: undefined }
	| { entry: HistoryEntry; visible?: undefined }
);

const since = (cutoff: Cutoff) =>
	typeof cutoff === "number" ? cutoff : cutoff.since;
const removedIds = (cutoff: Cutoff) =>
	(typeof cutoff === "number" ? undefined : cutoff.removed) ?? [];

export default plugin.defineWindow((ctx) => {
	const i18n = ctx.GetService("I18n");
	const tr = (key: string) => i18n.T(key);
	const dialogs = ctx.GetService("Dialog");
	const sessions = ctx.GetService("Sessions");
	const server = ctx.GetService("Server");
	const system = ctx.GetService("System");
	const store = ctx.GetService("Store");
	const cutoffs = store.Value<Record<string, Cutoff>>("cutoffs", {});
	const markersStore = store.Value<Record<string, Marker[]>>("markers", {});
	const markerTypes = "user,assistant,compaction,synthetic,idle";
	const sessionKey = (session: Session) =>
		JSON.stringify([session.serverId, session.id]);

	// A running turn changes with every piece of text, the pill needs far less.
	const RELOAD_MS = 2000;
	// The saved markers only spare a full read: keep the sessions used last.
	const SAVED_SESSIONS = 50;

	const histories = new Map<string, HistoryState>();
	const expanded = new Map<string, boolean>();
	function history(session: Session): HistoryState {
		const key = sessionKey(session);
		// A question and its answer can both arrive while the session stays busy.
		const version = JSON.stringify([session.status, session.messagesVersion]);
		const previous = histories.get(key);
		let state: HistoryState;
		if (
			previous &&
			(previous.version === version ||
				previous.loading ||
				(session.busy &&
					previous.status === session.status &&
					Math.abs(system.Now() - previous.requestedAt) < RELOAD_MS))
		) {
			state = previous;
		} else {
			state = {
				...previous,
				version,
				status: session.status,
				requestedAt: system.Now(),
				loading: true,
				error: false,
			};
			histories.set(key, state);
			load(session, state.markers ?? markersStore.Get()[key])
				.then(
					({ markers, runs }) => {
						state.markers = markers;
						state.source = runs;
						state.runs = undefined;
						state.groupedRuns = undefined;
						state.days = undefined;
						save(key, markers);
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
				since(saved),
				new Set(removedIds(saved)),
			);
			state.cutoff = cutoff;
		}
		return state;
	}
	// A reload reads the unfinished run anew, so only finished ones are saved:
	// the store is then written once a run and not with every step.
	function save(key: string, markers: Marker[]) {
		const newest = markers.findIndex((marker) => marker.type === "idle");
		if (newest < 0) return;
		const { [key]: _, ...others } = markersStore.Get();
		markersStore.Set(
			Object.fromEntries([
				...Object.entries(others).slice(1 - SAVED_SESSIONS),
				[key, markers.slice(newest)],
			]),
		);
	}
	function toMarker(message: HistoryMessage): Marker | undefined {
		const { type, id, time, text, content } = message;
		if (time?.created == null) return;
		const waits =
			type === "user" || type === "assistant" ? questionWaits(content) : [];
		return {
			type,
			id: type === "idle" ? id : undefined,
			at: time.created,
			text:
				type === "user"
					? text?.trimStart().slice(0, 101).split("\n", 1)[0]?.trim()
					: undefined,
			waits,
		};
	}
	// Messages older than a finished run no longer change, so a reload stops
	// at the newest cached idle marker and keeps everything before it.
	async function load(session: Session, known: Marker[] = []) {
		const anchors = new Map<string, number>();
		for (const [i, marker] of known.entries())
			if (marker.id) anchors.set(marker.id, i);
		let anchor: number | undefined;
		const scope = { server: session.serverId, directory: session.directory };
		// A reload usually needs a few messages, and each brings its full content.
		const pageSize = () => (cursor || !known.length ? 100 : 20);
		const base = `/api/session/${server.EncodeUri(session.id)}/message?types=${markerTypes}`;
		let markers: Marker[] = [];
		let cursor: string | undefined;
		const seen = new Set<string>();
		do {
			const page: ServerResponse<HistoryPage> = await server.RequestAsync(
				"GET",
				`${base}&limit=${pageSize()}${cursor ? `&cursor=${server.EncodeUri(cursor)}` : "&order=desc"}`,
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
				) {
					const marker = toMarker(message);
					if (marker) markers.push(marker);
				}
			}
			cursor = page.json.cursor?.next;
			if (cursor && seen.has(cursor)) throw Error("Repeated history cursor");
			if (cursor) seen.add(cursor);
		} while (cursor && anchor === undefined);
		const completed: Runs["completed"] = [];
		let start: number | undefined;
		let waits: Wait[] = [];
		let prompt: string | undefined;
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
						prompt:
							prompt && prompt.length > 100
								? `${prompt.slice(0, 99)}…`
								: prompt,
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
	const open = ({ sessionId }: { sessionId: string }) => {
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
	const ink = { color: "text-strong", weight: "regular", size: 14 } as const;
	function cross(
		view: View,
		label: string,
		action: () => void,
		destructive = true,
	) {
		return (
			<iconButton
				icon="close"
				label={label}
				help={label}
				size="small"
				variant="ghost"
				color={destructive ? "status-danger" : "icon-strong"}
				onPress={view.Handler(action)}
			/>
		);
	}
	async function remove(
		session: Session,
		day?: HistoryDay,
		entry?: HistoryEntry,
	) {
		const key = sessionKey(session);
		const action = entry ? "deleteEntry" : day ? "deleteDay" : "clearAll";
		const body = !day
			? tr("clearBody")
			: entry
				? `${day.title} · ${entry.interval} · ${duration(entry.elapsed, tr)}`
				: `${day.title} · ${duration(day.total, tr)}`;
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
			const removed = new Set(removedIds(current));
			for (const item of entry ? [entry] : day.entries) removed.add(item.id);
			cutoffs.Set({
				...values,
				[key]: { since: since(current), removed: [...removed] },
			});
		}
		pill.Refresh();
		dialog.Refresh();
	}
	function renderRows(
		view: View,
		session: Session,
		state: HistoryState,
		runs: Runs,
	) {
		if (
			!state.days ||
			state.groupedRuns !== runs ||
			state.language !== tr("backgroundRun")
		) {
			state.days = historyDays(
				runs.completed,
				(at) => system.UtcOffset(at),
				tr,
			);
			state.groupedRuns = runs;
			state.language = tr("backgroundRun");
		}
		const days = state.days;
		const rows: Row[] = [];
		for (const [index, day] of days.entries()) {
			const visible = expanded.get(day.date) ?? days.length === 1;
			rows.push({ day, index, visible });
			if (visible)
				for (const [i, entry] of day.entries.entries())
					rows.push({ day, index: i, entry });
		}
		return (
			<virtualList
				w="full"
				grow={1}
				minH={0}
				shrink
				scrollY
				count={rows.length}
				gap={6}
				estimatedRowHeight={40}
				version={++revision}
				rowKey={(i) => rows[i].entry?.id ?? rows[i].day.date}
				renderRow={(i) => {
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
					} as const;
					if (entry)
						return (
							<row {...base} fill={index % 2 ? "surface-2" : "surface-1"}>
								<text {...ink} w={103} wrap>
									{entry.interval}
								</text>
								<text {...ink} w={78} wrap>
									{duration(entry.elapsed, tr)}
								</text>
								<text {...ink} grow={1} shrink minW={0} wrap>
									{entry.title}
								</text>
								{cross(view, `${tr("deleteEntry")} ${entry.interval}`, () =>
									remove(session, day, entry),
								)}
							</row>
						);
					return (
						<row {...base} fill={index % 2 ? "surface-2" : "surface-3"}>
							<row
								grow={1}
								shrink
								minW={0}
								align="center"
								gap={8}
								focusable
								role="button"
								label={day.title}
								onPress={view.Handler(() => {
									expanded.set(day.date, !visible);
									dialog.Refresh();
								})}
							>
								<icon size={16} color="icon-strong">
									{visible ? "chevron-down" : "chevron-right"}
								</icon>
								<text {...ink} weight="semibold" grow={1}>
									{day.title}
								</text>
								<text {...ink}>{duration(day.total, tr)}</text>
							</row>
							{cross(view, `${tr("deleteDay")} ${day.title}`, () =>
								remove(session, day),
							)}
						</row>
					);
				}}
			/>
		);
	}
	let revision = 0;
	const dialog = ctx.AddDialog<{ sessionId: string }>({
		id: "history",
		title: tr("title"),
		size: "large",
		radius: 11,
		render: (view, props) => {
			const session = props.data && sessions.Get(props.data.sessionId);
			const state = session && history(session);
			const loading = state && !state.error && !state.runs;
			const available = state && !state.error ? state.runs : undefined;
			const message = !state
				? "missing"
				: state.error
					? "error"
					: loading
						? "loading"
						: "empty";
			return (
				<col w="full" h="full" shrink minH={0} px={12} gap={8} py={12}>
					<row align="center" shrink={false} gap={8} pl={4} pr={4}>
						<icon size={17} color="icon-strong">
							session-clock
						</icon>
						<text {...ink} size={17} weight="semibold" role="heading" grow={1}>
							{tr("title")}
						</text>
						{cross(view, tr("close"), () => dialogs.Close(), false)}
					</row>
					{session && state && available?.completed.length ? (
						renderRows(view, session, state, available)
					) : (
						<row align="center" minH={64} grow={1} justify="center" gap={8}>
							{loading && <loader w={16} h={16} />}
							<text {...ink}>{tr(message)}</text>
						</row>
					)}
					<row justify="end" shrink={false} pr={4}>
						<button
							text={tr("clear")}
							variant="danger"
							h={31}
							disabled={
								!available ||
								(!available.completed.length && available.start === undefined)
							}
							onPress={view.Handler(() => session && remove(session))}
						/>
					</row>
				</col>
			);
		},
	});
	let ticker: ReturnType<typeof setInterval> | undefined;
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
