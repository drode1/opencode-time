import { createHash } from "node:crypto";
import { chmodSync, closeSync, mkdirSync, openSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Plugin } from "@opencode/plugin";
import manifest from "../package.json" with { type: "json" };

// Bump together with a migration in `migrate`.
const SCHEMA = 1;
const DAY = 86_400_000;
const KEEP = 30 * DAY;

export function defaultCacheFile(): string {
	const data = process.env.XDG_DATA_HOME || join(homedir(), ".local/share");
	return join(data, "opencode", "plugin-time", "cache.db");
}

export const digest = (value: unknown) =>
	createHash("sha256")
		.update(JSON.stringify(value ?? null))
		.digest("base64");

// SQLITE_CORRUPT and SQLITE_NOTADB, possibly as extended codes.
function isCorrupt(error: unknown): boolean {
	const { errcode, message } = (error ?? {}) as {
		errcode?: number;
		message?: string;
	};
	return (
		[11, 26].includes((errcode ?? 0) & 0xff) ||
		/malformed|not a database/i.test(message ?? "")
	);
}

function discard(file: string): void {
	for (const suffix of ["", "-wal", "-shm"])
		rmSync(file + suffix, { force: true });
}

// The cache can always be rebuilt, so an older schema is simply replaced. A
// newer one belongs to a newer plugin running next to this one: leave it.
function migrate(db: DatabaseSync): boolean {
	const version = () =>
		(db.prepare("PRAGMA user_version").get() as { user_version: number })
			.user_version;
	if (version() === SCHEMA) return true;
	db.exec("BEGIN IMMEDIATE");
	const found = version();
	if (found < SCHEMA)
		db.exec(`DROP TABLE IF EXISTS node;
			CREATE TABLE node (
				root TEXT NOT NULL,
				session TEXT NOT NULL,
				release TEXT NOT NULL,
				value TEXT NOT NULL,
				used INTEGER NOT NULL,
				PRIMARY KEY (root, session)
			) WITHOUT ROWID;
			PRAGMA user_version = ${SCHEMA}`);
	db.exec("COMMIT");
	return found <= SCHEMA;
}

async function openDatabase(
	file: string,
	retry = true,
): Promise<DatabaseSync | undefined> {
	let db: DatabaseSync | undefined;
	try {
		const { DatabaseSync } = await import("node:sqlite");
		mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
		// WAL and shared memory files inherit the mode of the database file.
		closeSync(openSync(file, "a", 0o600));
		chmodSync(file, 0o600);
		db = new DatabaseSync(file);
		db.exec(
			"PRAGMA busy_timeout = 200; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA secure_delete = ON",
		);
		if (migrate(db)) return db;
		db.close();
	} catch (error) {
		try {
			db?.close();
		} catch {}
		if (retry && isCorrupt(error)) {
			try {
				discard(file);
			} catch {
				return undefined;
			}
			return openDatabase(file, false);
		}
	}
	return undefined;
}

// Expiry scans the whole file, so one pass per process and root is enough.
const swept = new Set<string>();

export type SessionCache = Awaited<ReturnType<typeof openCache>>;

// Timestamps, ids and digests only, never message text. Any release
// invalidates the entries, and a database failure only costs a full read.
export async function openCache(file: string | undefined, rootID: string) {
	let db = file ? await openDatabase(file) : undefined;
	const stored = new Map<string, string>();
	const attempt = <T>(work: (db: DatabaseSync) => T): T | undefined => {
		if (!db) return undefined;
		try {
			return work(db);
		} catch (error) {
			if (file && isCorrupt(error)) {
				try {
					db.close();
					discard(file);
				} catch {}
				db = undefined;
			}
			return undefined;
		}
	};
	attempt((db) => {
		const key = `${file}\n${rootID}`;
		if (swept.has(key)) return;
		const now = Date.now();
		db.prepare("DELETE FROM node WHERE used < ?").run(now - KEEP);
		db.prepare("UPDATE node SET used = ? WHERE root = ? AND used < ?").run(
			now,
			rootID,
			now - DAY,
		);
		swept.add(key);
	});
	return {
		read<T>(sessionID: string): T | undefined {
			return attempt((db) => {
				const row = db
					.prepare(
						"SELECT value FROM node WHERE root = ? AND session = ? AND release = ?",
					)
					.get(rootID, sessionID, manifest.version) as
					| { value: string }
					| undefined;
				if (!row) return undefined;
				stored.set(sessionID, row.value);
				return JSON.parse(row.value) as T;
			});
		},
		write(sessionID: string, value: object): void {
			const json = JSON.stringify(value);
			if (stored.get(sessionID) === json) return;
			attempt((db) =>
				db
					.prepare("INSERT OR REPLACE INTO node VALUES (?, ?, ?, ?, ?)")
					.run(rootID, sessionID, manifest.version, json, Date.now()),
			);
		},
		// Drops entries of subagents that no longer exist.
		prune(sessionIDs: ReadonlySet<string>): void {
			attempt((db) =>
				db
					.prepare(
						"DELETE FROM node WHERE root = ? AND session NOT IN (SELECT value FROM json_each(?))",
					)
					.run(rootID, JSON.stringify([...sessionIDs])),
			);
		},
		close(): void {
			attempt((db) => db.close());
			db = undefined;
		},
	};
}

async function forget(file: string, sessionID: string): Promise<void> {
	const db = await openDatabase(file);
	try {
		db?.prepare("DELETE FROM node WHERE root = ? OR session = ?").run(
			sessionID,
			sessionID,
		);
	} finally {
		db?.close();
	}
}

export async function forgetDeleted(
	events: Plugin.Context["event"],
	file: string,
	signal: AbortSignal,
): Promise<void> {
	try {
		for await (const event of events.subscribe({
			types: ["session.deleted"],
			signal,
		})) {
			if (event.type === "session.deleted")
				await forget(file, event.data.sessionID).catch(() => {});
		}
	} catch {}
}

// Releases up to 0.10.19 kept the cache, with prompt lines, in plugin storage.
export async function dropStorageCache(
	storage: Plugin.Context["storage"],
): Promise<void> {
	try {
		let after: string | undefined;
		do {
			const page = await storage.scan({
				prefix: "history/",
				after,
				limit: 100,
			});
			for (const { key } of page.entries) await storage.remove(key);
			after = page.next;
		} while (after);
	} catch {}
}
