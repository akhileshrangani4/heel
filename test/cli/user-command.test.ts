import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { passkeysCell } from "../../src/cli/commands/user-manage.ts";
import { type CliIo, EXIT } from "../../src/cli/common.ts";
import { main } from "../../src/cli/main.ts";
import { heelHome, run, serveIn } from "./run-cli.ts";

async function runAsking(argv: string[], env: Record<string, string>, answer: boolean) {
  let stdout = "";
  let stderr = "";
  const asked: string[] = [];
  const io: CliIo = {
    env,
    stdin: (async function* () {})(),
    stdout: { write: (text) => (stdout += text) },
    stderr: { write: (text) => (stderr += text) },
    askYes: async (question) => {
      asked.push(question);
      return answer;
    },
  };
  const code = await main(argv, io);
  return { code, stdout, stderr, asked };
}

describe("heel user with --config (#385)", () => {
  it("refuses a --config outside heel's home and changes neither heel", async () => {
    const mine = heelHome();
    const test = heelHome();
    await serveIn(mine);
    await serveIn(test);
    const refused = await run(["user", "add", "perf3", "--config", join(test, "heel.yaml")], {
      HEEL_HOME: mine,
    });
    expect(refused.code).toBe(EXIT.config);
    expect(refused.stderr).toContain(`isn't in heel's home, ${mine}`);
    for (const home of [mine, test]) {
      const people = (await run(["user", "list", "--json"], { HEEL_HOME: home })).stdout;
      expect(people).not.toContain("perf3");
    }
  });
});

describe("heel user list and remove", () => {
  it("lists people with role, passkeys, last use and status", async () => {
    const home = heelHome();
    await serveIn(home);
    await run(["user", "add", "sam"], { HEEL_HOME: home });
    const listed = await run(["user", "list"], { HEEL_HOME: home });
    expect(listed.code).toBe(EXIT.ok);
    const [header, owner, sam] = listed.stdout.trimEnd().split("\n");
    expect(header).toMatch(/^NAME +ROLE +CREATED +PASSKEYS +LAST USED +STATUS$/);
    expect(owner).toMatch(/^owner +admin +\S+ \S+ +0 +active$/);
    expect(sam).toMatch(/^sam +member +\S+ \S+ +0 +active$/);
    const json = JSON.parse((await run(["user", "list", "--json"], { HEEL_HOME: home })).stdout);
    expect(json[1]).toMatchObject({ name: "sam", role: "member", passkeys: [], disabled: false });
  });

  it("shows how many passkeys and the addresses they sign for", () => {
    const at = (rpId: string | null) => ({ rpId, createdAt: "", lastUsedAt: null });
    expect(passkeysCell({ passkeys: [] })).toBe("0");
    expect(passkeysCell({ passkeys: [at("heel.example.com"), at("localhost"), at(null)] })).toBe(
      "3 (heel.example.com, localhost, unknown address)",
    );
  });

  it("asks before removing, and removes nothing on no", async () => {
    const home = heelHome();
    await serveIn(home);
    await run(["user", "add", "sam"], { HEEL_HOME: home });
    const no = await runAsking(["user", "remove", "sam"], { HEEL_HOME: home }, false);
    expect(no.code).toBe(EXIT.ok);
    expect(no.asked[0]).toContain(
      `Remove "sam", their passkeys and sessions, from heel at ${home}`,
    );
    expect(no.stderr).toBe("Nothing was removed.\n");
    expect((await run(["user", "list"], { HEEL_HOME: home })).stdout).toContain("sam");

    const yes = await runAsking(["user", "remove", "sam"], { HEEL_HOME: home }, true);
    expect(yes.code).toBe(EXIT.ok);
    expect(yes.stdout).toBe(
      `✓ Removed "sam" (0 passkeys, 0 sessions)\n  On  heel at ${home} (http://localhost:7301)\n`,
    );
    expect((await run(["user", "list"], { HEEL_HOME: home })).stdout).not.toContain("sam");
  });

  it("without a terminal, removes only with --yes", async () => {
    const home = heelHome();
    await serveIn(home);
    await run(["user", "add", "sam"], { HEEL_HOME: home });
    const unasked = await run(["user", "remove", "sam"], { HEEL_HOME: home });
    expect(unasked.code).toBe(EXIT.usage);
    expect(unasked.stderr).toContain("pass --yes");
    const removed = await run(["user", "remove", "sam", "--yes"], { HEEL_HOME: home });
    expect(removed.code).toBe(EXIT.ok);
    expect(removed.stdout).toContain('Removed "sam"');
  });

  it("refuses to remove the last admin", async () => {
    const home = heelHome();
    await serveIn(home);
    const refused = await run(["user", "remove", "owner", "-y"], { HEEL_HOME: home });
    expect(refused.code).toBe(EXIT.failed);
    expect(refused.stderr).toContain("only admin");
  });
});
