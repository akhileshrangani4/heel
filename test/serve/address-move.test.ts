import { describe, expect, it, onTestFinished } from "vitest";
import { openStore } from "../../src/store/db.ts";
import { savePushSubscription } from "../../src/store/push-devices.ts";
import { pushSubscriptions } from "../../src/store/schema/notifications.ts";
import { users } from "../../src/store/schema/org.ts";
import { MASTER_KEY_ENV } from "../../src/vault/key.ts";
import { boot, configIn, newKey } from "../helpers/serve.ts";
import { tempDir } from "../helpers/store.ts";

/**
 * After heel moves to a new address, browsers subscribed at the old one
 * would still be notified and open the old address. heel drops them as it
 * starts at the new one.
 */

describe("starting at a new address", () => {
  it("drops devices subscribed at the old address", async () => {
    const config = configIn(tempDir("heel-move-"));
    const env = { [MASTER_KEY_ENV]: newKey() };
    const first = await boot(config, env);
    await first.close();

    const store = openStore(config.databasePath);
    onTestFinished(() => store.close());
    const owner = store.db.select().from(users).get();
    if (owner === undefined) throw new Error("heel made its owner");
    const save = (endpoint: string, origin: string) =>
      savePushSubscription(store.db, {
        orgId: owner.orgId,
        userId: owner.id,
        endpoint,
        p256dh: "test-p256dh-key",
        auth: "test-auth-secret",
        origin,
        now: new Date(),
      });
    save("https://web.push.apple.com/old", "https://heel-old.example.com");
    save("https://web.push.apple.com/here", config.publicUrl.origin);

    await boot(config, env);

    const left = store.db.select({ endpoint: pushSubscriptions.endpoint }).from(pushSubscriptions);
    expect(left.all()).toEqual([{ endpoint: "https://web.push.apple.com/here" }]);
  });
});
