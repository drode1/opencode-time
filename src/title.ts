const TITLE_MAX_LEN = 80;
const MAX_PROMPT_LINKS = 10;
const URL_PATTERN = /https?:\/\/[^\s<>"'`]+/giu;
const SECRET_QUERY_KEY =
	/(?:access[_-]?token|api[_-]?key|authorization|client[_-]?secret|credential|password|passwd|private[_-]?key|refresh[_-]?token|secret|signature|sig|token)/iu;
const SECRET_VALUE =
	/^(?:AIza[\w-]{20,}|eyJ[\w-]{20,}|gh[pousr]_[\w-]{20,}|glpat-[\w-]{20,}|sk-[\w-]{20,}|xox[baprs]-[\w-]{20,}|ya29\.[\w-]{20,})$/iu;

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

function trimUrlPunctuation(value: string): string {
	let result = value;
	while (/[.,!?;:]$/u.test(result)) result = result.slice(0, -1);
	for (const [open, close] of [
		["(", ")"],
		["[", "]"],
		["{", "}"],
	] as const) {
		while (
			result.endsWith(close) &&
			result.split(open).length - 1 < result.split(close).length - 1
		)
			result = result.slice(0, -1);
	}
	return result;
}

function safePromptLink(raw: string): string | undefined {
	try {
		const url = new URL(trimUrlPunctuation(raw));
		if (url.protocol !== "http:" && url.protocol !== "https:") return;
		url.username = "";
		url.password = "";
		for (const [key, value] of [...url.searchParams]) {
			if (SECRET_QUERY_KEY.test(key) || SECRET_VALUE.test(value))
				url.searchParams.delete(key);
		}
		return url.toString();
	} catch {
		return undefined;
	}
}

export function linksFromPrompt(prompt: string): string[] {
	const links: string[] = [];
	const seen = new Set<string>();
	for (const match of prompt.matchAll(URL_PATTERN)) {
		const link = safePromptLink(match[0]);
		if (!link || seen.has(link)) continue;
		seen.add(link);
		links.push(link);
		if (links.length >= MAX_PROMPT_LINKS) break;
	}
	return links;
}
