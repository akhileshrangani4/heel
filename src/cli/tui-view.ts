import { TABS, type Tab, type TuiData, type TuiState } from "./tui-state.ts";
import { type Line, type Segment, type Style, shown, tabBody } from "./tui-tabs.ts";

/**
 * Pure: `heel tui`'s screen as text, drawn from its data and state
 * (tui-state.ts). The look follows `heel` on its own (home.ts): the black
 * and white mark, a green dot when running, the URL in cyan, amber for
 * what needs you.
 */

const CODES: Record<Style, string> = {
  plain: "",
  bold: "\u001b[1m",
  dim: "\u001b[2m",
  italic: "\u001b[2;3m",
  green: "\u001b[32m",
  red: "\u001b[31m",
  amber: "\u001b[33m",
  boldAmber: "\u001b[1;33m",
  blue: "\u001b[34m",
  cyan: "\u001b[36m",
  boldCyan: "\u001b[1;36m",
  badge: "\u001b[1;7m",
};

function styled(text: string, style: Style, color: boolean): string {
  if (color && style !== "plain" && text !== "") return `${CODES[style]}${text}\u001b[0m`;
  return text;
}

/** The first `columns` columns of `line`, styled. */
function take(line: Line, columns: number, color: boolean): string {
  let left = columns;
  let out = "";
  for (const [text, style] of line) {
    if (left <= 0) break;
    const chars = [...text];
    out += styled(chars.slice(0, left).join(""), style, color);
    left -= Math.min(chars.length, left);
  }
  return out;
}

/**
 * Pure: one line in at most `width` columns. Cut inside a word, it ends in
 * an ellipsis; cut between columns, the columns that don't fit just go.
 */
function draw(line: Line, width: number, color: boolean): string {
  const full = [
    ...line
      .map(([text]) => text)
      .join("")
      .trimEnd(),
  ];
  if (full.length <= width) return take(line, full.length, color);
  const kept = full.slice(0, width - 1).join("");
  if (kept.endsWith(" ")) return take(line, [...kept.trimEnd()].length, color);
  return take(line, width - 1, color) + styled("…", "dim", color);
}

function plural(n: number, word: string): string {
  if (n === 1) return `${n} ${word}`;
  return `${n} ${word}s`;
}

function pending(data: TuiData): number {
  return data.approvals.filter((a) => a.status === "pending").length;
}

function heelStatus(data: TuiData): Segment[] {
  if (data.error !== null)
    return [
      ["●", "red"],
      [" unreachable", "plain"],
    ];
  if (data.pauses.some((p) => p.scope === "global"))
    return [
      ["●", "blue"],
      [" paused", "plain"],
    ];
  return [
    ["●", "green"],
    [" running", "plain"],
  ];
}

function counts(data: TuiData): Segment[] {
  const agents = data.agents.filter((a) => a.revokedAt === null).length;
  const out: Segment[] = [
    [`${plural(agents, "agent")} · ${plural(data.accounts.length, "account")}`, "dim"],
  ];
  if (data.pauses.length > 0) out.push([" · ", "dim"], [`${data.pauses.length} paused`, "blue"]);
  return out;
}

/** `segments` with `right` pushed to the far edge, or alone when both don't fit. */
function spread(segments: Segment[], right: Segment[], columns: number): Line {
  const gap = columns - shown(segments) - shown(right) - 1;
  if (gap < 3) return segments;
  return [...segments, [" ".repeat(gap), "plain"], ...right];
}

function header(data: TuiData, columns: number): Line {
  const left: Segment[] = [
    [" ", "plain"],
    [" heel ", "badge"],
  ];
  if (data.version !== null) left.push([`  v${data.version}`, "dim"]);
  left.push(["   ", "plain"], ...heelStatus(data));
  if (data.url !== null) left.push(["  ", "plain"], [data.url, "cyan"]);
  return spread(left, counts(data), columns);
}

const LABELS: Record<Tab, string> = {
  requests: "Requests",
  activity: "Activity",
  agents: "Agents",
  accounts: "Accounts",
};

/** The tab names, then a rule with a heavy stroke under the one you're on. */
function tabBar(data: TuiData, state: TuiState, columns: number): Line[] {
  const names: Segment[] = [[" ", "plain"]];
  let start = 0;
  let length = 0;
  for (const tab of TABS) {
    const at = shown(names);
    const active = tab === state.tab;
    names.push([` ${LABELS[tab]}`, labelStyle(active)]);
    if (tab === "requests" && pending(data) > 0) {
      names.push([` ${pending(data)}`, "boldAmber"]);
    }
    names.push([" ", "plain"]);
    if (active) {
      start = at;
      length = shown(names) - at;
    }
    names.push(["  ", "plain"]);
  }
  const rest = Math.max(0, columns - start - length);
  const rule: Line = [
    ["─".repeat(start), "dim"],
    ["━".repeat(length), "bold"],
    ["─".repeat(rest), "dim"],
  ];
  return [names, rule];
}

function labelStyle(active: boolean): Style {
  if (active) return "bold";
  return "dim";
}

const KEYS: Record<Tab, [string, string][]> = {
  requests: [
    ["↑↓", "move"],
    ["enter", "open"],
    ["p", "pause agent"],
  ],
  activity: [
    ["↑↓", "scroll"],
    ["p", "pause agent"],
  ],
  agents: [
    ["↑↓", "move"],
    ["p", "pause"],
  ],
  accounts: [["↑↓", "move"]],
};

function footer(state: TuiState, columns: number): Line {
  if (state.confirmPause !== null) {
    return [
      [" Pause ", "amber"],
      [state.confirmPause, "boldAmber"],
      ["? Its calls stop at once.   ", "amber"],
      ["y", "bold"],
      [" pause  ", "dim"],
      ["any key", "bold"],
      [" cancel", "dim"],
    ];
  }
  const keys: Segment[] = [[" ", "plain"]];
  const all: [string, string][] = [...KEYS[state.tab], ["1-4", "tabs"], ["q", "quit"]];
  for (const [key, does] of all) {
    keys.push([key, "plain"], [` ${does}   `, "dim"]);
  }
  return spread(keys, [["access control for your ai agents", "dim"]], columns);
}

/** Pure: the whole screen as text, `rows` lines of at most `columns` characters. */
export function renderTui(
  data: TuiData,
  state: TuiState,
  size: { columns: number; rows: number },
  now: Date,
  color: boolean,
): string {
  const top: Line[] = [header(data, size.columns), [], ...tabBar(data, state, size.columns)];
  const notes: Line[] = [];
  if (data.error !== null)
    notes.push([
      [" ✗ ", "red"],
      [data.error, "red"],
    ]);
  if (state.message !== null)
    notes.push([
      [" › ", "cyan"],
      [state.message, "plain"],
    ]);
  const bottom: Line[] = [...notes, [], footer(state, size.columns)];
  const height = Math.max(1, size.rows - top.length - bottom.length);
  const lines = [...top, ...tabBody(data, state, now, height)];
  while (lines.length < size.rows - bottom.length) lines.push([]);
  lines.push(...bottom);
  return lines
    .slice(0, size.rows)
    .map((line) => draw(line, size.columns, color))
    .join("\n");
}
