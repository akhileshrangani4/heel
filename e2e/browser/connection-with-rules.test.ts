import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getRequestListener } from "@hono/node-server";
import { type Browser, chromium, type Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { rulesPaths } from "../../src/config/rules.ts";
import { UpstreamSignIns } from "../../src/definitions/mcp/upstream-sign-ins.ts";
import { proposeRules } from "../../src/proposals/rules.ts";
import { requestConnection } from "../../src/requests/connection.ts";
import { findProposal } from "../../src/store/proposals.ts";
import { accounts } from "../../src/store/schema/org.ts";
import { KEY_BYTES } from "../../src/vault/crypto.ts";
import { Vault } from "../../src/vault/vault.ts";
import { createHumanApp } from "../../src/web/app.ts";
import { createEnrollment } from "../../src/web/enrollments.ts";
import { Passkeys, relyingPartyFor } from "../../src/web/passkeys.ts";
import { approvalHarness } from "../../test/helpers/approvals.ts";
import { TEST_VAPID_PUBLIC_KEY } from "../../test/helpers/human-plane.ts";
import { captureLogger } from "../../test/helpers/log.ts";

/**
 * A connection request and the rules that name it, approved together in a
 * real browser (#257): Chromium's virtual authenticator runs the page's own
 * script for one ceremony bound to both. A proposal the agent replaces while
 * the page is open is refused, and "Connect only" still connects alone.
 */

const OWNER_FILE = "rules:\n  - name: asks\n    match: {}\n    then: ask\n";

const ruleOf = (name: string, match: Record<string, unknown>, decision: string) =>
  Object.fromEntries([
    ["name", name],
    ["match", match],
    // biome-ignore lint/suspicious/noThenProperty: `then` is the rules file's key.
    ["then", decision],
  ]);

async function start() {
  const h = approvalHarness({ owner: OWNER_FILE });
  const home = mkdtempSync(join(tmpdir(), "heel-e2e-with-rules-"));
  mkdirSync(rulesPaths(home).ownersDir);
  const file = join(rulesPaths(home).ownersDir, "owner.yaml");
  writeFileSync(file, OWNER_FILE);
  // The browser keeps real time (cookie expiry, WebAuthn), so the store's clock starts at now.
  h.clock.advance(Date.now() - h.clock.now.getTime());
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const publicUrl = new URL(`http://localhost:${port}`);
  const app = createHumanApp({
    db: h.t.db,
    orgId: h.t.orgId,
    log: captureLogger().logger,
    publicUrl,
    passkeys: new Passkeys(h.t.db, relyingPartyFor(publicUrl)),
    approvals: h.store,
    pauses: h.pauseStore,
    rules: h.rules,
    vapidPublicKey: TEST_VAPID_PUBLIC_KEY,
    agentPublicUrl: null,
    // A vault for the pasted key; nothing here signs in or reaches a service.
    upstreamOAuth: {
      signIns: new UpstreamSignIns(),
      vault: Vault.open(h.t.db, { bytes: randomBytes(KEY_BYTES), source: "test" }),
      fetch: async () => new Response("{}", { status: 500 }),
    },
    watchFallback: false,
    ruleFiles: { paths: rulesPaths(home), reload: () => {} },
    providerClients: { google: null, microsoft: null },
    now: () => h.clock.now,
  });
  server.on("request", getRequestListener(app.fetch));
  onTestFinished(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const who = { orgId: h.t.orgId, ownerId: h.t.ownerId, agentId: h.agent.agentId };
  const propose = (rules: Record<string, unknown>[]) => {
    const proposed = proposeRules(
      h.t.db,
      who,
      { rules: rules.map((rule) => ({ rule, why: "you asked for this in setup" })) },
      h.clock.now,
    );
    if (!proposed.ok) throw new Error(proposed.message);
    return proposed.proposalId;
  };
  const ask = (alias: string) => {
    const asked = requestConnection(h.t.db, who, { service: "github", alias }, h.clock.now);
    if (!asked.ok) throw new Error(asked.message);
    return asked.requestId;
  };
  const account = (alias: string) =>
    h.t.db.select().from(accounts).where(eq(accounts.alias, alias)).get();
  return { h, origin: publicUrl.origin, file, propose, ask, account };
}

async function signedIn(browser: Browser, h: ReturnType<typeof approvalHarness>, origin: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  const link = createEnrollment(h.t.db, {
    orgId: h.t.orgId,
    userName: "owner",
    publicUrl: new URL(origin),
    now: h.clock.now,
  });
  if (!link.ok) throw new Error(link.message);
  await page.goto(link.url);
  await page.getByRole("button", { name: "Create a passkey" }).click();
  await page.waitForURL(/\/welcome$/);
  return { page, close: () => context.close() };
}

async function pasteKey(page: Page) {
  await page.locator("#request-key-input").fill("ghp_browser_test_key");
}

describe("a connection and its rules in a browser", () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await chromium.launch();
  });

  afterAll(async () => {
    await browser?.close();
  });

  it("I-56, I-57, I-81: shows every rule, connects and adds them with one passkey", async () => {
    const { h, origin, file, propose, ask, account } = await start();
    const proposalId = propose([
      ruleOf("no-merge", { account: "gh-new", tool: "merge_pull_request" }, "deny"),
      ruleOf("mail-sends-ask", { account: "inbox-new", action: "email.send" }, "ask"),
    ]);
    const requestId = ask("gh-new");
    const { page, close } = await signedIn(browser, h, origin);
    await page.goto(`${origin}/requests/${requestId}`);
    // Every rule, whole, including the one for an account not asked for yet (I-57).
    await page.getByLabel("This account", { exact: true }).getByText("name: no-merge").waitFor();
    await page
      .getByLabel("Other accounts", { exact: true })
      .getByText("name: mail-sends-ask")
      .waitFor();
    await page.getByRole("heading", { name: "Other accounts" }).waitFor();
    await pasteKey(page);
    await page.getByRole("button", { name: "Connect + add rules" }).click();
    await page.waitForURL(/\?approved/);
    await page.getByText("Added with it").waitFor();
    expect(account("gh-new")).toMatchObject({ provider: "github" });
    expect(findProposal(h.t.db, h.t.orgId, proposalId)).toMatchObject({
      status: "applied",
      requestId,
    });
    expect(readFileSync(file, "utf8")).toContain("name: mail-sends-ask");
    await close();
  });

  it("I-81: refuses when the agent replaced its rules after the page opened; connect only still works", async () => {
    const { h, origin, file, propose, ask, account } = await start();
    propose([ruleOf("no-merge", { account: "gh-new", tool: "merge_pull_request" }, "deny")]);
    const requestId = ask("gh-new");
    const { page, close } = await signedIn(browser, h, origin);
    await page.goto(`${origin}/requests/${requestId}`);
    await page.getByLabel("This account", { exact: true }).getByText("name: no-merge").waitFor();
    const newer = propose([ruleOf("newer", { account: "gh-new" }, "allow")]);
    await pasteKey(page);
    await page.getByRole("button", { name: "Connect + add rules" }).click();
    await page.getByText("The agent replaced these rules").waitFor();
    expect(account("gh-new")).toBeUndefined();
    expect(readFileSync(file, "utf8")).toBe(OWNER_FILE);

    // After a reload the newer rules are shown; connecting alone leaves them waiting.
    await page.reload();
    await page.getByLabel("This account", { exact: true }).getByText("name: newer").waitFor();
    await pasteKey(page);
    await page.getByRole("button", { name: "Connect only" }).click();
    await page.waitForURL(/\?approved/);
    expect(account("gh-new")).toMatchObject({ provider: "github" });
    expect(findProposal(h.t.db, h.t.orgId, newer)?.status).toBe("pending");
    expect(readFileSync(file, "utf8")).toBe(OWNER_FILE);
    await close();
  });
});
