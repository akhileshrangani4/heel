import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import type { CliIo } from "../../src/cli/common.ts";
import { main } from "../../src/cli/main.ts";
import { loadConfig, resolveConfigSource } from "../../src/config/load.ts";
import { createLogger } from "../../src/log.ts";
import { startHeel } from "../../src/serve.ts";
import { encodeMasterKey, MASTER_KEY_ENV } from "../../src/vault/key.ts";
import { tempDir } from "../helpers/store.ts";

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

/** A HEEL_HOME with a heel.yaml whose planes bind ephemeral ports. */
export function heelHome(): string {
  const home = tempDir("heel-cli-");
  writeFileSync(
    join(home, "heel.yaml"),
    "admin_socket: run/admin.sock\nlisten:\n  agent: 127.0.0.1:0\n  human: 127.0.0.1:0\n",
  );
  return home;
}

export async function run(
  argv: string[],
  env: Record<string, string | undefined>,
  stdin: string[] = [],
  exec?: CliIo["exec"],
  checkKey?: CliIo["checkKey"],
  claudeSettings?: string,
): Promise<Run> {
  let stdout = "";
  let stderr = "";
  const io: CliIo = {
    env,
    stdin: (async function* () {
      yield* stdin;
    })(),
    stdout: { write: (text) => (stdout += text) },
    stderr: { write: (text) => (stderr += text) },
    ...(exec !== undefined && { exec }),
    ...(checkKey !== undefined && { checkKey }),
    ...(claudeSettings !== undefined && { claudeSettings }),
  };
  const code = await main(argv, io);
  return { code, stdout, stderr };
}

/** Boots heel in-process against `home`, so CLI commands have an admin socket to talk to. */
export async function serveIn(
  home: string,
  extraEnv: Record<string, string> = {},
): Promise<{ agentUrl: string }> {
  const env = {
    HEEL_HOME: home,
    [MASTER_KEY_ENV]: encodeMasterKey(randomBytes(32)),
    ...extraEnv,
  };
  const loaded = loadConfig(resolveConfigSource(env, undefined));
  if (!loaded.ok) throw new Error(loaded.message);
  const config = loaded.config;
  const heel = await startHeel({ config, env, log: createLogger("silent"), version: "test" });
  onTestFinished(() => heel.close());
  if (heel.planes.agent.state !== "listening") throw new Error(heel.planes.agent.reason);
  return { agentUrl: heel.planes.agent.url };
}
