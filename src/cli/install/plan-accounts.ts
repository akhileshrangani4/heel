import type { Failure } from "../../util/result.ts";
import { run, type Step } from "./actions.ts";
import type { Layout } from "./layout.ts";
import type { InstallState } from "./state.ts";

/** heel's user and group: the first steps of `sudo heel install` (plan.ts). */

export type PlanCode =
  | "user_without_group"
  | "no_free_id"
  | "no_cloudflared"
  | "cloudflared_not_signed_in"
  | "install_parent_unsafe";

/** Pure: the lowest ID from 450 to 499 that no user and no group has, or null. */
export function freeRoleId(taken: InstallState["takenIds"], from = 450): number | null {
  for (let id = from; id <= 499; id++) {
    if (!taken.users.includes(id) && !taken.groups.includes(id)) return id;
  }
  return null;
}

export function accountSteps(
  state: InstallState,
  layout: Layout,
  steps: Step[],
  found: string[],
): Failure<PlanCode> | null {
  const { user: name, home } = layout;
  if (state.user !== null && state.group === null) {
    return {
      ok: false,
      code: "user_without_group",
      message: `The user ${name} exists but its group doesn't. Remove the user, or create the group ${name} for it, then run this again.`,
    };
  }
  if (layout.os === "linux") {
    if (state.group === null) {
      steps.push({
        id: "group",
        title: `Created the ${name} group`,
        actions: [run("/usr/sbin/groupadd", ["--system", name])],
      });
    }
    if (state.user === null) {
      steps.push({
        id: "user",
        title: `Created the ${name} system user`,
        actions: [
          run("/usr/sbin/useradd", [
            "--system",
            "--gid",
            name,
            "--home-dir",
            home,
            "--no-create-home",
            "--shell",
            "/usr/sbin/nologin",
            name,
          ]),
        ],
      });
    }
  } else {
    let gid = state.group?.gid ?? null;
    if (gid === null) {
      gid = freeRoleId(state.takenIds);
      if (gid === null) {
        return {
          ok: false,
          code: "no_free_id",
          message:
            "No ID from 450 to 499 is free for both a user and a group. Free one, then run this again.",
        };
      }
      steps.push({
        id: "group",
        title: `Created the ${name} group (GID ${gid})`,
        actions: [
          run("/usr/sbin/dseditgroup", ["-o", "create", "-i", String(gid), "-r", "heel", name]),
        ],
      });
    }
    if (state.user === null) {
      let uid: number | null = gid;
      if (state.takenIds.users.includes(gid))
        uid = freeRoleId({ users: state.takenIds.users, groups: [] });
      if (uid === null) {
        return {
          ok: false,
          code: "no_free_id",
          message: "No user ID from 450 to 499 is free. Free one, then run this again.",
        };
      }
      steps.push({
        id: "user",
        title: `Created the ${name} user (UID ${uid}), hidden from the login window`,
        actions: [
          run("/usr/sbin/sysadminctl", [
            "-addUser",
            name,
            "-fullName",
            "heel",
            "-UID",
            String(uid),
            "-GID",
            String(gid),
            "-roleAccount",
          ]),
          run("/usr/bin/dscl", [".", "-create", `/Users/${name}`, "NFSHomeDirectory", home]),
        ],
      });
    }
  }
  if (state.group !== null) found.push(`The ${name} group (GID ${state.group.gid})`);
  if (state.user !== null) {
    found.push(`The ${name} user (UID ${state.user.uid})`);
    if (state.user.home !== home) {
      let action = run("/usr/sbin/usermod", ["--home", home, name]);
      if (layout.os === "macos")
        action = run("/usr/bin/dscl", [".", "-create", `/Users/${name}`, "NFSHomeDirectory", home]);
      steps.push({ id: "user-home", title: `Set ${name}'s home to ${home}`, actions: [action] });
    }
  }
  return null;
}
