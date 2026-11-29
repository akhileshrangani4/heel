import type { z } from "zod";
import { getWithRetry, throwIfWriteFailed } from "../http-retry.ts";
import { GRAPH_API_BASE } from "../microsoft/oauth.ts";
import type { FetchFn } from "../sign-in.ts";
import { NotFoundError } from "../tool-table.ts";

/**
 * How heel sends requests to Microsoft Graph v1.0 for one mailbox.
 *
 * - Every request asks for immutable ids, so a message keeps its id when it
 *   moves folders, and for text bodies.
 * - GETs are retried once on 429 and 5xx. Writes are sent once, never
 *   retried: a 5xx or 408 leaves the outcome unknown, and any other non-2xx
 *   is a refusal (nothing happened).
 * - A paging link from Graph is only followed when it points back at this
 *   mailbox on Graph, so an agent can't steer heel's token elsewhere.
 */

const PREFER = 'IdType="ImmutableId", outlook.body-content-type="text"';

/** Graph answered a read with an error other than 404, or with a body that didn't parse. */
export class OutlookError extends Error {
  override readonly name = "OutlookError";
}

export const MAILBOX_PREFIX = `${GRAPH_API_BASE}me/`;

type WriteBody = { json: unknown } | { mime: string } | null;

function contentTypeHeader(body: WriteBody): Record<string, string> {
  if (body === null) return {};
  if ("json" in body) return { "content-type": "application/json" };
  return { "content-type": "text/plain" };
}

function writeBody(body: { json: unknown } | { mime: string }): string {
  if ("json" in body) return JSON.stringify(body.json);
  return body.mime;
}

export class Graph {
  readonly #fetch: FetchFn;
  readonly #token: () => Promise<string>;

  /** `token` returns a fresh access token (the vault refreshes it). */
  constructor(fetch: FetchFn, token: () => Promise<string>) {
    this.#fetch = fetch;
    this.#token = token;
  }

  async #headers(extra: Record<string, string> = {}) {
    return {
      authorization: `Bearer ${await this.#token()}`,
      accept: "application/json",
      prefer: PREFER,
      ...extra,
    };
  }

  async getResponse(url: URL, signal: AbortSignal): Promise<Response> {
    if (!url.toString().startsWith(MAILBOX_PREFIX)) throw new OutlookError("not a mailbox URL");
    const response = await getWithRetry(async () =>
      this.#fetch(url, { headers: await this.#headers(), signal }),
    );
    // The item doesn't exist, or isn't this mailbox's.
    if (response.status === 404) throw new NotFoundError(`${url.pathname} was not found`);
    if (!response.ok) throw new OutlookError(`Graph answered ${response.status}`);
    return response;
  }

  async get<T>(url: URL, schema: z.ZodType<T>, signal: AbortSignal): Promise<T> {
    const response = await this.getResponse(url, signal);
    const parsed = schema.safeParse(await response.json());
    if (!parsed.success) throw new OutlookError(`Graph's answer to ${url.pathname} didn't parse`);
    return parsed.data;
  }

  async write(
    method: "POST" | "PATCH" | "DELETE",
    path: string,
    body: WriteBody,
    signal: AbortSignal,
  ): Promise<unknown> {
    const response = await this.#fetch(new URL(path, MAILBOX_PREFIX), {
      method,
      headers: await this.#headers(contentTypeHeader(body)),
      ...(body !== null && { body: writeBody(body) }),
      signal,
    });
    await throwIfWriteFailed(response, "Graph");
    if (response.status === 202 || response.status === 204) return null;
    return await response.json().catch(() => null);
  }
}
