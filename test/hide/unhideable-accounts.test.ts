import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { formatCheckReport } from "../../src/cli/rules-report.ts";
import type { HideGapAccount } from "../../src/core/rules/hide-gaps.ts";
import { unhideableOperations } from "../../src/definitions/http/unhideable.ts";
import { logRulesOutcome } from "../../src/serve/rules.ts";
import { accounts } from "../../src/store/schema/org.ts";
import { hideGapNote } from "../../src/web/ui/hide-gap-note.ts";
import { humanPlaneHarness } from "../helpers/human-plane.ts";
import { captureLogger } from "../helpers/log.ts";
import { compileRules } from "../helpers/pipeline.ts";
import { addAccount } from "../helpers/store.ts";

/**
 * A hide entry can't reach into a response whose shape heel doesn't know: an
 * HTTP operation with no `x-heel-hide` mapping. `heel rules check`, the log
 * when rules load and the connections page all say which account that is.
 * Information only: rules still load and decide as before.
 */

const HIDE = 'hide:\n  - email: { from: { any_of: ["sarah@example.com"] } }\n';
const RULES_ONLY = "rules:\n  - match: { kind: read }\n    then: allow\n";
const MAPPING = { items: "$.messages[*]", from: "$.from" };

/** An HTTP account's settings with these operations. */
function httpSettings(operations: Record<string, unknown>[]): Record<string, unknown> {
  return {
    transport: "http",
    baseUrl: "https://api.example.com",
    auth: { type: "bearer" },
    operations,
  };
}

const FOUR_UNMAPPED = httpSettings([
  { method: "GET", template: "/messages", kind: "read", hide: MAPPING },
  { method: "GET", template: "/threads", kind: "read" },
  { method: "GET", template: "/threads/{id}", kind: "read" },
  { method: "GET", template: "/contacts" },
  { method: "GET", template: "/drafts", operationId: "listDrafts" },
  { method: "POST", template: "/messages", kind: "write" },
]);

function account(settings: Record<string, unknown>, alias = "my-api"): HideGapAccount {
  return { alias, owner: "owner", unhideable: unhideableOperations(settings) };
}

function checkReport(ownerYaml: string, accountList: HideGapAccount[]): string {
  const set = compileRules({ owner: ownerYaml });
  return formatCheckReport({ set, files: [], warnings: [] }, accountList);
}

describe("hide entries an account's responses can't take (I-46)", () => {
  it("I-46: counts the operations with no x-heel-hide mapping, leaving out writes", () => {
    expect(unhideableOperations(FOUR_UNMAPPED)).toEqual([
      "GET /threads",
      "GET /threads/{id}",
      "GET /contacts",
      "GET /drafts",
    ]);
    expect(unhideableOperations({ transport: "mcp", url: "https://x.example" })).toEqual([]);
  });

  it("I-46: heel rules check warns with the exact sentence, and with 1 operation in the singular", () => {
    const report = checkReport(HIDE, [account(FOUR_UNMAPPED)]);
    expect(report).toContain(
      'warning: your hide: section can\'t hide anything from "my-api". 4 of its operations have no x-heel-hide mapping, so agents see those responses in full.\n',
    );
    const one = checkReport(HIDE, [
      account(httpSettings([{ method: "GET", template: "/items" }]), "one-api"),
    ]);
    expect(one).toContain(
      'warning: your hide: section can\'t hide anything from "one-api". 1 of its operations has no x-heel-hide mapping, so agents see that response in full.\n',
    );
  });

  it("I-46: no warning when the rules have no hide entries", () => {
    expect(checkReport(RULES_ONLY, [account(FOUR_UNMAPPED)])).not.toContain("x-heel-hide");
  });

  it("I-46: no warning when every operation has a mapping", () => {
    const mapped = httpSettings([
      { method: "GET", template: "/messages", kind: "read", hide: MAPPING },
      { method: "POST", template: "/messages", kind: "write" },
    ]);
    expect(checkReport(HIDE, [account(mapped)])).not.toContain("x-heel-hide");
  });

  it("I-46: another owner's hide entries don't warn about this account", () => {
    const theirs = { ...account(FOUR_UNMAPPED), owner: "alice" };
    expect(checkReport(HIDE, [theirs])).not.toContain("x-heel-hide");
  });

  it("I-46: the rules-load log warns, and the rules still load", () => {
    const { logger, output } = captureLogger();
    const set = compileRules({ owner: HIDE });
    logRulesOutcome(logger, { ok: true, loaded: { set, files: [], warnings: [] } }, () => [
      account(FOUR_UNMAPPED),
    ]);
    const lines = output()
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines.find((line) => line["msg"] === "rules loaded")).toBeDefined();
    expect(lines.find((line) => line["code"] === "hide_unenforceable")).toMatchObject({
      level: 40,
      account: "my-api",
      msg: 'your hide: section can\'t hide anything from "my-api". 4 of its operations have no x-heel-hide mapping, so agents see those responses in full.',
    });
  });

  it("I-46: the connections page notes the account and lists which operations", async () => {
    const h = humanPlaneHarness();
    const id = addAccount(h.t, "my-api", "http");
    h.t.db.update(accounts).set({ settings: FOUR_UNMAPPED }).where(eq(accounts.id, id)).run();
    addAccount(h.t, "gh", "github");
    const owner = await h.signIn(await h.enroll());

    h.rules.set = compileRules({ owner: HIDE });
    const page = await (await h.fetch("/connections", { as: owner })).text();
    expect(page).toContain(
      "Your rules can&#39;t hide anything in 4 of this account&#39;s responses. Agents see them in full.",
    );
    expect(page).toContain("See which</summary>");
    for (const op of ["GET /threads", "GET /threads/{id}", "GET /contacts", "GET /drafts"]) {
      expect(page).toContain(`<li class="mono">${op}</li>`);
    }
    expect(page.match(/data-hide-gap/g)).toHaveLength(1);

    h.rules.set = compileRules({ owner: RULES_ONLY });
    const without = await (await h.fetch("/connections", { as: owner })).text();
    expect(without).not.toContain("data-hide-gap");
  });

  it("I-46: the web note says 1 response in the singular, and nothing with none", () => {
    expect(String(hideGapNote(["GET /items"]))).toContain(
      "Your rules can&#39;t hide anything in 1 of this account&#39;s responses. Agents see it in full.",
    );
    expect(hideGapNote([])).toBe("");
  });
});
