import type { Plugin } from "@opencode/plugin";
import manifest from "../package.json" with { type: "json" };

export type CacheStore = Pick<
	Plugin.Context["storage"],
	"get" | "set" | "remove" | "scan"
>;

export type SessionCache = ReturnType<typeof openCache>;

// Entries live in the plugin's durable storage under the root session. Any
// release invalidates them, and a storage failure only costs a full read.
export function openCache(store: CacheStore | undefined, rootID: string) {
	const prefix = `history/${rootID}/`;
	return {
		async read<T>(sessionID: string): Promise<T | undefined> {
			try {
				const entry = (await store?.get(prefix + sessionID)) as
					| { version: string; value: T }
					| undefined;
				return entry?.version === manifest.version ? entry.value : undefined;
			} catch {
				return undefined;
			}
		},
		async write(sessionID: string, value: object): Promise<void> {
			try {
				await store?.set(
					prefix + sessionID,
					JSON.parse(JSON.stringify({ version: manifest.version, value })),
				);
			} catch {}
		},
		// Drops entries of subagents that no longer exist.
		async prune(sessionIDs: ReadonlySet<string>): Promise<void> {
			try {
				let after: string | undefined;
				do {
					const page = await store?.scan({ prefix, after, limit: 100 });
					for (const { key } of page?.entries ?? [])
						if (!sessionIDs.has(key.slice(prefix.length)))
							await store?.remove(key);
					after = page?.next;
				} while (after);
			} catch {}
		},
	};
}
