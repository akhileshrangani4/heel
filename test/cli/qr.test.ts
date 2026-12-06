import { encode } from "uqr";
import { describe, expect, it } from "vitest";
import { qrFor } from "../../src/cli/qr.ts";
import { paint } from "../../src/cli/style.ts";

const URL_ = "https://heel.example.com/enroll/abc123";
const tty = { stderr: { write: () => true, isTTY: true } };
const p = paint(false);

describe("the passkey link's QR code", () => {
  it("draws the link for a phone in a person's terminal", () => {
    const out = qrFor(tty, p, URL_);
    const size = encode(URL_, { ecc: "L", border: 1 }).size;
    const rows = out.filter((line) => /[█▀▄]/.test(line));
    // Two modules per character row, top and bottom half blocks.
    expect(rows).toHaveLength(Math.ceil(size / 2));
    expect(out[0]).toContain("scan it with your phone");
  });

  it("draws nothing when the output isn't a terminal", () => {
    expect(qrFor({ stderr: { write: () => true } }, p, URL_)).toEqual([]);
  });

  it("draws nothing for a link a phone can't open", () => {
    expect(qrFor(tty, p, "http://localhost:7301/enroll/abc123")).toEqual([]);
    expect(qrFor(tty, p, "http://127.0.0.1:7301/enroll/abc123")).toEqual([]);
  });
});
