import type { WinRun, WinStep } from "./actions.ts";
import { winRun } from "./actions.ts";
import { heelJs, nodeExe, sys32, type WindowsLayout } from "./layout.ts";
import type { WindowsState } from "./probe.ts";

/**
 * heel's data on Windows. Where the master key is decides what happens:
 * `new` runs heel init, `migrate` moves the person's heel in, `leftover`
 * has only the old copy to delete, `both` leaves two different heels
 * alone, and `kept` has nothing to do.
 */
export type DataMode = "new" | "migrate" | "leftover" | "both" | "kept";

/** `node heel <args>` with heel's home, as the Administrator running heel install. */
export function heelRun(layout: WindowsLayout, home: string, args: readonly string[]): WinRun {
  return winRun(nodeExe(layout), [heelJs(layout), ...args], { env: { HEEL_HOME: home } });
}

function closeData(layout: WindowsLayout): WinRun {
  const grant = ["*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F", `${layout.account}:(OI)(CI)F`];
  return winRun(sys32(layout, "icacls.exe"), [layout.data, "/inheritance:r", "/grant:r", ...grant]);
}

export function dataMode(state: WindowsState): DataMode {
  const system = state.data.key;
  const owner = state.ownerHeel?.key ?? null;
  if (system === null && owner === null) return "new";
  if (system === null) return "migrate";
  if (owner === null) return "kept";
  if (owner === system) return "leftover";
  return "both";
}

export function dataSteps(
  state: WindowsState,
  layout: WindowsLayout,
  mode: DataMode,
  found: string[],
  notes: string[],
): WinStep[] {
  const { data } = layout;
  const steps: WinStep[] = [];
  if (state.data.exists && state.data.closed) {
    found.push(`${data}, which only SYSTEM, Administrators and heel's account can open`);
  } else {
    steps.push({
      id: "home",
      title: `Made ${data}, which only SYSTEM, Administrators and heel's account can open`,
      actions: [{ kind: "mkdir", path: `${data}\\logs` }, closeData(layout)],
    });
  }
  const old = state.ownerHeel;
  if (mode === "new") {
    steps.push({
      id: "init",
      title: `Set heel up in ${data} (heel init)`,
      actions: [heelRun(layout, data, ["init", "--yes", "--approve-from", "this-computer"])],
    });
  }
  if (old !== null && (mode === "migrate" || mode === "leftover")) {
    const stop: WinRun = {
      ...heelRun(layout, old.dir, ["stop"]),
      unchanged: { when: "isn't running", say: `Your heel in ${old.dir} wasn't running` },
      okCodes: [1, 3],
    };
    steps.push({ id: "stop-old", title: `Stopped your heel in ${old.dir}`, actions: [stop] });
  }
  if (old !== null && mode === "migrate") {
    const icacls = sys32(layout, "icacls.exe");
    steps.push(
      {
        id: "copy",
        title: `Copied ${old.dir} to ${data}`,
        actions: [{ kind: "copy", from: old.dir, to: data, last: "master.key" }],
      },
      {
        id: "rewrite",
        title: `Pointed heel.yaml and cloudflared.yml at ${data} instead of ${old.dir}`,
        actions: [
          {
            kind: "rewrite",
            files: [`${data}\\heel.yaml`, `${data}\\cloudflared.yml`],
            from: old.dir,
            to: data,
          },
        ],
      },
      {
        id: "own-data",
        title: `Made everything in ${data} heel's alone`,
        actions: [winRun(icacls, [`${data}\\*`, "/reset", "/T", "/C", "/Q"])],
      },
    );
  }
  if (mode !== "new" && mode !== "migrate") found.push(`heel's data in ${data}`);
  if (mode === "both" && old !== null) {
    notes.push(
      `${old.dir} holds a different heel than ${data}, so heel install left both alone. Your agents can read that copy's master key: once you've moved what you need, delete it.`,
    );
  }
  return steps;
}
