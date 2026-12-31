import type { Track } from "./types.js";

function formatDuration(ms: number): string {
	const totalSeconds = Math.floor(ms / 1000);
	const pad = (value: number) => String(value).padStart(2, "0");
	const hours = Math.floor(totalSeconds / 3600);
	const rest = `${pad(Math.floor((totalSeconds % 3600) / 60))}:${pad(totalSeconds % 60)}`;
	return hours > 0 ? `${pad(hours)}:${rest}` : rest;
}

function dateTimeFormat(): Intl.DateTimeFormat {
	return new Intl.DateTimeFormat("sv-SE", {
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	});
}

function trackLines(
	track: Track,
	dateTime: Intl.DateTimeFormat,
	ref?: number,
): string[] {
	const { id, title, links, startedAt, endedAt, durationMs } = track;
	const open = endedAt === undefined;
	const duration = formatDuration(durationMs);
	const start = dateTime.format(new Date(startedAt));
	const range = open
		? start
		: `${start} → ${dateTime.format(new Date(endedAt))}`;
	const listed = ref !== undefined;
	return [
		`${listed ? `#${ref} ` : ""}Задача ${title} · ${range} · ${duration}${open ? " · open" : ""}`,
		...(listed ? [`ref=${ref}`] : []),
		`title=${title}`,
		...(links?.length ? [`links=${links.join(" ")}`] : []),
		`status=${open ? "open" : "closed"}`,
		`duration=${duration}`,
		`durationMs=${Math.floor(durationMs)}`,
		`startedAt=${startedAt}`,
		`endedAt=${endedAt ?? ""}`,
		`id=${id}`,
		"agentKind=main",
	];
}

export function formatLastTrack(track: Track): string {
	return trackLines(track, dateTimeFormat()).join("\n");
}

function newestFirst(a: Track, b: Track): number {
	return (
		Number(a.endedAt !== undefined) - Number(b.endedAt !== undefined) ||
		Date.parse(b.startedAt) - Date.parse(a.startedAt) ||
		b.id.localeCompare(a.id)
	);
}

/** Newest first, the running track on top. `ref` is a position in the full list. */
export function formatTracksList(
	tracks: readonly Track[],
	refOffset: number,
): string {
	const dateTime = dateTimeFormat();
	return (
		[...tracks]
			.sort(newestFirst)
			.flatMap((track, index) =>
				trackLines(track, dateTime, refOffset + index + 1),
			)
			.join("\n") || "Нет треков"
	);
}
