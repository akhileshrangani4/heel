import { TABS, type Tab, type TuiData, type TuiState } from "./tui-state.ts";

/** Pure: `heel tui`'s screen as text, drawn from its data and state (tui-state.ts). */

type Style = "plain" | "bold" | "dim" | "green" | "red" | "amber" | "blue" | "invert";
type Segment = readonly [string, Style];
type Line = readonly Segment[];

const CODES: Record<Style, string> = {
  plain: "",
  bold: "\u001b[1m",
  dim: "\u001b[2m",
  green: "\u001b[32m",
  red: "\u001b[31m",
  amber: "\u001b[33m",
  blue: "\u001b[34m",
  invert: "\u001b[7m",
};

/** Pure: one line, cut to `width` columns, with colour only when asked. */
function draw(line: Line, width: number, color: boolean): string {
  let left = width;
  let out = "";
  for (const [text, style] of line) {
    if (left <= 0) break;
    const chars = [...text];
    const part = chars.slice(0, left).join("");
    left -= Math.min(chars.length, left);
    out += color && style !== "plain" ? `${CODES[style]}${part}\u001b[0m` : part;
  }
  return out;
}

function ago(iso: string, now: Date): string {
  const minutes = Math.round((now.getTime() - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`;
}

function until(iso: string, now: Date): string {
  const minutes = Math.round((new Date(iso).getTime() - now.getTime()) / 60_000);
  if (minutes <= 0) return "expired";
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `in ${hours} h` : `in ${Math.round(hours / 24)} d`;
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

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function pad(text: string, width: number): string {
  const chars = [...text];
  return chars.length >= width ? `${chars.slice(0, width - 1).join("")} ` : text.padEnd(width);
}

function header(data: TuiData): Line {
  const waiting = data.approvals.filter((a) => a.status === "pending").length;
  const status: Segment[] =
    data.error !== null
      ? [["● not reachable", "red"]]
      : data.pauses.some((p) => p.scope === "global")
        ? [["● paused: everything", "blue"]]
        : [["● running", "green"]];
  return [
    [" heel ", "bold"],
    ...status,
    [data.version === null ? "" : `  v${data.version}`, "dim"],
    [
      `   ${waiting} waiting · ${plural(data.agents.filter((a) => a.revokedAt === null).length, "agent")} · ${plural(data.accounts.length, "account")}${
        data.pauses.length > 0 ? ` · ${data.pauses.length} paused` : ""
      }`,
      "dim",
    ],
  ];
}

function tabsLine(data: TuiData, state: TuiState): Line {
  const label: Record<Tab, string> = {
    requests: `Requests (${data.approvals.filter((a) => a.status === "pending").length})`,
    activity: "Activity",
    agents: "Agents",
    accounts: "Accounts",
  };
  const segments: Segment[] = [[" ", "plain"]];
  TABS.forEach((tab, i) => {
    segments.push(
      [` ${i + 1} ${label[tab]} `, tab === state.tab ? "invert" : "dim"],
      [" ", "plain"],
    );
  });
  return segments;
}

function body(data: TuiData, state: TuiState, now: Date, height: number): Line[] {
  const mark = (i: number): Segment => [i === state.selected ? " › " : "   ", "bold"];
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
          [a.summary, i === state.selected ? "bold" : "plain"],
        ]);
        lines.push([
          ["             ", "plain"],
          [
            `${a.agent} · ${a.account} · ${ago(a.createdAt, now)}${a.status === "pending" ? ` · expires ${until(a.expiresAt, now)}` : ""}`,
            "dim",
          ],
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
          [
            pad(r.kind.replaceAll("_", " ") + (r.mode === null ? "" : " (watch)"), 18),
            KIND_STYLE[r.kind] ?? "plain",
          ],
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
          [pad(a.name, 18), i === state.selected ? "bold" : "plain"],
          [pad(a.owner, 12), "dim"],
          [
            pad(
              a.revokedAt !== null
                ? "revoked"
                : data.pauses.some((p) => p.scope === "agent" && p.targetName === a.name)
                  ? "paused"
                  : "active",
              10,
            ),
            a.revokedAt !== null
              ? "dim"
              : data.pauses.some((p) => p.scope === "agent" && p.targetName === a.name)
                ? "blue"
                : "green",
          ],
          [
            a.revokedAt !== null || !a.hasToken
              ? ""
              : a.tokenExpiresAt === null
                ? "token never expires"
                : `token expires ${until(a.tokenExpiresAt, now)}`,
            "dim",
          ],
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
          [pad(a.alias, 22), i === state.selected ? "bold" : "plain"],
          [pad(a.provider, 18), "dim"],
          [
            a.status === "active" ? "ready" : a.status.replaceAll("_", " "),
            a.status === "active" ? "green" : "amber",
          ],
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

function footer(state: TuiState): Line {
  if (state.confirmPause !== null) {
    return [
      [
        ` Pause agent ${state.confirmPause}? Its calls stop at once. y to pause, any other key to cancel `,
        "invert",
      ],
    ];
  }
  const keys: Record<Tab, string> = {
    requests: "↑↓ select  enter open in browser  p pause its agent",
    activity: "↑↓ scroll  p pause its agent",
    agents: "↑↓ select  p pause",
    accounts: "↑↓ select",
  };
  return [[` ${keys[state.tab]}  1-4 tabs  q quit`, "dim"]];
}

/** Pure: the whole screen as text, `rows` lines of at most `columns` characters. */
export function renderTui(
  data: TuiData,
  state: TuiState,
  size: { columns: number; rows: number },
  now: Date,
  color: boolean,
): string {
  const rule: Line = [["─".repeat(size.columns), "dim"]];
  const top = [header(data), tabsLine(data, state), rule];
  const notes: Line[] = [];
  if (data.error !== null) notes.push([[` ${data.error}`, "red"]]);
  if (state.message !== null) notes.push([[` ${state.message}`, "amber"]]);
  const height = Math.max(1, size.rows - top.length - notes.length - 2);
  const lines = [...top, ...body(data, state, now, height)];
  while (lines.length < size.rows - notes.length - 2) lines.push([]);
  lines.push(...notes, rule, footer(state));
  return lines
    .slice(0, size.rows)
    .map((line) => draw(line, size.columns, color))
    .join("\n");
}
