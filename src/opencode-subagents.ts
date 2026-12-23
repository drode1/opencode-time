import type { OpenCodeClient, SessionMessageInfo } from "@opencode/client";
import { questionWaits } from "../plugins/time-extension/tracks.js";
import { digest, type SessionCache } from "./opencode-cache.js";
import type { ExecutionHistory } from "./opencode-history.js";

export type Segment = [start: number, end: number];

type Waits = NonNullable<ExecutionHistory["open"]>["waits"];

export function activeSegments(
	start: number,
	end: number,
	waits: Waits,
): Segment[] {
	const segments: Segment[] = [];
	let cursor = start;
	for (const wait of [...waits].sort((a, b) => a.start - b.start)) {
		if (wait.start >= end) break;
		if (wait.start > cursor) segments.push([cursor, wait.start]);
		cursor = Math.max(cursor, Math.min(end, wait.end ?? end));
	}
	if (end > cursor) segments.push([cursor, end]);
	return segments;
}

export function clip(
	segments: readonly Segment[],
	from: number,
	to: number,
): Segment[] {
	return segments.flatMap(([start, end]): Segment[] => {
		const clipped: Segment = [Math.max(start, from), Math.min(end, to)];
		return clipped[1] > clipped[0] ? [clipped] : [];
	});
}

export function unionMs(segments: readonly Segment[]): number {
	let cursor = Number.NEGATIVE_INFINITY;
	let total = 0;
	for (const [start, end] of [...segments].sort((a, b) => a[0] - b[0])) {
		total += Math.max(0, end - Math.max(start, cursor));
		cursor = Math.max(cursor, end);
	}
	return total;
}

type Message = Extract<SessionMessageInfo, { type: "assistant" }>;
type ToolPart = Extract<Message["content"][number], { type: "tool" }>;

// A call that blocked on a loaded subagent only repeats that subagent's time.
// A background launch completes with the child still "running".
function awaitsSubagent(part: ToolPart, loaded: ReadonlySet<string>): boolean {
	if (part.name !== "subagent" || part.state.status === "streaming")
		return false;
	const { sessionID, status } = ("metadata" in part.state &&
		part.state.metadata) || { sessionID: undefined, status: undefined };
	return (
		typeof sessionID === "string" &&
		loaded.has(sessionID) &&
		!(part.state.status === "completed" && status === "running")
	);
}

const isCiWait = (name: unknown) =>
	typeof name === "string" && /(^|[._-])wait_for_(pipeline|job)$/.test(name);

// Code Mode records no timing per call, so only a script that did nothing but
// wait for CI can be told apart.
function waitsForCi(part: ToolPart): boolean {
	if (part.name !== "execute") return isCiWait(part.name);
	const calls =
		"metadata" in part.state ? part.state.metadata?.toolCalls : undefined;
	return (
		Array.isArray(calls) &&
		calls.length > 0 &&
		calls.every((call) => isCiWait((call as { tool?: unknown } | null)?.tool))
	);
}

// Only work with its own evidence counts: the gaps between steps, failed or
// abandoned steps and tool calls settled after a restart are left out.
function stepSegments(
	step: Message,
	running: boolean,
	loaded: ReadonlySet<string>,
	now: number,
): Segment[] {
	const waits = questionWaits(step.content);
	let toolsStarted: number | undefined;
	for (const part of step.content) {
		if (part.type !== "tool" || part.time.ran === undefined) continue;
		toolsStarted = Math.min(toolsStarted ?? part.time.ran, part.time.ran);
		if (awaitsSubagent(part, loaded))
			waits.push({ start: part.time.ran, end: part.time.completed });
	}
	const { created, streamed, completed } = step.time;
	// A later step closes an abandoned one with a bare `completed`.
	const generated =
		!step.error &&
		(completed === undefined
			? running && step.retry === undefined
			: streamed !== undefined || step.finish !== undefined);
	// `completed` comes after the tools settle, so generation ends with the
	// stream, or where the first tool starts when that was not recorded.
	const segments = generated
		? activeSegments(
				created,
				streamed ?? toolsStarted ?? completed ?? now,
				waits,
			)
		: [];
	for (const [index, part] of step.content.entries()) {
		if (part.type === "tool") {
			if (part.name === "question" || part.name === "ask") continue;
			if (awaitsSubagent(part, loaded) || waitsForCi(part)) continue;
			if (part.state.status === "error" && part.state.error.type === "aborted")
				continue;
			const { ran, completed: stop } = part.time;
			const end =
				stop ?? (running && part.state.status === "running" ? now : undefined);
			if (ran !== undefined && end !== undefined) segments.push([ran, end]);
		} else if (part.type === "reasoning" && !generated) {
			// A failure closes open reasoning too, so require a later part.
			const next = step.content[index + 1];
			const start = part.time?.created;
			const stop = part.time?.completed;
			const nextStart = next && "time" in next ? next.time?.created : undefined;
			if (
				start !== undefined &&
				stop !== undefined &&
				nextStart !== undefined &&
				stop <= nextStart
			)
				for (const segment of activeSegments(start, stop, waits))
					segments.push(segment);
		}
	}
	return segments;
}
interface CachedHistory {
	// session info that moves with every new turn or revert
	stamp: string;
	// revert marker and subagent ids, which older turns were computed against
	basis: string;
	// newest idle message, segments before it never change
	anchor: string | undefined;
	closed: boolean;
	segments: Segment[];
}

interface CachedNode {
	stamp: string;
	children: string[];
	history?: CachedHistory;
}
async function loadSessionSegments(
	client: OpenCodeClient["message"],
	sessionID: string,
	active: boolean,
	loaded: ReadonlySet<string>,
	now: number,
	signal: AbortSignal,
	previous: CachedHistory | undefined,
) {
	const open: Segment[][] = [];
	const settled: Segment[][] = [];
	let anchor: string | undefined;
	let closed: boolean | undefined;
	let reached = false;
	let cursor: string | undefined;
	// Messages come newest first, only the newest step can still be running.
	let newest = true;
	do {
		const page = await client.list(
			cursor
				? { sessionID, cursor, limit: 100 }
				: { sessionID, order: "desc", limit: 100 },
			{ signal },
		);
		for (const message of page.data) {
			if (message.type === "idle") anchor ??= message.id;
			if (previous?.anchor && message.id === previous.anchor) {
				reached = true;
				break;
			}
			if (message.type === "assistant")
				(anchor ? settled : open).push(
					stepSegments(message, active && newest, loaded, now),
				);
			if (["assistant", "user", "compaction", "idle"].includes(message.type)) {
				closed ??= message.type === "idle";
				newest = false;
			}
		}
		cursor = page.cursor.next ?? undefined;
	} while (cursor && !reached);

	// A missing anchor means the history was rewritten and is now read whole.
	if (reached) settled.push(previous?.segments ?? []);
	const segments = settled.flat();
	return {
		anchor,
		closed: closed ?? reached,
		settled: segments,
		all: open.flat().concat(segments),
	};
}

type Sessions = Pick<OpenCodeClient["session"], "list" | "active">;
type Child = Awaited<ReturnType<Sessions["list"]>>["data"][number];

async function listChildren(
	client: Sessions,
	parentID: string,
	signal: AbortSignal,
): Promise<Child[]> {
	const children: Child[] = [];
	let cursor: string | undefined;
	do {
		const page = await client.list(
			{ parentID, cursor, limit: 100 },
			{ signal },
		);
		children.push(...page.data);
		cursor = page.data.length ? (page.cursor.next ?? undefined) : undefined;
	} while (cursor);
	return children;
}

export async function loadSubagentSegments(
	client: { session: Sessions; message: OpenCodeClient["message"] },
	rootID: string,
	since: number,
	now: number,
	signal: AbortSignal,
	cache: SessionCache,
): Promise<Segment[]> {
	const active = await client.session.active({ signal });
	const seen = new Set([rootID]);
	const queue: Child[] = [];
	const visit = async (parentID: string) => {
		const ids: string[] = [];
		for (const child of await listChildren(client.session, parentID, signal)) {
			if (seen.has(child.id)) continue;
			seen.add(child.id);
			queue.push(child);
			ids.push(child.id);
		}
		return ids.sort();
	};
	await visit(rootID);
	const nodes: {
		child: Child;
		stamp: string;
		cached: CachedNode | undefined;
		children: string[];
	}[] = [];
	for (const child of queue) {
		const stamp = JSON.stringify([
			child.time.updated,
			child.time.idle,
			child.time.busy,
		]);
		const cached = cache.read<CachedNode>(child.id);
		// Spawning a subagent moves its parent, so an idle session that has not
		// moved and had no subagents still has none.
		const leaf =
			cached?.stamp === stamp &&
			cached.children.length === 0 &&
			!(child.id in active);
		nodes.push({
			child,
			stamp,
			cached,
			children: leaf ? [] : await visit(child.id),
		});
	}
	const sessions: Segment[][] = [];
	for (const { child, stamp, cached, children } of nodes) {
		const running = child.id in active;
		const basis = digest([child.revert, children]);
		let history = cached?.history?.basis === basis ? cached.history : undefined;
		if (child.time.updated >= since) {
			if (history && !running && history.closed && history.stamp === stamp)
				sessions.push(history.segments);
			else {
				const loaded = await loadSessionSegments(
					client.message,
					child.id,
					running,
					seen,
					now,
					signal,
					history,
				);
				sessions.push(loaded.all);
				history = {
					stamp,
					basis,
					anchor: loaded.anchor,
					closed: loaded.closed,
					segments: loaded.settled,
				};
			}
		}
		cache.write(child.id, { stamp, children, history } satisfies CachedNode);
	}
	cache.prune(seen);
	return sessions.flat();
}
