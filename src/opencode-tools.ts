import type { OpenCodeClient } from "@opencode/client";
import type { Plugin } from "@opencode/plugin";
import { activeMs } from "../plugins/time-extension/tracks.js";
import { formatLastTrack, formatTracksList } from "./format.js";
import { ExecutionHistory, loadExecutionHistory } from "./opencode-history.js";
import { titleFromPrompt, titleFromSessionName } from "./title.js";
import type { Interval } from "./types.js";

type SessionReader = Pick<Plugin.Context, "session">["session"];
type TimeTool = "time_list" | "time_last";

export async function readTimeTool(
	client: {
		session: Pick<SessionReader, "get" | "context">;
		message?: OpenCodeClient["message"];
	},
	tool: TimeTool,
	sessionID: string,
	signal: AbortSignal,
	page: { offset?: number; limit?: number } = {},
): Promise<string> {
	let session = await client.session.get({ sessionID }, { signal });
	const seen = new Set([session.id]);
	while (session.parentID) {
		if (seen.has(session.parentID))
			throw new Error("OpenCode session ancestry is cyclic");
		session = await client.session.get(
			{ sessionID: session.parentID },
			{ signal },
		);
		seen.add(session.id);
	}

	const history = client.message
		? await loadExecutionHistory(
				{ message: client.message },
				session.id,
				signal,
			)
		: new ExecutionHistory();
	if (!client.message) {
		const messages = await client.session.context(
			{ sessionID: session.id },
			{ signal },
		);
		for (const message of messages) {
			if (
				message.type === "user" ||
				message.type === "assistant" ||
				message.type === "compaction" ||
				message.type === "idle"
			) {
				history.record(message, message.id);
			}
		}
	}
	const toInterval = (
		run: NonNullable<typeof history.open> & { end?: number },
	): Interval => ({
		id: run.id ?? `${session.id}:${run.start}`,
		sessionId: session.id,
		rootSessionId: session.id,
		agentId: session.id,
		agentKind: "main",
		parentIntervalId: null,
		parentAgentId: null,
		title:
			titleFromPrompt(run.prompt ?? "") ??
			titleFromSessionName(session.title ?? "", session.id),
		generation: 0,
		startedAt: new Date(run.start).toISOString(),
		endedAt:
			run.end === undefined ? undefined : new Date(run.end).toISOString(),
		monoStart: 0,
		durationMs:
			run.end === undefined
				? undefined
				: activeMs(run.start, run.end, run.waits),
	});
	const intervals = history.completed.map(toInterval);
	const latest = intervals.at(-1);
	const open = history.open;
	if (tool === "time_list" && open) intervals.push(toInterval(open));
	const now = Date.now();
	const { offset = 0, limit = 15 } = page;
	if (
		!Number.isSafeInteger(offset) ||
		offset < 0 ||
		!Number.isSafeInteger(limit) ||
		limit < 1 ||
		limit > 100
	) {
		throw new Error("Expected offset >= 0 and limit 1..100");
	}
	const end = Math.max(0, intervals.length - offset);
	const begin = Math.max(0, end - limit);
	const text =
		tool === "time_list"
			? formatTracksList(intervals.slice(begin, end), {
					refOffset: offset,
					openElapsedMs: () =>
						open ? activeMs(open.start, now, open.waits) : 0,
				})
			: latest
				? formatLastTrack(latest)
				: "Нет треков";
	const result =
		tool === "time_list" && begin > 0
			? `${text}\nOlder tracks: time_list(offset=${offset + limit})`
			: text;
	return client.message
		? result
		: `${result}\n\nПолная история недоступна на этом сервере. Показаны только треки из текущего контекста OpenCode.`;
}
