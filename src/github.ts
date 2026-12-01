import { asArray, asObject, asText, postJson, type Json } from "@/apiJson";
import type { IntegrationAuth, ReviewsProvider } from "@/integrations";
import {
  reviewOf,
  type PullRequestReview,
  type ReviewAction,
  type ReviewFacts,
} from "@/pullRequests";

/**
 * GitHub's `reviews` capability: whose move it is on the open pull requests of the
 * tasks — read in batches through the GraphQL API with a personal access token.
 * Imports only `apiJson.ts` and `pullRequests.ts`: it is evaluated inside the
 * `settings.ts` → `integrations.ts` cycle.
 */

const GRAPHQL_URL = "https://api.github.com/graphql";

/** How many pull requests one GraphQL query asks for. */
const REVIEW_BATCH = 20;

/** A pull request's place on github.com, parsed from its link. */
interface PullRef {
  owner: string;
  repo: string;
  number: number;
}

/** `https://github.com/<owner>/<repo>/pull/<n>` as its parts; else `undefined`. */
export function githubPullOf(url: string): PullRef | undefined {
  const match = /^https?:\/\/(?:www\.)?github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:[/?#]|$)/i.exec(
    url.trim(),
  );
  if (!match) return undefined;
  return { owner: match[1], repo: match[2], number: Number(match[3]) };
}

const ACTOR = "author { login __typename }";

const FRAGMENT = `fragment R on PullRequest {
  state isDraft createdAt reviewDecision ${ACTOR}
  reviewRequests(first: 20) { nodes { requestedReviewer { __typename ... on User { login } } } }
  reviews(last: 50) { nodes { state submittedAt ${ACTOR} } }
  reviewThreads(last: 50) { nodes { isResolved isOutdated comments(last: 1) { nodes { createdAt ${ACTOR} } } } }
  comments(last: 20) { nodes { createdAt ${ACTOR} } }
  commits(last: 1) { nodes { commit { committedDate } } }
  timelineItems(last: 5, itemTypes: [HEAD_REF_FORCE_PUSHED_EVENT]) { nodes { ... on HeadRefForcePushedEvent { createdAt } } }
}`;

function headers(auth: IntegrationAuth): Record<string, string> {
  return { Authorization: `bearer ${auth.apiKey}`, "User-Agent": "axonite-projects" };
}

/**
 * A GraphQL answer's `data` and its errors by the alias they concern (the first element
 * of each error's `path`; `""` for one of no path); the first error thrown when there is
 * no data at all.
 */
async function graphql(
  auth: IntegrationAuth,
  query: string,
): Promise<{ data: Json; errors: Map<string, string> }> {
  const body = asObject(await postJson("GitHub", GRAPHQL_URL, headers(auth), { query }));
  const data = asObject(body?.data);
  const errors = new Map<string, string>();
  for (const raw of asArray(body?.errors)) {
    const error = asObject(raw);
    const message = asText(error?.message);
    const alias = asText(asArray(error?.path)[0]) ?? "";
    if (message && !errors.has(alias)) errors.set(alias, message);
  }
  if (!data) throw new Error(`GitHub: ${[...errors.values()][0] ?? "пустой ответ"}`);
  return { data, errors };
}

/** An actor's login, unless it is a bot (`__typename: Bot`, `…[bot]`). */
function humanLogin(node: Json | undefined): string | undefined {
  const author = asObject(node?.author);
  const login = asText(author?.login);
  if (!login || author?.__typename === "Bot" || login.endsWith("[bot]")) return undefined;
  return login;
}

function time(value: unknown): number | undefined {
  const at = Date.parse(asText(value) ?? "");
  return Number.isFinite(at) ? at : undefined;
}

function nodes(value: unknown): Json[] {
  return asArray(asObject(value)?.nodes).flatMap((node): Json[] => {
    const object = asObject(node);
    return object ? [object] : [];
  });
}

/** A human action with its time, from a node with an `author` and the time in `field`. */
function action(node: Json, field: string): ReviewAction | undefined {
  const by = humanLogin(node);
  const at = time(node[field]);
  return by === undefined || at === undefined ? undefined : { by, at };
}

const REVIEW_STATES: Record<string, "approved" | "changes" | "commented"> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes",
  COMMENTED: "commented",
};

const DECISIONS: Record<string, ReviewFacts["decision"]> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes",
  REVIEW_REQUIRED: "required",
};

/** The review's facts of an open, ready pull request; `null` for a draft or a closed one. */
function factsOf(pr: Json): ReviewFacts | null {
  if (pr.state !== "OPEN" || pr.isDraft === true) return null;
  const author = asText(asObject(pr.author)?.login) ?? "";
  const reviews: ReviewFacts["reviews"] = [];
  for (const node of nodes(pr.reviews)) {
    const state = REVIEW_STATES[asText(node.state) ?? ""];
    const at = action(node, "submittedAt");
    if (state && at) reviews.push({ ...at, state });
  }
  const threads = nodes(pr.reviewThreads).map((node) => {
    const last = nodes(node.comments)[0];
    return {
      resolved: node.isResolved === true,
      outdated: node.isOutdated === true,
      last: last ? action(last, "createdAt") : undefined,
    };
  });
  const pushes = [
    ...nodes(pr.commits).map((node) => time(asObject(node.commit)?.committedDate)),
    ...nodes(pr.timelineItems).map((node) => time(node.createdAt)),
  ].filter((at): at is number => at !== undefined);
  return {
    author,
    created: time(pr.createdAt) ?? Date.now(),
    decision: DECISIONS[asText(pr.reviewDecision) ?? ""],
    reviews,
    threads,
    comments: nodes(pr.comments).flatMap((node) => action(node, "createdAt") ?? []),
    pushes,
    requested: nodes(pr.reviewRequests).flatMap(
      (node) => asText(asObject(node.requestedReviewer)?.login) ?? [],
    ),
  };
}

/** `YYYY-MM-DDTHH:mm:ss`, local — as the notes keep times. */
function localTime(at: number): string {
  const date = new Date(at);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

export const githubReviews: ReviewsProvider = {
  owns(url: string): boolean {
    return githubPullOf(url) !== undefined;
  },

  async whoAmI(auth: IntegrationAuth): Promise<string> {
    const { data } = await graphql(auth, "query { viewer { login } }");
    return asText(asObject(data.viewer)?.login) ?? "?";
  },

  async fetchReviews(
    auth: IntegrationAuth,
    urls: readonly string[],
  ): Promise<{ reviews: Map<string, PullRequestReview | null>; errors: Map<string, string> }> {
    const reviews = new Map<string, PullRequestReview | null>();
    const errors = new Map<string, string>();
    const refs = urls.flatMap((url) => {
      const ref = githubPullOf(url);
      return ref ? [{ url, ref }] : [];
    });
    for (let start = 0; start < refs.length; start += REVIEW_BATCH) {
      const batch = refs.slice(start, start + REVIEW_BATCH);
      const query =
        "query {\n" +
        batch
          .map(
            ({ ref }, index) =>
              `p${index}: repository(owner: ${JSON.stringify(ref.owner)}, name: ${JSON.stringify(ref.repo)}) ` +
              `{ pullRequest(number: ${ref.number}) { ...R } }`,
          )
          .join("\n") +
        `\n}\n${FRAGMENT}`;
      const answer = await graphql(auth, query);
      batch.forEach(({ url }, index) => {
        const pr = asObject(asObject(answer.data[`p${index}`])?.pullRequest);
        if (!pr) {
          // Unreadable (no access, gone): the note keeps what it has, the reason is told.
          const error = answer.errors.get(`p${index}`) ?? answer.errors.get("");
          errors.set(url, `GitHub: ${error ?? "PR не найден или нет доступа"}`);
          return;
        }
        const facts = factsOf(pr);
        reviews.set(url, facts ? reviewOf(facts, localTime) : null);
      });
    }
    return { reviews, errors };
  },
};
