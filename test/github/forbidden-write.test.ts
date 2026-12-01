import { describe, expect, it } from "vitest";
import { GitHubClient } from "../../src/definitions/github/client.ts";
import { forbiddenWrite } from "../../src/definitions/github/forbidden.ts";
import { KeyLacksAccessError, UpstreamError } from "../../src/gateway/pipeline/ports.ts";
import { oneRule, pipelineHarness } from "../helpers/pipeline.ts";

/**
 * #390: a fine-grained key that leaves out the repository, or has Issues
 * read-only, gets a 403 on the first approved write. The agent hears what
 * the key likely misses and how to fix it, not a bare error.
 */

const KEY = "github_pat_secret-value";
const token = async (): Promise<string> => KEY;
const signal = new AbortController().signal;

function answering(status: number, body: unknown) {
  return async (): Promise<Response> =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const NOT_ACCESSIBLE = { message: "Resource not accessible by personal access token" };

describe("a GitHub write the key can't make", () => {
  it("I-02: says what the key likely misses on which repo, never the key", async () => {
    const github = new GitHubClient(answering(403, NOT_ACCESSIBLE), token);
    const error = await github
      .request("PATCH", "/repos/acme/web/issues/7", signal, { body: { state: "closed" } })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(KeyLacksAccessError);
    if (!(error instanceof KeyLacksAccessError)) throw new Error("unreachable");
    expect(error.status).toBe(403);
    const hint = error.hint("github");
    expect(hint).toBe(
      "GitHub refused this (403), so nothing ran: the key heel holds for github can't write issues on acme/web. " +
        "If it's a fine-grained key, your owner can add acme/web to it or give it Issues: write. " +
        "Or they can switch to their gh login: gh auth token | heel account set github --credential-stdin.",
    );
    expect(hint).not.toContain(KEY);
  });

  it("names the permission each write needs", () => {
    const needs = (path: string) => forbiddenWrite(path, NOT_ACCESSIBLE)?.hint("gh") ?? null;
    expect(needs("/repos/a/b/issues")).toContain("give it Issues: write");
    expect(needs("/repos/a/b/issues/3/comments")).toContain("give it Issues: write");
    expect(needs("/repos/a/b/pulls")).toContain("give it Pull requests: write");
    expect(needs("/repos/a/b/pulls/3/merge")).toContain("can't merge on a/b");
    expect(needs("/repos/a/b/pulls/3/merge")).toContain("give it Contents: write");
    expect(needs("/repos/a/b/contents/src%2Fx.ts")).toContain("give it Contents: write");
    expect(needs("/repos/a/b/contents/.github/workflows/ci.yml")).toContain(
      "give it Workflows: write",
    );
    // A path heel can't read a permission from keeps the plain error.
    expect(needs("/user")).toBeNull();
    expect(needs("/repos/a/b/releases")).toBeNull();
  });

  it("leaves a rate limit's 403 and other 4xx as plain upstream errors", async () => {
    const limited = new GitHubClient(
      answering(403, { message: "You have exceeded a secondary rate limit" }),
      token,
    );
    const error = await limited
      .request("POST", "/repos/a/b/issues", signal, { body: {} })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UpstreamError);
    expect(error).not.toBeInstanceOf(KeyLacksAccessError);

    const invalid = new GitHubClient(answering(422, { message: "Validation Failed" }), token);
    const other = await invalid
      .request("POST", "/repos/a/b/issues", signal, { body: {} })
      .catch((e: unknown) => e);
    expect(other).not.toBeInstanceOf(KeyLacksAccessError);
  });

  it("reaches the agent as the upstream error's message, named for the account", async () => {
    const h = pipelineHarness({ owner: oneRule("{ action: email.send }") });
    h.provider.upstream = {
      kind: "custom",
      run: async () => {
        throw forbiddenWrite("/repos/acme/web/issues", NOT_ACCESSIBLE);
      },
    };
    const result = await h.call({ args: { action: "email.send", recipients: ["bob@vendor.com"] } });
    expect(result).toMatchObject({ status: "upstream_error", upstreamStatus: 403 });
    if (result.status !== "upstream_error") throw new Error("unreachable");
    expect(result.message).toContain(
      "the key heel holds for gmail-work can't write issues on acme/web",
    );
  });
});
