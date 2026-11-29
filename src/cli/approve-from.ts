import { existsSync, readFileSync, writeFileSync } from "node:fs";
import Database from "better-sqlite3";
import { isMap, isScalar, parseDocument } from "yaml";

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
  /** The agent plane: becomes `agent_public_url`. */
  agents: string;
}

export type SetupOutcome =
  | { ok: true; addresses: PublicAddresses | null }
  | { ok: false; problem: string };

/** The ports heel.yaml listens on, defaults when it doesn't say. */
export function listenPorts(configText: string | null): { agent: number; human: number } {
  const ports = { agent: 7300, human: 7301 };
  if (configText === null) return ports;
  const doc = parseDocument(configText);
  const port = (key: "agent" | "human") => {
    const value = doc.getIn(["listen", key]);
    const match = typeof value === "string" ? /:(\d+)$/.exec(value) : null;
    const n = match?.[1] === undefined ? null : Number(match[1]);
    return n !== null && n >= 1 && n <= 65_535 ? n : null;
  };
  return { agent: port("agent") ?? ports.agent, human: port("human") ?? ports.human };
}

/** `public_url` and `agent_public_url` as heel.yaml has them, or null where it doesn't. */
export function configuredAddresses(configText: string | null): {
  approvals: string | null;
  agents: string | null;
} {
  if (configText === null) return { approvals: null, agents: null };
  const doc = parseDocument(configText);
  const get = (key: string) => {
    const value = doc.get(key);
    return value === undefined || value === null ? null : String(value);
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

/** Why heel.yaml can't take these addresses, or null when it can. Changes nothing. */
export function addressProblem(configPath: string, addresses: PublicAddresses): string | null {
  const doc = parseDocument(readFileSync(configPath, "utf8"));
  if (!isMap(doc.contents)) return `${configPath} isn't a mapping`;
  for (const [key, value] of [
    ["public_url", addresses.approvals],
    ["agent_public_url", addresses.agents],
  ] as const) {
    const current = doc.get(key);
    if (current === undefined || current === null) continue;
    if (origin(String(current)) !== origin(value)) {
      return `${configPath} already has ${key}: ${String(current)}. Changing it means making your passkey again, since a passkey only works on the address it was made on. If that's what you want, edit ${key} yourself.`;
    }
  }
  return null;
}

/**
 * Writes the addresses into heel.yaml, keeping everything else as it is.
 * Refuses to change an address already set: a passkey made on the old one
 * would stop working.
 */
export function writeAddresses(
  configPath: string,
  addresses: PublicAddresses,
): { ok: true; changed: boolean } | { ok: false; problem: string } {
  const problem = addressProblem(configPath, addresses);
  if (problem !== null) return { ok: false, problem };
  const doc = parseDocument(readFileSync(configPath, "utf8"));
  if (!isMap(doc.contents)) return { ok: false, problem: `${configPath} isn't a mapping` };
  let changed = false;
  const addingPublicUrl = doc.get("public_url") == null;
  for (const [key, value] of [
    ["public_url", addresses.approvals],
    ["agent_public_url", addresses.agents],
  ] as const) {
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
    if (isScalar(key)) {
      key.commentBefore =
        " Where you approve, and where agents connect, set by heel init.\n A passkey only works on the address it was made on: don't change these lightly.";
    }
  }
  if (changed) writeFileSync(configPath, doc.toString());
  return { ok: true, changed };
}

/**
 * Why moving heel to these addresses would orphan a passkey, or null: a
 * passkey made for another address stops working once heel moves, so heel
 * moves only when told to (`--new-address`).
 */
export function passkeyProblem(databasePath: string, addresses: PublicAddresses): string | null {
  if (!existsSync(databasePath)) return null;
  const target = new URL(addresses.approvals).hostname;
  let rpIds: (string | null)[] = [];
  try {
    const db = new Database(databasePath, { readonly: true, fileMustExist: true });
    try {
      rpIds = (
        db.prepare("SELECT rp_id AS rpId FROM passkeys").all() as { rpId: string | null }[]
      ).map((row) => row.rpId);
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
  const elsewhere = rpIds.filter((rp) => rp !== target);
  if (elsewhere.length === 0) return null;
  const where = [...new Set(elsewhere.map((rp) => rp ?? "an earlier address"))].join(", ");
  return `heel already has a passkey made for ${where}. Moving heel to ${addresses.approvals} means making your passkey again there, since a passkey only works on the address it was made on. If that's what you want, run this again with --new-address.`;
}
