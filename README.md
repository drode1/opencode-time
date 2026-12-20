# OpenCode Time

<p align="center">
  <a href="README.md">English</a> |
  <a href="README_RU.md">Русский</a>
</p>

> **Disclaimer.** This is an independent plugin. It is not affiliated with, endorsed by or maintained by the OpenCode project or Anomaly.

Tracks the active time of OpenCode turns. The repository holds the OpenCode integration and a Rune UI plugin. A release tag contains the source and the built `dist/`.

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

The timer shows the time of the current turn. Click it or run `/time` to open the history. `/time-reset` resets the counter or hides earlier intervals; it does not change the chat history. The agent gets the `time_list` and `time_last` tools, which read the root session history through the local OpenCode service.

## Rune Desktop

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
<img src="docs/screenshots/session-time.png" width="504" alt="Session time with start, end, duration and prompt for each turn">
