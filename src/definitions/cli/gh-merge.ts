import type { Call, CliFields } from "../../core/call.ts";
import type { HardDenyReason } from "../../gateway/pipeline/ports.ts";
import { GitHubApi, lookupDeny } from "../github/api.ts";
import { pullMergeRefusal } from "../github/pull-state.ts";
import { isWorkflowPath } from "../github/writes.ts";
import type { FetchFn } from "../sign-in.ts";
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
  | { ok: false; reason: HardDenyReason; detail?: string }
> {
  const { pull, repo } = normalized;
  if (pull === undefined || repo === undefined || normalized.dashDash === true) {
    return { ok: false, reason: "unsupported" };
  }
  const given = normalized.cli.flags["match-head-commit"];
  // A flag given with no value, or twice, isn't a head heel can compare.
  if (given !== undefined && typeof given !== "string") return { ok: false, reason: "unsupported" };
  const api = new GitHubApi(credential, fetch);
  const read = await api.pullHead(repo, pull.number, signal);
  if (!read.ok) return { ok: false, reason: lookupDeny(read) };
  const { sha, base } = read.pull;
  const expected = { sha: stringFlag(given), named: "--match-head-commit" };
  const refused = pullMergeRefusal(read.pull, pull.number, expected);
  if (refused !== null) return { ok: false, reason: refused.reason, detail: refused.detail };
  // Merging lands its files on the base branch: a workflow among them is persistence (I-70).
  const files = await api.pullFiles(repo, pull.number, signal);
  if (!files.ok) return { ok: false, reason: lookupDeny(files) };
  const persistence = files.files.some(isWorkflowPath);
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

function stringFlag(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  return undefined;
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
  const read = await api.pullHead(call.repo, number, signal);
  // The pipeline reads a throw as unavailable, which denies; a failed lookup is never "fail".
  if (!read.ok) throw new Error(read.message);
  const checks = await api.checksPass(call.repo, sha, read.pull.base, signal);
  if (!checks.ok) throw new Error(checks.message);
  if (checks.passing) return "pass";
  return "fail";
}
