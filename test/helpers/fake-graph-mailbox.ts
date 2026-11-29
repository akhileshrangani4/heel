/** What the fake Graph mailbox holds: its messages and its folders. */

export interface FakeGraphMessage {
  id: string;
  conversationId: string;
  folder: string;
  from?: string;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  replyTo?: string[];
  subject?: string;
  text?: string;
  categories?: string[];
  isDraft?: boolean;
  internetMessageId?: string;
  hasAttachments?: boolean;
  received?: string;
  /** Exact MIME for `$value`, in place of the generated one. */
  mime?: string;
}

/** A message heel sent through sendMail, decoded. */
export interface GraphSent {
  raw: string;
  headers: Record<string, string>;
}

export const FOLDERS: Record<
  string,
  { id: string; name: string; parent: string; hidden?: boolean }
> = {
  msgfolderroot: { id: "fld-root", name: "Top of Information Store", parent: "" },
  inbox: { id: "fld-inbox", name: "Inbox", parent: "fld-root" },
  sentitems: { id: "fld-sent", name: "Sent Items", parent: "fld-root" },
  deleteditems: { id: "fld-deleted", name: "Deleted Items", parent: "fld-root" },
  junkemail: { id: "fld-junk", name: "Junk Email", parent: "fld-root" },
  archive: { id: "fld-archive", name: "Archive", parent: "fld-root" },
  drafts: { id: "fld-drafts", name: "Drafts", parent: "fld-root" },
  outbox: { id: "fld-outbox", name: "Outbox", parent: "fld-root" },
  recoverableitemsdeletions: { id: "fld-recoverable", name: "Deletions", parent: "fld-root" },
  projects: { id: "fld-projects", name: "Projects", parent: "fld-root" },
  hr2026: { id: "fld-hr-2026", name: "2026", parent: "fld-hr" },
  hr: { id: "fld-hr", name: "HR", parent: "fld-root" },
  oldtrash: { id: "fld-old-trash", name: "Old", parent: "fld-deleted" },
  stash: { id: "fld-stash", name: "Stash", parent: "fld-root", hidden: true },
};
