import { lineDiff } from "../../../drafting/draft.ts";
import { applyEdit, rulesCheck, textHash, viewRules } from "../../../proposals/edit.ts";
import { ruleHistoryPage } from "../rule-history.ts";
import { type RulesPreview, rulesEditorPage } from "../rules-editor.ts";
import { ago, LONG_AGENT, LONG_PERSON, story } from "./edge-stories.ts";
import { NOW } from "./fixtures.ts";
import { RULES_DISPLAY, RULES_TEXT, rulesFile } from "./rules-fixtures.ts";
import type { Story } from "./story.ts";

/** A rule with a long match, a long name, and enough of them to need scrolling. */
const LONG_RULES_TEXT = `rules:
  - name: customer-success-sends-to-every-approved-vendor-domain-ask-first
    match:
      action: email.send
      recipients:
        all_domain_in: [vendor.com, supplier.example.co.uk, procurement.partner-network.example.org, logistics.example.net]
        max: 25
    then: ask
${Array.from(
  { length: 24 },
  (_, i) => `  - name: label-rule-${String(i + 1)}
    match: { action: email.label }
    then: ${i % 3 === 0 ? "allow" : i % 3 === 1 ? "ask" : "deny"}
`,
).join("")}`;

/** A preview of a change that would leave the file broken. */
function brokenPreview(): RulesPreview {
  const edit = { kind: "replace", text: RULES_TEXT.replace("then: deny", "then: maybe") } as const;
  const after = edit.text;
  return {
    edit,
    text: after,
    before: textHash(RULES_TEXT),
    after: textHash(after),
    diff: lineDiff(RULES_TEXT, after),
    ...rulesCheck(after, RULES_DISPLAY),
    trusted: true,
    unchanged: false,
    view: viewRules(after, RULES_DISPLAY),
  };
}

/** A change opened from a link, not the person's own Rules page: no Save. */
function untrustedPreview(): RulesPreview {
  const edit = { kind: "remove-rule", index: 0 } as const;
  const after = applyEdit(RULES_TEXT, edit);
  if (!after.ok) throw new Error(after.problem);
  return {
    edit,
    text: after.text,
    before: textHash(RULES_TEXT),
    after: textHash(after.text),
    diff: lineDiff(RULES_TEXT, after.text),
    ...rulesCheck(after.text, RULES_DISPLAY),
    trusted: false,
    unchanged: false,
    view: viewRules(after.text, RULES_DISPLAY),
  };
}

const LONG_DIFF = `--- rules/alexandria-catherine-montgomery-worthington.yaml\n+++ rules/alexandria-catherine-montgomery-worthington.yaml\n@@\n+ - name: customer-success-sends-to-every-approved-vendor-domain-ask-first\n+   match: { action: email.send, recipients: { all_domain_in: [vendor.com, supplier.example.co.uk, procurement.partner-network.example.org], max: 25 } }\n+   then: ask\n`;

/** Edge states for Rules and Rule history: a big rules file, broken and untrusted previews, long names. */
export const RULES_EDGE_STORIES: readonly Story[] = [
  // Rules
  story(
    "rules",
    "long",
    "A long rule, 25 rules, a long file name and a problem from the last try",
    "Rules",
    "rules",
    () =>
      rulesEditorPage({
        file: {
          display: "rules/alexandria-catherine-montgomery-worthington-the-third-of-london.yaml",
          text: LONG_RULES_TEXT,
          view: viewRules(LONG_RULES_TEXT, RULES_DISPLAY),
        },
        preview: null,
        problem:
          "That link is out of date: your rules file changed since it was made (rules/alexandria-catherine-montgomery-worthington-the-third-of-london.yaml).",
        saved: null,
        csrfToken: "csrf_preview",
      }),
  ),
  story(
    "rules",
    "preview-broken",
    "Before you save: the change wouldn't load",
    "Rules",
    "rules",
    () =>
      rulesEditorPage({
        file: rulesFile(RULES_TEXT),
        preview: brokenPreview(),
        problem: null,
        saved: null,
        csrfToken: "csrf_preview",
      }),
  ),
  story("rules", "preview-link", "A change opened from a link: no Save", "Rules", "rules", () =>
    rulesEditorPage({
      file: rulesFile(RULES_TEXT),
      preview: untrustedPreview(),
      problem: null,
      saved: null,
      csrfToken: "csrf_preview",
    }),
  ),
  story("rules", "preview-unchanged", "A change that changes nothing", "Rules", "rules", () =>
    rulesEditorPage({
      file: rulesFile(RULES_TEXT),
      preview: { ...untrustedPreview(), unchanged: true, trusted: true },
      problem: null,
      saved: null,
      csrfToken: "csrf_preview",
    }),
  ),

  // Rule history
  story(
    "rule-history",
    "long",
    "A long file name and long changed lines",
    "Rule history",
    "rule-history",
    () =>
      ruleHistoryPage({
        changes: [
          {
            id: "rc_1",
            file: "rules/alexandria-catherine-montgomery-worthington-the-third-of-london.yaml",
            at: ago(2 * 3_600_000),
            source: "proposal",
            agent: LONG_AGENT,
            origin: "heel",
            proposalId: "prp_1",
            decidedBy: LONG_PERSON,
            diff: lineDiff("rules: []\n", LONG_DIFF),
          },
        ],
        now: NOW,
        everyone: true,
      }),
  ),
];
