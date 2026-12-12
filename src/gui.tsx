import {
	Command,
	ComposerPill,
	createKeyed,
	Plugin,
	Store,
} from "@opencode/plugin/gui";
import { Schema } from "effect";
import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import { historyLines } from "../plugins/time-extension/tracks.js";
import { formatDuration, formatStatus } from "./format.js";
import {
	type ExecutionHistory,
	loadExecutionHistory,
} from "./opencode-history.js";

const historyLabels: Record<string, string> = {
	background: "Background runs",
	backgroundRun: "Background run",
	untitledRun: "Untitled run",
};

export default Plugin.define({
	stores: {
		resets: Store.global(
			Schema.Record(
				Schema.String,
				Schema.Struct({ counter: Schema.Number, history: Schema.Number }),
			),
			{},
		),
	},
	setup(ctx) {
		const [now, setNow] = createSignal(Date.now());
		const [state, setState] = createSignal<{
			key: string;
			history: ExecutionHistory;
		}>();
		const [failed, setFailed] = createSignal(false);
		const [attempt, retry] = createSignal(0);
		const historyFor = (key: string) => {
			const ready = state();
			return ready?.key === key ? ready.history : undefined;
		};
		const tracked = () => {
			const session = ctx.sessions.current();
			return session && !session.pending && session.server.connected
				? {
						key: session.key,
						id: session.id,
						client: session.server.client,
						data: session.server.data,
						attempt: attempt(),
					}
				: undefined;
		};

		createKeyed(
			tracked,
			({ key, id, client, data }) => {
				const controller = new AbortController();
				const { signal } = controller;
				let history: ExecutionHistory | undefined;
				let updating = false;
				let needsRefresh = false;
				setState(undefined);
				setFailed(false);
				onCleanup(() => controller.abort());

				const refresh = async () => {
					needsRefresh = true;
					if (updating) return;
					updating = true;
					try {
						while (needsRefresh && !signal.aborted) {
							needsRefresh = false;
							history = await loadExecutionHistory(client, id, signal, history);
							if (signal.aborted) return;
							setNow(Date.now());
							setState({ key, history });
							setFailed(false);
						}
					} catch {
						if (!signal.aborted) setFailed(true);
					} finally {
						updating = false;
					}
				};
				const stop = data.listen(({ details }: { details: OpenCodeEvent }) => {
					switch (details.type) {
						case "session.tool.called":
						case "session.tool.success":
						case "session.tool.failed":
						case "session.execution.succeeded":
						case "session.execution.failed":
						case "session.execution.interrupted":
							if (details.data.sessionID === id) void refresh();
					}
				});
				onCleanup(stop);
				void refresh();
			},
			{
				equals: (a, b) =>
					a.key === b.key && a.client === b.client && a.attempt === b.attempt,
				otherwise: () => setState(undefined),
			},
		);

		const runningSince = (
			session: NonNullable<ReturnType<typeof ctx.sessions.current>>,
		) =>
			session.server.connected &&
			session.server.data.session.status(session.id) === "running"
				? session.server.data.session.get(session.id)?.time.busy
				: undefined;

		createEffect(() => {
			const session = ctx.sessions.current();
			if (!session || runningSince(session) === undefined) return;
			setNow(Date.now());
			const ticker = setInterval(() => setNow(Date.now()), 1000);
			onCleanup(() => clearInterval(ticker));
		});

		const showHistory = (key: string) => {
			if (failed()) {
				retry((count) => count + 1);
				return;
			}
			if (!historyFor(key)) return;
			ctx.dialogs.open((dialog) => {
				const detail = () => {
					const cutoff = ctx.stores.resets.value?.[key]?.history ?? 0;
					const runs = historyFor(key)?.completed ?? [];
					return historyLines(
						runs
							.filter((run) => run.end > cutoff)
							.map((run) => ({
								startedAt: Math.max(run.start, cutoff),
								endedAt: run.end,
								waits: run.waits,
								prompt: run.prompt,
								background: run.background,
							})),
						(at: number) => -new Date(at).getTimezoneOffset() * 60,
						(key: string) => historyLabels[key] ?? key,
						formatDuration,
						" - ",
					)
						.map(({ heading, text }, index) =>
							heading && index > 0 ? `\n${text}` : text,
						)
						.join("\n");
				};
				return (
					<ctx.ui.Dialog
						title="Session time"
						footer={<ctx.ui.Button onClick={dialog.close}>Close</ctx.ui.Button>}
					>
						<div style={{ "max-height": "50vh", overflow: "auto" }}>
							<Show when={detail()} fallback={<p>No completed executions.</p>}>
								{(text) => (
									<pre style={{ "white-space": "pre-wrap" }}>{text()}</pre>
								)}
							</Show>
						</div>
					</ctx.ui.Dialog>
				);
			});
		};

		ctx.add(ComposerPill, {
			id: "time",
			show({ session }) {
				const history = historyFor(session.key);
				const since = ctx.stores.resets.value?.[session.key]?.counter ?? 0;
				return {
					label: history
						? formatStatus(history.totalAt(now(), since, runningSince(session)))
						: "⏱ —",
					title: failed()
						? "Could not load session time. Click to retry."
						: "Session time",
					run: () => showHistory(session.key),
				};
			},
		});
		ctx.add(Command, () => ({
			id: "time",
			title: "Show session time",
			slash: { name: "time" },
			enabled: !!ctx.sessions.current(),
			run() {
				const session = ctx.sessions.current();
				if (session) showHistory(session.key);
			},
		}));
		ctx.add(Command, () => ({
			id: "reset",
			title: "Reset session time",
			slash: { name: "time-reset" },
			enabled: !!ctx.sessions.current(),
			async run() {
				const session = ctx.sessions.current();
				if (!session) return;
				const mode = await ctx.dialogs.select({
					title: "Reset session time",
					options: [
						{ title: "Timer only", value: "counter" },
						{ title: "Timer and time history", value: "history" },
					],
				});
				if (!mode) return;
				if (
					mode === "history" &&
					!(await ctx.dialogs.confirm({
						title: "Hide earlier time intervals?",
						confirm: "Reset",
						danger: true,
					}))
				)
					return;

				const cutoff = Date.now();
				ctx.stores.resets.update((resets) => {
					resets[session.key] = {
						counter: cutoff,
						history:
							mode === "history" ? cutoff : (resets[session.key]?.history ?? 0),
					};
				});
				setNow(cutoff);
			},
		}));
	},
});

import type { OpenCodeEvent } from "@opencode/client";
