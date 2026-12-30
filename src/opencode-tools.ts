import type { OpenCodeClient } from "@opencode/client";
import type { Plugin } from "@opencode/plugin";
import { formatLastTrack, formatTracksList } from "./format.js";
import { digest, openCache, type SessionCache } from "./opencode-cache.js";
import { ExecutionHistory, loadExecutionHistory } from "./opencode-history.js";
import {
	activeSegments,
	type CachedHistory,
	clip,
	loadSessionSegments,
	loadSubagentSegments,
	type Segment,
	unionMs,
} from "./opencode-subagents.js";
import {
	linksFromPrompt,
	titleFromPrompt,
	titleFromSessionName,
} from "./title.js";
import type { Interval } from "./types.js";

type SessionReader = Pick<Plugin.Context, "session">["session"];
type TimeTool = "time_list" | "time_last";

type Session = Awaited<ReturnType<SessionReader["get"]>>;

type Run = NonNullable<ExecutionHistory["open"]>;

type RootCache = {
	revert: string;
	lastIdleId: string;
	completed: ExecutionHistory["completed"];
	work?: CachedHistory;
};

// Prompt text is never cached on disk. A restored run fetches it again and
// keeps only derived metadata for the life of the process.
type PromptDetails = { title?: string; links: string[] };
const promptDetails = new Map<string, PromptDetails>();

function detailsFromPrompt(prompt: string): PromptDetails {
	return { title: titleFromPrompt(prompt), links: linksFromPrompt(prompt) };
}

async function loadPrompt(
	sessions: Pick<OpenCodeClient["session"], "message"> | undefined,
	sessionID: string,
	run: Run,
	signal: AbortSignal,
): Promise<PromptDetails | undefined> {
	const id = run.promptID;
	if (run.prompt !== undefined) return detailsFromPrompt(run.prompt);
	if (!id || !sessions) return undefined;
	const known = promptDetails.get(id);
	if (known !== undefined) return known;
	try {
		const message = await sessions.message.get(
			{ sessionID, messageID: id },
			{ signal },
		);
		if (message.type !== "user") return undefined;
		const details = detailsFromPrompt(message.text);
		if (promptDetails.size >= 5000) promptDetails.clear();
		promptDetails.set(id, details);
		return details;
	} catch {
		signal.throwIfAborted();
		return undefined;
	}
}

async function loadRootHistory(
	message: OpenCodeClient["message"],
	session: Session,
	cache: SessionCache,
	signal: AbortSignal,
): Promise<ExecutionHistory> {
	const revert = digest(session.revert);
	const cached = cache.read<RootCache>(session.id);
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
		cache.write(session.id, {
			revert,
			lastIdleId: history.lastIdleId,
			completed: history.completed.map(({ prompt, ...run }) => run),
			work: cached?.revert === revert ? cached.work : undefined,
		});
	return history;
}

async function loadRootWork(
	client: Parameters<typeof readTimeTool>[0],
	session: Session,
	cache: SessionCache,
	loaded: ReadonlySet<string>,
	now: number,
	signal: AbortSignal,
	lastIdleId: string | undefined,
): Promise<Segment[]> {
	if (!client.message) return [];
	const revert = digest(session.revert);
	const stamp = digest([
		(session as { time?: unknown }).time,
		session.revert,
		lastIdleId,
	]);
	const children = [...loaded].filter((id) => id !== session.id).sort();
	const basis = digest([session.revert, children]);
	const cached = cache.read<RootCache>(session.id);
	const previous =
		cached?.revert === revert && cached.work?.basis === basis
			? cached.work
			: undefined;
	const running = client.sessions
		? session.id in (await client.sessions.active({ signal }))
		: false;
	if (previous && !running && previous.closed && previous.stamp === stamp)
		return previous.segments;
	const work = await loadSessionSegments(
		client.message,
		session.id,
		running,
		loaded,
		now,
		signal,
		previous,
	);
	if (cached?.revert === revert && cached.lastIdleId)
		cache.write(session.id, {
			...cached,
			work: {
				stamp,
				basis,
				anchor: work.anchor,
				closed: work.closed,
				segments: work.settled,
			},
		});
	return work.all;
}

export async function readTimeTool(
	client: {
		session: Pick<SessionReader, "get" | "context">;
		message?: OpenCodeClient["message"];
		sessions?: Pick<OpenCodeClient["session"], "list" | "active" | "message">;
		cacheFile?: string;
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

	const cache = await openCache(client.cacheFile, session.id);
	try {
		return await report(client, tool, session, cache, signal, page);
	} finally {
		cache.close();
	}
}

async function report(
	client: Parameters<typeof readTimeTool>[0],
	tool: TimeTool,
	session: Session,
	cache: SessionCache,
	signal: AbortSignal,
	page: { offset?: number; limit?: number },
): Promise<string> {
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
		prompt: PromptDetails | undefined,
	): Interval => ({
		id: run.id ?? `${session.id}:${run.start}`,
		sessionId: session.id,
		rootSessionId: session.id,
		agentId: session.id,
		agentKind: "main",
		parentIntervalId: null,
		parentAgentId: null,
		title:
			prompt?.title ?? titleFromSessionName(session.title ?? "", session.id),
		...(prompt?.links.length ? { links: prompt.links } : {}),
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
	const delegated =
		client.message && client.sessions && first && end > begin
			? await loadSubagentSegments(
					{ session: client.sessions, message: client.message },
					session.id,
					first.start,
					now,
					signal,
					cache,
				)
			: { segments: [] as Segment[], loaded: new Set([session.id]) };
	const rootWork =
		client.message && first && end > begin
			? await loadRootWork(
					client,
					session,
					cache,
					delegated.loaded,
					now,
					signal,
					history.lastIdleId,
				)
			: undefined;
	const prompts = await Promise.all(
		runs
			.slice(begin, end)
			.map((run) => loadPrompt(client.sessions, session.id, run, signal)),
	);
	// Subagent time belongs to the root run it falls after, up to the next one.
	let openMs = 0;
	const intervals = runs.slice(begin, end).map((run, index): Interval => {
		const next = runs[begin + index + 1]?.start ?? now;
		const own: Segment[] = rootWork
			? clip(rootWork, run.start, next)
			: activeSegments(run.start, run.end ?? now, run.waits);
		const extra: Segment[] = clip(delegated.segments, run.start, next);
		const ms = unionMs([...own, ...extra]);
		const interval = toInterval(run, prompts[index]);
		if (run.end === undefined) {
			openMs = ms;
			return interval;
		}
		const last = extra.reduce(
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
