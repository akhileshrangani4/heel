import { parseJson } from "../../definitions/decode.ts";
import type { Failure } from "../../util/result.ts";

/**
 * Cloudflare's API with the token `heel harden` was given for this run. The
 * token goes only in the Authorization header: never in an error, a log or
 * anything heel keeps.
 */

type FetchFn = (input: string | URL, init?: RequestInit) => Promise<Response>;

const BASE = "https://api.cloudflare.com/client/v4";

export type ApiFailure = Failure<
  "cloudflare_refused" | "cloudflare_not_found" | "cloudflare_unreachable"
>;

export type ApiResult<T> = { ok: true; result: T } | ApiFailure;

export interface CloudflareApi {
  get<T>(path: string): Promise<ApiResult<T>>;
  send<T>(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<ApiResult<T>>;
}

interface Envelope {
  success?: unknown;
  result?: unknown;
  errors?: { code?: unknown; message?: unknown }[];
}

/** Cloudflare's own words for a refusal: its error codes and messages, which never hold the token. */
function refusal(status: number, envelope: Envelope | null, what: string): ApiFailure {
  const said = (envelope?.errors ?? [])
    .map((e) => `${String(e.code ?? "")} ${String(e.message ?? "")}`.trim())
    .filter((text) => text !== "")
    .join("; ");
  let detail = `HTTP ${status}`;
  if (said !== "") detail = `${detail}: ${said}`;
  let hint = "";
  if (status === 401 || status === 403) {
    hint = " Check the token has the permissions heel harden lists, for this domain's account.";
  }
  let code: ApiFailure["code"] = "cloudflare_refused";
  if (status === 404) code = "cloudflare_not_found";
  return { ok: false, code, message: `Cloudflare refused ${what} (${detail}).${hint}` };
}

export function cloudflareApi(token: string, fetchFn: FetchFn): CloudflareApi {
  const call = async <T>(method: string, path: string, body?: unknown): Promise<ApiResult<T>> => {
    const what = `${method} ${path}`;
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    const init: RequestInit = { method, headers, signal: AbortSignal.timeout(15_000) };
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    let response: Response;
    try {
      response = await fetchFn(`${BASE}${path}`, init);
    } catch (error) {
      const name = (error as { name?: string } | null)?.name ?? "error";
      return {
        ok: false,
        code: "cloudflare_unreachable",
        message: `heel couldn't reach Cloudflare's API for ${what} (${name}). Nothing after this step changed.`,
      };
    }
    const json = parseJson(await response.text());
    let envelope: Envelope | null = null;
    if (json.ok && typeof json.parsed === "object" && json.parsed !== null) {
      envelope = json.parsed as Envelope;
    }
    if (!response.ok || envelope?.success !== true) {
      return refusal(response.status, envelope, what);
    }
    return { ok: true, result: envelope.result as T };
  };
  return {
    get: (path) => call("GET", path),
    send: (method, path, body) => call(method, path, body),
  };
}
