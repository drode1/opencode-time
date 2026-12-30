import { execFileSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { activeMs } from "../plugins/time-extension/tracks.js";

const PROTOCOL = "v1";
const MAX_OUTPUT_BYTES = 64 * 1024;
let selectedSidecar: string | undefined;

export type TimeWait = { start: number; end?: number };
export type TimeSegment = [start: number, end: number];

function packageRoot(): string {
	return dirname(dirname(fileURLToPath(import.meta.url)));
}

function executableName(): string {
	return process.platform === "win32"
		? "opencode-time-sidecar.exe"
		: "opencode-time-sidecar";
}

function localSidecarPath(): string | undefined {
	const root = packageRoot();
	const executable = executableName();
	for (const profile of ["release", "debug"]) {
		const candidates = [
			join(
				root,
				"dist",
				"sidecar",
				`${process.platform}-${process.arch}`,
				executable,
			),
			join(root, "rust", "time-core", "target", profile, executable),
		];
		for (const path of candidates) {
			try {
				accessSync(path, constants.X_OK);
				return path;
			} catch {
				// Try the next packaged or local build.
			}
		}
	}
}

function optionalSidecarPath(): string | undefined {
	if (selectedSidecar) return selectedSidecar;
	const configured = process.env.OPENCODE_TIME_SIDECAR?.trim();
	if (configured) {
		selectedSidecar = configured;
		return configured;
	}
	const path = localSidecarPath();
	selectedSidecar = path;
	return path;
}

export function resolveTimeSidecarPath(): string {
	const path = optionalSidecarPath();
	if (!path)
		throw new Error(
			"OpenCode Time Rust sidecar is unavailable; install a package containing the platform binary",
		);
	return path;
}

function call(
	command: string,
	fields: string[],
	fallback: () => number,
): number {
	const path = optionalSidecarPath();
	if (!path) return fallback();
	const request = `${[PROTOCOL, command, ...fields].join("\t")}\n`;
	let output: string;
	try {
		output = execFileSync(path, [], {
			input: request,
			encoding: "utf8",
			maxBuffer: MAX_OUTPUT_BYTES,
			timeout: 2_000,
			windowsHide: true,
			stdio: ["pipe", "pipe", "pipe"],
		});
	} catch (error) {
		throw new Error("OpenCode Time Rust sidecar failed to execute", {
			cause: error,
		});
	}
	const lines = output.trim().split(/\r?\n/).filter(Boolean);
	if (lines.length !== 1)
		throw new Error("OpenCode Time Rust sidecar returned an invalid response");
	const line = lines[0];
	if (!line)
		throw new Error("OpenCode Time Rust sidecar returned an empty response");
	const response = line.split("\t");
	if (response[0] !== PROTOCOL)
		throw new Error(
			"OpenCode Time Rust sidecar returned an unsupported protocol",
		);
	if (response[1] === "error")
		throw new Error(
			response[2] ?? "OpenCode Time Rust sidecar rejected the request",
		);
	if (response[1] !== "ok" || response[2] !== command || response.length !== 4)
		throw new Error(
			"OpenCode Time Rust sidecar returned an invalid response status",
		);
	const value = Number(response[3]);
	if (!Number.isSafeInteger(value) || value < 0)
		throw new Error("OpenCode Time Rust sidecar returned an invalid duration");
	return value;
}

function integer(value: number, name: string): string {
	if (!Number.isSafeInteger(value))
		throw new Error(`${name} must be a safe integer`);
	return String(value);
}

function jsUnionMs(segments: readonly TimeSegment[]): number {
	let cursor = Number.NEGATIVE_INFINITY;
	let total = 0;
	for (const [start, end] of [...segments].sort((a, b) => a[0] - b[0])) {
		total += Math.max(0, end - Math.max(start, cursor));
		cursor = Math.max(cursor, end);
	}
	return total;
}

export function timeCoreActiveMs(
	start: number,
	end: number,
	waits: readonly TimeWait[] = [],
): number {
	const fields = [
		integer(start, "start"),
		integer(end, "end"),
		String(waits.length),
	];
	for (const wait of waits) {
		fields.push(integer(wait.start, "wait.start"));
		fields.push(wait.end === undefined ? "-" : integer(wait.end, "wait.end"));
	}
	return call("active-ms", fields, () => activeMs(start, end, waits));
}

export function timeCoreUnionMs(segments: readonly TimeSegment[]): number {
	const fields = [String(segments.length)];
	for (const [start, end] of segments) {
		fields.push(integer(start, "segment.start"), integer(end, "segment.end"));
	}
	return call("union-ms", fields, () => jsUnionMs(segments));
}
