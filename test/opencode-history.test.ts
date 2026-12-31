import { expect, it } from "vitest";
import {
	ExecutionHistory,
	type ExecutionMarker,
} from "../src/opencode-history.js";

const prompt = (created: number, text?: string): ExecutionMarker => ({
	type: "user",
	time: { created },
	text,
});
const idle = (
	created: number,
	outcome: "succeeded" | "failed" | "interrupted" = "succeeded",
): ExecutionMarker => ({ type: "idle", time: { created }, outcome });

it("marks runs that no user started", () => {
	const history = new ExecutionHistory();
	history.record({ type: "synthetic", time: { created: 500 } });
	history.record({ type: "assistant", time: { created: 1_000 } });
	history.record(idle(4_000));
	history.record({ type: "synthetic", time: { created: 9_000 } });
	history.record(prompt(10_000));
	history.record(idle(12_000));

	expect(history.completed).toMatchObject([
		{ start: 1_000, end: 4_000, background: true },
		{ start: 10_000, end: 12_000, background: false },
	]);
});

it("ends a run at any idle marker and leaves the pauses out", () => {
	const history = new ExecutionHistory();
	history.record(idle(500));
	history.record(prompt(1_000));
	history.record(idle(4_000));
	history.record(prompt(10_000));
	history.record(idle(12_000, "interrupted"));
	history.record(prompt(13_000));
	history.record(idle(14_000, "failed"));

	expect(history.completed).toMatchObject([
		{ start: 1_000, end: 4_000 },
		{ start: 10_000, end: 12_000, outcome: "interrupted" },
		{ start: 13_000, end: 14_000, outcome: "failed" },
	]);
	expect(history.open).toBeUndefined();
});

it("keeps one run and its first prompt when a steering prompt arrives", () => {
	const history = new ExecutionHistory();
	history.record(prompt(1_000, "first"), "m1");
	history.record(prompt(10_000, "steering"), "m2");
	expect(history.open).toMatchObject({ start: 1_000, promptID: "m1" });
	history.record(idle(12_000));

	expect(history.completed).toMatchObject([
		{ start: 1_000, end: 12_000, id: "m1", prompt: "first" },
	]);
});

it("collects the waits for answers of its own run only", () => {
	const history = new ExecutionHistory();
	const wait = { ran: 2_000, completed: 6_000 };
	history.record(prompt(1_000));
	history.record({
		type: "assistant",
		time: { created: 1_200 },
		content: [
			{ type: "tool", name: "question", time: wait },
			{ type: "tool", name: "ask", time: { ran: 7_000 } },
			{ type: "tool", name: "bash", time: { ran: 1_500, completed: 1_800 } },
		],
	});
	history.record(idle(8_000));
	history.record(prompt(9_000));
	history.record(idle(9_500));

	expect(history.completed.map(({ waits }) => waits)).toEqual([
		[
			{ start: 2_000, end: 6_000 },
			{ start: 7_000, end: undefined },
		],
		[],
	]);
});
