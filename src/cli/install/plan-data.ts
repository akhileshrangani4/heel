import type { Cleanup, RunAction, Step } from "./actions.ts";
import { run } from "./actions.ts";
import { heelAs, type Layout, serviceText, staging } from "./layout.ts";
import type { InstallOptions, InstallState } from "./state.ts";

/**
 * heel's data and the service that runs it. Where the master key is
 * decides what happens to the data:
 *
 * - `new`: no heel anywhere, so heel init makes one as heel's user.
 * - `migrate`: only ~/.heel has one, so it's stopped, copied and pointed at the new home.
 * - `leftover`: both have the same key, from an earlier run; only the old copy is left to delete.
 * - `both`: two different heels. Neither is touched; the owner decides.
 * - `kept`: heel's own home has it, and there's nothing in ~/.heel.
 */
export type DataMode = "new" | "migrate" | "leftover" | "both" | "kept";

export function dataMode(state: InstallState): DataMode {
  const system = state.system.key;
  const owner = state.ownerHeel?.key ?? null;
  if (system === null && owner === null) return "new";
  if (system === null) return "migrate";
  if (owner === null) return "kept";
  if (owner === system) return "leftover";
  return "both";
}

function stopOwnerHeel(layout: Layout, owner: string, dir: string): Step {
  const stop: RunAction = {
    ...heelAs(layout, owner, dir, ["stop"]),
    unchanged: { when: "isn't running", say: `Your heel in ${dir} wasn't running` },
  };
  return { id: "stop-old", title: `Stopped your heel in ${dir}`, actions: [stop] };
}

/** Everything in `dir`, heel's user's alone. */
function privateTo(layout: Layout, dir: string): RunAction[] {
  const { bin, user } = layout;
  return [
    run(bin.chown, ["-R", "-h", `${user}:${user}`, dir]),
    run(bin.chmod, ["-R", "go-rwx", dir]),
  ];
}

/** Paths into `from` in `dir`'s heel.yaml and cloudflared.yml, pointed at heel's home. */
function rewrite(layout: Layout, dir: string, from: string): Step {
  return {
    id: "rewrite",
    title: `Pointed heel.yaml and cloudflared.yml at ${layout.home} instead of ${from}`,
    actions: [
      {
        kind: "rewrite",
        files: [`${dir}/heel.yaml`, `${dir}/cloudflared.yml`],
        from,
        to: layout.home,
      },
    ],
  };
}

/**
 * ~/.heel, copied into a root-only folder beside heel's home, checked for
 * symlinks, pointed at the home and handed to heel's user there, then
 * renamed into place. The master key reaches heel's home only with
 * everything else, so a run that stops partway is a `migrate` again next
 * time, never a `leftover` whose old copy gets deleted.
 */
function moveIn(layout: Layout, from: string): Step[] {
  const { bin, home, user } = layout;
  const stage = staging(home);
  return [
    {
      id: "copy",
      title: `Copied ${from} to ${home}`,
      actions: [
        run(bin.rm, ["-rf", "--", stage]),
        run(bin.mkdir, ["-m", "700", stage]),
        // -P: a symlink is copied as a link, never followed, and then refused.
        run(bin.cp, ["-R", "-P", `${from}/.`, `${stage}/`]),
        { kind: "no-links", dir: stage, from, find: bin.find },
      ],
    },
    rewrite(layout, stage, from),
    {
      id: "own-data",
      title: `Made everything in ${home} ${user}'s alone`,
      actions: [
        run(bin.mkdir, ["-p", `${stage}/logs`]),
        ...privateTo(layout, stage),
        // heel's home has no master key (or this would be a leftover), so nothing in it is heel's yet.
        run(bin.rm, ["-rf", "--", home]),
        run(bin.mv, [stage, home]),
      ],
    },
  ];
}

export function dataPlan(
  state: InstallState,
  options: InstallOptions,
  mode: DataMode,
): { steps: Step[]; found: string[]; notes: string[]; cleanup: Cleanup | null } {
  const { layout } = options;
  const { home, user, bin } = layout;
  const steps: Step[] = [];
  const found: string[] = [];
  const notes: string[] = [];
  const owner = state.owner;
  const old = state.ownerHeel;
  let cleanup: Cleanup | null = null;
  if (mode === "new") {
    if (options.approveFrom === "cloudflare" && !state.cert.system && state.cert.owner !== null) {
      steps.push({
        id: "cert",
        title: `Gave ${user} a copy of your cloudflared login, for heel init`,
        actions: [
          run(bin.mkdir, ["-p", `${home}/.cloudflared`]),
          run(bin.cp, [state.cert.owner, `${home}/.cloudflared/cert.pem`]),
        ],
      });
    }
    const args = ["init", "--yes", "--approve-from", options.approveFrom ?? "this-computer"];
    if (options.hostname !== null) args.push("--hostname", options.hostname);
    if (steps.length > 0) {
      const title = `Made everything in ${home} ${user}'s alone`;
      steps.push({ id: "own-data", title, actions: privateTo(layout, home) });
    }
    steps.push({
      id: "init",
      title: `Set heel up in ${home} (heel init, as ${user})`,
      actions: [heelAs(layout, user, home, args)],
    });
  }
  if (old !== null && owner !== null && (mode === "migrate" || mode === "leftover")) {
    steps.push(stopOwnerHeel(layout, owner.name, old.dir));
    if (mode === "migrate") steps.push(...moveIn(layout, old.dir));
    else if (state.system.mentionsOwner) steps.push(rewrite(layout, home, old.dir));
    cleanup = { path: old.dir, rm: bin.rm };
  }
  if (mode !== "new" && mode !== "migrate") found.push(`heel's data in ${home}`);
  if (mode === "both" && old !== null) {
    notes.push(
      `${old.dir} holds a different heel than ${home}, so heel install left both alone. Your agents can read that copy's master key: once you've moved what you need, delete it.`,
    );
  }
  return { steps, found, notes, cleanup };
}

/** Writing the plist or unit, then loading it, or restarting heel when what it runs changed. */
export function servicePlan(
  state: InstallState,
  layout: Layout,
  restart: boolean,
): { steps: Step[]; found: string[] } {
  const { path, name } = layout.service;
  const want = serviceText(layout);
  const changed = state.service.text !== want;
  const steps: Step[] = [];
  const found: string[] = [];
  if (changed) {
    const check = run("/bin/systemctl", ["daemon-reload"]);
    let lint = check;
    if (layout.os === "macos") lint = run("/usr/bin/plutil", ["-lint", path]);
    steps.push({
      id: "service-file",
      title: `Wrote ${path}`,
      actions: [
        { kind: "write", path, text: want, mode: 0o644 },
        run(layout.bin.chown, [`root:${layout.rootGroup}`, path]),
        lint,
      ],
    });
  } else {
    found.push(path);
  }
  const { loaded, running } = state.service;
  if (layout.os === "macos") {
    const target = `system/${name}`;
    const bootstrap = run("/bin/launchctl", ["bootstrap", "system", path]);
    if (!loaded) {
      steps.push({
        id: "start",
        title: "Started heel, and at every boot (launchd)",
        actions: [bootstrap],
      });
    } else if (changed) {
      const bootout = run("/bin/launchctl", ["bootout", target]);
      // launchd can take a moment to let go of the old job.
      steps.push({
        id: "start",
        title: "Reloaded heel's LaunchDaemon",
        actions: [bootout, { ...bootstrap, retries: 5 }],
      });
    } else if (restart || !running) {
      let title = "Restarted heel";
      if (!running && !restart) title = "Started heel, which was stopped";
      steps.push({
        id: "start",
        title,
        actions: [run("/bin/launchctl", ["kickstart", "-k", target])],
      });
    } else {
      found.push("heel, running under launchd");
    }
    return { steps, found };
  }
  if (!loaded) {
    steps.push({
      id: "start",
      title: "Started heel, and at every boot (systemd)",
      actions: [run("/bin/systemctl", ["enable", "--now", name])],
    });
  } else if (changed || restart || !running) {
    let title = "Restarted heel";
    if (!running && !changed && !restart) title = "Started heel, which was stopped";
    steps.push({ id: "start", title, actions: [run("/bin/systemctl", ["restart", name])] });
  } else {
    found.push("heel, running under systemd");
  }
  return { steps, found };
}
