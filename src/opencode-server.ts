import { OpenCode } from "@opencode/client";
import { Service } from "@opencode/client/service";
import { Plugin } from "@opencode/plugin";
import { readTimeTool } from "./opencode-tools.js";

async function localMessageApi(signal: AbortSignal) {
	const endpoint = await Service.discover();
	if (!endpoint) return;
	const client = OpenCode.make({
		baseUrl: endpoint.url,
		headers: Service.headers(endpoint),
	});
	const info = await client.server.info({ signal });
	// A standalone server must never read another OpenCode service's history.
	if (info.pid === process.pid) return client.message;
}

export default Plugin.define({
	id: "@eremezov/opencode-time",
	async setup(ctx) {
		await ctx.tool.transform((editor) => {
			for (const name of ["time_list", "time_last"] as const) {
				editor.add({
					name,
					description:
						name === "time_list"
							? "Read open and completed time tracks from the root OpenCode session newest first. Includes stable ids, status, refs and measured durationMs at snapshot time."
							: "Read the latest completed time track from the root OpenCode session, including its durationMs.",
					input: {
						type: "object",
						properties: {},
						additionalProperties: false,
					},
					options: { codemode: false },
					async execute(_input, { sessionID, signal }) {
						return {
							content: await readTimeTool(
								{
									session: ctx.session,
									message: await localMessageApi(signal),
								},
								name,
								sessionID,
								signal,
							),
						};
					},
				});
			}
		});
	},
});
