import { type DayCount, type HomeProps, homePage } from "../home.ts";
import { type WaitingItem, type WaitingSummary, waitingTotal } from "../home-waiting.ts";
import { NOW, PENDING_ROWS } from "./fixtures.ts";

import {
  ago,
  DAY,
  IPHONE_LANDSCAPE,
  IPHONE_PORTRAIT,
  LONG_AGENT_NAME,
  pageStory,
  type Story,
} from "./story.ts";

const midnight = (daysBack: number) => {
  const d = new Date(NOW.getTime() - daysBack * DAY);
  d.setUTCHours(0, 0, 0, 0);
  return d;
};
const week = (calls: readonly number[]): DayCount[] =>
  calls.map((n, i) => ({
    day: midnight(calls.length - 1 - i),
    calls: n,
    allowed: Math.round(n * 0.7),
    denied: Math.round(n * 0.1),
    asked: n - Math.round(n * 0.7) - Math.round(n * 0.1),
  }));

const NO_WAITING = { calls: 0, requests: 0, proposals: 0, recoveries: 0 } as const;

/** The waiting calls, as Home lists them. */
const CALL_ITEMS: WaitingItem[] = PENDING_ROWS.map((row) => ({
  kind: "call",
  href: row.href,
  at: row.createdAt,
  expiresAt: row.expiresAt,
  headline: row.headline,
  service: { action: row.action, tool: row.tool, account: row.account },
}));

const CONNECTION_ITEM: WaitingItem = {
  kind: "connection",
  href: "/requests/req_Gh7kT2",
  at: ago(3 * 60_000),
  expiresAt: new Date(NOW.getTime() + 23 * 3_600_000),
  agent: "claude-code-heel",
  service: "GitHub",
  provider: "github",
};

const RULES_ITEM: WaitingItem = {
  kind: "rules",
  href: "/proposals/prp_R2x9",
  at: ago(25 * 60_000),
  expiresAt: new Date(NOW.getTime() + 6 * DAY),
  agent: "inbox-bot",
  changes: 2,
};

const RECOVERY_ITEM: WaitingItem = {
  kind: "recovery",
  href: "/approvals",
  at: ago(2 * 3_600_000),
  expiresAt: null,
  user: "alice",
};

const HOME_BASE: HomeProps = {
  now: NOW,
  waiting: { counts: NO_WAITING, items: [] },
  agents: { total: 3, active: 2, expiring: 0 },
  connections: { total: 4, needs: { signIn: 0, reconnect: 0 } },
  rules: { loaded: true, count: 12, stopped: 2 },
  setup: { passkey: true, notifications: true, account: true, agent: true },
  days: week([4, 9, 3, 12, 7, 15, 6]),
  recent: [
    {
      at: ago(4 * 60_000),
      agent: "inbox-bot",
      kind: "allow",
      action: "email.label",
      tool: "gmail_label",
      account: "gmail-work",
    },
    {
      at: ago(12 * 60_000),
      agent: "inbox-bot",
      kind: "ask",
      action: "email.send",
      tool: "gmail_send",
      account: "gmail-work",
    },
    {
      at: ago(40 * 60_000),
      agent: "ci-bot",
      kind: "deny",
      action: "github.merge",
      tool: "merge_pull_request",
      account: "github",
    },
    {
      at: ago(2 * 3_600_000),
      agent: "inbox-bot",
      kind: "approved",
      action: "email.send",
      tool: "gmail_send",
      account: "gmail-work",
    },
    {
      at: ago(5 * 3_600_000),
      agent: "cal-bot",
      kind: "would_deny",
      action: "calendar.delete",
      tool: "delete_event",
      account: "calendar",
    },
  ],
};

/** Home with things waiting: the list, the tile, and the count in the menu and title. */
const waitingHome = (
  state: string,
  label: string,
  counts: WaitingSummary,
  items: readonly WaitingItem[],
  extra: Partial<HomeProps> = {},
): Story => ({
  ...pageStory("home", state, label, "Home", "home", () =>
    homePage({ ...HOME_BASE, ...extra, waiting: { counts, items } }),
  ),
  waiting: waitingTotal(counts),
});

export const HOME_STORIES: readonly Story[] = [
  pageStory("home", "fresh", "Fresh install: 1 of 4 set up, no calls yet", "Home", "home", () =>
    homePage({
      ...HOME_BASE,
      agents: { total: 0, active: 0, expiring: 0 },
      connections: { total: 0, needs: { signIn: 0, reconnect: 0 } },
      rules: { loaded: true, count: 0, stopped: 0 },
      setup: { passkey: true, notifications: false, account: false, agent: false },
      days: week([0, 0, 0, 0, 0, 0, 0]),
      recent: [],
    }),
  ),
  pageStory("home", "busy", "All set up, a week of calls", "Home", "home", () =>
    homePage(HOME_BASE),
  ),
  {
    ...pageStory(
      "home",
      "installed-phone",
      "The installed app on a phone with a home indicator (insets 47 top, 34 bottom)",
      "Home",
      "home",
      () => homePage(HOME_BASE),
    ),
    safeArea: IPHONE_PORTRAIT,
  },
  {
    ...pageStory(
      "home",
      "installed-landscape",
      "The installed app in landscape, notch at the side (insets 47 left and right, 21 bottom)",
      "Home",
      "home",
      () => homePage(HOME_BASE),
    ),
    safeArea: IPHONE_LANDSCAPE,
  },
  waitingHome(
    "calls-waiting",
    "Three calls waiting, one about to expire",
    { ...NO_WAITING, calls: 3 },
    CALL_ITEMS,
  ),
  waitingHome(
    "connection-only",
    "Only a connection request waits (it used to raise no count)",
    { ...NO_WAITING, requests: 1 },
    [CONNECTION_ITEM],
  ),
  waitingHome(
    "all-waiting",
    "Calls, a connection request, a rule change and a recovery link: more than Home lists",
    { calls: 3, requests: 1, proposals: 1, recoveries: 1 },
    [...CALL_ITEMS, CONNECTION_ITEM, RULES_ITEM, RECOVERY_ITEM],
  ),
  waitingHome(
    "needs-you",
    "Waiting requests, an expiring token, a sign-in, rules didn't load",
    { ...NO_WAITING, calls: 3 },
    CALL_ITEMS,
    {
      agents: { total: 3, active: 2, expiring: 1 },
      connections: { total: 4, needs: { signIn: 1, reconnect: 0 } },
      rules: { loaded: false, count: 12, stopped: 0 },
    },
  ),

  // Long values: names shortened in the middle, full value in the title.
  waitingHome(
    "long-values",
    "A long agent name, a long service name and a long alias",
    { ...NO_WAITING, calls: 1, requests: 1 },
    [
      {
        ...(CALL_ITEMS[0] as WaitingItem & { kind: "call" }),
        headline: {
          ...(CALL_ITEMS[0] as WaitingItem & { kind: "call" }).headline,
          agent: LONG_AGENT_NAME,
        },
      },
      {
        ...CONNECTION_ITEM,
        agent: LONG_AGENT_NAME,
        service: "the MCP server at notes-and-tasks.internal.example.com",
      },
    ],
  ),
];
