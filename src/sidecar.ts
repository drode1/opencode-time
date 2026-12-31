import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PROTOCOL = "v1";
const TIMEOUT_MS = 2_000;

export type TimeSegment = [start: number, end: number];

let selectedSidecar: string | undefined;
let warned = false;

function sidecarPath(): string | undefined {
	if (selectedSidecar) return selectedSidecar;
	const root = dirname(dirname(fileURLToPath(import.meta.url)));
	const executable =
		process.platform === "win32"
			? "opencode-time-sidecar.exe"
			: "opencode-time-sidecar";
	const platform = `${process.platform}-${process.arch}`;
	const target = join(root, "rust", "time-core", "target");
	const configured = process.env.OPENCODE_TIME_SIDECAR?.trim();
	for (const path of configured
		? [configured]
		: [
				join(root, "dist", "sidecar", platform, executable),
				join(target, "release", executable),
				join(target, "debug", executable),
			]) {
		try {
			accessSync(path, constants.X_OK);
			selectedSidecar = path;
			return path;
		} catch {
			// Try the next packaged or local build.
		}
	}
	if (configured) warn(new Error(`${configured} is not executable`));
}

function warn(error: unknown): void {
	if (warned) return;
	warned = true;
	console.warn(
		`OpenCode Time: the Rust sidecar failed, the TypeScript fallback counts instead: ${error instanceof Error ? error.message : error}`,
	);
}

/** One process start for the whole request: a line in, a line out. */
function run(path: string, input: string, signal: AbortSignal) {
	return new Promise<string>((resolve, reject) => {
		const child = execFile(
			path,
			[],
			{
				encoding: "utf8",
				timeout: TIMEOUT_MS,
				killSignal: "SIGKILL",
				signal,
				windowsHide: true,
			},
			(error, stdout) => (error ? reject(error) : resolve(stdout)),
		);
		// A sidecar that exits early breaks the pipe; its exit is reported above.
		child.stdin?.on("error", () => {});
		child.stdin?.end(input);
	});
}

function parse(line: string): number {
	const [protocol, status, command, value, ...rest] = line.split("\t");
	const total = Number(value);
	if (
		protocol !== PROTOCOL ||
		status !== "ok" ||
		command !== "union-ms" ||
		rest.length ||
		!Number.isSafeInteger(total) ||
		total < 0
	)
		throw new Error(`invalid response: ${line.slice(0, 200)}`);
	return total;
}

function unionMs(segments: readonly TimeSegment[]): number {
	let cursor = Number.NEGATIVE_INFINITY;
	let total = 0;
	for (const [start, end] of [...segments].sort((a, b) => a[0] - b[0])) {
		total += Math.max(0, end - Math.max(start, cursor));
		cursor = Math.max(cursor, end);
	}
	return total;
}

/** The length of the union of every group, overlaps counted once. */
export async function timeCoreUnions(
	groups: readonly (readonly TimeSegment[])[],
	signal: AbortSignal,
): Promise<number[]> {
	const path = groups.length ? sidecarPath() : undefined;
	// The sidecar counts in whole milliseconds only.
	if (
		!path ||
		!groups.every((group) => group.flat().every(Number.isSafeInteger))
	)
		return groups.map(unionMs);
	try {
		const output = await run(
			path,
			groups
				.map(
					(group) =>
						`${[PROTOCOL, "union-ms", group.length, ...group.flat()].join("\t")}\n`,
				)
				.join(""),
			signal,
		);
		const lines = output.trimEnd().split(/\r?\n/);
		if (lines.length !== groups.length)
			throw new Error(`${lines.length} answers to ${groups.length} requests`);
		return lines.map(parse);
	} catch (error) {
		signal.throwIfAborted();
		warn(error);
		return groups.map(unionMs);
	}
}
