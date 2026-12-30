import { expect, it } from "vitest";
import {
	exportTracks,
	formatTrackRange,
	startTrack,
	stopTrack,
	totalMs,
} from "../plugins/time-extension/tracks.js";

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
