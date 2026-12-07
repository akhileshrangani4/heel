import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isMap, isScalar, parseDocument } from "yaml";
import { passkeyRpIdsIn } from "../store/db.ts";
import type { Failure } from "../util/result.ts";

/**
 * Where the owner approves from, set up by `heel init
 * --approve-from`. A passkey only works on the address it was made on, so the
 * address is settled here, before any passkey exists, and must stay put.
 *
 * - `this-computer`: the approval page stays on 127.0.0.1; nothing to do.
 * - `tailscale`: `tailscale serve` gives both planes an HTTPS address on the
 *   tailnet (the devices its access rules let in), and keeps them up itself.
 * - `cloudflare`: a named tunnel on the owner's own domain, whose address
 *   never changes. heel creates it, routes DNS, writes the cloudflared
 *   config, and runs the tunnel alongside itself (src/gateway/tunnel.ts).
 *
 * tailscale.ts and cloudflare.ts set up those two. This file holds the rest:
 * the choice, the addresses heel.yaml gets, and the checks that keep a passkey
 * working.
 */

export const APPROVE_FROM = ["this-computer", "tailscale", "cloudflare"] as const;
export type ApproveFrom = (typeof APPROVE_FROM)[number];

export function isApproveFrom(value: string): value is ApproveFrom {
  return (APPROVE_FROM as readonly string[]).includes(value);
}

export interface PublicAddresses {
  /** The approval page: becomes `public_url`. */
  approvals: string;
  /**
   * The agent plane: becomes `agent_public_url`. Null when agents connect on
   * this computer only, so heel.yaml has none.
   */
  agents: string | null;
}

export type SetupOutcome<Code extends string> =
  | { ok: true; addresses: PublicAddresses | null }
  | Failure<Code>;

/** The ports heel.yaml listens on, defaults when it doesn't say. */
export function listenPorts(configText: string | null): { agent: number; human: number } {
  const ports = { agent: 7300, human: 7301 };
  if (configText === null) return ports;
  const doc = parseDocument(configText);
  const port = (key: "agent" | "human") => portOf(doc.getIn(["listen", key]));
  return { agent: port("agent") ?? ports.agent, human: port("human") ?? ports.human };
}

/** The port a `listen` address ends in, when it names a real one. */
function portOf(address: unknown): number | null {
  if (typeof address !== "string") return null;
  const digits = /:(\d+)$/.exec(address)?.[1];
  if (digits === undefined) return null;
  const n = Number(digits);
  if (n >= 1 && n <= 65_535) return n;
  return null;
}

/** `public_url` and `agent_public_url` as heel.yaml has them, or null where it doesn't. */
export function configuredAddresses(configText: string | null): {
  approvals: string | null;
  agents: string | null;
} {
  if (configText === null) return { approvals: null, agents: null };
  const doc = parseDocument(configText);
  const get = (key: string): string | null => {
    const value = doc.get(key);
    if (value === undefined || value === null) return null;
    return String(value);
  };
  return { approvals: get("public_url"), agents: get("agent_public_url") };
}

function origin(text: string): string | null {
  try {
    return new URL(text).origin;
  } catch {
    return null;
  }
}

/** Whether `before`, an address heel.yaml had, is `after`; never when it had none. */
export function sameAddress(before: string | null, after: string): boolean {
  return before !== null && origin(before) === origin(after);
}

/**
 * Why heel.yaml can't take these addresses, or null when it can. Changes
 * nothing. Dropping `agent_public_url` is fine: passkeys bind only to the
 * approval address.
 */
export function addressProblem(configPath: string, addresses: PublicAddresses): string | null {
  const doc = parseDocument(readFileSync(configPath, "utf8"));
  if (!isMap(doc.contents)) return `${configPath} isn't a mapping`;
  for (const [key, value] of [
    ["public_url", addresses.approvals],
    ["agent_public_url", addresses.agents],
  ] as const) {
    const current = doc.get(key);
    if (current === undefined || current === null || value === null) continue;
    if (origin(String(current)) !== origin(value)) {
      return `${configPath} already has ${key}: ${String(current)}, and a passkey only works where it was made. To move anyway, edit ${key} yourself and make your passkey again.`;
    }
  }
  return null;
}

/**
 * Writes the addresses into heel.yaml, keeping everything else as it is.
 * Refuses to change an address already set: a passkey made on the old one
 * would stop working. Agents null removes `agent_public_url`.
 */
export function writeAddresses(
  configPath: string,
  addresses: PublicAddresses,
): { ok: true; changed: boolean } | Failure<"address_set" | "not_a_mapping"> {
  const problem = addressProblem(configPath, addresses);
  if (problem !== null) return { ok: false, code: "address_set", message: problem };
  const doc = parseDocument(readFileSync(configPath, "utf8"));
  if (!isMap(doc.contents)) {
    return { ok: false, code: "not_a_mapping", message: `${configPath} isn't a mapping` };
  }
  let changed = false;
  const addingPublicUrl = doc.get("public_url") == null;
  for (const [key, value] of [
    ["public_url", addresses.approvals],
    ["agent_public_url", addresses.agents],
  ] as const) {
    if (value === null) {
      if (doc.has(key)) {
        doc.delete(key);
        changed = true;
      }
      continue;
    }
    const current = doc.get(key);
    if (current === undefined || current === null) {
      doc.set(doc.createNode(key), value);
      changed = true;
    }
  }
  if (addingPublicUrl) {
    const key = doc.contents.items.find(
      (pair) => isScalar(pair.key) && pair.key.value === "public_url",
    )?.key;
    if (isScalar(key)) key.commentBefore = addressComment(addresses.agents !== null);
  }
  if (changed) writeFileSync(configPath, doc.toString());
  return { ok: true, changed };
}

/** The comment heel.yaml's addresses get, without agents when they connect on this computer only. */
function addressComment(agents: boolean): string {
  const passkey = " A passkey only works on the address it was made on: don't change";
  if (!agents) return ` Where you approve, set by heel init.\n${passkey} it lightly.`;
  return ` Where you approve, and where agents connect, set by heel init.\n${passkey} these lightly.`;
}

/**
 * Whether these addresses keep every passkey working: one made for heel's
 * current address stops working once heel moves, so heel moves only when
 * told to (`--new-address`). Passkeys an earlier move already retired don't
 * count, and keeping the address moves nothing. A database heel can't read
 * fails closed, since heel can't tell what a move would break.
 *
 * `before` is the approval address heel.yaml has now; none means localhost.
 */
export function passkeyCheck(
  databasePath: string,
  addresses: PublicAddresses,
  before: string | null,
): { ok: true } | Failure<"passkey_elsewhere" | "database_unreadable"> {
  if (!existsSync(databasePath)) return { ok: true };
  const read = passkeyRpIdsIn(databasePath);
  if (!read.ok) {
    return {
      ok: false,
      code: "database_unreadable",
      message: `heel couldn't read its passkeys in ${databasePath}: ${read.message}. It changed nothing, since a passkey only works where it was made and heel can't check yours. If you upgraded heel and haven't started it since, run heel start once so it updates the database. Otherwise fix the database. Then run this again, or pass --new-address to make a new passkey anyway.`,
    };
  }
  const target = new URL(addresses.approvals).hostname;
  let current = "localhost";
  if (before !== null) current = new URL(before).hostname;
  if (current === target) return { ok: true };
  // A passkey with no recorded host predates hosts being recorded, and works at the current address.
  const working = read.rpIds.filter((rp) => rp === null || rp === current);
  if (working.length === 0) return { ok: true };
  return {
    ok: false,
    code: "passkey_elsewhere",
    message: `heel already has a passkey made for ${current}, and a passkey only works where it was made. To move to ${addresses.approvals} and make a new one, run this again with --new-address.`,
  };
}
