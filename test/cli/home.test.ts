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
  needs: { signIn: 0, reconnect: 0 },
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
    const one = renderHome(running({ needs: { signIn: 1, reconnect: 0 } }), plain);
    expect(one).toContain("1 account needs sign-in.");
    expect(one).not.toContain("All quiet");
    expect(
      renderHome(running({ accounts: 2, needs: { signIn: 2, reconnect: 0 } }), plain),
    ).toContain("2 accounts need sign-in.");
  });

  it("tells a first sign-in apart from a reconnect", () => {
    expect(renderHome(running({ needs: { signIn: 0, reconnect: 1 } }), plain)).toContain(
      "1 account needs reconnecting.",
    );
    expect(
      renderHome(running({ accounts: 3, needs: { signIn: 1, reconnect: 2 } }), plain),
    ).toContain("Accounts need you: 1 to sign in, 2 to reconnect.");
  });

  it("suggests heel's own user before anything else, and start when heel is stopped", () => {
    const runs = (state: HomeState) => nextSteps(state).map((s) => s.run);
    expect(runs({ kind: "not_set_up" })).toEqual(["sudo heel install"]);
    expect(runs({ kind: "not_set_up", named: true })).toEqual(["heel init"]);
    expect(runs({ kind: "stopped", url: "http://localhost:7301" })[0]).toBe("heel start");
    expect(runs({ kind: "stopped", url: "http://localhost:7301", asMe: true })).toEqual([
      "sudo heel install",
      "heel start --as-me",
      "heel logs",
    ]);
  });

  it("says when heel runs as its own user, and never suggests init for one", () => {
    expect(renderHome(running({ runsAs: "_heel" }), plain)).toContain("● running as _heel  http");
    const stopped = renderHome({ kind: "stopped", url: "http://x", runsAs: "_heel" }, plain);
    expect(stopped).toContain("● stopped as _heel");
    for (const why of [{ kind: "no_terminal" }, { kind: "home_elsewhere", dir: "/x" }] as const) {
      const state = { kind: "elsewhere", user: "_heel", home: "/var/heel", why } as const;
      expect(nextSteps(state).map((s) => s.run)).toEqual(["heel status"]);
    }
  });

  it("puts each step's label first, then the command", () => {
    const screen = renderHome(running({ accounts: 0 }), plain);
    expect(screen).toMatch(/ {4}Connect GitHub +heel connect github --as github\n/);
  });
});
