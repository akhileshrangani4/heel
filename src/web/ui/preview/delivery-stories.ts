import type { DeliveryView } from "../delivery-lines.ts";
import { addDeviceControl } from "../devices.ts";
import { html } from "../html.ts";
import type { Viewer } from "../layout.ts";
import { proposalPage } from "../proposals.ts";
import { pushControl } from "../push-control.ts";
import { pushDeviceList } from "../push-devices.ts";
import { requestPage } from "../requests.ts";
import { retiredPasskeyList } from "../retired-passkeys.ts";
import { GITHUB_REQUEST, PROPOSAL } from "./approval-fixtures.ts";
import { PENDING_REQUEST } from "./call-fixtures.ts";
import { approval } from "./call-stories.ts";
import { NOW } from "./fixtures.ts";

import { ago, form, pageStory, type Story } from "./story.ts";

/** Whether a notification reached the viewer (#259): the request pages and Devices. */

const OWNER: Viewer = { name: "michael", role: "admin", csrfToken: "preview" };
const MIN = 60_000;

const delivery = (over: Partial<DeliveryView>): DeliveryView => ({
  channel: "web_push",
  label: "iPhone Safari",
  status: "sent",
  attempts: 0,
  lastError: null,
  createdAt: ago(3 * MIN),
  sentAt: ago(3 * MIN),
  ...over,
});

const SENT = [delivery({}), delivery({ channel: "email", label: null })];
const RETRYING = [
  delivery({ label: "Mac Chrome" }),
  delivery({ status: "pending", attempts: 2, lastError: "timeout", sentAt: null }),
];
const TURNED_OFF = [delivery({ status: "dropped", lastError: "statusCode 410", sentAt: null })];

const call = (state: string, label: string, deliveries: readonly DeliveryView[]) =>
  approval(state, label, { ok: true, request: PENDING_REQUEST }, null, OWNER, { deliveries });

const devices = () =>
  html`<h1>Devices</h1>
    ${pushControl({
      vapidPublicKey: "BPreviewVapidKey",
      devices: { count: 4, turnOff: form("/push/unsubscribe-all"), turnedOff: null },
    })}
    ${pushDeviceList(
      [
        {
          key: "k1",
          label: "iPhone Safari",
          addedAt: ago(40 * 24 * 60 * MIN),
          last: delivery({ status: "failed", attempts: 6, lastError: "timeout", sentAt: null }),
        },
        { key: "k2", label: "iPhone Safari", addedAt: ago(2 * 24 * 60 * MIN), last: delivery({}) },
        {
          key: "k3",
          label: "Mac Chrome",
          addedAt: ago(9 * 24 * 60 * MIN),
          last: delivery({ status: "pending", attempts: 2, sentAt: null }),
        },
        { key: "k4", label: null, addedAt: ago(90 * MIN), last: null },
      ],
      NOW,
      form("/push/remove"),
    )}
    ${addDeviceControl()}`;

/** After `heel init --new-address`: passkeys made for the old address, which can't be used. */
const oldAddress = () =>
  html`<h1>Devices</h1>
    ${pushControl({
      vapidPublicKey: "BPreviewVapidKey",
      devices: { count: 1, turnOff: form("/push/unsubscribe-all"), turnedOff: null },
    })}
    ${pushDeviceList(
      [{ key: "k1", label: "iPhone Safari", addedAt: ago(30 * MIN), last: delivery({}) }],
      NOW,
      form("/push/remove"),
    )}
    ${addDeviceControl()}
    ${retiredPasskeyList(
      [
        {
          id: "old-1",
          rpId: "localhost",
          createdAt: ago(3 * 24 * 60 * MIN),
          lastUsedAt: ago(2 * 24 * 60 * MIN),
        },
        { id: "old-2", rpId: "heel-old.example.com", createdAt: ago(9 * MIN), lastUsedAt: null },
      ],
      NOW,
    )}`;

export const DELIVERY_STORIES: readonly Story[] = [
  call("delivered", "Notified: sent to a phone and by email", SENT),
  call("retrying", "Notified: one device still retrying", RETRYING),
  call("not-delivered", "Not notified: the phone turned notifications off", TURNED_OFF),
  call("nothing-sent", "Not notified: no device or email gets them", []),
  pageStory(
    "connection-request",
    "delivered",
    "Notified: sent to a phone and by email",
    "Connection request",
    "approvals",
    () => requestPage({ ...GITHUB_REQUEST, deliveries: SENT }),
    OWNER,
  ),
  pageStory(
    "rule-proposal",
    "not-delivered",
    "Not notified: the phone turned notifications off",
    "Rule change",
    "approvals",
    () => proposalPage({ ...PROPOSAL, deliveries: TURNED_OFF }),
    OWNER,
  ),
  pageStory(
    "devices",
    "last-delivery",
    "Each device's last notification, with a duplicate",
    "Devices",
    "devices",
    devices,
  ),
  pageStory(
    "devices",
    "old-address",
    "Passkeys from an old address, after a move",
    "Devices",
    "devices",
    oldAddress,
  ),
];
