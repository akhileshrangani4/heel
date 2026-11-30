import type { AgentActivity } from "../../../store/activity.ts";
import { type GrantView, grantsPage } from "../grants-page.ts";
import { agentsPage } from "../manage-agents.ts";
import { renameConfirmPage, renameRefusedPage } from "../rename-agent.ts";
import { AGENT_NAMES } from "./activity-stories.ts";
import { NOW } from "./fixtures.ts";

import { ago, DAY, form, pageStory, type Story } from "./story.ts";

const agentActivity = (
  agentId: string,
  name: string,
  over: Partial<AgentActivity> = {},
): AgentActivity => ({
  agentId,
  name,
  owner: "dana",
  ownerId: "usr_dana",
  revoked: false,
  lastCallAt: ago(12 * 60_000),
  calls: 42,
  allowed: 33,
  denied: 4,
  asked: 5,
  wouldHaveStopped: 0,
  accounts: ["gmail-work"],
  ...over,
});

const AGENTS: AgentActivity[] = [
  agentActivity("agt_inbox", "inbox-bot"),
  agentActivity("agt_ci", "ci-bot", {
    calls: 7,
    allowed: 5,
    denied: 2,
    asked: 0,
    accounts: ["github"],
  }),
  agentActivity("agt_cal", "cal-bot", {
    calls: 3,
    allowed: 1,
    denied: 0,
    asked: 0,
    wouldHaveStopped: 2,
    accounts: ["calendar"],
  }),
  agentActivity("agt_old", "old-scraper", {
    revoked: true,
    lastCallAt: ago(30 * DAY),
    calls: 0,
    allowed: 0,
    denied: 0,
    asked: 0,
    accounts: [],
  }),
];

const agents = (
  state: string,
  label: string,
  list: readonly AgentActivity[],
  extra: Partial<Parameters<typeof agentsPage>[0]> = {},
) =>
  pageStory("agents", state, label, "Agents", "agents", () =>
    agentsPage({
      agents: list,
      sinceHours: 24,
      now: NOW,
      manage: {
        csrfToken: "preview",
        viewerId: "usr_dana",
        admin: true,
        workRoots: new Map([["agt_inbox", ["/home/dana/projects/inbox"]]]),
        naming: new Map([["agt_inbox", 1]]),
        done: null,
      },
      tokens: new Map<string, Date | "never" | null>([
        ["agt_inbox", new Date(NOW.getTime() + 60 * DAY)],
        ["agt_ci", new Date(NOW.getTime() + 5 * DAY)],
        ["agt_cal", "never"],
        ["agt_old", null],
      ]),
      ...extra,
    }),
  );

const grant = (
  id: string,
  agent: string,
  task: string,
  state: GrantView["state"],
  hours: number,
  createdBy = "dana",
): GrantView => ({
  id,
  agent,
  task,
  match: "email.send to vendor.com",
  createdBy,
  createdAt: ago(2 * 3_600_000),
  expiresAt: new Date(NOW.getTime() + hours * 3_600_000),
  state,
});

const grants = (
  state: string,
  label: string,
  list: readonly GrantView[],
  outcome: Parameters<typeof grantsPage>[0]["outcome"] = { kind: "none" },
) =>
  pageStory("grants", state, label, "Grants", "grants", () =>
    grantsPage({
      grants: list,
      agents: AGENT_NAMES,
      outcome,
      revoke: form("/grants/revoke"),
      now: NOW,
    }),
  );

export const AGENT_STORIES: readonly Story[] = [
  agents("busy", "Agents incl. a revoked one and an expiring token", AGENTS),
  agents("scripts", "Background scripts running and waiting", AGENTS, {
    scripts: [
      {
        id: "scr_1",
        agentName: "inbox-bot",
        status: "running",
        approvalId: null,
        calls: 14,
        startedAt: ago(6 * 60_000),
        stop: form("/agents/scripts/scr_1/stop"),
      },
      {
        id: "scr_2",
        agentName: "ci-bot",
        status: "parked",
        approvalId: "apr_Org9fT3kLw2",
        calls: 3,
        startedAt: ago(20 * 60_000),
        stop: form("/agents/scripts/scr_2/stop"),
      },
    ],
  }),
  agents("empty", "No agents yet", []),
  pageStory(
    "agents",
    "rename-confirm",
    "Rename to a name rules use",
    "Rename agent",
    "agents",
    () =>
      renameConfirmPage({
        from: "claude-code-heel",
        to: "mbp16",
        warning:
          "1 rule names claude-code-heel and will stop applying. 2 rules name mbp16 and will start applying.",
        csrfToken: "preview",
      }),
  ),
  pageStory("agents", "rename-refused", "Rename to a taken name", "Rename agent", "agents", () =>
    renameRefusedPage(
      "claude-code-heel",
      'the name "ci-bot" is taken: another agent has it or had it',
    ),
  ),

  grants("busy", "Live, expired and revoked grants", [
    grant("grt_1", "inbox-bot", "Send the Q3 numbers to the vendor", "live", 20),
    grant("grt_2", "ci-bot", "Merge the release PR", "expired", -2, "sam"),
    grant("grt_3", "inbox-bot", "Archive old newsletters", "revoked", 5, "someone no longer here"),
  ]),
  grants(
    "granted",
    "Just granted",
    [grant("grt_1", "inbox-bot", "Send the Q3 numbers to the vendor", "live", 20)],
    { kind: "granted" },
  ),
  grants("empty", "No grants", []),
];
