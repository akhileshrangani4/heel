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

const NAV_FOCUS = `(() => {
  const item = document.activeElement;
  const style = getComputedStyle(item);
  const panel = item.closest(".nav-more-panel, .site");
  const top = panel.getBoundingClientRect().top + panel.clientTop;
  const box = item.getBoundingClientRect();
  const ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
  const strokes = [...item.querySelectorAll(".nav-icon path")];
  return {
    label: item.innerText.trim(),
    outlined: item.matches(":focus-visible") && parseFloat(style.outlineWidth) > 0,
    fits: box.top - ring >= top && box.bottom + ring <= top + panel.clientHeight,
    systemColor: strokes.length > 0 && strokes.every(path => getComputedStyle(path).stroke === style.color)
  };
})()`;

it.each([
  { width: 568, height: 220 },
  { width: 568, height: 200 },
  { width: 896, height: 256 },
  { width: 896, height: 220 },
])("keeps focus and icons visible in forced colors ($width x $height)", async (size) => {
  const page = await open("/devices/several", size.width, "light");
  try {
    await page.emulateMedia({ forcedColors: "active", colorScheme: "dark" });
    await page.setViewportSize(size);
    const more = page.locator(".nav-more summary");
    const compact = await more.isVisible();
    if (compact) await more.press("Enter");
    await page.getByRole("link", { name: "Connections" }).focus();
    const visible = { outlined: true, fits: true, systemColor: true };
    for (const label of ["Settings", "Sign out"]) {
      await page.keyboard.press("Tab");
      const expected = { label, ...visible };
      expect(await page.evaluate(NAV_FOCUS)).toEqual(expected);
      await page.setViewportSize({ width: size.width, height: 640 });
      expect(await page.evaluate(NAV_FOCUS)).toEqual(expected);
      await page.setViewportSize(size);
      await expect.poll(() => page.evaluate(NAV_FOCUS)).toEqual(expected);
    }
    const back = ["Settings", "Connections"];
    if (!compact) back.push("Agents", "Activity", "Approvals");
    for (const label of back) {
      await page.keyboard.press("Shift+Tab");
      expect(await page.evaluate(NAV_FOCUS)).toEqual({ label, ...visible });
    }
  } finally {
    await page.context().close();
  }
});
