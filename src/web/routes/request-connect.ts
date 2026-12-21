import { resolveAll } from "../../definitions/mcp/public-only.ts";
import { needsKey, publicHostProblem, serviceLabel } from "../../requests/connection.ts";
import type { ConnectionRequestRow } from "../../store/agent-requests.ts";
import type { Failure } from "../../util/result.ts";
import { connectAccount } from "../../vault/connect.ts";
import type { KeyCheck } from "../../vault/key-check.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import { stringField } from "../http.ts";

/**
 * Connecting the account a request asks for, after the passkey: shared by
 * connecting it alone and connecting it with the rules its agent proposed.
 */

/** Longer than any real API key; a paste past it is a mistake. */
const MAX_KEY_CHARS = 8_192;

/** What the service says about a pasted key; null when the service takes none or can't be asked. */
async function checkedKey(
  deps: HumanPlaneDeps,
  provider: string,
  key: string,
): Promise<KeyCheck | null> {
  if (needsKey(provider) && deps.checkKey !== undefined) return deps.checkKey(provider, key);
  return null;
}

/** The page after connecting; `&unchecked` cautions that the service couldn't check the key. */
export function approvedHref(id: string, checked: KeyCheck | null): string {
  if (checked?.status === "unchecked")
    return `/requests/${encodeURIComponent(id)}?approved&unchecked`;
  return `/requests/${encodeURIComponent(id)}?approved`;
}

type ConnectInput =
  | { ok: true; pasted: string; checked: KeyCheck | null }
  | (Failure<"no_key" | "key_rejected" | "private_host"> & { status: 400 | 409 });

/**
 * The key the owner pasted, checked with its service, and the MCP server's
 * host checked before heel ever contacts it. The key is the one thing read
 * from the confirm body. It goes to the vault and nowhere else: not the
 * request row, not a log line, not the redirect.
 */
export async function connectionInput(
  deps: HumanPlaneDeps,
  row: ConnectionRequestRow,
  body: Record<string, unknown> | null,
): Promise<ConnectInput> {
  const { details } = row;
  const pasted = stringField(body, "key")?.trim() ?? "";
  if (needsKey(details.provider) && (pasted === "" || pasted.length > MAX_KEY_CHARS)) {
    const message = `Paste the ${serviceLabel(details)} key, then connect again.`;
    return { ok: false, code: "no_key", message, status: 400 };
  }
  // A key the service turns down is never stored, and the request keeps waiting.
  const checked = await checkedKey(deps, details.provider, pasted);
  if (checked?.status === "rejected") {
    return { ok: false, code: "key_rejected", message: checked.message, status: 409 };
  }
  // A name the agent gave may resolve inside the network; check before heel ever contacts it.
  if (details.url !== undefined) {
    const unsafe = await publicHostProblem(details.url, deps.resolveHost ?? resolveAll);
    if (unsafe !== null) return { ok: false, code: "private_host", message: unsafe, status: 409 };
  }
  return { ok: true, pasted, checked };
}

/** Makes the account the stored request asks for; run inside `approveRequest`. */
export function connectFromRequest(
  deps: HumanPlaneDeps,
  row: ConnectionRequestRow,
  pasted: string,
  now: Date,
) {
  const { details } = row;
  const connected = connectAccount(
    deps.db,
    deps.upstreamOAuth?.vault ?? null,
    {
      orgId: deps.orgId,
      ownerId: row.ownerId,
      provider: details.provider,
      alias: details.alias,
      ...(details.url !== undefined && { url: details.url }),
      ...(details.oauth !== undefined && { oauth: details.oauth }),
      // heel contacts this server, its redirects and its sign-in only on public hosts.
      ...(details.url !== undefined && { publicOnly: true }),
      ...(needsKey(details.provider) && {
        credential: { type: "static" as const, value: pasted },
      }),
    },
    now,
  );
  if (!connected.ok) return connected;
  deps.icons?.connected(connected.account.accountId);
  return { ok: true as const, accountId: connected.account.accountId };
}
