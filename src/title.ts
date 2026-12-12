const TITLE_MAX_LEN = 80;

export function titleFromSessionName(name: string, sessionId: string): string {
	return name.trim() || `session-${sessionId.slice(0, 8)}`;
}

export function titleFromPrompt(prompt: string): string | undefined {
	const first = prompt
		.replace(/\r\n/g, "\n")
		.split("\n")
		.map((line) => line.trim())
		.find((line) => line.length > 0);
	if (!first) return undefined;
	let text = first
		.replace(/^#+\s*/, "")
		.replace(/^["'«»]+|["'«»]+$/g, "")
		.trim();
	if (text.startsWith("/")) return undefined;
	if (text.length < 3) return undefined;
	if (text.length > TITLE_MAX_LEN) {
		text = `${text.slice(0, TITLE_MAX_LEN - 1).trimEnd()}…`;
	}
	return text;
}
