import type { DutyShift } from "@/duty";
import { jiraVelocity } from "@/jira";
import { opsgenieDuties } from "@/opsgenie";
import { rootlyDuties } from "@/rootly";

/**
 * Integrations — external services the plugin talks to, each an adapter offering one
 * or more **capabilities** (what it can feed the plugin with). Today the only one is
 * `duties` (on-call schedules and their shifts, see `duty.ts`); a tracker integration
 * (Jira, …) would add its own. The settings tab lists them all, with their capabilities
 * and state; each is configured on its own screen (`IntegrationModal`). The credentials
 * live in Obsidian's secret storage — the settings keep only the secret's name.
 */

export const INTEGRATION_IDS = ["opsgenie", "rootly", "jira"] as const;

export type IntegrationId = (typeof INTEGRATION_IDS)[number];

/** What an integration can provide. */
export type IntegrationCapability = "duties" | "velocity";

export const CAPABILITY_LABELS: Record<IntegrationCapability, string> = {
  duties: "Дежурства",
  velocity: "Скорость команды",
};

/** An integration's settings, as `data.json` keeps them. */
export interface IntegrationSettings {
  /** Name of the API key in Obsidian's secret storage; empty when not set. */
  secret: string;
  /** API region, for the services that have more than one (OpsGenie). */
  region?: "us" | "eu";
  /** The site's address, for the services hosted per account (Jira). */
  site?: string;
  /** The account's email, signing in with the API token (Jira Cloud); empty for a server's token. */
  email?: string;
}

/** What a request to the service needs. */
export interface IntegrationAuth {
  apiKey: string;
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

/** The `velocity` capability: a tracker's boards and their closed sprints. */
export interface VelocityProvider {
  listBoards(auth: IntegrationAuth): Promise<VelocityBoard[]>;
  fetchVelocity(board: string, auth: IntegrationAuth): Promise<VelocitySprint[]>;
}

export interface IntegrationDef {
  id: IntegrationId;
  title: string;
  description: string;
  /** What the API key is, and where it is made — the hint under the key's field. */
  keyHint: string;
  /** Whether the service has regions (an extra field on its screen). */
  regions: boolean;
  /** Whether the service lives at the account's own site, signed in with an email (Jira). */
  account: boolean;
  /** The `duties` capability, when the integration has it. */
  duties?: DutyProvider;
  /** The `velocity` capability, when the integration has it. */
  velocity?: VelocityProvider;
}

export const INTEGRATIONS: Record<IntegrationId, IntegrationDef> = {
  opsgenie: {
    id: "opsgenie",
    title: "OpsGenie",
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
    description: "Расписания дежурств Rootly на Ганте.",
    keyHint: "API-ключ Rootly (например, Team API Key) с доступом к расписаниям.",
    regions: false,
    account: false,
    duties: rootlyDuties,
  },
  jira: {
    id: "jira",
    title: "Jira",
    description: "Сделанные сторипоинты закрытых спринтов — для прогноза капасити.",
    keyHint:
      "API-токен Atlassian (id.atlassian.com → Security → API tokens) вместе с email аккаунта; " +
      "для Jira Server — персональный токен, email пустой.",
    regions: false,
    account: true,
    velocity: jiraVelocity,
  },
};

/** The capabilities an integration offers, in display order. */
export function capabilitiesOf(def: IntegrationDef): IntegrationCapability[] {
  const capabilities: IntegrationCapability[] = [];
  if (def.duties) capabilities.push("duties");
  if (def.velocity) capabilities.push("velocity");
  return capabilities;
}

/** The integrations offering `duties`. */
export function dutyIntegrations(): IntegrationDef[] {
  return INTEGRATION_IDS.map((id) => INTEGRATIONS[id]).filter((def) => def.duties);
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
  };
}
