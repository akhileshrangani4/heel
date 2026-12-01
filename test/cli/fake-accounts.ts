import type { RunResult } from "../../src/cli/install/system.ts";

/** The fake machine's directory service: what dscl (macOS) and getent (Linux) answer. */

type Users = Map<string, { uid: number; gid: number; home: string }>;
type Groups = Map<string, number>;

export function dscl(users: Users, groups: Groups, args: string[]): RunResult {
  const [, verb, record = ""] = args;
  const [, kind, name = ""] = record.split("/");
  if (verb === "-create") {
    const user = users.get(name);
    if (user !== undefined) user.home = args.at(-1) ?? "";
    return { code: 0, output: "" };
  }
  if (verb === "-list" && kind === "Users") {
    return {
      code: 0,
      output: [...users.entries()].map(([n, u]) => `${n} ${u.uid}`).join("\n"),
    };
  }
  if (verb === "-list") {
    return {
      code: 0,
      output: [...groups.entries()].map(([n, g]) => `${n} ${g}`).join("\n"),
    };
  }
  if (kind === "Groups") {
    const gid = groups.get(name);
    if (gid === undefined) return { code: 56, output: "eDSRecordNotFound" };
    return { code: 0, output: `PrimaryGroupID: ${gid}` };
  }
  const user = users.get(name);
  if (user === undefined) return { code: 56, output: "eDSRecordNotFound" };
  return {
    code: 0,
    output: `NFSHomeDirectory: ${user.home}\nPrimaryGroupID: ${user.gid}\nUniqueID: ${user.uid}`,
  };
}

export function getent(users: Users, groups: Groups, args: string[]): RunResult {
  const [db, name = ""] = args;
  if (db === "group") {
    const gid = groups.get(name);
    if (gid === undefined) return { code: 2, output: "" };
    return { code: 0, output: `${name}:x:${gid}:` };
  }
  const user = users.get(name);
  if (user === undefined) return { code: 2, output: "" };
  return { code: 0, output: `${name}:x:${user.uid}:${user.gid}::${user.home}:/bin/sh` };
}
