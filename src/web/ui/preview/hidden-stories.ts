import { lineDiff } from "../../../drafting/draft.ts";
import { applyEdit, rulesCheck, textHash, viewRules } from "../../../proposals/edit.ts";
import { type HiddenItemView, hiddenPage } from "../hidden-page.ts";
import { rulesEditorPage } from "../rules-editor.ts";
import { story } from "./edge-stories.ts";
import { NOW } from "./fixtures.ts";
import { RULES_DISPLAY, RULES_TEXT, rulesFile } from "./rules-fixtures.ts";
import { ago, type Story } from "./story.ts";

/** What a hide entry hid, and leaving one sender out of it. */

const UNHIDE = "/rules?op=unhide&index=0&from=receipts%40apple.example&csrf=csrf_preview";

const ITEMS: HiddenItemView[] = [
  {
    account: "gmail-work",
    verdict: "uncertain",
    hiddenAt: ago(3_600_000),
    headers: {
      kind: "found",
      from: "Apple <receipts@apple.example>",
      subject: "Your receipt from Apple",
    },
    unhide: UNHIDE,
  },
  {
    account: "gmail-work",
    verdict: "matched",
    hiddenAt: ago(26 * 3_600_000),
    headers: { kind: "found", from: "no-reply@bank.example", subject: "Reset your password" },
    unhide: "/rules?op=unhide&index=0&from=no-reply%40bank.example&csrf=csrf_preview",
  },
  {
    account: "outlook",
    verdict: "matched",
    hiddenAt: ago(9 * 24 * 3_600_000),
    headers: { kind: "gone" },
    unhide: null,
  },
];

const hidden = (state: string, label: string, props: Partial<Parameters<typeof hiddenPage>[0]>) =>
  story("rules", state, label, "What heel hid", "rules", () =>
    hiddenPage({
      entry: "Hide email from anyone at family.example from every agent.",
      file: "rules/alice.yaml",
      unjudged: false,
      items: ITEMS,
      now: NOW,
      ...props,
    }),
  );

function unhidePreview() {
  const edit = { kind: "unhide", index: 0, from: "receipts@apple.example" } as const;
  const after = applyEdit(RULES_TEXT, edit);
  if (!after.ok) throw new Error(after.message);
  return {
    edit,
    text: after.text,
    before: textHash(RULES_TEXT),
    after: textHash(after.text),
    diff: lineDiff(RULES_TEXT, after.text),
    ...rulesCheck(after.text, RULES_DISPLAY),
    trusted: true,
    unchanged: false,
    view: viewRules(after.text, RULES_DISPLAY),
  };
}

export const HIDDEN_STORIES: readonly Story[] = [
  hidden("hidden", "What a hide entry hid: matched, uncertain and deleted mail", {}),
  hidden("hidden-org", "An org hide entry: its hits, and no unhide", {
    entry: "Hide email that looks like a password reset from every agent.",
    file: "org-rules.yaml",
    items: ITEMS.map((item) => ({ ...item, unhide: null })),
  }),
  hidden("hidden-unjudged", "Messages heel couldn't check", {
    unjudged: true,
    file: "",
    items: [
      {
        account: "gmail-work",
        verdict: "uncertain",
        hiddenAt: ago(5 * 3_600_000),
        headers: { kind: "unavailable" },
        unhide: null,
      },
    ],
  }),
  hidden("hidden-empty", "Nothing hidden in 30 days", { items: [] }),
  story("rules", "preview-unhide", "Before you save: leave one sender out", "Rules", "rules", () =>
    rulesEditorPage({
      file: rulesFile(RULES_TEXT),
      preview: unhidePreview(),
      problem: null,
      saved: null,
      csrfToken: "csrf_preview",
    }),
  ),
];
