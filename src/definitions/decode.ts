import type { Failure } from "../util/result.ts";

/**
 * Strict decoding for what an upstream or an agent sent: the one place the
 * throwing decoders are caught, so their callers read a value (ADR 0003).
 */

/** The bytes as UTF-8 text, or null when they aren't UTF-8. A leading BOM is dropped unless `keepBom`. */
export function strictUtf8(bytes: Uint8Array, options: { keepBom?: boolean } = {}): string | null {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: options.keepBom === true });
  try {
    return decoder.decode(bytes);
  } catch {
    return null;
  }
}

/** `text` parsed as JSON, or a failure when it isn't JSON. */
export function parseJson(text: string): { ok: true; parsed: unknown } | Failure<"not_json"> {
  try {
    return { ok: true, parsed: JSON.parse(text) };
  } catch {
    return { ok: false, code: "not_json", message: "the text isn't JSON" };
  }
}
