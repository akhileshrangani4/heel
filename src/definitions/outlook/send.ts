import { z } from "zod";
import type { Call } from "../../core/call.ts";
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
import { NotFoundError, type Preparation } from "../tool-table.ts";
import { OutlookError } from "./graph.ts";
import { messageBody, type OutlookBody, type OutlookMailbox, plainRecipients } from "./messages.ts";
import type { OutlookMessage } from "./schemas.ts";
import { OutlookId, type OutlookTool, outlookTool } from "./tool.ts";

/**
 * Outlook's sending tools, built the same way as Gmail's (see
 * `../gmail/send.ts` for the reasoning):
 *
 * - heel derives every recipient itself and composes the MIME itself, then
 *   sends it with `sendMail`, which takes the recipients from the MIME's
 *   headers. Graph's own reply and forward endpoints
 *   fill recipients in ways its docs don't pin down, so heel doesn't use
 *   them.
 * - `composeRaw` reads the headers back and refuses to send if they differ
 *   from the checked lists.
 * - A forwarded original or a draft is shown to the approver as text and
 *   pinned by the SHA-256 of its MIME; `run` reads it again and refuses to
 *   send if it changed.
 * - `from` must be the mailbox's own address.
 * - Only messages in Sent Items count as the mailbox's own.
 *
 * The draft tools are in `drafts.ts`.
 */

export const sent = async (_mailbox: OutlookMailbox, result: unknown) => result;

export function checkSender(
  mailbox: OutlookMailbox,
  from: string,
): { deny: "sender_not_allowed" } | null {
  if (from === mailbox.address) return null;
  return { deny: "sender_not_allowed" };
}

/** Reads `run` makes before sending fail as "not sent", never as "outcome unknown". */
export async function beforeSending<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof NotFoundError) throw notSent("the message is gone", 404);
    if (error instanceof OutlookError) throw notSent("Outlook couldn't be read", 502);
    throw error;
  }
}

function threading(original: OutlookMessage): {
  message_id: string;
  thread_id: string;
  in_reply_to?: string;
  references: string[];
} {
  const base = { message_id: original.id, thread_id: original.conversationId };
  const id = original.internetMessageId?.trim() ?? null;
  if (id === null || !MESSAGE_ID.test(id)) return { ...base, references: [] };
  return { ...base, in_reply_to: id, references: [id] };
}

async function sendComposed(
  mailbox: OutlookMailbox,
  args: ComposedArgs & Partial<ThreadedArgs>,
  signal: AbortSignal,
  forwarded?: Buffer,
): Promise<{ sent: true }> {
  const raw = await composeOrRefuse(args, forwarded);
  // sendMail takes base64 of the MIME bytes; composeRaw gives base64url.
  await mailbox.client.sendMime(Buffer.from(raw, "base64url").toString("base64"), signal);
  return { sent: true };
}

function readableText(body: OutlookBody): string {
  if (body.unreadable === undefined) return body.body;
  return `[heel couldn't read this body: ${body.unreadable}]`;
}

/**
 * A message's readable text and the hash of its MIME, read so the two
 * describe the same version: MIME, then text, then MIME again. Null when it
 * changed in between.
 */
export async function pinnedText(mailbox: OutlookMailbox, id: string, signal: AbortSignal) {
  const before = await mailbox.client.getMime(id, signal);
  const body = messageBody(await mailbox.client.getMessage(id, signal));
  const after = await mailbox.client.getMime(id, signal);
  if (sha256(before) !== sha256(after)) return null;
  return { text: readableText(body), sha256: sha256(after), mime: after };
}

const send = outlookTool({
  returns: '{"sent"}',
  description: "Send a new message from this mailbox's address. Recipients are plain addresses.",
  args: z.strictObject(Composed),
  readOnly: false,
  async prepare(mailbox, args): Promise<Preparation<ComposedArgs>> {
    const denied = checkSender(mailbox, args.from);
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

function replyDescription(all: boolean): string {
  if (all) {
    return "Reply to everyone on a message: its sender (or Reply-To) and its To and Cc, minus this mailbox.";
  }
  return "Reply to a message's sender, or its Reply-To when set. Replying to your own sent message goes to its To.";
}

function senderOf(message: OutlookMessage): OutlookMessage["toRecipients"] {
  const from = message.from;
  if (from) return [from];
  return [];
}

function replyRecipients(
  ownMessage: boolean,
  lists: { origTo: string[]; replyTo: string[]; sender: string[] },
): string[] {
  if (ownMessage) return lists.origTo;
  if (lists.replyTo.length > 0) return lists.replyTo;
  return lists.sender;
}

function replyAudience(
  all: boolean,
  lists: { to: string[]; origTo: string[]; origCc: string[] },
  mine: string,
): { to: string[]; cc: string[] } {
  const others = (list: string[]) => unique(list).filter((a) => a !== mine);
  if (all) return { to: others([...lists.to, ...lists.origTo]), cc: others(lists.origCc) };
  return { to: others(lists.to), cc: [] };
}

function replyTool(all: boolean) {
  return outlookTool({
    returns: '{"sent"}',
    description: replyDescription(all),
    args: z.strictObject({
      message_id: OutlookId,
      from: Address,
      body: Body,
      html: Body.optional(),
    }),
    readOnly: false,
    async prepare(mailbox, args, hiding, signal): Promise<Preparation<ThreadedArgs>> {
      const { message, hidden } = await mailbox.target(args.message_id, hiding, signal);
      if (hidden) return { deny: "not_available" };
      const denied = checkSender(mailbox, args.from);
      if (denied !== null) return denied;
      const sender = plainRecipients(senderOf(message));
      const replyTo = plainRecipients(message.replyTo);
      const origTo = plainRecipients(message.toRecipients);
      const origCc = plainRecipients(message.ccRecipients);
      if (sender === null || replyTo === null || origTo === null || origCc === null) {
        return { deny: "address_unparseable" };
      }
      const ownMessage = await mailbox.sentByMailbox(message, signal);
      const to = replyRecipients(ownMessage, { origTo, replyTo, sender });
      const everyone = replyAudience(all, { to, origTo, origCc }, mailbox.address);
      const cc = everyone.cc.filter((a) => !everyone.to.includes(a));
      if (everyone.to.length === 0 && cc.length === 0) return { deny: "unsupported" };
      const prepared: ThreadedArgs = {
        from: args.from,
        to: everyone.to,
        cc,
        bcc: [],
        subject: prefixed("Re", message.subject),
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
  forwarded_text: string;
  forwarded_sha256: string;
}

const forward = outlookTool({
  returns: '{"sent"}',
  description:
    "Forward a message, attached whole (without its Bcc), to the addresses you name, with your own note above it.",
  args: z.strictObject({
    message_id: OutlookId,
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
    const denied = checkSender(mailbox, args.from);
    if (denied !== null) return denied;
    const pinned = await pinnedText(mailbox, message.id, signal);
    if (pinned === null) return { deny: "lookup_unavailable" };
    return {
      args: {
        ...args,
        subject: prefixed("Fwd", message.subject),
        ...threading(message),
        forwarded_text: pinned.text,
        forwarded_sha256: pinned.sha256,
      },
      action: "email.send",
      recipients: unique([...args.to, ...args.cc, ...args.bcc]),
      targets: [message.id],
    };
  },
  async run(mailbox, args, signal) {
    const mime = await beforeSending(() => mailbox.client.getMime(args.message_id, signal));
    if (sha256(mime) !== args.forwarded_sha256) {
      throw notSent("the forwarded message changed after heel checked it");
    }
    return sendComposed(mailbox, args, signal, mime);
  },
  show: sent,
});

export const SEND_TOOLS: Record<string, OutlookTool> = {
  send,
  reply: replyTool(false),
  reply_all: replyTool(true),
  forward,
};

/**
 * `all_in_thread` (I-21) for Outlook: every recipient
 * must be on a message of the call's conversation that sits in Sent Items.
 * A call with no conversation or no recipients fails.
 */
export async function allInThread(
  mailbox: OutlookMailbox,
  call: Call,
  signal: AbortSignal,
): Promise<"pass" | "fail"> {
  const conversationId = (call.args as { thread_id?: unknown }).thread_id;
  const wanted = call.recipients ?? [];
  if (typeof conversationId !== "string" || conversationId === "" || wanted.length === 0) {
    return "fail";
  }
  const sentMessages = await mailbox.client.listConversation(conversationId, "sentitems", signal);
  const allowed = new Set<string>();
  for (const message of sentMessages) {
    if (message.isDraft) continue;
    for (const list of [message.toRecipients, message.ccRecipients, message.bccRecipients]) {
      for (const address of plainRecipients(list) ?? []) allowed.add(address);
    }
  }
  if (wanted.every((r) => allowed.has(r))) return "pass";
  return "fail";
}
