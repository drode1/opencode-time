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

it("loads completed server executions in order and groups them by date with confirmation and scoped totals", async () => {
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
			Value: (name: string) => {
				if (name === "markers")
					return {
						Get: () => ({}) as typeof cutoffs,
						Set: vi.fn(),
						Changed: { Connect: vi.fn() },
					};
				return {
					Get: () => cutoffs,
					Set: (v: typeof cutoffs) => {
						cutoffs = v;
					},
					Changed: { Connect: vi.fn() },
				};
			},
		},
		Server: { RequestAsync: request, EncodeUri: encodeURIComponent },
		Sessions: {
			Get: () => session,
			Routed: () => session,
			Changed: { Connect: vi.fn() },
			RoutedChanged: { Connect: vi.fn() },
		},
		System: { Now: () => now, UtcOffset: () => 0 },
		Dialog: {
			ConfirmAsync: vi.fn().mockResolvedValue(true),
			Open: vi.fn(),
			Close: vi.fn(),
		},
	};
	const pill = vi.fn(() => ({ Refresh: vi.fn() })),
		dialog = vi.fn(() => ({ Refresh: vi.fn() }));
	const setup = load("init", {
		"./tracks": load("tracks"),
		"@opencode/plugin": { defineWindow: (fn: unknown) => fn },
		"@opencode/ui": {
			row: (p: object, c: unknown[]) => [p, ...c],
			icon: () => null,
			iconButton: (p: object) => p,
			virtualList: (p: { count: number; renderRow: (i: number) => unknown }) =>
				Array.from({ length: p.count }, (_, i) => p.renderRow(i)),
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
	expect(show({ sessionId: "A" }).label).toBe("—");
	await vi.waitFor(() =>
		expect(show({ sessionId: "A" }).label).toBe("1 м 12 с"),
	);
	const render = (
		dialog.mock.calls as unknown as [
			{ render: (v: object, p: object) => unknown },
		][]
	)[0][0].render;
	expect(dialog.mock.calls[0]).toEqual([
		expect.objectContaining({ size: "large", radius: 11 }),
	]);
	type Node = {
		text?: string;
		label?: string;
		onPress?: () => Promise<void>;
		disabled?: boolean;
	};
	const nodes = () =>
		(
			render(
				{ Handler: (fn: unknown) => fn },
				{ data: { sessionId: "A" } },
			) as unknown[]
		)
			.flat(Infinity)
			.filter(Boolean) as Node[];
	const texts = () =>
		nodes()
			.map((n) => n.text)
			.filter(Boolean);
	const press = async (prefix: string) => {
		const target = nodes().find(
			(n) => n.onPress && (n.label || n.text)?.startsWith(prefix),
		);
		expect(target).toBeDefined();
		await target?.onPress?.();
	};
	expect(texts()).toEqual([
		"Time",
		"2026-12-06 (Вс)",
		"1 м 10 с",
		"2026-12-05 (Сб)",
		"2 с",
		"Очистить",
	]);
	await press("2026-12-06");
	expect(texts()).toContain("10:15 → 10:16");
	expect(texts()).toContain("1 м 5 с");
	expect(texts()).toContain("Проверить CI");
	expect(texts().filter((t) => t === "Служебный ход")).toHaveLength(2);
	expect(texts()).not.toContain("Подтвердить релиз");
	catalog = JSON.parse(
		readFileSync("plugins/time-extension/locales/en.json", "utf8"),
	);
	expect(texts()).toContain("Time");
	expect(nodes()).toContainEqual(
		expect.objectContaining({ text: "Time", weight: "semibold" }),
	);
	for (const prefix of ["Delete entry", "Delete entire day"]) {
		expect(nodes().find((n) => n.label?.startsWith(prefix))).toMatchObject({
			color: "status-danger",
		});
	}
	expect(texts()).toContain("Background run");
	expect(show({ sessionId: "A" }).label).toBe("1 m 12 s");
	for (const name of ["Delete entry", "Delete entire day", "Clear"]) {
		service.Dialog.ConfirmAsync.mockResolvedValueOnce(false);
		await press(name);
		expect(cutoffs).toEqual({ other: 123 });
	}
	await press("Delete entry? 10:15");
	expect(texts()).not.toContain("Проверить CI");
	expect(texts()).toContain("5 s");
	expect(show({ sessionId: "A" }).label).toBe("7 s");
	await press("Delete entire day? 2026-12-06");
	expect(texts()).toContain("Подтвердить релиз");
	expect(texts()).not.toContain("2026-12-06 (Sun)");
	expect(show({ sessionId: "A" }).label).toBe("2 s");
	await press("Clear");
	expect(show({ sessionId: "A" }).label).toBe("0 h");
	expect(texts()).toContain("No completed executions.");
	expect(nodes().find((n) => n.text === "Clear")?.disabled).toBe(true);
	expect(service.Dialog.ConfirmAsync).toHaveBeenCalledTimes(6);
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
	await vi.waitFor(() => expect(show({ sessionId: "A" }).label).toBe("2 s"));
	now += 60000;
	expect(show({ sessionId: "A" }).label).toBe("2 s");
	question.content[0].time.completed = now;
	session.messagesVersion++;
	request.mockResolvedValueOnce({ ok: true, json: { data: [question, user] } });
	now += 3000;
	await vi.waitFor(() => expect(show({ sessionId: "A" }).label).toBe("5 s"));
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
	const { historyDays } = load("tracks") as {
		historyDays: (
			rows: { startedAt: number; endedAt: number }[],
			offset: () => number,
			tr: (s: string) => string,
		) => { date: string }[];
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
	const headings = historyDays(
		rows,
		() => 0,
		(s: string) => s,
	).map((day) => day.date);
	expect(headings).toEqual(["2026-12-07", "2026-12-06"]);
});

it("excludes only saved IDs across reloads and keeps newer entries on the same day", () => {
	const { runsSince } = load("tracks") as {
		runsSince: (
			runs: object,
			cutoff: number,
			removed: Set<string>,
		) => { completed: { id: string }[]; total: number };
	};
	const source = {
		completed: [
			{ id: "old", startedAt: 1, endedAt: 3 },
			{ id: "kept", startedAt: 3, endedAt: 10 },
			{ id: "new", startedAt: 10, endedAt: 20 },
		],
	};
	const result = runsSince(source, 2, new Set(["old"]));
	expect(result.completed.map((r) => r.id)).toEqual(["kept", "new"]);
	expect(result.total).toBe(17);
	expect(source.completed).toHaveLength(3);
});
