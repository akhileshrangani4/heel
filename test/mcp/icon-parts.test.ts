import { describe, expect, it } from "vitest";
import {
  checkIcon,
  dataUriIcon,
  MAX_ICON_BYTES,
  sniffIcon,
} from "../../src/definitions/mcp/icon-bytes.ts";
import { serverIconOrder } from "../../src/definitions/mcp/icon-refresh.ts";
import { iconLinks, siteHost } from "../../src/definitions/mcp/site-icon.ts";
import { PNG, pngOf } from "./icon-fixtures.ts";

/** The pure parts of MCP server logos: telling an image by its bytes, and choosing which to fetch. */

const bytes = (...values: number[]) => new Uint8Array(values);
const text = (value: string) => new TextEncoder().encode(value);

describe("telling an icon by its bytes", () => {
  it("knows PNG, JPEG, GIF, WebP and ICO by their first bytes", () => {
    expect(sniffIcon(PNG)).toBe("image/png");
    expect(sniffIcon(bytes(0xff, 0xd8, 0xff, 0xe0, 0))).toBe("image/jpeg");
    expect(sniffIcon(text("GIF89a......"))).toBe("image/gif");
    expect(sniffIcon(text("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(sniffIcon(bytes(0, 0, 1, 0, 1, 0, 16, 16))).toBe("image/x-icon");
  });

  it("refuses HTML, SVG and text, whatever they are called", () => {
    expect(checkIcon(text("<!doctype html><html><script>alert(1)</script>"))).toMatchObject({
      ok: false,
      code: "not_an_image",
    });
    expect(
      checkIcon(text('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>')),
    ).toMatchObject({ ok: false, code: "not_an_image" });
    expect(checkIcon(text("<?xml version='1.0'?><svg/>"))).toMatchObject({ ok: false });
    // An ICO header that lists no images isn't one.
    expect(sniffIcon(bytes(0, 0, 1, 0, 0, 0, 0))).toBeNull();
  });

  it("refuses an icon over the size cap", () => {
    expect(checkIcon(pngOf(MAX_ICON_BYTES + 1))).toMatchObject({ ok: false, code: "too_large" });
    expect(checkIcon(pngOf(MAX_ICON_BYTES))).toMatchObject({ ok: true });
  });
});

describe("data: URI icons", () => {
  it("decodes base64 and percent-encoded ones, by their bytes, not their stated type", () => {
    const base64 = `data:image/png;base64,${Buffer.from(PNG).toString("base64")}`;
    expect(dataUriIcon(base64)).toMatchObject({ ok: true, icon: { mime: "image/png" } });
    const escaped = `data:text/plain,${[...PNG].map((b) => `%${b.toString(16).padStart(2, "0")}`).join("")}`;
    expect(dataUriIcon(escaped)).toMatchObject({ ok: true, icon: { mime: "image/png" } });
  });

  it("refuses an SVG or HTML one, an oversized one and one that doesn't decode", () => {
    expect(dataUriIcon("data:image/svg+xml,%3Csvg%3E%3C/svg%3E")).toMatchObject({ ok: false });
    const html = Buffer.from("<html><script>x</script></html>").toString("base64");
    expect(dataUriIcon(`data:image/png;base64,${html}`)).toMatchObject({ code: "not_an_image" });
    const big = Buffer.from(pngOf(MAX_ICON_BYTES + 10)).toString("base64");
    expect(dataUriIcon(`data:image/png;base64,${big}`)).toMatchObject({ code: "too_large" });
    expect(dataUriIcon("data:image/png,%zz")).toMatchObject({ code: "bad_data_uri" });
    expect(dataUriIcon("data:nothing")).toMatchObject({ code: "bad_data_uri" });
  });
});

describe("which icon to fetch", () => {
  it("uses the service's own domain for a server on a subdomain", () => {
    expect(siteHost("https://mcp.granola.ai/mcp")).toBe("granola.ai");
    expect(siteHost("https://mcp.railway.com/")).toBe("railway.com");
    expect(siteHost("https://linear.app/mcp")).toBe("linear.app");
    expect(siteHost("https://localhost/mcp")).toBeNull();
    expect(siteHost("https://192.168.1.10/mcp")).toBeNull();
    expect(siteHost("https://[::1]/mcp")).toBeNull();
    expect(siteHost("not a url")).toBeNull();
  });

  it("reads a page's icons, largest square first, leaving out SVG and mask icons", () => {
    const page = `<html><head>
      <link rel="icon" href="/favicon-32.png" sizes="32x32">
      <link rel='apple-touch-icon' href='/touch.png'>
      <LINK REL="shortcut icon" HREF="https://cdn.example.com/big.png" SIZES="192x192">
      <link rel="icon" type="image/svg+xml" href="/icon.svg">
      <link rel="mask-icon" href="/mask.png">
      <link rel="icon" href="http://example.com/plain.png" sizes="512x512">
      <link rel="stylesheet" href="/style.css">
    </head></html>`;
    expect(iconLinks(page, "https://example.com/")).toEqual([
      { href: "https://cdn.example.com/big.png", size: 192 },
      { href: "https://example.com/touch.png", size: 180 },
      { href: "https://example.com/favicon-32.png", size: 32 },
    ]);
  });

  it("tries a server's light and size-less icons, largest first, and no SVG", () => {
    const order = serverIconOrder([
      { src: "https://a.test/16.png", sizes: ["16x16"] },
      { src: "https://a.test/dark.png", sizes: ["512x512"], theme: "dark" },
      { src: "https://a.test/logo.svg", mimeType: "image/svg+xml", sizes: ["any"] },
      { src: "data:image/svg+xml;base64,PHN2Zy8+" },
      { src: "https://a.test/128.png", sizes: ["64x64", "128x128"] },
    ]);
    expect(order.map((icon) => icon.src)).toEqual([
      "https://a.test/128.png",
      "https://a.test/16.png",
    ]);
  });
});
