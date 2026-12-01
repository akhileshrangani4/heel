import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { loadConfig, resolveConfigSource } from "../../config/load.ts";
import { servesAsPerson } from "../as-me.ts";
import { pingHeel } from "../background.ts";
import { admin, type CliIo, ConfigError, EXIT } from "../common.ts";
import { type SystemHeel, systemHeel } from "../escalate/host.ts";
import { type Elsewhere, type HomeState, renderHome, runningState } from "../home.ts";
import { paint } from "../style.ts";

/** `heel` with no command: where heel stands and what to run next. */
export async function homeCommand(io: CliIo): Promise<number> {
  io.stdout.write(renderHome(await homeState(io), paint(io.color === true)));
  return EXIT.ok;
}

/** Plain `heel` where heel runs as its own user and this process can't look inside. */
export function elsewhereHome(io: CliIo, system: SystemHeel, why: Elsewhere): number {
  const { user, home } = system.layout;
  io.stdout.write(renderHome({ kind: "elsewhere", user, home, why }, paint(io.color === true)));
  return EXIT.ok;
}

function installed(io: CliIo): SystemHeel | null {
  if (io.host === undefined) return null;
  return systemHeel(io.host);
}

/** `{ runsAs }` when this process is heel's own user, in heel's own home. */
function runsAs(io: CliIo, system: SystemHeel | null, home: string): { runsAs?: string } {
  if (system === null || io.host?.uid !== system.homeUid) return {};
  if (resolve(home) !== system.layout.home) return {};
  return { runsAs: system.layout.user };
}

async function homeState(io: CliIo): Promise<HomeState> {
  const source = resolveConfigSource(io.env, undefined);
  const system = installed(io);
  // heel init writes heel.yaml; without one (and none named), heel isn't set up here.
  if (!source.explicit && !existsSync(source.file)) {
    const named = io.env["HEEL_HOME"] !== undefined && io.env["HEEL_HOME"] !== "";
    if (system === null) return { kind: "not_set_up", named };
    const { user, home } = system.layout;
    return { kind: "elsewhere", user, home, why: { kind: "home_elsewhere", dir: source.home } };
  }
  const loaded = loadConfig(source);
  if (!loaded.ok) throw new ConfigError(loaded.message);
  const config = loaded.config;
  const url = config.publicUrl.origin;
  const as = runsAs(io, system, config.home);
  const ping = await pingHeel(config);
  if (ping === null) return { kind: "stopped", url, asMe: servesAsPerson(io), ...as };
  const state = runningState(url, ping, {
    agents: await admin(config, { method: "agent.list" }),
    accounts: await admin(config, { method: "account.list" }),
    approvals: await admin(config, { method: "approvals.list" }),
    proposals: await admin(config, { method: "proposals.list" }),
    pauses: await admin(config, { method: "pause.list" }),
  });
  return { ...state, ...as };
}
