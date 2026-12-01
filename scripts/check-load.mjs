// Smoke check of the bundle: loads `main.js` in Node the way Obsidian evaluates it, with
// the runtime's modules (`obsidian`, `electron`, CodeMirror, Lezer) stubbed, and fails when
// evaluating it throws or it exports no plugin class. tsc and eslint cannot see such errors:
// an import cycle that reads a constant before its module has run (`settings.ts` →
// `integrations.ts` → `jira.ts` → `tasks.ts` → `settings.ts`), a top-level call into a
// missing export, … — Obsidian then only says «Не удалось загрузить плагин».
// Run by `yarn build` after the bundle; on its own: `node scripts/check-load.mjs`.
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";

const require = createRequire(import.meta.url);
const Module = require("node:module");
const bundle = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "main.js");

const RUNTIME = /^(obsidian|electron|@codemirror\/|@lezer\/)/;

// Anything read, called or constructed on the stub gives the stub back, so top-level
// `class … extends Plugin`, `Platform.isDesktop`, `new Notice(…)` and the like all pass.
const stub = new Proxy(function () {}, {
  get: (_target, key) =>
    key === "__esModule" ? false : key === Symbol.toPrimitive ? () => "" : stub,
  apply: () => stub,
  construct: () => stub,
});

const load = Module._load;
Module._load = function (request, ...rest) {
  return RUNTIME.test(request) ? stub : load.call(this, request, ...rest);
};

let exported;
try {
  exported = require(bundle);
} catch (error) {
  console.error(`check-load: main.js throws while loading — Obsidian would refuse the plugin.`);
  console.error(error);
  process.exit(1);
}
const plugin = exported?.default ?? exported;
if (typeof plugin !== "function") {
  console.error("check-load: main.js exports no plugin class.");
  process.exit(1);
}
console.log("check-load: main.js loads");
