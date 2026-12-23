import type { OpenCodeClient } from "@opencode/client";
import {
	type ExecutionHistory,
	loadExecutionHistory,
} from "./opencode-history.js";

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
				const history = await loadExecutionHistory(client, child.id, signal);
				// A run left open by a crash or restart ends at its last message.
				const runs = history.open
					? [
							...history.completed,
							{
								...history.open,
								end: child.id in active ? now : history.lastAt,
							},
						]
					: history.completed;
				for (const run of runs)
					segments.push(...activeSegments(run.start, run.end, run.waits));
			}
			cursor = page.data.length ? (page.cursor.next ?? undefined) : undefined;
		} while (cursor);
	}
	return segments;
}
