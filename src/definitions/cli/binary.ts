import { lstatSync, realpathSync } from "node:fs";
import { basename } from "node:path";

/**
 * A CLI account's binary, checked where it is used. heel stores the binary
 * itself, never a link an agent could repoint (I-34), so a path that is no
 * longer a regular file (an upgrade removed it, or a link stands in its
 * place) is refused, never followed. The owner points the account at the
 * new file with `heel account set <alias> --bin <path>`.
 */

/** `ok` when the path is a regular file and no link leads to it. */
export type BinaryState = "ok" | "missing";

export function binaryState(path: string): BinaryState {
  try {
    if (!lstatSync(path).isFile()) return "missing";
    if (realpathSync(path) !== path) return "missing";
    return "ok";
  } catch {
    return "missing";
  }
}

/** `<prefix>/Cellar/<formula>/<version>/<rest>`, as Homebrew lays out what it installs. */
const CELLAR = /^(.+)\/Cellar\/([^/]+)\/([^/]+)\/(.+)$/;

/**
 * The file Homebrew now installs in place of a binary an upgrade removed:
 * `<prefix>/bin/<name>` or `<prefix>/opt/<formula>/<rest>`, resolved, when
 * that is a regular file of the same formula at another version. Null for a
 * path outside a Cellar, or when nothing newer is there. Only ever shown to
 * the owner: heel never switches to it by itself.
 */
export function cellarSuccessor(path: string): string | null {
  const parts = CELLAR.exec(path);
  if (parts === null) return null;
  const [, prefix, formula, version, rest] = parts as unknown as [
    string,
    string,
    string,
    string,
    string,
  ];
  const keg = `${prefix}/Cellar/${formula}/`;
  for (const candidate of [`${prefix}/bin/${basename(path)}`, `${prefix}/opt/${formula}/${rest}`]) {
    const real = resolvedOrNull(candidate);
    if (real === null || real === path || !real.startsWith(keg)) continue;
    if (real.slice(keg.length).startsWith(`${version}/`)) continue;
    if (binaryState(real) === "ok") return real;
  }
  return null;
}

function resolvedOrNull(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/**
 * What the owner and the agent are told when an account's binary is gone:
 * the account, the path, and the command that fixes it.
 */
export function binaryMissingMessage(alias: string, command: string, path: string): string {
  const gone = `The binary for "${alias}" (${path}) isn't on heel's machine any more, or is now a link, so heel won't run it.`;
  const next = cellarSuccessor(path);
  if (next !== null) {
    return `${gone} An upgrade moved it. Point the account at the new one: heel account set ${alias} --bin ${next}`;
  }
  return `${gone} Point the account at the binary itself: heel account set ${alias} --bin "$(realpath "$(command -v ${command})")"`;
}

/** The same message for an agent, which can't fix it. */
export function binaryMissingDetail(alias: string, command: string, path: string): string {
  return `${binaryMissingMessage(alias, command, path)} Tell your user; retrying won't help.`;
}
