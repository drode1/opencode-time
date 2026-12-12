# AGENTS.md - opencode-time

## Область проекта

Репозиторий содержит OpenCode-код. `src/opencode-server.ts` регистрирует инструменты `time_list` и `time_last`, `src/gui.tsx` собирает UI, а `plugins/time-extension` содержит плагин Rune Desktop.

Не добавляйте в этот репозиторий OMP-точку входа или marketplace. OMP-расширение находится в соседнем репозитории `time-extension`.

## Проверки

Перед фиксацией запускайте:

```bash
npm run check
```

Агрегатор запускает lint, typecheck, Vite-сборку, тесты и `version:check`. Тесты не должны собирать проект повторно.

## Версии и выпуск

Версия пакета и lockfile синхронизируются с `plugins/time-extension/plugin.toml` через `.version-bump.json`. Release CI добавляет `dist/` в коммит и выпускает только тег `vX.Y.Z`. Не используйте ветку `opencode-dist`.

Файлы `.forgejo/workflows/ci.yml` и `.deploy/` соответствуют общему эталону Forgejo. Auto-release не требует ручной записи в CHANGELOG.
- Сборка называется `bundle`. Не добавляй в `package.json` скрипты `build`, `prepare`, `prepack`, `install`, `preinstall`, `postinstall`: при установке из Git npm тогда запускает вложенный `npm install`, а Rune его не выполняет и не загружает плагин.
- Пакеты, которые серверный код импортирует при выполнении (`@opencode/client`, `effect`), держи в `dependencies`: OpenCode ставит плагин из Git без devDependencies.
