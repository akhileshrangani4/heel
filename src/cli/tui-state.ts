import type { AdminResults } from "../admin/protocol.ts";

/**
 * What `heel tui` shows (`TuiData`), where the person is in it
 * (`TuiState`), and what each key does (`handleKey`). Pure, so tests can
 * check it without a terminal.
 */

export type ApprovalItem = AdminResults["approvals.list"][number];

/** A rule proposal waiting for its owner, as `proposals.list` returns it. */
export type ProposalItem = Pick<
  AdminResults["proposals.list"][number],
  "id" | "agent" | "owner" | "rules" | "summary" | "reason" | "createdAt" | "expiresAt" | "url"
>;

/**
 * Pure: proposals join the Requests list as waiting items, newest first
 * with the rest. Enter opens the proposal's page, where the owner adds it
 * with a passkey, just as for a request.
 */
export function withProposals(
  approvals: readonly ApprovalItem[],
  proposals: readonly ProposalItem[],
): ApprovalItem[] {
  const asItems = proposals.map(
    (p): ApprovalItem => ({
      id: p.id,
      agent: p.agent,
      account: `${p.owner}'s rules`,
      status: "pending",
      summary: p.summary,
      reason: p.reason,
      createdAt: p.createdAt,
      expiresAt: p.expiresAt,
      url: p.url,
    }),
  );
  return [...approvals, ...asItems].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export type ActivityItem = AdminResults["activity.list"][number];

export type AgentItem = Pick<
  AdminResults["agent.list"][number],
  "id" | "name" | "owner" | "revokedAt" | "tokenExpiresAt" | "hasToken"
>;

export type AccountItem = Pick<
  AdminResults["account.list"][number],
  "alias" | "provider" | "owner" | "status"
> &
  Partial<Pick<AdminResults["account.list"][number], "outsideSandbox">>;

export type PauseItem = Pick<AdminResults["pause.list"][number], "scope" | "targetName">;

export interface TuiData {
  version: string | null;
  approvals: readonly ApprovalItem[];
  activity: readonly ActivityItem[];
  agents: readonly AgentItem[];
  accounts: readonly AccountItem[];
  pauses: readonly PauseItem[];
  /** Why the last refresh failed (heel stopped, say); the view keeps what it had. */
  error: string | null;
}

export const TABS = ["requests", "activity", "agents", "accounts"] as const;
export type Tab = (typeof TABS)[number];

export interface TuiState {
  tab: Tab;
  selected: number;
  /** Waiting for y/n before pausing this agent. */
  confirmPause: string | null;
  message: string | null;
}

export type TuiEffect =
  | { kind: "open"; url: string }
  | { kind: "pause"; agent: string }
  | { kind: "quit" };

export const INITIAL_STATE: TuiState = {
  tab: "requests",
  selected: 0,
  confirmPause: null,
  message: null,
};

/** How many rows the current tab has, for moving the selection. */
export function rowCount(data: TuiData, tab: Tab): number {
  switch (tab) {
    case "requests":
      return data.approvals.length;
    case "activity":
      return data.activity.length;
    case "agents":
      return data.agents.length;
    case "accounts":
      return data.accounts.length;
  }
}

function selectedRequest(state: TuiState, data: TuiData): ApprovalItem | undefined {
  if (state.tab === "requests") return data.approvals[state.selected];
  return undefined;
}

/** The agent behind the selected row, on the tabs that have one. */
function selectedAgent(state: TuiState, data: TuiData): string | undefined {
  if (state.tab === "requests") return data.approvals[state.selected]?.agent;
  if (state.tab === "activity") {
    const names = new Map(data.agents.map((a) => [a.id, a.name]));
    return names.get(data.activity[state.selected]?.agentId ?? "");
  }
  if (state.tab === "agents") return data.agents[state.selected]?.name;
  return undefined;
}

/** Pure: what a key does. `key` is the name readline gives (up, down, return, or the character). */
export function handleKey(
  state: TuiState,
  key: string,
  data: TuiData,
): { state: TuiState; effect: TuiEffect | null } {
  if (state.confirmPause !== null) {
    const agent = state.confirmPause;
    if (key === "y") {
      return { state: { ...state, confirmPause: null }, effect: { kind: "pause", agent } };
    }
    return { state: { ...state, confirmPause: null, message: "Not paused." }, effect: null };
  }
  const cleared = { ...state, message: null };
  const count = rowCount(data, state.tab);
  switch (key) {
    case "q":
    case "escape":
      return { state: cleared, effect: { kind: "quit" } };
    case "up":
    case "k":
      return { state: { ...cleared, selected: Math.max(0, state.selected - 1) }, effect: null };
    case "down":
    case "j":
      return {
        state: { ...cleared, selected: Math.min(Math.max(0, count - 1), state.selected + 1) },
        effect: null,
      };
    case "tab":
    case "right": {
      const next = TABS[(TABS.indexOf(state.tab) + 1) % TABS.length] ?? "requests";
      return { state: { ...cleared, tab: next, selected: 0 }, effect: null };
    }
    case "left": {
      const prev = TABS[(TABS.indexOf(state.tab) + TABS.length - 1) % TABS.length] ?? "requests";
      return { state: { ...cleared, tab: prev, selected: 0 }, effect: null };
    }
    case "1":
    case "2":
    case "3":
    case "4":
      return {
        state: { ...cleared, tab: TABS[Number(key) - 1] ?? "requests", selected: 0 },
        effect: null,
      };
    case "return":
    case "o": {
      const request = selectedRequest(state, data);
      if (request === undefined) return { state: cleared, effect: null };
      return {
        state: { ...cleared, message: `Opening ${request.url}` },
        effect: { kind: "open", url: request.url },
      };
    }
    case "p": {
      const agent = selectedAgent(state, data);
      if (agent === undefined) return { state: cleared, effect: null };
      return { state: { ...cleared, confirmPause: agent }, effect: null };
    }
    default:
      return { state, effect: null };
  }
}
