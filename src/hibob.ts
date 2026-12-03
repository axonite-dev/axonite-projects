import { asArray, asObject, asText, Json, mapLimit } from "@/apiJson";
import type {
  AbsencesProvider,
  DayOuts,
  EmployeeMatch,
  IntegrationAuth,
  TimeOffRequest,
} from "@/integrations";
import { McpSession } from "@/mcpClient";

/**
 * HiBob through its MCP server — the only door for a person who cannot make a service
 * user: the sign-in (`mcp.hibob.com`'s own OAuth) gives a token for the MCP server
 * alone, which HiBob's REST API refuses, so the data is read by calling the server's
 * tools. Calls run with the signed-in person's own HiBob permissions. The tools' answers
 * are JSON in a text block, written for an agent rather than a program: everything is
 * read defensively.
 */

export const HIBOB_MCP_URL = "https://mcp.hibob.com/mcp/public";

/**
 * Employees whose time off is asked for at once: each call is slow on HiBob's side
 * (seconds), the server allows ~50 calls a window, and a 429 waits for its reset.
 */
const TIME_OFF_CONCURRENCY = 8;

function session(auth: IntegrationAuth): McpSession {
  const token = auth.bearer;
  if (!token) throw new Error("HiBob: вход не выполнен");
  return new McpSession("HiBob", HIBOB_MCP_URL, token);
}

/** Every object in `value` (arrays and objects walked through), the outer ones first. */
function objectsIn(value: unknown, depth = 0): Json[] {
  if (depth > 5) return [];
  if (Array.isArray(value)) return value.flatMap((item) => objectsIn(item, depth + 1));
  const object = asObject(value);
  if (!object) return [];
  return [object, ...Object.values(object).flatMap((item) => objectsIn(item, depth + 1))];
}

/** An employee's field, whether the tool nests it (`root.email`), flattens it or keys it by path. */
function field(employee: Json, name: string): string | undefined {
  return (
    asText(employee[name]) ??
    asText(asObject(employee.root)?.[name]) ??
    asText(employee[`/root/${name}`]) ??
    asText(employee[`root.${name}`])
  );
}

/** The employees in a tool's answer: objects with an id and a name or an email. */
function employeesIn(value: unknown): EmployeeMatch[] {
  const found = new Map<string, EmployeeMatch>();
  for (const object of objectsIn(value)) {
    const id = field(object, "id");
    const email = field(object, "email")?.toLowerCase();
    const displayName = field(object, "displayName") ?? field(object, "fullName");
    if (!id || (!email && !displayName) || found.has(id)) continue;
    found.set(id, { id, email, displayName });
  }
  return [...found.values()];
}

/** A name as compared: lower case, `ё` as `е`, the words sorted — word order ignored. */
function nameKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/ё/g, "е")
    .split(/\s+/)
    .filter((word) => word.length > 0)
    .sort()
    .join(" ");
}

/** A time-off request of the tool's answer, `null` when it has no id or dates. */
function readRequest(raw: Json, employeeId: string): TimeOffRequest | null {
  const id = asText(raw.id);
  const range = asObject(raw.dateRange);
  const start = asText(raw.startDate) ?? asText(range?.startDate);
  const end = asText(raw.endDate) ?? asText(range?.endDate);
  if (!id || !start || !end) return null;
  return {
    id,
    employeeId: asText(raw.employeeId) ?? employeeId,
    start: start.slice(0, 10),
    end: end.slice(0, 10),
    status: (asText(raw.status) ?? "").toLowerCase(),
    policyType: asText(raw.policyType),
    policy:
      asText(raw.policyTypeDisplayName) ??
      asText(raw.policyType) ??
      asText(raw.category) ??
      "Отсутствие",
    startPortion: asText(raw.startDatePortion) ?? asText(range?.startPortion),
    endPortion: asText(raw.endDatePortion) ?? asText(range?.endPortion),
  };
}

export const hibobAbsences: AbsencesProvider = {
  /** `commons_getCurrentUserEssentials` — the signed-in person's name, the check of the sign-in. */
  async whoAmI(auth: IntegrationAuth): Promise<string> {
    const me = asObject(await session(auth).callTool("commons_getCurrentUserEssentials", {}));
    return (
      asText(me?.displayName) ??
      ([asText(me?.firstName), asText(me?.surname)].filter(Boolean).join(" ") || "HiBob")
    );
  },

  /**
   * `commons_searchEmployees` by `/root/email` (every address in one call; a refused
   * search finds nobody), then — for the persons it did not find — `commons_fuzzySearchEmployees` by name, taking only a
   * match of the same name (word order and case ignored) that is the only one.
   */
  async findEmployees(auth, persons) {
    const mcp = session(auth);
    const found = new Map<string, EmployeeMatch>();
    const emails = persons.flatMap((person) => (person.email ? [person.email] : []));
    if (emails.length > 0) {
      let answer: unknown;
      try {
        answer = await mcp.callTool("commons_searchEmployees", {
          filter: [{ fieldPath: "/root/email", operator: "equals", values: emails }],
          fieldsPaths: ["/root/id", "/root/email", "/root/displayName"],
        });
      } catch (error) {
        // The tools are an agent's and may change: a refused search leaves the names to try.
        console.warn("Axonite Projects: поиск сотрудников HiBob по email", error);
      }
      const byEmail = new Map<string, EmployeeMatch>();
      for (const employee of employeesIn(answer)) {
        if (employee.email) byEmail.set(employee.email, employee);
      }
      for (const person of persons) {
        const match = person.email ? byEmail.get(person.email) : undefined;
        if (match) found.set(person.key, match);
      }
    }
    const rest = persons.filter((person) => !found.has(person.key));
    if (rest.length > 0) {
      const answer = asObject(
        await mcp.callTool("commons_fuzzySearchEmployees", {
          names: rest.map((person) => person.name),
          lifecycleStage: "employed",
        }),
      );
      for (const person of rest) {
        const key = nameKey(person.name);
        // The answer is per name; where it is not keyed by the name, every match is searched.
        const own = answer?.[person.name] ?? asObject(answer?.results)?.[person.name] ?? answer;
        const same = employeesIn(own).filter(
          (employee) => employee.displayName && nameKey(employee.displayName) === key,
        );
        if (same.length === 1) found.set(person.key, same[0]);
      }
    }
    return found;
  },

  /** `time-off_getTimeoffRequests` per employee over `[from, to]`, every status. */
  async fetchTimeOff(auth, employeeIds, from, to, onEmployee) {
    const mcp = session(auth);
    const requests = new Map<string, TimeOffRequest[]>();
    const forbidden = new Set<string>();
    const errors = new Map<string, string>();
    await mapLimit(employeeIds, TIME_OFF_CONCURRENCY, async (employeeId) => {
      try {
        const answer = await mcp.callTool("time-off_getTimeoffRequests", { employeeId, from, to });
        const list = asArray(asObject(answer)?.requests ?? answer);
        requests.set(
          employeeId,
          list.flatMap((raw) => {
            const object = asObject(raw);
            const request = object ? readRequest(object, employeeId) : null;
            return request ? [request] : [];
          }),
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // «Tool execution failed (HTTP 403): Forbidden» — the account may not see this
        // person's time off (HiBob's «Manage» permission): a fact, not a failure.
        if (/\b403\b|forbidden/i.test(message)) forbidden.add(employeeId);
        else errors.set(employeeId, message);
      } finally {
        onEmployee?.(employeeId, forbidden.has(employeeId));
      }
    });
    return { requests, forbidden, errors };
  },

  /**
   * `time-off_whoIsOutAI` per day — HiBob's «Outs» permission, which lets an employee
   * see who is away where the requests themselves are refused. Its `events` are the
   * company calendars' days off of every employee (`isHoliday`, a `dateRange`), each on
   * the calendar of the employee's site.
   */
  async fetchOuts(auth, days) {
    const mcp = session(auth);
    const outs = new Map<string, DayOuts>();
    await mapLimit(days, TIME_OFF_CONCURRENCY, async (day) => {
      try {
        const answer = asObject(await mcp.callTool("time-off_whoIsOutAI", { today: day }));
        const holidays = asArray(answer?.events).flatMap((raw) => {
          const item = asObject(raw);
          const employeeId = asText(item?.employeeId);
          if (!item || !employeeId || item.isHoliday === false) return [];
          const range = asObject(item.dateRange);
          const start = (asText(range?.startDate) ?? day).slice(0, 10);
          const end = (asText(range?.endDate) ?? start).slice(0, 10);
          return [{ employeeId, name: asText(item.name) ?? "Праздник", start, end }];
        });
        const requests = asArray(answer?.requests).flatMap((raw) => {
          const item = asObject(raw);
          const employeeId = asText(item?.employeeId);
          if (!item || !employeeId) return [];
          const policyType = asText(item.policyTypeReservedName) ?? asText(item.policyType);
          return [
            {
              employeeId,
              policyType,
              policy: asText(item.policyTypeDisplayName) ?? policyType ?? "Отсутствие",
            },
          ];
        });
        outs.set(day, { requests, holidays });
      } catch (error) {
        console.warn(`Axonite Projects: кто отсутствует ${day} в HiBob`, error);
      }
    });
    return outs;
  },
};
