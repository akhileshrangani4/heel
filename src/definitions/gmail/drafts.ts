import { z } from "zod";
import {
  Composed,
  type ComposedArgs,
  composeOrRefuse,
  notSent,
  sha256,
  unique,
} from "../mail/compose.ts";
import { draftEnvelope } from "../mail/mime.ts";
import type { Mailbox } from "./mailbox.ts";
import { beforeSending, checkSender, pinnedContent, sent } from "./send.ts";
import { GmailId, type GmailTool, gmailTool, type Preparation } from "./tool.ts";

/**
 * Gmail's draft tools: create, update and delete are `email.draft`;
 * `send_draft` is `email.send`, and sends exactly the bytes heel checked
 * (see `send.ts` for how).
 */

const createDraft = gmailTool({
  returns: '{"draft_id", "message_id"}',
  description: "Save a draft. Drafts never send anything; send one later with send_draft.",
  args: z.strictObject(Composed),
  readOnly: false,
  async prepare(mailbox, args, _hiding, signal): Promise<Preparation<ComposedArgs>> {
    const denied = await checkSender(mailbox, args.from, signal);
    if (denied !== null) return denied;
    return {
      args,
      action: "email.draft",
      recipients: unique([...args.to, ...args.cc, ...args.bcc]),
    };
  },
  async run(mailbox, args, signal) {
    const raw = await composeOrRefuse(args);
    const draft = await mailbox.client.createDraft({ raw }, signal);
    return { draft_id: draft.id, message_id: draft.message.id };
  },
  show: sent,
});

/**
 * Reads a draft a call is aimed at and checks hiding on it, as for any
 * by-id call (I-42): a hidden draft is refused like a missing one.
 */
async function targetDraft(
  mailbox: Mailbox,
  draftId: string,
  hiding: Parameters<GmailTool["prepare"]>[2],
  signal: AbortSignal,
) {
  const draft = await mailbox.client.getDraft(draftId, signal);
  const { hidden } = await mailbox.target(draft.message.id, hiding, signal);
  return { draft, hidden };
}

const updateDraft = gmailTool({
  returns: '{"draft_id", "message_id"}',
  description: "Replace a draft's whole content.",
  args: z.strictObject({ draft_id: GmailId, ...Composed }),
  readOnly: false,
  async prepare(
    mailbox,
    args,
    hiding,
    signal,
  ): Promise<Preparation<ComposedArgs & { draft_id: string }>> {
    const { draft, hidden } = await targetDraft(mailbox, args.draft_id, hiding, signal);
    if (hidden) return { deny: "not_available" };
    const denied = await checkSender(mailbox, args.from, signal);
    if (denied !== null) return denied;
    return {
      args,
      action: "email.draft",
      recipients: unique([...args.to, ...args.cc, ...args.bcc]),
      targets: [draft.message.id],
    };
  },
  async run(mailbox, args, signal) {
    const raw = await composeOrRefuse(args);
    const draft = await mailbox.client.updateDraft(args.draft_id, { raw }, signal);
    return { draft_id: draft.id, message_id: draft.message.id };
  },
  show: sent,
});

const deleteDraft = gmailTool({
  returns: '{"deleted"} (the draft id)',
  description: "Delete a draft. Only ever a draft: sent and received mail can't be deleted here.",
  args: z.strictObject({ draft_id: GmailId }),
  readOnly: false,
  async prepare(mailbox, args, hiding, signal) {
    const { draft, hidden } = await targetDraft(mailbox, args.draft_id, hiding, signal);
    if (hidden) return { deny: "not_available" as const };
    return { args, action: "email.draft", targets: [draft.message.id] };
  },
  async run(mailbox, args, signal) {
    await mailbox.client.deleteDraft(args.draft_id, signal);
    return { deleted: args.draft_id };
  },
  show: sent,
});

interface SendDraftArgs {
  draft_id: string;
  /** The draft's current message; Gmail gives a draft a new one on every update. */
  draft_message_id: string;
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  /** The draft's text, HTML and attachments, so the approver sees what goes out. */
  body: string;
  html: string | null;
  attachments: string[];
  thread_id: string;
  /** SHA-256 of the draft's raw bytes when heel checked them. */
  raw_sha256: string;
}

const sendDraft = gmailTool({
  returns: '{"id", "thread_id"}',
  description:
    "Send a saved draft exactly as it is now. If the draft changes after heel checks it, nothing is sent.",
  args: z.strictObject({ draft_id: GmailId }),
  readOnly: false,
  async prepare(mailbox, args, hiding, signal): Promise<Preparation<SendDraftArgs>> {
    const { draft, hidden } = await targetDraft(mailbox, args.draft_id, hiding, signal);
    if (hidden) return { deny: "not_available" };
    const pinned = await pinnedContent(mailbox, draft.message.id, signal);
    if (pinned === null) return { deny: "lookup_unavailable" };
    const envelope = draftEnvelope(pinned.raw);
    if (envelope === null) return { deny: "address_unparseable" };
    const denied = await checkSender(mailbox, envelope.from, signal);
    if (denied !== null) return denied;
    const recipients = unique([...envelope.to, ...envelope.cc, ...envelope.bcc]);
    if (recipients.length === 0) return { deny: "unsupported" };
    return {
      args: {
        draft_id: draft.id,
        draft_message_id: draft.message.id,
        ...envelope,
        body: pinned.content.text,
        html: pinned.content.html,
        attachments: pinned.content.attachments,
        thread_id: draft.message.threadId,
        raw_sha256: pinned.sha256,
      },
      action: "email.send",
      recipients,
      targets: [draft.message.id],
    };
  },
  async run(mailbox, args, signal) {
    // The same source prepare hashed. An updated draft has a new message, so
    // the old one is gone and nothing is sent.
    const message = await beforeSending(() =>
      mailbox.client.getRawMessage(args.draft_message_id, signal),
    );
    if (sha256(Buffer.from(message.raw, "base64url")) !== args.raw_sha256) {
      throw notSent("the draft changed after heel checked it");
    }
    // The checked bytes, through messages.send: drafts.send would send
    // whatever the draft holds by then.
    const sentMessage = await mailbox.client.sendMessage(
      { raw: message.raw, threadId: args.thread_id },
      signal,
    );
    try {
      await mailbox.client.deleteDraft(args.draft_id, signal);
    } catch {
      // The message went; a draft left behind is untidy, not a failure.
    }
    return { id: sentMessage.id, thread_id: sentMessage.threadId };
  },
  show: sent,
});

export const DRAFT_TOOLS: Record<string, GmailTool> = {
  create_draft: createDraft,
  update_draft: updateDraft,
  delete_draft: deleteDraft,
  send_draft: sendDraft,
};
