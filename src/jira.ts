import { asArray, asObject, asText, getJson } from "@/apiJson";
import type {
  BoardSprint,
  IntegrationAuth,
  SprintsProvider,
  VelocityBoard,
  VelocityProvider,
  VelocitySprint,
} from "@/integrations";

/**
 * Jira's velocity: a board's closed sprints with their committed and completed
 * estimates. The sprints and their dates come from the Agile REST API; the estimates
 * from the board's velocity report (`greenhopper`), which sums the board's own
 * estimation statistic — so the Story Points field's id never has to be known.
 */

/** The site's address without a trailing slash; `https://` added when the scheme is missing. */
function siteBase(auth: IntegrationAuth): string {
  const site = (auth.site ?? "").trim().replace(/\/+$/, "");
  return /^https?:\/\//i.test(site) ? site : `https://${site}`;
}

/** Base64 of the UTF-8 bytes of `text` (`btoa` alone takes Latin-1 only). */
function base64(text: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * Jira Cloud signs in with the account's email and an API token (Basic); a server's
 * personal access token goes without an email (Bearer).
 */
function headers(auth: IntegrationAuth): Record<string, string> {
  const email = auth.email?.trim();
  const authorization = email
    ? `Basic ${base64(`${email}:${auth.apiKey}`)}`
    : `Bearer ${auth.apiKey}`;
  return { Authorization: authorization, Accept: "application/json" };
}

/** Pages of the Agile API's paged lists (`values`, `isLast`), up to a sane cap. */
async function pagedValues(url: string, auth: IntegrationAuth, maxPages = 20): Promise<unknown[]> {
  const values: unknown[] = [];
  for (let page = 0, startAt = 0; page < maxPages; page++) {
    const separator = url.includes("?") ? "&" : "?";
    const body = asObject(
      await getJson("Jira", `${url}${separator}startAt=${startAt}&maxResults=50`, headers(auth)),
    );
    const items = asArray(body?.values);
    values.push(...items);
    if (body?.isLast !== false || items.length === 0) break;
    startAt += items.length;
  }
  return values;
}

/** The estimate value of a velocity entry's `estimated` / `committed` object. */
function estimate(value: unknown): number | undefined {
  const raw = asObject(value)?.value;
  return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
}

/** A board of the Agile API's list or `GET board/{id}`; `null` without an id and a name. */
function boardOf(raw: unknown): VelocityBoard | null {
  const item = asObject(raw);
  const id = asText(item?.id);
  const name = asText(item?.name);
  return id && name ? { id, name, type: asText(item?.type) } : null;
}

/** How many boards a search shows at most: one page of the Agile API. */
const BOARD_SEARCH_LIMIT = 50;

/**
 * How many sprints from the end of a board's list `fetchRecentSprints` reads: one page,
 * with room for the foreign and undated ones that are dropped.
 */
const SPRINT_TAIL = 50;

/**
 * The board's own dated sprints among the raw items of its sprint list. A board also
 * lists the sprints of other boards its issues sit in — those are left out by
 * `originBoardId`; a sprint without dates (a future one not planned yet) too.
 */
function boardSprints(
  items: readonly unknown[],
  board: string,
  auth: IntegrationAuth,
): BoardSprint[] {
  const base = siteBase(auth);
  const result: BoardSprint[] = [];
  for (const raw of items) {
    const item = asObject(raw);
    const sprintId = asText(item?.id);
    const start = asText(item?.startDate);
    const end = asText(item?.endDate) ?? asText(item?.completeDate);
    const origin = asText(item?.originBoardId);
    if (!sprintId || !start || !end) continue;
    if (origin !== undefined && origin !== board.trim()) continue;
    result.push({
      id: sprintId,
      name: asText(item?.name) ?? sprintId,
      state: asText(item?.state)?.toLowerCase() ?? "",
      start,
      end,
      goal: asText(item?.goal),
      url: `${base}/issues/?jql=${encodeURIComponent(`sprint = ${sprintId}`)}`,
    });
  }
  return result;
}

/** Jira's `sprints` capability: the boards and their sprints, for a period track. */
export const jiraSprints: SprintsProvider = {
  /**
   * `GET /rest/agile/1.0/board?name=<query>`: one page of the boards whose name contains
   * the query. A query of digits is also tried as an id (`GET board/{id}`; a miss is
   * not an error), so a board known by its number is found too.
   */
  async searchBoards(auth: IntegrationAuth, query: string): Promise<VelocityBoard[]> {
    const base = `${siteBase(auth)}/rest/agile/1.0/board`;
    const text = query.trim();
    const filter = text ? `&name=${encodeURIComponent(text)}` : "";
    const byName = getJson(
      "Jira",
      `${base}?maxResults=${BOARD_SEARCH_LIMIT}${filter}`,
      headers(auth),
    );
    const byId = /^\d+$/.test(text)
      ? getJson("Jira", `${base}/${text}`, headers(auth)).catch(() => undefined)
      : Promise.resolve(undefined);
    const [page, exact] = await Promise.all([byName, byId]);
    const boards: VelocityBoard[] = [];
    const first = boardOf(exact);
    if (first) boards.push(first);
    for (const raw of asArray(asObject(page)?.values)) {
      const board = boardOf(raw);
      if (board && board.id !== first?.id) boards.push(board);
    }
    return boards;
  },

  /** The board's own dated sprints in every state (`GET /rest/agile/1.0/board/{id}/sprint`), all pages. */
  async fetchSprints(board: string, auth: IntegrationAuth): Promise<BoardSprint[]> {
    const url = `${siteBase(auth)}/rest/agile/1.0/board/${encodeURIComponent(board)}/sprint`;
    return boardSprints(await pagedValues(url, auth), board, auth);
  },

  /**
   * The tail of the board's sprint list, without reading the whole of it: a first
   * request asks only for the list's `total`, a second for its last page. Jira lists
   * sprints oldest first, so these are the latest ones. A server that tells no `total`
   * gets the whole list read instead.
   */
  async fetchRecentSprints(board: string, auth: IntegrationAuth): Promise<BoardSprint[]> {
    const url = `${siteBase(auth)}/rest/agile/1.0/board/${encodeURIComponent(board)}/sprint`;
    const probe = asObject(await getJson("Jira", `${url}?maxResults=1`, headers(auth)));
    const total = probe?.total;
    if (typeof total !== "number" || !Number.isFinite(total)) return this.fetchSprints(board, auth);
    const startAt = Math.max(total - SPRINT_TAIL, 0);
    const page = asObject(
      await getJson("Jira", `${url}?startAt=${startAt}&maxResults=${SPRINT_TAIL}`, headers(auth)),
    );
    return boardSprints(asArray(page?.values), board, auth);
  },
};

export const jiraVelocity: VelocityProvider = {
  /** `GET /rest/agile/1.0/board`: the boards the account sees (scrum ones are what matter). */
  async listBoards(auth: IntegrationAuth): Promise<VelocityBoard[]> {
    const boards: VelocityBoard[] = [];
    for (const raw of await pagedValues(`${siteBase(auth)}/rest/agile/1.0/board`, auth)) {
      const board = boardOf(raw);
      if (board) boards.push(board);
    }
    return boards;
  },

  /**
   * The board's closed sprints with dates (`GET /rest/agile/1.0/board/{id}/sprint?state=closed`)
   * joined with the velocity report (`GET /rest/greenhopper/1.0/rapid/charts/velocity`),
   * which covers the latest closed sprints only (about seven). Of the last `recent`
   * closed sprints, one the report leaves out takes its done points from its sprint
   * report (`GET /rest/greenhopper/1.0/rapid/charts/sprintreport`), which has no
   * committed sum; older ones come without points.
   */
  async fetchVelocity(board: string, auth: IntegrationAuth, recent = 0): Promise<VelocitySprint[]> {
    const base = siteBase(auth);
    const id = encodeURIComponent(board);
    const sprints = await pagedValues(
      `${base}/rest/agile/1.0/board/${id}/sprint?state=closed`,
      auth,
    );
    const report = asObject(
      await getJson(
        "Jira",
        `${base}/rest/greenhopper/1.0/rapid/charts/velocity?rapidViewId=${id}`,
        headers(auth),
      ),
    );
    const stats = asObject(report?.velocityStatEntries) ?? {};
    const result: VelocitySprint[] = [];
    for (const raw of sprints) {
      const item = asObject(raw);
      const sprintId = asText(item?.id);
      const start = asText(item?.startDate);
      const end = asText(item?.endDate) ?? asText(item?.completeDate);
      if (!sprintId || !start || !end) continue;
      const entry = asObject(stats[sprintId]);
      result.push({
        id: sprintId,
        name: asText(item?.name) ?? sprintId,
        start,
        end,
        planned: estimate(entry?.estimated),
        done: estimate(entry?.completed),
      });
    }
    const latest = [...result].sort((a, b) => Date.parse(a.end) - Date.parse(b.end));
    const missing =
      recent > 0 ? latest.slice(-recent).filter((sprint) => sprint.done === undefined) : [];
    for (const sprint of missing) {
      const sprintReport = asObject(
        await getJson(
          "Jira",
          `${base}/rest/greenhopper/1.0/rapid/charts/sprintreport?rapidViewId=${id}` +
            `&sprintId=${encodeURIComponent(sprint.id)}`,
          headers(auth),
        ),
      );
      sprint.done = estimate(asObject(sprintReport?.contents)?.completedIssuesEstimateSum);
    }
    return result;
  },
};
