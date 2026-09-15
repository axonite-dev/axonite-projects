/**
 * Recognition of «well-known» external links and the brand glyph each one gets in
 * the `## Ссылки` table of a stream note (see `LinkServiceIcon`).
 *
 * The glyphs are Simple Icons (CC0-1.0, https://simpleicons.org) path data inlined
 * here rather than shipped as separate `.svg` files: a bundled string always
 * renders, needs no vault/asset plumbing, and stays tintable through
 * `currentColor`.
 *
 * Each service carries its brand hex, and — where that hex is a near-black mark
 * that would vanish on a dark background (Miro `#050038`, GitHub `#181717`,
 * Notion `#000`, Slack's aubergine) — the color the brand itself uses on dark
 * surfaces: Miro's yellow, Atlassian's lighter blue, or plain inverted-to-text for
 * the marks whose owners simply flip them white. Both values reach CSS as custom
 * properties, so switching the theme re-tints the icons live (see `styles.css`).
 * The marks remain the trademarks of their owners; they are used here only to
 * point at those services.
 */

/**
 * One filled sub-path of a multicolor glyph. Brands whose mark is genuinely
 * several colors (Slack's pinwheel) are drawn as a list of these, each with its
 * own brand fill, instead of being flattened to a single tint.
 */
export interface LinkServiceGlyph {
  /** Sub-path data, in the same 0 0 24 24 viewBox as a monochrome `path`. */
  readonly d: string;
  /** Fixed brand fill for this sub-path. */
  readonly fill: string;
}

/** A recognized service: the glyph to draw plus the tooltip to show. */
export interface LinkService {
  /** Stable key, also the `data-service` attribute on the rendered icon. */
  readonly key: string;
  /** Tooltip / aria-label of the icon. */
  readonly label: string;
  /**
   * Simple Icons path data, drawn in a 0 0 24 24 viewBox — a single string for a
   * monochrome mark tinted by {@link color}, or a list of {@link LinkServiceGlyph}
   * for a multicolor one, which carries its own fills and ignores the theme.
   */
  readonly path: string | readonly LinkServiceGlyph[];
  /**
   * Brand color for a monochrome mark, used as-is on a light theme (any CSS
   * color). Absent for multicolor glyphs, which fill their own sub-paths.
   */
  readonly color?: string;
  /**
   * Color for a dark theme, when the brand hex is too dark to read there. Absent
   * means {@link color} works on both.
   */
  readonly colorDark?: string;
  /** Whether this service claims `url` (already lowercased host, original path). */
  readonly matches: (url: URL) => boolean;
}

/** `host` is exactly `domain` or a subdomain of it. */
function isHost(url: URL, domain: string): boolean {
  return url.hostname === domain || url.hostname.endsWith(`.${domain}`);
}

/**
 * The services, in match order: the Atlassian entries are path-discriminated
 * (`*.atlassian.net/wiki/…` is Confluence, `/browse/…` and `/jira/…` are Jira,
 * anything else on the domain falls back to the Atlassian mark), so they must be
 * tried before the generic one — {@link resolveLinkService} takes the first hit.
 */
const LINK_SERVICES: readonly LinkService[] = [
  {
    key: "miro",
    label: "Miro",
    color: "#050038",
    colorDark: "#FFD02F",
    // https://miro.com/app/board/<ID>/
    matches: (url) => isHost(url, "miro.com"),
    path: "M17.392 0H13.9L17 4.808 10.444 0H6.949l3.102 6.3L3.494 0H0l3.05 8.131L0 24h3.494L10.05 6.985 6.949 24h3.494L17 5.494 13.899 24h3.493L24 3.672 17.392 0z",
  },
  {
    key: "confluence",
    label: "Confluence",
    // Atlassian blue, same as Jira. Simple Icons still carries `#172B4D`, the old
    // Atlassian navy: the current Confluence mark is a blue gradient (around
    // `#1D7AFC`), so the navy read as «Confluence went black» next to Jira.
    color: "#0052CC",
    colorDark: "#2684FF",
    // https://<site>.atlassian.net/wiki/spaces/<SPACE>/pages/<ID>/<slug>
    matches: (url) => isHost(url, "atlassian.net") && url.pathname.startsWith("/wiki/"),
    path: "M.87 18.257c-.248.382-.53.875-.763 1.245a.764.764 0 0 0 .255 1.04l4.965 3.054a.764.764 0 0 0 1.058-.26c.199-.332.454-.763.733-1.221 1.967-3.247 3.945-2.853 7.508-1.146l4.957 2.337a.764.764 0 0 0 1.028-.382l2.364-5.346a.764.764 0 0 0-.382-1 599.851 599.851 0 0 1-4.965-2.361C10.911 10.97 5.224 11.185.87 18.257zM23.131 5.743c.249-.405.531-.875.764-1.25a.764.764 0 0 0-.256-1.034L18.675.404a.764.764 0 0 0-1.058.26c-.195.335-.451.763-.734 1.225-1.966 3.246-3.945 2.85-7.508 1.146L4.437.694a.764.764 0 0 0-1.027.382L1.046 6.422a.764.764 0 0 0 .382 1c1.039.49 3.105 1.467 4.965 2.361 6.698 3.246 12.392 3.029 16.738-4.04z",
  },
  {
    key: "jira",
    label: "Jira",
    color: "#0052CC",
    colorDark: "#2684FF",
    // https://<site>.atlassian.net/browse/<KEY>-<N>, plus the new-UI /jira/… routes
    matches: (url) =>
      isHost(url, "atlassian.net") && /^\/(browse|jira|secure|issues)\b/.test(url.pathname),
    path: "M11.571 11.513H0a5.218 5.218 0 0 0 5.232 5.215h2.13v2.057A5.215 5.215 0 0 0 12.575 24V12.518a1.005 1.005 0 0 0-1.005-1.005zm5.723-5.756H5.736a5.215 5.215 0 0 0 5.215 5.214h2.129v2.058a5.218 5.218 0 0 0 5.215 5.214V6.758a1.001 1.001 0 0 0-1.001-1.001zM23.013 0H11.455a5.215 5.215 0 0 0 5.215 5.215h2.129v2.057A5.215 5.215 0 0 0 24 12.483V1.005A1.001 1.001 0 0 0 23.013 0Z",
  },
  {
    key: "atlassian",
    label: "Atlassian",
    color: "#0052CC",
    colorDark: "#2684FF",
    matches: (url) => isHost(url, "atlassian.net") || isHost(url, "atlassian.com"),
    path: "M7.12 11.084a.683.683 0 00-1.16.126L.075 22.974a.703.703 0 00.63 1.018h8.19a.678.678 0 00.63-.39c1.767-3.65.696-9.203-2.406-12.52zM11.434.386a15.515 15.515 0 00-.906 15.317l3.95 7.9a.703.703 0 00.628.388h8.19a.703.703 0 00.63-1.017L12.63.38a.664.664 0 00-1.196.006z",
  },
  {
    key: "slack",
    label: "Slack",
    // https://<workspace>.slack.com/archives/<CHANNEL>/p<TS>
    matches: (url) => isHost(url, "slack.com"),
    // The pinwheel in its four brand colors, one pair of sub-paths each — bar plus
    // the nub at its end: red bottom-left, blue top-left, green top-right, yellow
    // bottom-right. Sub-path order and fills follow Slack's own colored logo.
    path: [
      {
        d: "M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523A2.528 2.528 0 0 1 0 15.165a2.527 2.527 0 0 1 2.522-2.52h2.52v2.52z",
        fill: "#E01E5A",
      },
      {
        d: "M6.313 15.165a2.527 2.527 0 0 1 2.521-2.52 2.527 2.527 0 0 1 2.521 2.52v6.313A2.528 2.528 0 0 1 8.834 24a2.528 2.528 0 0 1-2.521-2.522v-6.313z",
        fill: "#E01E5A",
      },
      {
        d: "M8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52H8.834z",
        fill: "#36C5F0",
      },
      {
        d: "M8.834 6.313a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521h6.312z",
        fill: "#36C5F0",
      },
      {
        d: "M18.956 8.834a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.522 2.521h-2.522V8.834z",
        fill: "#2EB67D",
      },
      {
        d: "M17.688 8.834a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.165 0a2.528 2.528 0 0 1 2.523 2.522v6.312z",
        fill: "#2EB67D",
      },
      {
        d: "M15.165 18.956a2.528 2.528 0 0 1 2.523 2.522A2.528 2.528 0 0 1 15.165 24a2.527 2.527 0 0 1-2.52-2.522v-2.522h2.52z",
        fill: "#ECB22E",
      },
      {
        d: "M15.165 17.688a2.527 2.527 0 0 1-2.52-2.523 2.526 2.526 0 0 1 2.52-2.52h6.313A2.527 2.527 0 0 1 24 15.165a2.528 2.528 0 0 1-2.522 2.523h-6.313z",
        fill: "#ECB22E",
      },
    ],
  },
  {
    key: "google-docs",
    label: "Google Docs",
    color: "#4285F4",
    matches: (url) => isHost(url, "google.com") && url.pathname.startsWith("/document/"),
    path: "M14.727 6.727H14V0H4.91c-.905 0-1.637.732-1.637 1.636v20.728c0 .904.732 1.636 1.636 1.636h14.182c.904 0 1.636-.732 1.636-1.636V6.727h-6zm-.545 10.455H7.09v-1.364h7.09v1.364zm2.727-3.273H7.091v-1.364h9.818v1.364zm0-3.273H7.091V9.273h9.818v1.363zM14.727 6h6l-6-6v6z",
  },
  {
    key: "google-sheets",
    label: "Google Sheets",
    color: "#34A853",
    matches: (url) => isHost(url, "google.com") && url.pathname.startsWith("/spreadsheets/"),
    path: "M11.318 12.545H7.91v-1.909h3.41v1.91zM14.728 0v6h6l-6-6zm1.363 10.636h-3.41v1.91h3.41v-1.91zm0 3.273h-3.41v1.91h3.41v-1.91zM20.727 6.5v15.864c0 .904-.732 1.636-1.636 1.636H4.909a1.636 1.636 0 0 1-1.636-1.636V1.636C3.273.732 4.005 0 4.909 0h9.318v6.5h6.5zm-3.273 2.773H6.545v7.909h10.91v-7.91zm-6.136 4.636H7.91v1.91h3.41v-1.91z",
  },
  {
    key: "google-slides",
    label: "Google Slides",
    color: "#FBBC04",
    matches: (url) => isHost(url, "google.com") && url.pathname.startsWith("/presentation/"),
    path: "M16.09 15.273H7.91v-4.637h8.18v4.637zm1.728-8.523h2.91v15.614c0 .904-.733 1.636-1.637 1.636H4.909a1.636 1.636 0 0 1-1.636-1.636V1.636C3.273.732 4.005 0 4.909 0h9.068v6.75h3.841zm-.363 2.523H6.545v7.363h10.91V9.273zm-2.728-5.979V6h6.001l-6-6v3.294z",
  },
  {
    key: "google-forms",
    label: "Google Forms",
    color: "#7248B9",
    colorDark: "#A78BFA",
    matches: (url) =>
      (isHost(url, "google.com") && url.pathname.startsWith("/forms/")) || isHost(url, "forms.gle"),
    path: "M14.727 6h6l-6-6v6zm0 .727H14V0H4.91c-.905 0-1.637.732-1.637 1.636v20.728c0 .904.732 1.636 1.636 1.636h14.182c.904 0 1.636-.732 1.636-1.636V6.727h-6zM7.91 17.318a.819.819 0 1 1 .001-1.638.819.819 0 0 1 0 1.638zm0-3.273a.819.819 0 1 1 .001-1.637.819.819 0 0 1 0 1.637zm0-3.272a.819.819 0 1 1 .001-1.638.819.819 0 0 1 0 1.638zm9 6.409h-6.818v-1.364h6.818v1.364zm0-3.273h-6.818v-1.364h6.818v1.364zm0-3.273h-6.818V9.273h6.818v1.363z",
  },
  {
    key: "google-drive",
    label: "Google Drive",
    color: "#4285F4",
    matches: (url) => url.hostname === "drive.google.com",
    path: "M12.01 1.485c-2.082 0-3.754.02-3.743.047.01.02 1.708 3.001 3.774 6.62l3.76 6.574h3.76c2.081 0 3.753-.02 3.742-.047-.005-.02-1.708-3.001-3.775-6.62l-3.76-6.574zm-4.76 1.73a789.828 789.861 0 0 0-3.63 6.319L0 15.868l1.89 3.298 1.885 3.297 3.62-6.335 3.618-6.33-1.88-3.287C8.1 4.704 7.255 3.22 7.25 3.214zm2.259 12.653-.203.348c-.114.198-.96 1.672-1.88 3.287a423.93 423.948 0 0 1-1.698 2.97c-.01.026 3.24.042 7.222.042h7.244l1.796-3.157c.992-1.734 1.85-3.23 1.906-3.323l.104-.167h-7.249z",
  },
  {
    key: "figma",
    label: "Figma",
    color: "#F24E1E",
    matches: (url) => isHost(url, "figma.com"),
    path: "M15.852 8.981h-4.588V0h4.588c2.476 0 4.49 2.014 4.49 4.49s-2.014 4.491-4.49 4.491zM12.735 7.51h3.117c1.665 0 3.019-1.355 3.019-3.019s-1.355-3.019-3.019-3.019h-3.117V7.51zm0 1.471H8.148c-2.476 0-4.49-2.014-4.49-4.49S5.672 0 8.148 0h4.588v8.981zm-4.587-7.51c-1.665 0-3.019 1.355-3.019 3.019s1.354 3.02 3.019 3.02h3.117V1.471H8.148zm4.587 15.019H8.148c-2.476 0-4.49-2.014-4.49-4.49s2.014-4.49 4.49-4.49h4.588v8.98zM8.148 8.981c-1.665 0-3.019 1.355-3.019 3.019s1.355 3.019 3.019 3.019h3.117V8.981H8.148zM8.172 24c-2.489 0-4.515-2.014-4.515-4.49s2.014-4.49 4.49-4.49h4.588v4.441c0 2.503-2.047 4.539-4.563 4.539zm-.024-7.51a3.023 3.023 0 0 0-3.019 3.019c0 1.665 1.365 3.019 3.044 3.019 1.705 0 3.093-1.376 3.093-3.068v-2.97H8.148zm7.704 0h-.098c-2.476 0-4.49-2.014-4.49-4.49s2.014-4.49 4.49-4.49h.098c2.476 0 4.49 2.014 4.49 4.49s-2.014 4.49-4.49 4.49zm-.097-7.509c-1.665 0-3.019 1.355-3.019 3.019s1.355 3.019 3.019 3.019h.098c1.665 0 3.019-1.355 3.019-3.019s-1.355-3.019-3.019-3.019h-.098z",
  },
  {
    key: "github",
    label: "GitHub",
    color: "#181717",
    colorDark: "var(--text-normal)",
    matches: (url) => isHost(url, "github.com"),
    path: "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12",
  },
  {
    key: "gitlab",
    label: "GitLab",
    color: "#FC6D26",
    matches: (url) => isHost(url, "gitlab.com"),
    path: "m23.6004 9.5927-.0337-.0862L20.3.9814a.851.851 0 0 0-.3362-.405.8748.8748 0 0 0-.9997.0539.8748.8748 0 0 0-.29.4399l-2.2055 6.748H7.5375l-2.2057-6.748a.8573.8573 0 0 0-.29-.4412.8748.8748 0 0 0-.9997-.0537.8585.8585 0 0 0-.3362.4049L.4332 9.5015l-.0325.0862a6.0657 6.0657 0 0 0 2.0119 7.0105l.0113.0087.03.0213 4.976 3.7264 2.462 1.8633 1.4995 1.1321a1.0085 1.0085 0 0 0 1.2197 0l1.4995-1.1321 2.4619-1.8633 5.006-3.7489.0125-.01a6.0682 6.0682 0 0 0 2.0094-7.003z",
  },
  {
    key: "notion",
    label: "Notion",
    color: "#000000",
    colorDark: "var(--text-normal)",
    matches: (url) => isHost(url, "notion.so") || isHost(url, "notion.site"),
    path: "M4.459 4.208c.746.606 1.026.56 2.428.466l13.215-.793c.28 0 .047-.28-.046-.326L17.86 1.968c-.42-.326-.981-.7-2.055-.607L3.01 2.295c-.466.046-.56.28-.374.466zm.793 3.08v13.904c0 .747.373 1.027 1.214.98l14.523-.84c.841-.046.935-.56.935-1.167V6.354c0-.606-.233-.933-.748-.887l-15.177.887c-.56.047-.747.327-.747.933zm14.337.745c.093.42 0 .84-.42.888l-.7.14v10.264c-.608.327-1.168.514-1.635.514-.748 0-.935-.234-1.495-.933l-4.577-7.186v6.952L12.21 19s0 .84-1.168.84l-3.222.186c-.093-.186 0-.653.327-.746l.84-.233V9.854L7.822 9.76c-.094-.42.14-1.026.793-1.073l3.456-.233 4.764 7.279v-6.44l-1.215-.139c-.093-.514.28-.887.747-.933z",
  },
  {
    key: "youtube",
    label: "YouTube",
    color: "#FF0000",
    matches: (url) => isHost(url, "youtube.com") || isHost(url, "youtu.be"),
    path: "M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z",
  },
];

/**
 * The neutral glyph for a link no {@link LINK_SERVICES} entry claims — Lucide's
 * `globe`, so unknown links line up with the branded ones instead of starting at a
 * different indent.
 */
export const UNKNOWN_LINK_SERVICE: LinkService = {
  key: "unknown",
  label: "Ссылка",
  // No brand to speak of, so the globe gets a plain blue of its own rather than a
  // theme variable: muted grey read as «the icon failed to load» next to the
  // colored brand marks, and the theme's own link color is not blue in every theme.
  color: "#4A9EDB",
  colorDark: "#6AB7F0",
  matches: () => true,
  path: "",
};

/** Lucide icon id drawn for {@link UNKNOWN_LINK_SERVICE}. */
export const UNKNOWN_LINK_ICON = "globe";

/**
 * The service an external `href` belongs to, or {@link UNKNOWN_LINK_SERVICE} for
 * anything unrecognized (including a string that isn't a parseable absolute URL).
 * Only `http(s)` links are decorated — `obsidian://`, `mailto:` and friends are
 * left alone (`null`).
 */
export function resolveLinkService(href: string): LinkService | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  return LINK_SERVICES.find((service) => service.matches(url)) ?? UNKNOWN_LINK_SERVICE;
}
