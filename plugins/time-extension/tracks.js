/** @typedef {string | number} Timestamp */
/** @typedef {{title: string, startedAt: Timestamp, endedAt?: Timestamp}} Track */

/** @param {Track[]} tracks @param {Timestamp} startedAt @param {string} title */
function startTrack(tracks, startedAt, title) {
	const last = tracks[tracks.length - 1];
	if (last && last.endedAt === undefined) return tracks;
	return [...tracks, { startedAt, title }];
}

/** @param {Track[]} tracks @param {Timestamp} endedAt */
function stopTrack(tracks, endedAt) {
	const last = tracks[tracks.length - 1];
	if (!last || last.endedAt !== undefined) return tracks;
	return [...tracks.slice(0, -1), { ...last, endedAt }];
}

/** @param {Track[]} tracks @param {Timestamp} now */
function totalMs(tracks, now) {
	return tracks.reduce((sum, track) => {
		const start = new Date(track.startedAt).getTime();
		const end = new Date(track.endedAt ?? now).getTime();
		return sum + Math.max(0, end - start);
	}, 0);
}

/** @param {Timestamp} timestamp */
function localDateTime(timestamp) {
	const date = new Date(timestamp);
	/** @param {number} n */
	const pad = (n) => String(n).padStart(2, "0");
	const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
	return { day, time: `${pad(date.getHours())}:${pad(date.getMinutes())}` };
}

/** @param {Timestamp} startedAt @param {Timestamp} [endedAt] */
function formatTrackRange(startedAt, endedAt) {
	const start = localDateTime(startedAt);
	const left = `${start.day} ${start.time}`;
	if (endedAt === undefined) return left;
	const end = localDateTime(endedAt);
	const right = start.day === end.day ? end.time : `${end.day} ${end.time}`;
	return `${left} → ${right}`;
}

/** @param {Track[]} tracks */
function exportTracks(tracks) {
	return JSON.stringify(tracks, null, 2);
}

module.exports = {
	activeMs,
	questionWaits,
	startTrack,
	stopTrack,
	totalMs,
	formatTrackRange,
	exportTracks,
	historyLines,
};

function duration(ms, tr = (value) => value) {
	let seconds = Math.max(0, Math.floor(ms / 1000));
	const parts = [];
	for (const [size, label] of [
		[86400, "д"],
		[3600, "ч"],
		[60, "м"],
	]) {
		const count = Math.floor(seconds / Number(size));
		if (count) parts.push(`${count} ${tr(String(label))}`);
		seconds %= Number(size);
	}
	if (seconds || !parts.length) parts.push(`${seconds} ${tr("с")}`);
	return parts.join(" ");
}
/** @typedef {{start:number, end?:number}} Wait */
/** @param {readonly {type:string, name?:string, time?:{ran?:number,completed?:number}}[]} [content] @returns {Wait[]} */
function questionWaits(content = []) {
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

/** @param {number} start @param {number} end @param {readonly Wait[]} [waits] */
function activeMs(start, end, waits = []) {
	let cursor = start;
	let active = 0;
	for (const wait of [...waits].sort((a, b) => a.start - b.start)) {
		if (wait.start >= end) break;
		active += Math.max(0, wait.start - cursor);
		cursor = Math.max(cursor, Math.min(end, wait.end ?? end));
	}
	return active + Math.max(0, end - cursor);
}

function runsSince(runs, cutoff) {
	if (!cutoff) return runs;
	const completed = runs.completed
		.filter((r) => r.endedAt > cutoff)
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
module.exports.runsSince = runsSince;

/** @param {{startedAt:number, endedAt:number, waits?:readonly Wait[], prompt?:string, background?:boolean}[]} rows */
function historyLines(
	rows,
	offset,
	tr = (value) => value,
	formatElapsed = (ms) => duration(ms, tr),
	rangeSeparator = " → ",
) {
	const lines = [];
	let day = "";
	let backgroundCount = 0;
	let backgroundMs = 0;
	const finishDay = () => {
		if (!backgroundCount) return;
		lines.push({
			heading: false,
			text: `${tr("background")}: ${backgroundCount} · ${formatElapsed(backgroundMs)}`,
		});
		backgroundCount = 0;
		backgroundMs = 0;
	};
	const local = (at) => new Date(at + offset(at) * 1000);
	for (const { startedAt, endedAt, waits, prompt, background } of rows) {
		const a = local(startedAt),
			b = local(endedAt);
		const start = a.toISOString(),
			end = b.toISOString();
		if (day !== start.slice(0, 10)) {
			finishDay();
			day = start.slice(0, 10);
			lines.push({
				heading: true,
				text: `${day} (${tr(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][a.getUTCDay()])})`,
			});
		}
		const elapsed = activeMs(startedAt, endedAt, waits);
		if (background && elapsed < 10_000) {
			backgroundCount++;
			backgroundMs += elapsed;
			continue;
		}
		const firstLine = prompt?.trim().split("\n", 1)[0]?.trim();
		const title =
			firstLine && firstLine.length > 100
				? `${firstLine.slice(0, 99).trimEnd()}…`
				: firstLine;
		const endLabel = end.startsWith(day)
			? end.slice(11, 16)
			: end.slice(0, 16).replace("T", " ");
		lines.push({
			heading: false,
			text: `${start.slice(11, 16)}${rangeSeparator}${endLabel} - ${formatElapsed(elapsed)} · ${title || tr(background ? "backgroundRun" : "untitledRun")}`,
		});
	}
	finishDay();
	const blocks = [];
	for (const line of lines) {
		if (line.heading || !blocks.length) blocks.push([line]);
		else blocks.at(-1).push(line);
	}
	return blocks.reverse().flat();
}
module.exports.duration = duration;
