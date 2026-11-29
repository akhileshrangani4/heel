/** Recipients that share a domain, in the order they first appear. */
export interface DomainGroup {
  domain: string;
  addresses: readonly string[];
  /** Not the sender's own organization (see `homeDomain`). */
  outside: boolean;
}

/** Mail providers whose domain says nothing about who someone works for. */
const PUBLIC_MAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "yahoo.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "fastmail.com",
  "hey.com",
  "zoho.com",
  "gmx.com",
  "yandex.com",
]);

function domainOf(address: string): string {
  const at = address.lastIndexOf("@");
  if (at < 0) return "";
  return address.slice(at + 1).toLowerCase();
}

/**
 * The sender's organization domain, or null when the sender uses a public
 * mail provider: then heel can't tell colleagues from outsiders and marks
 * nobody as outside.
 */
export function homeDomain(from: string): string | null {
  const domain = domainOf(from);
  if (domain === "" || PUBLIC_MAIL_DOMAINS.has(domain)) return null;
  return domain;
}

/** Recipients grouped by domain; every address appears exactly once, in order. */
export function groupByDomain(addresses: readonly string[], home: string | null): DomainGroup[] {
  const groups = new Map<string, string[]>();
  for (const address of addresses) {
    const domain = domainOf(address);
    const list = groups.get(domain);
    if (list === undefined) groups.set(domain, [address]);
    else if (!list.includes(address)) list.push(address);
  }
  return [...groups].map(([domain, list]) => ({
    domain,
    addresses: list,
    outside: home !== null && domain !== home,
  }));
}
