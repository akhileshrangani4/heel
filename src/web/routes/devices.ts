import { Hono } from "hono";
import { lastPushDeliveries } from "../../store/deliveries.ts";
import { cancelEnrollment, pendingRecoveries } from "../../store/enrollments.ts";
import { type PushSubscriptionRow, pushSubscriptionsOf } from "../../store/notifications.ts";
import { removeRetiredPasskey, retiredPasskeysOf } from "../../store/retired-passkeys.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import { createEnrollment } from "../enrollments.ts";
import {
  formField,
  jsonBody,
  passkeyChallenge,
  passkeyFailed,
  renderPage,
  requireCsrfField,
  requireCsrfHeader,
  requireSession,
  type SignedInEnv,
  stringField,
  verifiedBinding,
  viewerOf,
} from "../http.ts";
import { deviceKey } from "../push-devices.ts";
import { clientScript } from "../ui/client.ts";
import { addDeviceControl } from "../ui/devices.ts";
import { html } from "../ui/html.ts";
import { pushControl } from "../ui/push-control.ts";
import { type PushDevice, pushDeviceList } from "../ui/push-devices.ts";
import { retiredPasskeyList } from "../ui/retired-passkeys.ts";

/**
 * Passkeys on more devices, from the human plane:
 *
 * - `GET /devices`: Settings, Devices. Notifications on this device, each of
 *   the person's devices that get them with its last one, and adding a
 *   passkey on another device.
 * - `POST /devices/challenge` then `POST /devices/confirm`: a signed-in person
 *   confirms with a passkey they have and gets a one-time enrollment link that
 *   works at once. This is how to add a phone without waiting a day.
 * - `POST /devices/passkeys/challenge` then `POST /devices/passkeys/remove`:
 *   removes one of the person's passkeys made for an old address, confirmed
 *   with a passkey that works here.
 * - `POST /enroll/recoveries/cancel`: cancels a recovery link made with
 *   `heel user enroll` while it waits. The person it's for, or an admin.
 */
/** How many devices the last "turn off" reached, from the link it redirected to. */
function turnedOffCount(text: string): number | null {
  if (/^\d+$/.test(text)) return Number(text);
  return null;
}

/** The person's devices, oldest first, each with its last notification. */
function pushDevices(
  deps: HumanPlaneDeps,
  userId: string,
  subscriptions: readonly PushSubscriptionRow[],
): PushDevice[] {
  const endpoints = subscriptions.map((s) => s.endpoint);
  const last = lastPushDeliveries(deps.db, deps.orgId, userId, endpoints);
  return [...subscriptions]
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .map((s) => ({
      key: deviceKey(s.endpoint),
      label: s.label,
      addedAt: s.createdAt,
      last: last.get(s.endpoint) ?? null,
    }));
}

/** The person's passkeys made for an old address. */
function retired(deps: HumanPlaneDeps, userId: string) {
  return retiredPasskeysOf(deps.db, deps.orgId, userId, deps.passkeys.relyingParty.id);
}

export function deviceRoutes(deps: HumanPlaneDeps): Hono<SignedInEnv> {
  const app = new Hono<SignedInEnv>();
  const signedIn = requireSession(deps);

  app.get("/devices", signedIn, (c) => {
    const session = c.get("session");
    const off = c.req.query("notifications-off") ?? "";
    const subscriptions = pushSubscriptionsOf(deps.db, deps.orgId, session.userId);
    return renderPage(c, {
      title: "Devices",
      viewer: viewerOf(session),
      current: "devices",
      body: html`<h1>Devices</h1>
        ${pushControl({
          vapidPublicKey: deps.vapidPublicKey,
          devices: {
            count: subscriptions.length,
            turnOff: { action: "/push/unsubscribe-all", csrfToken: session.csrfToken },
            turnedOff: turnedOffCount(off),
          },
        })}
        ${pushDeviceList(pushDevices(deps, session.userId, subscriptions), deps.now(), {
          action: "/push/remove",
          csrfToken: session.csrfToken,
        })}
        ${addDeviceControl()}
        ${retiredPasskeyList(retired(deps, session.userId), deps.now())}`,
      script: clientScript(session.csrfToken),
    });
  });

  app.post("/devices/challenge", signedIn, requireCsrfHeader(), async (c) => {
    const session = c.get("session");
    return passkeyChallenge(c, deps, "add_device", { userId: session.userId });
  });

  app.post("/devices/confirm", signedIn, requireCsrfHeader(), async (c) => {
    const session = c.get("session");
    const now = deps.now();
    const binding = await verifiedBinding(c, deps, "add_device", now);
    if (binding === null || binding["userId"] !== session.userId) return passkeyFailed(c);
    const link = createEnrollment(deps.db, {
      orgId: deps.orgId,
      userName: session.userName,
      publicUrl: deps.publicUrl,
      now,
      afterPasskey: true,
    });
    // The session named a live person moments ago; one removed or disabled
    // since is answered by the error handler.
    if (!link.ok) throw new Error(link.message);
    deps.log.info({ userId: session.userId }, "device enrollment link made with a passkey");
    return c.json({
      ok: true,
      link: link.url,
      message: `Open this link on your other device within 15 minutes: ${link.url}`,
    });
  });

  app.post("/devices/passkeys/challenge", signedIn, requireCsrfHeader(), async (c) => {
    const session = c.get("session");
    const id = stringField(await jsonBody(c), "passkeyId") ?? "";
    if (!retired(deps, session.userId).some((p) => p.id === id)) {
      return c.json({ ok: false, message: "There's no such old passkey of yours." }, 404);
    }
    return passkeyChallenge(c, deps, "passkey", { userId: session.userId, passkeyId: id });
  });

  app.post("/devices/passkeys/remove", signedIn, requireCsrfHeader(), async (c) => {
    const session = c.get("session");
    const binding = await verifiedBinding(c, deps, "passkey");
    const id = binding?.["passkeyId"];
    if (binding === null || binding["userId"] !== session.userId || id === undefined) {
      return passkeyFailed(c);
    }
    const removed = removeRetiredPasskey(deps.db, {
      orgId: deps.orgId,
      userId: session.userId,
      id,
      rpId: deps.passkeys.relyingParty.id,
    });
    if (!removed)
      return c.json({ ok: false, message: "There's no such old passkey of yours." }, 404);
    deps.log.info({ userId: session.userId }, "old-address passkey removed");
    return c.json({ ok: true, message: "Removed.", next: "/devices" });
  });

  app.post("/enroll/recoveries/cancel", signedIn, requireCsrfField(), async (c) => {
    const session = c.get("session");
    const id = (await formField(c, "id")) ?? "";
    const recovery = pendingRecoveries(deps.db, deps.orgId, deps.now()).find((r) => r.id === id);
    if (
      recovery === undefined ||
      (recovery.userId !== session.userId && session.role !== "admin")
    ) {
      return c.text("There's no such recovery link for you to cancel.", 404);
    }
    cancelEnrollment(deps.db, deps.orgId, id);
    deps.log.warn({ by: session.userId, for: recovery.userId }, "recovery link cancelled");
    return c.redirect("/approvals", 303);
  });

  return app;
}
