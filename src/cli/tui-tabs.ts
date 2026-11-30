import { OUTSIDE_SANDBOX } from "../definitions/sandbox-choice.ts";
import type {
  AccountItem,
  ActivityItem,
  AgentItem,
  ApprovalItem,
  TuiData,
  TuiState,
} from "./tui-state.ts";

/** Pure: the rows each tab of `heel tui` lists (tui-view.ts draws the rest of the screen). */

export type Style = "plain" | "bold" | "dim" | "green" | "red" | "amber" | "blue" | "invert";
export type Segment = readonly [string, Style];
export type Line = readonly Segment[];

function ago(iso: string, now: Date): string {
  const minutes = Math.round((now.getTime() - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

function until(iso: string, now: Date): string {
  const minutes = Math.round((new Date(iso).getTime() - now.getTime()) / 60_000);
  if (minutes <= 0) return "expired";
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `in ${hours} h`;
  return `in ${Math.round(hours / 24)} d`;
}

const STATUS_STYLE: Record<string, Style> = {
  pending: "amber",
  approved: "green",
  executed: "green",
  denied: "red",
  expired: "dim",
};

const KIND_STYLE: Record<string, Style> = {
  allow: "green",
  executed: "green",
  approved: "green",
  deny: "red",
  approval_denied: "red",
  ask: "amber",
  paused: "blue",
  would_deny: "amber",
  would_ask: "amber",
};

function pad(text: string, width: number): string {
  const chars = [...text];
  if (chars.length >= width) return `${chars.slice(0, width - 1).join("")} `;
  return text.padEnd(width);
}

function expiry(approval: ApprovalItem, now: Date): string {
  if (approval.status === "pending") return ` · expires ${until(approval.expiresAt, now)}`;
  return "";
}

function watchMark(row: ActivityItem): string {
  if (row.mode === null) return "";
  return " (watch)";
}

type AgentState = "revoked" | "paused" | "active";

const AGENT_STATE_STYLE: Record<AgentState, Style> = {
  revoked: "dim",
  paused: "blue",
  active: "green",
};

function agentState(agent: AgentItem, data: TuiData): AgentState {
  if (agent.revokedAt !== null) return "revoked";
  if (data.pauses.some((p) => p.scope === "agent" && p.targetName === agent.name)) return "paused";
  return "active";
}

function stateCell(agent: AgentItem, data: TuiData): Segment {
  const state = agentState(agent, data);
  return [pad(state, 10), AGENT_STATE_STYLE[state]];
}

function tokenText(agent: AgentItem, now: Date): string {
  if (agent.revokedAt !== null || !agent.hasToken) return "";
  if (agent.tokenExpiresAt === null) return "token never expires";
  return `token expires ${until(agent.tokenExpiresAt, now)}`;
}

/** An account its owner connected with `--no-sandbox` says so in the list (ADR 0011). */
export function outsideSandbox(account: AccountItem): Segment[] {
  if (account.outsideSandbox !== true) return [];
  return [[`  ${OUTSIDE_SANDBOX}`, "amber"]];
}

function accountStatus(account: AccountItem): Segment {
  if (account.status === "active") return ["ready", "green"];
  return [account.status.replaceAll("_", " "), "amber"];
}

/** Pure: the selected tab's rows, scrolled to keep the selection in view. */
export function tabBody(data: TuiData, state: TuiState, now: Date, height: number): Line[] {
  const mark = (i: number): Segment => {
    if (i === state.selected) return [" › ", "bold"];
    return ["   ", "bold"];
  };
  const emphasis = (i: number): Style => {
    if (i === state.selected) return "bold";
    return "plain";
  };
  switch (state.tab) {
    case "requests": {
      if (data.approvals.length === 0) {
        return [[["   Nothing is waiting. New requests appear here as they come in.", "dim"]]];
      }
      const lines: Line[] = [];
      data.approvals.forEach((a, i) => {
        lines.push([
          mark(i),
          [pad(a.status.toUpperCase(), 10), STATUS_STYLE[a.status] ?? "plain"],
          [a.summary, emphasis(i)],
        ]);
        lines.push([
          ["             ", "plain"],
          [`${a.agent} · ${a.account} · ${ago(a.createdAt, now)}${expiry(a, now)}`, "dim"],
        ]);
        if (a.reason !== null)
          lines.push([
            ["             ", "plain"],
            [`“${a.reason}”`, "dim"],
          ]);
      });
      return scrolled(lines, state.selected * 2, height);
    }
    case "activity": {
      if (data.activity.length === 0) return [[["   No calls yet.", "dim"]]];
      const names = new Map(data.agents.map((a) => [a.id, a.name]));
      const lines = data.activity.map(
        (r, i): Line => [
          mark(i),
          [`${r.at.slice(11, 19)}  `, "dim"],
          [pad(r.kind.replaceAll("_", " ") + watchMark(r), 18), KIND_STYLE[r.kind] ?? "plain"],
          [pad(names.get(r.agentId) ?? r.agentId, 14), "plain"],
          [pad(r.account, 16), "plain"],
          [pad(r.action, 22), "plain"],
          [r.rule ?? "no rule", "dim"],
        ],
      );
      return scrolled(lines, state.selected, height);
    }
    case "agents": {
      if (data.agents.length === 0)
        return [[["   No agents yet. Add one: heel agent add <name>", "dim"]]];
      const lines = data.agents.map(
        (a, i): Line => [
          mark(i),
          [pad(a.name, 18), emphasis(i)],
          [pad(a.owner, 12), "dim"],
          stateCell(a, data),
          [tokenText(a, now), "dim"],
        ],
      );
      return scrolled(lines, state.selected, height);
    }
    case "accounts": {
      if (data.accounts.length === 0) {
        return [[["   No accounts yet. Connect one: heel connect <service> --as <name>", "dim"]]];
      }
      const lines = data.accounts.map(
        (a, i): Line => [
          mark(i),
          [pad(a.alias, 22), emphasis(i)],
          [pad(a.provider, 18), "dim"],
          accountStatus(a),
          ...outsideSandbox(a),
        ],
      );
      return scrolled(lines, state.selected, height);
    }
  }
}

/** The window of `lines` that keeps line `focus` in view. */
function scrolled(lines: Line[], focus: number, height: number): Line[] {
  if (lines.length <= height) return lines;
  const start = Math.min(Math.max(0, focus - Math.floor(height / 2)), lines.length - height);
  return lines.slice(start, start + height);
}
