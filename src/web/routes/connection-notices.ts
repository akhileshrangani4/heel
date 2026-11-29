import { randomBytes } from "node:crypto";
import type { AccountNote } from "../account-notes.ts";
import type { ConnectionsOutcome } from "../ui/connections.ts";

/**
 * Why a sign-in failed, kept here for a few minutes: the redirect carries
 * only a random id, so a link someone else crafts can't put their own words
 * in heel's error notice. An id heel didn't make shows nothing.
 */
export class FailureNotes {
  readonly #notes = new Map<string, { alias: string; message: string; at: number }>();
  readonly now: () => Date;
  constructor(now: () => Date) {
    this.now = now;
  }
  add(alias: string, message: string): string {
    const at = this.now().getTime();
    for (const [id, note] of this.#notes) {
      if (at - note.at > 10 * 60_000 || this.#notes.size > 200) this.#notes.delete(id);
    }
    const id = randomBytes(12).toString("base64url");
    this.#notes.set(id, { alias, message, at });
    return id;
  }
  get(id: string | undefined): { alias: string; message: string } | null {
    if (id === undefined) return null;
    return this.#notes.get(id) ?? null;
  }
}

/** The notice to show: only for an account on this page, and only heel's own words. */
export function outcomeFrom(
  query: Record<string, string>,
  failures: FailureNotes,
  aliases: ReadonlySet<string>,
  /** Every account this person has, signed in or not. */
  all: ReadonlySet<string> = aliases,
  note: AccountNote | null = null,
): ConnectionsOutcome {
  const alias = query["account"] ?? "";
  if (query["connected"] !== undefined && aliases.has(alias)) return { kind: "connected", alias };
  // The web app's own changes come as a note heel wrote, never from the link itself.
  if (note !== null && noteAgrees(note, all)) return note;
  const failure = failures.get(query["failed"]);
  if (failure !== null) return { kind: "failed", alias: failure.alias, message: failure.message };
  return { kind: "none" };
}

/** The Connections page, with the notice `outcomeFrom` reads from these parameters. */
export function back(params: Record<string, string>): string {
  return `/connections?${new URLSearchParams(params)}`;
}

/** A note still matches the accounts: a removed one is gone, any other is there. */
function noteAgrees(note: AccountNote, all: ReadonlySet<string>): boolean {
  if (note.kind === "removed") return !all.has(note.alias);
  return all.has(note.alias);
}
