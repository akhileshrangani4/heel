import type { FetchLike } from "@modelcontextprotocol/client";
import { checkIcon, dataUriIcon, type IconResult, MAX_ICON_BYTES } from "./icon-bytes.ts";
import { publicOnlyFetch, resolveAll } from "./public-only.ts";

/**
 * Fetching a logo, or the page that names one, from a URL a server or an
 * agent's request named. Every request goes through publicOnlyFetch (public
 * https hosts only, checked on each redirect), carries no credentials, no
 * cookies and no heel token, even to the MCP server's own host, and stops
 * after a few seconds and a few hundred KiB.
 */

export interface IconFetchDeps {
  /** The network; tests pass a fake. Wrapped in publicOnlyFetch here, always. */
  fetch?: FetchLike;
  /** What host names resolve to; DNS when absent. */
  resolveHost?: (host: string) => Promise<readonly string[]>;
  /** How long one request may take, body included; 5 s when absent. */
  timeoutMs?: number;
}

const TIMEOUT_MS = 5_000;

export type FetchedBody =
  | { ok: true; bytes: Uint8Array; url: string; truncated: boolean }
  | { ok: false; code: "fetch_failed" | "too_large"; message: string };

/**
 * GETs a URL and reads at most `maxBytes` of its body. Past that, `overflow`
 * decides: `refuse` fails, `truncate` keeps what was read (a home page's
 * `<head>` comes first). Never throws.
 */
export async function fetchCapped(
  url: string,
  deps: IconFetchDeps,
  options: { accept: string; maxBytes: number; overflow: "refuse" | "truncate" },
): Promise<FetchedBody> {
  const fetch = publicOnlyFetch(deps.fetch ?? globalThis.fetch, deps.resolveHost ?? resolveAll);
  try {
    // A fresh header set: nothing from an MCP connection, no Authorization and no cookie.
    const response = await fetch(url, {
      method: "GET",
      headers: { accept: options.accept },
      credentials: "omit",
      signal: AbortSignal.timeout(deps.timeoutMs ?? TIMEOUT_MS),
    });
    if (response.status !== 200 || response.body === null) {
      await response.body?.cancel().catch(() => {});
      return { ok: false, code: "fetch_failed", message: `${url} answered ${response.status}` };
    }
    const read = await readAtMost(response.body, options.maxBytes);
    if (read.over && options.overflow === "refuse") {
      return { ok: false, code: "too_large", message: `${url} is over ${options.maxBytes} bytes` };
    }
    return { ok: true, bytes: read.bytes, url: response.url || url, truncated: read.over };
  } catch (error) {
    return { ok: false, code: "fetch_failed", message: `${url}: ${String(error)}` };
  }
}

/** Reads up to `max` bytes, then stops reading and frees the connection. */
async function readAtMost(
  body: ReadableStream<Uint8Array>,
  max: number,
): Promise<{ bytes: Uint8Array; over: boolean }> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  let over = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const room = max - length;
    if (value.length > room) {
      chunks.push(value.subarray(0, room));
      length += room;
      over = true;
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
    length += value.length;
  }
  return { bytes: Buffer.concat(chunks), over };
}

/** An icon from an https URL or a `data:` URI, checked by its bytes. Never throws. */
export async function fetchIcon(
  src: string,
  deps: IconFetchDeps,
): Promise<IconResult | { ok: false; code: "fetch_failed"; message: string }> {
  if (src.startsWith("data:")) return dataUriIcon(src);
  const fetched = await fetchCapped(src, deps, {
    accept: "image/png,image/webp,image/jpeg,image/gif,image/x-icon;q=0.9,*/*;q=0.1",
    maxBytes: MAX_ICON_BYTES,
    overflow: "refuse",
  });
  if (!fetched.ok) return fetched;
  return checkIcon(fetched.bytes);
}
