/**
 * Where `sudo heel install` puts things on each system, and the programs it
 * runs, always by absolute path: it runs as root, so nothing is looked up on
 * a PATH the owner (or an agent) could have changed.
 */

export type Os = "macos" | "linux";

export interface Layout {
  os: Os;
  /** heel's own user and its group, which have the same name. */
  user: string;
  /** heel's home: its data, master key and logs. */
  home: string;
  /** Node and heel, owned by root. */
  prefix: string;
  /** root's group: who owns the install besides root. */
  rootGroup: string;
  /** The LaunchDaemon plist or systemd unit, and what launchd or systemd calls it. */
  service: { path: string; name: string };
  /** The `heel` on everyone's PATH, which runs the one in `prefix` (launcher.ts). */
  launcher: string;
  /** nodejs.org's name for this OS in a Node tarball. */
  nodeOs: string;
  bin: Readonly<
    Record<"chown" | "chmod" | "mkdir" | "cp" | "mv" | "rm" | "find" | "tar" | "ps" | "ls", string>
  >;
}

export const MACOS: Layout = {
  os: "macos",
  user: "_heel",
  home: "/var/heel",
  prefix: "/opt/heel",
  rootGroup: "wheel",
  service: { path: "/Library/LaunchDaemons/dev.useheel.heel.plist", name: "dev.useheel.heel" },
  launcher: "/usr/local/bin/heel",
  nodeOs: "darwin",
  bin: {
    chown: "/usr/sbin/chown",
    chmod: "/bin/chmod",
    mkdir: "/bin/mkdir",
    cp: "/bin/cp",
    mv: "/bin/mv",
    rm: "/bin/rm",
    find: "/usr/bin/find",
    tar: "/usr/bin/tar",
    ps: "/bin/ps",
    ls: "/bin/ls",
  },
};

export const LINUX: Layout = {
  os: "linux",
  user: "heel",
  home: "/var/lib/heel",
  prefix: "/opt/heel",
  rootGroup: "root",
  service: { path: "/etc/systemd/system/heel.service", name: "heel" },
  launcher: "/usr/local/bin/heel",
  nodeOs: "linux",
  bin: {
    chown: "/bin/chown",
    chmod: "/bin/chmod",
    mkdir: "/bin/mkdir",
    cp: "/bin/cp",
    mv: "/bin/mv",
    rm: "/bin/rm",
    find: "/usr/bin/find",
    tar: "/bin/tar",
    ps: "/bin/ps",
    ls: "/bin/ls",
  },
};

/** The layout for a Node `process.platform`, or null where heel can't install itself. */
export function layoutFor(platform: string): Layout | null {
  if (platform === "darwin") return MACOS;
  if (platform === "linux") return LINUX;
  return null;
}

export const SUDO = "/usr/bin/sudo";
export const ENV = "/usr/bin/env";

/**
 * Where heel install builds a new /opt/heel or heel's home before renaming
 * it into place, so a run that stops partway leaves the old one (or none),
 * never half of one. A rerun starts this folder over.
 */
export function staging(path: string): string {
  return `${path}.incoming`;
}

/** The folder holding `path`: whoever can write to it can swap `path` for their own. */
export function parentOf(path: string): string {
  return path.slice(0, path.lastIndexOf("/"));
}

export function nodeBin(layout: Layout): string {
  return `${layout.prefix}/bin/node`;
}

export function heelBin(layout: Layout): string {
  return `${layout.prefix}/bin/heel`;
}

/** heel's package in the install, where root's npm puts it. */
export function installedPackage(layout: Layout): string {
  return `${layout.prefix}/lib/node_modules/useheel`;
}

/** The PATH heel runs with: its own Node first, then the system's. */
export function servicePath(layout: Layout): string {
  return `${layout.prefix}/bin:/usr/bin:/bin:/usr/sbin:/sbin`;
}

/**
 * `sudo -u <user> env ... node heel <args>`: a heel command as `user`, with
 * heel's home. HOME is set too, since sudo may keep the caller's: heel's
 * user's HOME is heel's home; the owner's is the folder holding ~/.heel.
 */
export function heelAs(layout: Layout, user: string, home: string, args: readonly string[]) {
  let userHome = home;
  if (user !== layout.user) userHome = home.slice(0, home.lastIndexOf("/"));
  return {
    kind: "run" as const,
    command: SUDO,
    args: [
      "-u",
      user,
      ENV,
      `HEEL_HOME=${home}`,
      `HOME=${userHome}`,
      `PATH=${layout.prefix}/bin:/usr/bin:/bin`,
      nodeBin(layout),
      heelBin(layout),
      ...args,
    ],
    // heel's user may not be able to open the folder sudo was run in.
    cwd: "/",
  };
}

/** What stops the system heel, so the old one in ~/.heel can start again. */
export function stopServiceLine(layout: Layout): string {
  if (layout.os === "macos") return `sudo launchctl bootout system/${layout.service.name}`;
  return `sudo systemctl disable --now ${layout.service.name}`;
}

/** Pure: the LaunchDaemon that starts heel at boot, as `_heel` (docs/running.md). */
export function launchDaemon(layout: Layout): string {
  const log = `${layout.home}/logs/heel.log`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${layout.service.name}</string>
  <key>UserName</key>
  <string>${layout.user}</string>
  <key>GroupName</key>
  <string>${layout.user}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${nodeBin(layout)}</string>
    <string>${heelBin(layout)}</string>
    <string>serve</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HEEL_HOME</key>
    <string>${layout.home}</string>
    <key>HOME</key>
    <string>${layout.home}</string>
    <key>PATH</key>
    <string>${servicePath(layout)}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>StandardOutPath</key>
  <string>${log}</string>
  <key>StandardErrorPath</key>
  <string>${log}</string>
</dict>
</plist>
`;
}

/**
 * Pure: the systemd unit that starts heel at boot, as `heel`. systemd makes
 * /run/heel for it, heel's own, where heel binds its admin socket
 * (src/config/resolve.ts); `heel` can't make a folder in /run itself.
 */
export function systemdUnit(layout: Layout): string {
  const log = `${layout.home}/logs/heel.log`;
  return `[Unit]
Description=heel, the permission gateway for AI agents
After=network-online.target
Wants=network-online.target

[Service]
User=${layout.user}
Group=${layout.user}
Environment=HEEL_HOME=${layout.home}
Environment=HOME=${layout.home}
Environment=PATH=${servicePath(layout)}
WorkingDirectory=${layout.home}
RuntimeDirectory=heel
RuntimeDirectoryMode=0700
ExecStart=${nodeBin(layout)} ${heelBin(layout)} serve
Restart=on-failure
StandardOutput=append:${log}
StandardError=append:${log}

[Install]
WantedBy=multi-user.target
`;
}

export function serviceText(layout: Layout): string {
  if (layout.os === "macos") return launchDaemon(layout);
  return systemdUnit(layout);
}
