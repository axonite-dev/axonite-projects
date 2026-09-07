import {
  App,
  editorInfoField,
  getLinkpath,
  MarkdownPostProcessor,
  MarkdownPostProcessorContext,
  setIcon,
  setTooltip,
} from "obsidian";
import { RangeSetBuilder } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import {
  Decoration,
  DecorationSet,
  EditorView,
  ViewPlugin,
  ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { parseStreamFrontmatter } from "@/model";
import { ProjectsRepository } from "@/repository";
import {
  STREAM_STATUS_COLORS,
  STREAM_STATUS_ICONS,
  STREAM_STATUS_LABELS,
  StreamStatus,
} from "@/settings";

/** Marker class on the prepended icon; also guards the post-processor against decorating twice. */
const ICON_CLASS = "axonite-projects-stream-link-icon";

/** Matches a wikilink `[[target]]` / `[[target|alias]]`, capturing the raw inner text. */
const WIKILINK = /\[\[([^[\]\n]+?)\]\]/g;

/**
 * Builds the status-icon element shared by the reading-view post-processor and
 * the Live Preview editor widget: a `setIcon` span tinted in the canonical
 * per-status color, with the status label as tooltip/aria. Mirrors the streams
 * table and status panel (`STREAM_STATUS_ICONS` / `STREAM_STATUS_COLORS`).
 */
function createStreamLinkIcon(status: StreamStatus): HTMLSpanElement {
  const icon = document.createElement("span");
  icon.className = ICON_CLASS;
  setIcon(icon, STREAM_STATUS_ICONS[status]);
  icon.style.color = STREAM_STATUS_COLORS[status];
  setTooltip(icon, STREAM_STATUS_LABELS[status]);
  icon.setAttribute("aria-label", STREAM_STATUS_LABELS[status]);
  return icon;
}

/**
 * Resolves a link's raw target (the `data-href` of a rendered link, or the inner
 * text of a `[[…]]`) to the status of the stream note it points at, or `null`
 * when it does not resolve to a valid stream note. The alias (`|…`) and subpath
 * (`#…`) are stripped before resolution.
 */
function resolveStreamStatus(
  app: App,
  repository: ProjectsRepository,
  rawTarget: string,
  sourcePath: string,
): StreamStatus | null {
  const linkpath = getLinkpath(rawTarget.split("|")[0]);
  if (!linkpath) return null;
  const target = app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath);
  if (!target || !repository.isStreamNote(target)) return null;
  return (
    parseStreamFrontmatter(app.metadataCache.getFileCache(target)?.frontmatter)?.status ?? null
  );
}

/**
 * Reading-view decoration: prefixes every internal link pointing to a stream
 * note with its status icon. Runs only in Reading view — Live Preview renders
 * inline links through CodeMirror, where post-processors do not reach them, so
 * that mode is handled by {@link streamLinkIconExtension}.
 */
export function streamLinkIconProcessor(
  app: App,
  repository: ProjectsRepository,
): MarkdownPostProcessor {
  return (el: HTMLElement, ctx: MarkdownPostProcessorContext) => {
    const links = el.querySelectorAll<HTMLAnchorElement>("a.internal-link");
    links.forEach((link) => {
      // Post-processors can re-run over an element that already has the icon.
      if (link.previousElementSibling?.classList.contains(ICON_CLASS)) return;

      const raw = link.dataset.href ?? link.getAttribute("href");
      if (!raw) return;

      const status = resolveStreamStatus(app, repository, raw, ctx.sourcePath);
      if (!status) return;

      link.insertAdjacentElement("beforebegin", createStreamLinkIcon(status));
    });
  };
}

/** The status-icon widget placed just before a stream wikilink in Live Preview. */
class StreamLinkIconWidget extends WidgetType {
  constructor(private readonly status: StreamStatus) {
    super();
  }

  eq(other: StreamLinkIconWidget): boolean {
    return other.status === this.status;
  }

  toDOM(): HTMLElement {
    return createStreamLinkIcon(this.status);
  }
}

/**
 * Live Preview decoration: the CodeMirror counterpart to
 * {@link streamLinkIconProcessor}. Scans visible `[[…]]` wikilinks, and for each
 * that resolves to a stream note inserts the status icon just before it.
 *
 * The icon is suppressed while the selection touches the link's range: that is
 * exactly when Obsidian unfolds the rendered link back to its raw `[[…]]`
 * source, so dropping the widget leaves a plain link to edit (and avoids an icon
 * dangling before the literal brackets).
 */
export function streamLinkIconExtension(app: App, repository: ProjectsRepository) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = this.build(view);
      }

      update(update: ViewUpdate): void {
        if (update.docChanged || update.viewportChanged || update.selectionSet) {
          this.decorations = this.build(update.view);
        }
      }

      private build(view: EditorView): DecorationSet {
        const builder = new RangeSetBuilder<Decoration>();
        const sourcePath = view.state.field(editorInfoField, false)?.file?.path ?? "";
        const tree = syntaxTree(view.state);

        for (const { from, to } of view.visibleRanges) {
          const text = view.state.doc.sliceString(from, to);
          WIKILINK.lastIndex = 0;
          let match: RegExpExecArray | null;
          while ((match = WIKILINK.exec(text)) !== null) {
            const start = from + match.index;
            const end = start + match[0].length;

            // Skip links inside code spans / blocks (the parser tags them).
            if (tree.resolveInner(start, 1).name.includes("code")) continue;
            // Editing this link: let Obsidian show the raw source, no icon.
            if (this.selectionTouches(view, start, end)) continue;

            const status = resolveStreamStatus(app, repository, match[1], sourcePath);
            if (!status) continue;

            builder.add(
              start,
              start,
              Decoration.widget({ widget: new StreamLinkIconWidget(status), side: -1 }),
            );
          }
        }
        return builder.finish();
      }

      private selectionTouches(view: EditorView, from: number, to: number): boolean {
        return view.state.selection.ranges.some((r) => r.from <= to && r.to >= from);
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
}
