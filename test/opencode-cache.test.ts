import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { OpenCodeClient, SessionMessageInfo } from "@opencode/client";
import { describe, expect, it, vi } from "vitest";
import {
	dropStorageCache,
	forgetDeleted,
	openCache,
} from "../src/opencode-cache.js";
import { readTimeTool } from "../src/opencode-tools.js";

const signal = new AbortController().signal;

// A turn of `seconds` with one confirmed step.
const turn = (id: string, at: number, seconds: number) =>
	[
		{
			id,
			type: "user",
			time: { created: at * 1000 },
			text: `secret ${id}\nhttps://gitlab.example.test/group/project/-/merge_requests/${id === "r2" ? "54" : "1"}`,
		},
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

interface FakeSession {
	parent: string;
	updated: number;
	idle?: number;
	revert?: object;
}

function world() {
	const messages: Record<string, SessionMessageInfo[]> = {
		root: [...turn("r1", 0, 1), ...turn("r2", 100, 1)],
		a: [...turn("a1", 1, 10), ...turn("a2", 101, 10)],
		b: turn("b1", 20, 5),
	};
	const sessions: Record<string, FakeSession> = {
		a: { parent: "root", updated: 111_000, idle: 111_000 },
		b: { parent: "root", updated: 25_000, idle: 25_000 },
	};
	const reads: string[] = [];
	const lists: string[] = [];
	const gets: string[] = [];
	const running: string[] = [];
	const cacheFile = join(mkdtempSync(join(tmpdir(), "time-")), "d", "cache.db");
	const api = {
		session: {
			get: async () => ({ id: "root", title: "root" }),
		} as unknown as OpenCodeClient["session"],
		sessions: {
			active: async () =>
				Object.fromEntries(running.map((id) => [id, { type: "running" }])),
			list: async ({ parentID }: { parentID: string }) => {
				lists.push(parentID);
				return {
					data: Object.entries(sessions)
						.filter(([, info]) => info.parent === parentID)
						.map(([id, { revert, updated, idle }]) => ({
							id,
							revert,
							time: { updated, idle },
						})),
					cursor: {},
				};
			},
			message: {
				get: async ({ messageID }: { messageID: string }) => {
					gets.push(messageID);
					return messages.root?.find(({ id }) => id === messageID);
				},
			},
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
	async function read(cached = true, tool = readTimeTool) {
		const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		reads.length = 0;
		lists.length = 0;
		gets.length = 0;
		try {
			return await tool(
				cached ? { ...api, cacheFile } : api,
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
		const listed = lists.slice().sort();
		expect(warm).toBe(await read(false));
		return { ...calls, listed };
	}
	const rows = () => {
		const db = new DatabaseSync(cacheFile);
		try {
			return db
				.prepare("SELECT session FROM node ORDER BY session")
				.all()
				.map((row) => row.session);
		} finally {
			db.close();
		}
	};
	const sql = (query: string) => {
		const db = new DatabaseSync(cacheFile);
		db.exec(query);
		db.close();
	};
	const cold = { root: 6, a: 3, b: 2, listed: ["a", "b", "root"] };
	return {
		messages,
		sessions,
		running,
		cacheFile,
		gets,
		read,
		parity,
		rows,
		sql,
		cold,
	};
}

describe("history cache", () => {
	it("reads only the tail when warm and nothing for unchanged subagents", async () => {
		const w = world();
		expect(await w.parity()).toEqual(w.cold);
		const warm = { root: 1, a: 0, b: 0, listed: ["root"] };
		expect(await w.parity()).toEqual(warm);
		w.messages.a?.push(...turn("a3", 200, 7));
		w.sessions.a = { parent: "root", updated: 207_000, idle: 207_000 };
		// the new turn and the previous idle fit into two pages
		expect(await w.parity()).toEqual({ ...warm, a: 2, listed: ["a", "root"] });
		w.messages.root?.push(...turn("r3", 300, 2));
		expect(await w.parity()).toEqual({ ...warm, root: 4 });
	});

	it("finds subagents spawned deeper and keeps listing their parents", async () => {
		const w = world();
		await w.read();
		w.messages.c = turn("c1", 120, 30);
		w.sessions.c = { parent: "b", updated: 150_000, idle: 150_000 };
		w.sessions.b = { parent: "root", updated: 150_000, idle: 25_000 };
		expect((await w.parity()).listed).toEqual(["b", "c", "root"]);
		expect((await w.parity()).listed).toEqual(["b", "root"]);
		delete w.sessions.c;
		await w.parity();
		expect(w.rows()).toEqual(["a", "b", "root"]);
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
		expect((await w.parity()).listed).toContain("a");
	});

	it("keeps the earlier turns through a compaction", async () => {
		const w = world();
		await w.read();
		w.messages.a?.push({
			id: "compaction",
			type: "compaction",
			time: { created: 300_000 },
		} as unknown as SessionMessageInfo);
		w.sessions.a = { parent: "root", updated: 300_000, idle: 111_000 };
		expect((await w.parity()).a).toBe(1);
	});

	it("drops what a revert or a deletion removed", async () => {
		const w = world();
		await w.read();
		const reverted = { parent: "root", revert: { messageID: "x" } };
		w.messages.a = turn("a1", 1, 10);
		w.sessions.a = { ...reverted, updated: 400_000, idle: 11_000 };
		w.messages.root = turn("r1", 0, 1);
		await w.parity();
		// rewritten without a revert marker: the cached idle is simply gone
		w.messages.a = turn("a9", 2, 3);
		w.sessions.a = { ...reverted, updated: 500_000, idle: 5_000 };
		await w.parity();
		delete w.sessions.b;
		await w.parity();
		expect(w.rows()).toEqual(["a", "root"]);
	});

	it("forgets deleted sessions reported by the server and expired ones", async () => {
		const w = world();
		await w.read();
		await forgetDeleted(
			{
				subscribe: async function* () {
					yield { type: "session.deleted", data: { sessionID: "a" } };
				},
			} as unknown as Parameters<typeof forgetDeleted>[0],
			w.cacheFile,
			signal,
		);
		expect(w.rows()).toEqual(["b", "root"]);
		w.sql("UPDATE node SET used = 0");
		(await openCache(w.cacheFile, "other")).close();
		expect(w.rows()).toEqual([]);
	});

	it("keeps no message text and only owner access", async () => {
		const w = world();
		await w.read();
		const db = new DatabaseSync(w.cacheFile);
		db.prepare("SELECT count(*) FROM node").get();
		const dir = join(w.cacheFile, "..");
		for (const name of readdirSync(dir)) {
			expect(statSync(join(dir, name)).mode & 0o777).toBe(0o600);
			expect(readFileSync(join(dir, name)).includes("secret")).toBe(false);
		}
		expect(statSync(dir).mode & 0o777).toBe(0o700);
		db.close();
	});

	it("restores titles after a restart and matches the uncached list", async () => {
		const w = world();
		const first = await w.read();
		expect(first).toContain("secret r2");
		expect(first).toContain(
			"links=https://gitlab.example.test/group/project/-/merge_requests/54",
		);
		vi.resetModules();
		const restarted = await import("../src/opencode-tools.js");
		expect(await w.read(true, restarted.readTimeTool)).toBe(first);
		expect(w.gets.sort()).toEqual(["r1", "r2"]);
		expect(await w.read(true, restarted.readTimeTool)).toBe(first);
		expect(w.gets).toEqual([]);
	});

	it("ignores entries of another release", async () => {
		const w = world();
		await w.read();
		w.sql("UPDATE node SET release = '0.0.0'");
		expect(await w.parity()).toEqual(w.cold);
	});

	it("rebuilds a damaged file and an older schema", async () => {
		const w = world();
		await w.read();
		w.sql("PRAGMA user_version = 0");
		expect(await w.parity()).toEqual(w.cold);
		writeFileSync(w.cacheFile, "not a database ".repeat(100));
		expect(await w.parity()).toEqual(w.cold);
		expect((await w.parity()).root).toBe(1);
	});

	it("reads everything when the file is locked, newer or unusable", async () => {
		const w = world();
		await w.read();
		w.sql("PRAGMA user_version = 99");
		expect(await w.parity()).toEqual(w.cold);
		expect(w.rows()).toEqual(["a", "b", "root"]);
		w.sql("PRAGMA user_version = 2");
		const lock = new DatabaseSync(w.cacheFile);
		lock.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE");
		expect(await w.parity()).toEqual(w.cold);
		lock.close();
		expect((await w.parity()).root).toBe(1);
		const blocked = world();
		writeFileSync(join(blocked.cacheFile, ".."), "");
		expect(await blocked.parity()).toEqual(blocked.cold);
	});

	it("removes the earlier plugin storage cache", async () => {
		const stored = new Set(["history/root/a", "history/root/root", "other"]);
		await dropStorageCache({
			scan: async ({ prefix }: { prefix: string }) => ({
				entries: [...stored]
					.filter((key) => key.startsWith(prefix))
					.map((key) => ({ key, value: null })),
			}),
			remove: async (key: string) => void stored.delete(key),
		} as unknown as Parameters<typeof dropStorageCache>[0]);
		expect([...stored]).toEqual(["other"]);
	});
});
