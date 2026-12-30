import type { Interval } from "./types.js";

export function formatDuration(ms: number): string {
	const totalSeconds = Math.floor(Math.max(0, ms) / 1000);
	const hours = Math.floor(totalSeconds / 3600);
	const minutes = Math.floor((totalSeconds % 3600) / 60);
	const seconds = totalSeconds % 60;
	return hours > 0
		? `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
		: `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function formatStatus(mainTotalMs: number): string {
	return `⏱ ${formatDuration(mainTotalMs)}`;
}

function createTrackDateTimeFormat(timeZone?: string): Intl.DateTimeFormat {
	return new Intl.DateTimeFormat("sv-SE", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	});
}

export function formatTrackRange(
	startedAt: string | number,
	endedAt?: string | number,
	timeZone?: string,
): string {
	const dateTime = createTrackDateTimeFormat(timeZone);
	const start = dateTime.format(new Date(startedAt));
	return endedAt === undefined
		? start
		: `${start} → ${dateTime.format(new Date(endedAt))}`;
}

type DetailInterval = Pick<
	Interval,
	| "id"
	| "agentKind"
	| "parentIntervalId"
	| "startedAt"
	| "endedAt"
	| "monoElapsedMs"
	| "durationMs"
>;
type ClosedDetailInterval = DetailInterval & { endedAt: string };

export function formatDetail(
	intervals: readonly DetailInterval[],
	timeZone?: string,
): string {
	const visible = intervals
		.filter(
			(interval): interval is ClosedDetailInterval =>
				interval.endedAt !== undefined,
		)
		.sort(byStartedAsc);
	const byId = new Map(visible.map((interval) => [interval.id, interval]));
	const children = new Map<string, ClosedDetailInterval[]>();
	for (const interval of visible) {
		if (interval.agentKind !== "sub") continue;
		if (
			interval.parentIntervalId == null ||
			!byId.has(interval.parentIntervalId)
		)
			continue;
		const siblings = children.get(interval.parentIntervalId) ?? [];
		siblings.push(interval);
		children.set(interval.parentIntervalId, siblings);
	}

	const dateTime = createTrackDateTimeFormat(timeZone);
	const weekday = new Intl.DateTimeFormat("en-US", {
		timeZone,
		weekday: "short",
	});
	type Day = { date: string; lines: string[]; hasOrphans: boolean };
	const days = new Map<string, Day>();
	const dayOf = (startedAt: string): Day => {
		const start = new Date(startedAt);
		const dateAndTime = dateTime.format(start);
		const date = dateAndTime.slice(0, dateAndTime.lastIndexOf(" "));
		let day = days.get(date);
		if (!day) {
			day = {
				date,
				lines: [`${date} (${weekday.format(start)})`],
				hasOrphans: false,
			};
			days.set(date, day);
		}
		return day;
	};

	const visited = new Set<string>();
	const append = (interval: ClosedDetailInterval, depth: number, day: Day) => {
		if (visited.has(interval.id)) return;
		visited.add(interval.id);
		const compact = (timestamp: string) => {
			const value = dateTime.format(new Date(timestamp));
			return value.startsWith(`${day.date} `)
				? value.slice(day.date.length + 1)
				: value;
		};
		const duration = formatDuration(
			interval.monoElapsedMs ?? interval.durationMs ?? 0,
		);
		day.lines.push(
			`${"  ".repeat(depth)}${compact(interval.startedAt)} - ${compact(interval.endedAt)} - ${duration}`,
		);
		const kids = children.get(interval.id) ?? [];
		for (const child of kids) append(child, depth + 1, day);
	};
	for (const interval of visible) {
		if (interval.agentKind === "main")
			append(interval, 0, dayOf(interval.startedAt));
	}
	for (const interval of visible) {
		if (interval.agentKind !== "sub" || visited.has(interval.id)) continue;
		const day = dayOf(interval.startedAt);
		if (!day.hasOrphans) {
			day.lines.push("Без родителя");
			day.hasOrphans = true;
		}
		append(interval, 1, day);
	}
	return [...days.values()]
		.sort((a, b) => a.date.localeCompare(b.date))
		.map((day) => day.lines.join("\n"))
		.join("\n\n");
}

export function formatLastTrack(
	interval: Interval,
	options?: {
		clockMono?: number;
		timeZone?: string;
		sessionName?: string;
		soleMain?: boolean;
	},
): string {
	const liveName = options?.sessionName?.trim();
	const title =
		interval.agentKind === "main" && options?.soleMain && liveName
			? liveName
			: interval.title;
	const open = interval.endedAt === undefined;
	const elapsedMs = open
		? Math.max(
				0,
				(options?.clockMono ?? interval.monoStart) - interval.monoStart,
			)
		: (interval.monoElapsedMs ?? interval.durationMs ?? 0);
	const duration = formatDuration(elapsedMs);
	const range = formatTrackRange(
		interval.startedAt,
		interval.endedAt,
		options?.timeZone,
	);
	const human = `Задача ${title} · ${range} · ${duration}${open ? " · open" : ""}`;
	const lines = [
		human,
		`title=${title}`,
		...(interval.links?.length ? [`links=${interval.links.join(" ")}`] : []),
		`status=${open ? "open" : "closed"}`,
		`duration=${duration}`,
		`durationMs=${Math.floor(elapsedMs)}`,
		`startedAt=${interval.startedAt}`,
		`endedAt=${interval.endedAt ?? ""}`,
		`id=${interval.id}`,
		`agentKind=${interval.agentKind}`,
	];
	return lines.join("\n");
}

function byStartedAsc(a: DetailInterval, b: DetailInterval): number {
	const delta = Date.parse(a.startedAt) - Date.parse(b.startedAt);
	if (delta !== 0) return delta;
	return a.id.localeCompare(b.id);
}

function byStartedDesc(a: Interval, b: Interval): number {
	const delta = Date.parse(b.startedAt) - Date.parse(a.startedAt);
	if (delta !== 0) return delta;
	return b.id.localeCompare(a.id);
}

/**
 * Agent-facing track list: newest → oldest, with stable short refs (#1, #1.1, …).
 * Includes open main (if any) first, with both live and closed children.
 */
export function formatTracksList(
	intervals: readonly Interval[],
	options?: {
		refOffset?: number;
		clockMono?: number;
		openElapsedMs?: (interval: Interval) => number;
		timeZone?: string;
		sessionName?: string;
	},
): string {
	const openMains = intervals.filter(
		(interval) =>
			interval.agentKind === "main" && interval.endedAt === undefined,
	);
	const closed = intervals.filter((interval) => interval.endedAt !== undefined);
	const closedMains = closed
		.filter((interval) => interval.agentKind === "main")
		.sort(byStartedDesc);
	const byId = new Map(intervals.map((interval) => [interval.id, interval]));
	const children = new Map<string, Interval[]>();
	for (const interval of intervals) {
		if (interval.agentKind !== "sub") continue;
		if (
			interval.parentIntervalId == null ||
			!byId.has(interval.parentIntervalId)
		)
			continue;
		const siblings = children.get(interval.parentIntervalId) ?? [];
		siblings.push(interval);
		children.set(interval.parentIntervalId, siblings);
	}
	for (const siblings of children.values()) siblings.sort(byStartedDesc);

	const liveName = options?.sessionName?.trim();
	const soleClosedMain = closedMains.length === 1 ? closedMains[0] : undefined;
	const titleOf = (interval: Interval): string => {
		if (
			interval.agentKind === "main" &&
			soleClosedMain?.id === interval.id &&
			liveName &&
			interval.endedAt !== undefined
		) {
			return liveName;
		}
		return interval.title;
	};
	const elapsedOf = (interval: Interval): number => {
		if (interval.endedAt === undefined) {
			if (options?.openElapsedMs)
				return Math.max(0, options.openElapsedMs(interval));
			return Math.max(
				0,
				(options?.clockMono ?? interval.monoStart) - interval.monoStart,
			);
		}
		return interval.monoElapsedMs ?? interval.durationMs ?? 0;
	};

	const lines: string[] = [];
	const visited = new Set<string>();
	let mainIndex = options?.refOffset ?? 0;

	const append = (interval: Interval, ref: string, depth: number) => {
		if (visited.has(interval.id)) return;
		visited.add(interval.id);
		const open = interval.endedAt === undefined;
		const title = titleOf(interval);
		const elapsedMs = elapsedOf(interval);
		const duration = formatDuration(elapsedMs);
		const range = formatTrackRange(
			interval.startedAt,
			interval.endedAt,
			options?.timeZone,
		);
		const indent = "  ".repeat(depth);
		lines.push(
			`${indent}#${ref} Задача ${title} · ${range} · ${duration}${open ? " · open" : ""}`,
		);
		lines.push(`${indent}ref=${ref}`);
		lines.push(`${indent}title=${title}`);
		if (interval.links?.length)
			lines.push(`${indent}links=${interval.links.join(" ")}`);
		lines.push(`${indent}status=${open ? "open" : "closed"}`);
		lines.push(`${indent}duration=${duration}`);
		lines.push(`${indent}durationMs=${Math.floor(elapsedMs)}`);
		lines.push(`${indent}startedAt=${interval.startedAt}`);
		lines.push(`${indent}endedAt=${interval.endedAt ?? ""}`);
		lines.push(`${indent}id=${interval.id}`);
		lines.push(`${indent}agentKind=${interval.agentKind}`);
		const kids = children.get(interval.id) ?? [];
		for (let childIndex = 0; childIndex < kids.length; childIndex++) {
			const child = kids[childIndex];
			if (!child) continue;
			append(child, `${ref}.${childIndex + 1}`, depth + 1);
		}
	};

	for (const interval of openMains.sort(byStartedDesc)) {
		mainIndex += 1;
		append(interval, String(mainIndex), 0);
	}
	for (const interval of closedMains) {
		mainIndex += 1;
		append(interval, String(mainIndex), 0);
	}

	const orphans = intervals
		.filter(
			(interval) =>
				interval.agentKind === "sub" &&
				(interval.parentIntervalId === null ||
					!byId.has(interval.parentIntervalId)),
		)
		.sort(byStartedDesc);
	if (orphans.length > 0) {
		lines.push("Без родителя");
		for (let orphanIndex = 0; orphanIndex < orphans.length; orphanIndex++) {
			const orphan = orphans[orphanIndex];
			if (!orphan) continue;
			append(orphan, `o${orphanIndex + 1}`, 1);
		}
	}

	return lines.length > 0 ? lines.join("\n") : "Нет треков";
}
