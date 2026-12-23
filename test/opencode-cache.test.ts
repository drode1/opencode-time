import type { OpenCodeClient, SessionMessageInfo } from "@opencode/client";
import { describe, expect, it, vi } from "vitest";
import type { CacheStore } from "../src/opencode-cache.js";
import { readTimeTool } from "../src/opencode-tools.js";

const signal = new AbortController().signal;

// A turn of `seconds` with one confirmed step.
const turn = (id: string, at: number, seconds: number) =>
	[
		{ id, type: "user", time: { created: at * 1000 }, text: id },
		{
			id: `${id}-step`,
			type: "assistant",
			time: { created: at * 1000, completed: (at + seconds) * 1000 },
			finish: "stop",
			content: [],
		},
		{
			id: `${id}-idle`,
			type: "idle",
			time: { created: (at + seconds) * 1000 },
			outcome: "succeeded",
		},
	] as unknown as SessionMessageInfo[];

function world() {
	const messages: Record<string, SessionMessageInfo[]> = {
		root: [...turn("r1", 0, 1), ...turn("r2", 100, 1)],
		a: [...turn("a1", 1, 10), ...turn("a2", 101, 10)],
		b: turn("b1", 20, 5),
	};
	const sessions: Record<
		string,
		{ updated: number; idle?: number; revert?: object }
	> = {
		a: { updated: 111_000, idle: 111_000 },
		b: { updated: 25_000, idle: 25_000 },
	};
	const stored = new Map<string, string>();
	const reads: string[] = [];
	const running: string[] = [];
	// values cross the storage as JSON, so each read is what a restart would see
	const storage: CacheStore = {
		get: async (key) => {
			const value = stored.get(key);
			return value === undefined ? undefined : JSON.parse(value);
		},
		set: async (key, value) => {
			stored.set(key, JSON.stringify(value));
		},
		remove: async (key) => {
			stored.delete(key);
		},
		scan: async ({ prefix }) => ({
			entries: [...stored.keys()]
				.filter((key) => key.startsWith(prefix))
				.map((key) => ({ key, value: null })),
		}),
	};
	const api = {
		session: {
			get: async () => ({ id: "root", title: "root" }),
		} as unknown as OpenCodeClient["session"],
		sessions: {
			active: async () =>
				Object.fromEntries(running.map((id) => [id, { type: "running" }])),
			list: async ({ parentID }: { parentID: string }) => ({
				data:
					parentID === "root"
						? Object.entries(sessions).map(
								([id, { revert, updated, idle }]) => ({
									id,
									revert,
									time: { updated, idle },
								}),
							)
						: [],
				cursor: {},
			}),
		} as unknown as OpenCodeClient["session"],
		// two messages a page, so that a tail read is visible in the call count
		message: {
			list: async ({
				sessionID,
				cursor,
			}: {
				sessionID: string;
				cursor?: string;
			}) => {
				reads.push(sessionID);
				const [id, from] = cursor?.split(":") ?? [sessionID, "0"];
				const all = [...(messages[id as string] ?? [])].reverse();
				const next = Number(from) + 2;
				return {
					data: all.slice(Number(from), next),
					cursor: next < all.length ? { next: `${id}:${next}` } : {},
				};
			},
		} as unknown as OpenCodeClient["message"],
	};
	async function read(cached = true) {
		const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		reads.length = 0;
		try {
			return await readTimeTool(
				cached ? { ...api, storage } : api,
				"time_list",
				"root",
				signal,
			);
		} finally {
			clock.mockRestore();
		}
	}
	const count = (id: string) => reads.filter((read) => read === id).length;
	// every warm result has to equal an uncached one
	async function parity() {
		const warm = await read();
		const calls = { root: count("root"), a: count("a"), b: count("b") };
		expect(warm).toBe(await read(false));
		return calls;
	}
	return { messages, sessions, stored, running, storage, api, read, parity };
}

describe("history cache", () => {
	it("reads only the tail when warm and nothing for unchanged subagents", async () => {
		const w = world();
		expect(await w.parity()).toEqual({ root: 3, a: 3, b: 2 });
		expect(await w.parity()).toEqual({ root: 1, a: 0, b: 0 });
		w.messages.a?.push(...turn("a3", 200, 7));
		w.sessions.a = { updated: 207_000, idle: 207_000 };
		// the new turn and the previous idle fit into two pages
		expect(await w.parity()).toEqual({ root: 1, a: 2, b: 0 });
		w.messages.root?.push(...turn("r3", 300, 2));
		expect(await w.parity()).toEqual({ root: 2, a: 0, b: 0 });
	});

	it("rereads unfinished and running turns", async () => {
		const w = world();
		w.messages.b?.push(...turn("b2", 30, 5).slice(0, 2));
		await w.read();
		expect((await w.parity()).b).toBeGreaterThan(0);
		w.running.push("a");
		w.messages.a?.push({
			id: "live",
			type: "assistant",
			time: { created: 500_000 },
			content: [],
		} as unknown as SessionMessageInfo);
		expect((await w.parity()).a).toBeGreaterThan(0);
		expect((await w.parity()).a).toBeGreaterThan(0);
	});

	it("keeps the earlier turns through a compaction", async () => {
		const w = world();
		await w.read();
		w.messages.a?.push({
			id: "compaction",
			type: "compaction",
			time: { created: 300_000 },
		} as unknown as SessionMessageInfo);
		w.sessions.a = { updated: 300_000, idle: 111_000 };
		expect((await w.parity()).a).toBe(1);
	});

	it("drops what a revert or a deletion removed", async () => {
		const w = world();
		await w.read();
		w.messages.a = turn("a1", 1, 10);
		w.sessions.a = { updated: 400_000, idle: 11_000, revert: { id: "x" } };
		w.messages.root = turn("r1", 0, 1);
		await w.parity();
		// rewritten without a revert marker: the cached idle is simply gone
		w.messages.a = turn("a9", 2, 3);
		w.sessions.a = { updated: 500_000, idle: 5_000, revert: { id: "x" } };
		await w.parity();
		delete w.sessions.b;
		await w.parity();
		expect([...w.stored.keys()].sort()).toEqual([
			"history/root/a",
			"history/root/root",
		]);
	});

	it("ignores entries of another version and storage failures", async () => {
		const w = world();
		await w.read();
		for (const [key, value] of w.stored)
			w.stored.set(
				key,
				JSON.stringify({ ...JSON.parse(value), version: "0.0.0" }),
			);
		expect(await w.parity()).toEqual({ root: 3, a: 3, b: 2 });
		const fail = async () => {
			throw new Error("storage unavailable");
		};
		Object.assign(w.storage, {
			get: fail,
			set: fail,
			remove: fail,
			scan: fail,
		});
		expect(await w.parity()).toEqual({ root: 3, a: 3, b: 2 });
	});
});
