type Timestamp = string | number;
export interface Track {
	title: string;
	startedAt: Timestamp;
	endedAt?: Timestamp;
}
export type Translate = (key: string) => string;

export function startTrack(
	tracks: Track[],
	startedAt: Timestamp,
	title: string,
): Track[] {
	const last = tracks[tracks.length - 1];
	if (last && last.endedAt === undefined) return tracks;
	return [...tracks, { startedAt, title }];
}

export function stopTrack(tracks: Track[], endedAt: Timestamp): Track[] {
	const last = tracks[tracks.length - 1];
	if (!last || last.endedAt !== undefined) return tracks;
	return [...tracks.slice(0, -1), { ...last, endedAt }];
}

export function totalMs(tracks: Track[], now: Timestamp): number {
	return tracks.reduce((sum, track) => {
		const start = new Date(track.startedAt).getTime();
		const end = new Date(track.endedAt ?? now).getTime();
		return sum + Math.max(0, end - start);
	}, 0);
}

function localDateTime(timestamp: Timestamp) {
	const date = new Date(timestamp);
	const pad = (n: number) => String(n).padStart(2, "0");
	const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
	return { day, time: `${pad(date.getHours())}:${pad(date.getMinutes())}` };
}

export function formatTrackRange(
	startedAt: Timestamp,
	endedAt?: Timestamp,
): string {
	const start = localDateTime(startedAt);
	const left = `${start.day} ${start.time}`;
	if (endedAt === undefined) return left;
	const end = localDateTime(endedAt);
	const right = start.day === end.day ? end.time : `${end.day} ${end.time}`;
	return `${left} → ${right}`;
}

export function exportTracks(tracks: Track[]): string {
	return JSON.stringify(tracks, null, 2);
}

export function duration(ms: number, tr: Translate = (value) => value): string {
	let seconds = Math.max(0, Math.floor(ms / 1000));
	const parts: string[] = [];
	for (const [size, label] of [
		[86400, "д"],
		[3600, "ч"],
		[60, "м"],
	] as const) {
		const count = Math.floor(seconds / size);
		if (count) parts.push(`${count} ${tr(label)}`);
		seconds %= size;
	}
	if (seconds || !parts.length) parts.push(`${seconds} ${tr("с")}`);
	return parts.join(" ");
}

export interface Wait {
	start: number;
	end?: number;
}
export interface MessagePart {
	type: string;
	name?: string;
	time?: { ran?: number; completed?: number };
}
export function questionWaits(content: readonly MessagePart[] = []): Wait[] {
	return content.flatMap((part) => {
		if (
			part.type !== "tool" ||
			(part.name !== "ask" && part.name !== "question") ||
			part.time?.ran === undefined
		)
			return [];
		return [{ start: part.time.ran, end: part.time.completed }];
	});
}

export function activeMs(
	start: number,
	end: number,
	waits: readonly Wait[] = [],
): number {
	let cursor = start;
	let active = 0;
	for (const wait of [...waits].sort((a, b) => a.start - b.start)) {
		if (wait.start >= end) break;
		active += Math.max(0, wait.start - cursor);
		cursor = Math.max(cursor, Math.min(end, wait.end ?? end));
	}
	return active + Math.max(0, end - cursor);
}

/** One finished run: from the first message to the idle marker after it. */
export interface Run {
	id: string;
	startedAt: number;
	endedAt: number;
	waits: Wait[];
	prompt?: string;
	background?: boolean;
}
/** A session's finished runs and the one still going, when `start` is set. */
export interface Runs {
	completed: Run[];
	waits: Wait[];
	start?: number;
	total: number;
}
export function runsSince(
	runs: Runs,
	cutoff: number,
	removed: ReadonlySet<string> = new Set(),
): Runs {
	if (!cutoff && !removed.size) return runs;
	const completed = runs.completed
		.filter((r) => !removed.has(r.id) && (!cutoff || r.endedAt > cutoff))
		.map((r) => ({ ...r, startedAt: Math.max(r.startedAt, cutoff) }));
	return {
		waits: runs.waits,
		completed,
		start: runs.start === undefined ? undefined : Math.max(runs.start, cutoff),
		total: completed.reduce(
			(sum, r) => sum + activeMs(r.startedAt, r.endedAt, r.waits),
			0,
		),
	};
}

export interface HistoryEntry {
	id: string;
	interval: string;
	elapsed: number;
	title: string;
}
export interface HistoryDay {
	date: string;
	title: string;
	total: number;
	entries: HistoryEntry[];
}
export function historyDays(
	rows: readonly Run[],
	offset: (at: number) => number,
	tr: Translate,
): HistoryDay[] {
	const groups = new Map<string, HistoryDay>();
	const local = (at: number) => new Date(at + offset(at) * 1000);
	for (const row of rows) {
		const a = local(row.startedAt),
			start = a.toISOString(),
			end = local(row.endedAt).toISOString();
		const date = start.slice(0, 10);
		let day = groups.get(date);
		if (!day) {
			day = {
				date,
				title: `${date} (${tr(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][a.getUTCDay()])})`,
				total: 0,
				entries: [],
			};
			groups.set(date, day);
		}
		const elapsed = activeMs(row.startedAt, row.endedAt, row.waits);
		const finish = end.startsWith(date)
			? end.slice(11, 16)
			: end.slice(0, 16).replace("T", " ");
		day.total += elapsed;
		day.entries.push({
			id: row.id,
			interval: `${start.slice(11, 16)} → ${finish}`,
			elapsed,
			title: row.prompt || tr(row.background ? "backgroundRun" : "untitledRun"),
		});
	}
	return [...groups.values()].reverse();
}
