/**
 * Pure: reading GitHub's check runs, check suites and combined status for a
 * commit, and whether they pass (`GitHubApi.checksPass` fetches them).
 */

export interface CheckRun {
  name?: unknown;
  status?: unknown;
  conclusion?: unknown;
}

export interface CheckSuite {
  status?: unknown;
  conclusion?: unknown;
  latest_check_runs_count?: unknown;
}

export interface CombinedStatus {
  state: unknown;
  total: number;
  statuses: { context?: unknown; state?: unknown }[];
}

/** Check-run conclusions that count as passing. */
const PASSING_CONCLUSIONS = new Set(["success", "neutral", "skipped"]);

/** One page of `check-runs`, or null when it isn't readable. */
export function checkRunsPage(body: unknown): { items: CheckRun[]; total: number } | null {
  const b = body as { total_count?: unknown; check_runs?: unknown } | null;
  if (Array.isArray(b?.check_runs) && typeof b.total_count === "number")
    return { items: b.check_runs, total: b.total_count };
  return null;
}

/** One page of `check-suites`, or null when it isn't readable. */
export function checkSuitesPage(body: unknown): { items: CheckSuite[]; total: number } | null {
  const b = body as { total_count?: unknown; check_suites?: unknown } | null;
  if (Array.isArray(b?.check_suites) && typeof b.total_count === "number")
    return { items: b.check_suites, total: b.total_count };
  return null;
}

/** The commit's combined status, or null when it isn't readable. */
export function combinedStatus(body: unknown): CombinedStatus | null {
  const b = body as { state?: unknown; total_count?: unknown; statuses?: unknown } | null;
  if (typeof b?.total_count !== "number" || !Array.isArray(b.statuses)) return null;
  return { state: b.state, total: b.total_count, statuses: b.statuses };
}

/**
 * Whether the checks on a commit pass:
 *
 * - every check run completed as success, neutral or skipped, and every
 *   commit status, if any, success;
 * - no check suite still running, queued with runs, or waiting for
 *   approval (a fork's Actions run);
 * - every check the base branch's rules require is present and passing,
 *   so a required check that hasn't reported yet fails it;
 * - at least one run or status actually succeeded: no checks, or only
 *   skipped ones, fail.
 *
 * Stricter than GitHub's own "required checks": a failing optional check
 * also fails it.
 */
export function checksVerdict(
  runs: readonly CheckRun[],
  suites: readonly CheckSuite[],
  combined: CombinedStatus,
  required: readonly string[],
): boolean {
  for (const run of runs) {
    if (run.status !== "completed") return false;
    if (typeof run.conclusion !== "string" || !PASSING_CONCLUSIONS.has(run.conclusion))
      return false;
  }
  for (const suite of suites) {
    if (suite.conclusion === "action_required" || suite.status === "in_progress") return false;
    if (suite.status === "queued" && suite.latest_check_runs_count !== 0) return false;
  }
  if (combined.total > 0 && combined.state !== "success") return false;

  const { statuses } = combined;
  const passing = new Set<string>([
    ...runs
      .filter((r) => r.conclusion === "success" || r.conclusion === "neutral")
      .map((r) => String(r.name)),
    ...statuses.filter((s) => s.state === "success").map((s) => String(s.context)),
  ]);
  if (!required.every((context) => passing.has(context))) return false;
  return (
    runs.some((r) => r.conclusion === "success") || statuses.some((s) => s.state === "success")
  );
}
