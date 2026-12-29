import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";

// OpenCode loads plugin .js files as CommonJS regardless of the repository's package type.
const plugin = { exports: {} };
runInNewContext(
	readFileSync(
		new URL("../plugins/time-extension/tracks.js", import.meta.url),
		"utf8",
	),
	{ module: plugin },
);
type Track = { startedAt: string; endedAt?: string; title: string };
const { startTrack, stopTrack, totalMs, exportTracks, formatTrackRange } =
	plugin.exports as {
		startTrack(tracks: Track[], startedAt: string, title: string): Track[];
		stopTrack(tracks: Track[], endedAt: string): Track[];
		totalMs(tracks: Track[], now: string): number;
		exportTracks(tracks: Track[]): string;
		formatTrackRange(startedAt: string, endedAt?: string): string;
	};

it("суммирует активное время без простоя и экспортирует исходные timestamps", () => {
	const start = "2026-10-02T09:00:00.111+03:00";
	const end = "2026-10-02T09:01:00.111+03:00";
	let tracks = startTrack([], start, "A");
	expect(startTrack(tracks, end, "B")).toEqual(tracks);
	expect(totalMs(tracks, end)).toBe(60000);
	tracks = stopTrack(tracks, end);
	tracks = startTrack(tracks, "2026-10-02T12:00:00+03:00", "B");
	tracks = stopTrack(tracks, "2026-10-02T12:02:00+03:00");
	const saved = JSON.stringify(tracks);
	expect(totalMs(tracks, "2026-10-03")).toBe(180000);
	expect(stopTrack(tracks, "2026-10-03")).toEqual(tracks);
	formatTrackRange(start, end);
	expect(JSON.parse(exportTracks(tracks))).toEqual(tracks);
	expect(tracks[0]).toMatchObject({ startedAt: start, endedAt: end });
	expect(JSON.stringify(tracks)).toBe(saved);
});

it("показывает дату справа только при смене локальных суток", () => {
	const start = "2026-10-02T23:00:00";
	expect(formatTrackRange(start)).toBe("2026-10-02 23:00");
	expect(formatTrackRange(start, "2026-10-02T23:59:00")).toBe(
		"2026-10-02 23:00 → 23:59",
	);
	expect(formatTrackRange(start, "2026-10-03T00:01:00")).toBe(
		"2026-10-02 23:00 → 2026-10-03 00:01",
	);
});
