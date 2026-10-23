import { asArray, asObject, asText, getJson } from "@/apiJson";
import type { DutyShift } from "@/duty";
import type { DutyProvider, DutySchedule, IntegrationAuth } from "@/integrations";

/** The API host of the account's region: the EU instance lives on its own. */
function apiBase(auth: IntegrationAuth): string {
  return auth.region === "eu" ? "https://api.eu.opsgenie.com" : "https://api.opsgenie.com";
}

function headers(auth: IntegrationAuth): Record<string, string> {
  return { Authorization: `GenieKey ${auth.apiKey}` };
}

/** A schedule given by its UUID goes by `id`, anything else by `name`. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `yyyy-MM-ddTHH:mm:ssZ`, the form the timeline's `date` wants. */
function opsgenieDate(date: Date): string {
  return `${date.toISOString().slice(0, 19)}Z`;
}

/** OpsGenie's duties: its schedules and their final timelines. */
export const opsgenieDuties: DutyProvider = {
  /** `GET /v2/schedules`: every schedule the key may read, the owner team as a hint. */
  async listSchedules(auth: IntegrationAuth): Promise<DutySchedule[]> {
    const body = asObject(
      await getJson("OpsGenie", `${apiBase(auth)}/v2/schedules`, headers(auth)),
    );
    const schedules: DutySchedule[] = [];
    for (const raw of asArray(body?.data)) {
      const item = asObject(raw);
      const id = asText(item?.id);
      const name = asText(item?.name);
      if (!id || !name) continue;
      schedules.push({ id, name, team: asText(asObject(item?.ownerTeam)?.name) });
    }
    return schedules;
  },

  /**
   * `GET /v2/schedules/{id}/timeline`, the final timeline (rotations with overrides and
   * forwarding applied). Only user recipients count: a team or an escalation on a
   * rotation is not a person on duty.
   */
  async fetchShifts(
    schedule: string,
    from: Date,
    to: Date,
    auth: IntegrationAuth,
  ): Promise<DutyShift[]> {
    const days = Math.max(1, Math.ceil((to.getTime() - from.getTime()) / 86_400_000));
    const params = new URLSearchParams({
      identifierType: UUID.test(schedule) ? "id" : "name",
      interval: String(days),
      intervalUnit: "days",
      date: opsgenieDate(from),
    });
    const url = `${apiBase(auth)}/v2/schedules/${encodeURIComponent(schedule)}/timeline?${params}`;
    const body = asObject(await getJson("OpsGenie", url, headers(auth)));
    const timeline = asObject(asObject(body?.data)?.finalTimeline);
    const shifts: DutyShift[] = [];
    for (const rotation of asArray(timeline?.rotations)) {
      for (const raw of asArray(asObject(rotation)?.periods)) {
        const period = asObject(raw);
        const recipient = asObject(period?.recipient);
        const start = asText(period?.startDate);
        const end = asText(period?.endDate);
        const name = asText(recipient?.name);
        if (!start || !end || !name || recipient?.type !== "user") continue;
        // A user's `name` is their username, which OpsGenie keeps an email.
        shifts.push({
          start,
          end,
          email: name.includes("@") ? name : undefined,
          name,
          override: period?.type === "override",
        });
      }
    }
    return shifts;
  },
};
