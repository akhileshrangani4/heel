import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadRuleFiles, loadRuleSet } from "../../src/config/rules.ts";
import { RulesHolder } from "../../src/config/rules-reload.ts";
import { effectiveDecision } from "../../src/core/rules/evaluate.ts";
import { oneRule, run } from "./helpers.ts";
import { allowSends, home, paths, send, useRulesHome, writeOrg, writeOwner } from "./rules-home.ts";

useRulesHome();

/** The rules a load gave; a load that failed fails the test with its issues. */
function loadOk() {
  const loaded = loadRuleSet(paths);
  if (!loaded.ok) throw new Error(loaded.message);
  return loaded;
}

/** The issues a failed load reports, as `file:line: message` relative to `$HEEL_HOME`. */
function loadIssues(): string[] {
  const loaded = loadRuleSet(paths);
  if (loaded.ok) throw new Error("expected the load to fail");
  return loaded.issues.map(
    (issue) => `${issue.file.replace(`${home}/`, "")}:${issue.line}: ${issue.message}`,
  );
}

describe("loading rules files", () => {
  it("loads the org file and one file per owner, named relative to $HEEL_HOME", () => {
    writeOrg(oneRule("{ recipients: { any_domain_in: [rival.com] } }", "deny"));
    writeOwner("alice", allowSends);
    writeOwner("bob", oneRule("{}", "ask"));
    const loaded = loadOk();
    expect(loaded.files).toEqual([
      { file: "org-rules.yaml", layer: "org", rules: 1, hide: 0 },
      { file: "rules/alice.yaml", layer: "owner", user: "alice", rules: 1, hide: 0 },
      { file: "rules/bob.yaml", layer: "owner", user: "bob", rules: 1, hide: 0 },
    ]);
    expect([...loaded.set.owners.keys()]).toEqual(["alice", "bob"]);
    expect(loaded.set.org?.rules[0]?.ref.file).toBe("org-rules.yaml");
  });

  it("treats a missing org file and a missing rules/ directory as no rules, so every call is denied", () => {
    const loaded = loadOk();
    expect(loaded.files).toEqual([]);
    expect(run(loaded.set, send).verdict).toMatchObject({
      decision: "deny",
      reason: "no_rule_matched",
    });
  });

  it("skips hidden files and editor leftovers, and warns about a .yml file", () => {
    writeOwner("alice", allowSends);
    writeOwner("alice", "not: [valid", "alice.yaml~");
    writeOwner("alice", "not: [valid", ".alice.yaml.swp");
    writeOwner("carol", allowSends, "carol.yml");
    const loaded = loadOk();
    expect([...loaded.set.owners.keys()]).toEqual(["alice"]);
    expect(loaded.warnings.map((w) => w.message)).toEqual(["ignored: rules files end in .yaml"]);
    expect(loaded.warnings[0]?.file).toBe(join(paths.ownersDir, "carol.yml"));
  });

  it("reports malformed YAML with its file and line", () => {
    writeOwner("alice", "rules:\n  - match: { action: email.send\n    then: allow\n");
    const [issue, ...rest] = loadIssues();
    expect(rest).toEqual([]);
    expect(issue).toMatch(/^rules\/alice\.yaml:\d+: /);
  });

  it("reports a schema error at the line of the offending key", () => {
    writeOwner("alice", "rules:\n  - match: { action: email.send }\n    then: maybe\n");
    expect(loadIssues()).toEqual([expect.stringMatching(/^rules\/alice\.yaml:3: /)]);
  });

  it("reports an unknown match key as a load error at its line", () => {
    writeOwner("alice", "rules:\n  - then: allow\n    match:\n      acount: gmail-work\n");
    expect(loadIssues()).toEqual([expect.stringMatching(/^rules\/alice\.yaml:4: /)]);
  });

  it("reports shape and compile problems in one load", () => {
    writeOwner(
      "alice",
      [
        "rules:",
        "  - name: twice",
        "    match: { acount: gmail-work }",
        "    then: allow",
        "  - match: {}",
        "    then: maybe",
        "  - name: twice",
        "    match: {}",
        "    then: deny",
        "",
      ].join("\n"),
    );
    const issues = loadIssues();
    // Line 3: an unknown match key (compile); line 6: a bad `then` (shape);
    // a duplicate name (compile), at the second rule named twice.
    expect(issues.map((issue) => issue.split(":")[1])).toEqual(["3", "6", "7"]);
    expect(issues.join("\n")).toMatch(/acount/);
  });

  it("rejects duplicate keys instead of letting the last one win", () => {
    writeOwner("alice", "rules:\n  - match: {}\n    then: deny\n    then: allow\n");
    expect(loadIssues()).toEqual([expect.stringMatching(/^rules\/alice\.yaml:4: /)]);
  });

  it("reports every problem in every file at once", () => {
    writeOrg(oneRule("{}", "allow"));
    writeOwner("alice", "rules:\n  - match: {}\n    then: maybe\n");
    writeOwner("bob", allowSends);
    expect(loadIssues()).toEqual([
      "org-rules.yaml:3: org rules can only deny or ask (I-12)",
      expect.stringMatching(/^rules\/alice\.yaml:3: /),
    ]);
  });
});

describe("RulesHolder", () => {
  it("denies every call until a valid set has loaded", () => {
    writeOwner("alice", "rules: [");
    const holder = new RulesHolder(paths);
    const outcome = holder.reload();
    expect(outcome).toMatchObject({ ok: false, keptLastGood: false });
    expect(holder.set).toBeNull();
    expect(run(holder.set, send).verdict).toMatchObject({ reason: "rules_unavailable" });
  });

  it("keeps the last good set when a reload is invalid, and reports why", () => {
    writeOwner("alice", allowSends);
    const holder = new RulesHolder(paths);
    expect(holder.reload().ok).toBe(true);
    const good = holder.set;

    writeOwner("alice", "rules:\n  - match: { action: email.send }\n    then: maybe\n");
    const outcome = holder.reload();
    expect(outcome).toMatchObject({ ok: false, keptLastGood: true, heldOwners: ["alice"] });
    expect(holder.set?.owners.get("alice")).toBe(good?.owners.get("alice"));
    expect(holder.lastError?.issues[0]?.file).toBe(join(paths.ownersDir, "alice.yaml"));
    expect(effectiveDecision(run(holder.set, send))).toBe("allow");
  });

  it("holds back only the invalid owner's file; everyone else's edits apply", () => {
    writeOwner("alice", allowSends);
    writeOwner("bob", allowSends);
    const holder = new RulesHolder(paths);
    holder.reload();

    // Bob tightens his rules while Alice's file is broken.
    writeOwner("alice", "rules: [");
    writeOwner("bob", oneRule("{ action: email.send }", "deny"));
    const outcome = holder.reload();
    expect(outcome).toMatchObject({ ok: false, keptLastGood: true, heldOwners: ["alice"] });
    expect(holder.lastError?.issues[0]?.file).toBe(join(paths.ownersDir, "alice.yaml"));
    expect(effectiveDecision(run(holder.set, send, { owner: "alice" }))).toBe("allow");
    expect(effectiveDecision(run(holder.set, send, { owner: "bob" }))).toBe("deny");
    expect(holder.loaded?.files.map((file) => file.file).sort()).toEqual([
      "rules/alice.yaml",
      "rules/bob.yaml",
    ]);

    // Fixing Alice's file applies it and clears the error.
    writeOwner("alice", oneRule("{ action: email.send }", "ask"));
    expect(holder.reload().ok).toBe(true);
    expect(holder.lastError).toBeNull();
    expect(effectiveDecision(run(holder.set, send, { owner: "alice" }))).toBe("ask");
  });

  it("applies a valid org edit alongside a held-back owner file", () => {
    writeOrg(oneRule("{ action: email.remove }", "deny"));
    writeOwner("alice", allowSends);
    const holder = new RulesHolder(paths);
    holder.reload();

    writeOrg(oneRule("{ action: email.send }", "deny"));
    writeOwner("alice", "rules: [");
    expect(holder.reload()).toMatchObject({ ok: false, heldOwners: ["alice"] });
    expect(effectiveDecision(run(holder.set, send, { owner: "alice" }))).toBe("deny");
  });

  it("keeps the whole last good set when the org file is invalid", () => {
    writeOrg(oneRule("{ action: email.remove }", "deny"));
    writeOwner("alice", allowSends);
    const holder = new RulesHolder(paths);
    holder.reload();
    const good = holder.set;

    writeOrg("rules: [");
    writeOwner("alice", oneRule("{ action: email.send }", "deny"));
    expect(holder.reload()).toMatchObject({ ok: false, keptLastGood: true, heldOwners: [] });
    expect(holder.set).toBe(good);
    expect(effectiveDecision(run(holder.set, send, { owner: "alice" }))).toBe("allow");
  });

  it("leaves a new owner's invalid file out, as before it existed", () => {
    writeOwner("alice", allowSends);
    const holder = new RulesHolder(paths);
    holder.reload();

    writeOwner("bob", "rules: [");
    expect(holder.reload()).toMatchObject({ ok: false, heldOwners: ["bob"] });
    expect(holder.set?.owners.has("bob")).toBe(false);
    expect(effectiveDecision(run(holder.set, send, { owner: "alice" }))).toBe("allow");
  });

  it("swaps in a valid edit and clears the last error", () => {
    writeOwner("alice", allowSends);
    const holder = new RulesHolder(paths);
    holder.reload();
    writeOwner("alice", "rules: [");
    holder.reload();
    writeOwner("alice", oneRule("{ action: email.send }", "deny"));
    expect(holder.reload().ok).toBe(true);
    expect(holder.lastError).toBeNull();
    expect(effectiveDecision(run(holder.set, send))).toBe("deny");
  });

  it("leaves the set unchanged and throws when loading fails for a reason other than the rules", () => {
    writeOwner("alice", allowSends);
    let fail = false;
    const holder = new RulesHolder(paths, (p) => {
      if (fail) throw new Error("disk on fire");
      return loadRuleFiles(p);
    });
    holder.reload();
    const good = holder.set;
    fail = true;
    expect(() => holder.reload()).toThrow("disk on fire");
    expect(holder.set).toBe(good);
  });
});
