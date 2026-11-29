/**
 * What the fake Gmail mailbox holds, and how to read the headers of the
 * mail heel sends through it.
 */

export interface FakeMessage {
  id: string;
  threadId: string;
  from?: string;
  to?: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  labelIds?: string[];
  /** A text/plain body. */
  text?: string;
  /** A text/html body, as the only part when `text` is absent. */
  html?: string;
  /** A raw payload in place of the generated one (encrypted, image-only, …). */
  payload?: Record<string, unknown>;
  replyTo?: string;
  messageId?: string;
  references?: string;
  /** Exact RFC 5322 text for format=raw, in place of the generated one. */
  raw?: string;
}

/** A message heel sent, decoded from the raw bytes it posted. */
export interface SentMessage {
  threadId: string | undefined;
  /** The exact bytes, as RFC 5322 text. */
  raw: string;
  /** Unfolded top-level headers, lower-case names. */
  headers: Record<string, string>;
}

export interface FakeDraft {
  id: string;
  threadId: string;
  /** The draft's current message id; Gmail issues a new one on every update. */
  messageId?: string;
  /** An HTML part, served in `full` beside the text, as a multipart draft would be. */
  html?: string;
  /** RFC 5322 text. */
  raw: string;
}

/** Unfolded top-level headers of RFC 5322 text. */
export function headersOf(raw: string): Record<string, string> {
  const block = raw.split(/\r?\n\r?\n/)[0] ?? "";
  const headers: Record<string, string> = {};
  let last = "";
  for (const line of block.split(/\r?\n/)) {
    if (/^[ \t]/.test(line)) {
      headers[last] = `${headers[last] ?? ""} ${line.trim()}`;
      continue;
    }
    const colon = line.indexOf(":");
    last = line.slice(0, colon).toLowerCase();
    headers[last] = line.slice(colon + 1).trim();
  }
  return headers;
}

export const SYSTEM_LABELS = [
  { id: "INBOX", name: "INBOX", type: "system" },
  { id: "SENT", name: "SENT", type: "system" },
  { id: "DRAFT", name: "DRAFT", type: "system" },
  { id: "Label_1", name: "Family", type: "user" },
];
