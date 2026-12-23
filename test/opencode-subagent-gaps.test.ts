import type { OpenCodeClient, SessionMessageInfo } from "@opencode/client";
import { describe, expect, it, vi } from "vitest";
import { readTimeTool } from "../src/opencode-tools.js";

const signal = new AbortController().signal;
const model = { id: "model", providerID: "provider" };
const sec = (value: number) => value * 1_000;

const user = (id: string, at: number): SessionMessageInfo => ({
	id,
	type: "user",
	time: { created: sec(at) },
	text: id,
});
const idle = (id: string, at: number): SessionMessageInfo => ({
	id,
	type: "idle",
	time: { created: sec(at) },
	outcome: "succeeded",
});

type Assistant = Extract<SessionMessageInfo, { type: "assistant" }>;
const step = (
	id: string,
	created: number,
	completed: number | undefined,
	rest: Partial<Assistant> = {},
): SessionMessageInfo => ({
	id,
	type: "assistant",
	agent: "general",
	model,
	content: [],
	...rest,
	time: {
		created: sec(created),
		completed: completed === undefined ? undefined : sec(completed),
	},
});
const answer = (id: string, created: number, completed: number) =>
	step(id, created, completed, {
		content: [{ type: "text", text: "ok" }],
		finish: "stop",
	});

type Tool = Extract<Assistant["content"][number], { type: "tool" }>;
const tool = (
	name: string,
	ran: number,
	completed: number,
	state: Tool["state"] = {
		status: "completed",
		input: {},
		content: [{ type: "text", text: "ok" }],
	},
): Tool => ({
	type: "tool",
	id: `call-${name}`,
	name,
	state,
	time: { created: sec(ran), ran: sec(ran), completed: sec(completed) },
});

// The root works for one second, so anything above it is delegated time.
const root = [user("root", 0), idle("root-idle", 1)];

async function durationSeconds(
	children: Record<string, SessionMessageInfo[]>,
	rootMessages = root,
) {
	const messages: Record<string, SessionMessageInfo[]> = {
		root: rootMessages,
		...children,
	};
	const api = {
		session: {
			get: async () => ({ id: "root", title: "root" }),
		} as unknown as OpenCodeClient["session"],
		sessions: {
			active: async () => ({}),
			list: async ({ parentID }: { parentID: string }) => ({
				data:
					parentID === "root"
						? Object.keys(children).map((id) => ({
								id,
								time: { updated: sec(1_000) },
							}))
						: [],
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
	const clock = vi.spyOn(Date, "now").mockReturnValue(sec(1_000));
	try {
		const text = await readTimeTool(api, "time_last", "root", signal);
		return Number(text.match(/durationMs=(\d+)/)?.[1]) / 1_000;
	} finally {
		clock.mockRestore();
	}
}

describe("gaps in subagent time", () => {
	it("skips the wait between completed steps", async () => {
		// a retry rewrites time.created, leaving only the hole between steps
		const child = [
			user("child", 10),
			answer("first", 10, 20),
			answer("retried", 80, 90),
			idle("child-idle", 90),
		];
		expect(await durationSeconds({ child })).toBe(1 + 20);
	});

	it("skips the downtime before a stale tool call was settled", async () => {
		const child = [
			user("child", 10),
			answer("first", 10, 20),
			step("stale", 20, undefined, {
				content: [
					tool("bash", 20, 620, {
						status: "error",
						input: {},
						error: {
							type: "aborted",
							message: "Tool execution interrupted: bash",
						},
					}),
				],
			}),
			answer("resumed", 620, 630),
			idle("child-idle", 630),
		];
		expect(await durationSeconds({ child })).toBe(1 + 20);
	});

	it("skips a transport timeout that generated nothing", async () => {
		const child = [
			user("child", 10),
			answer("first", 10, 20),
			step("timeout", 20, 620, {
				finish: "error",
				error: { type: "provider.transport", message: "Request timed out" },
			}),
			answer("next", 620, 630),
			idle("child-idle", 630),
		];
		expect(await durationSeconds({ child })).toBe(1 + 20);
	});

	it("keeps a completed tool of a step that never finished", async () => {
		const child = [
			user("child", 10),
			step("unfinished", 10, undefined, {
				content: [tool("bash", 10, 70)],
			}),
		];
		expect(await durationSeconds({ child })).toBe(1 + 60);
	});

	it("keeps a tool that ran in parallel with a question", async () => {
		const child = [
			user("child", 10),
			step("asking", 10, 70, {
				content: [tool("bash", 10, 40), tool("question", 10, 70)],
				finish: "tool-calls",
			}),
			idle("child-idle", 70),
		];
		expect(await durationSeconds({ child })).toBe(1 + 30);
	});

	it("keeps another subagent's work inside a gap", async () => {
		const stalled = [
			user("stalled", 10),
			answer("first", 10, 20),
			answer("retried", 620, 630),
			idle("stalled-idle", 630),
		];
		const working = [
			user("working", 100),
			answer("work", 100, 160),
			idle("working-idle", 160),
		];
		expect(await durationSeconds({ stalled, working })).toBe(1 + 10 + 60 + 10);
	});

	it("still counts gaps between steps of the root itself", async () => {
		expect(
			await durationSeconds({}, [
				user("root", 0),
				answer("first", 0, 10),
				answer("retried", 310, 320),
				idle("root-idle", 320),
			]),
		).toBe(320);
	});
});
