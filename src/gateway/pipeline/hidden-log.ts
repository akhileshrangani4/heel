import type { Logger } from "pino";
import type { HiddenMessage } from "../../core/hide.ts";
import type { HeelDb } from "../../store/db.ts";
import type { AccountRecord } from "../../store/directory.ts";
import { recordHidden } from "../../store/hidden-messages.ts";

/**
 * Turns each message hiding takes away into a row of the owner's 30-day log
 * (ADR 0010). The row is the account owner's, whoever's agent made the call.
 * A failed write is logged and changes nothing: the message stays hidden.
 */

/** Providers heel can look a message up in by id, so the log keeps no sender or subject. */
const LIVE_LOOKUP: ReadonlySet<string> = new Set(["gmail", "outlook"]);

/** Seals bytes with the vault key; `Vault.sealBytes`. */
export type SealBytes = (context: string, plaintext: Buffer) => Buffer;

/** The context a sealed row's sender and subject are bound to. */
export function hiddenSealContext(rowId: string, accountId: string): string {
  return `hidden:${rowId}:${accountId}`;
}

export function hiddenLog(
  deps: { db: HeelDb; log: Logger; now: () => Date; seal?: SealBytes | undefined },
  account: Pick<AccountRecord, "id" | "orgId" | "ownerId" | "provider">,
): (hidden: HiddenMessage) => void {
  const { seal } = deps;
  return (hidden) => {
    const { candidate } = hidden;
    let sealRow: ((rowId: string) => Buffer) | undefined;
    if (!LIVE_LOOKUP.has(account.provider) && candidate !== null && seal !== undefined) {
      const headers = JSON.stringify({ from: candidate.from, subject: candidate.subject });
      sealRow = (rowId) => seal(hiddenSealContext(rowId, account.id), Buffer.from(headers, "utf8"));
    }
    let verdict: "matched" | "uncertain" = "uncertain";
    if (hidden.reason === "matched") verdict = "matched";
    const recorded = recordHidden(
      deps.db,
      {
        orgId: account.orgId,
        ownerId: account.ownerId,
        accountId: account.id,
        entry: hidden.entry,
        verdict,
        messageId: hidden.id,
        ...(sealRow !== undefined && { seal: sealRow }),
      },
      deps.now(),
    );
    if (!recorded.ok) deps.log.warn({ account: account.id }, recorded.message);
  };
}
