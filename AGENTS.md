# AGENTS.md - opencode-time

## Project scope

The repository holds OpenCode code. `src/opencode-server.ts` registers the tools `time_list` and `time_last`, and `plugins/time-extension` holds the OpenCode Desktop plugin.

The repository is for OpenCode only: do not add entry points for other agents or a marketplace here.

## Desktop screens

- Screens are written in TSX for Psychoscript: `plugins/time-extension/init.tsx` and the modules next to it. OpenCode Desktop strips the types and parses JSX itself, so there is no build, and the tag holds the sources.
- `contract` in `plugin.toml` sets the contract. The types come from `@opencode/plugin` of the OpenCode version that has this contract: when you raise the contract, raise the package version in `devDependencies` too.
- The engine erases only types: do not use `enum`, `namespace`, constructor parameter properties, or `#private`.
- `npm run typecheck` checks the screens in strict mode with `plugins/tsconfig.json`. The tests load the screen files through `test/gui-module.ts`.

## Checks

Before a commit, run:

```bash
npm run check
```

The aggregator runs lint, typecheck, the tests, and `version:check`. The tests must not build the project again.

## Versions and release

The package version and the lockfile are synchronized with `plugins/time-extension/plugin.toml` through `.version-bump.json`. The primary repository is Forgejo `e.remezov/opencode-time`: on a push to `main`, the `release` job bumps the patch version, creates the tag `vX.Y.Z`, and creates the release. GitHub `drode1/opencode-time` is a mirror, and `github-release.yml` publishes the release there right away from the mirrored tag. Do not push to GitHub directly. Do not use the `opencode-dist` branch.

### Semantic versioning

Use Semantic Versioning. Bug fixes and backward-compatible corrections require PATCH. Backward-compatible features and additions require MINOR. Incompatible changes, incompatible migrations, full redesigns, and operator-designated large features require MAJOR. Before every release, determine and record the bump rationale, update the authoritative version manifests, the lockfile, and the release metadata, and make sure that the tag, package, and release versions match. State the selected bump and the reason in the release notes. Documentation-only changes and internal test-only changes do not change the version unless repository policy says otherwise.

The files `.forgejo/workflows/ci.yml` and `.deploy/` match the shared Forgejo template. Auto-release does not need a manual CHANGELOG entry.

- Do not add `build`, `prepare`, `prepack`, `install`, `preinstall` or `postinstall` to the `package.json` scripts: on an install from Git, npm then runs a nested `npm install`, and OpenCode does not run it and does not load the plugin.
- Keep the packages that the server code imports at run time (`@opencode/client`, `effect`) in `dependencies`: OpenCode installs the plugin from Git without devDependencies.
