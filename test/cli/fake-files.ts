import type { RunResult } from "../../src/cli/install/system.ts";

export interface Entry {
  text: string | null;
  uid: number;
  mode: number;
  directory: boolean;
  /** A symlink: `cp -P` copies it as one, and `find -type l` lists it. */
  link?: boolean;
}

export type Files = Map<string, Entry>;

/** `path` and everything in it. */
export function under(files: Files, path: string): string[] {
  return [...files.keys()].filter((p) => p === path || p.startsWith(`${path}/`));
}

const ok = (output = ""): RunResult => ({ code: 0, output });

function chmod(files: Files, args: string[]): RunResult {
  const recursive = args[0] === "-R";
  const [how = "", ...paths] = args.filter((a) => a !== "-R");
  for (const path of paths) {
    let targets = [path];
    if (recursive) targets = under(files, path);
    for (const p of targets) {
      const entry = files.get(p);
      if (entry === undefined) continue;
      if (how === "700") entry.mode = 0o700;
      if (how === "go-rwx") entry.mode &= 0o700;
      if (how === "go-w") entry.mode &= ~0o022;
    }
  }
  return ok();
}

/** Copies are root's, as when root runs cp; `src/.` copies what's in `src`. */
function cp(files: Files, args: string[]): RunResult {
  const [source = "", dest = ""] = args.filter((a) => !a.startsWith("-"));
  if (!source.endsWith("/.")) {
    files.set(dest, { ...(files.get(source) as Entry), uid: 0 });
    return ok();
  }
  const from = source.slice(0, -2);
  const to = dest.replace(/\/$/, "");
  for (const p of under(files, from)) {
    if (p !== from)
      files.set(`${to}${p.slice(from.length)}`, { ...(files.get(p) as Entry), uid: 0 });
  }
  return ok();
}

/** mkdir, chown, chmod, cp, mv, rm and find; null for any other program. */
export function fileCommand(
  files: Files,
  name: string,
  args: string[],
  uidOf: (user: string) => number,
): RunResult | null {
  const paths = args.filter((a) => a.startsWith("/"));
  switch (name) {
    case "mkdir": {
      let mode = 0o755;
      if (args[0] === "-m") mode = Number.parseInt(args[1] ?? "", 8);
      for (const path of paths) {
        const parts = path.split("/");
        for (let i = 2; i <= parts.length; i++) {
          const p = parts.slice(0, i).join("/");
          if (!files.has(p)) files.set(p, { text: null, uid: 0, mode, directory: true });
        }
      }
      return ok();
    }
    case "chown": {
      const [owner = "", path = ""] = args.filter((a) => !a.startsWith("-"));
      const uid = uidOf(owner.split(":")[0] ?? "");
      for (const p of under(files, path)) (files.get(p) as Entry).uid = uid;
      return ok();
    }
    case "chmod":
      return chmod(files, args);
    case "cp":
      return cp(files, args);
    case "mv": {
      const [from = "", to = ""] = paths;
      for (const p of under(files, from)) {
        files.set(`${to}${p.slice(from.length)}`, files.get(p) as Entry);
        files.delete(p);
      }
      return ok();
    }
    case "rm":
      for (const p of under(files, args.at(-1) ?? "")) files.delete(p);
      return ok();
    case "find": {
      // `find dir ( -path pruned -type d ) -prune -o -type l -print`
      const [dir = "", pruned = ""] = paths;
      let skipped: string[] = [];
      if (files.get(pruned)?.directory === true) skipped = under(files, pruned);
      const links = under(files, dir).filter(
        (p) => files.get(p)?.link === true && !skipped.includes(p),
      );
      return ok(links.map((p) => `${p}\n`).join(""));
    }
    default:
      return null;
  }
}
