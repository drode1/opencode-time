/** One root run with the time counted for it. No `endedAt` means it still runs. */
export interface Track {
	id: string;
	title: string;
	links?: string[];
	startedAt: string;
	endedAt?: string;
	durationMs: number;
}
