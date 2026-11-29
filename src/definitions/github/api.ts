import type { Failure } from "../../util/result.ts";
import type { FetchFn } from "../sign-in.ts";
import { checkRunsPage, checkSuitesPage, checksVerdict, combinedStatus } from "./checks.ts";
import { GITHUB_API } from "./client.ts";

/**
 * The few GitHub REST reads heel makes itself, with the account's own token:
 * a pull request's head commit,
 * and whether the checks on a commit pass. Every answer heel can't read
 * plainly is a failure, so the lookup is unavailable and the call is denied.
 */

/** Why a lookup has no answer: nothing there, not visible to the token, or nothing heel can read. */
export type LookupFailure = Failure<"not_found" | "forbidden" | "unavailable"> & {
  /** What threw when GitHub couldn't be read at all, for the log. */
  cause?: unknown;
};

/** What a failed lookup denies while preparing a call: a missing target is denied like a hidden one (I-42). */
export function lookupDeny(failure: LookupFailure): "not_available" | "lookup_unavailable" {
  if (failure.code === "not_found") return "not_available";
  return "lookup_unavailable";
}

/** `owner/name` as heel stores it: lower-case, one slash, GitHub's own characters. */
const REPO = /^(?!\.{1,2}\/)[a-z0-9_.-]+\/(?!\.{1,2}$)[a-z0-9_.-]+$/;

export interface PullHead {
  sha: string;
  /** The branch it merges into. */
  base: string;
  state: "open" | "closed";
  merged: boolean;
}

const MAX_PAGES = 30;
const SHA = /^[0-9a-f]{40}$/;

function pagePath(path: string, page: number): string {
  if (path.includes("?")) return `${path}&per_page=100&page=${page}`;
  return `${path}?per_page=100&page=${page}`;
}

function lastPage(picked: { items: unknown[]; total?: number }, collected: number): boolean {
  if (picked.total === undefined) return picked.items.length < 100;
  return collected >= picked.total;
}

function arrayPage(body: unknown) {
  if (Array.isArray(body)) return { items: body };
  return null;
}

export class GitHubApi {
  readonly #token: () => Promise<string>;
  readonly #fetch: FetchFn;

  constructor(token: () => Promise<string>, fetch: FetchFn) {
    this.#token = token;
    this.#fetch = fetch;
  }

  async #get(
    path: string,
    signal: AbortSignal,
  ): Promise<{ ok: true; body: unknown } | LookupFailure> {
    let response: Response;
    let body: unknown = null;
    // The token, the request and its JSON can each throw; any of them leaves nothing to read.
    try {
      response = await this.#fetch(new URL(path, GITHUB_API), {
        headers: {
          authorization: `Bearer ${await this.#token()}`,
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
        },
        redirect: "error",
        signal,
      });
      if (response.ok) body = await response.json();
    } catch (cause) {
      return {
        ok: false,
        code: "unavailable",
        message: `GitHub couldn't be read at ${path}`,
        cause,
      };
    }
    if (response.status === 404)
      return { ok: false, code: "not_found", message: `${path} not found` };
    if (response.status === 403) {
      return { ok: false, code: "forbidden", message: `GitHub answered 403 for ${path}` };
    }
    if (!response.ok) {
      return {
        ok: false,
        code: "unavailable",
        message: `GitHub answered ${response.status} for ${path}`,
      };
    }
    return { ok: true, body };
  }

  /** Every item of a paged list, failing if the pages run out before the count does. */
  async #all<T>(
    path: string,
    pick: (body: unknown) => { items: T[]; total?: number } | null,
    signal: AbortSignal,
  ): Promise<{ ok: true; items: T[] } | LookupFailure> {
    const items: T[] = [];
    for (let page = 1; ; page++) {
      if (page > MAX_PAGES) {
        return { ok: false, code: "unavailable", message: `too many pages at ${path}` };
      }
      const got = await this.#get(pagePath(path, page), signal);
      if (!got.ok) return got;
      const picked = pick(got.body);
      if (picked === null) {
        return { ok: false, code: "unavailable", message: `${path} isn't readable` };
      }
      items.push(...picked.items);
      if (lastPage(picked, items.length)) return { ok: true, items };
      if (picked.items.length === 0) {
        return { ok: false, code: "unavailable", message: `${path} ended before its count` };
      }
    }
  }

  /** The pull request's current head commit and base branch. */
  async pullHead(
    repo: string,
    number: number,
    signal: AbortSignal,
  ): Promise<{ ok: true; pull: PullHead } | LookupFailure> {
    if (!REPO.test(repo) || !Number.isSafeInteger(number) || number < 1) {
      return { ok: false, code: "unavailable", message: "not a pull request heel can look up" };
    }
    const got = await this.#get(`/repos/${repo}/pulls/${number}`, signal);
    if (!got.ok) return got;
    const pull = got.body as {
      head?: { sha?: unknown };
      base?: { ref?: unknown };
      state?: unknown;
      merged?: unknown;
    } | null;
    const sha = pull?.head?.sha;
    const base = pull?.base?.ref;
    if (typeof sha !== "string" || !SHA.test(sha) || typeof base !== "string" || base === "") {
      return {
        ok: false,
        code: "unavailable",
        message: "the pull request has no head or base heel can read",
      };
    }
    if (pull?.state !== "open" && pull?.state !== "closed") {
      return { ok: false, code: "unavailable", message: "the pull request's state isn't readable" };
    }
    return { ok: true, pull: { sha, base, state: pull.state, merged: pull.merged === true } };
  }

  /** Every file path the pull request changes (GitHub lists at most 3,000; more is refused). */
  async pullFiles(
    repo: string,
    number: number,
    signal: AbortSignal,
  ): Promise<{ ok: true; files: string[] } | LookupFailure> {
    const listed = await this.#all<{ filename?: unknown; previous_filename?: unknown }>(
      `/repos/${repo}/pulls/${number}/files`,
      arrayPage,
      signal,
    );
    if (!listed.ok) return listed;
    if (listed.items.some((f) => f === null)) {
      return {
        ok: false,
        code: "unavailable",
        message: "the pull request's files aren't readable",
      };
    }
    if (listed.items.length >= 3_000) {
      return {
        ok: false,
        code: "unavailable",
        message: "the pull request changes too many files to read",
      };
    }
    const files = listed.items.flatMap((f) =>
      [f.filename, f.previous_filename].filter((n): n is string => typeof n === "string"),
    );
    return { ok: true, files };
  }

  /** The status check contexts the base branch's rules require; empty when none, or unreadable rules aren't there. */
  async #requiredContexts(
    repo: string,
    base: string,
    signal: AbortSignal,
  ): Promise<{ ok: true; contexts: string[] } | LookupFailure> {
    const rules = await this.#get(
      `/repos/${repo}/rules/branches/${encodeURIComponent(base)}`,
      signal,
    );
    if (!rules.ok) return rules;
    if (!Array.isArray(rules.body)) {
      return { ok: false, code: "unavailable", message: "the branch rules aren't readable" };
    }
    const contexts: string[] = [];
    for (const rule of rules.body as {
      type?: unknown;
      parameters?: { required_status_checks?: unknown };
    }[]) {
      if (rule.type !== "required_status_checks") continue;
      const checks = rule.parameters?.required_status_checks;
      if (!Array.isArray(checks)) {
        return { ok: false, code: "unavailable", message: "a required-checks rule isn't readable" };
      }
      for (const check of checks as { context?: unknown }[]) {
        if (typeof check.context !== "string") {
          return { ok: false, code: "unavailable", message: "a required check has no name" };
        }
        contexts.push(check.context);
      }
    }
    const classic = await this.#classicContexts(repo, base, signal);
    if (!classic.ok) return classic;
    return { ok: true, contexts: [...new Set([...contexts, ...classic.contexts])] };
  }

  /** Classic branch protection's required checks, where the token may read it; a 404 or 403 means none heel can see. */
  async #classicContexts(
    repo: string,
    base: string,
    signal: AbortSignal,
  ): Promise<{ ok: true; contexts: string[] } | LookupFailure> {
    const got = await this.#get(
      `/repos/${repo}/branches/${encodeURIComponent(base)}/protection/required_status_checks`,
      signal,
    );
    if (!got.ok && got.code !== "unavailable") return { ok: true, contexts: [] };
    if (!got.ok) return got;
    if (got.body === null) {
      return {
        ok: false,
        code: "unavailable",
        message: "the classic required checks aren't readable",
      };
    }
    const listed = (got.body as { contexts?: unknown }).contexts;
    if (!Array.isArray(listed)) return { ok: true, contexts: [] };
    return { ok: true, contexts: listed.filter((c): c is string => typeof c === "string") };
  }

  /** Whether the checks on `sha` pass, as `checksVerdict` reads them. */
  async checksPass(
    repo: string,
    sha: string,
    base: string,
    signal: AbortSignal,
  ): Promise<{ ok: true; passing: boolean } | LookupFailure> {
    if (!REPO.test(repo) || !SHA.test(sha)) {
      return { ok: false, code: "unavailable", message: "not a commit heel can look up" };
    }
    const commit = `/repos/${repo}/commits/${sha}`;
    const runs = await this.#all(`${commit}/check-runs`, checkRunsPage, signal);
    if (!runs.ok) return runs;
    const suites = await this.#all(`${commit}/check-suites`, checkSuitesPage, signal);
    if (!suites.ok) return suites;
    const status = await this.#get(`${commit}/status`, signal);
    if (!status.ok) return status;
    const combined = combinedStatus(status.body);
    if (combined === null) {
      return { ok: false, code: "unavailable", message: "the commit status isn't readable" };
    }
    const required = await this.#requiredContexts(repo, base, signal);
    if (!required.ok) return required;
    const passing = checksVerdict(runs.items, suites.items, combined, required.contexts);
    return { ok: true, passing };
  }
}
