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
			finish: end === undefined ? undefined : "stop",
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
	// The root run is 20-21s and the late child 20-23s, so anything that the
	// "probe" subagent adds after 23s shows up on top of 3000 ms.
	async function probe(
		time: { streamed?: number; completed: number },
		content: unknown[] = [],
		api = client(),
	) {
		messages.probe = [
			{
				id: "probe-step",
				type: "assistant",
				time: { created: 23_000, ...time },
				finish: "stop",
				content,
			},
		] as unknown as SessionMessageInfo[];
		children.review = ["nested", "probe"];
		try {
			return (await read("time_list", { limit: 1 }, api)).match(
				/durationMs=\d+/,
			)?.[0];
		} finally {
			delete messages.probe;
			children.review = ["nested"];
		}
	}
	const call = (name: string, state: object, ran = 24_000, stop = 29_000) => ({
		type: "tool",
		name,
		state,
		time: { created: ran, ran, completed: stop },
	});

	it("ends generation with the stream, or where the tools start", async () => {
		const done = { status: "completed" };
		expect(await probe({ streamed: 25_000, completed: 29_000 })).toBe(
			"durationMs=5000",
		);
		expect(
			await probe({ completed: 29_000 }, [call("bash", done, 24_000, 26_000)]),
		).toBe("durationMs=6000");
		expect(await probe({ completed: 29_000 })).toBe("durationMs=9000");
	});

	it("does not return an aborted call through a successful step", async () => {
		const aborted = { status: "error", error: { type: "aborted" } };
		for (const streamed of [24_000, undefined])
			expect(
				await probe({ streamed, completed: 29_000 }, [call("bash", aborted)]),
			).toBe("durationMs=4000");
	});

	it("does not count the wait for a loaded foreground subagent", async () => {
		const wait = (sessionID: string, status: string) =>
			call("subagent", {
				status: "completed",
				metadata: { sessionID, status },
			});
		const step = { streamed: 28_000, completed: 29_000 };
		// generation 23-24s stays, the wait is cut even out of the stream
		expect(await probe(step, [wait("late", "completed")])).toBe(
			"durationMs=4000",
		);
		expect(await probe(step, [wait("unknown", "completed")])).toBe(
			"durationMs=9000",
		);
		expect(await probe(step, [wait("late", "running")])).toBe(
			"durationMs=9000",
		);
	});

	it("does not count CI waits that can be told apart", async () => {
		const done = { status: "completed" };
		const step = { streamed: 24_000, completed: 29_000 };
		const execute = (...tools: string[]) =>
			call("execute", {
				status: "completed",
				metadata: { toolCalls: tools.map((tool) => ({ tool })) },
			});
		for (const wait of [
			call("gitlab-mcp_wait_for_pipeline", done),
			call("gitlab-mcp_wait_for_job", done),
			execute("gitlab-mcp.wait_for_pipeline", "gitlab-mcp.wait_for_job"),
		])
			expect(await probe(step, [wait])).toBe("durationMs=4000");
		for (const work of [
			execute("gitlab-mcp.wait_for_job", "shell"),
			execute(),
			call("bash", done),
		])
			expect(await probe(step, [work])).toBe("durationMs=9000");
	});
	it("reads histories too large to spread into one call", async () => {
		const api = client();
		const list = api.message.list;
		const steps = Array.from({ length: 200_000 }, (_, i) => ({
			id: `step-${i}`,
			type: "assistant",
			time: { created: 23_000, completed: 24_000 },
			finish: "stop",
			content: [],
		}));
		api.message.list = (async (input: Parameters<typeof list>[0]) =>
			input.sessionID === "probe"
				? { data: steps, cursor: {} }
				: list(input)) as typeof list;
		expect(await probe({ completed: 24_000 }, [], api)).toBe("durationMs=4000");
	});
	it("skips the downtime of a step abandoned before a restart", async () => {
		const stale = (rest: object, content: unknown[] = []) => [
			{
				id: "resumed",
				type: "assistant",
				time: { created: 620_000, streamed: 629_000, completed: 630_000 },
				finish: "stop",
				content: [],
			},
			{
				id: "stale",
				type: "assistant",
				time: { created: 23_000, completed: 620_000 },
				content,
				...rest,
			},
		];
		const hung = {
			type: "tool",
			name: "bash",
			state: {
				status: "error",
				error: { type: "aborted", message: "interrupted" },
			},
			time: { created: 24_000, ran: 24_000, completed: 620_000 },
		};
		children.review = ["nested", "restarted"];
		const clock = vi.spyOn(Date, "now").mockReturnValue(700_000);
		try {
			for (const messagesOfStep of [
				// closed by the next step: no stream, finish or error
				stale({}),
				stale({}, [hung]),
				stale({ error: { type: "unknown", message: "Step interrupted" } }),
			]) {
				messages.restarted = messagesOfStep.reverse() as never;
				// 23s of root and late work plus the 9s of the resumed step
				expect(
					await readTimeTool(client(), "time_last", "root", signal),
				).toContain("durationMs=12000");
			}
		} finally {
			clock.mockRestore();
			delete messages.restarted;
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
