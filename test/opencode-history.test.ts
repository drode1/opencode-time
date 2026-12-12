import { describe, expect, it } from "vitest";
import {
	ExecutionHistory,
	type ExecutionMarker,
} from "../src/opencode-history.js";

const prompt = (created: number): ExecutionMarker => ({
	type: "user",
	time: { created },
});
const idle = (
	created: number,
	outcome: "succeeded" | "failed" | "interrupted" = "succeeded",
): ExecutionMarker => ({ type: "idle", time: { created }, outcome });

describe("OpenCode execution history", () => {
	it("identifies service-triggered runs without labelling user runs or changing durations", () => {
		const history = new ExecutionHistory();
		history.record({ type: "synthetic", time: { created: 500 } });
		history.record({ type: "assistant", time: { created: 1_000 } });
		history.record(idle(4_000));
		history.record({ type: "synthetic", time: { created: 9_000 } });
		history.record(prompt(10_000));
		history.record(idle(12_000));

		expect(history.completed.map(({ background }) => background)).toEqual([
			true,
			false,
		]);
		expect(history.totalAt(12_000)).toBe(5_000);
	});

	it("excludes idle gaps and closes interrupted or failed executions", () => {
		const history = new ExecutionHistory();
		history.record(prompt(1_000));
		history.record(idle(4_000));
		history.record(prompt(10_000));
		history.record(idle(12_000, "interrupted"));
		history.record(prompt(13_000));
		history.record(idle(14_000, "failed"));

		expect(history.totalAt(20_000)).toBe(6_000);
	});

	it("counts an open execution after reset without changing the stored history", () => {
		const history = new ExecutionHistory();
		history.record(prompt(1_000));
		history.record(idle(3_000));

		expect(history.totalAt(8_000, 6_000, 5_000)).toBe(2_000);
		history.record(prompt(5_000));
		history.record(idle(9_000));
		expect(history.totalAt(12_000, 6_000)).toBe(3_000);
		expect(history.totalAt(12_000)).toBe(6_000);
	});

	it("keeps one interval when a steering prompt arrives during an execution", () => {
		const history = new ExecutionHistory();
		history.record(idle(500));
		history.record(prompt(1_000));
		history.record(prompt(10_000));
		history.record(idle(12_000));

		expect(history.totalAt(15_000)).toBe(11_000);
	});
});

it("freezes during the question and excludes overlapping waits after an answer and reset", () => {
	const history = new ExecutionHistory();
	history.record(prompt(1000));
	history.record({
		type: "assistant",
		time: { created: 1200 },
		content: [
			{ type: "tool", name: "question", time: { ran: 2000, completed: 6000 } },
			{ type: "tool", name: "ask", time: { ran: 5000, completed: 7000 } },
		],
	});
	expect(history.totalAt(4000, 0, 1000)).toBe(1000);
	expect(history.totalAt(6500, 0, 1000)).toBe(1000);
	history.record(idle(8000));
	expect(history.totalAt(9000)).toBe(2000);
	expect(history.totalAt(9000, 5500)).toBe(1000);
});
