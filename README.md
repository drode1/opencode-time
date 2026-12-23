# Time

Time tracking for sessions

<p align="center">
  <a href="README.md">English</a> |
  <a href="README_RU.md">Русский</a>
</p>

> **Disclaimer.** This is an independent plugin. It is not affiliated with, endorsed by or maintained by the OpenCode project or Anomaly.

Tracks the active time of OpenCode turns. The repository holds the OpenCode integration and a Rune UI plugin.

## OpenCode Desktop

Add an exact tag to `opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "git+https://github.com/drode1/opencode-time.git#vX.Y.Z"
  ]
}
```

The timer shows active time for the session. Expand a day to see individual runs. After confirmation, × removes a run or day and Clear resets the local session log. Messages and server-side history stay intact. Click it or run `/time` to open the history. The agent gets the `time_list` and `time_last` tools, which read the root session history through the local OpenCode service. `time_list` returns 15 newest tracks by default. Use `offset` and `limit` (1–100) for older tracks; refs keep their positions in the full snapshot.

`time_list` and `time_last` also count subagents of the root session at any depth, found by `parentID`. Their time goes to the root track during which or after which it happened, up to the start of the next track, so background work that outlives the turn is included. Only work with its own timestamps counts for a subagent: successful model steps up to the end of the model stream (or, if it was not recorded, up to the first tool start) without question waits, finished tool calls, and the running step or tool of an active session. Gaps between steps, failed steps (apart from reasoning that finished before a later part began and tool calls that completed), steps closed with neither a stream end nor a finish reason, tool calls aborted by an interruption or restart, waits on a counted subagent, CI waits (`wait_for_pipeline` and `wait_for_job`), and compaction are left out. Code Mode records no timing for the calls inside `execute`, so it is left out only when those waits are its sole calls; a script that mixes them with other calls, or moved to the background without a call list, counts in full, as does a tool call that hung. Root tracks are measured by turns as before. Overlapping intervals are counted once, and `endedAt` moves to the last counted moment. The numbers for a completed track can therefore grow while its background subagents are still working. Without access to the full history, only the current context of the root session is read and subagents are not counted. The Desktop timer and history do not include subagent time.

To avoid rereading long histories, the tools keep a cache in their own SQLite file, `<data>/opencode/plugin-time/cache.db`, where `<data>` is `$XDG_DATA_HOME` or `~/.local/share` (file mode 0600, WAL). It holds timestamps, message and session ids and digests, never message text. A warm call reads the tail of the root history, only the subagents whose history changed or is still unfinished, and lists only the root and the subagents that are running, have changed or already have their own subagents. After a restart, titles are read again by message id. A revert, a missing checkpoint or a new plugin version causes a full read. A damaged file is rebuilt; a locked, unusable or newer one is skipped and the history is read in full. Entries of deleted sessions are removed, and entries unused for 30 days expire. The cache that earlier versions kept in OpenCode's plugin storage is deleted on start. A subagent attached to an idle session by a direct API call, without any activity in that session, is picked up only after the session changes. Neighbouring sessions, such as other agents of a fleet, are not added up: only the session's own tree counts.

## Rune Desktop

The package exports `plugins/time-extension/plugin.toml` as `./gui-experimental`. Only install manually if the Git package has not loaded the timer.

Download `time-extension-rune-plugin-vX.Y.Z.zip` from [Releases](https://github.com/drode1/opencode-time/releases) or take `plugins/time-extension` from the tag, and copy it to `<data>/plugins/time-extension/`. On macOS `<data>` is `~/Library/Application Support/rune-opencode`. No build is needed. Allow the plugin on first start.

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
