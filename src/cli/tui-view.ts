import { TABS, type Tab, type TuiData, type TuiState } from "./tui-state.ts";
import { type Line, type Segment, type Style, tabBody } from "./tui-tabs.ts";

/** Pure: `heel tui`'s screen as text, drawn from its data and state (tui-state.ts). */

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

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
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
  const lines = [...top, ...tabBody(data, state, now, height)];
  while (lines.length < size.rows - notes.length - 2) lines.push([]);
  lines.push(...notes, rule, footer(state));
  return lines
    .slice(0, size.rows)
    .map((line) => draw(line, size.columns, color))
    .join("\n");
}
