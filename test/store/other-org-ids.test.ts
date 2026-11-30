import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { rulesPaths } from "../../src/config/rules.ts";
import { applyProposal } from "../../src/proposals/decide.ts";
import { requestConnection } from "../../src/requests/connection.ts";
import { newId } from "../../src/store/ids.ts";
import { setUserEmail } from "../../src/store/notifications.ts";
import { addPerson } from "../../src/store/people.ts";
import { findProposal, saveProposal } from "../../src/store/proposals.ts";
import { noticeRuleFiles } from "../../src/store/rule-changes.ts";
import { agents } from "../../src/store/schema/org.ts";
import { ruleChanges } from "../../src/store/schema/rules.ts";
import { addOtherOrg, tempDir, testStore } from "../helpers/store.ts";
import { fakeSender, NOW, setUp } from "../notify/agent-requests-setup.ts";

/**
 * One heel can hold several orgs. A row in this org that names another org's
 * agent or person must not read that org's names, nor change its rows.
 */

describe("ids from another org", () => {
  it("a connection request's notification doesn't name another org's agent", async () => {
    const { t, notifierWith } = setUp();
    const other = addOtherOrg(t.db);
    const asked = requestConnection(
      t.db,
      { orgId: t.orgId, ownerId: t.ownerId, agentId: other.agentId },
      { service: "gmail", alias: "inbox-new", why: "so I can triage your mail" },
      NOW,
    );
    if (!asked.ok) throw new Error(asked.message);
    const email = fakeSender("email");
    const notifier = notifierWith([email.sender]);

    notifier.agentRequested(asked.requestId);
    await notifier.drain();

    expect(email.sent.map((s) => s.notice)).toMatchObject([
      { kind: "connection", agent: "An agent" },
    ]);
  });

  it("a notice in this org never goes to another org's person", async () => {
    const { t, agentId, notifierWith } = setUp();
    const other = addOtherOrg(t.db);
    setUserEmail(t.db, other.orgId, other.userName, "org-b@example.com");
    const asked = requestConnection(
      t.db,
      { orgId: t.orgId, ownerId: other.userId, agentId },
      { service: "gmail", alias: "inbox-new", why: "so I can triage your mail" },
      NOW,
    );
    if (!asked.ok) throw new Error(asked.message);
    const email = fakeSender("email");
    const notifier = notifierWith([email.sender]);

    notifier.agentRequested(asked.requestId);
    await notifier.drain();

    expect(email.sent).toEqual([]);
  });

  it("applying a proposal doesn't change another org's agent's work roots", () => {
    const t = testStore();
    const other = addOtherOrg(t.db);
    const id = newId("ruleProposal");
    saveProposal(
      t.db,
      {
        id,
        orgId: t.orgId,
        ownerId: t.ownerId,
        agentId: other.agentId,
        rules: [],
        hide: [],
        workdirs: [{ path: "/srv/org-a", why: null }],
        reason: null,
        origin: "agent",
        expiresAt: new Date(NOW.getTime() + 60 * 60_000),
      },
      NOW,
    );
    const proposal = findProposal(t.db, t.orgId, id);
    if (proposal === null) throw new Error("the proposal exists");
    const preview = {
      ok: true as const,
      before: "",
      after: "",
      sha: "signed",
      existing: 0,
      positions: [],
      workRoots: ["/srv/org-a"],
      added: ["/srv/org-a"],
    };

    applyProposal(t.db, proposal, "unused.yaml", preview, "signed", t.ownerId, NOW);

    const theirs = t.db
      .select({ workRoots: agents.workRoots })
      .from(agents)
      .where(eq(agents.id, other.agentId))
      .get();
    expect(theirs?.workRoots).toEqual([]);
  });

  it("a rules file changed outside heel is put down to this org's person of that name", () => {
    const t = testStore();
    // Names are unique only within an org: the other org's carol came first.
    const other = addOtherOrg(t.db, "carol");
    const carol = addPerson(t.db, t.orgId, "carol", NOW);
    if (!carol.ok) throw new Error(carol.message);
    const paths = rulesPaths(tempDir("heel-rules-"));
    mkdirSync(paths.ownersDir, { recursive: true });
    const file = join(paths.ownersDir, "carol.yaml");
    writeFileSync(file, "rules: []\n");
    noticeRuleFiles(t.db, t.orgId, paths, NOW);

    writeFileSync(file, "rules:\n  - match: {}\n    then: deny\n");
    noticeRuleFiles(t.db, t.orgId, paths, NOW);

    const [change, ...rest] = t.db.select().from(ruleChanges).all();
    expect(rest).toEqual([]);
    expect(change?.userId).not.toBe(other.userId);
    expect(change?.userId).toBe(carol.id);
  });
});
