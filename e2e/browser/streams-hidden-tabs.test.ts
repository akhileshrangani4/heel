import type { Request } from "@playwright/test";
import { describe, expect, it } from "vitest";
import { shellBrowser } from "./shell-browser.ts";

/**
 * Chrome allows 6 connections to heel. Every page holds a live stream, so
 * a few background tabs used to fill them and the next page never loaded.
 * Only the page you're looking at holds one: hiding it closes its streams,
 * and showing it opens them again.
 */

const shell = shellBrowser();
const path = (r: Request) => new URL(r.url()).pathname;

describe("live streams in background tabs", () => {
  it("closes them when the tab is hidden and opens them when it's shown", async () => {
    const { publicUrl, page } = await shell.signedIn();
    // Leave the signed-in page first: its stream can open after it loads, so
    // listening from there would count it as one of /activity's.
    await page.goto("about:blank");
    const streams: Request[] = [];
    const closed: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes("/stream")) streams.push(r);
    });
    page.on("requestfailed", (r) => {
      if (streams.includes(r)) closed.push(path(r));
    });
    await page.goto(`${publicUrl.origin}/activity`);
    await expect
      .poll(() => streams.map(path).sort())
      .toEqual(["/activity/stream", "/waiting/stream"]);
    // As Chrome does for a background tab: `hidden` flips, then the event fires.
    const setHidden = (hidden: boolean) =>
      page.evaluate(
        `Object.defineProperty(document, "hidden", { configurable: true, get: () => ${String(hidden)} });
        document.dispatchEvent(new Event("visibilitychange"));`,
      );
    await setHidden(true);
    await expect.poll(() => [...closed].sort()).toEqual(["/activity/stream", "/waiting/stream"]);
    const before = streams.length;
    await setHidden(false);
    await expect
      .poll(() => streams.slice(before).map(path).sort())
      .toEqual(["/activity/stream", "/waiting/stream"]);
  });
});
