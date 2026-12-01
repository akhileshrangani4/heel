import { describe, expect, it, onTestFinished } from "vitest";
import { toHtmlString } from "../../src/web/ui/html.ts";
import { followSignIn, signInFinishedPage } from "../../src/web/ui/sign-in-tab.ts";
import { shellBrowser } from "./shell-browser.ts";

/**
 * Google's sign-in opens in a new tab and finishes there (issue #379). The
 * tab the person started from follows it to the result, and Google's tab
 * says it can close. With no tab to follow, Google's tab shows the result.
 */

const shell = shellBrowser();
const TO = "/connections?account=gmail-home&connected=1";
const finished = toHtmlString(signInFinishedPage({ alias: "gmail-home", to: TO, connected: true }));

async function twoTabs() {
  const origin = await shell.preview();
  const context = await shell.browser().newContext();
  onTestFinished(() => context.close());
  const open = async (markup: string) => {
    const page = await context.newPage();
    await page.goto(`${origin}/`);
    // Record a close instead of closing, so the test can still read the page.
    await page.evaluate(
      'window.close = () => document.documentElement.setAttribute("data-closed", "")',
    );
    await page.setContent(markup);
    return page;
  };
  return { origin, open };
}

describe("a sign-in that finishes in another tab", () => {
  it("the starting tab follows it to Connections, and Google's tab says it can close", async () => {
    const { origin, open } = await twoTabs();
    const start = await open(toHtmlString(followSignIn("gmail-home")));
    const other = await open(toHtmlString(followSignIn("calendar")));
    const google = await open(finished);
    await start.waitForURL(`${origin}${TO}`);
    // Google's tab drops the callback address, so a reload can't run it again.
    expect(google.url()).toBe(`${origin}${TO}`);
    await google.getByText("gmail-home is connected. You can close this tab.").waitFor();
    await google.locator("html[data-closed]").waitFor({ state: "attached" });
    // Only the tab for this account moves.
    expect(other.url()).toBe(`${origin}/`);
  });

  it("with no tab to follow, Google's tab shows the result itself", async () => {
    const { origin, open } = await twoTabs();
    const google = await open(finished);
    // It leaves the page it was on, not just its address.
    await google.locator("#signin-finish").waitFor({ state: "detached" });
    expect(google.url()).toBe(`${origin}${TO}`);
  });
});
