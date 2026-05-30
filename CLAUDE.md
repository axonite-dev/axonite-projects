# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Rules

- **Never commit automatically.** Do not run `git commit` (or `git push`) unless the user explicitly asks for it in that request. Make changes and leave them staged/unstaged for the user to review.

## Project

Axonite Projects is an Obsidian plugin (TypeScript) for managing project delivery: **organizations → projects → streams**, with per-stream status (`backlog → active → paused / blocked → done`) and a change log. The defining design choice: **entities are stored as Markdown notes with YAML frontmatter inside the vault, not in a plugin-private database.** This keeps master data portable, git-versionable, and usable by Dataview and Obsidian search. Plugin settings (the root folder) are the only thing kept in `data.json` via `loadData`/`saveData`.

The project is at an early stage — `src/main.ts` is currently an empty `Plugin` shell that only loads settings. The build/lint/format toolchain is in place; the feature work is decomposed in `docs/tasks.md`. **Read `docs/tasks.md` before implementing features** — it defines the MVP increments (data model & storage → entity creation → status & change log → side-panel view) and what's explicitly out of scope.

The sibling plugin `../axonite-memos` shares the same toolchain and conventions and is a useful reference for working patterns (settings tab, modals, vault file I/O, `styles.css` using Obsidian CSS variables).

## Commands

```bash
yarn install        # install dependencies (Yarn v1 / Classic)
yarn dev            # esbuild watch mode → main.js
yarn build          # typecheck (tsc -noEmit) + production esbuild bundle
yarn typecheck      # tsc -noEmit -skipLibCheck
yarn lint           # eslint "src/**/*.ts"
yarn lint:fix       # eslint --fix
yarn format         # prettier --write
yarn format:check   # prettier --check
```

There is no test runner configured yet. Verification is manual in Obsidian (see "Testing in a vault").

## Architecture & build

- **Entry point:** `src/main.ts` exports the default `AxoniteProjectsPlugin extends Plugin`. esbuild bundles it into `main.js` at the repo root (next to `manifest.json`) — this is the only build artifact Obsidian loads.
- **Data model lives in the vault.** Each entity is a note with a `type` frontmatter field (`organization` / `project` / `stream`); hierarchy is expressed via frontmatter references and/or folder layout under the configured `rootFolder`. A stream's change log lives in its note body as dated entries. When adding features, read and write through the vault API (`app.vault`, `app.metadataCache`) rather than introducing a separate store. Stream statuses are defined in `src/settings.ts` (`STREAM_STATUSES`).
- **`esbuild.config.mjs`** is the build script (not a config object): `node esbuild.config.mjs` watches, `node esbuild.config.mjs production` does a one-shot minified build. Output format is CJS. `obsidian`, `electron`, and CodeMirror/`@lezer` packages are marked `external` (provided by the Obsidian runtime) — never bundle them.
- **`manifest.json`** declares the plugin id/version/`minAppVersion` for Obsidian. Keep `version` in sync with `package.json`.
- **Path alias:** `@/*` maps to `src/*` (tsconfig `paths`).
- TypeScript is `strict` with `noUnusedLocals`/`noUnusedParameters`; prefix intentionally-unused args with `_` to satisfy both tsc and eslint.

## Testing in a vault

The plugin loads from `<vault>/.obsidian/plugins/axonite-projects/` and needs `manifest.json`, `main.js`, and (later) `styles.css`. For development, symlink the project so `yarn dev` rebuilds are picked up live:

```bash
ln -s "$(pwd)" "/path/to/vault/.obsidian/plugins/axonite-projects"
```

Then enable **Axonite Projects** under Settings → Community plugins (reload plugins after rebuilds).
