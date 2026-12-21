/**
 * What heel will keep as an MCP server's logo: a small raster image, told
 * by its first bytes, never by a file name or a `Content-Type` a server
 * sent. SVG is refused: it can carry script, and a raster image can't.
 * Pure, so the checks are easy to test on their own.
 */

/** The image types heel keeps, as served back from the human plane. */
export const ICON_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/x-icon",
] as const;
export type IconType = (typeof ICON_TYPES)[number];

/** The most bytes heel reads of one icon; a larger one is refused. */
export const MAX_ICON_BYTES = 256 * 1024;

/** An image heel will keep. */
export interface IconImage {
  bytes: Uint8Array;
  mime: IconType;
}

export type IconResult =
  | { ok: true; icon: IconImage }
  | { ok: false; code: "not_an_image" | "too_large" | "bad_data_uri"; message: string };

function startsWith(bytes: Uint8Array, prefix: readonly number[], at = 0): boolean {
  return prefix.every((byte, i) => bytes[at + i] === byte);
}

const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));

/** Pure: the image type the bytes start with, or null when they aren't one heel keeps. */
export function sniffIcon(bytes: Uint8Array): IconType | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a"))) return "image/gif";
  if (startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8)) return "image/webp";
  // An ICO header: reserved 0, type 1, then at least one image.
  if (startsWith(bytes, [0, 0, 1, 0]) && bytes.length > 6 && (bytes[4] ?? 0) + (bytes[5] ?? 0) > 0)
    return "image/x-icon";
  return null;
}

/** Pure: the bytes as an icon heel keeps, or why not. */
export function checkIcon(bytes: Uint8Array): IconResult {
  if (bytes.length > MAX_ICON_BYTES) {
    return { ok: false, code: "too_large", message: `the icon is over ${MAX_ICON_BYTES} bytes` };
  }
  const mime = sniffIcon(bytes);
  if (mime === null) {
    return {
      ok: false,
      code: "not_an_image",
      message: "the icon isn't a PNG, JPEG, GIF, WebP or ICO image",
    };
  }
  return { ok: true, icon: { bytes, mime } };
}

/**
 * Pure: a `data:` URI's bytes, checked as an icon. Base64 and percent-encoded
 * both decode; what the URI says its type is doesn't count.
 */
export function dataUriIcon(src: string): IconResult {
  const match = /^data:([^,]*),(.*)$/s.exec(src);
  if (match === null) return { ok: false, code: "bad_data_uri", message: "not a data: URI" };
  const meta = match[1] ?? "";
  const payload = match[2] ?? "";
  // Base64 grows by a third: past this, the decoded bytes are over the cap anyway.
  if (payload.length > MAX_ICON_BYTES * 2) {
    return { ok: false, code: "too_large", message: `the icon is over ${MAX_ICON_BYTES} bytes` };
  }
  if (meta.split(";").includes("base64")) {
    return checkIcon(new Uint8Array(Buffer.from(payload, "base64")));
  }
  const bytes = percentDecoded(payload);
  if (bytes === null) {
    return { ok: false, code: "bad_data_uri", message: "the data: URI doesn't decode" };
  }
  return checkIcon(bytes);
}

/** Pure: `%XX` escapes as the bytes they name, other characters as themselves; null on a bad escape. */
function percentDecoded(text: string): Uint8Array | null {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x25) {
      const hex = text.slice(i + 1, i + 3);
      if (!/^[0-9a-f]{2}$/i.test(hex)) return null;
      out.push(Number.parseInt(hex, 16));
      i += 2;
    } else if (code > 0x7f) {
      return null;
    } else {
      out.push(code);
    }
  }
  return new Uint8Array(out);
}
