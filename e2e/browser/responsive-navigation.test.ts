import type { Page } from "@playwright/test";
import { expect, it } from "vitest";
import { clipped, previewBrowser, sideways } from "./preview-browser.ts";

const { open } = previewBrowser();

async function checkSignOut(page: Page) {
  const settings = page.getByRole("link", { name: "Settings" });
  const signOut = page.getByRole("button", { name: "Sign out" });
  expect(await settings.count()).toBe(1);
  expect(await signOut.count()).toBe(1);
  await signOut.click({ trial: true });
  expect(await clipped(signOut)).toEqual([]);
  expect(await sideways(page)).toBe(0);
  const link = await settings.boundingBox();
  const button = await signOut.boundingBox();
  if (!link || !button) throw new Error("Settings or Sign out is not visible");
  expect(button.x).toBeCloseTo(link.x);
  expect(button.width).toBeCloseTo(link.width);
  const gap = button.y - link.y - link.height;
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThan(12);
}

it.each(["light", "dark"])(
  "keeps Sign out below Settings when resizing between sidebar and More (%s)",
  async (theme) => {
    const page = await open("/pending-list/pending", 896, theme);
    try {
      const more = page.locator(".nav-more summary");
      await checkSignOut(page);
      await page.setViewportSize({ width: 895, height: 640 });
      expect(await page.getByRole("button", { name: "Sign out" }).count()).toBe(0);
      await more.click();
      await checkSignOut(page);
      await page.setViewportSize({ width: 320, height: 568 });
      await checkSignOut(page);
      await page.setViewportSize({ width: 568, height: 220 });
      await checkSignOut(page);
      await page.setViewportSize({ width: 896, height: 320 });
      expect(await more.isVisible()).toBe(false);
      await checkSignOut(page);
    } finally {
      await page.context().close();
    }
  },
);
