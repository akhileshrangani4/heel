import { existsSync } from "node:fs";
import { loadConfig, resolveConfigSource } from "../../config/load.ts";
import { pingHeel } from "../background.ts";
import { admin, type CliIo, ConfigError, EXIT } from "../common.ts";
import { type HomeState, renderHome, runningState } from "../home.ts";
import { paint } from "../style.ts";

/** `heel` with no command: where heel stands and what to run next. */
export async function homeCommand(io: CliIo): Promise<number> {
  io.stdout.write(renderHome(await homeState(io), paint(io.color === true)));
  return EXIT.ok;
}

async function homeState(io: CliIo): Promise<HomeState> {
  const source = resolveConfigSource(io.env, undefined);
  // heel init writes heel.yaml; without one (and none named), heel isn't set up here.
  if (!source.explicit && !existsSync(source.file)) return { kind: "not_set_up" };
  const loaded = loadConfig(source);
  if (!loaded.ok) throw new ConfigError(loaded.message);
  const config = loaded.config;
  const url = config.publicUrl.origin;
  const ping = await pingHeel(config);
  if (ping === null) return { kind: "stopped", url };
  return runningState(url, ping, {
    agents: await admin(config, { method: "agent.list" }),
    accounts: await admin(config, { method: "account.list" }),
    approvals: await admin(config, { method: "approvals.list" }),
    proposals: await admin(config, { method: "proposals.list" }),
    pauses: await admin(config, { method: "pause.list" }),
  });
}
