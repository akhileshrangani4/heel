import { z } from "zod";
import {
  encode,
  FilePath,
  type GitHubTool,
  ISSUE,
  Number_,
  Page,
  PerPage,
  PULL,
  pr,
  Ref,
  Repo,
  read,
  State,
  shownIssue,
  shownList,
  tool,
} from "./tool.ts";

function records(result: unknown): Record<string, unknown>[] {
  if (!Array.isArray(result)) return [];
  return result as Record<string, unknown>[];
}

function text(result: unknown): string | null {
  if (typeof result === "string") return result;
  return null;
}

/** GitHub's read tools (`github.read`): pull requests, issues, files and check runs. */
export const READ_TOOLS: Record<string, GitHubTool> = {
  list_pull_requests: tool({
    returns: `{"pull_requests": [${PULL}, ...]}`,
    description: "List pull requests in a repository.",
    args: z.strictObject({ repo: Repo, state: State, page: Page, per_page: PerPage }),
    readOnly: true,
    prepare: async (_box, args) => ({ args, ...read(args.repo) }),
    run: (box, a, signal) =>
      box.client.get(`/repos/${a.repo}/pulls`, signal, {
        state: a.state,
        page: a.page,
        per_page: a.per_page,
      }),
    show: async (_box, result) => ({ pull_requests: shownList(result) }),
  }),

  get_pull_request: tool({
    returns: PULL,
    description: "Read one pull request, with its head commit.",
    args: z.strictObject({ repo: Repo, number: Number_ }),
    readOnly: true,
    prepare: async (_box, args) => ({ args, ...read(args.repo, [pr(args.repo, args.number)]) }),
    run: (box, a, signal) => box.client.get(`/repos/${a.repo}/pulls/${a.number}`, signal),
    show: async (_box, result) => shownIssue(result),
  }),

  list_pull_request_files: tool({
    returns: '{"files": [{"filename", "status", "additions", "deletions", "patch"}, ...]}',
    description: "List the files a pull request changes, with their patches.",
    args: z.strictObject({ repo: Repo, number: Number_, page: Page, per_page: PerPage }),
    readOnly: true,
    prepare: async (_box, args) => ({ args, ...read(args.repo, [pr(args.repo, args.number)]) }),
    run: (box, a, signal) =>
      box.client.get(`/repos/${a.repo}/pulls/${a.number}/files`, signal, {
        page: a.page,
        per_page: a.per_page,
      }),
    show: async (_box, result) => ({
      files: records(result).map((f) => ({
        filename: f["filename"],
        status: f["status"],
        additions: f["additions"],
        deletions: f["deletions"],
        patch: f["patch"] ?? null,
      })),
    }),
  }),

  list_issues: tool({
    returns: `{"issues": [${ISSUE}, ...]} (pull requests left out)`,
    description: "List issues in a repository (pull requests are left out).",
    args: z.strictObject({ repo: Repo, state: State, page: Page, per_page: PerPage }),
    readOnly: true,
    prepare: async (_box, args) => ({ args, ...read(args.repo) }),
    run: (box, a, signal) =>
      box.client.get(`/repos/${a.repo}/issues`, signal, {
        state: a.state,
        page: a.page,
        per_page: a.per_page,
      }),
    show: async (_box, result) => ({
      issues: shownList(records(result).filter((i) => i["pull_request"] === undefined)),
    }),
  }),

  get_issue: tool({
    returns: ISSUE,
    description: "Read one issue.",
    args: z.strictObject({ repo: Repo, number: Number_ }),
    readOnly: true,
    prepare: async (_box, args) => ({ args, ...read(args.repo, [pr(args.repo, args.number)]) }),
    run: (box, a, signal) => box.client.get(`/repos/${a.repo}/issues/${a.number}`, signal),
    show: async (_box, result) => shownIssue(result),
  }),

  get_file_contents: tool({
    returns: '{"content"} (the file as text, or None when it isn\'t text)',
    description: "Read a file from a repository, as text.",
    args: z.strictObject({ repo: Repo, path: FilePath, ref: Ref.optional() }),
    readOnly: true,
    prepare: async (_box, args) => ({ args, ...read(args.repo) }),
    run: (box, a, signal) =>
      box.client.request("GET", `/repos/${a.repo}/contents/${encode(a.path)}`, signal, {
        query: { ref: a.ref },
        accept: "application/vnd.github.raw+json",
      }),
    show: async (_box, result) => ({
      content: text(result),
    }),
  }),

  list_check_runs: tool({
    returns: '{"check_runs": [{"name", "status", "conclusion"}, ...]}',
    description: "List the check runs on a commit, branch or tag.",
    args: z.strictObject({ repo: Repo, ref: Ref, page: Page, per_page: PerPage }),
    readOnly: true,
    prepare: async (_box, args) => ({ args, ...read(args.repo) }),
    run: (box, a, signal) =>
      box.client.get(`/repos/${a.repo}/commits/${encodeURIComponent(a.ref)}/check-runs`, signal, {
        page: a.page,
        per_page: a.per_page,
      }),
    show: async (_box, result) => {
      const runs = (result as { check_runs?: Record<string, unknown>[] }).check_runs ?? [];
      return {
        check_runs: runs.map((r) => ({
          name: r["name"],
          status: r["status"],
          conclusion: r["conclusion"] ?? null,
        })),
      };
    },
  }),
};
