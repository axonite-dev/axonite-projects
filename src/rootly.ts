import { asArray, asObject, asText, getJson, Json, mapLimit } from "@/apiJson";
import type { DutyShift } from "@/duty";
import type { DutyProvider, DutySchedule, IntegrationAuth } from "@/integrations";

const API = "https://api.rootly.com";

/** Pages a list follows at most, against a runaway `next_page`. */
const MAX_PAGES = 20;

/**
 * The longest `from`…`to` span `/v1/schedules/{id}/shifts` takes, days: a longer one is
 * refused with HTTP 422 («Datetime range exceeds 1 month»), so a longer range is asked
 * for in windows of this size.
 */
const SHIFTS_WINDOW_DAYS = 30;

/** Shift windows asked for at once — a sync's range is a handful of them. */
const WINDOW_CONCURRENCY = 5;

/** Pages of one list asked for at once, once the first page tells how many there are. */
const PAGE_CONCURRENCY = 3;

async function headers(auth: IntegrationAuth): Promise<Record<string, string>> {
  const token = auth.bearer ? await auth.bearer() : auth.apiKey;
  return { Authorization: `Bearer ${token}`, Accept: "application/vnd.api+json" };
}

/**
 * Every page of a JSON:API list, in order. The first page's `meta.total_pages` lets the
 * rest be asked for at once (`PAGE_CONCURRENCY`); without it the pages are followed one
 * by one through `next_page`. At most `MAX_PAGES`.
 */
async function listPages(
  path: string,
  params: Record<string, string>,
  auth: IntegrationAuth,
): Promise<(Json | undefined)[]> {
  const page = async (number: number): Promise<Json | undefined> => {
    const query = new URLSearchParams({
      ...params,
      "page[number]": String(number),
      "page[size]": "100",
    });
    return asObject(await getJson("Rootly", `${API}${path}?${query}`, await headers(auth)));
  };
  const first = await page(1);
  const meta = asObject(first?.meta);
  const total = meta?.total_pages;
  if (typeof total === "number" && Number.isFinite(total)) {
    const rest = Array.from({ length: Math.min(total, MAX_PAGES) - 1 }, (_, index) => index + 2);
    return [first, ...(await mapLimit(rest, PAGE_CONCURRENCY, page))];
  }
  const pages = [first];
  let next = meta?.next_page;
  while (typeof next === "number" && next > pages.length && pages.length < MAX_PAGES) {
    const body = await page(pages.length + 1);
    pages.push(body);
    next = asObject(body?.meta)?.next_page;
  }
  return pages;
}

/** Rootly's duties: its on-call schedules and their shifts. */
export const rootlyDuties: DutyProvider = {
  /** `GET /v1/schedules`. */
  async listSchedules(auth: IntegrationAuth): Promise<DutySchedule[]> {
    const schedules: DutySchedule[] = [];
    for (const body of await listPages("/v1/schedules", {}, auth)) {
      for (const raw of asArray(body?.data)) {
        const item = asObject(raw);
        const id = asText(item?.id);
        const name = asText(asObject(item?.attributes)?.name);
        if (id && name) schedules.push({ id, name });
      }
    }
    return schedules;
  },

  /**
   * `GET /v1/schedules/{id}/shifts?from&to`, its users in `included`, in windows of
   * `SHIFTS_WINDOW_DAYS` (the API's cap) asked for at once; a shift crossing a window's
   * edge comes in both and is kept once. Shadow shifts are skipped: a shadow is not the one on call;
   * so are the shifts of no rotation (not overrides) — Rootly's filling of a gap with the owner.
   */
  async fetchShifts(
    schedule: string,
    from: Date,
    to: Date,
    auth: IntegrationAuth,
  ): Promise<DutyShift[]> {
    const path = `/v1/schedules/${encodeURIComponent(schedule)}/shifts`;
    const step = SHIFTS_WINDOW_DAYS * 86_400_000;
    const windows: { from: string; to: string }[] = [];
    for (let start = from.getTime(); start < to.getTime(); start += step) {
      const end = Math.min(start + step, to.getTime());
      windows.push({ from: new Date(start).toISOString(), to: new Date(end).toISOString() });
    }
    const pages = await mapLimit(windows, WINDOW_CONCURRENCY, (window) =>
      listPages(path, { ...window, include: "user" }, auth),
    );
    // Read in the windows' order, so the result does not depend on which answered first.
    const shifts: DutyShift[] = [];
    const seen = new Set<string>();
    for (const body of pages.flat()) readShifts(body, shifts, seen);
    return shifts;
  },
};

/**
 * The on-call shifts of one page into `shifts`; one already in `seen` — by its times and
 * person, since a generated shift's id need not hold between requests — is skipped.
 */
function readShifts(body: Json | undefined, shifts: DutyShift[], seen: Set<string>): void {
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
    // A shift of no rotation that is no override is Rootly filling a gap of the schedule
    // (before its rotation starts, say) with the owner: nobody is on call then.
    if (
      "rotation_id" in attributes &&
      attributes.rotation_id === null &&
      attributes.is_override !== true
    )
      continue;
    const userId =
      asText(attributes.user_id) ??
      asText(asObject(asObject(asObject(asObject(raw)?.relationships)?.user)?.data)?.id);
    if (!userId) continue;
    const key = `${start}|${end}|${userId}|${attributes.is_override === true}`;
    if (seen.has(key)) continue;
    seen.add(key);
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
}
