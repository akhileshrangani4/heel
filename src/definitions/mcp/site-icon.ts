import { isIP } from "node:net";
import type { IconImage } from "./icon-bytes.ts";
import { fetchCapped, fetchIcon, type IconFetchDeps } from "./icon-fetch.ts";

/**
 * The website icon of the service behind a remote MCP server: the fallback
 * when the server lists no icon heel keeps, and the only one before its
 * first sign-in (Granola and Railway answer `initialize` only after it).
 */

/** How much of a home page heel reads looking for `<link rel="icon">`: the `<head>` comes first. */
const MAX_PAGE_BYTES = 256 * 1024;
/** At most this many of a page's icons are tried, largest first. */
const MAX_TRIES = 3;

/**
 * Pure: the host whose website stands for an MCP server. With three labels
 * or more the first is dropped (`mcp.granola.ai` is `granola.ai`); with two
 * the host is kept. A plain rule, not the public suffix list: `x.co.uk`
 * becomes `co.uk`, whose fetch fails, and the row keeps its letter.
 */
export function siteHost(serverUrl: string): string | null {
  if (!URL.canParse(serverUrl)) return null;
  const host = new URL(serverUrl).hostname.replace(/\.$/, "");
  // An address has no website to name; dropping a "label" of one would make a different address.
  if (isIP(host.replace(/^\[|\]$/g, "")) !== 0) return null;
  const labels = host.split(".");
  if (labels.length < 2) return null;
  if (labels.length >= 3) return labels.slice(1).join(".");
  return labels.join(".");
}

/** One `<link>` icon a page names: where, and its size in pixels (0 when it doesn't say). */
export interface IconLink {
  href: string;
  size: number;
}

/** Pure: a tag's attributes, lower-cased names. */
function attributes(tag: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const m of tag.matchAll(/([a-zA-Z:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
    found.set((m[1] ?? "").toLowerCase(), m[2] ?? m[3] ?? m[4] ?? "");
  }
  return found;
}

/** Pure: the largest square size in a `sizes` attribute ("32x32 180x180"); 0 for none or `any`. */
export function largestSquare(sizes: string): number {
  let best = 0;
  for (const token of sizes.toLowerCase().split(/\s+/)) {
    const m = /^(\d+)x(\d+)$/.exec(token);
    if (m !== null && m[1] === m[2]) best = Math.max(best, Number(m[1]));
  }
  return best;
}

/**
 * Pure: the icons a page's `<link rel="icon">` and `apple-touch-icon` tags
 * name, largest first, as absolute https URLs. SVG ones are left out (heel
 * keeps raster images only), and so is Safari's one-colour `mask-icon`.
 */
export function iconLinks(page: string, base: string): IconLink[] {
  const links: IconLink[] = [];
  for (const [tag] of page.matchAll(/<link\b[^>]*>/gi)) {
    const attrs = attributes(tag);
    const rel = (attrs.get("rel") ?? "").toLowerCase().split(/\s+/);
    const touch = rel.some((r) => r.startsWith("apple-touch-icon"));
    if (!touch && !rel.includes("icon")) continue;
    const href = attrs.get("href") ?? "";
    if (href === "" || !URL.canParse(href, base)) continue;
    const url = new URL(href, base);
    if (url.protocol !== "https:") continue;
    if ((attrs.get("type") ?? "").includes("svg") || url.pathname.endsWith(".svg")) continue;
    // An apple-touch-icon with no sizes is 180 px by convention.
    let size = largestSquare(attrs.get("sizes") ?? "");
    if (size === 0 && touch) size = 180;
    links.push({ href: url.href, size });
  }
  return links.sort((a, b) => b.size - a.size);
}

/**
 * The service's website icon: the largest square its home page names, then
 * `/favicon.ico`. Null when there is none heel would keep. Never throws.
 */
export async function siteIcon(serverUrl: string, deps: IconFetchDeps): Promise<IconImage | null> {
  const host = siteHost(serverUrl);
  if (host === null) return null;
  const home = `https://${host}/`;
  const page = await fetchCapped(home, deps, {
    accept: "text/html",
    maxBytes: MAX_PAGE_BYTES,
    overflow: "truncate",
  });
  const tried = new Set<string>();
  const candidates: string[] = [];
  if (page.ok) {
    const text = new TextDecoder().decode(page.bytes);
    for (const link of iconLinks(text, page.url).slice(0, MAX_TRIES)) candidates.push(link.href);
  }
  candidates.push(new URL("/favicon.ico", home).href);
  for (const href of candidates) {
    if (tried.has(href)) continue;
    tried.add(href);
    const icon = await fetchIcon(href, deps);
    if (icon.ok) return icon.icon;
  }
  return null;
}
