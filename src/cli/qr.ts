import { renderUnicodeCompact } from "uqr";
import { isLoopbackUrl } from "../config/schema.ts";
import type { CliIo } from "./common.ts";
import type { Paint } from "./style.ts";

/**
 * A link as a QR code made of half-block characters, for a phone's
 * camera, or nothing: when heel's output isn't a person's terminal (a
 * script would get a block of noise), or when the link is on this
 * computer only, where a phone can't open it.
 */
export function qrFor(io: Pick<CliIo, "stderr">, p: Paint, url: string): string[] {
  if (io.stderr.isTTY !== true || !URL.canParse(url) || isLoopbackUrl(new URL(url))) return [];
  const code = renderUnicodeCompact(url, { border: 1, ecc: "L" });
  return [
    `  ${p.dim("Or scan it with your phone's camera:")}`,
    "",
    ...code.split("\n").map((row) => `  ${row}`),
    "",
  ];
}
