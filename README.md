# Time for OpenCode

Time tracking for sessions

<p align="center">
  <a href="README.md">English</a> |
  <a href="README_RU.md">Русский</a>
</p>

> **Disclaimer.** This is an independent plugin. It is not affiliated with, endorsed by or maintained by the OpenCode project or Anomaly.

Tracks the active time of OpenCode turns. The repository holds the OpenCode integration and an OpenCode Desktop UI plugin.

## Requirements

- **Timer and history on the desktop:** OpenCode Desktop 2.6.7 or newer (GUI contract 1.23).
- **`time_list` and `time_last`:** an OpenCode 2.x server. Nothing else to install: macOS on Apple silicon and Linux x64 use the packaged Rust sidecar, other platforms the bundled TypeScript.
- **Development:** Node.js, npm and the Rust toolchain from `rust-toolchain.toml`.

## OpenCode Desktop

Install and update the plugin from the Git package in `opencode.json` over SSH with a published tag:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "git+ssh://git@github.com/drode1/opencode-time.git#vX.Y.Z"
  ]
}
```

Do not clone or copy plugin files manually, do not install with `opencode-desktop --plugin-dir`, and do not remove plugin directories to upgrade.

The timer shows active time for the session. Expand a day to see individual runs. After confirmation, × removes a run or day and Clear resets the local session log. Messages and server-side history stay intact. Click it or run `/time` to open the history. For the 50 sessions read last, Desktop keeps the timestamps of finished runs and the first line of their prompts (up to 100 characters), so it rereads only new messages. The agent gets the `time_list` and `time_last` tools, which read the root session history through the local OpenCode service. `time_list` returns 15 newest tracks by default. Use `offset` and `limit` (1–100) for older tracks; refs keep their positions in the full snapshot.

The machine-readable output includes the existing title, status, duration, timestamps, id and agent fields. When the originating prompt contains HTTP(S) links, both tools add `links=<url> <url>` with up to 10 deduplicated links; credentials and query values that look like secrets are removed.

`time_list` and `time_last` also count subagents of the root session at any depth, found by `parentID`. Their time goes to the root track during which or after which it happened, up to the start of the next track, so background work that outlives the turn is included. The same evidence rule applies to the root session and to every subagent: only work with its own timestamps counts. That is successful model steps up to the end of the model stream (or, if it was not recorded, up to the first tool start) without question waits, finished tool calls including CI waits (`wait_for_pipeline` and `wait_for_job`), and the running step or tool of an active session. Gaps between steps, retry waits, failed steps (apart from reasoning that finished before a later part began and tool calls that completed), steps closed with neither a stream end nor a finish reason, tool calls aborted by an interruption or restart, waits on a counted subagent, idle time of the root turn, and compaction are left out. A hung tool call still counts. Overlapping intervals are counted once, so work of a child or a CI wait still counts while the root is idle, and `endedAt` moves to the last counted moment. The numbers for a completed track can therefore grow while its background subagents are still working. Without access to the full history, only the current context of the root session is read and subagents are not counted. The Desktop timer and history do not include subagent time.

To avoid rereading long histories, the tools keep a cache in their own SQLite file, `<data>/opencode/plugin-time/cache.db`, where `<data>` is `$XDG_DATA_HOME` or `~/.local/share` (file mode 0600, WAL). It holds timestamps, message and session ids and digests, never message text. A warm call reads the tail of the root history, only the subagents whose history changed or is still unfinished, and lists only the root and the subagents that are running, have changed or already have their own subagents. After a restart, titles are read again by message id. A revert, a missing checkpoint or a new plugin version causes a full read. A damaged file is rebuilt; a locked, unusable or newer one is skipped and the history is read in full. Entries of deleted sessions are removed, and entries unused for 30 days expire. The cache that earlier versions kept in OpenCode's plugin storage is deleted on start. A subagent attached to an idle session by a direct API call, without any activity in that session, is picked up only after the session changes. Neighbouring sessions, such as other agents of a fleet, are not added up: only the session's own tree counts.

## Desktop UI and sidecar

The package exports `plugins/time-extension/plugin.toml` as `./gui-experimental`, so the Desktop UI plugin loads from the same Git package. On first start allow the plugin in **Settings → Extensions → Plugins** if OpenCode shows `Waiting for your OK`.

The server package keeps its OpenCode adapters in TypeScript. The time of every track, the union of its intervals, is counted in the packaged Rust `opencode-time-sidecar` over line-oriented stdio RPC, with one start per tool call, when the binary for the host platform is available. Release tags contain the Linux x64 and macOS arm64 sidecars in `dist/sidecar/`; when the binary for the host platform is absent, for example in a Git install on Windows or Intel macOS, or does not start and answer within 2 seconds, the bundled TypeScript implementation counts instead. The desktop screens in `plugins/time-extension` are TSX for Psychoscript, OpenCode Desktop's JavaScript engine: the app reads `init.tsx` and `tracks.ts` as they are, so nothing is built.

## Rollback

To roll back, change the versioned tag in the same `git+ssh://` plugin entry in `opencode.json` to a previously published tag, then restart OpenCode. Rollback uses the same Git package and versioned ref, so it needs no manual cloning, no `opencode-desktop --plugin-dir`, and no `rm -rf` plugin deletion. To list published tags without cloning the repository:

```sh
git ls-remote --tags git@github.com:drode1/opencode-time.git 'refs/tags/v*'
```

## Development

```sh
npm ci
npm run check
```

## License

MIT, see [LICENSE](LICENSE).

## Screenshots

<img src="docs/screenshots/timer.png" width="106" alt="Session timer at 7 minutes and 55 seconds">
<img src="docs/screenshots/session-time.png" width="464" alt="Time with start, end, duration and prompt for each turn">
