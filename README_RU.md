# OpenCode Time

<p align="center">
  <a href="README.md">English</a> |
  <a href="README_RU.md">Русский</a>
</p>

> **Дисклеймер.** Это независимый плагин. Он не связан с проектом OpenCode и компанией Anomaly, не одобрен и не поддерживается ими.

Плагин учитывает активное время ходов OpenCode. Репозиторий содержит интеграцию для OpenCode и UI-плагин Rune. Релизный тег содержит исходный код и собранный каталог `dist/`.

## OpenCode Desktop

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

## Rune Desktop

Скачайте `time-extension-rune-plugin-vX.Y.Z.zip` из [Releases](https://github.com/drode1/opencode-time/releases) или возьмите `plugins/time-extension` из тега и скопируйте в `<data>/plugins/time-extension/`. В macOS `<data>` — `~/Library/Application Support/rune-opencode`. Сборка не нужна. При первом запуске подтвердите включение плагина.

## Разработка

```sh
npm ci
npm run check
```

## Лицензия

MIT, см. [LICENSE](LICENSE).

## Скриншоты

<img src="docs/screenshots/timer.png" width="106" alt="Таймер сессии: 7 мин 55 с">
<img src="docs/screenshots/session-time.png" width="504" alt="Session time: время начала и окончания, длительность и запрос для каждого хода">
