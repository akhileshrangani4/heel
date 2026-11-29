import { z } from "zod";

/** The shapes of Graph's mail and calendar answers, parsed with zod (see `client.ts`). */

const RecipientSchema = z.object({
  emailAddress: z
    .object({ name: z.string().nullable().optional(), address: z.string().nullable().optional() })
    .default({}),
});
export type Recipient = z.output<typeof RecipientSchema>;

/**
 * The fields hiding needs. Graph returns them by default; a message missing
 * any (as a `$select` would cause) is marked incomplete, and hides.
 */
const FIELDS_HIDING_NEEDS = [
  "from",
  "toRecipients",
  "ccRecipients",
  "bccRecipients",
  "categories",
  "parentFolderId",
  "body",
  "hasAttachments",
  "isDraft",
] as const;

function withCompleteness(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null) return raw;
  return { ...raw, complete: FIELDS_HIDING_NEEDS.every((key) => key in raw) };
}

export const OutlookMessageSchema = z.preprocess(
  withCompleteness,
  z.object({
    id: z.string(),
    complete: z.boolean(),
    conversationId: z.string().default(""),
    subject: z.string().nullable().default(null),
    bodyPreview: z.string().default(""),
    body: z.object({ contentType: z.string(), content: z.string() }).nullable().optional(),
    from: RecipientSchema.nullable().optional(),
    toRecipients: z.array(RecipientSchema).default([]),
    ccRecipients: z.array(RecipientSchema).default([]),
    bccRecipients: z.array(RecipientSchema).default([]),
    replyTo: z.array(RecipientSchema).default([]),
    internetMessageId: z.string().nullable().optional(),
    parentFolderId: z.string().default(""),
    categories: z.array(z.string()).default([]),
    isDraft: z.boolean().default(false),
    hasAttachments: z.boolean().default(false),
    receivedDateTime: z.string().nullable().optional(),
  }),
);
export type OutlookMessage = z.output<typeof OutlookMessageSchema>;

export const MessageListSchema = z.object({
  value: z.array(OutlookMessageSchema).default([]),
  "@odata.nextLink": z.string().optional(),
});

export const FolderSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  parentFolderId: z.string().nullable().optional(),
  childFolderCount: z.number().default(0),
  isHidden: z.boolean().default(false),
});
export type OutlookFolder = z.output<typeof FolderSchema>;
export const FolderListSchema = z.object({
  value: z.array(FolderSchema).default([]),
  "@odata.nextLink": z.string().optional(),
});

const RuleSchema = z.object({
  id: z.string(),
  displayName: z.string().default(""),
  conditions: z.record(z.string(), z.unknown()).nullable().optional(),
  actions: z.record(z.string(), z.unknown()).nullable().optional(),
});
export type OutlookRule = z.output<typeof RuleSchema>;
export const RuleListSchema = z.object({ value: z.array(RuleSchema).default([]) });

export const GraphEventSchema = z.object({
  id: z.string(),
  subject: z.string().nullable().optional(),
  bodyPreview: z.string().optional(),
  start: z.object({ dateTime: z.string(), timeZone: z.string() }).optional(),
  end: z.object({ dateTime: z.string(), timeZone: z.string() }).optional(),
  location: z.object({ displayName: z.string().nullable().optional() }).optional(),
  attendees: z
    .array(
      z.object({
        emailAddress: z
          .object({
            address: z.string().nullable().optional(),
            name: z.string().nullable().optional(),
          })
          .default({}),
        type: z.string().optional(),
        status: z.object({ response: z.string().optional() }).optional(),
      }),
    )
    .default([]),
  organizer: RecipientSchema.nullable().optional(),
  isOrganizer: z.boolean().optional(),
  isCancelled: z.boolean().optional(),
  webLink: z.string().optional(),
});
export type GraphEvent = z.output<typeof GraphEventSchema>;
export const GraphEventListSchema = z.object({
  value: z.array(GraphEventSchema).default([]),
  "@odata.nextLink": z.string().optional(),
});
export const CalendarListSchema = z.object({
  value: z
    .array(
      z.object({
        id: z.string(),
        name: z.string().optional(),
        isDefaultCalendar: z.boolean().optional(),
      }),
    )
    .default([]),
});
