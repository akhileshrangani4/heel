import { z } from "zod";
import { lookupDeny } from "./api.ts";
import { pullMergeRefusal } from "./pull-state.ts";
import {
  encode,
  FilePath,
  type GitHubTool,
  ISSUE,
  Number_,
  PULL,
  passThrough,
  pr,
  Ref,
  Repo,
  shownIssue,
  Text,
  Title,
  tool,
} from "./tool.ts";

/** Its own action, so a rule allowing ordinary merges doesn't reach it. */
function mergeAction(automation: boolean): string {
  if (automation) return "github.workflow.merge";
  return "github.merge";
}

/** A workflow can run on a schedule after heel is revoked (I-70). */
function pushAction(path: string): { action: string; persistence?: boolean } {
  if (isWorkflowPath(path)) return { action: "github.workflow.push", persistence: true };
  return { action: "github.push" };
}

/** GitHub's write tools: issues, comments, pull requests, merges and file commits. */
export const WRITE_TOOLS: Record<string, GitHubTool> = {
  create_issue: tool({
    returns: ISSUE,
    description: "Open an issue.",
    args: z.strictObject({
      repo: Repo,
      title: Title,
      body: Text.optional(),
      labels: z.array(z.string().max(50)).max(20).optional(),
    }),
    readOnly: false,
    prepare: async (_box, args) => ({ args, repo: args.repo, action: "github.issue.create" }),
    run: (box, a, signal) =>
      box.client.request("POST", `/repos/${a.repo}/issues`, signal, {
        body: { title: a.title, body: a.body, labels: a.labels },
      }),
    show: async (_box, result) => shownIssue(result),
  }),

  update_issue: tool({
    returns: ISSUE,
    description: "Change an issue's title, body, state or labels.",
    args: z.strictObject({
      repo: Repo,
      number: Number_,
      title: Title.optional(),
      body: Text.optional(),
      state: z.enum(["open", "closed"]).optional(),
      labels: z.array(z.string().max(50)).max(20).optional(),
    }),
    readOnly: false,
    prepare: async (_box, args) => ({
      args,
      repo: args.repo,
      action: "github.issue.update",
      targets: [pr(args.repo, args.number)],
    }),
    run: (box, { repo, number, ...change }, signal) =>
      box.client.request("PATCH", `/repos/${repo}/issues/${number}`, signal, { body: change }),
    show: async (_box, result) => shownIssue(result),
  }),

  add_comment: tool({
    returns: '{"id", "url"}',
    description: "Comment on an issue or a pull request.",
    args: z.strictObject({ repo: Repo, number: Number_, body: Text.min(1) }),
    readOnly: false,
    prepare: async (_box, args) => ({
      args,
      repo: args.repo,
      action: "github.comment",
      targets: [pr(args.repo, args.number)],
    }),
    run: (box, a, signal) =>
      box.client.request("POST", `/repos/${a.repo}/issues/${a.number}/comments`, signal, {
        body: { body: a.body },
      }),
    show: async (_box, result) => ({
      id: (result as { id?: unknown }).id ?? null,
      url: (result as { html_url?: unknown }).html_url ?? null,
    }),
  }),

  create_pull_request: tool({
    returns: PULL,
    description: "Open a pull request from a branch.",
    args: z.strictObject({
      repo: Repo,
      title: Title,
      head: Ref,
      base: Ref,
      body: Text.optional(),
      draft: z.boolean().default(false),
    }),
    readOnly: false,
    prepare: async (_box, args) => ({ args, repo: args.repo, action: "github.pr.create" }),
    run: (box, { repo, ...pull }, signal) =>
      box.client.request("POST", `/repos/${repo}/pulls`, signal, { body: pull }),
    show: async (_box, result) => shownIssue(result),
  }),

  update_pull_request: tool({
    returns: PULL,
    description: "Change a pull request's title, body, state or base branch.",
    args: z.strictObject({
      repo: Repo,
      number: Number_,
      title: Title.optional(),
      body: Text.optional(),
      state: z.enum(["open", "closed"]).optional(),
      base: Ref.optional(),
    }),
    readOnly: false,
    prepare: async (_box, args) => ({
      args,
      repo: args.repo,
      action: "github.pr.update",
      targets: [pr(args.repo, args.number)],
    }),
    run: (box, { repo, number, ...change }, signal) =>
      box.client.request("PATCH", `/repos/${repo}/pulls/${number}`, signal, { body: change }),
    show: async (_box, result) => shownIssue(result),
  }),

  merge_pull_request: tool({
    returns: 'GitHub\'s answer: {"sha", "merged", "message"}',
    description:
      "Merge a pull request at the head commit heel checked. If the head moves first, GitHub refuses the merge.",
    args: z.strictObject({
      repo: Repo,
      number: Number_,
      method: z.enum(["merge", "squash", "rebase"]).default("merge"),
      commit_title: z.string().max(256).optional(),
      commit_message: Text.optional(),
      /** The head the caller expects (GitHub's own `sha`); refused unless it is the head. */
      expected_sha: z
        .string()
        .regex(/^[0-9a-f]{40}$/)
        .optional(),
    }),
    readOnly: false,
    prepare: async (box, args, _hiding, signal) => {
      const read = await box.api.pullHead(args.repo, args.number, signal);
      if (!read.ok) return { deny: lookupDeny(read) };
      const head = read.pull;
      const expected = { sha: args.expected_sha, named: "expected_sha" };
      const refused = pullMergeRefusal(head, args.number, expected);
      if (refused !== null) return { deny: refused.reason, detail: refused.detail };
      // Merging lands its files on the base branch: a workflow among them is persistence (I-70).
      const files = await box.api.pullFiles(args.repo, args.number, signal);
      if (!files.ok) return { deny: lookupDeny(files) };
      const automation = files.files.some(isWorkflowPath);
      return {
        args: { ...args, sha: head.sha, base: head.base },
        repo: args.repo,
        action: mergeAction(automation),
        targets: [pr(args.repo, args.number)],
        ...(automation && { persistence: true }),
      };
    },
    run: (box, a, signal) =>
      box.client.request("PUT", `/repos/${a.repo}/pulls/${a.number}/merge`, signal, {
        body: {
          sha: a.sha,
          merge_method: a.method,
          commit_title: a.commit_title,
          commit_message: a.commit_message,
        },
      }),
    show: passThrough,
  }),

  put_file: tool({
    returns: '{"commit"} (the new commit\'s sha)',
    description:
      "Create or replace a file on a branch, as one commit. `content` is the file's text; `sha` is the blob being replaced, when there is one.",
    args: z.strictObject({
      repo: Repo,
      path: FilePath,
      content: z.string().max(10 * 1024 * 1024),
      message: z.string().min(1).max(4_096),
      branch: Ref,
      sha: z
        .string()
        .regex(/^[0-9a-f]{40}$/)
        .optional(),
    }),
    readOnly: false,
    prepare: async (_box, args) => ({
      args,
      repo: args.repo,
      ...pushAction(args.path),
    }),
    run: (box, a, signal) =>
      box.client.request("PUT", `/repos/${a.repo}/contents/${encode(a.path)}`, signal, {
        body: {
          message: a.message,
          content: Buffer.from(a.content, "utf8").toString("base64"),
          branch: a.branch,
          ...(a.sha !== undefined && { sha: a.sha }),
        },
      }),
    show: async (_box, result) => ({
      commit: (result as { commit?: { sha?: unknown } }).commit?.sha ?? null,
    }),
  }),
};

/**
 * A path that becomes automation when it lands: workflows, and the composite
 * actions workflows run. Compared the way GitHub resolves it (ignoring case).
 */
export function isWorkflowPath(path: string): boolean {
  const p = path.toLowerCase();
  return p.startsWith(".github/workflows/") || p.startsWith(".github/actions/");
}

/** `github.merge`, or a merge that lands automation (`github.workflow.merge`). */
export function isMergeAction(action: string | undefined): boolean {
  return action === "github.merge" || action === "github.workflow.merge";
}
