import type { RestCall, RestRequest } from "./rest.ts";
import { paging, singleQuery } from "./rest-query.ts";

/** A JSON object body with only the given keys, or null. */
function bodyWith(json: unknown, allowed: readonly string[]): Record<string, unknown> | null {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return null;
  if (Object.keys(json).every((k) => allowed.includes(k))) return json as Record<string, unknown>;
  return null;
}

function mergeBody(json: unknown): Record<string, unknown> | null {
  if (json === undefined) return {};
  return bodyWith(json, ["merge_method", "commit_title", "commit_message", "sha"]);
}

const REPO = "/repos/([A-Za-z0-9_.-]{1,100})/([A-Za-z0-9_.-]{1,100})";
const N = "([1-9][0-9]{0,9})";
const without = <T extends Record<string, unknown>>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

interface GitHubRoute {
  method: string;
  path: RegExp;
  query: readonly string[];
  /** Null refuses the request: the route matched, but not in a form heel's tool takes. */
  build(m: RegExpExecArray, q: Record<string, string>, json: unknown): RestCall | null;
}

const repo = (m: RegExpExecArray) => `${m[1]}/${m[2]}`;
const listing =
  (tool: string, withState: boolean) =>
  (m: RegExpExecArray, q: Record<string, string>): RestCall | null => {
    const page = paging(q);
    if (page === null) return null;
    return {
      tool,
      args: without({ repo: repo(m), ...page, ...(withState && { state: q["state"] }) }),
    };
  };

const GITHUB_ROUTES: readonly GitHubRoute[] = [
  {
    method: "GET",
    path: new RegExp(`^${REPO}/pulls$`),
    query: ["state", "page", "per_page"],
    build: listing("list_pull_requests", true),
  },
  {
    method: "POST",
    path: new RegExp(`^${REPO}/pulls$`),
    query: [],
    build: (m, _q, json) => {
      const b = bodyWith(json, ["title", "head", "base", "body", "draft"]);
      if (b === null) return null;
      return { tool: "create_pull_request", args: { repo: repo(m), ...b } };
    },
  },
  {
    method: "GET",
    path: new RegExp(`^${REPO}/pulls/${N}$`),
    query: [],
    build: (m) => ({ tool: "get_pull_request", args: { repo: repo(m), number: Number(m[3]) } }),
  },
  {
    method: "PATCH",
    path: new RegExp(`^${REPO}/pulls/${N}$`),
    query: [],
    build: (m, _q, json) => {
      const b = bodyWith(json, ["title", "body", "state", "base"]);
      if (b === null) return null;
      return { tool: "update_pull_request", args: { repo: repo(m), number: Number(m[3]), ...b } };
    },
  },
  {
    method: "GET",
    path: new RegExp(`^${REPO}/pulls/${N}/files$`),
    query: ["page", "per_page"],
    build: (m, q) => {
      const page = paging(q);
      if (page === null) return null;
      return {
        tool: "list_pull_request_files",
        args: { repo: repo(m), number: Number(m[3]), ...page },
      };
    },
  },
  {
    method: "PUT",
    path: new RegExp(`^${REPO}/pulls/${N}/merge$`),
    query: [],
    build: (m, _q, json) => {
      const b = mergeBody(json);
      if (b === null) return null;
      return {
        tool: "merge_pull_request",
        args: without({
          repo: repo(m),
          number: Number(m[3]),
          method: b["merge_method"],
          commit_title: b["commit_title"],
          commit_message: b["commit_message"],
          expected_sha: b["sha"],
        }),
      };
    },
  },
  {
    method: "GET",
    path: new RegExp(`^${REPO}/issues$`),
    query: ["state", "page", "per_page"],
    build: listing("list_issues", true),
  },
  {
    method: "POST",
    path: new RegExp(`^${REPO}/issues$`),
    query: [],
    build: (m, _q, json) => {
      const b = bodyWith(json, ["title", "body", "labels"]);
      if (b === null) return null;
      return { tool: "create_issue", args: { repo: repo(m), ...b } };
    },
  },
  {
    method: "GET",
    path: new RegExp(`^${REPO}/issues/${N}$`),
    query: [],
    build: (m) => ({ tool: "get_issue", args: { repo: repo(m), number: Number(m[3]) } }),
  },
  {
    method: "PATCH",
    path: new RegExp(`^${REPO}/issues/${N}$`),
    query: [],
    build: (m, _q, json) => {
      const b = bodyWith(json, ["title", "body", "state", "labels"]);
      if (b === null) return null;
      return { tool: "update_issue", args: { repo: repo(m), number: Number(m[3]), ...b } };
    },
  },
  {
    method: "POST",
    path: new RegExp(`^${REPO}/issues/${N}/comments$`),
    query: [],
    build: (m, _q, json) => {
      const b = bodyWith(json, ["body"]);
      if (b === null) return null;
      return { tool: "add_comment", args: { repo: repo(m), number: Number(m[3]), ...b } };
    },
  },
  {
    method: "GET",
    path: new RegExp(`^${REPO}/contents/(.+)$`),
    query: ["ref"],
    build: (m, q) => ({
      tool: "get_file_contents",
      args: without({ repo: repo(m), path: m[3], ref: q["ref"] }),
    }),
  },
  {
    method: "PUT",
    path: new RegExp(`^${REPO}/contents/(.+)$`),
    query: [],
    build: (m, _q, json) => {
      const b = bodyWith(json, ["message", "content", "branch", "sha"]);
      if (
        b === null ||
        typeof b["content"] !== "string" ||
        !/^[A-Za-z0-9+/\n]*={0,2}\n?$/.test(b["content"])
      ) {
        return null;
      }
      let content: string;
      try {
        content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          Buffer.from(b["content"], "base64"),
        );
      } catch {
        return null;
      }
      return {
        tool: "put_file",
        args: without({
          repo: repo(m),
          path: m[3],
          content,
          message: b["message"],
          branch: b["branch"],
          sha: b["sha"],
        }),
      };
    },
  },
  {
    method: "GET",
    path: new RegExp(`^${REPO}/commits/([^/]+)/check-runs$`),
    query: ["page", "per_page"],
    build: (m, q) => {
      const page = paging(q);
      if (page === null) return null;
      return { tool: "list_check_runs", args: { repo: repo(m), ref: m[3], ...page } };
    },
  },
];

/**
 * GitHub's REST API. A mapped route becomes heel's own tool; a route that
 * matches but carries something the tool doesn't take is refused. Anything
 * else is `github.api`: sent as it is, and let through only by a rule that
 * names `github.api`.
 */
export function githubRest(request: RestRequest): RestCall | null {
  const q = singleQuery(request.query);
  if (q === null) return null;
  for (const route of GITHUB_ROUTES) {
    if (route.method !== request.method) continue;
    const m = route.path.exec(request.path);
    if (m === null) continue;
    if (!Object.keys(q).every((k) => route.query.includes(k))) return null;
    return route.build(m, q, request.json);
  }
  if (!["GET", "POST", "PATCH", "PUT", "DELETE"].includes(request.method)) return null;
  return {
    tool: "github_api",
    args: {
      method: request.method,
      path: request.path,
      query: q,
      ...(request.json !== undefined && { body: request.json }),
    },
  };
}
