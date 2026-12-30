import { describe, expect, it } from "vitest";
import {
	resolveTimeSidecarPath,
	timeCoreActiveMs,
	timeCoreUnionMs,
} from "../src/sidecar.js";

describe("packaged Rust time sidecar", () => {
	it("executes the active-time kernel through the installed binary", () => {
		expect(resolveTimeSidecarPath()).toContain("dist/sidecar/");
		expect(
			timeCoreActiveMs(1_000, 8_000, [
				{ start: 2_000, end: 6_000 },
				{ start: 5_000, end: 7_000 },
			]),
		).toBe(2_000);
	});

	it("executes the interval-union kernel through the installed binary", () => {
		expect(
			timeCoreUnionMs([
				[1_000, 6_000],
				[5_000, 9_000],
				[12_000, 13_000],
			]),
		).toBe(9_000);
	});
});
