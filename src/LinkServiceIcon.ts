import {
  App,
  editorInfoField,
  MarkdownPostProcessor,
  MarkdownPostProcessorContext,
  setIcon,
  setTooltip,
  TFile,
} from "obsidian";
import { RangeSetBuilder } from "@codemirror/state";
import {
  Decoration,
  DecorationSet,
  EditorView,
  ViewPlugin,
  ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { linksSectionLineRange } from "@/model";
import { ProjectsRepository } from "@/repository";
import {
  LinkService,
  resolveLinkService,
  UNKNOWN_LINK_ICON,
  UNKNOWN_LINK_SERVICE,
} from "@/linkServices";

/** Marker class on the prepended icon; also guards the post-processor against decorating twice. */
const ICON_CLASS = "axonite-projects-link-service-icon";

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * Builds the service glyph shared by the reading-view post-processor and the Live
 * Preview widget. Known services are drawn from the inlined Simple Icons path
 * data; the unknown-service fallback goes through `setIcon` so it picks up
 * Obsidian's own Lucide set. Either way the glyph inherits `currentColor`.
 *
 * The brand color is handed to CSS as a custom property rather than set as an
 * inline `color`: the dark-theme variant then wins through a plain `.theme-dark`
 * rule (an inline color could not be overridden), so flipping the theme re-tints
 * the icons on the spot. Services with no dark variant fall back to the one
 * color — see `linkServices.ts`.
 */
function createLinkServiceIcon(service: LinkService): HTMLSpanElement {
  const icon = document.createElement("span");
  icon.className = ICON_CLASS;
  icon.dataset.service = service.key;
  if (service.color) icon.style.setProperty("--axonite-link-service-color", service.color);
  if (service.colorDark) {
    icon.style.setProperty("--axonite-link-service-color-dark", service.colorDark);
  }

  if (service === UNKNOWN_LINK_SERVICE) {
    setIcon(icon, UNKNOWN_LINK_ICON);
  } else {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "svg-icon");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "currentColor");
    // A multicolor mark paints its own sub-paths and so ignores the theme tint; a
    // monochrome one is a single `currentColor` path driven by the CSS variables.
    const glyphs =
      typeof service.path === "string" ? [{ d: service.path, fill: null }] : service.path;
    for (const glyph of glyphs) {
      const path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("d", glyph.d);
      if (glyph.fill) path.setAttribute("fill", glyph.fill);
      svg.appendChild(path);
    }
    icon.appendChild(svg);
  }

  setTooltip(icon, service.label);
  icon.setAttribute("aria-label", service.label);
  return icon;
}

/**
 * Reading-view decoration: inside the `## Ссылки` section of a stream note,
 * prefixes every external link with the glyph of the service it points at. The
 * Live Preview counterpart is {@link linkServiceIconExtension} — post-processors
 * do not reach CodeMirror-rendered text, exactly as with the stream-link and
 * log-event icons.
 */
export function linkServiceIconProcessor(
  app: App,
  repository: ProjectsRepository,
): MarkdownPostProcessor {
  return (el: HTMLElement, ctx: MarkdownPostProcessorContext) => {
    // `isStreamPath`, not `isStreamNote`: the latter reads the metadata cache,
    // which is empty for a beat right after the plugin writes to the note.
    const file = app.vault.getAbstractFileByPath(ctx.sourcePath);
    if (!(file instanceof TFile) || !repository.isStreamPath(file)) return;

    // Skip only when the block is *known* to sit outside the links table; an
    // absent section info (a block re-rendered on its own) is not proof of that.
    const section = ctx.getSectionInfo(el);
    if (section) {
      const lines = linksSectionLineRange(section.text);
      if (!lines || section.lineStart < lines.start || section.lineStart >= lines.end) return;
    }

    el.querySelectorAll<HTMLAnchorElement>("a.external-link").forEach((link) => {
      // Post-processors can re-run over an element that already has the icon.
      if (link.previousElementSibling?.classList.contains(ICON_CLASS)) return;

      const href = link.getAttribute("href");
      if (!href) return;
      const service = resolveLinkService(href);
      if (!service) return;

      link.insertAdjacentElement("beforebegin", createLinkServiceIcon(service));
    });
  };
}

/** The service glyph placed just before an external link in Live Preview. */
class LinkServiceIconWidget extends WidgetType {
  constructor(private readonly service: LinkService) {
    super();
  }

  eq(other: LinkServiceIconWidget): boolean {
    return other.service.key === this.service.key;
  }

  toDOM(): HTMLElement {
    return createLinkServiceIcon(this.service);
  }
}

/**
 * External links in a `## Ссылки` line: either a markdown link (group 1 is its
 * destination) or a bare URL (group 2). The bare-URL branch stops at whitespace
 * and at the `|` of a table cell, so a link followed by the cell separator is not
 * swallowed together with it.
 */
const EXTERNAL_LINK = /\[[^\]\n]*\]\(\s*<?(https?:\/\/[^\s)>]+)>?\s*\)|(https?:\/\/[^\s|)\]>]+)/g;

/**
 * Live Preview decoration: the CodeMirror counterpart to
 * {@link linkServiceIconProcessor}. Prefixes every external link inside the
 * `## Ссылки` section with its service glyph, and steps aside while the selection
 * touches the link, so the raw source stays comfortable to edit.
 */
export function linkServiceIconExtension(repository: ProjectsRepository) {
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

      /**
       * Decorates the whole `## Ссылки` section (stream notes are small, so
       * visible-range bookkeeping buys nothing but edge cases). Never throws: an
       * exception here would make CodeMirror drop the plugin, taking every icon
       * with it until the note is reopened.
       */
      private build(view: EditorView): DecorationSet {
        const builder = new RangeSetBuilder<Decoration>();
        try {
          const file = view.state.field(editorInfoField, false)?.file;
          if (!file || !repository.isStreamPath(file)) return builder.finish();

          const doc = view.state.doc;
          const lines = linksSectionLineRange(doc.toString());
          if (!lines) return builder.finish();

          // `linksSectionLineRange` counts lines from 0, CodeMirror from 1.
          const first = lines.start + 1;
          const last = Math.min(lines.end, doc.lines);
          for (let number = first; number <= last; number++) {
            const line = doc.line(number);
            EXTERNAL_LINK.lastIndex = 0;
            let match: RegExpExecArray | null;
            while ((match = EXTERNAL_LINK.exec(line.text)) !== null) {
              const start = line.from + match.index;
              const end = start + match[0].length;
              // Editing this link: leave the plain source alone.
              if (this.selectionTouches(view, start, end)) continue;

              const service = resolveLinkService(match[1] ?? match[2]);
              if (!service) continue;

              builder.add(
                start,
                start,
                Decoration.widget({ widget: new LinkServiceIconWidget(service), side: -1 }),
              );
            }
          }
        } catch (error) {
          console.error("Axonite Projects: не удалось отрисовать иконки ссылок", error);
          return Decoration.none;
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
