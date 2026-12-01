import { parseDocument } from "yaml";
import { type Layout, parentOf } from "./layout.ts";
import {
  dsclValue,
  getentFields,
  type InstallState,
  listedIds,
  nodeVersionFromHeader,
} from "./state.ts";
import type { InstallSystem } from "./system.ts";

/** Where heel install looks for a cloudflared to copy into the install, so launchd's PATH finds one. */
export const CLOUDFLARED_SOURCES = [
  "/opt/homebrew/bin/cloudflared",
  "/usr/local/bin/cloudflared",
  "/usr/bin/cloudflared",
];

type Accounts = Pick<InstallState, "group" | "user" | "takenIds"> & { ownerHome: string | null };

function usesTunnel(text: string | null): boolean {
  if (text === null) return false;
  return parseDocument(text).getIn(["tunnel", "cloudflare", "config"]) !== undefined;
}

function number(text: string | null | undefined): number | null {
  if (text === null || text === undefined || !/^\d+$/.test(text)) return null;
  return Number(text);
}

async function macAccounts(
  sys: InstallSystem,
  layout: Layout,
  ownerName: string | null,
): Promise<Accounts> {
  const dscl = async (args: string[]) => {
    const result = await sys.run("/usr/bin/dscl", [".", ...args]);
    if (result.code !== 0) return "";
    return result.output;
  };
  const group = number(
    dsclValue(await dscl(["-read", `/Groups/${layout.user}`, "PrimaryGroupID"]), "PrimaryGroupID"),
  );
  const user = await dscl([
    "-read",
    `/Users/${layout.user}`,
    "UniqueID",
    "PrimaryGroupID",
    "NFSHomeDirectory",
  ]);
  const uid = number(dsclValue(user, "UniqueID"));
  let ownerHome: string | null = null;
  if (ownerName !== null) {
    ownerHome = dsclValue(
      await dscl(["-read", `/Users/${ownerName}`, "NFSHomeDirectory"]),
      "NFSHomeDirectory",
    );
  }
  const accounts: Accounts = {
    group: null,
    user: null,
    takenIds: {
      users: listedIds(await dscl(["-list", "/Users", "UniqueID"])),
      groups: listedIds(await dscl(["-list", "/Groups", "PrimaryGroupID"])),
    },
    ownerHome,
  };
  if (group !== null) accounts.group = { gid: group };
  if (uid !== null) {
    const gid = number(dsclValue(user, "PrimaryGroupID")) ?? -1;
    accounts.user = { uid, gid, home: dsclValue(user, "NFSHomeDirectory") ?? "" };
  }
  return accounts;
}

async function linuxAccounts(
  sys: InstallSystem,
  layout: Layout,
  ownerName: string | null,
): Promise<Accounts> {
  const getent = async (db: string, name: string) => {
    const result = await sys.run("/usr/bin/getent", [db, name]);
    if (result.code !== 0) return null;
    return getentFields(result.output);
  };
  const group = await getent("group", layout.user);
  const user = await getent("passwd", layout.user);
  const accounts: Accounts = {
    group: null,
    user: null,
    takenIds: { users: [], groups: [] },
    ownerHome: null,
  };
  if (ownerName !== null) accounts.ownerHome = (await getent("passwd", ownerName))?.[5] ?? null;
  const gid = number(group?.[2]);
  if (gid !== null) accounts.group = { gid };
  const uid = number(user?.[2]);
  if (uid !== null && user !== null) {
    accounts.user = { uid, gid: number(user[3]) ?? -1, home: user[5] ?? "" };
  }
  return accounts;
}

/** Whether launchd or systemd has heel's service, and whether heel is running under it. */
async function serviceState(
  sys: InstallSystem,
  layout: Layout,
): Promise<{ loaded: boolean; running: boolean }> {
  const name = layout.service.name;
  if (layout.os === "macos") {
    const printed = await sys.run("/bin/launchctl", ["print", `system/${name}`]);
    return { loaded: printed.code === 0, running: /\bstate = running\b/.test(printed.output) };
  }
  const enabled = await sys.run("/bin/systemctl", ["is-enabled", "--quiet", name]);
  const active = await sys.run("/bin/systemctl", ["is-active", "--quiet", name]);
  return { loaded: enabled.code === 0, running: active.code === 0 };
}

/** The `version` in a package.json, or null for none or a broken file. */
function versionIn(text: string | null): string | null {
  if (text === null) return null;
  try {
    const version = (JSON.parse(text) as { version?: unknown }).version;
    if (typeof version === "string" && version !== "") return version;
    return null;
  } catch {
    return null;
  }
}

/** Reads what's there. Changes nothing, and runs nothing from the install. */
export async function probeInstall(
  sys: InstallSystem,
  layout: Layout,
  ownerName: string | null,
): Promise<InstallState> {
  const lookUp = { macos: macAccounts, linux: linuxAccounts }[layout.os];
  const accounts = await lookUp(sys, layout, ownerName);
  const { prefix, home } = layout;
  const homeStat = sys.stat(home);
  const uid = accounts.user?.uid;
  const rootOwned = [
    prefix,
    `${prefix}/bin`,
    `${prefix}/bin/node`,
    `${prefix}/bin/cloudflared`,
    `${prefix}/lib/node_modules/useheel`,
  ].every((path) => {
    const stat = sys.stat(path);
    return stat === null || (stat.uid === 0 && !stat.symlink);
  });
  const parent = sys.stat(parentOf(prefix));
  const heelPackage = sys.readText(`${prefix}/lib/node_modules/useheel/package.json`);
  const heelVersion = versionIn(heelPackage);
  let owner: InstallState["owner"] = null;
  const ownerHome = accounts.ownerHome ?? "";
  if (ownerName !== null && ownerHome.startsWith("/")) owner = { name: ownerName, home: ownerHome };
  let ownerHeel: InstallState["ownerHeel"] = null;
  const ownerDir = owner && `${owner.home}/.heel`;
  if (ownerDir !== null && sys.stat(ownerDir)?.directory === true) {
    ownerHeel = {
      dir: ownerDir,
      key: sys.sha256(`${ownerDir}/master.key`),
      tunnel: usesTunnel(sys.readText(`${ownerDir}/heel.yaml`)),
    };
  }
  const systemYaml = sys.readText(`${home}/heel.yaml`);
  const systemTunnelYaml = sys.readText(`${home}/cloudflared.yml`) ?? "";
  let ownerCert: string | null = null;
  if (owner !== null && sys.stat(`${owner.home}/.cloudflared/cert.pem`) !== null) {
    ownerCert = `${owner.home}/.cloudflared/cert.pem`;
  }
  return {
    owner,
    group: accounts.group,
    user: accounts.user,
    takenIds: accounts.takenIds,
    home: {
      exists: homeStat?.directory === true,
      owned: uid !== undefined && homeStat?.uid === uid,
      private: homeStat !== null && homeStat.mode === 0o700,
      logs: sys.stat(`${home}/logs`)?.directory === true,
    },
    node: nodeVersionFromHeader(sys.readText(`${prefix}/include/node/node_version.h`)),
    heelVersion,
    installRootOwned: rootOwned,
    installParentRootOnly:
      parent === null || (parent.uid === 0 && !parent.symlink && (parent.mode & 0o022) === 0),
    cloudflared: {
      installed: sys.stat(`${prefix}/bin/cloudflared`) !== null,
      source: CLOUDFLARED_SOURCES.find((path) => sys.stat(path) !== null) ?? null,
    },
    system: {
      key: sys.sha256(`${home}/master.key`),
      tunnel: usesTunnel(systemYaml),
      mentionsOwner:
        ownerDir !== null && `${systemYaml ?? ""}${systemTunnelYaml}`.includes(ownerDir),
    },
    ownerHeel,
    cert: { owner: ownerCert, system: sys.stat(`${home}/.cloudflared/cert.pem`) !== null },
    service: { text: sys.readText(layout.service.path), ...(await serviceState(sys, layout)) },
  };
}
