import { realpath } from "node:fs/promises";
import { sep } from "node:path";
import type { CredentialInjection, SandboxNetwork } from "../../runner/spec.ts";

/** Pieces of running a CLI account's command: paths, output and the sandbox's network. */

/** The work root holding `dir`, both already resolved; null when none does. */
export function rootHolding(roots: readonly string[], dir: string): string | null {
  for (const root of roots) {
    if (dir === root || dir.startsWith(asPrefix(root))) return root;
  }
  return null;
}

function asPrefix(root: string): string {
  if (root.endsWith(sep)) return root;
  return `${root}${sep}`;
}

export async function resolved(path: string): Promise<string | null> {
  try {
    return await realpath(path);
  } catch {
    return null;
  }
}

export async function collect(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * A path into the sandbox's own files: `/proc`, `/dev/fd`, `/heel` (credential
 * files and the egress socket), however it is written (`--from-file=x=/heel/…`,
 * `@/proc/…`, `../../proc/…`).
 */
export function namesSandboxInternals(arg: string): boolean {
  return /(^|[=@:,]|\/)(\.\.\/)*\/?(proc|heel|dev\/fd|dev\/std(in|out|err))(\/|$)/.test(arg);
}

export function cliNetwork(
  egress: readonly string[],
  inject: CredentialInjection | undefined,
): SandboxNetwork {
  if (egress.length === 0) return { kind: "none" };
  return { kind: "egress", allow: egress, ...(inject !== undefined && { inject }) };
}
