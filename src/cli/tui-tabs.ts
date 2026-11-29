import type { TuiData, TuiState } from "./tui-state.ts";

/** Pure: the rows each tab of `heel tui` lists (tui-view.ts draws the rest of the screen). */

export type Style = "plain" | "bold" | "dim" | "green" | "red" | "amber" | "blue" | "invert";
export type Segment = readonly [string, Style];
export type Line = readonly Segment[];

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

function pad(text: string, width: number): string {
  const chars = [...text];
  return chars.length >= width ? `${chars.slice(0, width - 1).join("")} ` : text.padEnd(width);
}

/** Pure: the selected tab's rows, scrolled to keep the selection in view. */
export function tabBody(data: TuiData, state: TuiState, now: Date, height: number): Line[] {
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
