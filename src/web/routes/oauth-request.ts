import { isCodeChallenge } from "../../oauth/rules.ts";
import { type ClientRow, findClient } from "../../store/oauth.ts";
import type { Failure } from "../../util/result.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import type { ConnectRequest } from "../ui/connect.ts";

/** What the consent routes read from an authorization request, and how they answer a refused agent name. */

type ConnectRequestFailure = Failure<
  "unknown_client" | "unregistered_redirect" | "not_code_flow" | "no_pkce" | "other_resource"
>;

/** The authorization request's parameters, checked against the registered client. */
export function readRequest(
  deps: HumanPlaneDeps,
  agentPublicUrl: URL,
  params: Record<string, string | undefined>,
): { ok: true; client: ClientRow; request: ConnectRequest } | ConnectRequestFailure {
  const client = findClient(deps.db, deps.orgId, params["client_id"] ?? "");
  if (client === null) {
    return { ok: false, code: "unknown_client", message: "The app isn't registered with heel." };
  }
  const redirectUri = params["redirect_uri"] ?? "";
  if (!client.redirectUris.includes(redirectUri)) {
    return {
      ok: false,
      code: "unregistered_redirect",
      message: "The app asked to return somewhere it didn't register.",
    };
  }
  if ((params["response_type"] ?? "code") !== "code") {
    return { ok: false, code: "not_code_flow", message: "Only the code flow is supported." };
  }
  const codeChallenge = params["code_challenge"] ?? "";
  if (params["code_challenge_method"] !== "S256" || !isCodeChallenge(codeChallenge)) {
    return { ok: false, code: "no_pkce", message: "The app didn't send a PKCE S256 challenge." };
  }
  const resource = params["resource"] ?? agentPublicUrl.toString();
  if (!URL.canParse(resource) || new URL(resource).origin !== agentPublicUrl.origin) {
    return {
      ok: false,
      code: "other_resource",
      message: "The app asked for access to something other than this heel.",
    };
  }
  return {
    ok: true,
    client,
    request: {
      clientId: client.id,
      redirectUri,
      codeChallenge,
      state: params["state"] ?? "",
      resource,
    },
  };
}

/** A refused agent name's HTTP status: a malformed name is the request's fault, a taken one a conflict. */
export const NAME_STATUS = { invalid_name: 400, name_taken: 409, agent_changed: 409 } as const;

/**
 * The name to bind: an existing agent keeps its own (renaming lives on the
 * Agents page), and a new one takes what the person typed, or the planned
 * name when a page from before this field sends none.
 */
export function chosenName(
  planned: { name: string; existing: boolean },
  typed: string | undefined,
): string {
  if (planned.existing || typed === undefined) return planned.name;
  return typed.trim();
}
