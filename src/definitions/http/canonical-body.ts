import type { HttpArgs } from "./definition.ts";

function appended(prior: string | string[] | undefined, value: string): string | string[] {
  if (prior === undefined) return value;
  if (Array.isArray(prior)) return [...prior, value];
  return [prior, value];
}

/**
 * The body as rules see it, and the bytes that will be sent. JSON and form
 * bodies are parsed and serialized again, so the upstream gets exactly what
 * rules checked; one that doesn't parse, or isn't UTF-8, is refused (null).
 * Any other content type passes through unread.
 */
export function canonicalBody(args: HttpArgs): { parsed?: unknown; body?: string } | null {
  if (args.body === undefined) return {};
  const [mediaType, ...params] = (args.contentType ?? "").split(";");
  const type = mediaType?.trim().toLowerCase() ?? "";
  const json = type === "application/json" || type.endsWith("+json");
  const form = type === "application/x-www-form-urlencoded";
  if (!json && !form) return { body: args.body };
  const charset = params
    .map((p) => p.trim().toLowerCase())
    .find((p) => p.startsWith("charset="))
    ?.slice("charset=".length)
    .replace(/"/g, "");
  if (charset !== undefined && charset !== "utf-8" && charset !== "utf8") return null;
  const bytes = Buffer.from(args.body, "base64");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
  if (json) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return null;
    }
    return { parsed, body: Buffer.from(JSON.stringify(parsed)).toString("base64") };
  }
  const pairs = [...new URLSearchParams(text)];
  const out: Record<string, string | string[]> = {};
  for (const [key, value] of pairs) {
    out[key] = appended(out[key], value);
  }
  return {
    parsed: out,
    body: Buffer.from(new URLSearchParams(pairs).toString()).toString("base64"),
  };
}
