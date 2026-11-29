/**
 * What an HTTP account's upstream answered, as heel reads it: a running
 * 25 MB cap, a short list of headers passed back, and the credential
 * scrubbed from whatever is returned.
 */

/** Response headers passed back to the agent; everything else (cookies, auth challenges) is dropped. */
export const RESPONSE_HEADERS = new Set([
  "content-type",
  "etag",
  "last-modified",
  "location",
  "cache-control",
  "retry-after",
  "link",
]);

const MAX_RESPONSE_BYTES = 25 * 1024 * 1024;

const REDACTED = Buffer.from("[redacted by heel]");

/** Replaces every occurrence of any form, compared as UTF-8 bytes. */
export function scrub(bytes: Buffer, forms: readonly string[]): Buffer {
  let out = bytes;
  for (const form of forms) {
    const needle = Buffer.from(form, "utf8");
    if (out.indexOf(needle) === -1) continue;
    const parts: Buffer[] = [];
    let from = 0;
    for (let at = out.indexOf(needle); at !== -1; at = out.indexOf(needle, from)) {
      parts.push(out.subarray(from, at), REDACTED);
      from = at + needle.length;
    }
    parts.push(out.subarray(from));
    out = Buffer.concat(parts);
  }
  return out;
}

/** Reads a response body, aborting as soon as it passes the cap. */
export async function readResponse(response: Response): Promise<Buffer> {
  if (response.body === null) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let size = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error("the upstream answered more than 25 MB");
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}
