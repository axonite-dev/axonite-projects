import { adfToMarkdown, mergeAdf, sameDescription } from "@/adf";
import {
  asArray,
  asObject,
  asText,
  deleteJson,
  getJson,
  mapLimit,
  postJson,
  putJson,
} from "@/apiJson";
import type {
  BoardSprint,
  SprintIssue,
  IntegrationAuth,
  SprintsProvider,
  TasksProvider,
  TrackerContainer,
  TrackerCreatedIssue,
  TrackerIssue,
  TrackerIssueUpdate,
  TrackerNewIssue,
  TrackerSprintRef,
  TrackerSprintTask,
  TrackerStatus,
  TrackerStatusCategory,
  TrackerUser,
  VelocityBoard,
  VelocityProvider,
  VelocitySprint,
} from "@/integrations";
import { PullRequest, pullRequestStatusOf } from "@/pullRequests";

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

/**
 * {@link headers} for a POST: Jira's XSRF check refuses one that looks like a browser's
 * form, so the token check is waived and the agent is not a browser's.
 */
function xsrfFree(auth: IntegrationAuth): Record<string, string> {
  return { ...headers(auth), "X-Atlassian-Token": "no-check", "User-Agent": "axonite-projects" };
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

  /**
   * The issues that have been in any of `sprintIds` (`GET /rest/api/3/search/jql`,
   * `sprint in (…)`, sub-tasks left out, every page): the assignee, the story points,
   * the resolution time of a done one and every sprint of its «Sprint» field with the
   * time it was closed — what tells in which sprint the issue was closed.
   */
  async fetchSprintIssues(
    auth: IntegrationAuth,
    sprintIds: readonly string[],
  ): Promise<SprintIssue[]> {
    const ids = sprintIds.filter((id) => /^\d+$/.test(id));
    if (ids.length === 0) return [];
    const base = siteBase(auth);
    const known = await siteFields(auth);
    if (!known.sprint) throw new Error("Jira: на сайте нет поля «Sprint»");
    const sprintField = known.sprint;
    const fields = ["assignee", "status", "resolutiondate", ...known.points, sprintField].join(",");
    const jql = `sprint in (${ids.join(",")}) AND issuetype not in subTaskIssueTypes() ORDER BY key`;
    const result: SprintIssue[] = [];
    let token: string | undefined;
    for (let page = 0; page < 50; page++) {
      const url =
        `${base}/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}` +
        `&fields=${encodeURIComponent(fields)}&maxResults=${ISSUE_PAGE}` +
        (token ? `&nextPageToken=${encodeURIComponent(token)}` : "");
      const body = asObject(await getJson("Jira", url, headers(auth)));
      for (const raw of asArray(body?.issues)) {
        const issue = sprintIssueOf(raw, known.points, sprintField);
        if (issue) result.push(issue);
      }
      token = asText(body?.nextPageToken);
      if (!token || body?.isLast === true) break;
    }
    return result;
  },
};

/** A search hit as a {@link SprintIssue}; `null` without an id or a key. */
function sprintIssueOf(
  raw: unknown,
  pointFields: readonly string[],
  sprintField: string,
): SprintIssue | null {
  const item = asObject(raw);
  const fields = asObject(item?.fields);
  const id = asText(item?.id);
  const key = asText(item?.key);
  if (!id || !key) return null;
  let points: number | undefined;
  for (const field of pointFields) {
    const value = fields?.[field];
    if (typeof value === "number" && Number.isFinite(value)) {
      points = value;
      break;
    }
  }
  const done = statusCategoryOf(asObject(fields?.status)?.statusCategory) === "done";
  const sprints = asArray(fields?.[sprintField]).flatMap((value) => {
    const sprint = asObject(value);
    const sprintId = asText(sprint?.id);
    return sprintId ? [{ id: sprintId, completed: timeOf(sprint?.completeDate) }] : [];
  });
  return {
    id,
    key,
    assignee: userOf(fields?.assignee) ?? undefined,
    estimate: points,
    resolved: done ? timeOf(fields?.resolutiondate) : undefined,
    sprints,
  };
}

// --- Tasks: the issues of an epic ---------------------------------------------------

/** An issue key (`PAY-12`) or a numeric id — what may stand in a JQL `parent = …`. */
const ISSUE_REF = /^([A-Z][A-Z0-9_]*-\d+|\d+)$/i;

/** How many issues one page of the search returns. */
const ISSUE_PAGE = 100;

/** How many issues' own requests (history, pull requests) run at once. */
const ISSUE_CONCURRENCY = 6;

/** How many issues one request of the bulk changelog takes (Jira's cap is 1000). */
const CHANGELOG_BULK_ISSUES = 1000;

/** The fields of a site the pull needs, by id. */
interface SiteFields {
  /** The story points fields. */
  points: string[];
  /** The «Development» field — the summary of the issue's branches, commits and pull requests. */
  development?: string;
  /** The «Sprint» field (Jira Software's `gh-sprint`). */
  sprint?: string;
}

/** The fields the pull needs per site, read once (`GET /rest/api/3/field`). */
const siteFieldsBySite = new Map<string, Promise<SiteFields>>();

/**
 * The site's fields the pull reads: the story points — the classic «Story Points» of a
 * company-managed project and the «Story point estimate» of a team-managed one — and
 * the «Development» summary, which tells whether an issue has pull requests at all.
 */
function siteFields(auth: IntegrationAuth): Promise<SiteFields> {
  const base = siteBase(auth);
  let fields = siteFieldsBySite.get(base);
  if (!fields) {
    fields = getJson("Jira", `${base}/rest/api/3/field`, headers(auth)).then((body) => {
      const result: SiteFields = { points: [] };
      for (const raw of asArray(body)) {
        const field = asObject(raw);
        const id = asText(field?.id);
        if (!id) continue;
        const name = asText(field?.name) ?? "";
        if (/^story ?points?( estimate)?$/i.test(name)) result.points.push(id);
        const custom = asText(asObject(field?.schema)?.custom) ?? "";
        if (custom.endsWith(":devsummarycf")) result.development ??= id;
        if (custom.endsWith(":gh-sprint")) result.sprint ??= id;
      }
      return result;
    });
    fields.catch(() => siteFieldsBySite.delete(base));
    siteFieldsBySite.set(base, fields);
  }
  return fields;
}

/** The category of every status of a site by id, read once (`GET /rest/api/3/status`). */
const statusCategoriesBySite = new Map<string, Promise<Map<string, TrackerStatusCategory>>>();

/** The site's statuses' categories by status id — the changelog names a status by id only. */
function statusCategories(auth: IntegrationAuth): Promise<Map<string, TrackerStatusCategory>> {
  const base = siteBase(auth);
  let categories = statusCategoriesBySite.get(base);
  if (!categories) {
    categories = getJson("Jira", `${base}/rest/api/3/status`, headers(auth)).then((body) => {
      const map = new Map<string, TrackerStatusCategory>();
      for (const raw of asArray(body)) {
        const status = statusOf(raw);
        if (status) map.set(status.id, status.category);
      }
      return map;
    });
    categories.catch(() => statusCategoriesBySite.delete(base));
    statusCategoriesBySite.set(base, categories);
  }
  return categories;
}

/** A Jira timestamp (`2024-01-15T10:23:45.123+0300`, or epoch ms) as epoch ms; `undefined` for anything else. */
function timeOf(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  const text = asText(value)?.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  const ms = text ? Date.parse(text) : NaN;
  return Number.isFinite(ms) ? ms : undefined;
}

/** A status change of an issue's changelog. */
interface StatusChange {
  at: number;
  from?: string;
  to?: string;
}

/** The status changes of changelog `histories`, in any order. */
function statusChangesOf(histories: readonly unknown[]): StatusChange[] {
  const changes: StatusChange[] = [];
  for (const raw of histories) {
    const history = asObject(raw);
    const at = timeOf(history?.created);
    if (at === undefined) continue;
    for (const rawItem of asArray(history?.items)) {
      const item = asObject(rawItem);
      if (asText(item?.fieldId) !== "status" && asText(item?.field)?.toLowerCase() !== "status") {
        continue;
      }
      changes.push({ at, from: asText(item?.from), to: asText(item?.to) });
    }
  }
  return changes;
}

/** Whether the search's `changelog` of an issue holds only part of its history. */
function changelogCut(changelog: unknown): boolean {
  const log = asObject(changelog);
  const histories = asArray(log?.histories);
  return typeof log?.total === "number" && histories.length < log.total;
}

/**
 * The status histories of the issues `ids` in a few requests
 * (`POST /rest/api/3/changelog/bulkfetch`, status changes only), by issue id — an issue
 * with no status change has an empty list. `null` when the site has no such API (a
 * server) or it failed: the histories are then read issue by issue.
 */
async function bulkStatusHistories(
  auth: IntegrationAuth,
  ids: readonly string[],
): Promise<Map<string, unknown[]> | null> {
  const result = new Map<string, unknown[]>(ids.map((id) => [id, []]));
  try {
    for (let from = 0; from < ids.length; from += CHANGELOG_BULK_ISSUES) {
      const chunk = ids.slice(from, from + CHANGELOG_BULK_ISSUES);
      let token: string | undefined;
      for (let page = 0; page < 100; page++) {
        const body = asObject(
          await postJson(
            "Jira",
            `${siteBase(auth)}/rest/api/3/changelog/bulkfetch`,
            xsrfFree(auth),
            {
              issueIdsOrKeys: chunk,
              fieldIds: ["status"],
              maxResults: 1000,
              ...(token ? { nextPageToken: token } : {}),
            },
          ),
        );
        for (const raw of asArray(body?.issueChangeLogs)) {
          const log = asObject(raw);
          const id = asText(log?.issueId);
          if (id) result.get(id)?.push(...asArray(log?.changeHistories));
        }
        token = asText(body?.nextPageToken);
        if (!token) break;
      }
    }
    return result;
  } catch (error) {
    console.warn("Axonite Projects: история статусов Jira пачкой не прочиталась", error);
    return null;
  }
}

/**
 * Every status change of the issue `id`, in the order made: the search's changelog when
 * it holds the whole history, else the bulk read's, else the issue's changelog read page
 * by page.
 */
async function statusChanges(
  auth: IntegrationAuth,
  id: string,
  changelog: unknown,
  bulk: ReadonlyMap<string, unknown[]> | null,
): Promise<StatusChange[]> {
  let changes: StatusChange[];
  const bulkHistories = bulk?.get(id);
  if (!changelogCut(changelog)) {
    changes = statusChangesOf(asArray(asObject(changelog)?.histories));
  } else if (bulkHistories) {
    changes = statusChangesOf(bulkHistories);
  } else {
    const all = await pagedValues(
      `${siteBase(auth)}/rest/api/3/issue/${encodeURIComponent(id)}/changelog`,
      auth,
      40,
    );
    changes = statusChangesOf(all);
  }
  return changes.sort((a, b) => a.at - b.at);
}

/**
 * When work on an issue began and ended, by its status history: it began with the
 * first move out of a «new» status (or at its creation, when it never was in one),
 * and ended with the last move into a «done» status — only while it is done (the
 * resolution date, when the history has no such move).
 */
function workWindow(
  changes: readonly StatusChange[],
  current: TrackerStatus,
  categories: ReadonlyMap<string, TrackerStatusCategory>,
  created: number | undefined,
  resolved: number | undefined,
): { started?: number; finished?: number } {
  const category = (id: string | undefined): TrackerStatusCategory | undefined =>
    id === undefined ? undefined : id === current.id ? current.category : categories.get(id);
  let started = changes.find(
    (change) => category(change.to) !== undefined && category(change.to) !== "new",
  )?.at;
  // Made right in a working status (or a history of unknown statuses): since its creation.
  if (started === undefined && current.category !== "new") started = created;
  let finished: number | undefined;
  if (current.category === "done") {
    for (const change of changes) if (category(change.to) === "done") finished = change.at;
    finished ??= resolved ?? started;
  }
  return { started, finished };
}

function statusCategoryOf(raw: unknown): TrackerStatusCategory {
  const key = asText(asObject(raw)?.key)?.toLowerCase();
  return key === "done" ? "done" : key === "indeterminate" ? "indeterminate" : "new";
}

function statusOf(raw: unknown): TrackerStatus | null {
  const item = asObject(raw);
  const id = asText(item?.id);
  const name = asText(item?.name);
  return id && name ? { id, name, category: statusCategoryOf(item?.statusCategory) } : null;
}

function userOf(raw: unknown): TrackerUser | null {
  const item = asObject(raw);
  const accountId = asText(item?.accountId);
  if (!accountId) return null;
  return {
    accountId,
    displayName: asText(item?.displayName) ?? accountId,
    email: asText(item?.emailAddress)?.toLowerCase(),
  };
}

/** `true` for an issue link of the «Blocks» kind. */
function isBlocksLink(type: unknown): boolean {
  const item = asObject(type);
  return (
    asText(item?.name)?.toLowerCase() === "blocks" || /blocked by/i.test(asText(item?.inward) ?? "")
  );
}

/** The name of the site's «Blocks» link type (`GET /rest/api/3/issueLinkType`). */
async function blocksLinkType(auth: IntegrationAuth): Promise<string> {
  const body = asObject(
    await getJson("Jira", `${siteBase(auth)}/rest/api/3/issueLinkType`, headers(auth)),
  );
  const name = asText(asObject(asArray(body?.issueLinkTypes).find(isBlocksLink))?.name);
  if (!name) throw new Error("Jira: на сайте нет типа связи «Blocks»");
  return name;
}

/** A search hit as a {@link TrackerIssue}; `null` without an id, a key or a status. */
function issueOf(raw: unknown, base: string, pointFields: readonly string[]): TrackerIssue | null {
  const item = asObject(raw);
  const fields = asObject(item?.fields);
  const id = asText(item?.id);
  const key = asText(item?.key);
  const status = statusOf(fields?.status);
  if (!id || !key || !status) return null;
  let estimate: number | undefined;
  for (const field of pointFields) {
    const value = fields?.[field];
    if (typeof value === "number" && Number.isFinite(value)) {
      estimate = value;
      break;
    }
  }
  // An issue's own view of a link: an `inwardIssue` reads «this issue is blocked by it».
  const blockedBy: string[] = [];
  for (const rawLink of asArray(fields?.issuelinks)) {
    const link = asObject(rawLink);
    if (!isBlocksLink(link?.type)) continue;
    const other = asText(asObject(link?.inwardIssue)?.id);
    if (other && !blockedBy.includes(other)) blockedBy.push(other);
  }
  return {
    id,
    key,
    url: `${base}/browse/${key}`,
    title: asText(fields?.summary) ?? key,
    projectKey: asText(asObject(fields?.project)?.key) ?? key.replace(/-\d+$/, ""),
    status,
    assignee: userOf(fields?.assignee) ?? undefined,
    estimate,
    description: fields && "description" in fields ? adfToMarkdown(fields.description) : undefined,
    blockedBy,
  };
}

/** {@link issueOf} with the issue's work window taken from its status history. */
async function issueWithWindow(
  auth: IntegrationAuth,
  raw: unknown,
  base: string,
  known: SiteFields,
  categories: ReadonlyMap<string, TrackerStatusCategory>,
  bulk: ReadonlyMap<string, unknown[]> | null,
  knownPullRequests: ReadonlyMap<string, string> | undefined,
): Promise<TrackerIssue | null> {
  const issue = issueOf(raw, base, known.points);
  if (!issue) return null;
  const item = asObject(raw);
  const fields = asObject(item?.fields);
  const development = known.development ? (fields?.[known.development] ?? "") : undefined;
  const [changes, { urls: pullRequests, stamp: pullRequestsStamp }] = await Promise.all([
    statusChanges(auth, issue.id, item?.changelog, bulk),
    pullRequestsOf(auth, issue.id, issue.key, development, knownPullRequests?.get(issue.id)),
  ]);
  const created = timeOf(fields?.created);
  const window = workWindow(
    changes,
    issue.status,
    categories,
    created,
    timeOf(fields?.resolutiondate),
  );
  const sprint = known.sprint ? currentSprintOf(fields?.[known.sprint]) : undefined;
  return { ...issue, ...window, created, pullRequests, pullRequestsStamp, sprint };
}

/** A Jira date-time (`2026-11-02T09:00:00.000Z`) as the local day `YYYY-MM-DD`. */
function localDayOf(value: unknown): string | undefined {
  const at = timeOf(value);
  if (at === undefined) return undefined;
  const date = new Date(at);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * The sprint an issue is in by its «Sprint» field (every sprint it has been in): the
 * active one, else a future one, else the closed one that ended last; `null` for none.
 */
function currentSprintOf(value: unknown): TrackerSprintRef | null {
  const rank: Record<string, number> = { active: 0, future: 1, closed: 2 };
  let best: { ref: TrackerSprintRef; rank: number; at: number } | null = null;
  for (const raw of asArray(value)) {
    const item = asObject(raw);
    const id = item?.id === undefined || item.id === null ? undefined : String(item.id);
    const name = asText(item?.name);
    if (!id || !name) continue;
    const state = (asText(item?.state) ?? "").toLowerCase();
    const candidate = {
      ref: {
        id,
        name,
        start: localDayOf(item?.startDate),
        end: localDayOf(item?.endDate),
        board: asText(item?.boardId),
      },
      rank: rank[state] ?? 3,
      at: timeOf(item?.completeDate) ?? timeOf(item?.endDate) ?? (Number(id) || 0),
    };
    if (
      !best ||
      candidate.rank < best.rank ||
      (candidate.rank === best.rank && candidate.at > best.at)
    ) {
      best = candidate;
    }
  }
  return best?.ref ?? null;
}

/** The pull requests' part of a development summary: how many, and in which kinds of tools. */
interface PullRequestSummary {
  count: number;
  /** The tools (`GitHub`, `bitbucket`, …) — the `applicationType` of the details' request. */
  types: string[];
  /**
   * What the summary says of the pull requests as a whole (count, state, last update) —
   * equal stamps mean the same pull requests; none when the summary has no update time.
   */
  stamp?: string;
}

/** The `pullrequest` part of a development summary (`{ overall: { count }, byInstanceType }`). */
function pullRequestSummaryOf(summary: unknown): PullRequestSummary | null {
  const pr = asObject(asObject(summary)?.pullrequest);
  if (!pr) return null;
  const overall = asObject(pr.overall);
  const count = typeof overall?.count === "number" ? overall.count : 0;
  const updated = asText(overall?.lastUpdated);
  return {
    count,
    types: Object.keys(asObject(pr.byInstanceType) ?? {}),
    stamp: updated
      ? [
          PR_STAMP_VERSION,
          count,
          updated,
          asText(overall?.state) ?? "",
          asText(overall?.stateCount) ?? "",
        ].join("|")
      : undefined,
  };
}

/**
 * Bumped whenever the pull requests read from the same summary change meaning (v2: only
 * those naming the issue in their title or branch; v3: with their titles and states), so
 * every note's list is read anew once.
 */
const PR_STAMP_VERSION = "v3";

/**
 * Whether a pull request is the issue's own: its title or source branch names the key.
 * Jira links a PR to every key it finds in the description too, so a PR of another issue
 * that merely mentions this one lands in its development panel. A PR with neither title
 * nor branch is kept — nothing to judge by.
 */
function pullRequestOwnedBy(raw: unknown, issueKey: string): boolean {
  const pr = asObject(raw);
  const name = asText(pr?.name);
  const branch = asText(asObject(pr?.source)?.branch);
  if (name === undefined && branch === undefined) return true;
  const key = issueKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const mention = new RegExp(`(?<![A-Za-z0-9])${key}(?![0-9])`, "i");
  return mention.test(name ?? "") || mention.test(branch ?? "");
}

/**
 * The «Development» field's value as a summary — a string that carries the summary as
 * JSON after `json=` (`{pullrequest={…}, json={"cachedValue":{"summary":{…}}}}`).
 */
function developmentFieldSummary(value: unknown): PullRequestSummary | null {
  const text = typeof value === "string" ? value : "";
  if (text.length === 0 || text === "{}") return { count: 0, types: [] };
  const at = text.indexOf("json=");
  if (at < 0) return null;
  try {
    const json = asObject(JSON.parse(text.slice(at + 5, text.lastIndexOf("}"))));
    return pullRequestSummaryOf(asObject(asObject(json?.cachedValue)?.summary));
  } catch {
    return null;
  }
}

/** The tools to ask when the summary names none. */
const PULL_REQUEST_TYPES = ["GitHub", "githube", "bitbucket", "stash", "gitlab"];

/**
 * The links to the issue's pull requests from the development panel's API
 * (`/rest/dev-status/latest/issue/…`): the summary — the «Development» field's when the
 * search returned it, else `…/summary` — then `…/detail` per tool it counts PRs in.
 * When the summary's stamp equals `knownStamp` — the one the note's pull requests were
 * read at — the details are not asked again. `urls` is `undefined` when they were not
 * read (unchanged or unreadable), so the note keeps what it has; `stamp` is the
 * summary's when `urls` were read. Only the issue's own PRs are kept
 * ({@link pullRequestOwnedBy}), not those of other issues mentioning it.
 */
async function pullRequestsOf(
  auth: IntegrationAuth,
  issueId: string,
  issueKey: string,
  developmentValue: unknown,
  knownStamp: string | undefined,
): Promise<{ urls?: PullRequest[]; stamp?: string }> {
  const base = siteBase(auth);
  try {
    let summary = developmentValue === undefined ? null : developmentFieldSummary(developmentValue);
    if (!summary) {
      const body = asObject(
        await getJson(
          "Jira",
          `${base}/rest/dev-status/latest/issue/summary?issueId=${encodeURIComponent(issueId)}`,
          headers(auth),
        ),
      );
      summary = pullRequestSummaryOf(asObject(body?.summary)) ?? { count: 0, types: [] };
    }
    if (summary.count === 0) return { urls: [] };
    if (summary.stamp !== undefined && summary.stamp === knownStamp) {
      return {};
    }
    const types = summary.types.length > 0 ? summary.types : PULL_REQUEST_TYPES;
    const bodies = await Promise.all(
      types.map((type) =>
        getJson(
          "Jira",
          `${base}/rest/dev-status/latest/issue/detail?issueId=${encodeURIComponent(issueId)}` +
            `&applicationType=${encodeURIComponent(type)}&dataType=pullrequest`,
          headers(auth),
        ).catch(() => undefined),
      ),
    );
    const urls: PullRequest[] = [];
    for (const body of bodies) {
      for (const detail of asArray(asObject(body)?.detail)) {
        for (const raw of asArray(asObject(detail)?.pullRequests)) {
          if (!pullRequestOwnedBy(raw, issueKey)) continue;
          const pr = asObject(raw);
          const url = asText(pr?.url);
          if (!url || urls.some((known) => known.url === url)) continue;
          const title = asText(pr?.name)?.trim();
          const status = pullRequestStatusOf(pr?.status);
          urls.push({ url, ...(title ? { title } : {}), ...(status ? { status } : {}) });
        }
      }
    }
    return { urls, stamp: summary.stamp };
  } catch {
    return {};
  }
}

/** The id of the issue type «Task» per site and project, read once. */
const taskTypeByProject = new Map<string, Promise<string>>();

/**
 * The id of the project's issue type «Task» («Задача» on a site in Russian) —
 * `GET /rest/api/3/issue/createmeta/{project}/issuetypes`, the types the account may create.
 */
function taskTypeOf(auth: IntegrationAuth, project: string): Promise<string> {
  const base = siteBase(auth);
  const cacheKey = `${base} ${project}`;
  let type = taskTypeByProject.get(cacheKey);
  if (!type) {
    type = getJson(
      "Jira",
      `${base}/rest/api/3/issue/createmeta/${encodeURIComponent(project)}/issuetypes?maxResults=100`,
      headers(auth),
    ).then((body) => {
      const types = asArray(asObject(body)?.issueTypes).flatMap((raw) => {
        const item = asObject(raw);
        const id = asText(item?.id);
        const name = asText(item?.name)?.toLowerCase();
        return id && name && item?.subtask !== true ? [{ id, name }] : [];
      });
      const found =
        types.find(({ name }) => name === "task") ?? types.find(({ name }) => name === "задача");
      if (!found) throw new Error(`Jira: в проекте ${project} нельзя создать задачу типа Task`);
      return found.id;
    });
    type.catch(() => taskTypeByProject.delete(cacheKey));
    taskTypeByProject.set(cacheKey, type);
  }
  return type;
}

/** How long the search may not know of an issue just created, ms — with a margin. */
const RECONCILE_WINDOW = 10 * 60_000;

/** How many issues a search may be asked to reconcile (Jira's cap). */
const RECONCILE_MAX = 50;

/** The issues created from here of late: the site and when, by id. */
const createdIssues = new Map<string, { base: string; at: number }>();

/**
 * The `reconcileIssues` part of a search's address: Jira's search lags behind its writes,
 * except for the issues named here — those just created, so the pull after finds them.
 */
function reconcileQuery(base: string): string {
  const now = Date.now();
  for (const [id, { at }] of createdIssues) {
    if (now - at > RECONCILE_WINDOW) createdIssues.delete(id);
  }
  return [...createdIssues]
    .filter(([id, issue]) => issue.base === base && /^\d+$/.test(id))
    .slice(-RECONCILE_MAX)
    .map(([id]) => `&reconcileIssues=${id}`)
    .join("");
}

/** How many issues one bulk fetch takes (Jira's cap). */
const BULK_FETCH_ISSUES = 100;

/** A JQL string literal. */
function jqlString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Jira's `tasks` capability: an epic's issues for the stream it is linked to. */
export const jiraTasks: TasksProvider = {
  /**
   * The issue picker (`GET /rest/api/3/issue/picker`) narrowed to epics for a query —
   * it matches the key and the summary as typed; the recently updated open epics
   * (`GET /rest/api/3/search/jql`) for an empty one.
   */
  async searchContainers(auth: IntegrationAuth, query: string): Promise<TrackerContainer[]> {
    const base = siteBase(auth);
    const text = query.trim();
    const result: TrackerContainer[] = [];
    if (text.length === 0) {
      const jql = "issuetype = Epic AND statusCategory != Done ORDER BY updated DESC";
      const body = asObject(
        await getJson(
          "Jira",
          `${base}/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&fields=summary&maxResults=30`,
          headers(auth),
        ),
      );
      for (const raw of asArray(body?.issues)) {
        const item = asObject(raw);
        const id = asText(item?.id);
        const key = asText(item?.key);
        if (!id || !key) continue;
        const title = asText(asObject(item?.fields)?.summary) ?? key;
        result.push({ id, key, title, url: `${base}/browse/${key}` });
      }
      return result;
    }
    const body = asObject(
      await getJson(
        "Jira",
        `${base}/rest/api/3/issue/picker?query=${encodeURIComponent(text)}` +
          `&currentJQL=${encodeURIComponent("issuetype = Epic")}&showSubTasks=false`,
        headers(auth),
      ),
    );
    for (const section of asArray(body?.sections)) {
      for (const raw of asArray(asObject(section)?.issues)) {
        const item = asObject(raw);
        const id = asText(item?.id);
        const key = asText(item?.key);
        if (!id || !key || result.some((epic) => epic.id === id)) continue;
        const title = asText(item?.summaryText) ?? asText(item?.summary) ?? key;
        result.push({ id, key, title, url: `${base}/browse/${key}` });
      }
    }
    return result;
  },

  /**
   * The epic's child issues (`GET /rest/api/3/search/jql`, `parent = <key>`, every page)
   * with their status, assignee, story points, «blocks» links, the description
   * (ADF, read as Markdown — `adf.ts`), and the work window read from the
   * status history (`expand=changelog`; the histories it cuts short through the bulk
   * changelog). The issues' own requests run `ISSUE_CONCURRENCY` at once; the pull
   * requests of an issue whose summary stamp equals `knownPullRequests`' are not read.
   */
  async fetchTasks(
    auth: IntegrationAuth,
    key: string,
    changedWithinMinutes?: number,
    knownPullRequests?: ReadonlyMap<string, string>,
  ): Promise<TrackerIssue[]> {
    const ref = key.trim();
    if (!ISSUE_REF.test(ref)) throw new Error(`Jira: «${ref}» — не ключ задачи`);
    const base = siteBase(auth);
    const [known, categories] = await Promise.all([siteFields(auth), statusCategories(auth)]);
    const fields = [
      "summary",
      "description",
      "status",
      "assignee",
      "issuelinks",
      "project",
      "created",
      "resolutiondate",
      ...known.points,
      ...(known.development ? [known.development] : []),
      ...(known.sprint ? [known.sprint] : []),
    ].join(",");
    let jql = `parent = ${jqlString(ref)}`;
    if (changedWithinMinutes !== undefined) {
      jql += ` AND updated >= "-${Math.max(1, Math.ceil(changedWithinMinutes))}m"`;
    }
    jql += " ORDER BY created ASC";
    const raws: unknown[] = [];
    const reconcile = reconcileQuery(base);
    let token: string | undefined;
    for (let page = 0; page < 50; page++) {
      const url =
        `${base}/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}` +
        `&fields=${encodeURIComponent(fields)}&expand=${encodeURIComponent("changelog")}&maxResults=${ISSUE_PAGE}` +
        reconcile +
        (token ? `&nextPageToken=${encodeURIComponent(token)}` : "");
      const body = asObject(await getJson("Jira", url, headers(auth)));
      raws.push(...asArray(body?.issues));
      token = asText(body?.nextPageToken);
      if (!token || body?.isLast === true) break;
    }
    // The histories the search cut short, read in a few requests instead of one each.
    const cut = raws.flatMap((raw) => {
      const item = asObject(raw);
      const id = asText(item?.id);
      return id && changelogCut(item?.changelog) ? [id] : [];
    });
    const bulk = cut.length > 0 ? await bulkStatusHistories(auth, cut) : null;
    const read = await mapLimit(raws, ISSUE_CONCURRENCY, (raw) =>
      issueWithWindow(auth, raw, base, known, categories, bulk, knownPullRequests),
    );
    const issues = read.filter((issue): issue is TrackerIssue => issue !== null);
    return issues;
  },

  /** `POST /rest/api/3/issue/bulkfetch` with the `parent` alone — read past the search's lag. */
  async fetchContainers(
    auth: IntegrationAuth,
    ids: readonly string[],
  ): Promise<Map<string, { id: string; key: string } | null>> {
    const result = new Map<string, { id: string; key: string } | null>();
    for (let from = 0; from < ids.length; from += BULK_FETCH_ISSUES) {
      const body = asObject(
        await postJson("Jira", `${siteBase(auth)}/rest/api/3/issue/bulkfetch`, xsrfFree(auth), {
          issueIdsOrKeys: ids.slice(from, from + BULK_FETCH_ISSUES),
          fields: ["parent"],
        }),
      );
      for (const raw of asArray(body?.issues)) {
        const item = asObject(raw);
        const id = asText(item?.id);
        const fields = asObject(item?.fields);
        if (!id || !fields) continue;
        const parent = asObject(fields.parent);
        const parentId = asText(parent?.id);
        const key = asText(parent?.key);
        if (!parent) result.set(id, null);
        else if (parentId && key) result.set(id, { id: parentId, key });
      }
    }
    return result;
  },

  /** `GET /rest/api/3/project/{key}/statuses`: the statuses of every issue type, each once. */
  async projectStatuses(auth: IntegrationAuth, projectKey: string): Promise<TrackerStatus[]> {
    const body = await getJson(
      "Jira",
      `${siteBase(auth)}/rest/api/3/project/${encodeURIComponent(projectKey)}/statuses`,
      headers(auth),
    );
    const statuses: TrackerStatus[] = [];
    for (const type of asArray(body)) {
      for (const raw of asArray(asObject(type)?.statuses)) {
        const status = statusOf(raw);
        if (status && !statuses.some((known) => known.id === status.id)) statuses.push(status);
      }
    }
    return statuses;
  },

  /**
   * `GET /rest/api/3/user/search?query=<email>`: the people the email finds — the search
   * matches it even where Jira Cloud hides `emailAddress` in its answers. Apps and
   * customers are left out.
   */
  async findUsers(auth: IntegrationAuth, email: string): Promise<TrackerUser[]> {
    const body = await getJson(
      "Jira",
      `${siteBase(auth)}/rest/api/3/user/search?query=${encodeURIComponent(email.trim())}`,
      headers(auth),
    );
    return asArray(body).flatMap((raw) => {
      const type = asText(asObject(raw)?.accountType);
      if (type !== undefined && type !== "atlassian") return [];
      const user = userOf(raw);
      return user ? [user] : [];
    });
  },

  containerUrl(auth: IntegrationAuth, key: string): string {
    return `${siteBase(auth)}/browse/${encodeURIComponent(key.trim())}`;
  },

  /**
   * `POST /rest/api/3/issue`: a «Task» in the epic's own project with the epic as its
   * `parent`, the description as ADF.
   */
  async createIssue(auth: IntegrationAuth, issue: TrackerNewIssue): Promise<TrackerCreatedIssue> {
    const base = siteBase(auth);
    const epic = issue.container.trim();
    const project = /^([A-Z][A-Z0-9_]*)-\d+$/i.exec(epic)?.[1].toUpperCase();
    if (!project) throw new Error(`Jira: «${epic}» — не ключ эпика`);
    const description = mergeAdf(null, issue.description);
    const body = asObject(
      await postJson("Jira", `${base}/rest/api/3/issue`, xsrfFree(auth), {
        fields: {
          project: { key: project },
          parent: { key: epic },
          issuetype: { id: await taskTypeOf(auth, project) },
          summary: issue.title,
          ...(description ? { description } : {}),
        },
      }),
    );
    const id = asText(body?.id);
    const key = asText(body?.key);
    if (!id || !key) throw new Error("Jira: задача создана, но ответ без её ключа");
    createdIssues.set(id, { base, at: Date.now() });
    return { id, key, url: `${base}/browse/${key}` };
  },

  /**
   * Each field of `update` written on its own, the edits before the status (a done
   * issue may refuse edits): the title — `summary`; the description — merged into the
   * document Jira holds (`mergeAdf`), so the blocks not changed stay as they are; each link — a «Blocks» one made
   * (`POST /rest/api/3/issueLink`) unless the issue has it, or deleted
   * (`DELETE …/issueLink/{id}`) when it does; the sprint — `POST /rest/agile/1.0/sprint/{id}/issue`, or
   * `…/backlog/issue` out of every sprint; the story points — the first of the site's
   * points fields the issue's edit screen has (`editmeta`), `PUT /rest/api/3/issue/{key}`;
   * the assignee — `PUT …/assignee`; the status — the first transition into a status
   * `accepts` takes (`GET` / `POST …/transitions`), nothing when the issue already is in one.
   */
  async updateIssue(
    auth: IntegrationAuth,
    update: TrackerIssueUpdate,
  ): Promise<Record<string, string | null>> {
    const base = siteBase(auth);
    const key = encodeURIComponent(update.key.trim());
    const issueUrl = `${base}/rest/api/3/issue/${key}`;
    const result: Record<string, string | null> = {};
    const attempt = async (field: string, run: () => Promise<void>): Promise<void> => {
      try {
        await run();
        result[field] = null;
      } catch (error) {
        result[field] = error instanceof Error ? error.message : String(error);
      }
    };
    if (update.title !== undefined) {
      const summary = update.title;
      await attempt("title", async () => {
        await putJson("Jira", issueUrl, xsrfFree(auth), { fields: { summary } });
      });
    }
    if (update.description !== undefined) {
      const { text, known } = update.description;
      await attempt("description", async () => {
        const raw = asObject(
          await getJson("Jira", `${issueUrl}?fields=description`, headers(auth)),
        );
        const held = asObject(raw?.fields)?.description;
        const now = adfToMarkdown(held);
        if (sameDescription(now, text)) return;
        if (!sameDescription(now, known)) {
          throw new Error(
            "Jira: описание там изменилось после последнего обновления — сверьте и отправьте ещё раз",
          );
        }
        const description = mergeAdf(held, text);
        await putJson("Jira", issueUrl, xsrfFree(auth), { fields: { description } });
      });
    }
    if (update.links && update.links.length > 0) {
      // Read once for them all; a failed read is each link's own refusal.
      const held = getJson("Jira", `${issueUrl}?fields=issuelinks`, headers(auth)).then((raw) =>
        asArray(asObject(asObject(raw)?.fields)?.issuelinks).flatMap((rawLink) => {
          const link = asObject(rawLink);
          const id = asText(link?.id);
          const blocker = asText(asObject(link?.inwardIssue)?.id);
          return id && blocker && isBlocksLink(link?.type) ? [{ id, blocker }] : [];
        }),
      );
      for (const link of update.links) {
        await attempt(`link:${link.key}`, async () => {
          const found = (await held).filter((item) => item.blocker === link.id);
          if (!link.added) {
            for (const { id } of found) {
              const url = `${base}/rest/api/3/issueLink/${encodeURIComponent(id)}`;
              await deleteJson("Jira", url, xsrfFree(auth));
            }
            return;
          }
          if (found.length > 0) return;
          // «inward blocks outward»: the one waited for is the inward issue.
          await postJson("Jira", `${base}/rest/api/3/issueLink`, xsrfFree(auth), {
            type: { name: await blocksLinkType(auth) },
            inwardIssue: { key: link.key },
            outwardIssue: { key: update.key.trim() },
          });
        });
      }
    }
    if (update.sprint !== undefined) {
      const sprint = update.sprint;
      await attempt("sprint", async () => {
        const url =
          sprint === null
            ? `${base}/rest/agile/1.0/backlog/issue`
            : `${base}/rest/agile/1.0/sprint/${encodeURIComponent(sprint)}/issue`;
        await postJson("Jira", url, xsrfFree(auth), { issues: [update.key.trim()] });
      });
    }
    if (update.estimate !== undefined) {
      const estimate = update.estimate;
      await attempt("estimate", async () => {
        const known = await siteFields(auth);
        const meta = asObject(
          asObject(await getJson("Jira", `${issueUrl}/editmeta`, headers(auth)))?.fields,
        );
        const field = known.points.find((id) => meta?.[id] !== undefined);
        if (!field) throw new Error("Jira: поле сторипоинтов не редактируется у этой задачи");
        await putJson("Jira", issueUrl, xsrfFree(auth), { fields: { [field]: estimate } });
      });
    }
    if (update.assignee !== undefined) {
      const assignee = update.assignee;
      await attempt("assignee", async () => {
        await putJson("Jira", `${issueUrl}/assignee`, xsrfFree(auth), { accountId: assignee });
      });
    }
    if (update.status !== undefined) {
      const target = update.status;
      await attempt("status", async () => {
        const issue = asObject(await getJson("Jira", `${issueUrl}?fields=status`, headers(auth)));
        const current = statusOf(asObject(issue?.fields)?.status);
        if (current && target.accepts(current)) return;
        const body = asObject(await getJson("Jira", `${issueUrl}/transitions`, headers(auth)));
        const transition = asArray(body?.transitions).find((raw) => {
          const to = statusOf(asObject(raw)?.to);
          return to !== null && target.accepts(to);
        });
        const id = asText(asObject(transition)?.id);
        if (!id) {
          throw new Error(
            `Jira: из «${current?.name ?? "?"}» нет перехода в статус «${target.label}»`,
          );
        }
        await postJson("Jira", `${issueUrl}/transitions`, xsrfFree(auth), {
          transition: { id },
        });
      });
    }
    return result;
  },

  /**
   * The sprint's issues (`GET /rest/api/3/search/jql`, `sprint = <id>`, sub-tasks left
   * out, every page): status, assignee, story points and the parent — the epic.
   */
  async fetchSprintTasks(auth: IntegrationAuth, sprintId: string): Promise<TrackerSprintTask[]> {
    const id = sprintId.trim();
    if (!/^\d+$/.test(id)) throw new Error(`Jira: «${id}» — не id спринта`);
    const base = siteBase(auth);
    const known = await siteFields(auth);
    const fields = ["summary", "status", "assignee", "project", "parent", ...known.points].join(
      ",",
    );
    const jql = `sprint = ${id} AND issuetype not in subTaskIssueTypes() ORDER BY key`;
    const result: TrackerSprintTask[] = [];
    let token: string | undefined;
    for (let page = 0; page < 50; page++) {
      const url =
        `${base}/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}` +
        `&fields=${encodeURIComponent(fields)}&maxResults=${ISSUE_PAGE}` +
        (token ? `&nextPageToken=${encodeURIComponent(token)}` : "");
      const body = asObject(await getJson("Jira", url, headers(auth)));
      for (const raw of asArray(body?.issues)) {
        const issue = issueOf(raw, base, known.points);
        if (!issue) continue;
        const parent = asObject(asObject(asObject(raw)?.fields)?.parent);
        const epicKey = asText(parent?.key);
        result.push({
          id: issue.id,
          key: issue.key,
          url: issue.url,
          title: issue.title,
          projectKey: issue.projectKey,
          status: issue.status,
          assignee: issue.assignee,
          estimate: issue.estimate,
          ...(epicKey
            ? {
                epic: {
                  key: epicKey,
                  title: asText(asObject(parent?.fields)?.summary) ?? epicKey,
                  url: `${base}/browse/${epicKey}`,
                },
              }
            : {}),
        });
      }
      token = asText(body?.nextPageToken);
      if (!token || body?.isLast === true) break;
    }
    return result;
  },

  /** `GET /rest/agile/1.0/board/{id}/sprint?state=active,future`: every page, dated or not. */
  async openSprints(auth: IntegrationAuth, board: string): Promise<{ id: string; name: string }[]> {
    const url =
      `${siteBase(auth)}/rest/agile/1.0/board/${encodeURIComponent(board.trim())}` +
      `/sprint?state=active,future`;
    return (await pagedValues(url, auth)).flatMap((raw) => {
      const item = asObject(raw);
      const id = asText(item?.id);
      const name = asText(item?.name);
      return id && name ? [{ id, name }] : [];
    });
  },
};
