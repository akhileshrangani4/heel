import type { Tool } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Definition } from "../../gateway/pipeline/ports.ts";
import type { AccountRecord } from "../../store/directory.ts";
import { type ApiDeps, accountToken } from "../api-deps.ts";
import { githubRest } from "../http/github-rest.ts";
import { listedTools, toolTableDefinition } from "../tool-table.ts";
import { GitHubApi } from "./api.ts";
import { GITHUB_API, GitHubClient } from "./client.ts";
import { READ_TOOLS } from "./reads.ts";
import { type Box, type GitHubTool, passThrough, tool } from "./tool.ts";
import { isMergeAction, WRITE_TOOLS } from "./writes.ts";

/**
 * The GitHub definition: heel's
 * own tools on GitHub's REST API, with the account's token. Each tool is
 * one row in `reads.ts` or `writes.ts`, plus `github_api` below.
 *
 * - `repo` is always set, lower-cased, so a rule on `acme/web` meets
 *   `Acme/Web`.
 * - Reads are `github.read`. Writes are `github.comment`,
 *   `github.issue.create`, `github.issue.update`, `github.pr.create`,
 *   `github.pr.update`, `github.push` and `github.merge`.
 * - `merge_pull_request` reads the head commit before rules run and merges
 *   with `sha` set to it, so GitHub refuses the merge if the head moved;
 *   `checks: passing` is read on that same commit. There is no tool for
 *   auto-merge or bypassing rules.
 * - A file write under `.github/workflows/` or `.github/actions/` is its
 *   own action, `github.workflow.push`, and persistence (I-70): a workflow
 *   can run on a schedule after heel is revoked, so a rule allowing
 *   `github.push` doesn't reach it. A merge whose files include one is
 *   `github.workflow.merge`, for the same reason. heel offers no tool
 *   for webhooks, deploy keys, collaborators, or Actions secrets and
 *   variables.
 */

const TOOLS: Record<string, GitHubTool> = { ...READ_TOOLS, ...WRITE_TOOLS };

/**
 * `github.api`: a REST call heel has no mapping
 * for, sent to api.github.com as it is. heel can't tell what it does, so it
 * has no `kind` or `repo`, and it is persistence: only a rule naming
 * `github.api` (or the tool `github_api`) literally lets it through; a broad
 * allow never does (I-70). It isn't listed over MCP.
 *
 * - The path must be canonical (no `%`, no empty, `.` or `..` segment) and
 *   reach GitHub unchanged, so what rules see in `args.path` is what runs.
 * - Anything a mapped route covers (merges, contents, issues, pull requests,
 *   check runs, in any spelling heel can recognize), `/repositories/...` and
 *   GraphQL are refused: those have their own actions and checks, and
 *   `github.api` must never be a way around them.
 */
const github_api = tool({
  description: "A raw GitHub REST call.",
  returns: "GitHub's answer as it came",
  args: z.strictObject({
    method: z.enum(["GET", "POST", "PATCH", "PUT", "DELETE"]),
    path: z.string().regex(/^\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]{0,2000}$/, "expected an API path"),
    query: z.record(z.string(), z.string()).default({}),
    body: z.unknown().optional(),
  }),
  readOnly: false,
  prepare: async (_box, args) => {
    if (rawPathProblem(args.method, args.path, args.query, args.body)) {
      return { deny: "unsupported" };
    }
    return { args, action: "github.api", persistence: true };
  },
  run: (box, a, signal) =>
    box.client.request(a.method, a.path, signal, {
      query: a.query,
      ...(a.body !== undefined && { body: a.body }),
    }),
  show: passThrough,
});

export const GITHUB_TOOLS: readonly Tool[] = listedTools(TOOLS);

/** Every tool heel runs, including `api`, which only the REST proxy uses. */
const ALL_TOOLS: Record<string, GitHubTool> = { ...TOOLS, github_api };

/** Paths a mapped tool or another action covers, in spellings the REST map may not recognize. */
const COVERED = [
  /^\/graphql(\/|$)/i,
  /^\/repositories\//i,
  /^\/repos\/[^/]+\/[^/]+\/(pulls|issues|contents|commits|merges|git)(\/|$)/i,
];

/** Whether a raw call can't be sent as `github.api`: not canonical, or covered elsewhere. */
function rawPathProblem(
  method: string,
  path: string,
  query: Record<string, string>,
  body: unknown,
): boolean {
  if (path.includes("%") || path.includes("\\")) return true;
  const segments = path.split("/").slice(1);
  if (segments.some((s) => s === "" || s === "." || s === "..")) return true;
  if (new URL(path, GITHUB_API).pathname !== path) return true;
  if (COVERED.some((pattern) => pattern.test(path))) return true;
  // A path the REST map would turn into a native tool is never raw.
  return (
    githubRest({ method, path, query, ...(body !== undefined && { json: body }) })?.tool !==
    "github_api"
  );
}

export function githubDefinition(account: AccountRecord, deps: ApiDeps): Definition {
  const token = () => accountToken(deps, account);
  const box: Box = {
    client: new GitHubClient(deps.fetch, token),
    api: new GitHubApi(token, deps.fetch),
  };
  return toolTableDefinition({
    tools: ALL_TOOLS,
    listed: GITHUB_TOOLS,
    box,
    stateCheck: async (check, b, call, signal) => {
      if (check !== "checks" || !isMergeAction(call.action) || call.repo === undefined) {
        return "fail";
      }
      const { sha, base } = call.args as { sha?: unknown; base?: unknown };
      if (typeof sha !== "string" || typeof base !== "string") return "fail";
      const checks = await b.api.checksPass(call.repo, sha, base, signal);
      // The pipeline reads a throw as unavailable, which denies; a failed lookup is never "fail".
      if (!checks.ok) throw new Error(checks.message, { cause: checks.cause });
      if (checks.passing) return "pass";
      return "fail";
    },
  });
}
