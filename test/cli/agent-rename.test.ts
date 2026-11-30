import { describe, expect, it } from "vitest";
import { EXIT } from "../../src/cli/common.ts";
import { heelHome, run, serveIn } from "./run-cli.ts";

describe("heel agent rename", () => {
  it("renames an agent, keeps the old name taken, and checks its arguments", async () => {
    const home = heelHome();
    await serveIn(home);
    const env = { HEEL_HOME: home };
    await run(["agent", "add", "claude-code-heel"], env);

    const renamed = await run(["agent", "rename", "claude-code-heel", "mbp16"], env);
    expect(renamed.code).toBe(EXIT.ok);
    expect(renamed.stdout).toContain('Renamed "claude-code-heel" to "mbp16".');
    const listed = await run(["agent", "list", "--json"], env);
    expect(JSON.parse(listed.stdout)).toMatchObject([{ name: "mbp16" }]);

    const reused = await run(["agent", "add", "claude-code-heel"], env);
    expect(reused.code).toBe(EXIT.failed);
    expect(reused.stderr).toContain('the name "claude-code-heel" is taken');

    expect((await run(["agent", "rename", "mbp16"], env)).code).toBe(EXIT.usage);
    expect((await run(["agent", "rename", "mbp16", "a", "b"], env)).code).toBe(EXIT.usage);
    const missing = await run(["agent", "rename", "nobody", "x"], env);
    expect(missing.code).toBe(EXIT.failed);
    expect(missing.stderr).toContain('no agent named "nobody"');
  });
});
