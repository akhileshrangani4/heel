import { hiddenSealContext } from "../../gateway/pipeline/hidden-log.ts";
import type { AccountRecord } from "../../store/directory.ts";
import type { HiddenRow } from "../../store/hidden-messages.ts";
import { type ApiDeps, accountToken } from "../api-deps.ts";
import { GmailClient } from "../gmail/client.ts";
import { header } from "../gmail/messages.ts";
import { OutlookClient } from "../outlook/client.ts";
import { displayAddress } from "../outlook/messages.ts";
import { NotFoundError } from "../tool-table.ts";

/**
 * A hidden message's sender and subject, for its owner's eyes only (ADR
 * 0010). heel keeps neither for Gmail and Outlook, so it reads them now with
 * the account's credential, as a call would. HTTP rows carry them sealed.
 */

export type HiddenHeaders =
  | { kind: "found"; from: string | null; subject: string | null }
  /** The provider says the message is gone: deleted, or moved out of reach. */
  | { kind: "gone" }
  /** heel couldn't read it now: no id, an error, or a provider it can't look in. */
  | { kind: "unavailable" };

const UNAVAILABLE: HiddenHeaders = { kind: "unavailable" };

async function fetched(
  read: () => Promise<{ from: string | null; subject: string | null }>,
): Promise<HiddenHeaders> {
  try {
    return { kind: "found", ...(await read()) };
  } catch (error) {
    if (error instanceof NotFoundError) return { kind: "gone" };
    return UNAVAILABLE;
  }
}

function textOrNull(value: unknown): string | null {
  if (typeof value === "string") return value;
  return null;
}

function unsealed(deps: ApiDeps, row: HiddenRow, sealed: Buffer): HiddenHeaders {
  try {
    const text = deps.vault.openBytes(hiddenSealContext(row.id, row.accountId), sealed);
    const value = JSON.parse(text.toString("utf8")) as { from?: unknown; subject?: unknown };
    return { kind: "found", from: textOrNull(value.from), subject: textOrNull(value.subject) };
  } catch {
    return UNAVAILABLE;
  }
}

export function hiddenHeaders(
  deps: ApiDeps,
  account: AccountRecord,
  row: HiddenRow,
  signal: AbortSignal,
): Promise<HiddenHeaders> {
  if (row.sealed !== null) return Promise.resolve(unsealed(deps, row, row.sealed));
  const id = row.messageId;
  if (id === null) return Promise.resolve(UNAVAILABLE);
  const token = () => accountToken(deps, account);
  if (account.provider === "gmail") {
    const client = new GmailClient(deps.fetch, token);
    return fetched(async () => {
      const message = await client.getMessage(id, "metadata", signal);
      return { from: header(message, "From"), subject: header(message, "Subject") };
    });
  }
  if (account.provider === "outlook") {
    const client = new OutlookClient(deps.fetch, token);
    return fetched(async () => {
      const message = await client.getMessage(id, signal);
      return { from: displayAddress(message.from), subject: message.subject };
    });
  }
  return Promise.resolve(UNAVAILABLE);
}
