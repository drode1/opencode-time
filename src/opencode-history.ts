import type { OpenCodeClient, SessionMessageInfo } from "@opencode/client";
import { questionWaits } from "../plugins/time-extension/tracks.js";
import { timeCoreActiveMs } from "./sidecar.js";

type Idle = Extract<SessionMessageInfo, { type: "idle" }>;
export type ExecutionMarker =
	| Pick<Idle, "type" | "time" | "outcome">
	| {
			type: "user" | "assistant" | "compaction" | "synthetic";
			time: { created: number };
			text?: string;
			content?: Parameters<typeof questionWaits>[0];
	  };

interface Execution {
	background: boolean;
	waits: ReturnType<typeof questionWaits>;
	start: number;
	end: number;
	outcome: Idle["outcome"];
	id: string | undefined;
	prompt: string | undefined;
	promptID: string | undefined;
}

export class ExecutionHistory {
	readonly completed: Execution[];
	private start: number | undefined;
	private startID: string | undefined;
	private waits: ReturnType<typeof questionWaits> = [];
	private prompt: string | undefined;
	private promptID: string | undefined;
	private hasUser = false;
	private hasSynthetic = false;
	lastIdleId: string | undefined;

	constructor(previous?: ExecutionHistory) {
		this.completed = previous?.completed.slice() ?? [];
		this.lastIdleId = previous?.lastIdleId;
	}

	record(marker: ExecutionMarker, id?: string): void {
		if (marker.type === "synthetic") {
			this.hasSynthetic = true;
			return;
		}
		if (marker.type !== "idle") {
			if (this.start === undefined) {
				this.start = marker.time.created;
				this.startID = id;
			}
			if (marker.type === "assistant")
				this.waits.push(...questionWaits(marker.content));
			if (marker.type === "user") {
				this.hasUser = true;
				if (this.prompt === undefined && marker.text !== undefined) {
					this.prompt = marker.text;
					this.promptID = id;
				}
			}
			return;
		}

		if (this.start !== undefined) {
			this.completed.push({
				start: this.start,
				waits: this.waits,
				end: Math.max(this.start, marker.time.created),
				outcome: marker.outcome,
				id: this.startID,
				prompt: this.prompt,
				promptID: this.promptID,
				background: this.hasSynthetic && !this.hasUser,
			});
		}
		this.waits = [];
		this.start = undefined;
		this.startID = undefined;
		this.prompt = undefined;
		this.promptID = undefined;
		this.hasUser = false;
		this.hasSynthetic = false;
		this.lastIdleId = id;
	}

	get open() {
		if (this.start === undefined) return undefined;
		return {
			start: this.start,
			id: this.startID,
			prompt: this.prompt,
			promptID: this.promptID,
			waits: this.waits,
		};
	}

	totalAt(now: number, since = 0, runningSince?: number): number {
		const closed = this.completed.reduce(
			(total, run) =>
				total +
				timeCoreActiveMs(Math.max(run.start, since), run.end, run.waits),
			0,
		);
		const lastEnd = this.completed.at(-1)?.end ?? 0;
		return (
			closed +
			timeCoreActiveMs(
				Math.max(
					runningSince ?? (this.waits.length ? (this.start ?? now) : now),
					lastEnd,
					since,
				),
				now,
				this.waits,
			)
		);
	}
}

export async function loadExecutionHistory(
	client: Pick<OpenCodeClient, "message">,
	sessionID: string,
	signal: AbortSignal,
	previous?: ExecutionHistory,
): Promise<ExecutionHistory> {
	const markers: { id: string; message: ExecutionMarker }[] = [];
	let cursor: string | undefined;
	let foundCheckpoint = false;
	do {
		const page = await client.message.list(
			cursor
				? { sessionID, cursor, limit: 100 }
				: { sessionID, order: "desc", limit: 100 },
			{ signal },
		);
		for (const message of page.data) {
			if (message.id === previous?.lastIdleId) {
				foundCheckpoint = true;
				break;
			}
			if (message.type === "idle") {
				markers.push({
					id: message.id,
					message: {
						type: message.type,
						time: message.time,
						outcome: message.outcome,
					},
				});
			} else if (
				message.type === "user" ||
				message.type === "assistant" ||
				message.type === "compaction" ||
				message.type === "synthetic"
			) {
				markers.push({
					id: message.id,
					message: {
						type: message.type,
						time: message.time,
						text: message.type === "user" ? message.text : undefined,
						content: message.type === "assistant" ? message.content : undefined,
					},
				});
			}
		}
		cursor = page.cursor.next ?? undefined;
	} while (cursor && !foundCheckpoint);

	const history = new ExecutionHistory(foundCheckpoint ? previous : undefined);
	for (const { id, message } of markers.reverse()) history.record(message, id);
	return history;
}
