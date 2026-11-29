import { z } from "zod";
import type { FetchFn } from "../sign-in.ts";
import { Graph, MAILBOX_PREFIX, OutlookError } from "./graph.ts";
import {
  CalendarListSchema,
  FolderListSchema,
  FolderSchema,
  type GraphEvent,
  GraphEventListSchema,
  GraphEventSchema,
  MessageListSchema,
  type OutlookFolder,
  type OutlookMessage,
  OutlookMessageSchema,
  type OutlookRule,
  RuleListSchema,
} from "./schemas.ts";

/**
 * The Microsoft Graph v1.0 mail and calendar calls heel needs, each sent
 * through `graph.ts` and parsed with a shape from `schemas.ts`.
 */

const MAX_FOLDERS = 500;

/** A Graph OData string literal: single quotes doubled. */
function literal(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function nextPage(link: string | undefined): URL | null {
  if (link === undefined) return null;
  return new URL(link);
}

function calendarPath(calendarId: string | null, leaf: string): string {
  if (calendarId === null) return leaf;
  return `calendars/${encodeURIComponent(calendarId)}/${leaf}`;
}

function messagesPath(folder: string | null): string {
  if (folder === null) return "messages";
  return `mailFolders/${encodeURIComponent(folder)}/messages`;
}

export class OutlookClient {
  readonly #graph: Graph;

  /** `token` returns a fresh access token (the vault refreshes it). */
  constructor(fetch: FetchFn, token: () => Promise<string>) {
    this.#graph = new Graph(fetch, token);
  }

  /** `GET /me/messages` with `$search` (KQL), or the next page from a link Graph gave. */
  async listMessages(
    input: { search: string; top: number } | { nextLink: string },
    signal: AbortSignal,
  ): Promise<{ messages: OutlookMessage[]; nextLink: string | undefined }> {
    let url: URL;
    if ("nextLink" in input) {
      url = new URL(input.nextLink);
    } else {
      url = new URL("messages", MAILBOX_PREFIX);
      url.searchParams.set("$top", String(input.top));
      if (input.search !== "")
        url.searchParams.set("$search", `"${input.search.replaceAll('"', "")}"`);
    }
    const page = await this.#graph.get(url, MessageListSchema, signal);
    return { messages: page.value, nextLink: page["@odata.nextLink"] };
  }

  getMessage(id: string, signal: AbortSignal): Promise<OutlookMessage> {
    return this.#graph.get(
      new URL(`messages/${encodeURIComponent(id)}`, MAILBOX_PREFIX),
      OutlookMessageSchema,
      signal,
    );
  }

  /** `GET /me/messages/{id}/$value`: the message's exact MIME bytes. */
  async getMime(id: string, signal: AbortSignal): Promise<Buffer> {
    const response = await this.#graph.getResponse(
      new URL(`messages/${encodeURIComponent(id)}/$value`, MAILBOX_PREFIX),
      signal,
    );
    return Buffer.from(await response.arrayBuffer());
  }

  /**
   * The messages of a conversation, oldest first, from every folder, or
   * only from `folder` (a well-known name such as `sentitems`). Graph
   * doesn't document `$filter` on `conversationId`; if it refuses, the read
   * fails and the caller denies.
   */
  async listConversation(
    conversationId: string,
    folder: string | null,
    signal: AbortSignal,
  ): Promise<OutlookMessage[]> {
    const url = new URL(messagesPath(folder), MAILBOX_PREFIX);
    url.searchParams.set("$filter", `conversationId eq ${literal(conversationId)}`);
    url.searchParams.set("$top", "100");
    const messages: OutlookMessage[] = [];
    let next: URL | null = url;
    for (let page = 0; next !== null && page < 10; page++) {
      const list: z.output<typeof MessageListSchema> = await this.#graph.get(
        next,
        MessageListSchema,
        signal,
      );
      messages.push(...list.value);
      next = nextPage(list["@odata.nextLink"]);
    }
    if (next !== null) throw new OutlookError("the conversation is too long to read in full");
    return messages.sort((a, b) =>
      (a.receivedDateTime ?? "").localeCompare(b.receivedDateTime ?? ""),
    );
  }

  /** One folder, by id or well-known name. */
  getFolder(idOrName: string, signal: AbortSignal): Promise<OutlookFolder> {
    return this.#graph.get(
      new URL(`mailFolders/${encodeURIComponent(idOrName)}`, MAILBOX_PREFIX),
      FolderSchema,
      signal,
    );
  }

  /** Every folder, walking child folders, hidden ones included. */
  async listFolders(signal: AbortSignal): Promise<OutlookFolder[]> {
    const folders: OutlookFolder[] = [];
    const queue: string[] = ["mailFolders?includeHiddenFolders=true&$top=100"];
    while (queue.length > 0) {
      let next: URL | null = new URL(queue.shift() as string, MAILBOX_PREFIX);
      while (next !== null) {
        const page: z.output<typeof FolderListSchema> = await this.#graph.get(
          next,
          FolderListSchema,
          signal,
        );
        for (const folder of page.value) {
          folders.push(folder);
          if (folders.length > MAX_FOLDERS) throw new OutlookError("too many folders to list");
          if (folder.childFolderCount > 0) {
            queue.push(
              `mailFolders/${encodeURIComponent(folder.id)}/childFolders?includeHiddenFolders=true&$top=100`,
            );
          }
        }
        next = nextPage(page["@odata.nextLink"]);
      }
    }
    return folders;
  }

  async listRules(signal: AbortSignal): Promise<OutlookRule[]> {
    return (
      await this.#graph.get(
        new URL("mailFolders/inbox/messageRules", MAILBOX_PREFIX),
        RuleListSchema,
        signal,
      )
    ).value;
  }

  /** `POST /me/sendMail` with base64 MIME: Exchange takes the recipients from its headers. */
  async sendMime(mimeBase64: string, signal: AbortSignal): Promise<void> {
    await this.#graph.write("POST", "sendMail", { mime: mimeBase64 }, signal);
  }

  /** `POST /me/messages` with base64 MIME: a new draft. */
  async createDraftMime(mimeBase64: string, signal: AbortSignal): Promise<{ id: string }> {
    const body = await this.#graph.write("POST", "messages", { mime: mimeBase64 }, signal);
    const parsed = z.object({ id: z.string() }).safeParse(body);
    if (!parsed.success) throw new Error("Graph created a draft but its answer didn't parse");
    return parsed.data;
  }

  /** `PATCH /me/messages/{id}`: fields that change while a message is a draft, or categories. */
  async patchMessage(
    id: string,
    fields: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<void> {
    await this.#graph.write(
      "PATCH",
      `messages/${encodeURIComponent(id)}`,
      { json: fields },
      signal,
    );
  }

  /** `DELETE /me/messages/{id}`: into Deleted Items, as the mailFolder docs describe deleting. */
  async deleteMessage(id: string, signal: AbortSignal): Promise<void> {
    await this.#graph.write("DELETE", `messages/${encodeURIComponent(id)}`, null, signal);
  }

  /** `POST /me/messages/{id}/move`. With immutable ids the id stays the same. */
  async move(id: string, destination: string, signal: AbortSignal): Promise<void> {
    await this.#graph.write(
      "POST",
      `messages/${encodeURIComponent(id)}/move`,
      { json: { destinationId: destination } },
      signal,
    );
  }

  /** `GET /me/calendars`. */
  async listCalendars(signal: AbortSignal) {
    return (await this.#graph.get(new URL("calendars", MAILBOX_PREFIX), CalendarListSchema, signal))
      .value;
  }

  /** `GET /me/calendarView` (or one calendar's): occurrences between two instants. */
  async calendarView(
    input:
      | { calendarId: string | null; start: string; end: string; top: number }
      | { nextLink: string },
    signal: AbortSignal,
  ) {
    let url: URL;
    if ("nextLink" in input) {
      url = new URL(input.nextLink);
    } else {
      url = new URL(calendarPath(input.calendarId, "calendarView"), MAILBOX_PREFIX);
      url.searchParams.set("startDateTime", input.start);
      url.searchParams.set("endDateTime", input.end);
      url.searchParams.set("$top", String(input.top));
    }
    const page = await this.#graph.get(url, GraphEventListSchema, signal);
    return { events: page.value, nextLink: page["@odata.nextLink"] };
  }

  getEvent(id: string, signal: AbortSignal): Promise<GraphEvent> {
    return this.#graph.get(
      new URL(`events/${encodeURIComponent(id)}`, MAILBOX_PREFIX),
      GraphEventSchema,
      signal,
    );
  }

  /** `POST /me/events` (or one calendar's): Graph sends the attendees invitations. */
  async createEvent(
    calendarId: string | null,
    event: Record<string, unknown>,
    signal: AbortSignal,
  ) {
    const path = calendarPath(calendarId, "events");
    return GraphEventSchema.parse(await this.#graph.write("POST", path, { json: event }, signal));
  }

  /** `PATCH /me/events/{id}`: Graph sends the attendees updates. */
  async patchEvent(id: string, patch: Record<string, unknown>, signal: AbortSignal) {
    return GraphEventSchema.parse(
      await this.#graph.write("PATCH", `events/${encodeURIComponent(id)}`, { json: patch }, signal),
    );
  }

  /** `DELETE /me/events/{id}`: for the organizer, Graph sends the attendees a cancellation. */
  async deleteEvent(id: string, signal: AbortSignal): Promise<void> {
    await this.#graph.write("DELETE", `events/${encodeURIComponent(id)}`, null, signal);
  }

  /** `POST /me/mailFolders/inbox/messageRules`. */
  async createRule(rule: Record<string, unknown>, signal: AbortSignal): Promise<{ id: string }> {
    const body = await this.#graph.write(
      "POST",
      "mailFolders/inbox/messageRules",
      { json: rule },
      signal,
    );
    const parsed = z.object({ id: z.string() }).safeParse(body);
    if (!parsed.success) throw new Error("Graph created a rule but its answer didn't parse");
    return parsed.data;
  }
}
