import type { DeliveryView } from "../../store/deliveries.ts";
import { formatRelative } from "./format.ts";
import { type Html, html } from "./html.ts";

export type { DeliveryView };

/**
 * Whether a request's notifications reached the person looking at it: one
 * plain line per device, email or Slack. Only their own deliveries are ever
 * passed in. Showing this changes nothing about the request.
 */

/** What a delivery's `lastError` means to the person, from the notifier's and channels' codes. */
export type DeliveryOutcome =
  | "sent"
  | "sending"
  | "retrying"
  | "failed"
  | "settled"
  | "device_off"
  | "channel_off"
  | "no_slack_user"
  | "not_delivered";

/** The drop reasons the notifier and channels write (src/notify). */
const DROPPED: Record<string, DeliveryOutcome> = {
  request_settled: "settled",
  channel_off: "channel_off",
  subscription_removed: "device_off",
  "statusCode 404": "device_off",
  "statusCode 410": "device_off",
  users_not_found: "no_slack_user",
};

export function deliveryOutcome(
  d: Pick<DeliveryView, "status" | "attempts" | "lastError">,
): DeliveryOutcome {
  if (d.status === "sent") return "sent";
  if (d.status === "failed") return "failed";
  if (d.status === "pending" && d.attempts === 0) return "sending";
  if (d.status === "pending") return "retrying";
  return DROPPED[d.lastError ?? ""] ?? "not_delivered";
}

const CHANNEL_NAME: Record<DeliveryView["channel"], string> = {
  web_push: "a device",
  email: "your email",
  slack: "Slack",
};

/** Where it went, in the page's words: the device's name, or the channel. */
export function deliveryPlace(d: Pick<DeliveryView, "channel" | "label">): string {
  return d.label ?? CHANNEL_NAME[d.channel];
}

/** How many attempts, in words. */
export function tries(n: number): string {
  if (n === 1) return "1 try";
  return `${n} tries`;
}

const DEVICES_LINK = html`<a href="/devices">Devices</a>`;

/** What became of one delivery, as a sentence about where it went. */
export function deliveryLine(d: DeliveryView, now: Date): Html {
  const place = deliveryPlace(d);
  const lines: Record<DeliveryOutcome, () => Html> = {
    sent: () => html`Sent to ${place} ${formatRelative(d.sentAt ?? d.createdAt, now)}.`,
    sending: () => html`Sending to ${place}.`,
    retrying: () => html`Retrying ${place} (${tries(d.attempts)}).`,
    failed: () => html`Not delivered to ${place} after ${tries(d.attempts)}.`,
    settled: () => html`Not sent to ${place}: it was answered first.`,
    device_off: () =>
      html`Not delivered to ${place}: notifications were turned off on that device. Turn them on again on ${DEVICES_LINK}.`,
    channel_off: () => html`Not sent to ${place}: heel no longer sends there.`,
    no_slack_user: () => html`Not delivered to Slack: no Slack user has your email.`,
    not_delivered: () => html`Not delivered to ${place}.`,
  };
  return lines[deliveryOutcome(d)]();
}

/** Nothing went out, or everything that did ended without arriving. */
function nothingReached(deliveries: readonly DeliveryView[]): Html | "" {
  if (deliveries.length === 0) {
    return html`<p>No notification went to you. Set them up on ${DEVICES_LINK}.</p>`;
  }
  const arrivedOrTrying = deliveries.some((d) => {
    const outcome = deliveryOutcome(d);
    return outcome === "sent" || outcome === "sending" || outcome === "retrying";
  });
  if (arrivedOrTrying) return "";
  return html`<p>No notification reached you.</p>`;
}

/** The lines for a waiting request's page, or nothing when `deliveries` is null. */
export function deliveryLines(deliveries: readonly DeliveryView[] | null, now: Date): Html | "" {
  if (deliveries === null) return "";
  return html`<section class="ap-sent muted" aria-label="Notifications">
    ${nothingReached(deliveries)}
    ${deliveries.map((d) => html`<p>${deliveryLine(d, now)}</p>`)}
  </section>`;
}
