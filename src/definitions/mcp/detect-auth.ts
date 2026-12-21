import {
  buildDiscoveryUrls,
  extractWWWAuthenticateParams,
  type FetchLike,
  LATEST_PROTOCOL_VERSION,
} from "@modelcontextprotocol/client";
import { cappedFetch } from "./capped-fetch.ts";
import { NotPublicError } from "./public-only.ts";

/**
 * How a remote MCP server signs in, asked of the server itself when someone
 * adds it, so nobody has to know:
 *
 * - `oauth`: it publishes OAuth metadata (RFC 9728 protected-resource, or
 *   RFC 8414 / OpenID authorization-server metadata at its origin). Some
 *   servers answer an anonymous request and still offer OAuth; they count
 *   as OAuth too, since that's how their owner gets their own data.
 * - `none`: it answered an anonymous `initialize` and publishes no OAuth.
 * - `key`: it turned the anonymous request down (401 or 403) and publishes
 *   no OAuth, so it takes a key or token.
 * - `unknown`: heel couldn't tell: the server didn't answer, timed out, sent
 *   too much, answered something else, or a metadata lookup failed. This is
 *   never read as `none`.
 *
 * The probe sends no credentials. Each answer is capped, and the whole probe
 * has one deadline. The caller picks the fetch: `publicOnlyFetch` for a URL
 * from the web app, since the probe runs before any passkey.
 */
export type SignInKind = "oauth" | "none" | "key" | "unknown";

export interface Detected {
  kind: SignInKind;
  /** Why heel couldn't tell, for `unknown`: heel refused the host, or what failed. */
  refused: string | null;
}

/** The whole probe's deadline. */
export const DETECT_TIMEOUT_MS = 10_000;
/** The most heel reads of one metadata document. */
const MAX_METADATA_BYTES = 64 * 1024;

/** A metadata lookup: found, not there, or failed (so heel can't say it isn't there). */
type Lookup = "found" | "absent" | "failed";

/** The anonymous MCP request heel sends first: an `initialize`, as any client would. */
function initializeBody(): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: LATEST_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "heel", version: "0.1.0" },
    },
  });
}

/** Pure: a JSON object that names what metadata of this kind must name. */
function looksLike(kind: "resource" | "server", value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const doc = value as Record<string, unknown>;
  if (kind === "resource") return typeof doc["resource"] === "string";
  return typeof doc["issuer"] === "string" && typeof doc["authorization_endpoint"] === "string";
}

/**
 * GETs one metadata URL. 2xx with the right shape is found; 4xx (and 502,
 * as the SDK does), or a 2xx body that isn't metadata, is absent; any other
 * 5xx, or a fetch that throws, failed.
 */
async function lookup(fetchFn: FetchLike, url: URL, kind: "resource" | "server"): Promise<Lookup> {
  let response: Response;
  try {
    response = await fetchFn(url, {
      headers: { accept: "application/json", "mcp-protocol-version": LATEST_PROTOCOL_VERSION },
    });
  } catch {
    return "failed";
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (response.status < 500 || response.status === 502) return "absent";
    return "failed";
  }
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    // A catch-all page (HTML for every path) isn't metadata. Too much, or too slow, is a failure.
    return "absent";
  }
  if (looksLike(kind, parsed)) return "found";
  return "absent";
}

/** Pure: RFC 9728's well-known URLs for a resource, path-suffixed first, then the root. */
function resourceMetadataUrls(server: URL, advertised: URL | undefined): URL[] {
  if (advertised !== undefined) return [advertised];
  const path = server.pathname.replace(/\/$/, "");
  const root = new URL("/.well-known/oauth-protected-resource", server);
  if (path === "") return [root];
  return [new URL(`/.well-known/oauth-protected-resource${path}`, server), root];
}

/** The first of `urls` that is found; failed when none is found and any failed. */
async function firstFound(
  fetchFn: FetchLike,
  urls: readonly URL[],
  kind: "resource" | "server",
): Promise<Lookup> {
  let failed = false;
  for (const url of urls) {
    const result = await lookup(fetchFn, url, kind);
    if (result === "found") return "found";
    if (result === "failed") failed = true;
  }
  if (failed) return "failed";
  return "absent";
}

/** Pure: a refusal heel made itself, as its message; null for any other failure. */
function refusalOf(error: unknown): string | null {
  if (error instanceof NotPublicError) return error.message;
  return null;
}

/** Asks the MCP server at `url` how it signs in. Never throws. */
export async function detectAuth(
  url: string,
  inner: FetchLike,
  options: { timeoutMs?: number } = {},
): Promise<Detected> {
  const signal = AbortSignal.timeout(options.timeoutMs ?? DETECT_TIMEOUT_MS);
  const capped = cappedFetch(inner, MAX_METADATA_BYTES);
  let refused: string | null = null;
  const fetchFn: FetchLike = async (input, init) => {
    try {
      return await capped.fetch(input, { ...init, signal, redirect: "follow" });
    } catch (error) {
      refused ??= refusalOf(error);
      throw error;
    }
  };
  const unknown = (): Detected => ({ kind: "unknown", refused });
  if (!URL.canParse(url)) return unknown();
  const server = new URL(url);
  let status: number;
  let advertised: URL | undefined;
  try {
    const response = await fetchFn(server, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: initializeBody(),
    });
    status = response.status;
    advertised = extractWWWAuthenticateParams(response).resourceMetadataUrl;
    // Never read: a server may answer with an event stream that stays open.
    await response.body?.cancel().catch(() => {});
  } catch {
    return unknown();
  }

  const resource = await firstFound(fetchFn, resourceMetadataUrls(server, advertised), "resource");
  if (resource === "found") return { kind: "oauth", refused: null };
  const origin = new URL("/", server);
  const authServer = await firstFound(
    fetchFn,
    buildDiscoveryUrls(origin).map((d) => d.url),
    "server",
  );
  if (authServer === "found") return { kind: "oauth", refused: null };
  // A body cut off at its cap or its deadline reads as absent above; it means heel couldn't tell.
  const failed = resource === "failed" || authServer === "failed";
  if (failed || signal.aborted || capped.failure !== null) return unknown();
  if (status >= 200 && status < 300) return { kind: "none", refused: null };
  if (status === 401 || status === 403) return { kind: "key", refused: null };
  return unknown();
}
