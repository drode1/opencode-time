import { OpenCode } from "@opencode/client";
import { Service } from "@opencode/client/service";
import { Plugin } from "@opencode/plugin";
import {
	defaultCacheFile,
	dropStorageCache,
	forgetDeleted,
} from "./opencode-cache.js";
import { readTimeTool } from "./opencode-tools.js";

async function localApi(signal: AbortSignal) {
	const endpoint = await Service.discover();
	if (!endpoint) return;
	const client = OpenCode.make({
		baseUrl: endpoint.url,
		headers: Service.headers(endpoint),
	});
	const info = await client.server.info({ signal });
	// A standalone server must never read another OpenCode service's history.
	if (info.pid === process.pid) return client;
}

export default Plugin.define({
	id: "time",
	async setup(ctx) {
		const cacheFile = defaultCacheFile();
		const stop = new AbortController();
		void forgetDeleted(ctx.event, cacheFile, stop.signal);
		void dropStorageCache(ctx.storage);
		await ctx.tool.transform((editor) => {
			for (const name of ["time_list", "time_last"] as const) {
				editor.add({
					name,
					description:
						name === "time_list"
							? "Read open and completed time tracks from the root OpenCode session newest first (15 by default, use offset for older tracks). Includes stable ids, status, refs and measured durationMs at snapshot time."
							: "Read the latest completed time track from the root OpenCode session, including its durationMs.",
					input: {
						type: "object",
						properties:
							name === "time_list"
								? {
										offset: { type: "integer", minimum: 0 },
										limit: { type: "integer", minimum: 1, maximum: 100 },
									}
								: {},
						additionalProperties: false,
					},
					options: { codemode: false },
					async execute(input, { sessionID, signal }) {
						const api = await localApi(signal);
						return {
							content: await readTimeTool(
								{
									session: ctx.session,
									message: api?.message,
									sessions: api?.session,
									cacheFile,
								},
								name,
								sessionID,
								signal,
								input as { offset?: number; limit?: number },
							),
						};
					},
				});
			}
		});
		return () => stop.abort();
	},
});
