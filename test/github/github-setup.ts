import { randomBytes } from "node:crypto";
import { UpstreamPool } from "../../src/definitions/mcp/upstream.ts";
import { definitionRegistry } from "../../src/definitions/registry.ts";
import { addAgent } from "../../src/gateway/agents.ts";
import { createPipeline } from "../../src/gateway/pipeline/pipeline.ts";
import { SqliteApprovalStore } from "../../src/store/approvals.ts";
import { SqlitePauseStore } from "../../src/store/pauses.ts";
import { KEY_BYTES } from "../../src/vault/crypto.ts";
import { Vault } from "../../src/vault/vault.ts";
import { captureLogger } from "../helpers/log.ts";
import { compileRules } from "../helpers/pipeline.ts";
import { addAccount, testStore } from "../helpers/store.ts";

/** A fake GitHub API, and the pipeline that reaches it, for the GitHub definition tests. */

export const HEAD = "c".repeat(40);

const TOKEN = "github-test-token-not-real";

interface Sent {
  method: string;
  path: string;
  body: unknown;
}

function jsonBody(init: RequestInit | undefined): unknown {
  if (typeof init?.body === "string") return JSON.parse(init.body);
  return undefined;
}

function conclusionOf(checks: "pass" | "fail" | undefined): "failure" | "success" {
  if (checks === "fail") return "failure";
  return "success";
}

export function fakeGitHub(
  options: {
    checks?: "pass" | "fail";
    mergeStatus?: number;
    /** Answers the merge in place of GitHub. */
    mergeAnswer?: () => Response;
    files?: { filename: string }[];
    /** The pull request's state; open and unmerged unless set. */
    pull?: { state?: "open" | "closed"; merged?: boolean };
  } = {},
) {
  const sent: Sent[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input.toString());
    const method = init?.method ?? "GET";
    const body = jsonBody(init);
    sent.push({ method, path: url.pathname, body });
    const auth = new Headers(init?.headers).get("authorization");
    if (auth !== `Bearer ${TOKEN}`) return Response.json({}, { status: 401 });
    const p = url.pathname;
    if (method === "GET" && /^\/repos\/acme\/web\/pulls\/\d+$/.test(p)) {
      if (p.endsWith("/404")) return Response.json({}, { status: 404 });
      return Response.json({
        number: 12,
        title: "Fix",
        state: options.pull?.state ?? "open",
        merged: options.pull?.merged ?? false,
        head: { sha: HEAD, ref: "fix" },
        base: { ref: "main" },
        user: { login: "dev" },
        labels: [],
      });
    }
    if (method === "GET" && p === "/repos/acme/web/issues") {
      const issue = (number: number, extra: Record<string, unknown> = {}) => ({
        number,
        title: `Issue ${number}`,
        state: "open",
        body: null,
        user: { login: "dev" },
        labels: [{ name: "bug" }],
        html_url: `https://github.com/acme/web/issues/${number}`,
        created_at: "2026-11-20T10:00:00Z",
        updated_at: "2026-11-21T09:00:00Z",
        closed_at: null,
        comments: 3,
        ...extra,
      });
      return Response.json([issue(7), issue(8, { pull_request: { url: "x" } })]);
    }
    if (method === "GET" && p.endsWith("/check-runs")) {
      const conclusion = conclusionOf(options.checks);
      return Response.json({
        total_count: 1,
        check_runs: [{ name: "ci", status: "completed", conclusion }],
      });
    }
    if (method === "GET" && p.endsWith("/status")) {
      return Response.json({ state: "pending", total_count: 0, statuses: [] });
    }
    if (method === "GET" && p.endsWith("/check-suites")) {
      return Response.json({ total_count: 0, check_suites: [] });
    }
    if (method === "GET" && p.endsWith("/files")) {
      if (url.searchParams.get("page") !== "1") return Response.json([]);
      return Response.json(options.files ?? [{ filename: "src/a.ts" }]);
    }
    if (method === "GET" && p.startsWith("/repos/acme/web/rules/branches/")) {
      return Response.json([]);
    }
    if (method === "PUT" && p.endsWith("/merge")) {
      if (options.mergeAnswer !== undefined) return options.mergeAnswer();
      return Response.json(
        { merged: true, sha: "d".repeat(40) },
        { status: options.mergeStatus ?? 200 },
      );
    }
    if (method === "POST" && p.endsWith("/comments")) {
      return Response.json(
        { id: 1, html_url: "https://github.com/acme/web/pull/12#c1" },
        { status: 201 },
      );
    }
    if (method === "PUT" && p.includes("/contents/")) {
      return Response.json({ commit: { sha: "e".repeat(40) } }, { status: 201 });
    }
    return Response.json({}, { status: 404 });
  };
  return { fetch, sent };
}

export function setUp(owner: string, gh = fakeGitHub()) {
  const t = testStore();
  const accountId = addAccount(t, "github", "github");
  const vault = Vault.open(t.db, { bytes: randomBytes(KEY_BYTES), source: "test" });
  vault.put(accountId, { type: "static", value: TOKEN });
  const { logger } = captureLogger();
  const pipeline = createPipeline({
    db: t.db,
    rules: { set: compileRules({ owner }) },
    definitions: definitionRegistry({
      upstream: new UpstreamPool({ vault: null, log: logger }),
      gmail: null,
      github: { vault, fetch: gh.fetch },
    }),
    pauses: new SqlitePauseStore(),
    approvals: new SqliteApprovalStore(),
    log: logger,
    alerts: { raise: () => {} },
    watch: false,
  });
  const { agentId } = addAgent(
    t.db,
    { orgId: t.orgId, ownerId: t.ownerId, name: "coder" },
    new Date(),
  );
  const agent = {
    orgId: t.orgId,
    agentId,
    agentName: "coder",
    ownerId: t.ownerId,
    tokenId: "tok_1",
  };
  const call = (tool: string, args: Record<string, unknown>) =>
    pipeline.run({ agent, surface: "mcp", account: "github", tool, args });
  return { call, sent: gh.sent, db: t.db, orgId: t.orgId };
}

export const MERGE_GREEN = `rules:
  - match: { action: github.merge, repo: acme/web, checks: passing }
    then: allow
  - match: { action: github.read }
    then: allow
  - match: { action: github.comment, repo: acme/web }
    then: allow
  - match: { action: github.push }
    then: allow
`;
