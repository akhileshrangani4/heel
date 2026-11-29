import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type ReloadOutcome,
  RulesHolder,
  type RulesWatcher,
  watchRules,
} from "../../src/config/rules-reload.ts";
import { effectiveDecision } from "../../src/core/rules/evaluate.ts";
import { oneRule, run } from "./helpers.ts";
import { allowSends, paths, send, useRulesHome, writeOrg, writeOwner } from "./rules-home.ts";

useRulesHome();

describe("watchRules", () => {
  let watcher: RulesWatcher | null = null;

  afterEach(() => {
    watcher?.close();
    watcher = null;
  });

  /**
   * Starts watching and returns a function that resolves with the next
   * reload. macOS can drop changes made in the moments after a watch
   * starts, so when `rules/` exists this first touches a hidden file there
   * (which loads nothing) until a reload shows the watcher is live.
   */
  /** The reloads the latest watcher's waiters are waiting for. */
  let currentPending: ((outcome: ReloadOutcome) => void)[] = [];

  async function watching(holder: RulesHolder): Promise<() => Promise<ReloadOutcome>> {
    const pending: ((outcome: ReloadOutcome) => void)[] = [];
    const errors: unknown[] = [];
    currentPending = pending;
    watcher = watchRules(holder, {
      debounceMs: 20,
      onReload: (outcome) => pending.shift()?.(outcome),
      onError: (error) => errors.push(error),
    });
    if (existsSync(paths.ownersDir)) await untilLive(pending);
    return () =>
      new Promise((resolve, reject) => {
        if (errors.length > 0) reject(errors[0]);
        else pending.push(resolve);
      });
  }

  /**
   * Waits until the watcher on rules/ reports changes: a new watcher can miss
   * its first moments (FSEvents), and under load those last longer than the
   * watcher's own settle reload. Writes a scratch file until a reload comes.
   */
  async function untilLive(pending: ((outcome: ReloadOutcome) => void)[]): Promise<void> {
    let live = false;
    pending.length = 0;
    pending.push(() => {
      live = true;
    });
    for (let i = 0; !live && i < 50; i++) {
      writeFileSync(join(paths.ownersDir, ".warm-up"), String(i));
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    rmSync(join(paths.ownersDir, ".warm-up"), { force: true });
    // Let the removal's reload, and any settle reload, pass before a test waits for its own.
    await new Promise((resolve) => setTimeout(resolve, 300));
    pending.length = 0;
  }

  it("reloads when an owner file changes", async () => {
    writeOwner("alice", allowSends);
    const holder = new RulesHolder(paths);
    holder.reload();
    const next = await watching(holder);

    const reloaded = next();
    writeOwner("alice", oneRule("{ action: email.send }", "deny"));
    expect((await reloaded).ok).toBe(true);
    expect(effectiveDecision(run(holder.set, send))).toBe("deny");
  });

  it("keeps the last good set when an edit on disk is invalid", async () => {
    writeOwner("alice", allowSends);
    const holder = new RulesHolder(paths);
    holder.reload();
    const next = await watching(holder);
    const good = holder.set;

    const reloaded = next();
    writeOwner("alice", "rules:\n  - match: {}\n    then: maybe\n");
    const outcome = await reloaded;
    expect(outcome).toMatchObject({ ok: false, keptLastGood: true });
    if (outcome.ok) throw new Error("expected an invalid reload");
    expect(outcome.error.issues[0]).toMatchObject({
      file: join(paths.ownersDir, "alice.yaml"),
      line: 3,
    });
    expect(holder.set?.owners.get("alice")).toBe(good?.owners.get("alice"));
  });

  it("follows an editor's save-by-rename and an org file edit", async () => {
    writeOwner("alice", allowSends);
    const holder = new RulesHolder(paths);
    holder.reload();
    const next = await watching(holder);

    let reloaded = next();
    const temp = join(paths.ownersDir, ".alice.yaml.tmp");
    writeFileSync(temp, oneRule("{ action: email.send }", "ask"));
    renameSync(temp, join(paths.ownersDir, "alice.yaml"));
    expect((await reloaded).ok).toBe(true);
    expect(run(holder.set, send).verdict.decision).toBe("ask");

    reloaded = next();
    writeOrg(oneRule("{ action: email.send }", "deny"));
    expect((await reloaded).ok).toBe(true);
    expect(run(holder.set, send).verdict).toMatchObject({
      decision: "deny",
      rule: { layer: "org" },
    });
  });

  it("picks up a rules/ directory created after heel started", async () => {
    const holder = new RulesHolder(paths);
    holder.reload();
    const next = await watching(holder);

    let reloaded = next();
    mkdirSync(paths.ownersDir);
    await reloaded;
    // The watcher heel attached to the new directory, live before the test writes into it.
    await untilLive(currentPending);

    reloaded = next();
    writeOwner("alice", allowSends);
    expect((await reloaded).ok).toBe(true);
    expect(effectiveDecision(run(holder.set, send))).toBe("allow");
  });
});
