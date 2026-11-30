import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../../src/cli/main.ts";
import { tempDir } from "../helpers/store.ts";
import { heelHome, run, serveIn } from "./run-cli.ts";

const TOKEN = "env-cli-token-not-real-4821";
/** The binary itself: heel refuses a link as --bin. */
const PRINTENV = realpathSync("/usr/bin/printenv");

/**
 * The whole path through the real `heel` command, on any host: connected with
 * --no-sandbox, a CLI runs outside the sandbox after the rules allow it.
 */
describe("heel connect cli --no-sandbox, then heel run", () => {
  it("I-77: warns as it connects, marks the account, and runs a command the rules allow", async () => {
    const home = heelHome();
    mkdirSync(join(home, "rules"), { recursive: true });
    writeFileSync(
      join(home, "rules", "owner.yaml"),
      "rules:\n  - match: { command: printenv }\n    then: allow\n",
    );
    const { agentUrl } = await serveIn(home);
    const env = { HEEL_HOME: home };

    const connected = await run(
      [
        ...["connect", "cli", "printenv", "--as", "env-cli", "--bin", PRINTENV],
        ...["--credential-env", "MY_TOKEN", "--credential-delivery", "env"],
        ...["--credential-stdin", "--no-sandbox"],
      ],
      env,
      [`${TOKEN}\n`],
    );
    expect(connected.code).toBe(0);
    expect(connected.stdout).toBe(
      "env-cli runs outside the sandbox. It can read heel's files, including the vault, and it gets its credential itself.\n" +
        'Connected cli:printenv as "env-cli" (active).\n',
    );
    expect((await run(["account", "list"], env)).stdout).toContain("runs outside the sandbox");
    expect((await run(["status"], env)).stdout).toContain("    env-cli runs outside the sandbox\n");

    const added = await run(["agent", "add", "bot"], env);
    const token = /heel_[A-Za-z0-9_-]+/.exec(added.stdout)?.[0];
    if (token === undefined) throw new Error(`no token in: ${added.stdout}`);
    const workdir = realpathSync(tempDir("heel-outside-work-"));
    expect((await run(["agent", "workdir", "bot", workdir], env)).code).toBe(0);

    let stdout = "";
    const ran = await main(["run", "--", "printenv", "MY_TOKEN"], {
      env: { HEEL_TOKEN: token, HEEL_URL: agentUrl.replace(/\/mcp$/, "") },
      stdin: (async function* () {})(),
      stdout: { write: (text: string) => (stdout += text) },
      stderr: { write: () => {} },
      cwd: () => workdir,
    });
    expect(ran).toBe(0);
    // It held the credential, and heel scrubbed it from what came back.
    expect(stdout).toBe("[redacted by heel]\n");
  });

  // On Linux the sandbox may run, and then connecting without the flag succeeds.
  it.skipIf(process.platform === "linux")(
    "without --no-sandbox, a host that can't run the sandbox refuses, naming the flag",
    async () => {
      const home = heelHome();
      await serveIn(home);
      const refused = await run(
        [
          ...["connect", "cli", "printenv", "--as", "env-cli", "--bin", PRINTENV],
          ...["--credential-env", "MY_TOKEN", "--credential-delivery", "env", "--credential-stdin"],
        ],
        { HEEL_HOME: home },
        [`${TOKEN}\n`],
      );
      expect(refused.code).not.toBe(0);
      expect(refused.stderr).toContain("--no-sandbox");
    },
  );
});
