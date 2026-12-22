import type { DutyShift } from "@/duty";
import { githubReviews } from "@/github";
import { HIBOB_MCP_URL, hibobAbsences } from "@/hibob";
import { jiraSprints, jiraTasks, jiraVelocity } from "@/jira";
import type { LinkServiceGlyph } from "@/linkServices";
import type { OAuthServer } from "@/oauth";
import { opsgenieDuties } from "@/opsgenie";
import { rootlyDuties } from "@/rootly";
import type { PullRequest, PullRequestReview } from "@/pullRequests";

/**
 * Integrations — external services the plugin talks to, each an adapter offering one
 * or more **capabilities** (what it can feed the plugin with): `duties` (on-call
 * schedules and their shifts, see `duty.ts`), `sprints` (a board's sprints as the
 * periods of a track, see `jiraPeriods.ts`), `velocity` (the points of a team's
 * closed sprints, see `capacity.ts`), `tasks` (the issues of a stream's epic as its
 * task notes, see `trackerTasks.ts`) and `reviews` (whose move it is on the tasks' open
 * pull requests, see `github.ts`) and `absences` (the persons' time off as their absence
 * notes, see `hibobAbsences.ts`). The settings tab lists them all, with their capabilities
 * and state; each is configured on its own screen (`IntegrationModal`). The credentials
 * live in Obsidian's secret storage — the settings keep only the secret's name.
 */

export const INTEGRATION_IDS = ["opsgenie", "rootly", "jira", "github", "hibob"] as const;

export type IntegrationId = (typeof INTEGRATION_IDS)[number];

/** What an integration can provide. */
export type IntegrationCapability =
  | "duties"
  | "sprints"
  | "velocity"
  | "tasks"
  | "reviews"
  | "absences";

export const CAPABILITY_LABELS: Record<IntegrationCapability, string> = {
  duties: "Дежурства",
  sprints: "Спринты",
  velocity: "Итоги спринтов",
  tasks: "Задачи",
  reviews: "Ревью PR",
  absences: "Отсутствия",
};

/** An integration's settings, as `data.json` keeps them. */
export interface IntegrationSettings {
  /**
   * Switched off in the settings: its key (or sign-in) is kept, but nothing is asked of
   * the service — `integrationAuth` reads it as not set up; what was synced stays.
   */
  disabled?: boolean;
  /** Name of the API key in Obsidian's secret storage; empty when not set. */
  secret: string;
  /** API region, for the services that have more than one (OpsGenie). */
  region?: "us" | "eu";
  /** The site's address, for the services hosted per account (Jira). */
  site?: string;
  /** The account's email, signing in with the API token (Jira Cloud); empty for a server's token. */
  email?: string;
  /**
   * How the tracker's statuses read as a task's (Jira): project key → status id → one
   * of `TASK_STATUSES`. A project is stored whole once its statuses are edited on the
   * integration's screen; a status missing from a stored project is «не сопоставлен».
   */
  statusMaps?: Record<string, Record<string, string>>;
  /**
   * The account signed in through the browser (`IntegrationDef.oauth`): the client the
   * sign-in registered and the name of the secret holding its tokens (as JSON). Wins
   * over the API key while set.
   */
  oauth?: { clientId: string; secret: string };
}

/** What a request to the service needs. */
export interface IntegrationAuth {
  /** The API key; empty when signed in through the browser (`bearer`). */
  apiKey: string;
  /** The signed-in account's access token, refreshed when it has expired. */
  bearer?: () => Promise<string>;
  region: "us" | "eu";
  site?: string;
  email?: string;
}

/** A schedule the user may connect a duty to. */
export interface DutySchedule {
  id: string;
  name: string;
  /** The owning team, when the service tells it — shown to tell same-named schedules apart. */
  team?: string;
}

/** The `duties` capability: the service's schedules and their shifts. */
export interface DutyProvider {
  listSchedules(auth: IntegrationAuth): Promise<DutySchedule[]>;
  /** The shifts of `schedule` overlapping `[from, to)`. */
  fetchShifts(schedule: string, from: Date, to: Date, auth: IntegrationAuth): Promise<DutyShift[]>;
}

/** A tracker board a team's velocity is read from. */
export interface VelocityBoard {
  id: string;
  name: string;
  /** `scrum`, `kanban`, … when the service tells it. */
  type?: string;
}

/** A closed sprint of a board, with its points when the velocity report covers it. */
export interface VelocitySprint {
  id: string;
  name: string;
  /** Start, an ISO date-time. */
  start: string;
  /** End, an ISO date-time. */
  end: string;
  /** Points committed at the sprint's start. */
  planned?: number;
  /** Points completed by its close. */
  done?: number;
}

/** An issue that has been in some of a board's sprints, as the per-person statistics read it. */
export interface SprintIssue {
  id: string;
  key: string;
  assignee?: TrackerUser;
  /** Story points, when it has them. */
  estimate?: number;
  /** When it was resolved (epoch ms) — only while its status is a «done» one. */
  resolved?: number;
  /** The sprints it has been in, each with the time it was closed (epoch ms) once it was. */
  sprints: { id: string; completed?: number }[];
}

/** The `velocity` capability: a tracker's boards and their closed sprints. */
export interface VelocityProvider {
  listBoards(auth: IntegrationAuth): Promise<VelocityBoard[]>;
  /** The board's closed sprints; points for at least the last `recent` of them where Jira has any. */
  fetchVelocity(board: string, auth: IntegrationAuth, recent?: number): Promise<VelocitySprint[]>;
  /** Every issue (sub-tasks left out) that has been in any of the sprints `sprintIds`. */
  fetchSprintIssues(auth: IntegrationAuth, sprintIds: readonly string[]): Promise<SprintIssue[]>;
}

/** A sprint of a board in any state, as a period track of the «Спринты» type takes it. */
export interface BoardSprint {
  id: string;
  name: string;
  /** `future`, `active` or `closed`. */
  state: string;
  /** Start, an ISO date-time. */
  start: string;
  /** End, an ISO date-time. */
  end: string;
  goal?: string;
  /** The sprint's page at the service — what the period note links to. */
  url: string;
}

/** The `sprints` capability: a tracker's boards and their sprints, feeding a period track. */
export interface SprintsProvider {
  /**
   * One page of the boards whose name contains `query` (the first boards for an empty
   * one) — a picker's search, cheap where the account sees hundreds of boards. A query
   * of digits also finds the board of that id, listed first.
   */
  searchBoards(auth: IntegrationAuth, query: string): Promise<VelocityBoard[]>;
  /** The board's own dated sprints in every state. */
  fetchSprints(board: string, auth: IntegrationAuth): Promise<BoardSprint[]>;
  /** The board's latest dated sprints only — enough for a preview, cheap on a long history. */
  fetchRecentSprints(board: string, auth: IntegrationAuth): Promise<BoardSprint[]>;
}

/** A tracker status's category — what a status means whatever it is called. */
export type TrackerStatusCategory = "new" | "indeterminate" | "done";

/** A status of a tracker's project. */
export interface TrackerStatus {
  id: string;
  name: string;
  category: TrackerStatusCategory;
}

/** A tracker's user — an assignee. */
export interface TrackerUser {
  /** The stable id (Jira's `accountId`). */
  accountId: string;
  displayName: string;
  /** When the tracker tells it (Jira Cloud often hides it). */
  email?: string;
}

/** A container of a stream's tasks in the tracker: Jira's epic. */
export interface TrackerContainer {
  id: string;
  /** `PAY-12`. */
  key: string;
  title: string;
  url: string;
}

/** The sprint a task is in, as the tracker has it. */
export interface TrackerSprintRef {
  id: string;
  name: string;
  /** The first day, `YYYY-MM-DD` (local); absent while the sprint is not started. */
  start?: string;
  /** The last day, `YYYY-MM-DD` (local); absent while the sprint has no dates. */
  end?: string;
  /** The board the sprint was made on (Jira's `boardId`), when the tracker says. */
  board?: string;
}

/** A task of a container as the tracker has it, in the neutral shape the notes take. */
export interface TrackerIssue {
  /** Stable id — a key changes when the issue moves between projects. */
  id: string;
  key: string;
  url: string;
  title: string;
  /** The key of the tracker's project the issue is in (`PAY`) — whose status map applies. */
  projectKey: string;
  status: TrackerStatus;
  assignee?: TrackerUser;
  /** Story points, when the tracker has them. */
  estimate?: number;
  /**
   * The description as Markdown, the way a note's section holds it (see `adf.ts`); `""`
   * when there is none, absent when it was not read.
   */
  description?: string;
  /** Ids of the issues this one is blocked by (Jira's «blocks» links). */
  blockedBy: string[];
  /** When the issue was created in the tracker (epoch ms). */
  created?: number;
  /** When work began (epoch ms): the first move out of a «new» status; absent while it has not. */
  started?: number;
  /** When work ended (epoch ms): the last move into a «done» status; absent while it is not done. */
  finished?: number;
  /** The issue's pull requests; absent when they were not read (unchanged or unreadable). */
  pullRequests?: PullRequest[];
  /**
   * What the tracker's summary said of the pull requests when `pullRequests` were read —
   * given back as `knownPullRequests` next time, it spares reading them again unchanged.
   */
  pullRequestsStamp?: string;
  /**
   * The issue's sprint — the open one it is in, else the last closed one; `null` when it
   * is in none, absent when the tracker has no sprints field.
   */
  sprint?: TrackerSprintRef | null;
}

/** The `tasks` capability: a container's issues, pulled into the stream's task notes. */
export interface TasksProvider {
  /** Containers (epics) whose title or key matches `query`; recent open ones for an empty query. */
  searchContainers(auth: IntegrationAuth, query: string): Promise<TrackerContainer[]>;
  /**
   * The issues of the container `key`; with `changedWithinMinutes`, only those changed
   * within that many minutes (an incremental pull). `knownPullRequests` — issue id →
   * the `pullRequestsStamp` the local notes' pull requests were read at.
   */
  fetchTasks(
    auth: IntegrationAuth,
    key: string,
    changedWithinMinutes?: number,
    knownPullRequests?: ReadonlyMap<string, string>,
  ): Promise<TrackerIssue[]>;
  /**
   * The containers the issues `ids` are in now, by issue id: `null` for an issue in none;
   * an issue the tracker does not show (deleted, or no access) is left out.
   */
  fetchContainers(
    auth: IntegrationAuth,
    ids: readonly string[],
  ): Promise<Map<string, { id: string; key: string } | null>>;
  /** Every status of the tracker's project `projectKey` (over all its issue types). */
  projectStatuses(auth: IntegrationAuth, projectKey: string): Promise<TrackerStatus[]>;
  /** The users found by `email` (the search matches it even where the tracker hides addresses). */
  findUsers(auth: IntegrationAuth, email: string): Promise<TrackerUser[]>;
  /** The container's page in the tracker. */
  containerUrl(auth: IntegrationAuth, key: string): string;
  /**
   * Creates an issue of the type «Task» in the container — only its title and description;
   * the rest is written by {@link updateIssue} afterwards, each field on its own.
   */
  createIssue(auth: IntegrationAuth, issue: TrackerNewIssue): Promise<TrackerCreatedIssue>;
  /**
   * Writes `update` into the issue: each field on its own, so one refused leaves the
   * others written. Per change given — a field's name, `link:<key>` for a link —:
   * `null` — written (or already so), else the reason it was not.
   */
  updateIssue(
    auth: IntegrationAuth,
    update: TrackerIssueUpdate,
  ): Promise<Record<string, string | null>>;
  /** The issues of the tracker's sprint `sprintId` (sub-tasks left out), with their epics. */
  fetchSprintTasks(auth: IntegrationAuth, sprintId: string): Promise<TrackerSprintTask[]>;
  /** The board's open sprints (active and future, dated or not) — to find a sprint by name. */
  openSprints(auth: IntegrationAuth, board: string): Promise<{ id: string; name: string }[]>;
}

/** An issue of a tracker's sprint, as the sprint plan shows those of no stream. */
export interface TrackerSprintTask {
  id: string;
  key: string;
  url: string;
  title: string;
  /** The key of the tracker's project — whose status map applies. */
  projectKey: string;
  status: TrackerStatus;
  assignee?: TrackerUser;
  estimate?: number;
  /** The issue's parent — its epic; absent when it has none. */
  epic?: { key: string; title: string; url: string };
}

/** An issue to create in a tracker. */
export interface TrackerNewIssue {
  /** The key of the container (epic) it goes into. */
  container: string;
  title: string;
  /** As the note's Markdown; `""` — none. */
  description: string;
}

/** An issue just created: what its note is to know it by. */
export interface TrackerCreatedIssue {
  id: string;
  key: string;
  url: string;
}

/** What to write into a tracker's issue; an absent field is left as it is. */
export interface TrackerIssueUpdate {
  key: string;
  title?: string;
  /**
   * The description, as the note's Markdown; `known` is the tracker's the change was made
   * from — refused when the tracker's is another by now.
   */
  description?: { text: string; known: string };
  /** The issues it is to wait for (`added`), or no longer (id and key of each). */
  links?: { id: string; key: string; added: boolean }[];
  /** The tracker's sprint id; `null` — out of every sprint (the backlog). */
  sprint?: string | null;
  /** Story points; `null` — no estimate. */
  estimate?: number | null;
  /** The assignee's account id; `null` — nobody. */
  assignee?: string | null;
  /** The status to move to: any one `accepts` takes; `label` names it in a refusal. */
  status?: { label: string; accepts: (status: TrackerStatus) => boolean };
}

/** The `reviews` capability: whose move it is on a code host's open pull requests. */
export interface ReviewsProvider {
  /** Whether `url` is a pull request of this host. */
  owns(url: string): boolean;
  /** The signed-in account's login — the check of the key. */
  whoAmI(auth: IntegrationAuth): Promise<string>;
  /**
   * The review of each of `urls` it could read: `null` for a pull request no longer open
   * and ready (a draft, merged, closed); an unreadable one is left out of `reviews` and
   * its reason is in `errors`, by link.
   */
  fetchReviews(
    auth: IntegrationAuth,
    urls: readonly string[],
  ): Promise<{ reviews: Map<string, PullRequestReview | null>; errors: Map<string, string> }>;
}

/** A person the `absences` capability is asked to find among the service's employees. */
export interface EmployeeQuery {
  /** The caller's key for the person (the person note's path). */
  key: string;
  /** «Имя Фамилия». */
  name: string;
  /** Lower-cased, when the person note has one. */
  email?: string;
}

/** An employee of the service a person was matched to. */
export interface EmployeeMatch {
  id: string;
  email?: string;
  displayName?: string;
}

/** A time-off request of an employee, as the service has it. */
export interface TimeOffRequest {
  /** Stable id of the request — what the absence note knows it by. */
  id: string;
  employeeId: string;
  /** First day, `YYYY-MM-DD`. */
  start: string;
  /** Last day, inclusive, `YYYY-MM-DD`. */
  end: string;
  /** Lower case: `approved`, `pending`, `declined`, `canceled`, … */
  status: string;
  /** The policy's id at the service (`Holiday`, `Sick`, `type3`). */
  policyType?: string;
  /** The policy's display name («Annual leave») — what the absence kind is matched by. */
  policy: string;
  /** `all_day`, `morning`, `afternoon` — a half day, when the service tells it. */
  startPortion?: string;
  endPortion?: string;
}

/** An employee out on a day, as a who-is-out list tells it: no request, no dates. */
export interface OutEntry {
  employeeId: string;
  /** The policy's id at the service, when told. */
  policyType?: string;
  /** The policy's display name. */
  policy: string;
}

/**
 * A company-calendar day off of one employee on a day of who-is-out — a holiday of the
 * calendar the employee is on (`YYYY-MM-DD`, inclusive).
 */
export interface HolidayEntry {
  employeeId: string;
  name: string;
  start: string;
  end: string;
}

/** Who is out on one day: the time off taken, and the company calendars' days off. */
export interface DayOuts {
  requests: OutEntry[];
  holidays: HolidayEntry[];
}

/** The `absences` capability: the employees' time off, feeding the persons' absence notes. */
export interface AbsencesProvider {
  /** The signed-in account's name — the check of the sign-in. */
  whoAmI(auth: IntegrationAuth): Promise<string>;
  /** The employees the persons are, by the query's `key`; a person not found is left out. */
  findEmployees(
    auth: IntegrationAuth,
    persons: readonly EmployeeQuery[],
  ): Promise<Map<string, EmployeeMatch>>;
  /**
   * The time-off requests of each employee overlapping `[from, to]` (`YYYY-MM-DD`), in
   * every status; an employee the account may not see the time off of is in `forbidden`,
   * one whose requests could not be read for another reason is in `errors`.
   */
  fetchTimeOff(
    auth: IntegrationAuth,
    employeeIds: readonly string[],
    from: string,
    to: string,
    /** Called as each employee's answer (or failure) comes in; `forbidden` when refused. */
    onEmployee?: (employeeId: string, forbidden: boolean) => void,
  ): Promise<{
    requests: Map<string, TimeOffRequest[]>;
    forbidden: Set<string>;
    errors: Map<string, string>;
  }>;
  /**
   * Who is out on each of `days` (`YYYY-MM-DD`) — a list read with other permissions
   * than the requests, for the employees whose requests are `forbidden`, with the
   * employees' company-calendar days off (the projects' holidays); a day whose list could
   * not be read is left out. The per-day calls run while every such employee waits for
   * all of them.
   */
  fetchOuts(auth: IntegrationAuth, days: readonly string[]): Promise<Map<string, DayOuts>>;
}

/**
 * An integration's logo in the settings: a colored mark split into its sub-paths,
 * each with its own fill, drawn in `viewBox` (default `0 0 24 24`, Simple Icons').
 */
export interface IntegrationLogo {
  glyphs: readonly LinkServiceGlyph[];
  viewBox?: string;
}

export interface IntegrationDef {
  id: IntegrationId;
  title: string;
  logo: IntegrationLogo;
  description: string;
  /** What the API key is, and where it is made — the hint under the key's field. */
  keyHint: string;
  /** Whether the service has regions (an extra field on its screen). */
  regions: boolean;
  /** Whether the service lives at the account's own site, signed in with an email (Jira). */
  account: boolean;
  /** Signing in through the browser instead of an API key (desktop only), when the service allows it. */
  oauth?: OAuthServer;
  /** Signed in only through the browser (`oauth`): the screen asks for no API key. */
  keyless?: boolean;
  /** The `duties` capability, when the integration has it. */
  duties?: DutyProvider;
  /** The `sprints` capability, when the integration has it. */
  sprints?: SprintsProvider;
  /** The `velocity` capability, when the integration has it. */
  velocity?: VelocityProvider;
  /** The `tasks` capability, when the integration has it. */
  tasks?: TasksProvider;
  /** The `reviews` capability, when the integration has it. */
  reviews?: ReviewsProvider;
  /** The `absences` capability, when the integration has it. */
  absences?: AbsencesProvider;
}

export const INTEGRATIONS: Record<IntegrationId, IntegrationDef> = {
  opsgenie: {
    id: "opsgenie",
    title: "OpsGenie",
    // Simple Icons «Opsgenie» (CC0-1.0): the circle and the wing, in Atlassian's blues.
    logo: {
      glyphs: [
        { d: "M12.002 0a5.988 5.988 0 1 1 0 11.975 5.988 5.988 0 0 1 0-11.975z", fill: "#2684FF" },
        {
          d: "M21.725 13.026h-.03l-4.527-2.242a.671.671 0 0 0-.876.268 22.408 22.408 0 0 1-4.306 5.217 22.407 22.407 0 0 1-4.286-5.2.671.671 0 0 0-.876-.269l-4.535 2.226h-.03a.671.671 0 0 0-.248.902 28.85 28.85 0 0 0 4.55 5.933l-.002.001c.024.025.05.048.075.072.335.335.676.664 1.027.981.081.074.165.144.247.217.315.278.632.555.96.82.144.117.295.227.441.341.277.216.552.434.837.639.44.318.888.625 1.346.917a.963.963 0 0 0 1.007.017c.487-.312.962-.64 1.428-.98.068-.05.132-.103.2-.153.358-.266.713-.537 1.06-.82.234-.19.46-.39.688-.588.17-.147.34-.291.506-.442.295-.268.58-.545.864-.825.061-.06.127-.118.188-.179l-.004-.002a28.852 28.852 0 0 0 4.565-5.949.671.671 0 0 0-.269-.902z",
          fill: "#0052CC",
        },
      ],
    },
    description: "Расписания дежурств OpsGenie на Ганте.",
    keyHint:
      "Ключ API-интеграции команды (Teams → команда → Integrations → API, только Read Access) " +
      "или ключ из Settings → API key management с правами Read и Configuration access.",
    regions: true,
    account: false,
    duties: opsgenieDuties,
  },
  rootly: {
    id: "rootly",
    title: "Rootly",
    // Not in Simple Icons — the glyph from rootly.com/brand (rootly-logo-glyph.svg) in
    // its brand purple, the view box cropped to the mark.
    logo: {
      viewBox: "56 52 208 208",
      glyphs: [
        {
          d: "M61.0137 188.461C61.2244 188.422 130.915 175.603 159.987 213.25C188.312 176.087 258.964 188.461 258.964 188.461L255.758 208.956C255.758 208.956 178 191.901 172 241.25H148C142 192.024 64.2188 208.956 64.2188 208.956L61.0137 188.461ZM160 136C160 136 173.5 150.25 173.5 165.25C173.5 174.25 167.456 182.5 160 182.5C152.544 182.5 146.5 174.25 146.5 165.25C146.5 150.25 160 136 160 136ZM72.4951 148.146C72.4951 148.146 90.1026 139.467 104.431 143.906C113.027 146.57 119.118 154.785 116.912 161.906C114.706 169.028 105.037 172.36 96.4404 169.697C82.1238 165.262 72.5105 148.173 72.4951 148.146ZM215.478 143.906C229.798 139.47 247.393 148.136 247.412 148.146C247.37 148.219 237.765 165.268 223.468 169.697C214.871 172.361 205.202 169.028 202.995 161.906C200.789 154.784 206.881 146.57 215.478 143.906ZM96.7393 106.145C96.7873 106.135 116.022 102.402 128.667 110.436C136.264 115.262 139.986 124.787 135.988 131.08C131.99 137.373 121.785 138.051 114.188 133.225C101.528 125.181 96.7393 106.145 96.7393 106.145ZM190.788 110.436C203.433 102.402 222.668 106.135 222.716 106.145C222.716 106.145 217.927 125.181 205.267 133.225C197.67 138.051 187.465 137.373 183.467 131.08C179.469 124.787 183.192 115.262 190.788 110.436ZM160 70.75C160 70.75 173.5 85 173.5 100C173.5 109 167.456 117.25 160 117.25C152.544 117.25 146.5 109 146.5 100C146.5 85 160 70.75 160 70.75Z",
          fill: "#8D6FDE",
        },
      ],
    },
    description: "Расписания дежурств Rootly на Ганте.",
    keyHint: "API-ключ Rootly (например, Team API Key) с доступом к расписаниям.",
    regions: false,
    account: false,
    // The sign-in of Rootly's MCP server (mcp.rootly.com): its tokens are Rootly's own,
    // which the REST API takes as it takes a key. Read-only access to the schedules.
    oauth: {
      service: "Rootly",
      registerUrl: "https://rootly.com/oauth/register",
      authorizeUrl: "https://rootly.com/oauth/authorize",
      tokenUrl: "https://rootly.com/oauth/token",
      scope: "oc.schedules:read",
    },
    duties: rootlyDuties,
  },
  jira: {
    id: "jira",
    title: "Jira",
    // Simple Icons «Jira» (CC0-1.0): its three tiles, back to front, light to dark blue.
    logo: {
      glyphs: [
        {
          d: "M23.013 0H11.455a5.215 5.215 0 0 0 5.215 5.215h2.129v2.057A5.215 5.215 0 0 0 24 12.483V1.005A1.001 1.001 0 0 0 23.013 0Z",
          fill: "#2684FF",
        },
        {
          d: "M17.294 5.757H5.736a5.215 5.215 0 0 0 5.215 5.214h2.129v2.058a5.218 5.218 0 0 0 5.215 5.214V6.758a1.001 1.001 0 0 0-1.001-1.001z",
          fill: "#1868DB",
        },
        {
          d: "M11.571 11.513H0a5.218 5.218 0 0 0 5.232 5.215h2.13v2.057A5.215 5.215 0 0 0 12.575 24V12.518a1.005 1.005 0 0 0-1.005-1.005z",
          fill: "#0052CC",
        },
      ],
    },
    description:
      "Спринты досок — как периоды на Ганте; сделанные сторипоинты закрытых спринтов — для прогноза капасити; " +
      "задачи эпиков — как задачи стримов.",
    keyHint:
      "API-токен Atlassian (id.atlassian.com → Security → API tokens) вместе с email аккаунта; " +
      "для Jira Server — персональный токен, email пустой.",
    regions: false,
    account: true,
    sprints: jiraSprints,
    velocity: jiraVelocity,
    tasks: jiraTasks,
  },
  github: {
    id: "github",
    title: "GitHub",
    // Simple Icons «GitHub» (CC0-1.0): the Octocat mark, in the text's colour (black or white).
    logo: {
      glyphs: [
        {
          d: "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12",
          fill: "currentColor",
        },
      ],
    },
    description:
      "Ревью открытых PR задач: чей ход — ревьюера или автора, — на карточках задач стрима.",
    keyHint:
      "Персональный токен GitHub (Settings → Developer settings → Personal access tokens): " +
      "classic с правом repo или fine-grained с чтением Pull requests; для организации с SSO — " +
      "авторизуйте токен в ней (Configure SSO).",
    regions: false,
    account: false,
    reviews: githubReviews,
  },
  hibob: {
    id: "hibob",
    title: "HiBob",
    // Not in Simple Icons: a lower-case «b» in the brand's coral.
    logo: {
      glyphs: [
        {
          d: "M4 2.5A1.5 1.5 0 0 1 5.5 1h1A1.5 1.5 0 0 1 8 2.5v6.17A7 7 0 1 1 4 15V2.5zM11 11a4 4 0 1 0 0 8 4 4 0 0 0 0-8z",
          fill: "#F2545B",
        },
      ],
    },
    description:
      "Отпуска и больничные сотрудников из HiBob — как их отсутствия на Ганте и в капасити спринтов.",
    keyHint: "",
    regions: false,
    account: false,
    // HiBob's MCP server and its own sign-in, with the person's own permissions: the
    // token is the MCP server's alone (the REST API refuses it), so the data is read by
    // calling its tools (`hibob.ts`). No API key — a service user is for HiBob's admins.
    oauth: {
      service: "HiBob",
      registerUrl: "https://mcp.hibob.com/oauth/register",
      authorizeUrl: "https://mcp.hibob.com/oauth/authorize",
      tokenUrl: "https://mcp.hibob.com/oauth/token",
      scope: "mcp:tools:read mcp:tools:execute",
      resource: HIBOB_MCP_URL,
    },
    keyless: true,
    absences: hibobAbsences,
  },
};

/** The capabilities an integration offers, in display order. */
export function capabilitiesOf(def: IntegrationDef): IntegrationCapability[] {
  const capabilities: IntegrationCapability[] = [];
  if (def.duties) capabilities.push("duties");
  if (def.sprints) capabilities.push("sprints");
  if (def.velocity) capabilities.push("velocity");
  if (def.tasks) capabilities.push("tasks");
  if (def.reviews) capabilities.push("reviews");
  if (def.absences) capabilities.push("absences");
  return capabilities;
}

/** The integrations offering `duties`. */
export function dutyIntegrations(): IntegrationDef[] {
  return INTEGRATION_IDS.map((id) => INTEGRATIONS[id]).filter((def) => def.duties);
}

/** The integrations offering `sprints`. */
export function sprintIntegrations(): IntegrationDef[] {
  return INTEGRATION_IDS.map((id) => INTEGRATIONS[id]).filter((def) => def.sprints);
}

/** `true` when `value` names an integration. */
export function isIntegrationId(value: string): value is IntegrationId {
  return (INTEGRATION_IDS as readonly string[]).includes(value);
}

/** Default settings of every integration: nothing configured. */
export function defaultIntegrationSettings(): Record<IntegrationId, IntegrationSettings> {
  return {
    opsgenie: { secret: "", region: "us" },
    rootly: { secret: "" },
    jira: { secret: "", site: "", email: "" },
    github: { secret: "" },
    hibob: { secret: "" },
  };
}
