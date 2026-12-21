import { describe, expect, it } from "vitest";
import { shellBrowser } from "./shell-browser.ts";

/**
 * The passkey status message and dialogs on a phone: the status sits above
 * the tab bar, not under it, and a dialog fits the visible screen while the
 * page behind it holds still.
 */

const shell = shellBrowser();
const OPEN = `document.getElementById("remove-acct-dialog").open`;

describe("the passkey status and dialogs in a browser", () => {
  it("shows the passkey status above the phone tab bar", async () => {
    const origin = await shell.preview();
    const page = await shell.phone(390);
    await page.goto(`${origin}/activity/busy?theme=light`);
    // Strings, not functions: this file is typed for Node, without the DOM.
    const box = await page.evaluate<{ status: number; nav: number }>(`(() => {
      const status = document.getElementById("heel-ceremony-status");
      status.textContent = "Waiting for your passkey…";
      return {
        status: status.getBoundingClientRect().bottom,
        nav: document.querySelector(".site nav").getBoundingClientRect().top,
      };
    })()`);
    expect(box.status).toBeLessThanOrEqual(box.nav);
  });

  it("keeps a dialog inside a landscape phone and the page still behind it", async () => {
    const origin = await shell.preview();
    const context = await shell.browser().newContext({
      viewport: { width: 844, height: 390 },
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();
    await page.goto(`${origin}/agents/busy?theme=light`);
    await page.locator("button[aria-controls=add-agent-dialog]").click();
    const open = await page.evaluate<{ bottom: number; overflow: string }>(`({
      bottom: document.querySelector("dialog[open]").getBoundingClientRect().bottom,
      overflow: getComputedStyle(document.documentElement).overflow,
    })`);
    expect(open.bottom).toBeLessThanOrEqual(390);
    expect(open.overflow).toBe("hidden");
    await page.keyboard.press("Escape");
    expect(await page.evaluate<string>("getComputedStyle(document.documentElement).overflow")).toBe(
      "visible",
    );
    await context.close();
  });
  it("fits an account's own page in a phone screen, with Remove reachable", async () => {
    const origin = await shell.preview();
    const page = await shell.phone(390);
    await page.goto(`${origin}/connections/account-own-client?theme=light`);
    // Nothing runs off the side: the page doesn't scroll sideways.
    expect(await page.evaluate<number>("document.documentElement.scrollWidth")).toBe(390);
    // Remove, at the page's end, scrolls into view above the tab bar and asks first.
    await page.locator("button[aria-controls=remove-acct-dialog]").click();
    expect(await page.evaluate<boolean>(OPEN)).toBe(true);
  });

  it("asks before removing an account in heel's own dialog, which Escape and Cancel close", async () => {
    const origin = await shell.preview();
    const context = await shell.browser().newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    let nativeDialogs = 0;
    page.on("dialog", async (d) => {
      nativeDialogs += 1;
      await d.dismiss();
    });
    await page.goto(`${origin}/connections/account-mcp?theme=light`);
    const trigger = page.locator("button[aria-controls=remove-acct-dialog]");
    await trigger.click();
    const dialog = page.locator("#remove-acct-dialog");
    expect(await page.evaluate<boolean>(OPEN)).toBe(true);
    // Cancel has focus, so a stray Enter keeps the account.
    expect(await page.evaluate<string>("document.activeElement.textContent")).toBe("Cancel");
    await page.keyboard.press("Escape");
    expect(await page.evaluate<boolean>(OPEN)).toBe(false);
    await trigger.click();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(await page.evaluate<boolean>(OPEN)).toBe(false);
    expect(
      await page.evaluate<string>("document.activeElement.getAttribute('aria-controls')"),
    ).toBe("remove-acct-dialog");
    expect(
      await dialog.locator('form[action="/connections/granola/remove"] button').textContent(),
    ).toBe("Remove");
    expect(nativeDialogs).toBe(0);
    await context.close();
  });
});
