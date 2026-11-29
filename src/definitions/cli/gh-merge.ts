import type { Call, CliFields } from "../../core/call.ts";
import type { HardDenyReason } from "../../gateway/pipeline/ports.ts";
import { GitHubApi } from "../github/api.ts";
import { isWorkflowPath } from "../github/writes.ts";
import type { FetchFn } from "../sign-in.ts";
import { NotFoundError } from "../tool-table.ts";
import { GH_MERGE_BYPASS_FLAGS } from "./gh-actions.ts";
import type { normalizeCliArgv } from "./index.ts";

/**
 * `gh pr merge`, pinned: heel reads the pull request's head commit and adds
 * `--match-head-commit <sha>`, so GitHub refuses the merge if the head moves
 * after the decision. `checks: passing` is read on that same commit, and
 * fails when `--admin` or `--auto` would skip checks.
 */

/** `gh pr merge`, pinned to the pull request's current head. */
export async function pinMerge(
  normalized: ReturnType<typeof normalizeCliArgv>,
  argv: readonly string[],
  credential: () => Promise<string>,
  fetch: FetchFn,
  signal: AbortSignal,
): Promise<
  | {
      ok: true;
      cli: CliFields;
      argv: string[];
      targets: string[];
      base: string;
      persistence: boolean;
    }
  | { ok: false; reason: HardDenyReason }
> {
  const { pull, repo } = normalized;
  if (pull === undefined || repo === undefined || normalized.dashDash === true) {
    return { ok: false, reason: "unsupported" };
  }
  let sha: string;
  let base: string;
  let persistence: boolean;
  try {
    const api = new GitHubApi(credential, fetch);
    const head = await api.pullHead(repo, pull.number, signal);
    if (head.state !== "open" || head.merged) return { ok: false, reason: "unsupported" };
    sha = head.sha;
    base = head.base;
    // Merging lands its files on the base branch: a workflow among them is persistence (I-70).
    persistence = (await api.pullFiles(repo, pull.number, signal)).some(isWorkflowPath);
  } catch (error) {
    return { ok: false, reason: lookupReason(error) };
  }
  const given = normalized.cli.flags["match-head-commit"];
  if (given !== undefined && given !== sha) return { ok: false, reason: "unsupported" };
  const pinned = [...argv];
  if (given === undefined) pinned.push("--match-head-commit", sha);
  return {
    ok: true,
    cli: {
      ...normalized.cli,
      flags: { ...normalized.cli.flags, "match-head-commit": sha },
      argv: pinned,
    },
    argv: pinned,
    targets: [`${repo}#${pull.number}`],
    base,
    persistence,
  };
}

/** `checks: passing` for a pinned merge: the pinned head's checks, as the base branch requires them. */
export async function mergeChecksPass(
  call: Call,
  credential: () => Promise<string>,
  fetch: FetchFn,
  signal: AbortSignal,
): Promise<"pass" | "fail"> {
  const flags = call.cli?.flags ?? {};
  if (GH_MERGE_BYPASS_FLAGS.some((flag) => flags[flag] === true)) return "fail";
  const sha = flags["match-head-commit"];
  if (typeof sha !== "string" || call.repo === undefined) return "fail";
  const number = Number(call.targets?.[0]?.split("#")[1]);
  const api = new GitHubApi(credential, fetch);
  // The base branch decides which checks are required; the head stays the one pinned.
  const { base } = await api.pullHead(call.repo, number, signal);
  if (await api.checksPass(call.repo, sha, base, signal)) return "pass";
  return "fail";
}

function lookupReason(error: unknown): HardDenyReason {
  if (error instanceof NotFoundError) return "not_available";
  return "lookup_unavailable";
}
