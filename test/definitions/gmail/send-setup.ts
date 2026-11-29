import type { FakeMessage } from "../../helpers/fake-gmail-mailbox.ts";
import { gmailPipeline } from "../../helpers/gmail-pipeline.ts";

/** The rules, thread and harness the Gmail sending tests share. */

export const SENDS = `rules:
  - match: { kind: read }
    then: allow
  - match: { action: email.send }
    then: allow
  - match: { action: email.draft }
    then: allow
`;

export const ALICE = "alice@company.com";

/** A thread Alice started with Bob and Carol; Dave only ever wrote in. */
export const THREAD: FakeMessage[] = [
  {
    id: "t1-a",
    threadId: "t1",
    from: `Alice <${ALICE}>`,
    to: "bob@company.com",
    cc: "carol@company.com",
    subject: "Plan",
    labelIds: ["SENT"],
    messageId: "<a@mail.company.com>",
    text: "Here's the plan",
  },
  {
    id: "t1-b",
    threadId: "t1",
    from: "Bob <bob@company.com>",
    to: ALICE,
    cc: "carol@company.com, dave@vendor.com",
    replyTo: "bob-replies@company.com",
    subject: "Re: Plan",
    messageId: "<b@mail.company.com>",
    references: "<a@mail.company.com>",
    text: "Looks good",
  },
  {
    id: "t2-a",
    threadId: "t2",
    from: "Dave <dave@vendor.com>",
    to: ALICE,
    subject: "Quote",
    messageId: "<d@vendor.com>",
    text: "Our quote",
  },
];

export function setUp(owner = SENDS) {
  const h = gmailPipeline({ owner });
  h.gmail.add(...THREAD);
  return h;
}

export const MESSAGE = {
  from: ALICE,
  to: ["Bob <Bob@Company.com>"],
  subject: "Hi",
  body: "Hello",
};
