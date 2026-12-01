import type { RetiredPasskey } from "../../store/retired-passkeys.ts";
import { ceremonyButton } from "./ceremony.ts";
import { formatRelative } from "./format.ts";
import { type Html, html } from "./html.ts";

function lastUsed(passkey: RetiredPasskey, now: Date): string {
  if (passkey.lastUsedAt === null) return "Never used.";
  return `Last used ${formatRelative(passkey.lastUsedAt, now)}.`;
}

/**
 * The person's passkeys made for an old address. A passkey signs only for
 * the address it was made at, so after heel moves these can never be used;
 * heel doesn't offer or accept them. Removing one is confirmed with a
 * passkey that works here, like other changes in Settings.
 */
export function retiredPasskeyList(passkeys: readonly RetiredPasskey[], now: Date): Html | "" {
  if (passkeys.length === 0) return "";
  return html`<section aria-labelledby="old-passkeys-heading" class="old-passkeys">
    <h2 id="old-passkeys-heading" class="settings-row-title">Passkeys from an old address</h2>
    <p class="muted" id="old-passkeys-help">heel moved to a new address, so these can't be used anymore. Remove one with a passkey that works here.</p>
    <ul class="pause-rows" aria-label="Passkeys from an old address">
      ${passkeys.map(
        (p) => html`<li class="pause-row">
          <div class="pause-row-text">
            <span>${p.rpId}</span>
            <span class="muted">Old address, can't be used. Added ${formatRelative(p.createdAt, now)}. ${lastUsed(p, now)}</span>
          </div>
          ${ceremonyButton({
            callback: { handler: "removePasskey" },
            intent: "remove-passkey",
            label: "Remove",
            tone: "secondary",
            binding: { passkeyId: p.id },
            describedBy: "old-passkeys-help",
          })}
        </li>`,
      )}
    </ul>
  </section>`;
}
