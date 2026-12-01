import type { Failure } from "../../util/result.ts";
import { type Cleanup, type RunAction, run, type Step, type VerifyAction } from "./actions.ts";
import { ENV, heelAs, parentOf, staging } from "./layout.ts";
import { accountSteps, type PlanCode } from "./plan-accounts.ts";
import { type DataMode, dataMode, dataPlan, servicePlan } from "./plan-data.ts";
import type { InstallOptions, InstallState } from "./state.ts";

export type { InstallOptions };

/**
 * `sudo heel install` as a pure function: what's there in, the ordered
 * steps to make up what's missing out. Accounts, home, Node and heel, then
 * heel's data (a new heel or a copy of ~/.heel), then the service that
 * starts it. Nothing old is deleted until the new heel answers.
 */

export interface InstallPlan {
  ok: true;
  mode: DataMode;
  steps: Step[];
  /** What was already there, as the report lists it. */
  found: string[];
  /** Worth a second look, but not a reason to stop. */
  notes: string[];
  verify: VerifyAction;
  cleanup: Cleanup | null;
}

export type { PlanCode };

/** Node 26.13 or newer: heel's `engines`. */
export function nodeOk(node: InstallState["node"]): node is NonNullable<InstallState["node"]> {
  return node !== null && node.major === 26 && node.minor >= 13;
}

/** npm, run by the Node in `dir`, puts heel `version` there. */
function npmInstall(dir: string, version: string): RunAction {
  return {
    ...run(ENV, [
      // Install scripts find `node` on PATH: this one, never a Node an agent could change.
      `PATH=${dir}/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
      `${dir}/bin/node`,
      `${dir}/bin/npm`,
      "install",
      "-g",
      "--prefix",
      dir,
      `useheel@${version}`,
      // Root's npm reads no one's .npmrc, so nobody else picks the registry or the package.
      "--userconfig",
      "/dev/null",
      "--globalconfig",
      "/dev/null",
      "--registry",
      "https://registry.npmjs.org/",
      "--cache",
      `${dir}/.npm-cache`,
    ]),
    cwd: "/",
  };
}

/**
 * Node, heel and cloudflared in /opt/heel, all root's. A new Node means a
 * new /opt/heel, built beside it and renamed into place: root never runs
 * a half-unpacked one, and a run that stops partway starts over.
 */
function installSteps(
  state: InstallState,
  options: InstallOptions,
  tunnel: boolean,
  steps: Step[],
  found: string[],
): Failure<PlanCode> | null {
  const { layout } = options;
  const { prefix, bin } = layout;
  const { node, installRootOwned: trusted } = state;
  const before = steps.length;
  let dir = prefix;
  if (nodeOk(node) && trusted) {
    found.push(`Node ${node.major}.${node.minor} in ${prefix}`);
  } else {
    dir = staging(prefix);
    let title = "Downloaded Node 26 from nodejs.org, checked against its SHA-256";
    // Something in it wasn't root's, so anything there could be planted: all of it is replaced.
    if (!trusted) title = `${title}, to replace ${prefix}, which wasn't root's`;
    const unpack = { kind: "node", os: layout.nodeOs, arch: options.arch, prefix: dir } as const;
    steps.push({
      id: "node",
      title,
      actions: [run(bin.rm, ["-rf", "--", dir]), { ...unpack, tar: bin.tar, mkdir: bin.mkdir }],
    });
  }
  const rebuild = dir !== prefix;
  if (!rebuild && state.heelVersion === options.version) {
    found.push(`heel ${options.version} in ${prefix}`);
  } else {
    let title = `Installed heel ${options.version} in ${prefix}`;
    if (state.heelVersion !== null && state.heelVersion !== options.version) {
      title = `Moved heel in ${prefix} from ${state.heelVersion} to ${options.version}`;
    }
    steps.push({ id: "heel", title, actions: [npmInstall(dir, options.version)] });
  }
  if (tunnel && (rebuild || !state.cloudflared.installed)) {
    const source = state.cloudflared.source;
    if (source === null) {
      return {
        ok: false,
        code: "no_cloudflared",
        message: `heel's Cloudflare tunnel needs cloudflared, and none is installed in ${["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].join(", ")}. Install it, then run this again.`,
      };
    }
    steps.push({
      id: "cloudflared",
      title: `Copied cloudflared into ${prefix}/bin, so heel runs a copy agents can't replace`,
      actions: [run(bin.cp, [source, `${dir}/bin/cloudflared`])],
    });
  }
  const own = [
    run(bin.chown, ["-R", "-h", `root:${layout.rootGroup}`, dir]),
    run(bin.chmod, ["-R", "go-w", dir]),
  ];
  if (rebuild) {
    steps.push({
      id: "own-install",
      title: `Put Node and heel in ${prefix}, root's, so agents can't change what heel runs`,
      actions: [...own, run(bin.rm, ["-rf", "--", prefix]), run(bin.mv, [dir, prefix])],
    });
  } else if (steps.length > before) {
    steps.push({
      id: "own-install",
      title: `Made ${prefix} root's, so agents can't change what heel runs`,
      actions: own,
    });
  } else {
    found.push(`${prefix}, owned by root`);
  }
  return null;
}

/** Pure: the whole plan, or why heel install can't go ahead. Nothing has been changed either way. */
export function planInstall(
  state: InstallState,
  options: InstallOptions,
): InstallPlan | Failure<PlanCode> {
  const { layout } = options;
  if (!state.installParentRootOnly) {
    return {
      ok: false,
      code: "install_parent_unsafe",
      message: `${parentOf(layout.prefix)} isn't a folder only root can change, so your agents could swap ${layout.prefix} for one of their own. Make it root's, with no write access for anyone else, then run this again.`,
    };
  }
  const steps: Step[] = [];
  const found: string[] = [];
  const notes: string[] = [];
  const mode = dataMode(state);
  const fresh = mode === "new";
  if (!fresh && (options.approveFrom !== null || options.hostname !== null)) {
    notes.push(
      "--approve-from and --hostname only shape a new heel; this one keeps the addresses it has.",
    );
  }
  const cloudflare = fresh && options.approveFrom === "cloudflare";
  if (cloudflare && !state.cert.system && state.cert.owner === null) {
    return {
      ok: false,
      code: "cloudflared_not_signed_in",
      message:
        "cloudflared isn't signed in to Cloudflare yet. Run `cloudflared tunnel login` as yourself, choose the domain heel's address is on, then run this again.",
    };
  }
  const tunnel =
    cloudflare || state.system.tunnel || (mode === "migrate" && state.ownerHeel?.tunnel === true);
  const accounts = accountSteps(state, layout, steps, found);
  if (accounts !== null) return accounts;
  const { home, user, bin } = layout;
  if (state.home.exists && state.home.logs && state.home.owned && state.home.private) {
    found.push(`${home}, which only ${user} can open`);
  } else {
    steps.push({
      id: "home",
      title: `Made ${home}, which only ${user} can open`,
      actions: [
        run(bin.mkdir, ["-p", `${home}/logs`]),
        run(bin.chown, ["-R", "-h", `${user}:${user}`, home]),
        run(bin.chmod, ["700", home, `${home}/logs`]),
      ],
    });
  }
  const installed = installSteps(state, options, tunnel, steps, found);
  if (installed !== null) return installed;
  const data = dataPlan(state, options, mode);
  steps.push(...data.steps);
  found.push(...data.found);
  notes.push(...data.notes);
  const restart = steps.some(
    (s) => !["group", "user", "user-home", "home", "stop-old"].includes(s.id),
  );
  const service = servicePlan(state, layout, restart);
  steps.push(...service.steps);
  found.push(...service.found);
  return {
    ok: true,
    mode,
    steps,
    found,
    notes,
    verify: { check: heelAs(layout, user, home, ["status"]), tries: 20 },
    cleanup: data.cleanup,
  };
}
