import type { FetchLike } from "@modelcontextprotocol/client";

/** Fixtures for MCP server logos: a real small PNG, and a fake web that serves icons. */

/** A 32 px PNG, an orange disc with a white cross. */
export const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAdElEQVR42u3XUQ6AIAwDUA7Gnbz/F14Al9UNVkib8GtfiOhoTQEznj6sVVa8DIIWp0Ki5SFEVvkvRHY5hHA97CsZiFKAezsDABNRCoBeqCBgioDLvBFAgPMBu46hvoT6G9IMJBQjGcVQSjGWU1xMaK5m1+YF2ZI1puK7SeoAAAAASUVORK5CYII=";
export const PNG = new Uint8Array(Buffer.from(PNG_BASE64, "base64"));

/** A PNG's signature padded to `size` bytes: what heel checks is the start and the length. */
export function pngOf(size: number): Uint8Array {
  const out = new Uint8Array(size);
  out.set(PNG.subarray(0, 8));
  return out;
}

/** Every host resolves to a public address, as a real service's would. */
export const publicDns = async () => ["93.184.216.34"];

/** One request the fake web saw, with the headers that could carry a secret. */
export interface SeenIconRequest {
  url: string;
  authorization: string | null;
  cookie: string | null;
}

/**
 * A fake web: `pages` maps a URL to what it answers (a body, or a Response
 * for status and headers). Anything else is a 404. Every request is kept.
 */
export function fakeWeb(pages: Record<string, Uint8Array | string | (() => Response)>) {
  const seen: SeenIconRequest[] = [];
  const fetch: FetchLike = async (input, init) => {
    const request = new Request(input, init);
    seen.push({
      url: request.url,
      authorization: request.headers.get("authorization"),
      cookie: request.headers.get("cookie"),
    });
    const page = pages[request.url];
    if (page === undefined) return new Response("not found", { status: 404 });
    if (typeof page === "function") return page();
    return new Response(page, { status: 200 });
  };
  return { fetch, seen };
}
