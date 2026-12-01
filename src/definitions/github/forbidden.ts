import { KeyLacksAccessError } from "../../gateway/pipeline/ports.ts";

/**
 * What a write needs from a fine-grained key, by the path it goes to. A
 * merge needs Contents; a commit to a workflow file needs Workflows.
 */
function permissionFor(rest: string): { permission: string; what: string } | null {
  if (/^pulls\/\d+\/merge$/.test(rest)) return { permission: "Contents", what: "merge" };
  if (rest.startsWith("contents/.github/workflows/")) {
    return { permission: "Workflows", what: "edit workflow files" };
  }
  if (rest.startsWith("contents/")) return { permission: "Contents", what: "push" };
  if (rest.startsWith("issues")) return { permission: "Issues", what: "write issues" };
  if (rest.startsWith("pulls")) return { permission: "Pull requests", what: "write pull requests" };
  return null;
}

/** Pure: GitHub's 403 for a rate limit says so; that one isn't about the key. */
function rateLimited(body: unknown): boolean {
  if (typeof body !== "object" || body === null) return false;
  const message = (body as { message?: unknown }).message;
  return typeof message === "string" && /rate limit/i.test(message);
}

/**
 * Pure: a 403 GitHub gave a write, as a hint on what the key likely misses
 * (#390), or null when heel can't tell. Most often a fine-grained key that
 * leaves out the repository or has the permission read-only. Only the
 * path's repository and heel's fixed text: never a credential (I-02).
 */
export function forbiddenWrite(path: string, body: unknown): KeyLacksAccessError | null {
  if (rateLimited(body)) return null;
  const match = /^\/repos\/([^/]+\/[^/]+)\/(.+)$/.exec(path);
  if (match === null) return null;
  const repo = decodeURIComponent(match[1] ?? "");
  const needs = permissionFor(match[2] ?? "");
  if (needs === null) return null;
  return new KeyLacksAccessError(
    403,
    body,
    (account) =>
      `GitHub refused this (403), so nothing ran: the key heel holds for ${account} can't ${needs.what} on ${repo}. ` +
      `If it's a fine-grained key, your owner can add ${repo} to it or give it ${needs.permission}: write. ` +
      `Or they can switch to their gh login: gh auth token | heel account set ${account} --credential-stdin.`,
  );
}
