import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { restore } from "../../src/web/routes/request-with-rules.ts";
import { tempDir } from "../helpers/store.ts";
import { MAIL_SENDS, NO_MERGE, ruleOf, setUp } from "./with-rules-helpers.ts";

/**
 * What the owner is shown on a connection's page with the agent's proposal
 * (#257): which accounts each rule applies to, where it lands in the file,
 * and what the one passkey adds.
 */

const EVERYTHING = ruleOf({ name: "everything", match: {} }, "allow");
const ISSUES_ASK = ruleOf(
  { name: "issues-ask", match: { provider: "github", tool: "create_issue" } },
  "ask",
);

/** The page's text between one heading and the next. */
function under(page: string, heading: string): string {
  const start = page.indexOf(`>${heading}</h3>`);
  expect(start).toBeGreaterThan(-1);
  const next = page.indexOf("<h3", start + 1);
  if (next === -1) return page.slice(start);
  return page.slice(start, next);
}

async function pageFor(rules: Record<string, unknown>[]) {
  const { h, github } = setUp({ rules });
  const owner = await h.signIn(await h.enroll());
  return (await h.fetch(`/requests/${github}`, { as: owner })).text();
}

describe("the rules on a connection's page, by the accounts they apply to", () => {
  it("I-57: a rule that names no account is under All accounts, not Other accounts", async () => {
    const page = await pageFor([NO_MERGE, EVERYTHING]);
    expect(under(page, "This account")).toContain("name: no-merge");
    expect(under(page, "All accounts")).toContain("name: everything");
    expect(page).not.toContain(">Other accounts</h3>");
  });

  it("I-57: the groups go this account, all accounts, then other accounts", async () => {
    const page = await pageFor([MAIL_SENDS, EVERYTHING, NO_MERGE]);
    const order = ["This account", "All accounts", "Other accounts"].map((h) =>
      page.indexOf(`>${h}</h3>`),
    );
    expect(order.every((at) => at > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(under(page, "Other accounts")).toContain("name: mail-sends-ask");
  });

  it("I-57: a provider rule under this account says it covers every account of that service", async () => {
    const page = await pageFor([ISSUES_ASK]);
    const here = under(page, "This account");
    expect(here).toContain("name: issues-ask");
    expect(here).toContain("All your GitHub accounts");
    // A rule naming the account itself carries no such label.
    expect(under(await pageFor([NO_MERGE]), "This account")).not.toContain("All your");
  });

  it("I-57: each rule is numbered by its place in the file, whatever group it shows in", async () => {
    // The agent's rules go first in the file, in its order: mail-sends-ask is #1, no-merge #2.
    const page = await pageFor([MAIL_SENDS, NO_MERGE]);
    expect(under(page, "Other accounts")).toMatch(/#1<\/span>[^<]*send/);
    expect(under(page, "This account")).toMatch(/#2<\/span>[^<]*merge/);
    expect(page).toContain("First match wins.");
  });

  it("I-57: the line under the button, shown, says what the passkey adds", async () => {
    const page = await pageFor([NO_MERGE, EVERYTHING, MAIL_SENDS]);
    expect(page).toContain("Connect + add rules");
    expect(page).toMatch(
      /<p id="request-passkey" class="ap-bar-note muted">\s*Adds 3 rules, 1 for all accounts, 1 for other accounts\.\s*<\/p>/,
    );
  });
});

describe("undoing a rules file write after a failed approval", () => {
  const BEFORE = "rules: []\n";
  const WROTE = "rules:\n  - name: no-merge\n";

  it("I-81: puts the file back while it holds exactly what heel wrote", () => {
    const file = join(tempDir("heel-restore-"), "owner.yaml");
    writeFileSync(file, WROTE);
    expect(restore(file, WROTE, BEFORE, true)).toBe("restored");
    expect(readFileSync(file, "utf8")).toBe(BEFORE);
  });

  it("I-81: removes a file heel created", () => {
    const file = join(tempDir("heel-restore-"), "owner.yaml");
    writeFileSync(file, WROTE);
    expect(restore(file, WROTE, "", false)).toBe("restored");
    expect(existsSync(file)).toBe(false);
  });

  it("I-81: leaves an owner's edit made after heel's write alone", () => {
    const file = join(tempDir("heel-restore-"), "owner.yaml");
    const theirs = `${WROTE}  - name: theirs\n`;
    writeFileSync(file, theirs);
    expect(restore(file, WROTE, BEFORE, true)).toBe("changed_since");
    expect(readFileSync(file, "utf8")).toBe(theirs);
  });
});
