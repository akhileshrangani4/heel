import { randomBytes } from "node:crypto";
import { UpstreamPool } from "../../../src/definitions/mcp/upstream.ts";
import { definitionRegistry } from "../../../src/definitions/registry.ts";
import { addAgent } from "../../../src/gateway/agents.ts";
import { createPipeline } from "../../../src/gateway/pipeline/pipeline.ts";
import { SqliteApprovalStore } from "../../../src/store/approvals.ts";
import { SqlitePauseStore } from "../../../src/store/pauses.ts";
import { KEY_BYTES } from "../../../src/vault/crypto.ts";
import { Vault } from "../../../src/vault/vault.ts";
import { captureLogger } from "../../helpers/log.ts";
import { compileRules } from "../../helpers/pipeline.ts";
import { addAccount, testStore } from "../../helpers/store.ts";

/** A fake Linear GraphQL API, and the pipeline that reaches it, for the Linear tests. */

export const KEY = "lin_api_test_key_not_real";

export const ENG_ISSUE = "11111111-1111-4111-8111-111111111111";

export const OPS_ISSUE = "22222222-2222-4222-8222-222222222222";

export const ENG_TEAM = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

interface Sent {
  query: string;
  variables: Record<string, unknown>;
  auth: string | null;
}

export function fakeLinear(
  options: {
    refuse?: boolean;
    /** Answers every mutation in place of Linear. */
    mutation?: () => Response;
    children?: Record<string, unknown[]>;
    moveAfterRead?: boolean;
  } = {},
) {
  let reads = 0;
  const sent: Sent[] = [];
  const issues: Record<string, unknown> = {
    [ENG_ISSUE]: {
      id: ENG_ISSUE,
      identifier: "ENG-1",
      title: "a",
      team: { id: ENG_TEAM, key: "ENG" },
      project: null,
    },
    "ENG-1": {
      id: ENG_ISSUE,
      identifier: "ENG-1",
      title: "a",
      team: { id: ENG_TEAM, key: "ENG" },
      project: null,
    },
    [OPS_ISSUE]: {
      id: OPS_ISSUE,
      identifier: "OPS-7",
      title: "b",
      team: { id: "t2", key: "OPS" },
      project: { id: "44444444-4444-4444-8444-444444444444", name: "Infra" },
    },
    // Linear answers a null issue with no errors.
    "ENG-404": null,
  };
  const fetch = async (_input: string | URL, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as {
      query: string;
      variables: Record<string, unknown>;
    };
    sent.push({ ...body, auth: new Headers(init?.headers).get("authorization") });
    const q = body.query;
    if (q.startsWith("query Children(")) {
      const nodes = options.children?.[String(body.variables["id"])] ?? [];
      return Response.json({
        data: { issue: { children: { nodes, pageInfo: { hasNextPage: false } } } },
      });
    }
    if (q.startsWith("query Issue(")) {
      reads++;
      const issue = issues[String(body.variables["id"])];
      if (options.moveAfterRead === true && reads > 1 && issue !== undefined) {
        return Response.json({
          data: { issue: { ...(issue as object), team: { id: "t9", key: "OPS" } } },
        });
      }
      if (issue === undefined) {
        return Response.json({
          data: { issue: null },
          errors: [{ message: "Entity not found: Issue" }],
        });
      }
      return Response.json({ data: { issue } });
    }
    if (q.startsWith("query Team(")) {
      const key = body.variables["key"];
      return Response.json({
        data: {
          teams: { nodes: [{ id: ENG_TEAM, key: "ENG" }].filter((team) => team.key === key) },
        },
      });
    }
    if (q.startsWith("mutation")) {
      if (options.mutation !== undefined) return options.mutation();
      if (options.refuse === true) {
        return Response.json({ data: null, errors: [{ message: "Argument Validation Error" }] });
      }
      const name = /\{\s*(\w+)\(/.exec(q.slice(q.indexOf("{")))?.[1] ?? "x";
      return Response.json({
        data: {
          [name]: { success: true, issue: issues[ENG_ISSUE], comment: { id: "c1", url: "u" } },
        },
      });
    }
    return Response.json({ data: null, errors: [{ message: "unknown" }] });
  };
  return { fetch, sent };
}

export function setUp(owner: string, linear = fakeLinear()) {
  const t = testStore();
  const accountId = addAccount(t, "linear", "linear");
  const vault = Vault.open(t.db, { bytes: randomBytes(KEY_BYTES), source: "test" });
  vault.put(accountId, { type: "static", value: KEY });
  const { logger } = captureLogger();
  const pipeline = createPipeline({
    db: t.db,
    rules: { set: compileRules({ owner }) },
    definitions: definitionRegistry({
      upstream: new UpstreamPool({ vault: null, log: logger }),
      gmail: null,
      linear: { vault, fetch: linear.fetch },
    }),
    pauses: new SqlitePauseStore(),
    approvals: new SqliteApprovalStore(),
    log: logger,
    alerts: { raise: () => {} },
    watch: false,
  });
  const { agentId } = addAgent(
    t.db,
    { orgId: t.orgId, ownerId: t.ownerId, name: "bot" },
    new Date(),
  );
  const agent = { orgId: t.orgId, agentId, agentName: "bot", ownerId: t.ownerId, tokenId: "tok_1" };
  const call = (tool: string, args: Record<string, unknown>) =>
    pipeline.run({ agent, surface: "mcp", account: "linear", tool, args });
  return { call, sent: linear.sent };
}

export const ENG_ONLY = `rules:
  - match: { action: linear.comment, team: ENG }
    then: allow
  - match: { action: linear.issue.create, team: ENG }
    then: allow
  - match: { action: linear.issue.delete }
    then: ask
`;

export const mutations = (sent: Sent[]) => sent.filter((s) => s.query.startsWith("mutation"));
