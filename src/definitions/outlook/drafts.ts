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
import type { Preparation } from "../tool-table.ts";
import type { OutlookMailbox } from "./messages.ts";
import { beforeSending, checkSender, pinnedText, sent } from "./send.ts";
import { OutlookId, type OutlookTool, outlookTool } from "./tool.ts";

/**
 * Outlook's draft tools: create, update and delete are `email.draft`;
 * `send_draft` is `email.send`, and sends exactly the MIME heel checked
 * (see `send.ts` for how).
 */

const createDraft = outlookTool({
  returns: '{"draft_id"}',
  description: "Save a draft. Drafts never send anything; send one later with send_draft.",
  args: z.strictObject(Composed),
  readOnly: false,
  async prepare(mailbox, args): Promise<Preparation<ComposedArgs>> {
    const denied = checkSender(mailbox, args.from);
    if (denied !== null) return denied;
    return {
      args,
      action: "email.draft",
      recipients: unique([...args.to, ...args.cc, ...args.bcc]),
    };
  },
  async run(mailbox, args, signal) {
    const raw = await composeOrRefuse(args);
    const draft = await mailbox.client.createDraftMime(
      Buffer.from(raw, "base64url").toString("base64"),
      signal,
    );
    return { draft_id: draft.id };
  },
  show: sent,
});

/** Reads a draft a call is aimed at: refused like a missing one when hidden, or not a draft. */
async function targetDraft(
  mailbox: OutlookMailbox,
  draftId: string,
  hiding: Parameters<OutlookTool["prepare"]>[2],
  signal: AbortSignal,
) {
  const { message, hidden } = await mailbox.target(draftId, hiding, signal);
  return { draft: message, refused: hidden || !message.isDraft };
}

const recipients = (list: readonly string[]) =>
  list.map((address) => ({ emailAddress: { address } }));

function draftBody(args: { body: string; html?: string | undefined }): {
  contentType: string;
  content: string;
} {
  if (args.html === undefined) return { contentType: "text", content: args.body };
  return { contentType: "html", content: args.html };
}

const updateDraft = outlookTool({
  returns: '{"draft_id"}',
  description: "Replace a draft's addresses, subject and text.",
  args: z.strictObject({ draft_id: OutlookId, ...Composed }),
  readOnly: false,
  async prepare(
    mailbox,
    args,
    hiding,
    signal,
  ): Promise<Preparation<ComposedArgs & { draft_id: string }>> {
    const { draft, refused } = await targetDraft(mailbox, args.draft_id, hiding, signal);
    if (refused) return { deny: "not_available" };
    const denied = checkSender(mailbox, args.from);
    if (denied !== null) return denied;
    return {
      args,
      action: "email.draft",
      recipients: unique([...args.to, ...args.cc, ...args.bcc]),
      targets: [draft.id],
    };
  },
  async run(mailbox, args, signal) {
    await mailbox.client.patchMessage(
      args.draft_id,
      {
        subject: args.subject,
        body: draftBody(args),
        toRecipients: recipients(args.to),
        ccRecipients: recipients(args.cc),
        bccRecipients: recipients(args.bcc),
      },
      signal,
    );
    return { draft_id: args.draft_id };
  },
  show: sent,
});

const deleteDraft = outlookTool({
  returns: '{"deleted"} (the draft id)',
  description: "Delete a draft. Only ever a draft: other mail is refused here.",
  args: z.strictObject({ draft_id: OutlookId }),
  readOnly: false,
  async prepare(mailbox, args, hiding, signal) {
    const { draft, refused } = await targetDraft(mailbox, args.draft_id, hiding, signal);
    if (refused) return { deny: "not_available" as const };
    return { args, action: "email.draft", targets: [draft.id] };
  },
  async run(mailbox, args, signal) {
    await mailbox.client.deleteMessage(args.draft_id, signal);
    return { deleted: args.draft_id };
  },
  show: sent,
});

interface SendDraftArgs {
  draft_id: string;
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  thread_id: string;
  mime_sha256: string;
}

const sendDraft = outlookTool({
  returns: '{"sent"}',
  description:
    "Send a saved draft exactly as it is now. If the draft changes after heel checks it, nothing is sent.",
  args: z.strictObject({ draft_id: OutlookId }),
  readOnly: false,
  async prepare(mailbox, args, hiding, signal): Promise<Preparation<SendDraftArgs>> {
    const { draft, refused } = await targetDraft(mailbox, args.draft_id, hiding, signal);
    if (refused) return { deny: "not_available" };
    const pinned = await pinnedText(mailbox, draft.id, signal);
    if (pinned === null) return { deny: "lookup_unavailable" };
    const envelope = draftEnvelope(pinned.mime);
    if (envelope === null) return { deny: "address_unparseable" };
    const denied = checkSender(mailbox, envelope.from);
    if (denied !== null) return denied;
    const all = unique([...envelope.to, ...envelope.cc, ...envelope.bcc]);
    if (all.length === 0) return { deny: "unsupported" };
    return {
      args: {
        draft_id: draft.id,
        ...envelope,
        body: pinned.text,
        thread_id: draft.conversationId,
        mime_sha256: pinned.sha256,
      },
      action: "email.send",
      recipients: all,
      targets: [draft.id],
    };
  },
  async run(mailbox, args, signal) {
    const mime = await beforeSending(() => mailbox.client.getMime(args.draft_id, signal));
    if (sha256(mime) !== args.mime_sha256) throw notSent("the draft changed after heel checked it");
    // The checked bytes, through sendMail: the draft's own /send would send
    // whatever it holds by then.
    await mailbox.client.sendMime(mime.toString("base64"), signal);
    try {
      await mailbox.client.deleteMessage(args.draft_id, signal);
    } catch {
      // The message went; a draft left behind is untidy, not a failure.
    }
    return { sent: true };
  },
  show: sent,
});

export const DRAFT_TOOLS: Record<string, OutlookTool> = {
  create_draft: createDraft,
  update_draft: updateDraft,
  delete_draft: deleteDraft,
  send_draft: sendDraft,
};
