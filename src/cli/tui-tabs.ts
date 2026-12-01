import type {
  AccountItem,
  ActivityItem,
  AgentItem,
  ApprovalItem,
  TuiData,
  TuiState,
} from "./tui-state.ts";

/** Pure: the rows each tab of `heel tui` lists (tui-view.ts draws the rest of the screen). */

export type Style =
  | "plain"
  | "bold"
  | "dim"
  | "italic"
  | "green"
  | "red"
  | "amber"
  | "boldAmber"
  | "blue"
  | "cyan"
  | "boldCyan"
  | "badge";
export type Segment = readonly [string, Style];
export type Line = readonly Segment[];

/** Pure: how many columns `segments` take on screen. */
export function shown(segments: readonly Segment[]): number {
  return segments.reduce((n, [text]) => n + [...text].length, 0);
}

function ago(iso: string, now: Date): string {
  const minutes = Math.round((now.getTime() - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function until(iso: string, now: Date): string {
  const minutes = Math.round((new Date(iso).getTime() - now.getTime()) / 60_000);
  if (minutes <= 0) return "expired";
  if (minutes < 60) return `in ${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `in ${hours}h`;
  return `in ${Math.round(hours / 24)}d`;
}

const STATUS: Record<string, Segment> = {
  pending: ["! ", "boldAmber"],
  approved: ["✓ ", "green"],
  executed: ["✓ ", "green"],
  denied: ["✗ ", "red"],
  expired: ["· ", "dim"],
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

const KIND_GLYPH: Partial<Record<Style, string>> = {
  green: "✓ ",
  red: "✗ ",
  amber: "! ",
  blue: "‖ ",
};

/** `text` in a column `width` wide, two of them the gap; too long, it ends in an ellipsis. */
function cell(text: string, width: number): string {
  const chars = [...text];
  if (chars.length <= width - 2) return text + " ".repeat(width - chars.length);
  return `${chars.slice(0, Math.max(0, width - 3)).join("")}…  `;
}

/** A column as wide as its longest value, up to `cap`, plus the gap. */
function columnWidth(values: readonly string[], cap: number): number {
  return Math.min(cap, Math.max(0, ...values.map((v) => [...v].length))) + 2;
}

const INDENT: Segment = ["     ", "plain"];

function emptyState(lead: Segment, title: string, hint: string): Line[] {
  const lines: Line[] = [[], [["   ", "plain"], lead, [title, "plain"]]];
  if (hint !== "") lines.push([INDENT, [hint, "dim"]]);
  return lines;
}

function summaryStyle(approval: ApprovalItem, selected: boolean): Style {
  if (approval.status === "pending" && selected) return "boldAmber";
  if (approval.status === "pending") return "amber";
  if (selected) return "bold";
  return "plain";
}

function requestLines(approval: ApprovalItem, selected: boolean, now: Date): Line[] {
  const meta: Segment[] = [
    INDENT,
    [`${approval.agent} · ${approval.account} · ${ago(approval.createdAt, now)}`, "dim"],
  ];
  if (approval.status === "pending") {
    meta.push([` · expires ${until(approval.expiresAt, now)}`, "dim"]);
  }
  const lines: Line[] = [
    [
      mark(selected),
      STATUS[approval.status] ?? ["  ", "plain"],
      [approval.summary, summaryStyle(approval, selected)],
    ],
    meta,
  ];
  if (approval.reason !== null) lines.push([INDENT, [`“${approval.reason}”`, "italic"]]);
  return lines;
}

function mark(selected: boolean): Segment {
  if (selected) return [" › ", "boldCyan"];
  return ["   ", "plain"];
}

function emphasis(selected: boolean): Style {
  if (selected) return "bold";
  return "plain";
}

function kindText(row: ActivityItem): string {
  const kind = row.kind.replaceAll("_", " ");
  if (row.mode === null || kind.startsWith("would")) return kind;
  return `${kind} (watch)`;
}

function activityLines(data: TuiData, state: TuiState): Line[] {
  const names = new Map(data.agents.map((a) => [a.id, a.name]));
  const agentOf = (r: ActivityItem) => names.get(r.agentId) ?? r.agentId;
  const w = {
    kind: columnWidth(data.activity.map(kindText), 18),
    agent: columnWidth(data.activity.map(agentOf), 16),
    account: columnWidth(
      data.activity.map((r) => r.account),
      16,
    ),
    action: columnWidth(
      data.activity.map((r) => r.action),
      24,
    ),
  };
  return data.activity.map((r, i): Line => {
    const style = KIND_STYLE[r.kind] ?? "plain";
    return [
      mark(i === state.selected),
      [`${r.at.slice(11, 19)}  `, "dim"],
      [KIND_GLYPH[style] ?? "  ", style],
      [cell(kindText(r), w.kind), style],
      [cell(agentOf(r), w.agent), emphasis(i === state.selected)],
      [cell(r.account, w.account), "plain"],
      [cell(r.action, w.action), "plain"],
      [r.rule ?? "no rule", "dim"],
    ];
  });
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

function agentNameStyle(status: AgentState, selected: boolean): Style {
  if (status === "revoked") return "dim";
  return emphasis(selected);
}

function tokenText(agent: AgentItem, now: Date): string {
  if (agent.revokedAt !== null || !agent.hasToken) return "";
  if (agent.tokenExpiresAt === null) return "token never expires";
  return `token expires ${until(agent.tokenExpiresAt, now)}`;
}

function agentLines(data: TuiData, state: TuiState, now: Date): Line[] {
  const name = columnWidth(
    data.agents.map((a) => a.name),
    24,
  );
  const owner = columnWidth(
    data.agents.map((a) => a.owner),
    14,
  );
  return data.agents.map((a, i): Line => {
    const status = agentState(a, data);
    return [
      mark(i === state.selected),
      [cell(a.name, name), agentNameStyle(status, i === state.selected)],
      [cell(a.owner, owner), "dim"],
      ["● ", AGENT_STATE_STYLE[status]],
      [cell(status, 9), agentNameStyle(status, false)],
      [tokenText(a, now), "dim"],
    ];
  });
}

function accountStatus(account: AccountItem): [Style, string] {
  if (account.status === "active") return ["green", "ready"];
  return ["amber", account.status.replaceAll("_", " ")];
}

function accountLines(data: TuiData, state: TuiState): Line[] {
  const alias = columnWidth(
    data.accounts.map((a) => a.alias),
    28,
  );
  const provider = columnWidth(
    data.accounts.map((a) => a.provider),
    18,
  );
  return data.accounts.map((a, i): Line => {
    const [style, text] = accountStatus(a);
    let textStyle: Style = "plain";
    if (style === "amber") textStyle = "amber";
    return [
      mark(i === state.selected),
      [cell(a.alias, alias), emphasis(i === state.selected)],
      [cell(a.provider, provider), "dim"],
      ["● ", style],
      [text, textStyle],
    ];
  });
}

/** Pure: the selected tab's rows, scrolled to keep the selection in view. */
export function tabBody(data: TuiData, state: TuiState, now: Date, height: number): Line[] {
  switch (state.tab) {
    case "requests": {
      if (data.approvals.length === 0) {
        return emptyState(["✓ ", "green"], "Nothing waiting. Your agents are behaving.", "");
      }
      const lines: Line[] = [];
      let focus = 0;
      data.approvals.forEach((a, i) => {
        if (i === state.selected) focus = lines.length;
        lines.push(...requestLines(a, i === state.selected, now), []);
      });
      return scrolled(lines, focus, height);
    }
    case "activity": {
      if (data.activity.length === 0) {
        return emptyState(["○ ", "dim"], "No calls yet.", "They show up here as agents make them.");
      }
      return scrolled(activityLines(data, state), state.selected, height);
    }
    case "agents": {
      if (data.agents.length === 0) {
        return emptyState(["○ ", "dim"], "No agents yet.", "heel agent add <name>");
      }
      return scrolled(agentLines(data, state, now), state.selected, height);
    }
    case "accounts": {
      if (data.accounts.length === 0) {
        return emptyState(["○ ", "dim"], "No accounts yet.", "heel connect <service> --as <name>");
      }
      return scrolled(accountLines(data, state), state.selected, height);
    }
  }
}

/** The window of `lines` that keeps line `focus` in view. */
function scrolled(lines: Line[], focus: number, height: number): Line[] {
  if (lines.length <= height) return lines;
  const start = Math.min(Math.max(0, focus - Math.floor(height / 2)), lines.length - height);
  return lines.slice(start, start + height);
}
