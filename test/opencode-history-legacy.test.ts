import { expect, it, vi } from "vitest";
import { loadGui } from "./gui-module.js";

type Message = {
	id: string;
	type: string;
	time: { created: number };
	content?: object[];
};

const at = (seconds: number) => ({ created: seconds * 1000 });
const run = (name: string, start: number, seconds: number): Message[] => [
	{ id: `${name}-user`, type: "user", time: at(start) },
	{ id: `${name}-idle`, type: "idle", time: at(start + seconds) },
];

function harness(histories: Record<string, Message[]>) {
	const sessions = Object.fromEntries(
		Object.keys(histories).map((id) => [
			id,
			{ id, serverId: "local", messagesVersion: 1, busy: false },
		]),
	);
	const requests: string[] = [];
	const fail = { next: false };
	// Pages hold two messages, newest first; the cursor is an offset.
	const request = async (_method: string, path: string) => {
		requests.push(path);
		if (fail.next) {
			fail.next = false;
			return { ok: false };
		}
		const url = new URL(path, "http://host");
		const id = url.pathname.split("/")[3] ?? "";
		const offset = Number(url.searchParams.get("cursor") ?? 0);
		const newest = [...(histories[id] ?? [])].reverse();
		const next = offset + 2 < newest.length ? String(offset + 2) : null;
		return {
			ok: true,
			json: {
				data: structuredClone(newest.slice(offset, offset + 2)),
				cursor: { next },
			},
		};
	};
	const signal = { Connect: vi.fn() };
	const persisted: { markers: Record<string, unknown[]>; writes: number } = {
		markers: {},
		writes: 0,
	};
	const clock = { now: 0 };
	const services: Record<string, unknown> = {
		I18n: { T: (key: string) => key },
		Store: {
			Value: (name: string) => {
				if (name === "markers")
					return {
						Get: () => persisted.markers,
						Set: (v: typeof persisted.markers) => {
							persisted.markers = v;
							persisted.writes++;
						},
						Changed: signal,
					};
				return { Get: () => ({}), Changed: signal };
			},
		},
		Server: { RequestAsync: request, EncodeUri: encodeURIComponent },
		Sessions: {
			Get: (id: string) => sessions[id],
			Routed: () => undefined,
			Changed: signal,
			RoutedChanged: signal,
		},
		System: { Now: () => clock.now, UtcOffset: () => 0 },
		Dialog: {},
	};
	type Pill = { show: (props: object) => { label: string } };
	const pills: Pill[] = [];
	const setup = loadGui("init", {
		"./tracks": loadGui("tracks"),
		"@opencode/plugin": { defineWindow: (fn: unknown) => fn },
		"@opencode/ui": {},
	}) as (ctx: unknown) => void;
	setup({
		GetService: (name: string) => services[name],
		AddComposerPill: (pill: Pill) => {
			pills.push(pill);
			return { Refresh: vi.fn() };
		},
		AddDialog: () => ({ Refresh: vi.fn() }),
		AddCommand: vi.fn(),
	});
	const label = (id: string) => pills[0]?.show({ sessionId: id }).label;
	return {
		sessions,
		requests,
		fail,
		persisted,
		clock,
		label,
		async expectLabel(id: string, expected: string) {
			await vi.waitFor(() => expect(label(id)).toBe(expected));
		},
		change(id: string) {
			const session = sessions[id];
			if (session) session.messagesVersion++;
			requests.length = 0;
			label(id);
		},
	};
}

const past = [...run("a", 0, 1), ...run("b", 10, 2), ...run("c", 20, 4)];

it("reloads only messages after the newest cached run and keeps full totals", async () => {
	const history = [...past];
	const view = harness({ A: history });
	await view.expectLabel("A", "7 с");
	expect(view.requests).toHaveLength(3);
	history.push(...run("d", 30, 8));
	view.change("A");
	await view.expectLabel("A", "15 с");
	expect(view.requests).toHaveLength(2);
});

it("rereads existing messages of the unfinished run", async () => {
	const question = {
		type: "tool",
		name: "question",
		time: { ran: 32000, completed: undefined as number | undefined },
	};
	const history: Message[] = [
		...past,
		{ id: "d-user", type: "user", time: at(30) },
		{ id: "d-answer", type: "assistant", time: at(31), content: [question] },
	];
	const view = harness({ A: history });
	await view.expectLabel("A", "7 с");
	question.time.completed = 39000;
	history.push({ id: "d-idle", type: "idle", time: at(40) });
	view.change("A");
	await view.expectLabel("A", "10 с");
	expect(view.requests).toHaveLength(2);
});

it("drops reverted runs when the cached anchor is gone", async () => {
	const history = [...past];
	const view = harness({ A: history });
	await view.expectLabel("A", "7 с");
	history.splice(2, 4, ...run("e", 50, 16));
	view.change("A");
	await view.expectLabel("A", "17 с");
});

it("keeps a separate cache for every session", async () => {
	const other = [...run("x", 0, 32)];
	const history = [...past];
	const view = harness({ A: history, B: other });
	await view.expectLabel("A", "7 с");
	await view.expectLabel("B", "32 с");
	history.push(...run("d", 30, 8));
	view.change("A");
	await view.expectLabel("A", "15 с");
	expect(view.requests.every((path) => path.includes("/A/"))).toBe(true);
	await view.expectLabel("B", "32 с");
});

it("keeps cached history after a failed reload", async () => {
	const history = [...past];
	const view = harness({ A: history });
	await view.expectLabel("A", "7 с");
	history.push(...run("d", 30, 8));
	view.fail.next = true;
	view.change("A");
	await view.expectLabel("A", "7 с");
	view.change("A");
	await view.expectLabel("A", "15 с");
	expect(view.requests).toHaveLength(2);
});

it("requests only execution markers and finishes a long heavy history", async () => {
	const heavy = "x".repeat(50_000);
	const history: Message[] = [];
	for (let i = 0; i < 90; i++) {
		const start = 100_000 + i * 10;
		history.push({ id: `run-${i}-user`, type: "user", time: at(start) });
		history.push({
			id: `run-${i}-assistant`,
			type: "assistant",
			time: at(start + 1),
			content: [{ type: "text", text: heavy }],
		});
		history.push({
			id: `run-${i}-idle`,
			type: "idle",
			time: at(start + 2),
		});
	}
	const view = harness({ A: history });
	await view.expectLabel("A", "3 м");
	expect(view.requests[0]).toContain(
		"types=user,assistant,compaction,synthetic,idle",
	);
	expect(view.requests.length).toBeGreaterThan(40);
});

it("reads a streaming turn at most every two seconds and its end at once", async () => {
	const history = [...past, { id: "d-user", type: "user", time: at(30) }];
	const view = harness({ A: history });
	await view.expectLabel("A", "7 с");
	const session = view.sessions.A as { messagesVersion: number };
	Object.assign(session, { busy: true, status: "busy" });
	view.clock.now = 30_000;
	view.change("A");
	await vi.waitFor(() => expect(view.requests).toHaveLength(1));
	for (view.clock.now = 30_100; view.clock.now < 34_100; ) {
		session.messagesVersion++;
		view.label("A");
		await new Promise(setImmediate);
		view.clock.now += 100;
	}
	expect(view.requests).toHaveLength(3);
	Object.assign(session, { busy: false, status: "idle" });
	history.push({ id: "d-idle", type: "idle", time: at(34) });
	await view.expectLabel("A", "11 с");
});

it("saves finished runs only, for the fifty sessions read last", async () => {
	const histories = Object.fromEntries(
		Array.from({ length: 52 }, (_, i) => [`S${i}`, [...past]]),
	);
	histories.S51?.push({ id: "d-user", type: "user", time: at(30) });
	const view = harness(histories);
	for (const id of Object.keys(histories)) await view.expectLabel(id, "7 с");
	const saved = Object.values(view.persisted.markers);
	expect(saved).toHaveLength(50);
	expect(Object.keys(view.persisted.markers)[0]).toContain("S2");
	expect(saved.map((markers) => markers.length)).toEqual(Array(50).fill(6));
	expect(saved.at(-1)?.[0]).toMatchObject({ type: "idle", id: "c-idle" });
});
