import { describe, expect, it } from "vitest";
import {
  checkFailureSites,
  type Exemption,
  findFailureSites,
} from "../../scripts/lib/result-shape.ts";

function drift(source: string, exemptions: readonly Exemption[] = []) {
  const sites = findFailureSites("src/sample.ts", source);
  return checkFailureSites(sites, exemptions);
}

describe("results:drift", () => {
  it("passes a failure with code and message, written across lines", () => {
    const source = `
      function f(): unknown {
        return {
          ok: false,
          code: "not_found",
          message: "No such thing.",
        };
      }`;
    expect(drift(source)).toEqual({ drift: [], unused: [] });
  });

  it("refuses an object missing code, or missing message", () => {
    const source = `
      const a = { ok: false, message: "No code." };
      const b = {
        ok: false,
        code: "no_message",
      };
      const c = { ok: false, reason: "old_name", detail: "the old shape" };`;
    expect(drift(source).drift.map((site) => [site.line, site.keys])).toEqual([
      [2, ["ok", "message"]],
      [3, ["ok", "code"]],
      [7, ["ok", "reason", "detail"]],
    ]);
  });

  it("refuses a type literal and an interface without code", () => {
    const source = `
      type R = { ok: true } | { ok: false; reason: string };
      interface Refused {
        ok: false;
        why: string;
      }`;
    expect(drift(source).drift.map((site) => site.line)).toEqual([2, 3]);
  });

  it("sees ok: false through as const, and refuses a spread it can't read", () => {
    const source = `
      const a = { ok: false as const, problem: "x" };
      const b = { ...base, ok: false };`;
    expect(drift(source).drift.map((site) => site.keys)).toEqual([
      ["ok", "problem"],
      ["...", "ok"],
    ]);
  });

  it("ignores ok: true and an Extract or Exclude filter, but not other type arguments", () => {
    const source = `
      type F = Extract<R, { ok: false }>;
      type G = Exclude<R, { ok: false; code: "x" }>;
      const a = { ok: true, value: 1 };
      type P = Promise<{ ok: false; reason: string }>;`;
    expect(drift(source).drift.map((site) => site.line)).toEqual([5]);
  });

  it("exempts only the files and exact keys an entry names", () => {
    const body: Exemption = {
      why: "an HTTP body",
      files: ["src/"],
      keys: ["ok", "message"],
      jsonBody: true,
    };
    const source = `
      c.json({ ok: false, message: "Refused." }, 403);
      c.json({ ok: false, message: "Refused.", extra: 1 }, 403);
      const notABody = { ok: false, message: "Refused." };`;
    expect(drift(source, [body]).drift.map((site) => site.line)).toEqual([3, 4]);

    const denial: Exemption = {
      why: "a call denial",
      files: ["src/sample.ts"],
      keys: ["ok", "reason", "detail?"],
    };
    const denials = `
      const a = { ok: false, reason: "unsupported" };
      const b = { ok: false, reason: "lookup_unavailable", detail };`;
    expect(drift(denials, [denial])).toEqual({ drift: [], unused: [] });
    expect(findFailureSites("src/other.ts", denials).length).toBe(2);
    expect(
      checkFailureSites(findFailureSites("src/other.ts", denials), [denial]).drift,
    ).toHaveLength(2);
  });

  it("reports each exempt file that has no such result, so the list only shrinks", () => {
    const entry: Exemption = {
      why: "gone",
      files: ["src/sample.ts", "src/converted.ts"],
      keys: ["ok"],
    };
    expect(drift(`const a = { ok: false };`, [entry]).unused).toEqual([
      { why: "gone", path: "src/converted.ts" },
    ]);
  });
});
