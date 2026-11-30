import { createHash } from "node:crypto";

/**
 * A short name for the device a browser runs on, such as "iPhone Safari",
 * from its user agent at subscribe time. Only these fixed words are ever
 * stored, never the user agent itself. Null when neither part is known.
 */

/** Checked in order: iPads and Android phones also claim Mac or Linux. */
const DEVICES: readonly (readonly [RegExp, string])[] = [
  [/iPhone|iPod/, "iPhone"],
  [/iPad/, "iPad"],
  [/Android/, "Android"],
  [/CrOS/, "Chromebook"],
  [/Macintosh|Mac OS X/, "Mac"],
  [/Windows/, "Windows"],
  [/Linux/, "Linux"],
];

/**
 * Checked in order: Edge, Opera and Samsung's browser also say Chrome, and
 * every browser on an iPhone says Safari, so the specific names come first.
 */
const BROWSERS: readonly (readonly [RegExp, string])[] = [
  [/Edg(e|A|iOS)?\//, "Edge"],
  [/OPR\/|Opera/, "Opera"],
  [/SamsungBrowser\//, "Samsung Internet"],
  [/Firefox\/|FxiOS\//, "Firefox"],
  [/Chrome\/|CriOS\//, "Chrome"],
  [/Safari\/|AppleWebKit\//, "Safari"],
];

function first(table: readonly (readonly [RegExp, string])[], userAgent: string): string | null {
  return table.find(([pattern]) => pattern.test(userAgent))?.[1] ?? null;
}

export function deviceLabel(userAgent: string | undefined): string | null {
  if (userAgent === undefined) return null;
  const parts = [first(DEVICES, userAgent), first(BROWSERS, userAgent)].filter(
    (part): part is string => part !== null,
  );
  if (parts.length === 0) return null;
  return parts.join(" ");
}

/**
 * A short, stable name for one of a person's push subscriptions, for the
 * Devices page's remove buttons, so the page never carries the endpoint.
 */
export function deviceKey(endpoint: string): string {
  return createHash("sha256").update(endpoint).digest("base64url").slice(0, 16);
}
