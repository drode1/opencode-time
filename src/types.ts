export type AgentKind = "main" | "sub";

export interface Interval {
	id: string;
	sessionId: string;
	rootSessionId: string;
	agentId: string;
	agentKind: AgentKind;
	parentIntervalId: string | null;
	parentAgentId: string | null;
	title: string;
	links?: string[];
	generation: number;
	startedAt: string;
	endedAt?: string;
	durationMs?: number;
	monoStart: number;
	monoElapsedMs?: number;
}

export interface TimeEventBase {
	v: 1;
	generation: number;
	at: string;
}

export interface OpenTimeEvent extends TimeEventBase {
	kind: "open";
	interval: Interval;
}

export interface CloseTimeEvent extends TimeEventBase {
	kind: "close";
	interval: Interval;
}
export interface DropTimeEvent extends TimeEventBase {
	kind: "drop";
	interval: Pick<Interval, "id">;
}

export interface ResetTimeEvent extends TimeEventBase {
	kind: "reset";
}

/** Zero status counter without clearing /time history. */
export interface VisualResetTimeEvent extends TimeEventBase {
	kind: "visual_reset";
	baselineMs: number;
	namingFloor: number;
}

export type TimeEvent =
	| OpenTimeEvent
	| CloseTimeEvent
	| DropTimeEvent
	| ResetTimeEvent
	| VisualResetTimeEvent;
