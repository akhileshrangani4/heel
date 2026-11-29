import { MAILBOX } from "../../helpers/fake-graph.ts";
import type { FakeGraphMessage } from "../../helpers/fake-graph-mailbox.ts";
import { outlookPipeline } from "../../helpers/outlook-pipeline.ts";

/** The rules and mailbox the Outlook tests share. */

export const ALL = `rules:
  - match: { kind: read }
    then: allow
  - match: { action: email.send }
    then: allow
  - match: { action: email.draft }
    then: allow
  - match: { action: email.remove }
    then: allow
  - match: { action: email.label }
    then: allow
`;

const MAIL: FakeGraphMessage[] = [
  {
    id: "o1",
    conversationId: "c1",
    folder: "sentitems",
    from: MAILBOX,
    to: ["bob@company.com"],
    cc: ["carol@company.com"],
    subject: "Plan",
    internetMessageId: "<o1@company.com>",
    text: "Here's the plan",
    received: "2026-11-17T08:00:00Z",
  },
  {
    id: "o2",
    conversationId: "c1",
    folder: "inbox",
    from: "bob@company.com",
    to: [MAILBOX],
    cc: ["carol@company.com", "dave@vendor.com"],
    replyTo: ["bob-replies@company.com"],
    subject: "Re: Plan",
    internetMessageId: "<o2@company.com>",
    text: "Looks good",
    received: "2026-11-17T09:00:00Z",
  },
  {
    id: "o3",
    conversationId: "c2",
    folder: "inbox",
    from: "sarah@example.com",
    to: [MAILBOX],
    subject: "Family dinner",
    categories: ["Family"],
    text: "Sunday?",
  },
];

export function setUp(owner = ALL, org?: string) {
  const h = outlookPipeline({ owner, ...(org === undefined ? {} : { org }) });
  h.graph.add(...MAIL);
  return h;
}

export const FAMILY = "hide:\n  - email: { labels: { any_of: [Family] } }\n";
