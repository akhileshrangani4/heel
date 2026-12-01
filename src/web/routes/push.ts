import { readFileSync } from "node:fs";
import { Hono } from "hono";
import {
  pushSubscriptionsOf,
  removeAllPushSubscriptions,
  removePushSubscription,
} from "../../store/notifications.ts";
import { savePushSubscription } from "../../store/push-devices.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import {
  formField,
  jsonBody,
  requireCsrfField,
  requireCsrfHeader,
  requireSession,
  type SignedInEnv,
  stringField,
} from "../http.ts";
import { deviceKey, deviceLabel } from "../push-devices.ts";

/**
 * What makes the approval page an installable web app that can receive
 * notifications: the manifest, the service worker,
 * the app icon, and the endpoints a device subscribes and unsubscribes with.
 *
 * - `GET /manifest.webmanifest`, `GET /sw.js`, `GET /icon-180.png`, `GET /icon-512.png`
 * - `POST /push/subscribe` and `POST /push/unsubscribe` (signed in, CSRF)
 * - `POST /push/remove` and `POST /push/unsubscribe-all`: forms on Devices
 */

const MANIFEST = {
  name: "heel",
  short_name: "heel",
  description: "Approve or deny your agents' calls.",
  start_url: "/approvals",
  scope: "/",
  display: "standalone",
  background_color: "#16181D",
  theme_color: "#16181D",
  icons: [
    { src: "/icon-180.png", sizes: "180x180", type: "image/png" },
    { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
  ],
};

/**
 * Shows each push as a notification, and opens heel's page for it on a tap.
 * It only opens links on heel's own origin, so a push can't send the person
 * anywhere else.
 *
 * A push also tells heel's open pages to check what's waiting now (the
 * message says only "changed"; each page asks the server itself). A tap
 * reuses an open heel window, focused and sent to the page, and opens a new
 * one only when there is none, so stale copies don't pile up.
 */
const SERVICE_WORKER = `
const windows = () => self.clients.matchAll({ type: "window", includeUncontrolled: true });
self.addEventListener("push", (event) => {
  const data = event.data ? event.data.json() : {};
  event.waitUntil(
    Promise.all([
      self.registration.showNotification(data.title || "heel", {
        body: data.body || "A call is waiting for you.",
        data: { url: data.url },
        icon: "/icon-180.png",
        badge: "/icon-180.png",
        tag: data.tag || data.url,
        renotify: false,
      }),
      windows().then((list) => list.forEach((c) => c.postMessage({ type: "heel-changed" }))),
    ]),
  );
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = event.notification.data && event.notification.data.url;
  const target = typeof url === "string" && url.startsWith(self.location.origin) ? url : "/approvals";
  event.waitUntil(
    windows().then(async (list) => {
      const open = list.find((c) => c.url.startsWith(self.location.origin));
      if (!open) return self.clients.openWindow(target);
      const focused = await open.focus().catch(() => open);
      if ("navigate" in focused) {
        try {
          if (await focused.navigate(target)) return;
        } catch {}
      }
      // Not controlled by this worker yet: the page goes there itself.
      focused.postMessage({ type: "heel-navigate", url: target });
    }),
  );
});
`;

/** The app icon at a size, read once from assets/logo. */
function icon(size: 180 | 512): Uint8Array<ArrayBuffer> {
  const bytes = readFileSync(
    new URL(`../../../assets/logo/heel-icon-${size}.png`, import.meta.url),
  );
  return new Uint8Array(bytes);
}

/** A push endpoint must be an https URL, and its keys base64url. */
/**
 * The browsers' own push services. heel POSTs to a subscription's endpoint
 * for every request, so any other host would let whoever subscribes point
 * heel at their own server, or at one inside your network.
 */
const PUSH_SERVICE_HOSTS = [
  "fcm.googleapis.com", // Chrome, Edge on Android, most Chromium browsers
  "android.googleapis.com",
  "updates.push.services.mozilla.com", // Firefox
  ".push.services.mozilla.com",
  "web.push.apple.com", // Safari, and web apps on iPhone and iPad
  ".push.apple.com",
  ".notify.windows.com", // Edge on Windows
] as const;

export function isPushService(url: URL): boolean {
  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "") {
    return false;
  }
  const host = url.hostname.toLowerCase();
  return PUSH_SERVICE_HOSTS.some((allowed) => hostAllowed(host, allowed));
}

/** `.example.com` allows its subdomains; any other entry only that host. */
function hostAllowed(host: string, allowed: string): boolean {
  if (allowed.startsWith(".")) return host.endsWith(allowed) && host.length > allowed.length;
  return host === allowed;
}

function objectOrNull(value: unknown): Record<string, unknown> | null {
  if (typeof value === "object" && value !== null) return value as Record<string, unknown>;
  return null;
}

/**
 * The browser's own id for itself (a random UUID it keeps), or null when it
 * sent none or one of another shape. Old pages send none.
 */
function deviceIdFrom(body: Record<string, unknown> | null): string | null {
  const id = stringField(body, "device");
  if (id === undefined || !/^[A-Za-z0-9-]{8,64}$/.test(id)) return null;
  return id;
}

function subscriptionFrom(body: Record<string, unknown> | null) {
  const endpoint = stringField(body, "endpoint");
  const keyFields = objectOrNull(body?.["keys"]);
  const p256dh = stringField(keyFields, "p256dh");
  const auth = stringField(keyFields, "auth");
  const base64url = /^[A-Za-z0-9_-]+={0,2}$/;
  if (endpoint === undefined || p256dh === undefined || auth === undefined) return null;
  if (!URL.canParse(endpoint) || !isPushService(new URL(endpoint))) return null;
  if (!base64url.test(p256dh) || !base64url.test(auth)) return null;
  return { endpoint, p256dh, auth };
}

export function pushRoutes(deps: HumanPlaneDeps): Hono<SignedInEnv> {
  const app = new Hono<SignedInEnv>();
  const signedIn = requireSession(deps);
  const csrf = requireCsrfHeader();
  const icons = { 180: icon(180), 512: icon(512) };

  app.get("/manifest.webmanifest", (c) =>
    c.body(JSON.stringify(MANIFEST), 200, { "content-type": "application/manifest+json" }),
  );
  app.get("/sw.js", (c) =>
    c.body(SERVICE_WORKER, 200, {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "no-cache",
    }),
  );
  app.get("/icon-180.png", (c) => c.body(icons[180], 200, { "content-type": "image/png" }));
  app.get("/icon-512.png", (c) => c.body(icons[512], 200, { "content-type": "image/png" }));

  app.post("/push/subscribe", signedIn, csrf, async (c) => {
    const session = c.get("session");
    const body = await jsonBody(c);
    const subscription = subscriptionFrom(body);
    if (subscription === null)
      return c.json({ ok: false, message: "That isn't a push subscription." }, 400);
    const saved = savePushSubscription(deps.db, {
      orgId: session.orgId,
      userId: session.userId,
      ...subscription,
      label: deviceLabel(c.req.header("user-agent")),
      // The same browser subscribing again replaces its row; one made at
      // another address is dropped when heel moves (see dropPushSubscriptionsMadeElsewhere).
      deviceId: deviceIdFrom(body),
      origin: deps.publicUrl.origin,
      now: deps.now(),
    });
    if (!saved) return c.json({ ok: false, message: "That isn't a push subscription." }, 400);
    return c.json({ ok: true });
  });

  app.post("/push/unsubscribe", signedIn, csrf, async (c) => {
    const endpoint = stringField(await jsonBody(c), "endpoint") ?? "";
    // Only the person's own devices; someone else's endpoint reads as already gone.
    removePushSubscription(deps.db, endpoint, c.get("session").userId);
    return c.json({ ok: true });
  });

  // One device from the Devices list, by its key: the page never carries an endpoint.
  app.post("/push/remove", signedIn, requireCsrfField(), async (c) => {
    const session = c.get("session");
    const key = (await formField(c, "device")) ?? "";
    const device = pushSubscriptionsOf(deps.db, deps.orgId, session.userId).find(
      (s) => deviceKey(s.endpoint) === key,
    );
    if (device === undefined) return c.redirect("/devices?notifications-off=0", 303);
    removePushSubscription(deps.db, device.endpoint, session.userId);
    return c.redirect("/devices?notifications-off=1", 303);
  });

  app.post("/push/unsubscribe-all", signedIn, requireCsrfField(), (c) => {
    const removed = removeAllPushSubscriptions(deps.db, deps.orgId, c.get("session").userId);
    return c.redirect(`/devices?notifications-off=${removed}`, 303);
  });

  return app;
}
