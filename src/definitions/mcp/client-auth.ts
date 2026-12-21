import type { AuthorizationServerMetadata } from "@modelcontextprotocol/client";
import type { Secret } from "../../vault/secret.ts";

/**
 * How heel says who it is to a remote MCP server's token endpoint (RFC 6749
 * section 2.3.1). A client with a secret, the owner's own app, sends it
 * with HTTP Basic, or in the form when the server takes only that; any
 * other client sends its id alone.
 */

/**
 * Pure: how a client secret goes to a token endpoint that lists these
 * methods. HTTP Basic unless the server lists only the form; RFC 6749 has
 * every server take Basic, so a list naming neither still gets Basic.
 */
export function secretMethod(supported: readonly string[]): "basic" | "post" {
  if (supported.includes("client_secret_post") && !supported.includes("client_secret_basic")) {
    return "post";
  }
  return "basic";
}

/** Pure: RFC 6749 form-encodes the id and secret before Basic joins them. */
function formEncode(text: string): string {
  return new URLSearchParams({ v: text }).toString().slice(2);
}

/** Adds the client's id, and its secret if it has one, to a token request. */
export function authenticateClient(
  request: { headers: Headers; params: URLSearchParams },
  clientId: string,
  secret: Secret | null,
  metadata: AuthorizationServerMetadata | undefined,
): void {
  const { headers, params } = request;
  if (secret === null) {
    params.set("client_id", clientId);
    return;
  }
  if (secretMethod(metadata?.token_endpoint_auth_methods_supported ?? []) === "post") {
    params.set("client_id", clientId);
    params.set("client_secret", secret.reveal());
    return;
  }
  const pair = `${formEncode(clientId)}:${formEncode(secret.reveal())}`;
  headers.set("Authorization", `Basic ${Buffer.from(pair, "utf8").toString("base64")}`);
}
