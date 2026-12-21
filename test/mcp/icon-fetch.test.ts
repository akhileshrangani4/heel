import { describe, expect, it } from "vitest";
import { MAX_ICON_BYTES } from "../../src/definitions/mcp/icon-bytes.ts";
import { fetchIcon } from "../../src/definitions/mcp/icon-fetch.ts";
import { siteIcon } from "../../src/definitions/mcp/site-icon.ts";
import { fakeWeb, PNG, pngOf, publicDns } from "./icon-fixtures.ts";

/**
 * Fetching MCP server logos from the URLs a server or an agent's request
 * named: public https hosts only, images only, small ones only.
 */

describe("fetching an icon", () => {
  it("fetches a PNG from a public https host and tells its type by its bytes", async () => {
    const web = fakeWeb({
      "https://cdn.example.com/logo": () =>
        new Response(PNG, { headers: { "content-type": "text/html" } }),
    });
    const icon = await fetchIcon("https://cdn.example.com/logo", {
      ...web,
      resolveHost: publicDns,
    });
    expect(icon).toMatchObject({ ok: true, icon: { mime: "image/png" } });
  });

  it("refuses a host that resolves to a private address, before contacting it", async () => {
    const web = fakeWeb({ "https://intranet.example.com/logo.png": PNG });
    const icon = await fetchIcon("https://intranet.example.com/logo.png", {
      ...web,
      resolveHost: async () => ["10.0.0.7"],
    });
    expect(icon).toMatchObject({ ok: false, code: "fetch_failed" });
    expect(web.seen).toEqual([]);
  });

  it("refuses http, an IP address and a redirect to a private host", async () => {
    const web = fakeWeb({
      "https://cdn.example.com/hop.png": () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://internal.example.com/x.png" },
        }),
      "https://internal.example.com/x.png": PNG,
    });
    const resolveHost = async (host: string) => {
      if (host === "internal.example.com") return ["192.168.1.2"];
      return publicDns();
    };
    for (const src of ["http://cdn.example.com/a.png", "https://93.184.216.34/a.png"]) {
      expect(await fetchIcon(src, { ...web, resolveHost })).toMatchObject({ ok: false });
    }
    expect(
      await fetchIcon("https://cdn.example.com/hop.png", { ...web, resolveHost }),
    ).toMatchObject({ ok: false, code: "fetch_failed" });
    expect(web.seen.map((s) => s.url)).toEqual(["https://cdn.example.com/hop.png"]);
  });

  it("refuses a page that isn't an image, even named .png", async () => {
    const web = fakeWeb({
      "https://cdn.example.com/logo.png": () =>
        new Response("<!doctype html><script>alert(1)</script>", {
          headers: { "content-type": "image/png" },
        }),
      "https://cdn.example.com/logo.svg": '<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>',
    });
    const deps = { ...web, resolveHost: publicDns };
    expect(await fetchIcon("https://cdn.example.com/logo.png", deps)).toMatchObject({
      ok: false,
      code: "not_an_image",
    });
    expect(await fetchIcon("https://cdn.example.com/logo.svg", deps)).toMatchObject({
      ok: false,
      code: "not_an_image",
    });
  });

  it("stops reading an oversized icon and refuses it", async () => {
    const web = fakeWeb({ "https://cdn.example.com/huge.png": pngOf(MAX_ICON_BYTES * 4) });
    expect(
      await fetchIcon("https://cdn.example.com/huge.png", { ...web, resolveHost: publicDns }),
    ).toMatchObject({ ok: false, code: "too_large" });
  });

  it("I-02: sends no credentials or cookies with an icon request", async () => {
    const web = fakeWeb({ "https://cdn.example.com/logo.png": PNG });
    await fetchIcon("https://cdn.example.com/logo.png", { ...web, resolveHost: publicDns });
    expect(web.seen).toEqual([
      { url: "https://cdn.example.com/logo.png", authorization: null, cookie: null },
    ]);
  });

  it("fails, never throws, when the network does", async () => {
    const icon = await fetchIcon("https://cdn.example.com/logo.png", {
      fetch: async () => {
        throw new Error("connection reset");
      },
      resolveHost: publicDns,
    });
    expect(icon).toMatchObject({ ok: false, code: "fetch_failed" });
  });
});

describe("a service's website icon", () => {
  it("takes the largest square icon the home page names", async () => {
    const big = new Uint8Array([...PNG, 1, 2, 3]);
    const web = fakeWeb({
      "https://granola.ai/": `<html><head>
        <link rel="icon" href="/favicon-16.png" sizes="16x16">
        <link rel="apple-touch-icon" href="/apple-touch-icon.png">
      </head></html>`,
      "https://granola.ai/apple-touch-icon.png": big,
      "https://granola.ai/favicon-16.png": PNG,
    });
    const icon = await siteIcon("https://mcp.granola.ai/mcp", { ...web, resolveHost: publicDns });
    expect(Buffer.from(icon?.bytes ?? [])).toEqual(Buffer.from(big));
    expect(web.seen.map((s) => s.url)).toEqual([
      "https://granola.ai/",
      "https://granola.ai/apple-touch-icon.png",
    ]);
  });

  it("falls back to /favicon.ico when the page names none heel can use", async () => {
    const ico = new Uint8Array([0, 0, 1, 0, 1, 0, 16, 16, 0, 0]);
    const web = fakeWeb({
      "https://railway.com/":
        '<link rel="icon" href="/logo.svg"><link rel="icon" href="/gone.png">',
      "https://railway.com/favicon.ico": ico,
    });
    const icon = await siteIcon("https://mcp.railway.com/", { ...web, resolveHost: publicDns });
    expect(icon).toMatchObject({ mime: "image/x-icon" });
    expect(web.seen.map((s) => s.url)).toEqual([
      "https://railway.com/",
      "https://railway.com/gone.png",
      "https://railway.com/favicon.ico",
    ]);
  });

  it("finds nothing when the home page and favicon.ico both fail", async () => {
    const web = fakeWeb({});
    expect(
      await siteIcon("https://mcp.example.com/", { ...web, resolveHost: publicDns }),
    ).toBeNull();
  });
});
