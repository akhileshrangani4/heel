import { z } from "zod";
import type { Call } from "../../core/call.ts";
import { parseAddressList } from "../../core/rules/address.ts";
import {
  Address,
  Addresses,
  Body,
  Composed,
  type ComposedArgs,
  composeOrRefuse,
  MESSAGE_ID,
  notSent,
  prefixed,
  sha256,
  type ThreadedArgs,
  unique,
} from "../mail/compose.ts";
import { strictAddressList } from "../mail/mime.ts";
import { NotFoundError } from "../tool-table.ts";
import { GmailError } from "./client.ts";
import type { Mailbox } from "./mailbox.ts";
import { header, type MessageContent, messageContent } from "./messages.ts";
import type { GmailMessage } from "./schemas.ts";
import { GmailId, type GmailTool, gmailTool, type Preparation } from "./tool.ts";

/**
 * Gmail's sending tools: `email.send` for send, reply, reply_all, forward
 * and send_draft; `email.draft` for the draft tools, which are in
 * `drafts.ts`.
 *
 * How heel keeps what it checks and what Gmail sends the same:
 * - `prepare` derives every recipient itself, from the original message for
 *   a reply and from the draft's own headers for `send_draft`, and puts them
 *   in the call's arguments. Rules, the call hash and the approval page all
 *   see those arguments, and `run` builds the message from them alone.
 * - Gmail sends to exactly the To, Cc and Bcc headers of the raw message.
 *   heel sends only to plain addresses, and `composeRaw`
 *   reads the headers back and refuses to send if they differ.
 * - Content heel didn't write (a forwarded original, a draft) is shown to
 *   the approver as text and pinned by its SHA-256. `run` reads it again and
 *   refuses to send if it changed, so an approval never covers bytes nobody
 *   saw.
 * - `from` must be one of the mailbox's verified send-as addresses, and
 *   there is no default: the agent names it (I-74).
 * - Only messages Gmail labels SENT count as the mailbox's own. A From
 *   header can be forged by anyone, and a draft hasn't been sent.
 */

/** What a send returns to the agent. */
interface Sent {
  id: string;
  thread_id: string;
}

/** Reads `run` makes before sending fail as "not sent", never as "outcome unknown". */
export async function beforeSending<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof NotFoundError) throw notSent("the message is gone", 404);
    if (error instanceof GmailError) throw notSent("Gmail couldn't be read", 502);
    throw error;
  }
}

/** Gmail labels a message SENT once the mailbox has sent it; drafts carry DRAFT instead. */
function sentByMailbox(message: GmailMessage): boolean {
  return message.labelIds.includes("SENT") && !message.labelIds.includes("DRAFT");
}

export async function checkSender(
  mailbox: Mailbox,
  from: string,
  signal: AbortSignal,
): Promise<{ deny: "sender_not_allowed" } | null> {
  if ((await mailbox.sendAs(signal)).has(from)) return null;
  return { deny: "sender_not_allowed" };
}

function messageIdOf(original: GmailMessage): string | null {
  const messageId = header(original, "Message-ID")?.trim() ?? null;
  if (messageId === null || !MESSAGE_ID.test(messageId)) return null;
  return messageId;
}

/** The threading headers for a message that answers `original` (RFC 5322 §3.6.4). */
function threading(original: GmailMessage) {
  const valid = messageIdOf(original);
  const references = (header(original, "References") ?? "")
    .split(/\s+/)
    .filter((r) => MESSAGE_ID.test(r));
  const thread = { message_id: original.id, thread_id: original.threadId };
  if (valid === null) return { ...thread, references };
  return { ...thread, in_reply_to: valid, references: [...references, valid] };
}

async function sendComposed(
  mailbox: Mailbox,
  args: ComposedArgs & Partial<ThreadedArgs>,
  signal: AbortSignal,
  forwarded?: Buffer,
): Promise<Sent> {
  const raw = await composeOrRefuse(args, forwarded);
  const sent = await mailbox.client.sendMessage({ raw, threadId: args.thread_id }, signal);
  return { id: sent.id, thread_id: sent.threadId };
}

export const sent = async (_mailbox: Mailbox, result: unknown) => result;

const send = gmailTool({
  returns: '{"id", "thread_id"}',
  description:
    "Send a new message. `from` must be one of the addresses list_send_as returns. " +
    "Recipients are plain addresses.",
  args: z.strictObject(Composed),
  readOnly: false,
  async prepare(mailbox, args, _hiding, signal): Promise<Preparation<ComposedArgs>> {
    const denied = await checkSender(mailbox, args.from, signal);
    if (denied !== null) return denied;
    return {
      args,
      action: "email.send",
      recipients: unique([...args.to, ...args.cc, ...args.bcc]),
    };
  },
  run: (mailbox, args, signal) => sendComposed(mailbox, args, signal),
  show: sent,
});

/** A header's addresses for a derived recipient list; null when any part isn't one plain mailbox. */
function derived(message: GmailMessage, name: string): string[] | null {
  const value = header(message, name);
  if (value === null || value.trim() === "") return [];
  return strictAddressList(value);
}

function replyDescription(all: boolean): string {
  if (all) {
    return "Reply to everyone on a message: its sender (or Reply-To) and its To and Cc, minus your own addresses.";
  }
  return "Reply to a message's sender, or its Reply-To when set. Replying to your own sent message goes to its To.";
}

function replyDestination(
  sentByUs: boolean,
  lines: { sender: string[]; replyTo: string[]; origTo: string[] },
): string[] {
  if (sentByUs) return lines.origTo;
  if (lines.replyTo.length > 0) return lines.replyTo;
  return lines.sender;
}

function replyRecipients(
  all: boolean,
  to: string[],
  lines: { origTo: string[]; origCc: string[] },
  own: ReadonlySet<string>,
): { to: string[]; cc: string[] } {
  if (!all) return { to: unique(to), cc: [] };
  return {
    to: unique([...to, ...lines.origTo]).filter((a) => !own.has(a)),
    cc: unique(lines.origCc).filter((a) => !own.has(a)),
  };
}

function replyTool(all: boolean) {
  return gmailTool({
    returns: '{"id", "thread_id"}',
    description: replyDescription(all),
    args: z.strictObject({ message_id: GmailId, from: Address, body: Body, html: Body.optional() }),
    readOnly: false,
    async prepare(mailbox, args, hiding, signal): Promise<Preparation<ThreadedArgs>> {
      const { message, hidden } = await mailbox.target(args.message_id, hiding, signal);
      if (hidden) return { deny: "not_available" };
      const denied = await checkSender(mailbox, args.from, signal);
      if (denied !== null) return denied;
      const own = await mailbox.sendAs(signal);
      const [sender, replyTo, origTo, origCc] = ["From", "Reply-To", "To", "Cc"].map((name) =>
        derived(message, name),
      );
      // A header heel can't read plainly decides where a reply goes: refuse.
      if (sender == null || replyTo == null || origTo == null || origCc == null) {
        return { deny: "address_unparseable" };
      }
      // Answering a message the mailbox sent goes back to whom it was sent,
      // as mail clients do; anything else goes to Reply-To, or else From.
      const to = replyDestination(sentByMailbox(message), { sender, replyTo, origTo });
      const everyone = replyRecipients(all, to, { origTo, origCc }, own);
      // Someone on both lines gets the message once, on To.
      const cc = everyone.cc.filter((a) => !everyone.to.includes(a));
      if (everyone.to.length === 0 && cc.length === 0) return { deny: "unsupported" };
      const prepared: ThreadedArgs = {
        from: args.from,
        to: everyone.to,
        cc,
        bcc: [],
        subject: prefixed("Re", header(message, "Subject")),
        body: args.body,
        ...(args.html !== undefined && { html: args.html }),
        ...threading(message),
      };
      return {
        args: prepared,
        action: "email.send",
        recipients: unique([...prepared.to, ...prepared.cc]),
        targets: [message.id],
      };
    },
    run: (mailbox, args, signal) => sendComposed(mailbox, args, signal),
    show: sent,
  });
}

interface ForwardArgs extends ThreadedArgs {
  /** The forwarded message's text, HTML and attachments, so the approver sees what goes out. */
  forwarded_text: string;
  forwarded_html: string | null;
  forwarded_attachments: string[];
  /** SHA-256 of the original's raw bytes when heel checked it. */
  forwarded_sha256: string;
}

const forward = gmailTool({
  returns: '{"id", "thread_id"}',
  description:
    "Forward a message, attached whole (without its Bcc), to the addresses you name, with your own note above it.",
  args: z.strictObject({
    message_id: GmailId,
    from: Address,
    to: Addresses.min(1),
    cc: Addresses.default([]),
    bcc: Addresses.default([]),
    body: Body.default(""),
    html: Body.optional(),
  }),
  readOnly: false,
  async prepare(mailbox, args, hiding, signal): Promise<Preparation<ForwardArgs>> {
    const { message, hidden } = await mailbox.target(args.message_id, hiding, signal);
    if (hidden) return { deny: "not_available" };
    const denied = await checkSender(mailbox, args.from, signal);
    if (denied !== null) return denied;
    const pinned = await pinnedContent(mailbox, message.id, signal);
    if (pinned === null) return { deny: "lookup_unavailable" };
    return {
      args: {
        ...args,
        subject: prefixed("Fwd", header(message, "Subject")),
        ...threading(message),
        forwarded_text: pinned.content.text,
        forwarded_html: pinned.content.html,
        forwarded_attachments: pinned.content.attachments,
        forwarded_sha256: pinned.sha256,
      },
      action: "email.send",
      recipients: unique([...args.to, ...args.cc, ...args.bcc]),
      targets: [message.id],
    };
  },
  async run(mailbox, args, signal) {
    const raw = await beforeSending(async () =>
      Buffer.from((await mailbox.client.getRawMessage(args.message_id, signal)).raw, "base64url"),
    );
    if (sha256(raw) !== args.forwarded_sha256) {
      throw notSent("the forwarded message changed after heel checked it");
    }
    return sendComposed(mailbox, args, signal, raw);
  },
  show: sent,
});

/**
 * What a message says (text, HTML, attachment names) and the hash of its
 * raw bytes, read so the two describe the same version: raw, then content,
 * then raw again. Null when the message changed in between.
 */
export async function pinnedContent(
  mailbox: Mailbox,
  messageId: string,
  signal: AbortSignal,
): Promise<{ content: MessageContent; sha256: string; raw: Buffer } | null> {
  const readRaw = async () =>
    Buffer.from((await mailbox.client.getRawMessage(messageId, signal)).raw, "base64url");
  const before = await readRaw();
  const content = messageContent(await mailbox.client.getMessage(messageId, "full", signal));
  const after = await readRaw();
  if (sha256(before) !== sha256(after)) return null;
  return { content, sha256: sha256(after), raw: after };
}

export const SEND_TOOLS: Record<string, GmailTool> = {
  send,
  reply: replyTool(false),
  reply_all: replyTool(true),
  forward,
};

/**
 * `all_in_thread` (I-21): passes when every recipient
 * was on a message this mailbox sent in the call's thread. A call with no
 * thread, a thread the mailbox never sent in, or no recipients fails.
 *
 * Only messages labelled SENT count, not a From in `sendAs.list`: anyone can
 * write that From on mail to you, and a draft carries it too.
 */
export async function allInThread(
  mailbox: Mailbox,
  call: Call,
  signal: AbortSignal,
): Promise<"pass" | "fail"> {
  const threadId = (call.args as { thread_id?: unknown }).thread_id;
  const recipients = call.recipients ?? [];
  if (typeof threadId !== "string" || recipients.length === 0) return "fail";
  const thread = await mailbox.client.getThread(threadId, "metadata", signal);
  const allowed = new Set<string>();
  for (const message of thread.messages) {
    if (!sentByMailbox(message)) continue;
    for (const name of ["To", "Cc", "Bcc"]) {
      for (const address of parseAddressList(header(message, name) ?? "") ?? []) {
        allowed.add(address);
      }
    }
  }
  if (recipients.every((r) => allowed.has(r))) return "pass";
  return "fail";
}
