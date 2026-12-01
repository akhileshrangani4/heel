import { describe, expect, it } from "vitest";
import { pushSubscriptionsOf } from "../../src/store/notifications.ts";
import {
  countPushDevices,
  dropPushSubscriptionsMadeElsewhere,
  savePushSubscription,
} from "../../src/store/push-devices.ts";
import { humanPlaneHarness, PUBLIC_URL } from "../helpers/human-plane.ts";

/**
 * One browser is one device. A browser gets a new push endpoint when it
 * subscribes again, so it also sends its own id, and heel replaces its row.
 * After heel moves to a new address, rows made at the old one are dropped.
 */

const KEYS = { p256dh: "test-p256dh-key", auth: "test-auth-secret" };
const DEVICE = "0b6f3c1e-5d1a-4c55-9a43-6f2b2f2f9e10";

function subscribe(endpoint: string, device?: string): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ endpoint, keys: KEYS, device }),
  };
}

const phone = (n: number) => `https://web.push.apple.com/phone-${n}`;

describe("one row per browser", () => {
  it("replaces a browser's device when it subscribes again with a new endpoint", async () => {
    const h = humanPlaneHarness();
    const owner = await h.signIn(await h.enroll());

    await h.fetch("/push/subscribe", { as: owner, ...subscribe(phone(1), DEVICE) });
    await h.fetch("/push/subscribe", { as: owner, ...subscribe(phone(2), DEVICE) });

    expect(pushSubscriptionsOf(h.t.db, h.t.orgId, h.t.ownerId)).toMatchObject([
      { endpoint: phone(2), deviceId: DEVICE, origin: PUBLIC_URL.origin },
    ]);
  });

  it("keeps browsers that send no id, or different ids, apart", async () => {
    const h = humanPlaneHarness();
    const owner = await h.signIn(await h.enroll());

    await h.fetch("/push/subscribe", { as: owner, ...subscribe(phone(1)) });
    await h.fetch("/push/subscribe", { as: owner, ...subscribe(phone(2), "not an id!") });
    await h.fetch("/push/subscribe", { as: owner, ...subscribe(phone(3), DEVICE) });

    const rows = pushSubscriptionsOf(h.t.db, h.t.orgId, h.t.ownerId);
    expect(rows.map((r) => [r.endpoint, r.deviceId])).toEqual([
      [phone(1), null],
      [phone(2), null],
      [phone(3), DEVICE],
    ]);
  });

  it("never replaces someone else's device that sent the same id", async () => {
    const h = humanPlaneHarness();
    h.addUser("sam", "member");
    const sam = await h.signIn(await h.enroll("sam"));
    const owner = await h.signIn(await h.enroll());

    await h.fetch("/push/subscribe", { as: sam, ...subscribe(phone(1), DEVICE) });
    await h.fetch("/push/subscribe", { as: owner, ...subscribe(phone(2), DEVICE) });

    expect(countPushDevices(h.t.db, h.t.orgId, PUBLIC_URL.origin)).toBe(2);
  });
});

describe("after an address move", () => {
  it("drops devices subscribed at the old address, and keeps ones from before heel recorded it", () => {
    const h = humanPlaneHarness();
    const save = (endpoint: string, origin: string | null) =>
      savePushSubscription(h.t.db, {
        orgId: h.t.orgId,
        userId: h.t.ownerId,
        endpoint,
        ...KEYS,
        origin,
        now: h.clock.now,
      });
    save(phone(1), "http://localhost:7301");
    save(phone(2), PUBLIC_URL.origin);
    save(phone(3), null);

    expect(countPushDevices(h.t.db, h.t.orgId, PUBLIC_URL.origin)).toBe(2);
    expect(dropPushSubscriptionsMadeElsewhere(h.t.db, PUBLIC_URL.origin)).toBe(1);
    expect(
      pushSubscriptionsOf(h.t.db, h.t.orgId, h.t.ownerId)
        .map((r) => r.endpoint)
        .sort(),
    ).toEqual([phone(2), phone(3)]);
  });
});
