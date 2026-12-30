import { expect, it, vi } from "vitest";

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	return {
		...actual,
		accessSync: () => {
			throw new Error("missing sidecar");
		},
	};
});

import { timeCoreActiveMs, timeCoreUnionMs } from "../src/sidecar.js";

it("использует TypeScript fallback, когда sidecar для платформы отсутствует", () => {
	expect(
		timeCoreActiveMs(1_000, 8_000, [
			{ start: 2_000, end: 6_000 },
			{ start: 5_000, end: 7_000 },
		]),
	).toBe(2_000);
	expect(timeCoreActiveMs(1_000, 4_000, [{ start: 2_000 }])).toBe(1_000);
	expect(
		timeCoreUnionMs([
			[1_000, 6_000],
			[5_000, 9_000],
			[12_000, 13_000],
		]),
	).toBe(9_000);
});
