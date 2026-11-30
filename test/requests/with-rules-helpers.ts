import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { rulesPaths } from "../../src/config/rules.ts";
import { proposeRules } from "../../src/proposals/rules.ts";
import { requestConnection } from "../../src/requests/connection.ts";
import type { KeyCheck } from "../../src/vault/key-check.ts";
import { attribute, type Browser, humanPlaneHarness, issued } from "../helpers/human-plane.ts";
import { tempDir } from "../helpers/store.ts";

/** A connection request with the agent's rule proposal that names it (#257). */

export const OWNER_FILE =
  "rules:\n  - name: reads\n    match: { kind: read }\n    then: allow\n  - name: asks\n    match: {}\n    then: ask\n";

/** A rule object as an agent sends it; `then` is the rules file's own key. */
export const ruleOf = (fields: Record<string, unknown>, decision: string) =>
  // biome-ignore lint/suspicious/noThenProperty: `then` is the rules file's key.
  Object.fromEntries([...Object.entries(fields), ["then", decision]]);

export const NO_MERGE = ruleOf(
  { name: "no-merge", match: { account: "gh-new", tool: "merge_pull_request" } },
  "deny",
);
export const MAIL_SENDS = ruleOf(
  { name: "mail-sends-ask", match: { account: "inbox-new", action: "email.send" } },
  "ask",
);

export type Harness = ReturnType<typeof humanPlaneHarness>;

export function setUp(
  options: {
    rules?: Record<string, unknown>[];
    checkKey?: (provider: string, key: string) => Promise<KeyCheck>;
  } = {},
) {
  const home = tempDir("heel-with-rules-");
  mkdirSync(rulesPaths(home).ownersDir, { recursive: true });
  const file = join(rulesPaths(home).ownersDir, "owner.yaml");
  writeFileSync(file, OWNER_FILE);
  const h = humanPlaneHarness({
    owner: OWNER_FILE,
    rulesHome: home,
    upstreamOAuth: { fetch: async () => new Response("{}", { status: 500 }) },
    ...(options.checkKey !== undefined && { checkKey: options.checkKey }),
  });
  const who = { orgId: h.t.orgId, ownerId: h.t.ownerId, agentId: h.agent.agentId };
  const propose = (rules: Record<string, unknown>[]) => {
    const proposed = proposeRules(
      h.t.db,
      who,
      {
        reason: "so setup asks before it connects",
        rules: rules.map((rule) => ({ rule, why: "so I ask first" })),
      },
      h.clock.now,
    );
    if (!proposed.ok) throw new Error(proposed.message);
    return proposed.proposalId;
  };
  const ask = (service: "github" | "gmail", alias: string) => {
    const asked = requestConnection(h.t.db, who, { service, alias }, h.clock.now);
    if (!asked.ok) throw new Error(asked.message);
    return asked.requestId;
  };
  const proposalId = propose(options.rules ?? [NO_MERGE, MAIL_SENDS]);
  return { h, file, propose, ask, proposalId, github: ask("github", "gh-new") };
}

/** What the request's page binds the approve-both passkey to. */
export async function bothBinding(h: Harness, owner: Browser, requestId: string) {
  const page = await (await h.fetch(`/requests/${requestId}`, { as: owner })).text();
  return {
    requestId,
    hash: attribute(page, "data-hash"),
    proposalId: attribute(page, "data-proposal-id"),
    sha: attribute(page, "data-sha"),
  };
}

/** Starts the approve-both ceremony; finish it with `confirm`. */
export async function challenge(h: Harness, owner: Browser, body: Record<string, string>) {
  return h.fetch("/requests/with-rules/challenge", {
    as: owner,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function confirm(
  h: Harness,
  owner: Browser,
  started: Response,
  extra: Record<string, unknown> = {},
) {
  const { challengeId, options } = await issued(started);
  return h.fetch("/requests/with-rules/confirm", {
    as: owner,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      challengeId,
      response: owner.authenticator.assert(options, "https://heel.example.com"),
      ...extra,
    }),
  });
}
