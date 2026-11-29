import type { PauseNotice } from "../layout.ts";
import type { ActivePause } from "../pause-control.ts";
import type { PendingRow } from "../pending-list.ts";
import { type ServiceChoice, serviceChoices } from "../service-choices.ts";
import type { StandingRow } from "../standing-approval-list.ts";
import { type EmailPreview, emailPreviewFrom, headline } from "../summary.ts";

/**
 * Fixture props for the preview harness and the render tests. Every value is
 * invented for previews; nothing here is read from a real install.
 */

export const NOW = new Date("2026-11-13T14:00:00.000Z");

export const minutes = (n: number): Date => new Date(NOW.getTime() + n * 60_000);
export const hours = (n: number): Date => minutes(n * 60);

export const AGENT_PAUSE: PauseNotice = {
  scope: "agent",
  target: "inbox-bot",
  since: minutes(-30),
};

/** A send carries a short email, so its headline names who it goes to. */
function fixtureEmail(action: string | null): EmailPreview | null {
  if (action !== "email.send") return null;
  return emailPreviewFrom(action, {
    from: "alice@company.com",
    to: ["bob@vendor.com"],
    subject: "Q4 renewal",
    body: "Hi Bob,",
  });
}

function row(
  id: string,
  over: Partial<Omit<PendingRow, "headline">> & Pick<PendingRow, "status">,
): PendingRow {
  const base: Omit<PendingRow, "headline"> = {
    id,
    href: `/approvals/${id}`,
    origin: "owner",
    agent: "inbox-bot",
    account: "gmail-work",
    action: "email.send",
    tool: "send",
    rule: { name: "client-sends-ask", file: "rules/alice.yaml", line: 14 },
    createdAt: minutes(-12),
    expiresAt: hours(23.8),
    pausedBy: null,
    client: "claude-code",
    reason: null,
    ...over,
  };
  const email = fixtureEmail(base.action);
  return {
    ...base,
    headline: headline({
      agent: base.agent,
      action: base.action,
      tool: base.tool,
      account: base.account,
      email,
      merge: null,
    }),
  };
}

export const PENDING_ROWS: readonly PendingRow[] = [
  row("apr_7QxK2mN4pR8s", { status: "pending" }),
  row("apr_Rm4kLp0Q2wZx", {
    status: "pending",
    action: "email.remove",
    tool: "batch_modify",
    rule: { name: "bulk-removal-ask", file: "rules/alice.yaml", line: 22 },
    createdAt: minutes(-40),
    expiresAt: hours(23.3),
  }),
  row("apr_Org9fT3kLw2", {
    status: "pending",
    origin: "org",
    agent: "ci-bot",
    account: "github",
    action: "github.merge",
    tool: "pr merge",
    rule: { name: "prod-merges-ask-admin", file: "org-rules.yaml", line: 8 },
    // Close to its expiry, so the list shows when it ends.
    createdAt: hours(-23.8),
    expiresAt: minutes(8),
  }),
];

export const APPROVED_ROWS: readonly PendingRow[] = [
  row("apr_A1pp7ov3dX9k", { status: "approved", expiresAt: minutes(58) }),
  row("apr_Ex3cut3d0001", { status: "executed", expiresAt: minutes(30) }),
];

export const DENIED_ROWS: readonly PendingRow[] = [
  row("apr_D3n13dQ8r7Lm", { status: "denied", expiresAt: hours(20) }),
];

export const EXPIRED_ROWS: readonly PendingRow[] = [
  row("apr_Exp1r3dK4t2", { status: "expired", createdAt: hours(-26), expiresAt: hours(-2) }),
];

export const PAUSED_ROWS: readonly PendingRow[] = PENDING_ROWS.map((r) => {
  if (r.agent !== "inbox-bot") return r;
  return { ...r, pausedBy: AGENT_PAUSE };
});

export const ACTIVE_PAUSES: readonly ActivePause[] = [
  { scope: "agent", target: "inbox-bot", pausedBy: "alice", pausedAt: minutes(-30) },
  { scope: "account", target: "gmail-personal", pausedBy: "alice", pausedAt: hours(-3) },
];

export const PAUSE_AGENTS = ["inbox-bot", "ci-bot"] as const;
export const PAUSE_ACCOUNTS = ["gmail-work", "gmail-personal", "github"] as const;

function standing(
  id: string,
  over: Partial<StandingRow> & Pick<StandingRow, "state">,
): StandingRow {
  return {
    id,
    agent: "inbox-bot",
    account: "gmail-work",
    scope: "rule",
    rule: { name: "client-sends-ask", file: "rules/alice.yaml", line: 14 },
    covers: null,
    createdBy: "alice",
    createdAt: hours(-30),
    expiresAt: hours(24 * 6),
    revoked: null,
    paused: false,
    ...over,
  };
}

export const ACTIVE_STANDING: readonly StandingRow[] = [
  standing("sta_8Hn2Qp4Lr1", { state: "active" }),
  standing("sta_3Kd9Wm7Tz5", {
    state: "active",
    scope: "exact_call",
    covers: "email.label",
    rule: { name: "label-ask", file: "rules/alice.yaml", line: 30 },
    expiresAt: hours(5),
  }),
];

export const REVOKED_STANDING: readonly StandingRow[] = [
  standing("sta_Rv0k3d1Qa2", {
    state: "revoked",
    revoked: { by: "alice", at: minutes(-15) },
  }),
];

export const EXPIRED_STANDING: readonly StandingRow[] = [
  standing("sta_Exp1r3dZ4", { state: "expired", expiresAt: hours(-4) }),
  standing("sta_L4ps3dMn7", {
    state: "lapsed",
    rule: { name: "bulk-removal-ask", file: "rules/alice.yaml", line: 22 },
  }),
];

export const PAUSED_STANDING: readonly StandingRow[] = ACTIVE_STANDING.map((r) => ({
  ...r,
  paused: true,
}));

/** Made-up services, to show the connect dialog with more than heel has today. Preview only. */
const MORE_SERVICES = [
  "Airtable",
  "Asana",
  "Bitbucket",
  "Box",
  "Calendly",
  "ClickUp",
  "Confluence",
  "Discord",
  "Dropbox",
  "Figma",
  "GitLab",
  "Google Drive",
  "HubSpot",
  "Intercom",
  "Jira",
  "Mailchimp",
  "Microsoft Teams",
  "Monday",
  "PagerDuty",
  "Pipedrive",
  "QuickBooks",
  "Salesforce",
  "Sentry",
  "Shopify",
  "Todoist",
  "Trello",
  "Twilio",
  "Vercel",
  "Zendesk",
  "Zoom",
  "Xero",
  "Webflow",
];

/** heel's services plus made-up ones, `total` in all, in the dialog's alphabetical order. */
export function connectChoices(total: number): ServiceChoice[] {
  const real = serviceChoices();
  const fake = MORE_SERVICES.slice(0, Math.max(0, total - real.length)).map(
    (name): ServiceChoice => {
      const value = name.toLowerCase().replaceAll(" ", "-");
      return { value, name, need: "key", alias: value, help: "An API key" };
    },
  );
  return [...real, ...fake].sort((a, b) => a.name.localeCompare(b.name));
}
