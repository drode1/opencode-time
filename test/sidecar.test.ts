import {
	accessSync,
	chmodSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TimeSegment } from "../src/sidecar.js";

const packaged = join(
	import.meta.dirname,
	`../dist/sidecar/${process.platform}-${process.arch}/opencode-time-sidecar`,
);
const groups: TimeSegment[][] = [
	[
		[12_000, 13_000],
		[5_000, 9_000],
		[1_000, 6_000],
		[2_000, 3_000],
	],
	[],
	[
		[-500, 500],
		[500, 700],
	],
];
const totals = [9_000, 0, 1_200];
const signal = new AbortController().signal;

const load = async () => (await import("../src/sidecar.js")).timeCoreUnions;

/** Stands in for the packaged program: a shell script and a log of its starts. */
function program(body: string) {
	const folder = mkdtempSync(join(tmpdir(), "time-sidecar-"));
	const path = join(folder, "sidecar");
	const log = join(folder, "starts");
	writeFileSync(log, "");
	writeFileSync(path, `#!/bin/sh\necho start >> '${log}'\n${body}\n`);
	chmodSync(path, 0o755);
	vi.stubEnv("OPENCODE_TIME_SIDECAR", path);
	return () => readFileSync(log, "utf8").split("\n").length - 1;
}

let warnings: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
	vi.resetModules();
	warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

it("counts every group with one start of the packaged program", async () => {
	accessSync(packaged);
	const starts = program(`exec '${packaged}'`);
	const unions = await load();
	expect(await unions(groups, signal)).toEqual(totals);
	expect(starts()).toBe(1);
	expect(await unions([], signal)).toEqual([]);
	expect(starts()).toBe(1);
	expect(warnings).not.toHaveBeenCalled();
});

it.each([
	["exits without reading", "exit 3"],
	[
		"answers too few lines",
		"printf 'v1\\tok\\tunion-ms\\t5\\n'; cat >/dev/null",
	],
	["rejects a line", "sed 's/.*/v1\terror\tunsupported command/'"],
	["speaks another protocol", "sed 's/.*/v2\tok\tunion-ms\t1/'"],
	["answers nonsense", "sed 's/.*/v1\tok\tunion-ms\tNaN/'"],
])(
	"counts in TypeScript when the program %s and warns once",
	async (_, body) => {
		const starts = program(body);
		const unions = await load();
		expect(await unions(groups, signal)).toEqual(totals);
		expect(await unions(groups, signal)).toEqual(totals);
		expect(starts()).toBe(2);
		expect(warnings).toHaveBeenCalledTimes(1);
	},
);

it("stops a program that hangs and still answers", async () => {
	program("exec sleep 30");
	const unions = await load();
	const started = Date.now();
	expect(await unions(groups, signal)).toEqual(totals);
	expect(Date.now() - started).toBeLessThan(4_000);
});

it("counts in TypeScript when there is no program for this platform", async () => {
	vi.stubEnv("OPENCODE_TIME_SIDECAR", "/nonexistent/sidecar");
	expect(await (await load())(groups, signal)).toEqual(totals);
});

it("counts fractional timestamps, which the program does not accept", async () => {
	const starts = program(`exec '${packaged}'`);
	const unions = await load();
	expect(
		await unions(
			[
				[
					[0.5, 2],
					[1, 3.25],
				],
			],
			signal,
		),
	).toEqual([2.75]);
	expect(starts()).toBe(0);
});

it("reports a cancelled call as cancelled", async () => {
	program("exec sleep 30");
	const stop = new AbortController();
	const result = (await load())(groups, stop.signal);
	stop.abort(new Error("stopped by the user"));
	await expect(result).rejects.toThrow("stopped by the user");
	expect(warnings).not.toHaveBeenCalled();
});
