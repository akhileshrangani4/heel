import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadRuleSet, rulesPaths } from "../../src/config/rules.ts";
import { hidingFor, UNSURE_JUDGE } from "../../src/core/hide.ts";
import { hideEntriesFor } from "../../src/core/rules/evaluate.ts";
import { hideEntryKey } from "../../src/core/rules/hide-entry.ts";
import { hiddenLog } from "../../src/gateway/pipeline/hidden-log.ts";
import { FakeGmail, GMAIL_TEST_TOKEN } from "../helpers/fake-gmail.ts";
import { type HumanPlaneHarness, humanPlaneHarness } from "../helpers/human-plane.ts";
import { captureLogger } from "../helpers/log.ts";
import { addAccount, tempDir } from "../helpers/store.ts";

/**
 * What a hide entry hid, for the account's owner only, with sender and
 * subject read live (ADR 0010), and "Unhide this sender" as a rules change
 * saved with a passkey.
 */

const OWN = `rules:
  - match: { kind: read }
    then: allow
hide:
  - email: { looks_like: [password_reset] }
`;
const ORG = `hide:
  - email: { from: { any_domain_in: [family.example] } }
`;
const OWN_KEY = hideEntryKey({ looks_like: ["password_reset"] });
const ORG_KEY = hideEntryKey({ from: { any_domain_in: ["family.example"] } });

function setUp() {
  const home = tempDir("heel-hidden-web-");
  const paths = rulesPaths(home);
  mkdirSync(paths.ownersDir);
  const file = join(paths.ownersDir, "owner.yaml");
  writeFileSync(file, OWN);
  writeFileSync(paths.orgFile, ORG);
  const gmail = new FakeGmail().add(
    {
      id: "m1",
      threadId: "t1",
      from: "Apple <receipts@apple.example>",
      subject: "Your receipt",
      text: "Thanks",
    },
    { id: "m2", threadId: "t2", from: "Sarah <sarah@family.example>", subject: "Dinner" },
  );
  const h = humanPlaneHarness({ rulesHome: home, hiddenFetch: gmail.fetch });
  const accountId = addAccount(h.t, "gmail-hidden", "gmail");
  h.vault.put(accountId, { type: "oauth", accessToken: GMAIL_TEST_TOKEN, refreshToken: "r" });
  // Rows written the way the pipeline writes them, from the rules as heel loads them.
  const loaded = loadRuleSet(paths);
  if (!loaded.ok) throw new Error("rules must load");
  const { logger } = captureLogger();
  const hiding = hidingFor(
    hideEntriesFor(loaded.set, "owner"),
    UNSURE_JUDGE,
    hiddenLog(
      { db: h.t.db, log: logger, now: () => h.clock.now },
      { id: accountId, orgId: h.t.orgId, ownerId: h.t.ownerId, provider: "gmail" },
    ),
  );
  const message = (id: string, from: string) => ({ id, from, to: [], subject: "", labels: [] });
  hiding.isHidden(message("m1", "receipts@apple.example"));
  hiding.isHidden(message("deleted", "someone@else.example"));
  hiding.isHidden(message("m2", "sarah@family.example"));
  return { h, file };
}

async function page(
  h: HumanPlaneHarness,
  as: Awaited<ReturnType<HumanPlaneHarness["signIn"]>>,
  file: string,
  key: string,
) {
  const query = new URLSearchParams({ file, entry: key });
  return (await h.fetch(`/rules/hidden?${query.toString()}`, { as })).text();
}

describe("what a hide entry hid", () => {
  it("shows the owner each message, read live, and mail since deleted", async () => {
    const { h } = setUp();
    const owner = await h.signIn(await h.enroll());
    const text = await page(h, owner, "rules/owner.yaml", OWN_KEY);
    expect(text).toContain("Your receipt");
    expect(text).toContain("receipts@apple.example");
    expect(text).toContain("No longer in the mailbox");
    expect(text).toContain("Uncertain");
    expect(text).toContain("Unhide this sender");
  });

  it("links each entry from the Rules page", async () => {
    const { h } = setUp();
    const owner = await h.signIn(await h.enroll());
    const rules = await (await h.fetch("/rules", { as: owner })).text();
    expect(rules).toContain("3 messages hidden from agents in the last 30 days.");
    expect(rules).toContain("2 hidden");
    expect(rules).toContain("An org hide entry: 1 hidden");
  });

  it("shows an org entry's hits to the account's owner, with no unhide", async () => {
    const { h } = setUp();
    const owner = await h.signIn(await h.enroll());
    const text = await page(h, owner, "org-rules.yaml", ORG_KEY);
    expect(text).toContain("Dinner");
    expect(text).toContain("from anyone at family.example");
    expect(text).not.toContain("Unhide this sender");
  });

  it("shows nobody else the owner's hidden mail", async () => {
    const { h } = setUp();
    await h.enroll();
    h.addUser("bob", "admin");
    const bob = await h.signIn(await h.enroll("bob"));
    for (const [file, key] of [
      ["rules/owner.yaml", OWN_KEY],
      ["org-rules.yaml", ORG_KEY],
    ] as const) {
      const text = await page(h, bob, file, key);
      expect(text).toContain("Nothing hidden in the last 30 days.");
      expect(text).not.toContain("Your receipt");
      expect(text).not.toContain("Dinner");
    }
  });

  it("unhides a sender: previewed in words, saved with a passkey, written as except", async () => {
    const { h, file } = setUp();
    const owner = await h.signIn(await h.enroll());
    const text = await page(h, owner, "rules/owner.yaml", OWN_KEY);
    const link = /href="(\/rules\?op=unhide[^"]+)"/.exec(text)?.[1]?.replaceAll("&amp;", "&");
    if (link === undefined) throw new Error("no unhide link");
    const preview = await (await h.fetch(link, { as: owner })).text();
    expect(preview).toContain("Updated hide entry:");
    expect(preview).toContain("except email from receipts@apple.example");
    expect(preview).toContain('data-heel-ceremony="save-rules"');
    const s = saveOf(preview);
    const done = await h.ceremony(owner, { url: "/rules/challenge", body: s }, "/rules/confirm", {
      text: s.text,
    });
    expect(done.status).toBe(200);
    expect(readFileSync(file, "utf8")).toContain("except: [ { from: receipts@apple.example } ]");
  });
});

/** The text and hashes a preview page carries to its Save button. */
function saveOf(text: string) {
  const body = /<textarea name="text" hidden>([\s\S]*?)<\/textarea>/.exec(text)?.[1];
  const before = /data-before="([0-9a-f]+)"/.exec(text)?.[1];
  const after = /data-after="([0-9a-f]+)"/.exec(text)?.[1];
  if (body === undefined || before === undefined || after === undefined) {
    throw new Error("no Save on the page");
  }
  const unescaped = body
    .replace(/^\n/, "")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
  return { text: unescaped, before, after };
}
