import type { OpenCodeClient, SessionMessageInfo } from "@opencode/client";
import { describe, expect, it, vi } from "vitest";
import { readTimeTool } from "../src/opencode-tools.js";

const signal = new AbortController().signal;
const model = { id: "model", providerID: "provider" };
const messages: SessionMessageInfo[] = [
	{
		id: "in-progress-step",
		type: "assistant",
		agent: "build",
		model,
		time: { created: 12_000 },
		content: [],
	},
	{
		id: "in-progress",
		type: "user",
		time: { created: 12_000 },
		text: "Запиши время",
	},
	{
		id: "second-idle",
		type: "idle",
		time: { created: 9_000 },
		outcome: "failed",
	},
	{
		id: "second-step",
		type: "assistant",
		agent: "build",
		model,
		time: { created: 5_000, completed: 9_000 },
		finish: "stop",
		content: [],
	},
	{
		id: "second-prompt",
		type: "user",
		time: { created: 5_000 },
		text: "Проверка стенда",
	},
	{
		id: "first-idle",
		type: "idle",
		time: { created: 3_000 },
		outcome: "succeeded",
	},
	{
		id: "first-step",
		type: "assistant",
		agent: "build",
		model,
		time: { created: 1_000, completed: 3_000 },
		finish: "stop",
		content: [],
	},
	{
		id: "first-prompt",
		type: "user",
		time: { created: 1_000 },
		text: "Другая задача",
	},
];

function client() {
	return {
		sessions: {
			list: async () => ({ data: [], cursor: {} }),
			active: async () => ({ root: { type: "running" } }),
		} as unknown as OpenCodeClient["session"],
		session: {
			get: async ({ sessionID }) => {
				if (sessionID === "leaf") return { id: "leaf", parentID: "child" };
				if (sessionID === "child") return { id: "child", parentID: "root" };
				expect(sessionID).toBe("root");
				return { id: "root", title: "Общий заголовок" };
			},
			context: async ({ sessionID }) => {
				expect(sessionID).toBe("root");
				return messages.slice(0, 4).reverse();
			},
		} as OpenCodeClient["session"],
		message: {
			list: async ({ sessionID, cursor }) => {
				expect(sessionID).toBe("root");
				return cursor
					? { data: messages.slice(3), cursor: {} }
					: { data: messages.slice(0, 3), cursor: { next: "older" } };
			},
		} satisfies OpenCodeClient["message"],
	};
}

describe("OpenCode time tools", () => {
	it("lists completed root tracks before compaction across pages for nested callers", async () => {
		const clock = vi.spyOn(Date, "now").mockReturnValue(15_000);
		let text: string;
		try {
			text = await readTimeTool(client(), "time_list", "leaf", signal);
		} finally {
			clock.mockRestore();
		}
		expect(text.match(/durationMs=\d+/g)).toEqual([
			"durationMs=3000",
			"durationMs=4000",
			"durationMs=2000",
		]);
		expect(text).toContain("ref=2\ntitle=Проверка стенда\nstatus=closed");
		expect(text).toContain("id=second-prompt\nagentKind=main");
		expect(text).toContain("ref=1\ntitle=Запиши время\nstatus=open");
		expect(text).toContain("id=in-progress\nagentKind=main");
		expect(text).not.toContain("links=");
	});

	it("returns the latest completed track in the same machine-readable format", async () => {
		const text = await readTimeTool(client(), "time_last", "root", signal);
		expect(text.match(/durationMs=\d+/g)).toEqual(["durationMs=4000"]);
		expect(text).toContain("id=second-prompt\nagentKind=main");
		expect(text).not.toContain("links=");
	});
});

it("pages through older tracks without renumbering refs", async () => {
	const first = await readTimeTool(client(), "time_list", "leaf", signal, {
		limit: 2,
	});
	expect(first).toContain("offset=2");
	expect(first).not.toContain("id=first-prompt");
	const next = await readTimeTool(client(), "time_list", "leaf", signal, {
		offset: 2,
	});
	expect(next).toContain("ref=3");
	expect(next).toContain("id=first-prompt");
	expect(next).not.toContain("offset=");
});
