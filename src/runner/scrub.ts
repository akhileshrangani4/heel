/**
 * Replaces every occurrence of a credential value in a byte stream with
 * `[redacted by heel]`. Output arrives in
 * chunks, and a credential can straddle two of them, so the scrubber holds
 * back the last `longest - 1` bytes until it knows no secret starts there.
 *
 * Except at a line break: a credential that contains no newline can't span
 * one, so everything up to the last newline is released at once. Line-based
 * output stays prompt, which a long-running server speaking newline-framed
 * JSON (a local MCP server) depends on: holding back the newline that ends
 * a message would stall it until the next one.
 */
export const REDACTED = Buffer.from("[redacted by heel]", "utf8");

export interface Scrubber {
  /** Scrubbed bytes that are safe to release now. */
  push(chunk: Uint8Array): Buffer;
  /** Everything still held back; call once, at end of stream. */
  end(): Buffer;
}

const NEWLINE = 0x0a;

/** Just past `rest`'s last newline, when a newline is a safe place to cut; 0 when it isn't. */
function afterNewline(rest: Buffer, cutAtNewline: boolean): number {
  if (!cutAtNewline) return 0;
  return rest.lastIndexOf(NEWLINE) + 1;
}

export function createScrubber(secrets: readonly string[]): Scrubber {
  const needles = [...new Set(secrets)]
    .filter((secret) => secret !== "")
    .map((secret) => Buffer.from(secret, "utf8"))
    // Longest first, so a secret that contains another is replaced whole.
    .sort((a, b) => b.length - a.length);
  const holdBack = Math.max(0, ...needles.map((needle) => needle.length - 1));
  // Only when no secret contains a newline is a line break a safe place to cut.
  const cutAtNewline = needles.every((needle) => !needle.includes(NEWLINE));
  let pending = Buffer.alloc(0);

  return {
    push(chunk) {
      const data = Buffer.concat([pending, chunk]);
      const { out, rest } = replaceAll(data, needles);
      // `rest` holds no whole secret, but its tail may be the start of one,
      // unless that tail comes after a newline no secret can span.
      const safe = Math.max(0, rest.length - holdBack, afterNewline(rest, cutAtNewline));
      pending = Buffer.from(rest.subarray(safe));
      out.push(rest.subarray(0, safe));
      return Buffer.concat(out);
    },
    end() {
      const tail = pending;
      pending = Buffer.alloc(0);
      return tail;
    },
  };
}

export function scrubAll(data: Uint8Array, secrets: readonly string[]): Buffer {
  const scrubber = createScrubber(secrets);
  return Buffer.concat([scrubber.push(data), scrubber.end()]);
}

/** Replaced pieces in `out`, plus the unreplaced remainder after the last match. */
function replaceAll(data: Buffer, needles: readonly Buffer[]): { out: Buffer[]; rest: Buffer } {
  const out: Buffer[] = [];
  let from = 0;
  for (;;) {
    let at = -1;
    let length = 0;
    for (const needle of needles) {
      const index = data.indexOf(needle, from);
      // Earliest match wins; at the same offset the longer one (seen first) is kept.
      if (index !== -1 && (at === -1 || index < at)) {
        at = index;
        length = needle.length;
      }
    }
    if (at === -1) return { out, rest: data.subarray(from) };
    out.push(data.subarray(from, at), REDACTED);
    from = at + length;
  }
}

/** Every form of the credential heel can predict an upstream echoing. */
export function credentialForms(credential: string, auth: { readonly type: string }): string[] {
  if (credential === "") return [];
  const encoded = (secret: string) => [
    secret,
    encodeURIComponent(secret),
    new URLSearchParams({ x: secret }).toString().slice(2),
    JSON.stringify(secret).slice(1, -1),
    Buffer.from(secret).toString("base64"),
    Buffer.from(secret).toString("base64url"),
  ];
  const forms = new Set<string>(encoded(credential));
  if (auth.type === "basic") {
    const password = credential.slice(credential.indexOf(":") + 1);
    // A short password on its own would scrub ordinary text; only a real one.
    if (credential.includes(":") && password.length >= 6) {
      for (const form of encoded(password)) forms.add(form);
    }
  }
  // Longest first, so a form that contains another is replaced whole.
  return [...forms].filter((f) => f.length >= 4).sort((a, b) => b.length - a.length);
}

/**
 * The stretch of base64(secret) that doesn't depend on its neighbours, at
 * each of the three byte alignments it can sit at inside a longer encoded
 * value, and the base64url twin of each. Pieces shorter than 8 characters
 * are left out: they would scrub ordinary text.
 */
export function base64Middles(secret: string): string[] {
  const bytes = Buffer.from(secret, "utf8");
  const middles = new Set<string>();
  for (let offset = 0; offset < 3; offset++) {
    const encoded = Buffer.concat([Buffer.alloc(offset), bytes]).toString("base64");
    // The first group mixes in the bytes before; anything past the last whole group, the bytes after.
    const middle = encoded.slice(
      firstCleanGroup(offset),
      Math.floor((offset + bytes.length) / 3) * 4,
    );
    if (middle.length < 8) continue;
    middles.add(middle);
    middles.add(middle.replaceAll("+", "-").replaceAll("/", "_"));
  }
  return [...middles];
}

/** Where the encoding stops mixing in bytes from before the secret: none came before at offset 0. */
function firstCleanGroup(offset: number): number {
  if (offset === 0) return 0;
  return 4;
}
