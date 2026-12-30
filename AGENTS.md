# AGENTS.md - opencode-time

## Область проекта

Репозиторий содержит OpenCode-код. `src/opencode-server.ts` регистрирует инструменты `time_list` и `time_last`, а `plugins/time-extension` содержит плагин OpenCode Desktop.

Репозиторий только для OpenCode: точки входа других агентов и marketplace сюда не добавляйте.

## Экраны Desktop

- Экраны пишутся на TSX под Psychoscript: `plugins/time-extension/init.tsx` и модули рядом с ним. OpenCode Desktop сам убирает типы и разбирает JSX, поэтому сборки нет, а в тег попадают исходники.
- Контракт задаёт `contract` в `plugin.toml`. Типы берутся из `@opencode/plugin` той версии OpenCode, где этот контракт есть: поднимая контракт, поднимайте и версию пакета в `devDependencies`.
- Движок стирает только типы: не используйте `enum`, `namespace`, параметры-свойства конструктора и `#private`.
- `npm run typecheck` проверяет экраны в строгом режиме по `plugins/tsconfig.json`. Тесты загружают файлы экранов через `test/gui-module.ts`.

## Проверки

Перед фиксацией запускайте:

```bash
npm run check
```

Агрегатор запускает lint, typecheck, тесты и `version:check`. Тесты не должны собирать проект повторно.

## Версии и выпуск

Версия пакета и lockfile синхронизируются с `plugins/time-extension/plugin.toml` через `.version-bump.json`. Основной репозиторий - Forgejo `e.remezov/opencode-time`: job `release` на push в `main` поднимает patch-версию, ставит тег `vX.Y.Z` и создаёт релиз. GitHub `drode1/opencode-time` - зеркало, релиз там сразу публикует `github-release.yml` по зеркальному тегу. Напрямую в GitHub не отправляй. Не используйте ветку `opencode-dist`.

### Семантическое версионирование

Используйте Semantic Versioning. Для исправлений ошибок и обратно совместимых исправлений требуется PATCH. Для обратно совместимых возможностей и дополнений требуется MINOR. Для несовместимых изменений, несовместимых миграций, полных переработок и крупных возможностей, назначенных оператором, требуется MAJOR. Перед каждым выпуском определите и зафиксируйте причину выбранного bump, обновите авторитетные манифесты версий, lockfile и release metadata и убедитесь, что версия тега, пакета и релиза совпадает. В release notes укажите выбранный bump и причину. Изменения только в документации и внутренних тестах не меняют версию, если политика репозитория не требует иного.

Файлы `.forgejo/workflows/ci.yml` и `.deploy/` соответствуют общему эталону Forgejo. Auto-release не требует ручной записи в CHANGELOG.
- Не добавляй в `package.json` скрипты `build`, `prepare`, `prepack`, `install`, `preinstall`, `postinstall`: при установке из Git npm тогда запускает вложенный `npm install`, а OpenCode его не выполняет и не загружает плагин.
- Пакеты, которые серверный код импортирует при выполнении (`@opencode/client`, `effect`), держи в `dependencies`: OpenCode ставит плагин из Git без devDependencies.
