import type { OpenCodeClient, SessionMessageInfo } from "@opencode/client";
import { questionWaits } from "../plugins/time-extension/tracks.js";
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

// Only work with its own evidence counts: the gaps between steps, failed or
// abandoned steps and tool calls settled after a restart are left out.
function stepSegments(step: Message, running: boolean, now: number): Segment[] {
	const waits = questionWaits(step.content);
	const { created, completed } = step.time;
	const generated =
		!step.error &&
		(completed !== undefined || (running && step.retry === undefined));
	const segments = generated
		? activeSegments(created, completed ?? now, waits)
		: [];
	for (const [index, part] of step.content.entries()) {
		if (part.type === "tool") {
			if (part.name === "question" || part.name === "ask") continue;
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
				segments.push(...activeSegments(start, stop, waits));
		}
	}
	return segments;
}

async function loadSessionSegments(
	client: OpenCodeClient["message"],
	sessionID: string,
	active: boolean,
	now: number,
	signal: AbortSignal,
): Promise<Segment[]> {
	const segments: Segment[] = [];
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
			if (message.type === "assistant")
				segments.push(...stepSegments(message, active && newest, now));
			if (["assistant", "user", "compaction", "idle"].includes(message.type))
				newest = false;
		}
		cursor = page.cursor.next ?? undefined;
	} while (cursor);
	return segments;
}

export async function loadSubagentSegments(
	client: {
		session: Pick<OpenCodeClient["session"], "list" | "active">;
		message: OpenCodeClient["message"];
	},
	rootID: string,
	since: number,
	now: number,
	signal: AbortSignal,
): Promise<Segment[]> {
	const segments: Segment[] = [];
	const active = await client.session.active({ signal });
	const seen = new Set([rootID]);
	const parents = [rootID];
	for (const parentID of parents) {
		let cursor: string | undefined;
		do {
			const page = await client.session.list(
				{ parentID, cursor, limit: 100 },
				{ signal },
			);
			for (const child of page.data) {
				if (seen.has(child.id)) continue;
				seen.add(child.id);
				parents.push(child.id);
				if (child.time.updated < since) continue;
				segments.push(
					...(await loadSessionSegments(
						client.message,
						child.id,
						child.id in active,
						now,
						signal,
					)),
				);
			}
			cursor = page.data.length ? (page.cursor.next ?? undefined) : undefined;
		} while (cursor);
	}
	return segments;
}
