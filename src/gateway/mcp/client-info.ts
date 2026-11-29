import { setTokenClientName } from "../../store/agent-tokens.ts";
import type { HeelDb } from "../../store/db.ts";
import type { AuthenticatedAgent } from "../agent-tokens.ts";

/**
 * Which MCP client an agent is using, as the client names itself in
 * `initialize` (`clientInfo.name`, e.g. "claude-code"). Self-reported, so the
 * approval page shows it as a label and nothing ever decides on it.
 */

/** Names longer than this, or with other characters, are not recorded. */
const CLIENT_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._@/()+-]{0,79}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Pure: the client name an `initialize` request (or a batch holding one) carries, or null. */
export function clientNameFrom(body: unknown): string | null {
  for (const message of messagesOf(body)) {
    if (!isRecord(message) || message["method"] !== "initialize") continue;
    const params = message["params"];
    if (!isRecord(params)) continue;
    const info = params["clientInfo"];
    if (!isRecord(info)) continue;
    const name = info["name"];
    if (typeof name === "string" && CLIENT_NAME.test(name.trim())) return name.trim();
  }
  return null;
}

/** A JSON-RPC body is one message or a batch of them. */
function messagesOf(body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  return [body];
}

/**
 * Records the client an `initialize` names on the token it came with, so a
 * later request can say "via Claude Code". Best effort: a body that isn't
 * JSON is left for the SDK to refuse.
 */
export async function noteClient(
  db: HeelDb,
  request: Request,
  agent: AuthenticatedAgent,
): Promise<void> {
  if (request.method !== "POST") return;
  const body: unknown = await request
    .clone()
    .json()
    .catch(() => null);
  const name = clientNameFrom(body);
  if (name === null || name === agent.clientName) return;
  setTokenClientName(db, agent.tokenId, name);
}
