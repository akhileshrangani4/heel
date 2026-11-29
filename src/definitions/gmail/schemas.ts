import { z } from "zod";

/**
 * The shapes of Gmail's answers, parsed with zod (see `client.ts`), and the
 * filter and read options heel sends.
 */

const HeaderSchema = z.object({ name: z.string(), value: z.string() });

export interface GmailPart {
  mimeType: string;
  filename?: string | undefined;
  headers?: { name: string; value: string }[] | undefined;
  body?:
    | { size?: number | undefined; data?: string | undefined; attachmentId?: string | undefined }
    | undefined;
  parts?: GmailPart[] | undefined;
}

const PartSchema: z.ZodType<GmailPart> = z.lazy(() =>
  z.object({
    mimeType: z.string(),
    filename: z.string().optional(),
    headers: z.array(HeaderSchema).optional(),
    body: z
      .object({
        size: z.number().optional(),
        data: z.string().optional(),
        attachmentId: z.string().optional(),
      })
      .optional(),
    parts: z.array(PartSchema).optional(),
  }),
);

export const MessageSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  labelIds: z.array(z.string()).default([]),
  snippet: z.string().default(""),
  internalDate: z.string().optional(),
  payload: PartSchema,
});
export type GmailMessage = z.output<typeof MessageSchema>;

export const ListSchema = z.object({
  messages: z.array(z.object({ id: z.string(), threadId: z.string() })).default([]),
  nextPageToken: z.string().optional(),
});

export const ThreadSchema = z.object({
  id: z.string(),
  messages: z.array(MessageSchema).default([]),
});
export type GmailThread = z.output<typeof ThreadSchema>;

export const LabelsSchema = z.object({
  labels: z
    .array(z.object({ id: z.string(), name: z.string(), type: z.string().optional() }))
    .default([]),
});
export type GmailLabel = z.output<typeof LabelsSchema>["labels"][number];

export const RawMessageSchema = z.object({ id: z.string(), threadId: z.string(), raw: z.string() });
export type GmailRawMessage = z.output<typeof RawMessageSchema>;

export const DraftSchema = z.object({ id: z.string(), message: RawMessageSchema });
export type GmailDraft = z.output<typeof DraftSchema>;

export const SentSchema = z.object({ id: z.string(), threadId: z.string() });
export const DraftRefSchema = z.object({
  id: z.string(),
  message: z.object({ id: z.string(), threadId: z.string() }),
});

export const SendAsSchema = z.object({
  sendAs: z
    .array(
      z.object({
        sendAsEmail: z.string(),
        isPrimary: z.boolean().optional(),
        verificationStatus: z.string().optional(),
      }),
    )
    .default([]),
});

export const FilterSchema = z.object({
  id: z.string(),
  criteria: z.record(z.string(), z.unknown()).default({}),
  action: z.record(z.string(), z.unknown()).default({}),
});
export type GmailFilter = z.output<typeof FilterSchema>;
export const FiltersSchema = z.object({ filter: z.array(FilterSchema).default([]) });

/** What a Gmail filter matches (`users.settings.filters`, `criteria`). */
export interface FilterCriteria {
  from?: string;
  to?: string;
  subject?: string;
  query?: string;
  hasAttachment?: boolean;
}

/** What a Gmail filter does to matching mail (`action`). */
export interface FilterAction {
  addLabelIds?: string[];
  removeLabelIds?: string[];
  forward?: string;
}

/**
 * How much of a message to read. `metadata` gives headers and labels only;
 * `full` adds the body, which only `looks_like` and the message tools need.
 */
export type MessageFormat = "metadata" | "full";

/** The headers heel reads in `metadata` format. */
export const METADATA_HEADERS = [
  "From",
  "To",
  "Cc",
  "Bcc",
  "Subject",
  "Date",
  "Reply-To",
  "Message-ID",
  "References",
] as const;
