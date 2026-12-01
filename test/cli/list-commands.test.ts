import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { createAdminHandler } from "../../src/admin/handlers.ts";
import { startAdminServer } from "../../src/admin/server.ts";
import { createLogger } from "../../src/log.ts";
import { approvalHarness, pendingId, SEND } from "../helpers/approvals.ts";
import { oneRule } from "../helpers/pipeline.ts";
import { heelHome, run, serveIn } from "./run-cli.ts";

/** Times and generated ids change run to run: mask them, keeping their length so tables align. */
function masked(text: string): string {
  return text
    .replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:\d\d\.\d{3}Z)?/g, (time) => time.replace(/\d/g, "0"))
    .replace(/\b([a-z]+)_[A-Za-z0-9_-]{22}(?![A-Za-z0-9_-])/g, (_id, kind) => idOf(kind));
}
const idOf = (kind: string) => `${kind}_${"x".repeat(22)}`;
const AT = "0000-00-00T00:00:00.000Z";
const SHORT = "0000-00-00 00:00";
const asJson = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

describe("heel list commands: a table, or the admin result with --json", () => {
  it("agent, account and pause lists, empty and filled, and heel status", async () => {
    const home = heelHome();
    await serveIn(home);
    const env = { HEEL_HOME: home };
    const out = async (...argv: string[]) => masked((await run(argv, env)).stdout);

    expect(await out("agent", "list")).toBe("No agents yet. Add one: heel agent add <name>\n");
    expect(await out("account", "list")).toBe(
      "No accounts yet. Connect one: heel connect <service> --as <name>\n",
    );
    expect(await out("pause", "list")).toBe("Nothing is paused.\n");
    for (const list of ["agent", "account", "pause"]) {
      expect(await out(list, "list", "--json")).toBe("[]\n");
    }

    await run(["agent", "add", "inbox-bot"], env);
    await run(["agent", "add", "forever-bot", "--expires", "never"], env);
    await run(["agent", "add", "old-bot"], env);
    await run(["agent", "revoke", "old-bot"], env);
    await run(["connect", "slack", "--as", "slack-work"], env);
    await run(["connect", "gmail", "--as", "gmail-work"], env);
    await run(["connect", "github", "--as", "gh-work", "--credential-stdin"], env, ["ghp_x\n"]);
    await run(["pause", "--agent", "inbox-bot"], env);
    await run(["pause", "--all"], env);

    expect(await out("agent", "list")).toBe(
      "NAME         OWNER  STATUS                    TOKEN EXPIRES (UTC)  ADDED (UTC)\n" +
        `forever-bot  owner  active                    never                ${SHORT}\n` +
        `inbox-bot    owner  active                    ${SHORT}     ${SHORT}\n` +
        `old-bot      owner  revoked ${SHORT}                       ${SHORT}\n`,
    );
    const agent = (name: string, revokedAt: string | null, tokenExpiresAt: string | null) => ({
      id: idOf("agt"),
      name,
      ownerId: idOf("usr"),
      owner: "owner",
      createdAt: AT,
      revokedAt,
      hasToken: revokedAt === null,
      tokenExpiresAt,
    });
    expect(await out("agent", "list", "--json")).toBe(
      asJson([
        agent("forever-bot", null, null),
        agent("inbox-bot", null, AT),
        agent("old-bot", AT, null),
      ]),
    );

    expect(await out("account", "list")).toBe(
      "ALIAS       PROVIDER  OWNER  STATUS              CREDENTIAL\n" +
        "gh-work     github    owner  ready\n" +
        "gmail-work  gmail     owner  sign in needed\n" +
        "slack-work  slack     owner  reconnect required\n",
    );
    const account = (alias: string, provider: string, status: string) => ({
      id: idOf("acc"),
      alias,
      provider,
      ownerId: idOf("usr"),
      owner: "owner",
      status,
      credentialDelivery: null,
      unhideable: [],
      cli: null,
      binaryMissing: null,
    });
    expect(await out("account", "list", "--json")).toBe(
      asJson([
        account("gh-work", "github", "active"),
        account("gmail-work", "gmail", "sign_in_needed"),
        account("slack-work", "slack", "reconnect_required"),
      ]),
    );

    expect(await out("pause", "list")).toBe(
      "SCOPE  WHAT        SINCE (UTC)       BY\n" +
        `agent  inbox-bot   ${SHORT}  admin-socket\n` +
        `all    everything  ${SHORT}  admin-socket\n`,
    );
    expect(await out("pause", "list", "--json")).toBe(
      asJson([
        {
          scope: "agent",
          target: idOf("agt"),
          targetName: "inbox-bot",
          pausedBy: "admin-socket",
          pausedAt: AT,
        },
        {
          scope: "global",
          target: "",
          targetName: "everything",
          pausedBy: "admin-socket",
          pausedAt: AT,
        },
      ]),
    );

    const status = await out("status");
    expect(status).toContain("heel   vtest  ● running  http://localhost:7301");
    expect(status).toContain(
      "    ! No passkey yet, so nobody can approve: heel user enroll owner\n",
    );
    // The summary, with what depends on this host's sandbox masked.
    const summary = status
      .slice(status.indexOf("  Agents"))
      .replace(/^ {2}Code mode .*$/m, "  Code mode  <state>")
      .replace(/^ {2}heel run .*$/m, "  heel run   <state>");
    expect(summary).toBe(
      [
        "  Agents     2",
        "  Accounts   3  1 to sign in, 1 to reconnect",
        "  Waiting    nothing",
        "  Requests   nothing",
        "  Paused     agent inbox-bot, everything",
        "  Passkeys   0",
        "  Devices    0",
        "  Code mode  <state>",
        "  heel run   <state>",
        "  Scripts    nothing",
        "",
        "",
      ].join("\n"),
    );
  });

  it("approvals list: standing approvals by scope, live or revoked", async () => {
    const home = heelHome();
    const h = approvalHarness({ owner: oneRule("{ action: email.send }", "ask") });
    const server = await startAdminServer({
      path: join(home, "run", "admin.sock"),
      handle: createAdminHandler({
        db: h.t.db,
        orgId: h.t.orgId,
        vault: null,
        version: "test",
        publicUrl: new URL("https://heel.example.com"),
        now: () => h.clock.now,
      }),
      log: createLogger("silent"),
    });
    onTestFinished(() => server.close());
    const env = { HEEL_HOME: home };
    const out = async (...argv: string[]) => masked((await run(argv, env)).stdout);

    expect(await out("approvals", "list")).toBe("No standing approvals.\n");
    expect(await out("approvals", "list", "--json")).toBe("[]\n");

    // Each call differs, so no standing approval made here covers the next one.
    const standing = async (scope: "exact_call" | "rule", subject: string) => {
      const pending = pendingId(await h.call({ args: { ...SEND, subject } }));
      const decided = h.decide(pending, "approve", { standing: { scope, duration: "1d" } });
      if (!decided.ok || decided.standingApprovalId === null) throw new Error("no standing");
      return decided.standingApprovalId;
    };
    await standing("exact_call", "Q3");
    // The list is newest first; a later clock keeps that order from resting on a tie.
    h.clock.advance(60_000);
    const revoked = await standing("rule", "Q4");
    expect(await out("approvals", "revoke", revoked)).toMatch(
      new RegExp(`^✓ Revoked standing approval ${idOf("sta")}\n {2}On {2}heel at .+\n$`),
    );

    expect(await out("approvals", "list")).toBe(
      "ID                          AGENT      ACCOUNT     COVERS           STATUS (UTC)\n" +
        `${idOf("sta")}  inbox-bot  gmail-work  the rule         revoked ${SHORT}\n` +
        `${idOf("sta")}  inbox-bot  gmail-work  this exact call  until ${SHORT}\n`,
    );
    const approval = (scope: string, revokedAt: string | null) => ({
      id: idOf("sta"),
      agent: "inbox-bot",
      account: "gmail-work",
      scope,
      covers: "email.send",
      rule: { name: null, file: "rules/owner.yaml", line: 2 },
      createdAt: AT,
      expiresAt: AT,
      revokedAt,
    });
    expect(await out("approvals", "list", "--json")).toBe(
      asJson([approval("rule", AT), approval("exact_call", null)]),
    );
  });
});
