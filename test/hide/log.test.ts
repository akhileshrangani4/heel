import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { exportAuditPage } from "../../src/audit/export.ts";
import { hidingFor, UNSURE_JUDGE } from "../../src/core/hide.ts";
import { hiddenLog, hiddenSealContext } from "../../src/gateway/pipeline/hidden-log.ts";
import { hiddenFor } from "../../src/store/hidden-messages.ts";
import { addPerson } from "../../src/store/people.ts";
import { KEY_BYTES } from "../../src/vault/crypto.ts";
import { Vault } from "../../src/vault/vault.ts";
import type { FakeMessage } from "../helpers/fake-gmail-mailbox.ts";
import { gmailPipeline } from "../helpers/gmail-pipeline.ts";
import { captureLogger } from "../helpers/log.ts";
import { addAccount, testStore } from "../helpers/store.ts";
import { compileFile } from "../rules/helpers.ts";

/** The owner's 30-day log of what heel hid (ADR 0010), as the pipeline writes it. */

const RULES = `rules:
  - match: { kind: read }
    then: allow
hide:
  - email: { from: { any_of: [sarah@example.com] } }
`;

const LUNCH: FakeMessage = {
  id: "msg-lunch",
  threadId: "t1",
  from: "Bob <bob@company.com>",
  to: "alice@company.com",
  subject: "Lunch?",
  text: "Free on Friday?",
};
const MOM: FakeMessage = {
  id: "hidden-msg-mom",
  threadId: "t1",
  from: "Sarah <sarah@example.com>",
  to: "alice@company.com",
  subject: "Family dinner",
  text: "Call me",
};

function setUp() {
  const h = gmailPipeline({ owner: RULES });
  h.gmail.add(LUNCH, MOM);
  return h;
}

function exported(h: ReturnType<typeof setUp>): string {
  return exportAuditPage(h.t.db, h.t.orgId, { afterId: 0, limit: 1000 }).lines.join("");
}

describe("the log of hidden messages", () => {
  it("I-41: records a list hide for the owner, and neither the agent nor the audit log sees it", async () => {
    const h = setUp();
    const result = await h.call("search", { query: "" });
    expect(result).toMatchObject({ status: "allowed", result: { hidden: { count: 1 } } });
    const rows = hiddenFor(h.t.db, h.t.ownerId, new Date());
    expect(rows).toMatchObject([
      { messageId: MOM.id, verdict: "matched", entryFile: "rules/owner.yaml", sealed: null },
    ]);
    for (const text of [JSON.stringify(result), exported(h)]) {
      expect(text).not.toContain(MOM.id);
      expect(text).not.toContain("sarah@example.com");
      expect(text).not.toContain("Family dinner");
    }
  });

  it("I-41: a repeated search keeps one row per message", async () => {
    const h = setUp();
    await h.call("search", { query: "" });
    await h.call("search", { query: "" });
    expect(h.hidden()).toEqual(["matched"]);
  });

  it("I-42: a hidden target is denied like a missing one, and only the hidden one is recorded", async () => {
    const h = setUp();
    const hidden = await h.call("get_message", { message_id: MOM.id });
    const missing = await h.call("get_message", { message_id: "nope" });
    expect(missing).toEqual(hidden);
    expect(hiddenFor(h.t.db, h.t.ownerId, new Date()).map((r) => r.messageId)).toEqual([MOM.id]);
  });

  it("records a message heel can't judge as uncertain, under no entry", async () => {
    const h = setUp();
    h.gmail.add({ ...LUNCH, id: "msg-unknown-label", labelIds: ["Label_unknown"] });
    await h.call("search", { query: "" });
    const rows = hiddenFor(h.t.db, h.t.ownerId, new Date());
    expect(rows.find((r) => r.messageId === "msg-unknown-label")).toMatchObject({
      verdict: "uncertain",
      entryFile: "",
      entryKey: "unjudged",
    });
  });
});

describe("hiddenLog", () => {
  const entries = compileFile(`rules: []\nhide:\n  - email: { from: x@y.example }\n`, "owner").hide;
  const candidate = {
    id: "hidden-msg-plans",
    from: "x@y.example",
    to: [],
    subject: "Secret plans",
    labels: [],
  };

  it("files the row under the account's owner, whoever's agent called", () => {
    const t = testStore();
    const bob = addPerson(t.db, t.orgId, "bob", new Date());
    if (!bob.ok) throw new Error(bob.message);
    const accountId = addAccount({ ...t, ownerId: bob.id }, "bob-mail", "gmail");
    const { logger } = captureLogger();
    const log = hiddenLog(
      { db: t.db, log: logger, now: () => new Date() },
      { id: accountId, orgId: t.orgId, ownerId: bob.id, provider: "gmail" },
    );
    hidingFor(entries, UNSURE_JUDGE, log).isHidden(candidate);
    expect(hiddenFor(t.db, bob.id, new Date())).toHaveLength(1);
    expect(hiddenFor(t.db, t.ownerId, new Date())).toEqual([]);
  });

  it("seals sender and subject on an HTTP account, bound to the row", () => {
    const t = testStore();
    const accountId = addAccount(t, "my-api", "http");
    const vault = Vault.open(t.db, { bytes: randomBytes(KEY_BYTES), source: "test" });
    const { logger } = captureLogger();
    const log = hiddenLog(
      { db: t.db, log: logger, now: () => new Date(), sealHidden: (c, p) => vault.sealBytes(c, p) },
      { id: accountId, orgId: t.orgId, ownerId: t.ownerId, provider: "http" },
    );
    hidingFor(entries, UNSURE_JUDGE, log).isHidden(candidate);
    const [row] = hiddenFor(t.db, t.ownerId, new Date());
    if (row?.sealed == null) throw new Error("expected a sealed row");
    expect(row.sealed.toString("utf8")).not.toContain("Secret");
    const opened = vault.openBytes(hiddenSealContext(row.id, accountId), row.sealed);
    expect(JSON.parse(opened.toString("utf8"))).toEqual({
      from: "x@y.example",
      subject: "Secret plans",
    });
  });

  it("a failed write is logged without the message, and the message stays hidden", () => {
    const t = testStore();
    const { logger, output } = captureLogger();
    const log = hiddenLog(
      { db: t.db, log: logger, now: () => new Date() },
      { id: "acc_gone", orgId: t.orgId, ownerId: t.ownerId, provider: "gmail" },
    );
    expect(hidingFor(entries, UNSURE_JUDGE, log).isHidden(candidate)).toBe(true);
    expect(output()).toContain("could not record a hidden message");
    expect(output()).not.toContain("Secret plans");
    expect(output()).not.toContain(candidate.id);
  });
});
