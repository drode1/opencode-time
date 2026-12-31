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
} from "./opencode-subagents.js";
import { type TimeSegment as Segment, timeCoreUnions } from "./sidecar.js";
import {
	linksFromPrompt,
	titleFromPrompt,
	titleFromSessionName,
} from "./title.js";
import type { Track } from "./types.js";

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

// The runs and the work of the root come from the same pages: ask once, so that
// both also see the same moment.
function readOnce(
	message: OpenCodeClient["message"],
): OpenCodeClient["message"] {
	const pages = new Map<string, ReturnType<typeof message.list>>();
	return {
		list(input, options) {
			const key = input.cursor ?? "";
			const page = pages.get(key) ?? message.list(input, options);
			pages.set(key, page);
			return page;
		},
	};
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
	const message = client.message && readOnce(client.message);
	const history = message
		? await loadRootHistory(message, session, cache, signal)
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
		message && first && end > begin
			? await loadRootWork(
					{ ...client, message },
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
	// Older turns are not listed: drop their steps before the pass for each run.
	const since = first?.start ?? now;
	const rootSteps = rootWork && clip(rootWork, since, Infinity);
	const delegatedSteps = clip(delegated.segments, since, Infinity);
	// Subagent time belongs to the root run it falls after, up to the next one.
	const work = runs.slice(begin, end).map((run, index) => {
		const next = runs[begin + index + 1]?.start ?? now;
		const own: Segment[] = rootSteps
			? clip(rootSteps, run.start, next)
			: activeSegments(run.start, run.end ?? now, run.waits);
		const extra: Segment[] = clip(delegatedSteps, run.start, next);
		return { run, extra, all: own.concat(extra) };
	});
	const totals = await timeCoreUnions(
		work.map(({ all }) => all),
		signal,
	);
	const tracks = work.map(({ run, extra }, index): Track => {
		const prompt = prompts[index];
		const last = extra.reduce(
			(latest, [, stop]) => Math.max(latest, stop),
			run.end ?? now,
		);
		return {
			id: run.id ?? `${session.id}:${run.start}`,
			title:
				prompt?.title ?? titleFromSessionName(session.title ?? "", session.id),
			links: prompt?.links,
			startedAt: new Date(run.start).toISOString(),
			endedAt: run.end === undefined ? undefined : new Date(last).toISOString(),
			durationMs: totals[index] ?? 0,
		};
	});
	const latest = tracks.at(-1);
	const text =
		tool === "time_list"
			? formatTracksList(tracks, offset)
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
