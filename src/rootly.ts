import { asArray, asObject, asText, getJson, Json } from "@/apiJson";
import type { DutyShift } from "@/duty";
import type { DutyProvider, DutySchedule, IntegrationAuth } from "@/integrations";

const API = "https://api.rootly.com";

/** Pages a list follows at most, against a runaway `next_page`. */
const MAX_PAGES = 20;

async function headers(auth: IntegrationAuth): Promise<Record<string, string>> {
  const token = auth.bearer ? await auth.bearer() : auth.apiKey;
  return { Authorization: `Bearer ${token}`, Accept: "application/vnd.api+json" };
}

/** Walks a JSON:API list page by page, handing each page's body to `take`. */
async function eachPage(
  path: string,
  params: Record<string, string>,
  auth: IntegrationAuth,
  take: (body: Json | undefined) => void,
): Promise<void> {
  for (let page = 1; page <= MAX_PAGES; page++) {
    const query = new URLSearchParams({
      ...params,
      "page[number]": String(page),
      "page[size]": "100",
    });
    const body = asObject(await getJson("Rootly", `${API}${path}?${query}`, await headers(auth)));
    take(body);
    const next = asObject(body?.meta)?.next_page;
    if (typeof next !== "number" || next <= page) break;
  }
}

/** Rootly's duties: its on-call schedules and their shifts. */
export const rootlyDuties: DutyProvider = {
  /** `GET /v1/schedules`. */
  async listSchedules(auth: IntegrationAuth): Promise<DutySchedule[]> {
    const schedules: DutySchedule[] = [];
    await eachPage("/v1/schedules", {}, auth, (body) => {
      for (const raw of asArray(body?.data)) {
        const item = asObject(raw);
        const id = asText(item?.id);
        const name = asText(asObject(item?.attributes)?.name);
        if (id && name) schedules.push({ id, name });
      }
    });
    return schedules;
  },

  /**
   * `GET /v1/schedules/{id}/shifts?from&to`, its users in `included`. Shadow shifts are
   * skipped: a shadow is not the one on call.
   */
  async fetchShifts(
    schedule: string,
    from: Date,
    to: Date,
    auth: IntegrationAuth,
  ): Promise<DutyShift[]> {
    const shifts: DutyShift[] = [];
    const params = { from: from.toISOString(), to: to.toISOString(), include: "user" };
    const path = `/v1/schedules/${encodeURIComponent(schedule)}/shifts`;
    await eachPage(path, params, auth, (body) => {
      const users = new Map<string, Json>();
      for (const raw of asArray(body?.included)) {
        const item = asObject(raw);
        const id = asText(item?.id);
        if (item?.type === "users" && id) users.set(id, asObject(item.attributes) ?? {});
      }
      for (const raw of asArray(body?.data)) {
        const attributes = asObject(asObject(raw)?.attributes);
        const start = asText(attributes?.starts_at);
        const end = asText(attributes?.ends_at);
        if (!attributes || !start || !end || attributes.is_shadow === true) continue;
        const userId =
          asText(attributes.user_id) ??
          asText(asObject(asObject(asObject(asObject(raw)?.relationships)?.user)?.data)?.id);
        if (!userId) continue;
        const user = users.get(userId);
        const email = asText(user?.email);
        shifts.push({
          start,
          end,
          email,
          name: asText(user?.full_name) ?? asText(user?.name) ?? email ?? `#${userId}`,
          override: attributes.is_override === true,
        });
      }
    });
    return shifts;
  },
};
