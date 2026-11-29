import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { compileRulesText } from "../../src/config/rules.ts";
import { UpstreamPool } from "../../src/definitions/mcp/upstream.ts";
import { definitionRegistry } from "../../src/definitions/registry.ts";
import { addAgent } from "../../src/gateway/agents.ts";
import { createPipeline } from "../../src/gateway/pipeline/pipeline.ts";
import { mayUseAccount } from "../../src/store/account-access.ts";
import { SqliteApprovalStore } from "../../src/store/approvals.ts";
import { decideApproval } from "../../src/store/decide-approval.ts";
import { findAccount } from "../../src/store/directory.ts";
import { createGrant } from "../../src/store/grants.ts";
import { setMode } from "../../src/store/modes.ts";
import { enqueueApprovalNotifications } from "../../src/store/notifications.ts";
import { SqlitePauseStore } from "../../src/store/pauses.ts";
import { approvals } from "../../src/store/schema/approvals.ts";
import { notificationDeliveries } from "../../src/store/schema/notifications.ts";
import { users } from "../../src/store/schema/org.ts";
import { setApprovers, shareAccount } from "../../src/store/sharing.ts";
import { KEY_BYTES } from "../../src/vault/crypto.ts";
import { Vault } from "../../src/vault/vault.ts";
import { captureLogger } from "../helpers/log.ts";
import { addAccount } from "../helpers/store.ts";
import { setUp } from "./sharing-helpers.ts";

function compiledBea(text: string) {
  const compiled = compileRulesText(text, "/heel/rules/bea.yaml", "rules/bea.yaml", "owner");
  if (!compiled.ok) throw new Error(compiled.message);
  return compiled.file;
}

describe("sharing, against the review's attacks", () => {
  const BEA_ASKS = "rules:\n  - match: { action: github.issue.create }\n    then: ask\n";

  function shared(options: { beaRules?: string } = {}) {
    const base = setUp();
    const { t, now, bea } = base;
    const { logger } = captureLogger();
    const vault = Vault.open(t.db, { bytes: randomBytes(KEY_BYTES), source: "test" });
    const accountId = findAccount(t.db, t.orgId, "github")?.id ?? "";
    vault.put(accountId, { type: "static", value: "gh-test-token" });
    addAccount(t, "github2", "github");
    vault.put(findAccount(t.db, t.orgId, "github2")?.id ?? "", {
      type: "static",
      value: "gh-test-token",
    });
    const sent: string[] = [];
    const store = new SqliteApprovalStore();
    const pauses = new SqlitePauseStore();
    const rules = {
      org: null,
      owners: new Map([["bea", compiledBea(options.beaRules ?? BEA_ASKS)]]),
    };
    const pipeline = createPipeline({
      db: t.db,
      rules: { set: rules },
      definitions: definitionRegistry({
        upstream: new UpstreamPool({ vault: null, log: logger }),
        gmail: null,
        github: {
          vault,
          fetch: async (input) => {
            sent.push(new URL(input.toString()).pathname);
            return Response.json({ number: 1, title: "t", state: "open" }, { status: 201 });
          },
        },
      }),
      pauses,
      approvals: store,
      log: logger,
      alerts: { raise: () => {} },
      watch: false,
    });
    const { agentId } = addAgent(t.db, { orgId: t.orgId, ownerId: bea, name: "beabot" }, now);
    const agent = { orgId: t.orgId, agentId, agentName: "beabot", ownerId: bea, tokenId: "tok_1" };
    for (const alias of ["github", "github2"]) {
      shareAccount(t.db, t.orgId, alias, { kind: "user", name: "bea" }, now);
    }
    const issue = (account: string, repo: string) =>
      pipeline.run({
        agent,
        surface: "mcp",
        account,
        tool: "create_issue",
        args: { repo, title: "t" },
      });
    return { ...base, store, pauses, issue, sent, agentId };
  }

  it("scopes a standing approval to the account and repo its approver decides", async () => {
    const h = shared();
    setApprovers(h.t.db, h.t.orgId, "github", "acme/web", [{ kind: "user", name: "cal" }], h.now);
    const first = await h.issue("github", "acme/web");
    if (first.status !== "pending") throw new Error("expected an ask");
    const row = h.t.db.select().from(approvals).where(eq(approvals.id, first.approvalId)).get();
    const decided = decideApproval(h.t.db, h.store, h.pauses, {
      approver: { orgId: h.t.orgId, userId: h.cal, role: "member" },
      approvalId: first.approvalId,
      callHash: row?.callHash ?? "",
      intent: "approve",
      standing: { scope: "rule", duration: "1h" },
      now: h.now,
    });
    expect(decided).toMatchObject({ ok: true });
    expect((await h.issue("github", "acme/web")).status).toBe("allowed");
    // Another repo on the same account, and the same repo on another account, still ask.
    expect((await h.issue("github", "acme/payments")).status).toBe("pending");
    expect((await h.issue("github2", "acme/web")).status).toBe("pending");
  });

  it("notifies the approvers of the call's repo", async () => {
    const h = shared();
    h.t.db.update(users).set({ email: "cal@example.com" }).where(eq(users.id, h.cal)).run();
    setApprovers(h.t.db, h.t.orgId, "github", "acme/web", [{ kind: "user", name: "cal" }], h.now);
    const ask = await h.issue("github", "acme/web");
    if (ask.status !== "pending") throw new Error("expected an ask");
    enqueueApprovalNotifications(h.t.db, {
      orgId: h.t.orgId,
      approvalId: ask.approvalId,
      channels: new Set(["email"]),
      now: h.now,
    });
    const to = h.t.db
      .select()
      .from(notificationDeliveries)
      .all()
      .map((d) => d.userId);
    expect(to).toEqual([h.cal]);
  });

  it("applies the account owner's rollout mode too, strictest wins", async () => {
    const h = shared({ beaRules: "rules: []\n" });
    setMode(h.t.db, { orgId: h.t.orgId, ownerId: h.bea, mode: "record", by: h.ada, at: h.now });
    // bea is in record mode, but the account's owner enforces: the default deny holds.
    expect(await h.issue("github", "acme/web")).toMatchObject({ status: "denied" });
    expect(h.sent).toEqual([]);
  });

  it("lets a grant answer an ask on a shared account only when its signer approves it", async () => {
    const h = shared();
    const grant = (by: string) =>
      createGrant(h.t.db, {
        orgId: h.t.orgId,
        agentId: h.agentId,
        task: "file issues",
        match: "{ action: github.issue.create }",
        by,
        now: h.now,
        expiresAt: new Date(h.now.getTime() + 3_600_000),
      });
    grant(h.bea);
    expect((await h.issue("github", "acme/web")).status).toBe("pending");
    setApprovers(h.t.db, h.t.orgId, "github", null, [{ kind: "user", name: "cal" }], h.now);
    grant(h.cal);
    expect((await h.issue("github", "acme/web")).status).toBe("allowed");
  });

  it("stops counting groups a day after they were read", () => {
    const { t, now, cal, account } = setUp();
    shareAccount(t.db, t.orgId, "github", { kind: "group", name: "engineering" }, now);
    t.db.update(users).set({ groupsSyncedAt: now }).where(eq(users.id, cal)).run();
    expect(mayUseAccount(t.db, account, cal, now)).toBe(true);
    expect(mayUseAccount(t.db, account, cal, new Date(now.getTime() + 13 * 3_600_000))).toBe(false);
  });

  it("closes a disabled owner's account to everyone", () => {
    const { t, now, bea, account } = setUp();
    shareAccount(t.db, t.orgId, "github", { kind: "user", name: "bea" }, now);
    t.db.update(users).set({ disabledAt: now }).where(eq(users.id, t.ownerId)).run();
    expect(mayUseAccount(t.db, account, bea)).toBe(false);
  });
});
