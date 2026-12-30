import { describe, expect, it } from "vitest";
import { linksFromPrompt } from "../src/title.js";

describe("prompt links", () => {
	it("keeps a long merge-request URL from a slash command", () => {
		const url =
			"https://gitlab.piratecode.team/informtekhnika/backend/-/merge_requests/54";
		expect(linksFromPrompt(`/mr-pr-review ${url}`)).toEqual([url]);
	});

	it("extracts deduplicated links from every line and caps the result", () => {
		const prompt = [
			"first https://example.test/one",
			"second https://example.test/two and https://example.test/one",
			...Array.from(
				{ length: 10 },
				(_, index) => `extra https://example.test/${index + 3}`,
			),
		].join("\n");
		expect(linksFromPrompt(prompt)).toEqual([
			"https://example.test/one",
			"https://example.test/two",
			...Array.from(
				{ length: 8 },
				(_, index) => `https://example.test/${index + 3}`,
			),
		]);
	});

	it("omits credentials and secret query values while retaining target parameters", () => {
		expect(
			linksFromPrompt(
				"https://user:password@example.test/task?modal=Task-123-456&access_token=glpat-abcdefghijklmnopqrstuvwxyz&note=eyJabcdefghijklmnopqrstuvwxyz",
			),
		).toEqual(["https://example.test/task?modal=Task-123-456"]);
	});

	it("returns no links when the prompt has none", () => {
		expect(linksFromPrompt("Проверь задачу\nбез внешних ссылок")).toEqual([]);
	});
});
