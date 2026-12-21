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

function runsSince(runs, cutoff, removed = new Set()) {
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
module.exports.runsSince = runsSince;

function historyDays(rows, offset, tr) {
	const groups = new Map();
	const local = (at) => new Date(at + offset(at) * 1000);
	for (const row of rows) {
		const a = local(row.startedAt),
			start = a.toISOString(),
			end = local(row.endedAt).toISOString();
		const date = start.slice(0, 10);
		if (!groups.has(date))
			groups.set(date, {
				date,
				title: `${date} (${tr(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][a.getUTCDay()])})`,
				total: 0,
				entries: [],
			});
		const day = groups.get(date);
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
module.exports.historyDays = historyDays;
module.exports.duration = duration;
