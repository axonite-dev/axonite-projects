# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Rules

- **Never commit automatically.** Do not run `git commit` (or `git push`) unless the user explicitly asks for it in that request. Make changes and leave them staged/unstaged for the user to review.

## Project

Axonite Projects is an Obsidian plugin (TypeScript) for managing project delivery: **projects → streams**, with per-stream status (`backlog → active → paused / blocked → done`) and a change log. The defining design choice: **entities are stored as Markdown notes with YAML frontmatter inside the vault, not in a plugin-private database.** This keeps master data portable, git-versionable, and usable by Dataview and Obsidian search. Plugin settings (the root folder) are the only thing kept in `data.json` via `loadData`/`saveData`.

### File layout

Everything lives under the configurable root folder (default `Projects`):

```
Projects/                              # root folder (configurable in settings)
  <PROJECT_NAME>/                      # project folder
    <PROJECT_NAME>.md                  # project note (frontmatter: type: project)
    Streams/                           # streams container
      <YYYY>/                          # year
        <MM>/                          # month, zero-padded (01–12)
          <STREAM_NAME>/               # stream folder
            <STREAM_NAME>.md           # stream note (frontmatter + change log)
```

`<PROJECT_NAME>` / `<STREAM_NAME>` are filesystem-path-safe names. A stream's `<YYYY>/<MM>` is fixed at **creation time** and never changes afterward (a status change does not move the folder). See `docs/tasks.md` for the canonical description.

The project is at an early stage — `src/main.ts` is currently an empty `Plugin` shell that only loads settings. The build/lint/format toolchain is in place; the feature work is decomposed in `docs/tasks.md`. **Read `docs/tasks.md` before implementing features** — it defines the MVP increments (data model & storage → entity creation → status & change log → in-note widgets) and what's explicitly out of scope. Management UI is embedded directly into notes as widgets (stream status panel, log-entry button, project toolbar); the exceptions are three `ItemView`s. The first is the **project streams tab** — a **left-sidebar** `ItemView` (`axonite-project-streams`) hosting the streams widget (`src/StreamsWidget.ts`), scoped to the project named in its leaf state. There is no in-note streams table any more: the former `axonite-projects-streams` code block was removed, so the tab is the widget's only host. It is opened from the ribbon button «Проекты», which pops up a custom projects menu (`src/ProjectsMenuPopup.ts`) to its right; picking a project opens its tab, or reveals the tab it already has (one tab per project). The **project report page** (`src/ProjectReportView.ts`, type `axonite-project-report`) is a **main-area** `ItemView`: the logs list of one project with a permanent log-period filter bar (quick «Вчера» / «За неделю» / reset) and a copy button that serializes the report with links to the stream notes. It is opened from the «⋯» menu in the streams tab's project header, one tab per project. The **project Gantt page** (`src/ProjectGanttView.ts`, type `axonite-project-gantt`, pure geometry in `src/gantt.ts`) is the third, also a **main-area** `ItemView` from the same «⋯» menu: one row per stream, the optional `start`/`end` frontmatter dates (`YYYY-MM-DD`, inclusive) drawn as bars that are dragged/resized in whole days (writes go through `ProjectsRepository.setStreamDates`, which appends a 📅-marked change-log entry and bumps `updated` when the dates actually change; repeated edits within an hour are folded into the trailing 📅 entry instead of adding new ones), stream dependencies (`depends_on` frontmatter, a list of wikilinks to sibling streams, edited from the bar's context menu) drawn as arrows and enforced finish-to-start on drag — a dependent bar cannot start before its predecessors end, and a predecessor dragged onto its dependents pushes them forward along the chain (pure logic in `gantt.ts`: `collectDependencies`, `constrainBarStart`, `pushSuccessors`), with the streams tab's stale-stream accent dot repeated at the right edge of the names column (`is-stale` on the name cell, same `streamStaleness` rule), a day/week/month zoom, streams filter, an optional grouping of rows by priority (toolbar toggle «По критичности», pure logic `groupGanttTreeByPriority` in `gantt.ts` — sections are cut by the **root's** priority, so a subtree is never split across them, one heading per section spanning both grid columns and sticking under the timeline header until the next section pushes it out — which is why the chart is not one grid but a grid per section, the header row and one per group: in Chromium a sticky grid item is held by the grid container, not by its own grid area; a heading carries a fold chevron and a click anywhere on its band folds the section down to the heading alone — it slides shut over `--axonite-gantt-fold`, clipped with `overflow: clip` rather than `hidden`, which would make the section a scroll container and break both sticky columns, while the dependency arrows fade for the duration because their single layer cannot follow rows being clipped away (`ProjectGanttView.animateFold`) — the folded set being remembered per project in `data.json` next to the zoom and dropped whenever the grouping itself changes — pure logic `rebaseCollapsedSections` / `toggleCollapsedSection` in `gantt.ts`) and names-column width remembered per project in `data.json` (`ganttViews`). A stream note's status panel has a «Показать на Ганте» button (icon-only, leftmost in the panel) that jumps to this page: the note's leaf itself becomes the Gantt tab (or is closed when the project's Gantt tab already exists), and the landed chart scrolls the stream's row into view (clearing the streams filter if it hid the stream) and highlights its name cell once (`ProjectGanttView.focusStream`, `openProjectGanttTab` options `replaceLeaf` / `focusStream`). Streams also **nest**, one level deep (`parent` frontmatter, a wikilink to a sibling stream; `ProjectsRepository.setStreamParent`, no log entry): the chart draws a child indented under its parent with a rail and a fold chevron, and the tree is assembled by `buildGanttTree` / `flattenGanttTree` in `gantt.ts`. One rule keeps it one level deep and cycle-free in a single pass over any hand-edited frontmatter — _a stream somebody points at stays a root, whatever its own `parent` says_ — so mutual links promote both sides, a chain promotes its middle, and a parent is never a child. Nesting is created by dragging a stream's **name** onto another name (`beginNestDrag`: `CLICK_SLOP` arms it, `suppressClick` stops the note opening, `elementFromPoint` picks the target, the left `UNNEST_ZONE` of the names column detaches) or from the «Вложить в» / «Вынести в корень» context menu. **Dates are shown, not policed**: a parent keeps its own `start`/`end` and constrains nothing, a thin rollup lane under its bar carries the children's real span with a notch per child (so a folded parent still shows the shape of its work) and paints the part sticking out of the parent's window in `--color-red` with a ⚠ in the name cell — `rollupBar` / `rollupOverflow`, reconciled on demand by «Подогнать сроки под дочерние». That follows the rule dependencies already obey (a violation is drawn, not repaired), which is why nesting adds no constraint any drag must satisfy. The parent's bar **body** moves the whole subtree rigidly (`shiftSubtree`; dependencies hold the block as a unit, links inside it constrain nothing) while its **handles** move only its own window; a subtree commit writes a note per member, so `commitDates` raises a `committing` flag that parks the refresh debounce until the whole batch lands. Folded parents are remembered per project in `data.json` as `collapsedParents` — a field of its own beside `collapsed`, because a grouping change must not drop them, and unlike a section fold a subtree fold cannot animate (a row can never be shorter than the section grid's `grid-auto-rows` minimum, and giving a subtree its own grid would break the sticky group heading sections exist for). The toolbar's left end is a project switcher (the project's icon, name and a chevron) that opens a `Menu` of every project; picking one re-targets the same tab via `leaf.setViewState`, so `setState` swaps the chart and restores that project's saved zoom/filter/width. Toolbar/header icon buttons use Obsidian's own flat `clickable-icon` (no frame until hover); a set filter is marked with a dot via our own `is-filtered` class — never `is-active`, which themes render as a filled toggle. **Change logs live only there** — the streams widget shows a table and nothing else (no view switcher, no log-period filter); its `StreamsFilter` constrains streams by frontmatter, while the report filters entries by its own `LogPeriod`.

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
- **Data model lives in the vault.** Each entity is a note with a `type` frontmatter field (`project` / `stream`); hierarchy is expressed via the folder layout under the configured `rootFolder` (see "File layout" above) and/or frontmatter references. A stream's change log lives in its note body as dated entries. When adding features, read and write through the vault API (`app.vault`, `app.metadataCache`) rather than introducing a separate store. Stream statuses are defined in `src/settings.ts` (`STREAM_STATUSES`).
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
