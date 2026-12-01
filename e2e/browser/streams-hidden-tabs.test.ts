import { describe, expect, it } from "vitest";
import { shellBrowser } from "./shell-browser.ts";

/**
 * Chrome allows 6 connections to heel. Every page holds a live stream, so
 * a few background tabs used to fill them and the next page never loaded.
 * Only the page you're looking at holds one: hiding it closes its streams,
 * and showing it opens them again.
 */

const shell = shellBrowser();

describe("live streams in background tabs", () => {
  it("closes them when the tab is hidden and opens them when it's shown", async () => {
    const { publicUrl, context, page } = await shell.signedIn();
    await page.goto(`${publicUrl.origin}/activity`);
    const opened: string[] = [];
    const closed: string[] = [];
    context.on("request", (r) => {
      if (r.url().includes("/stream")) opened.push(new URL(r.url()).pathname);
    });
    context.on("requestfailed", (r) => {
      if (r.url().includes("/stream")) closed.push(new URL(r.url()).pathname);
    });
    // As Chrome does for a background tab: `hidden` flips, then the event fires.
    const setHidden = (hidden: boolean) =>
      page.evaluate(
        `Object.defineProperty(document, "hidden", { configurable: true, get: () => ${String(hidden)} });
        document.dispatchEvent(new Event("visibilitychange"));`,
      );
    await setHidden(true);
    await expect.poll(() => [...closed].sort()).toEqual(["/activity/stream", "/waiting/stream"]);
    await setHidden(false);
    await expect.poll(() => [...opened].sort()).toEqual(["/activity/stream", "/waiting/stream"]);
  });
});
