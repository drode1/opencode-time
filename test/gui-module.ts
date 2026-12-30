import { existsSync, readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";

const folder = new URL("../plugins/time-extension/", import.meta.url);

type Tag = string | ((props: object) => unknown);
type Ui = Record<string, (...args: unknown[]) => unknown>;

/** Children as the app's `__rune_jsx` passes them on: flat, without empty ones. */
const flat = (children: unknown[]): unknown[] =>
	children
		.flat(Number.POSITIVE_INFINITY)
		.filter((child) => child != null && typeof child !== "boolean");

/** Sends JSX to the test's `ui`, as `ui.text(words, props)` or `ui.col(props, children)`. */
const jsx =
	(ui: Ui) =>
	(tag: Tag, props: object | null, ...children: unknown[]) => {
		if (typeof tag === "function") return tag({ ...props, children });
		const node = ui[tag];
		if (!node) throw new Error(`Unknown ui node: ${tag}`);
		const items = flat(children);
		return tag === "text" || tag === "icon"
			? node(items.length === 1 ? items[0] : items.join(""), props ?? {})
			: node(props ?? {}, items);
	};

/**
 * Loads one file of the desktop plugin the way OpenCode Desktop does: types
 * dropped, JSX turned into `__rune_jsx` calls, imports into `require`.
 */
export function loadGui(
	file: string,
	modules: Record<string, unknown> = {},
	globals: object = {},
): unknown {
	const path = [".tsx", ".ts"]
		.map((extension) => new URL(file + extension, folder))
		.find((url) => existsSync(url));
	if (!path) throw new Error(`No such plugin file: ${file}`);
	const { code } = transformSync(readFileSync(path, "utf8"), {
		loader: "tsx",
		format: "cjs",
		target: "es2021",
		jsxFactory: "__rune_jsx",
		jsxFragment: "__rune_frag",
	});
	const module: { exports: Record<string, unknown> } = { exports: {} };
	runInNewContext(code, {
		...globals,
		__rune_jsx: jsx((modules["@opencode/ui"] ?? {}) as Ui),
		module,
		require: (id: string) => {
			if (!(id in modules)) throw new Error(`Unknown module: ${id}`);
			return modules[id];
		},
	});
	return module.exports.default ?? module.exports;
}
