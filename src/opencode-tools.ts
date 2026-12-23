import type { OpenCodeClient } from "@opencode/client";
import type { Plugin } from "@opencode/plugin";
import { formatLastTrack, formatTracksList } from "./format.js";
import {
	type CacheStore,
	openCache,
	type SessionCache,
} from "./opencode-cache.js";
import { ExecutionHistory, loadExecutionHistory } from "./opencode-history.js";
import {
	activeSegments,
	clip,
	loadSubagentSegments,
	type Segment,
	unionMs,
} from "./opencode-subagents.js";
import { titleFromPrompt, titleFromSessionName } from "./title.js";
import type { Interval } from "./types.js";

type SessionReader = Pick<Plugin.Context, "session">["session"];
type TimeTool = "time_list" | "time_last";

type Session = Awaited<ReturnType<SessionReader["get"]>>;

async function loadRootHistory(
	message: OpenCodeClient["message"],
	session: Session,
	cache: SessionCache,
	signal: AbortSignal,
): Promise<ExecutionHistory> {
	const revert = JSON.stringify(session.revert ?? null);
	const cached = await cache.read<{
		revert: string;
		lastIdleId: string;
		completed: ExecutionHistory["completed"];
	}>(session.id);
	const previous = new ExecutionHistory();
	if (cached?.revert === revert) {
		for (const run of cached.completed) previous.completed.push(run);
		previous.lastIdleId = cached.lastIdleId;
	}
	const history = await loadExecutionHistory(
		{ message },
		session.id,
		signal,
		previous,
	);
	if (history.lastIdleId && history.lastIdleId !== previous.lastIdleId)
		await cache.write(session.id, {
			revert,
			lastIdleId: history.lastIdleId,
			// only the first line is ever shown as a title
			completed: history.completed.map((run) => ({
				...run,
				prompt: run.prompt?.trimStart().split("\n", 1)[0]?.slice(0, 200),
			})),
		});
	return history;
}
export async function readTimeTool(
	client: {
		session: Pick<SessionReader, "get" | "context">;
		message?: OpenCodeClient["message"];
		sessions?: Pick<OpenCodeClient["session"], "list" | "active">;
		storage?: CacheStore;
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

	const cache = openCache(client.storage, session.id);
	const history = client.message
		? await loadRootHistory(client.message, session, cache, signal)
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
	});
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
	const open = history.open;
	const now = Date.now();
	const runs: (NonNullable<typeof open> & { end?: number })[] = [
		...history.completed,
		...(open ? [open] : []),
	];
	const count = tool === "time_list" ? runs.length : history.completed.length;
	const end = Math.max(0, count - (tool === "time_list" ? offset : 0));
	const begin = Math.max(0, end - (tool === "time_list" ? limit : 1));
	const first = runs[begin];
	const subagents =
		client.message && client.sessions && first && end > begin
			? await loadSubagentSegments(
					{ session: client.sessions, message: client.message },
					session.id,
					first.start,
					now,
					signal,
					cache,
				)
			: [];
	// Subagent time belongs to the root run it falls after, up to the next one.
	let openMs = 0;
	const intervals = runs.slice(begin, end).map((run, index): Interval => {
		const next = runs[begin + index + 1]?.start ?? now;
		const delegated: Segment[] = clip(subagents, run.start, next);
		const ms = unionMs([
			...activeSegments(run.start, run.end ?? now, run.waits),
			...delegated,
		]);
		const interval = toInterval(run);
		if (run.end === undefined) {
			openMs = ms;
			return interval;
		}
		const last = delegated.reduce(
			(latest, [, stop]) => Math.max(latest, stop),
			run.end,
		);
		return {
			...interval,
			endedAt: new Date(last).toISOString(),
			durationMs: ms,
		};
	});
	const latest = intervals.at(-1);
	const text =
		tool === "time_list"
			? formatTracksList(intervals, {
					refOffset: offset,
					openElapsedMs: () => openMs,
				})
			: latest
				? formatLastTrack(latest)
				: "Нет треков";
	const result =
		tool === "time_list" && begin > 0
			? `${text}\nOlder tracks: time_list(offset=${offset + limit})`
			: text;
	return client.message && client.sessions
		? result
		: `${result}\n\nПолная история недоступна на этом сервере. Показаны только треки из текущего контекста OpenCode.`;
}
