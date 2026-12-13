import { describe, expect, it } from "vitest";
import { pushSubscriptionsOf } from "../../src/store/notifications.ts";
import { deviceKey, deviceLabel } from "../../src/web/push-devices.ts";
import { pendingId, SEND } from "../helpers/approvals.ts";
import { type Browser, type HumanPlaneHarness, humanPlaneHarness } from "../helpers/human-plane.ts";
import { ASK_SENDS, fakeSender, notifierFor } from "../notify/notifier-setup.ts";

/**
 * Whether a notification reached the person (#259): one line per device on
 * the request page, and each device's last notification on Devices.
 */

const PHONE = "https://web.push.apple.com/send/phone-1";
const IPHONE_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

async function subscribe(h: HumanPlaneHarness, as: Browser, endpoint: string, userAgent: string) {
  const response = await h.fetch("/push/subscribe", {
    as,
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": userAgent },
    body: JSON.stringify({ endpoint, keys: { p256dh: "test-p256dh-key", auth: "test-auth" } }),
  });
  expect(response.status).toBe(200);
}

async function ownerWithPhone() {
  const h = humanPlaneHarness({ owner: ASK_SENDS });
  const owner = await h.signIn(await h.enroll());
  await subscribe(h, owner, PHONE, IPHONE_SAFARI);
  const approvalId = pendingId(await h.call({ args: SEND }));
  return { h, owner, approvalId };
}

async function page(h: HumanPlaneHarness, as: Browser, path: string): Promise<string> {
  return (await h.fetch(path, { as })).text();
}

describe("whether a notification reached you", () => {
  it("names the device it was sent to on the request page and on Devices", async () => {
    const { h, owner, approvalId } = await ownerWithPhone();
    const notifier = notifierFor(h, [fakeSender("web_push")]);
    notifier.approvalRequested(approvalId);
    await notifier.drain();
    h.clock.advance(3 * 60_000);

    expect(await page(h, owner, `/approvals/${approvalId}`)).toContain(
      "Sent to iPhone Safari 3 min ago.",
    );
    const devices = await page(h, owner, "/devices");
    expect(devices).toContain("iPhone Safari");
    expect(devices).toContain("Last sent 3 min ago.");
    expect(devices).not.toContain(PHONE);
  });

  it("says when the device turned notifications off, after heel forgot it", async () => {
    const { h, owner, approvalId } = await ownerWithPhone();
    const gone = fakeSender("web_push", () => ({ kind: "gone", reason: "statusCode 410" }));
    const notifier = notifierFor(h, [gone]);
    notifier.approvalRequested(approvalId);
    await notifier.drain();

    const request = await page(h, owner, `/approvals/${approvalId}`);
    expect(request).toContain("Not delivered to iPhone Safari: notifications are off there.");
    expect(request).toContain("No notification reached you.");
    expect(await page(h, owner, "/devices")).not.toContain("iPhone Safari");
  });

  it("says so in one line when nothing went to you", async () => {
    const h = humanPlaneHarness({ owner: ASK_SENDS });
    const owner = await h.signIn(await h.enroll());
    const approvalId = pendingId(await h.call({ args: SEND }));
    notifierFor(h, [fakeSender("web_push")]).approvalRequested(approvalId);

    expect(await page(h, owner, `/approvals/${approvalId}`)).toContain(
      "No notification sent to you.",
    );
  });

  it("reports deliveries separately for two admins on one org request", async () => {
    const h = humanPlaneHarness({ org: ASK_SENDS });
    h.addUser("sam", "admin");
    const owner = await h.signIn(await h.enroll());
    const sam = await h.signIn(await h.enroll("sam"));
    await subscribe(h, owner, PHONE, IPHONE_SAFARI);
    const approvalId = pendingId(await h.call({ args: SEND }));
    const notifier = notifierFor(h, [fakeSender("web_push")]);
    notifier.approvalRequested(approvalId);
    await notifier.drain();

    const path = `/approvals/${approvalId}`;
    expect(await page(h, owner, path)).toContain("Sent to iPhone Safari");
    const other = await page(h, sam, path);
    expect(other).toContain("No notification sent to you.");
    expect(other).not.toContain("iPhone Safari");
  });

  it("removes one device from Devices by its key, and only the person's own", async () => {
    const { h, owner } = await ownerWithPhone();
    const remove = (as: Browser, device: string) =>
      h.fetch("/push/remove", {
        as,
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ csrf: as.csrf, device }).toString(),
      });
    expect(await page(h, owner, "/devices")).toContain(`value="${deviceKey(PHONE)}"`);

    h.addUser("sam", "member");
    const sam = await h.signIn(await h.enroll("sam"));
    expect((await remove(sam, deviceKey(PHONE))).headers.get("location")).toBe(
      "/devices?notifications-off=0",
    );
    expect(pushSubscriptionsOf(h.t.db, h.t.orgId, h.t.ownerId)).toHaveLength(1);

    expect((await remove(owner, deviceKey(PHONE))).headers.get("location")).toBe(
      "/devices?notifications-off=1",
    );
    expect(pushSubscriptionsOf(h.t.db, h.t.orgId, h.t.ownerId)).toEqual([]);
  });
});

describe("device names", () => {
  it("are a few fixed words from the user agent, never the user agent", () => {
    expect(deviceLabel(IPHONE_SAFARI)).toBe("iPhone Safari");
    expect(
      deviceLabel(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1",
      ),
    ).toBe("iPhone Chrome");
    expect(
      deviceLabel(
        "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36",
      ),
    ).toBe("Android Chrome");
    expect(
      deviceLabel(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0",
      ),
    ).toBe("Windows Edge");
    expect(
      deviceLabel(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.0; rv:133.0) Gecko/20100101 Firefox/133.0",
      ),
    ).toBe("Mac Firefox");
    expect(deviceLabel("curl/8.0")).toBeNull();
    expect(deviceLabel(undefined)).toBeNull();
  });
});
