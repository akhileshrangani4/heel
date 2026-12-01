import { describe, expect, it } from "vitest";
import { type HomeState, nextSteps, renderHome } from "../../src/cli/home.ts";
import { paint } from "../../src/cli/style.ts";

/** `heel` on its own: where heel stands, and what to run next. */

const running = (over: Partial<Extract<HomeState, { kind: "running" }>> = {}): HomeState => ({
  kind: "running",
  version: "1.0.0",
  url: "http://localhost:7301",
  passkeys: 1,
  devices: 1,
  agents: 1,
  accounts: 1,
  signedOut: 0,
  waiting: 0,
  toDecide: 0,
  paused: false,
  ...over,
});

const plain = paint(false);

describe("heel on its own", () => {
  it("says all quiet only when nothing needs you", () => {
    expect(renderHome(running(), plain)).toContain("All quiet. Nothing needs you.");
  });

  it("says when an account needs sign-in, instead of all quiet", () => {
    const one = renderHome(running({ signedOut: 1 }), plain);
    expect(one).toContain("1 account needs sign-in.");
    expect(one).not.toContain("All quiet");
    expect(renderHome(running({ accounts: 2, signedOut: 2 }), plain)).toContain(
      "2 accounts need sign-in.",
    );
  });

  it("suggests init before anything else, and start when heel is stopped", () => {
    expect(nextSteps({ kind: "not_set_up" }).map((s) => s.run)).toEqual(["heel init"]);
    expect(nextSteps({ kind: "stopped", url: "http://localhost:7301" })[0]?.run).toBe("heel start");
  });

  it("puts each step's label first, then the command", () => {
    const screen = renderHome(running({ accounts: 0 }), plain);
    expect(screen).toMatch(/ {4}Connect GitHub +heel connect github --as github\n/);
  });
});
