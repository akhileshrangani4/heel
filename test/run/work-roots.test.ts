import { chmodSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { addAgent, setWorkRoots } from "../../src/gateway/agents.ts";
import { workRootsOf } from "../../src/store/agents.ts";
import { testStore } from "../helpers/store.ts";

/** `heel agent workdir` (D8b): where an agent's `heel run` may start. */

describe("agent work roots", () => {
  function setUp() {
    const t = testStore();
    const { agentId } = addAgent(
      t.db,
      { orgId: t.orgId, ownerId: t.ownerId, name: "coder" },
      new Date(),
    );
    return { t, agentId };
  }

  const dir = () => realpathSync(mkdtempSync(join(tmpdir(), "heel-root-")));

  it("stores existing directories, resolved, and reads them back", () => {
    const { t, agentId } = setUp();
    expect(workRootsOf(t.db, t.orgId, agentId)).toEqual([]);
    const a = dir();
    const b = dir();
    const link = join(dir(), "link");
    symlinkSync(b, link);
    setWorkRoots(t.db, t.orgId, "coder", [a, `${link}/`]);
    expect(workRootsOf(t.db, t.orgId, agentId)).toEqual([a, b]);
    setWorkRoots(t.db, t.orgId, "coder", []);
    expect(workRootsOf(t.db, t.orgId, agentId)).toEqual([]);
  });

  it.each([
    "/",
    "/etc",
    "/usr/local",
    "/tmp",
    "relative/dir",
    "/srv/../etc",
    "/no/such/dir",
    "/private/etc",
    "/heel/x",
    "/lib32/x",
  ])("refuses %s", (root) => {
    const { t } = setUp();
    expect(() => setWorkRoots(t.db, t.orgId, "coder", [root])).toThrow(/work root/);
  });

  // Root opens anything, so these only show something as another user.
  const asRoot = process.getuid?.() === 0;

  it.skipIf(asRoot).each([
    ["the folder itself", (locked: string) => locked],
    ["a folder inside it", (locked: string) => join(locked, "project")],
  ])("says heel's user can't open %s, not that it doesn't exist", (_, pick) => {
    const { t, agentId } = setUp();
    const locked = join(dir(), "Documents");
    mkdirSync(join(locked, "project"), { recursive: true });
    chmodSync(locked, 0o000);
    try {
      expect(() => setWorkRoots(t.db, t.orgId, "coder", [pick(locked)])).toThrow(
        /heel's user \(.+\) can't open it/,
      );
      expect(workRootsOf(t.db, t.orgId, agentId)).toEqual([]);
    } finally {
      chmodSync(locked, 0o700);
    }
  });

  it("refuses a root that overlaps heel's home", () => {
    const { t } = setUp();
    const home = dir();
    expect(() => setWorkRoots(t.db, t.orgId, "coder", [home], [home])).toThrow(/heel's own/);
    expect(() => setWorkRoots(t.db, t.orgId, "coder", [join(home, "..")], [home])).toThrow(
      /heel's own|system/,
    );
  });
});
