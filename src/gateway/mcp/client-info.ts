import { setTokenClientName } from "../../store/agent-tokens.ts";
import type { HeelDb } from "../../store/db.ts";
import type { AuthenticatedAgent } from "../agent-tokens.ts";

/**
 * Which MCP client an agent is using, as the client names itself
 * (`clientInfo.name`, e.g. "claude-code"): in `initialize`, or, from protocol
 * revision 2026-07-28 on, in the `_meta` every request carries. Self-reported,
 * so it sets only a label and how long a call is held, and no rule reads it.
 */

/** Where a 2026-07-28 request carries the client's `clientInfo`. */
const CLIENT_INFO_META = "io.modelcontextprotocol/clientInfo";

/** Names longer than this, or with other characters, are not recorded. */
const CLIENT_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._@/()+-]{0,79}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Pure: the client name a request (or a batch) carries, from `initialize` or
 * a request's `_meta` envelope, or null.
 */
export function clientNameFrom(body: unknown): string | null {
  for (const message of messagesOf(body)) {
    if (!isRecord(message)) continue;
    const params = message["params"];
    if (!isRecord(params)) continue;
    const name = clientInfoOf(message["method"], params)["name"];
    if (typeof name === "string" && CLIENT_NAME.test(name.trim())) return name.trim();
  }
  return null;
}

/** `initialize` names the client in its params; any other request, in its `_meta`. */
function clientInfoOf(method: unknown, params: Record<string, unknown>): Record<string, unknown> {
  if (method === "initialize") return recordOr(params["clientInfo"]);
  return recordOr(recordOr(params["_meta"])[CLIENT_INFO_META]);
}

function recordOr(value: unknown): Record<string, unknown> {
  if (isRecord(value)) return value;
  return {};
}

/** A JSON-RPC body is one message or a batch of them. */
function messagesOf(body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  return [body];
}

/**
 * Records the client a request names on the token it came with, so a later
 * request can say "via Claude Code", and returns the name this request goes
 * by: the one it carries, else the token's. Best effort: a body that isn't
 * JSON is left for the SDK to refuse.
 */
export async function noteClient(
  db: HeelDb,
  request: Request,
  agent: AuthenticatedAgent,
): Promise<string | null> {
  const known = agent.clientName ?? null;
  if (request.method !== "POST") return known;
  const body: unknown = await request
    .clone()
    .json()
    .catch(() => null);
  const name = clientNameFrom(body);
  if (name === null) return known;
  if (name !== known) setTokenClientName(db, agent.tokenId, name);
  return name;
}
