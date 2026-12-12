import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

function load(
	file: string,
	modules: Record<string, unknown> = {},
	globals = {},
) {
	const module = { exports: {} };
	runInNewContext(
		readFileSync(
			new URL(`../plugins/time-extension/${file}.js`, import.meta.url),
			"utf8",
		),
		{
			...globals,
			module,
			require: (id: string) => {
				if (!(id in modules)) throw new Error(`Unknown module: ${id}`);
				return modules[id];
			},
		},
	);
	return module.exports;
}

it("loads completed server executions in order and groups them by date without manual controls", async () => {
	const first = Date.UTC(2026, 11, 6, 10, 15);
	const request = vi
		.fn()
		.mockResolvedValueOnce({
			ok: true,
			json: {
				data: [{ type: "idle", time: { created: first + 65000 } }],
				cursor: { next: "older" },
			},
		})
		.mockResolvedValueOnce({
			ok: true,
			json: {
				data: [
					{
						type: "user",
						text: "Проверить CI\nПодробности",
						time: { created: first },
					},
					{ type: "idle", time: { created: first - 1000 } },
					{ type: "assistant", time: { created: first - 4000 } },
					{ type: "synthetic", time: { created: first - 4100 } },
					{ type: "idle", time: { created: first - 5000 } },
					{ type: "assistant", time: { created: first - 7000 } },
					{ type: "synthetic", time: { created: first - 7100 } },
					{ type: "idle", time: { created: first - 86400000 + 1000 } },
					{
						type: "user",
						text: "Подтвердить релиз",
						time: { created: first - 86400000 },
					},
					{ type: "idle", time: { created: first - 86400000 - 1000 } },
					{ type: "assistant", time: { created: first - 86400000 - 2000 } },
					{ type: "synthetic", time: { created: first - 86400000 - 2100 } },
				],
				cursor: { next: null },
			},
		});
	const session = {
		id: "A",
		serverId: "local",
		directory: "/test",
		messagesVersion: 1,
		busy: false,
	};
	let now = first + 70000;
	let cutoffs: Record<string, number> = { other: 123 };
	let catalog = JSON.parse(
		readFileSync("plugins/time-extension/locales/ru.json", "utf8"),
	);
	const service = {
		I18n: { T: (k: string) => catalog[k] },
		Store: {
			Value: () => ({
				Get: () => cutoffs,
				Set: (v: typeof cutoffs) => {
					cutoffs = v;
				},
				Changed: { Connect: vi.fn() },
			}),
		},
		Server: { RequestAsync: request, EncodeUri: encodeURIComponent },
		Sessions: {
			Get: () => session,
			Routed: () => session,
			Changed: { Connect: vi.fn() },
			RoutedChanged: { Connect: vi.fn() },
		},
		System: { Now: () => now, UtcOffset: () => 0 },
		Dialog: { Open: vi.fn(), Close: vi.fn() },
	};
	const pill = vi.fn(() => ({ Refresh: vi.fn() })),
		dialog = vi.fn(() => ({ Refresh: vi.fn() }));
	const setup = load("init", {
		"./tracks": load("tracks"),
		"@opencode/plugin": { defineWindow: (fn: unknown) => fn },
		"@opencode/ui": {
			row: (_: unknown, c: unknown[]) => c,
			button: (p: { text: string; onPress: () => void }) => p,
			loader: (p: object) => ({ loader: p }),
			dialogHeader: (p: { title: string }) => p.title,
			text: (text: string, props: object) => ({ text, ...props }),
			col: (_: unknown, c: string[]) => c,
		},
	}) as (ctx: unknown) => void;
	setup({
		GetService: (n: keyof typeof service) => service[n],
		AddComposerPill: pill,
		AddDialog: dialog,
		AddCommand: vi.fn(),
	});
	const early = (
		dialog.mock.calls as unknown as [
			{ render: (v: object, p: object) => unknown },
		][]
	)[0][0].render(
		{ Handler: (fn: unknown) => fn },
		{ data: { sessionId: "A" } },
	) as [string, { loader?: object }[], unknown[]];
	expect(
		early.flat(Infinity).some((node) => (node as { loader?: object })?.loader),
	).toBe(true);
	const show = (
		pill.mock.calls as unknown as [{ show: (p: object) => { label: string } }][]
	)[0][0].show;
	expect(show({ sessionId: "A" }).label).toBe("⏱ —");
	await vi.waitFor(() =>
		expect(show({ sessionId: "A" }).label).toBe("⏱ 1 м 12 с"),
	);
	const render = (
		dialog.mock.calls as unknown as [
			{ render: (v: object, p: object) => unknown },
		][]
	)[0][0].render;
	expect(dialog.mock.calls[0]).toEqual([
		expect.objectContaining({ size: "normal" }),
	]);
	const content = render(
		{ Handler: (fn: unknown) => fn },
		{ data: { sessionId: "A" } },
	) as [string, string[], { text: string; onPress: () => void }[]];
	expect(content).toEqual([
		"Время сессии",
		[
			expect.objectContaining({
				text: "2026-12-06 (Вс)",
				role: "heading",
				mt: 0,
				size: 15.972,
			}),
			expect.objectContaining({
				text: "10:15 → 10:16 - 1 м 5 с · Проверить CI",
				size: 14.52,
			}),
			expect.objectContaining({ text: "Служебные ходы: 2 · 5 с" }),
			expect.objectContaining({
				text: "2026-12-05 (Сб)",
				role: "heading",
				mt: 19,
			}),
			expect.objectContaining({
				text: "10:15 → 10:15 - 1 с · Подтвердить релиз",
				lineHeight: 19,
			}),
			expect.objectContaining({ text: "Служебные ходы: 1 · 1 с" }),
		],
		[expect.objectContaining({ text: "Очистить" })],
	]);
	catalog = JSON.parse(
		readFileSync("plugins/time-extension/locales/en.json", "utf8"),
	);
	expect(show({ sessionId: "A" }).label).toBe("⏱ 1 m 12 s");
	const english = render(
		{ Handler: (fn: unknown) => fn },
		{ data: { sessionId: "A" } },
	) as typeof content;
	expect(english[0]).toBe("Session time");
	expect(english[1]).toContainEqual(
		expect.objectContaining({ text: "Background runs: 2 · 5 s" }),
	);
	expect(english[2][0].text).toBe("Clear");
	content[2][0].onPress();
	expect(show({ sessionId: "A" }).label).toBe("⏱ 0 s");
	expect(cutoffs).toEqual({
		other: 123,
		[JSON.stringify(["local", "A"])]: first + 70000,
	});
	expect(request).toHaveBeenCalledTimes(2);
	session.busy = true;
	session.messagesVersion++;
	const question = {
		type: "assistant",
		time: { created: now + 1000 },
		content: [
			{
				type: "tool",
				name: "question",
				time: { ran: now + 2000, completed: undefined as number | undefined },
			},
		],
	};
	const user = { type: "user", time: { created: now } };
	request.mockResolvedValueOnce({ ok: true, json: { data: [question, user] } });
	now += 10000;
	await vi.waitFor(() => expect(show({ sessionId: "A" }).label).toBe("⏱ 2 s"));
	now += 60000;
	expect(show({ sessionId: "A" }).label).toBe("⏱ 2 s");
	question.content[0].time.completed = now;
	session.messagesVersion++;
	request.mockResolvedValueOnce({ ok: true, json: { data: [question, user] } });
	now += 3000;
	await vi.waitFor(() => expect(show({ sessionId: "A" }).label).toBe("⏱ 5 s"));
});

it("formats seconds, minutes, hours and days", () => {
	const { duration } = load("tracks") as { duration: (ms: number) => string };
	expect([0, 59, 60, 80, 3903, 97565].map((s) => duration(s * 1000))).toEqual([
		"0 с",
		"59 с",
		"1 м",
		"1 м 20 с",
		"1 ч 5 м 3 с",
		"1 д 3 ч 6 м 5 с",
	]);
});

it("keeps only time after clearing, including a run that crosses the cutoff", () => {
	const { runsSince } = load("tracks") as {
		runsSince: (r: object, cutoff: number) => unknown;
	};
	expect(
		runsSince(
			{
				completed: [
					{ startedAt: 10, endedAt: 20 },
					{ startedAt: 30, endedAt: 60 },
					{ startedAt: 65, endedAt: 80 },
				],
				start: 85,
			},
			50,
		),
	).toEqual({
		completed: [
			{ startedAt: 50, endedAt: 60 },
			{ startedAt: 65, endedAt: 80 },
		],
		start: 85,
		total: 25,
	});
	expect(runsSince({ completed: [], start: 40 }, 50)).toEqual({
		completed: [],
		start: 50,
		total: 0,
	});
});

it("показывает новые дни выше старых в истории", () => {
	const { historyLines } = load("tracks") as {
		historyLines: (
			rows: { startedAt: number; endedAt: number }[],
			offset: () => number,
		) => { heading: boolean; text: string }[];
	};
	const rows = [
		{
			startedAt: Date.UTC(2026, 11, 6, 10),
			endedAt: Date.UTC(2026, 11, 6, 10, 5),
		},
		{
			startedAt: Date.UTC(2026, 11, 7, 10),
			endedAt: Date.UTC(2026, 11, 7, 10, 5),
		},
	];
	const headings = historyLines(rows, () => 0)
		.filter((line) => line.heading)
		.map((line) => line.text.slice(0, 10));
	expect(headings).toEqual(["2026-12-07", "2026-12-06"]);
});
