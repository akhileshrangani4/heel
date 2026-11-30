import type { DeliveryView } from "../../store/deliveries.ts";
import { type DeliveryOutcome, deliveryOutcome, tries } from "./delivery-lines.ts";
import { formatRelative } from "./format.ts";
import { type Html, html } from "./html.ts";
import { type FormTarget, postForm } from "./layout.ts";
import { btn } from "./shadcn/button.ts";

/** One device that gets notifications, with what became of its last one. */
export interface PushDevice {
  /** `deviceKey(endpoint)`: what the remove button sends instead of the endpoint. */
  key: string;
  label: string | null;
  addedAt: Date;
  last: DeliveryView | null;
}

/** The last notification to a device, in a few words. */
export function lastDelivery(last: DeliveryView | null, now: Date): string {
  if (last === null) return "No notification yet.";
  const words: Record<DeliveryOutcome, () => string> = {
    sent: () => `Last sent ${formatRelative(last.sentAt ?? last.createdAt, now)}.`,
    sending: () => "Sending one now.",
    retrying: () => `Last one retrying (${tries(last.attempts)}).`,
    failed: () => `Last one not delivered after ${tries(last.attempts)}.`,
    settled: () => "Last one not sent: answered first.",
    device_off: () => "Last one not delivered: the browser turned notifications off.",
    channel_off: () => "Last one not sent.",
    no_slack_user: () => "Last one not delivered.",
    not_delivered: () => "Last one not delivered.",
  };
  return words[deliveryOutcome(last)]();
}

/**
 * Each of the person's devices that get notifications, so a dead or
 * duplicate one is easy to spot. Removing one is a plain form, like turning
 * them all off: getting notified decides nothing.
 */
export function pushDeviceList(
  devices: readonly PushDevice[],
  now: Date,
  remove: FormTarget,
): Html | "" {
  if (devices.length === 0) return "";
  return html`<ul class="pause-rows" aria-label="Devices that get notifications">
    ${devices.map(
      (d) => html`<li class="pause-row">
        <div class="pause-row-text">
          <span>${d.label ?? "A device"}</span>
          <span class="muted">Added ${formatRelative(d.addedAt, now)}. ${lastDelivery(d.last, now)}</span>
        </div>
        ${postForm(
          remove,
          { device: d.key },
          html`<button type="submit" class="${btn("outline", "sm")}" aria-label="Remove ${d.label ?? "this device"}">Remove</button>`,
        )}
      </li>`,
    )}
  </ul>`;
}
