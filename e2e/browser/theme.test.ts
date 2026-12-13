import type { Locator } from "@playwright/test";
import { describe, expect, it, onTestFinished } from "vitest";
import { PHONES, previewBrowser, sideways, type Win } from "./preview-browser.ts";

const { open } = previewBrowser();

async function tabTo(target: Locator) {
  const page = target.page();
  const focused = target.and(page.locator(":focus-visible"));
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press("Tab");
    if (await focused.count()) return;
  }
  throw new Error(`Could not tab to ${target.toString()}`);
}

async function paintedRing(target: Locator) {
  await tabTo(target);
  const page = target.page();
  const box = await target.boundingBox();
  if (!box) throw new Error("Focused control is not visible");
  const margin = 8;
  const x = Math.round(box.x) - margin;
  const y = Math.round(box.y) - margin;
  const width = Math.round(box.x + box.width) + margin - x;
  const height = Math.round(box.y + box.height) + margin - y;
  const png = await page.screenshot({ clip: { x, y, width, height }, animations: "disabled" });
  return page.evaluate(
    async ({ data, margin }) => {
      const w = globalThis as unknown as Win;
      const image = await w.createImageBitmap(new Blob([Uint8Array.fromBase64(data)]));
      const canvas = w.document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("No canvas");
      ctx.drawImage(image, 0, 0);
      const luminance = (x: number, y: number) => {
        const [r, g, b] = [...ctx.getImageData(x, y, 1, 1).data].map((v) => {
          const s = v / 255;
          if (s <= 0.04045) return s / 12.92;
          return ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
      };
      const thickness = (x: number, y: number, dx: number, dy: number) => {
        const bg = luminance(x, y);
        let pixels = 0;
        for (let i = 1; i < margin; i++) {
          const fg = luminance(x + i * dx, y + i * dy);
          if ((Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05) >= 3) pixels++;
        }
        return pixels;
      };
      const midX = Math.floor(image.width / 2);
      const midY = Math.floor(image.height / 2);
      return {
        top: thickness(midX, 0, 0, 1),
        bottom: thickness(midX, image.height - 1, 0, -1),
        left: thickness(0, midY, 1, 0),
        right: thickness(image.width - 1, midY, -1, 0),
      };
    },
    { data: png.toString("base64"), margin },
  );
}

describe.each(["light", "dark"] as const)("%s theme", (theme) => {
  async function story(path: string, width: number) {
    const page = await open(path, width, theme);
    onTestFinished(() => page.context().close());
    return page;
  }

  it.each([
    ["Pause", 320],
    ["Pause", 390],
    ["Modes", 270],
  ] as const)(
    "shows all four sides of keyboard focus on the %s tab at %ipx",
    async (name, width) => {
      const page = await story("/devices/several", width);
      const tab = page.getByRole("link", { name, exact: true });
      expect(await paintedRing(tab)).toEqual({ top: 3, bottom: 3, left: 3, right: 3 });
    },
  );

  it.each([
    ["/agents/busy", "Add agent", 320],
    ["/agents/busy", "Add agent", 390],
    ["/agents/busy", "Add agent", 1280],
    ["/approval-request/pending", "Approve once", 320],
    ["/approval-request/pending", "Approve once", 390],
  ] as const)("%s: %s paints 3px of 3:1 focus contrast at %ipx", async (path, name, width) => {
    const page = await story(path, width);
    const button = page.getByRole("button", { name, exact: true });
    expect((await paintedRing(button)).top).toBeGreaterThanOrEqual(3);
  });

  it.each([320, 390, 1280])(
    "underlines only the current links in forced colors at %ipx",
    async (width) => {
      const page = await story("/devices/several", width);
      await page.emulateMedia({ forcedColors: "active", colorScheme: theme });
      const more = page.locator(".nav-more summary");
      if (await more.isVisible()) await more.click();
      const links = page.locator(".site nav a:visible, .subnav a:visible");
      const marked = await links.evaluateAll((links) => {
        const w = globalThis as unknown as Win;
        return links
          .filter((a) => w.getComputedStyle(a).textDecorationLine.includes("underline"))
          .map((a) => a.textContent.trim());
      });
      expect(marked).toEqual(["Settings", "Devices"]);
    },
  );

  it.each([320, ...PHONES])(
    "keeps the wrapped Modes status inside its pill at %ipx",
    async (width) => {
      const page = await story("/modes/stricter-default", width);
      const pill = page.locator(".modes-table .badge").filter({ hasText: "own setting Watch" });
      const { lines, top, bottom } = await pill.evaluate((el) => {
        const range = el.ownerDocument.createRange();
        range.selectNodeContents(el);
        const text = range.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        return {
          lines: range.getClientRects().length,
          top: text.top - box.top,
          bottom: box.bottom - text.bottom,
        };
      });
      expect(lines).toBeGreaterThan(1);
      expect(Math.min(top, bottom)).toBeGreaterThanOrEqual(0);
      expect(await sideways(page)).toBe(0);
    },
  );
});
