# OpenCode Time

> **Disclaimer.** This is an independent plugin. It is not affiliated with, endorsed by or maintained by the OpenCode project or Anomaly.
>
> **Дисклеймер.** Это независимый плагин. Он не связан с проектом OpenCode и компанией Anomaly, не одобрен и не поддерживается ими.

[English](#english) · [Русский](#русский)

## English

Tracks the active time of OpenCode turns. The repository holds the OpenCode integration and a Rune UI plugin. A release tag contains the source and the built `dist/`.

### OpenCode Desktop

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

### Rune Desktop

Download `time-extension-rune-plugin-vX.Y.Z.zip` from [Releases](https://github.com/drode1/opencode-time/releases) or take `plugins/time-extension` from the tag, and copy it to `<data>/plugins/time-extension/`. On macOS `<data>` is `~/Library/Application Support/rune-opencode`. No build is needed. Allow the plugin on first start.

### Development

```sh
npm ci
npm run check
```

### License

MIT, see [LICENSE](LICENSE).

## Русский

Плагин учитывает активное время ходов OpenCode. Репозиторий содержит интеграцию для OpenCode и UI-плагин Rune. Релизный тег содержит исходный код и собранный каталог `dist/`.

### OpenCode Desktop

Подключите точный тег в `opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "git+https://github.com/drode1/opencode-time.git#vX.Y.Z"
  ]
}
```

Таймер показывает время текущего хода. Клик по таймеру или `/time` открывает историю. `/time-reset` сбрасывает счётчик или скрывает более ранние интервалы, историю чата он не меняет. Агенту доступны инструменты `time_list` и `time_last`, они читают историю корневой сессии через локальный сервис OpenCode.

### Rune Desktop

Скачайте `time-extension-rune-plugin-vX.Y.Z.zip` из [Releases](https://github.com/drode1/opencode-time/releases) или возьмите `plugins/time-extension` из тега и скопируйте в `<data>/plugins/time-extension/`. В macOS `<data>` — `~/Library/Application Support/rune-opencode`. Сборка не нужна. При первом запуске подтвердите включение плагина.

### Разработка

```sh
npm ci
npm run check
```

### Лицензия

MIT, см. [LICENSE](LICENSE).

## Screenshots / Скриншоты

<img src="docs/screenshots/timer.png" width="106" alt="Таймер сессии: 7 мин 55 с">
<img src="docs/screenshots/session-time.png" width="504" alt="Session time: время начала и окончания, длительность и запрос для каждого хода">
