import type { OpenCodeClient, SessionMessageInfo } from "@opencode/client";
import { describe, expect, it, vi } from "vitest";
import { readTimeTool } from "../src/opencode-tools.js";

const signal = new AbortController().signal;
const run = (id: string, start: number, end?: number) =>
	[
		{ id, type: "user", time: { created: start }, text: id },
		{
			id: `${id}-step`,
			type: "assistant",
			time: { created: start, completed: end },
			content: [],
		},
		...(end === undefined
			? []
			: [
					{
						id: `${id}-idle`,
						type: "idle",
						time: { created: end },
						outcome: "succeeded",
					},
				]),
	] as SessionMessageInfo[];

const messages: Record<string, SessionMessageInfo[]> = {
	root: [...run("spawn", 1_000, 3_000), ...run("report", 20_000, 21_000)],
	// overlaps the spawning run, then keeps going while the root is idle
	review: run("review", 2_000, 12_000),
	parallel: run("parallel", 5_000, 9_000),
	nested: run("nested", 11_000, 15_000),
	// crosses into the next root run and must not be counted twice
	late: run("late", 19_000, 23_000),
};
const children: Record<string, string[]> = {
	root: ["review", "parallel", "late"],
	review: ["nested"],
};

function client(active: string[] = []) {
	return {
		session: {
			get: async () => ({ id: "root", title: "root" }),
		} as unknown as OpenCodeClient["session"],
		sessions: {
			active: async () =>
				Object.fromEntries(active.map((id) => [id, { type: "running" }])),
			list: async ({ parentID }: { parentID: string }) => ({
				data: (children[parentID] ?? []).map((id) => ({
					id,
					time: { updated: 30_000 },
				})),
				cursor: {},
			}),
		} as unknown as OpenCodeClient["session"],
		message: {
			list: async ({ sessionID }: { sessionID: string }) => ({
				data: [...(messages[sessionID] ?? [])].reverse(),
				cursor: {},
			}),
		} as unknown as OpenCodeClient["message"],
	};
}

async function read(
	tool: "time_list" | "time_last",
	page = {},
	api = client(),
) {
	const clock = vi.spyOn(Date, "now").mockReturnValue(30_000);
	try {
		return await readTimeTool(api, tool, "root", signal, page);
	} finally {
		clock.mockRestore();
	}
}

describe("subagent time", () => {
	it("adds the union of subagent work to the root track that started it", async () => {
		const text = await read("time_list");
		// newest first: 20-23s, then 1-15s plus 19-20s
		expect(text.match(/durationMs=\d+/g)).toEqual([
			"durationMs=3000",
			"durationMs=15000",
		]);
		// the range stretches to the last delegated moment before the next track
		expect(text).toContain("endedAt=1970-01-01T00:00:20.000Z");
	});

	it("follows cursor.next to subagents on later pages", async () => {
		const api = client();
		const cursors: (string | undefined)[] = [];
		api.sessions.list = (async ({
			parentID,
			cursor,
		}: {
			parentID: string;
			cursor?: string;
		}) => {
			if (parentID !== "root") return { data: [], cursor: {} };
			cursors.push(cursor);
			return {
				data: [{ id: cursor ? "late" : "review", time: { updated: 30_000 } }],
				cursor: cursor ? {} : { next: "page-2" },
			};
		}) as unknown as typeof api.sessions.list;
		// the newest track gets its 2s of extra time only from page two
		const text = await read("time_list", { limit: 1 }, api);
		expect(cursors).toEqual([undefined, "page-2"]);
		expect(text).toContain("durationMs=3000");
	});

	it("keeps reasoning finished before a failure, not the stall after it", async () => {
		messages.failed = [
			{
				id: "failed-step",
				type: "assistant",
				time: { created: 22_000, completed: 29_000 },
				error: { type: "provider.transport", message: "timeout" },
				content: [
					{ type: "reasoning", time: { created: 22_000, completed: 24_000 } },
					{
						type: "tool",
						name: "bash",
						state: { status: "error", error: { type: "aborted" } },
						time: { created: 24_000 },
					},
					{ type: "reasoning", time: { created: 24_000, completed: 29_000 } },
				],
			},
		] as unknown as SessionMessageInfo[];
		children.review = ["nested", "failed"];
		try {
			// the root run is 20-21s, the late child 20-23s, reasoning 22-24s
			expect(await read("time_list", { limit: 1 })).toContain(
				"durationMs=4000",
			);
		} finally {
			delete messages.failed;
			children.review = ["nested"];
		}
	});
	it("counts a running tool while waiting on a retry, but no stale step", async () => {
		const running = (id: string, created: number) => ({
			id,
			type: "assistant",
			time: { created },
			retry: { attempt: 1 },
			content: [
				{
					type: "tool",
					name: "bash",
					state: { status: "running" },
					time: { created, ran: created },
				},
			],
		});
		messages.busy = [
			running("stale", 22_000),
			running("live", 25_000),
		] as unknown as SessionMessageInfo[];
		children.review = ["nested", "busy"];
		try {
			// 20-23s for the root and late child, then 25-30s for the live tool
			expect(await read("time_list", { limit: 1 }, client(["busy"]))).toContain(
				"durationMs=8000",
			);
		} finally {
			delete messages.busy;
			children.review = ["nested"];
		}
	});
	it("runs an unfinished step to now only while it is active", async () => {
		messages.crashed = run("crashed", 22_000);
		children.review = ["nested", "crashed"];
		try {
			const last = async (active: string[]) =>
				(await read("time_list", { limit: 1 }, client(active))).match(
					/durationMs=\d+/,
				)?.[0];
			expect(await last([])).toBe("durationMs=3000");
			// 20-30s: the root run, the late child and the still working one
			expect(await last(["crashed"])).toBe("durationMs=10000");
		} finally {
			delete messages.crashed;
			children.review = ["nested"];
		}
	});

	it("keeps the same numbers on a single page and in time_last", async () => {
		expect(
			(await read("time_list", { offset: 1 })).match(/durationMs=\d+/g),
		).toEqual(["durationMs=15000"]);
		expect((await read("time_last")).match(/durationMs=\d+/g)).toEqual([
			"durationMs=3000",
		]);
	});
});
