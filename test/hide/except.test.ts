import { describe, expect, it } from "vitest";
import { type HideCandidate, hideVerdict, type LooksLikeJudge } from "../../src/core/hide.ts";
import { hideInWords } from "../../src/web/ui/hide-words.ts";
import { compileFile, loadErrors } from "../rules/helpers.ts";

function entries(hideYaml: string) {
  return compileFile(`rules: []\nhide:\n${hideYaml}`, "owner").hide;
}

function message(from: string): HideCandidate {
  return {
    id: "m1",
    from,
    to: ["alice@company.com"],
    subject: "Your receipt",
    labels: ["INBOX"],
    body: { body: "Thanks for your purchase.", bodyFormat: "text" },
  };
}

const MATCH: LooksLikeJudge = () => "match";

const RESETS_EXCEPT_APPLE =
  "  - email: { looks_like: [password_reset], except: [{ from: receipts@apple.com }, { from: { any_domain_in: [bank.example] } }] }\n";

describe("hide entries: except", () => {
  it("shows a message from an excepted sender", () => {
    const set = entries(RESETS_EXCEPT_APPLE);
    expect(hideVerdict(set, message("Apple <receipts@apple.com>"), MATCH)).toEqual({
      hidden: false,
    });
    expect(hideVerdict(set, message("alerts@bank.example"), MATCH).hidden).toBe(false);
  });

  it("still hides everyone else", () => {
    const set = entries(RESETS_EXCEPT_APPLE);
    expect(hideVerdict(set, message("no-reply@example.com"), MATCH)).toMatchObject({
      hidden: true,
      reason: "matched",
    });
  });

  it("doesn't ask the judge about an excepted sender", () => {
    let calls = 0;
    const judge: LooksLikeJudge = () => {
      calls += 1;
      return "match";
    };
    hideVerdict(entries(RESETS_EXCEPT_APPLE), message("receipts@apple.com"), judge);
    expect(calls).toBe(0);
  });

  it("I-43: except leaves the sender out of its own entry only, so another entry still hides it", () => {
    const set = entries(
      `${RESETS_EXCEPT_APPLE}  - email: { from: { any_domain_in: [apple.com] } }\n`,
    );
    for (const verdict of ["match", "no_match", "uncertain"] as const) {
      expect(hideVerdict(set, message("receipts@apple.com"), () => verdict).hidden).toBe(true);
    }
  });

  it("hides a sender heel can't parse, failing closed", () => {
    const set = entries(RESETS_EXCEPT_APPLE);
    expect(hideVerdict(set, message("not an address"), MATCH).hidden).toBe(true);
  });

  it("refuses a malformed except at load", () => {
    expect(
      loadErrors(
        "rules: []\nhide:\n  - email: { looks_like: [password_reset], except: [] }\n",
        "owner",
      ),
    ).not.toEqual([]);
    expect(
      loadErrors(
        "rules: []\nhide:\n  - email: { looks_like: [password_reset], except: [{ subject: x }] }\n",
        "owner",
      ),
    ).not.toEqual([]);
    expect(
      loadErrors(
        "rules: []\nhide:\n  - email: { looks_like: [password_reset], except: [{ from: not-an-address }] }\n",
        "owner",
      ),
    ).not.toEqual([]);
    expect(
      loadErrors(
        "rules: []\nhide:\n  - email: { looks_like: [password_reset], except: { from: a@b.com } }\n",
        "owner",
      ),
    ).not.toEqual([]);
  });

  it("an except alone is not an entry", () => {
    expect(
      loadErrors("rules: []\nhide:\n  - email: { except: [{ from: a@b.com }] }\n", "owner"),
    ).not.toEqual([]);
  });

  it("says who an entry leaves out", () => {
    expect(
      hideInWords({
        email: { looks_like: "password_reset", except: [{ from: "receipts@apple.com" }] },
      }),
    ).toBe(
      "Hide email that looks like a password reset from every agent, except email from receipts@apple.com.",
    );
  });
});
