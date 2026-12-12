import { gui } from "@opencode/plugin/gui/vite";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [gui()],
	build: {
		commonjsOptions: {
			include: [/node_modules/, /plugins\/time-extension\/tracks\.js$/],
		},
	},
});
