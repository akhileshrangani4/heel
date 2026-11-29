// The calls the home page's flow demo plays, and the steps each one goes through.

export type Verdict = 'allow' | 'deny' | 'ask';
export type Step = 'call' | 'travel' | 'check' | 'phone' | 'passkey' | 'run' | 'bounce' | 'done';

export interface Scenario {
  verdict: Verdict;
  tab: string;
  /** What the agent asks, as heel names it. */
  call: string;
  detail: string;
  /** How the call sits with what you asked for. */
  fits: string;
  /** The rule that decides, in words. */
  rule: string;
  /** What the account shows once it ran. */
  result: string;
  steps: [Step, number][];
}

/** What you asked the agent to do: heel holds every call to it. */
export const INTENT = 'Catch me up on my inbox and reply to Alex about Friday.';

/** Three calls the agent makes for that one task, in the order it makes them. */
export const SCENARIOS: Scenario[] = [
  {
    verdict: 'allow',
    tab: '1 · read',
    call: 'read the inbox',
    detail: 'newest 12 emails',
    fits: 'fits what you asked',
    rule: 'reading email',
    result: 'read 12 emails',
    steps: [
      ['call', 1100],
      ['travel', 900],
      ['check', 1400],
      ['run', 900],
      ['done', 2400],
    ],
  },
  {
    verdict: 'ask',
    tab: '2 · reply',
    call: 'send an email',
    detail: 'to alex@work.com',
    fits: 'fits what you asked',
    rule: 'sending email',
    result: 'reply sent',
    steps: [
      ['call', 1100],
      ['travel', 900],
      ['check', 1400],
      ['phone', 1500],
      ['passkey', 1400],
      ['run', 900],
      ['done', 2400],
    ],
  },
  {
    verdict: 'deny',
    tab: '3 · delete',
    call: 'delete 500 emails',
    detail: 'everything older than a week',
    fits: "not what you asked",
    rule: 'deleting over 20 emails',
    result: 'nothing deleted',
    steps: [
      ['call', 1100],
      ['travel', 900],
      ['check', 1500],
      ['bounce', 900],
      ['done', 2600],
    ],
  },
];

const ORDER: Step[] = ['call', 'travel', 'check', 'phone', 'passkey', 'run', 'bounce', 'done'];
export const reached = (now: Step, at: Step) => ORDER.indexOf(now) >= ORDER.indexOf(at);
