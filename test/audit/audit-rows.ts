import { AUDIT_EXPORT_MAX_PAGE } from "../../src/admin/protocol.ts";
import { exportAuditPage } from "../../src/audit/export.ts";
import type { AuditEvent } from "../../src/core/audit.ts";
import type { Call } from "../../src/core/call.ts";
import { appendAudit } from "../../src/store/audit.ts";
import type { TestStore } from "../helpers/store.ts";

export const T0 = new Date("2026-11-13T09:00:00.000Z");

export function call(orgId: string, ownerId: string, n: number): Call {
  return {
    orgId,
    agentId: "agt_inboxbot",
    ownerId,
    runId: "run-1",
    surface: "mcp",
    account: "gmail-work",
    provider: "gmail",
    tool: "trash",
    args: { id: `msg-${n}` },
    action: "email.remove",
    kind: "write",
    items: 1,
  };
}

export function denyEvent(orgId: string, ownerId: string, n: number): AuditEvent {
  return {
    kind: "deny",
    call: call(orgId, ownerId, n),
    callHash: n.toString(16).padStart(64, "0"),
    rule: null,
    reason: "no rule matched",
  };
}

/** Appends `count` deny rows, one second apart from `start`. Returns their ids. */
export function appendRows(
  t: Pick<TestStore, "db" | "orgId" | "ownerId">,
  count: number,
  start = T0,
): number[] {
  const ids: number[] = [];
  for (let n = 0; n < count; n++) {
    ids.push(
      appendAudit(t.db, denyEvent(t.orgId, t.ownerId, n), new Date(start.getTime() + n * 1_000)),
    );
  }
  return ids;
}

/** Drains an export the way the CLI does, page by page. */
export function drain(
  t: TestStore,
  window: { since?: Date; until?: Date } = {},
  limit = AUDIT_EXPORT_MAX_PAGE,
): { lines: string[]; pages: number } {
  const lines: string[] = [];
  let afterId = 0;
  let throughId: number | undefined;
  for (let pages = 1; ; pages++) {
    const page = exportAuditPage(t.db, t.orgId, {
      ...window,
      afterId,
      limit,
      ...(throughId === undefined ? {} : { throughId }),
    });
    lines.push(...page.lines);
    if (page.done) return { lines, pages };
    afterId = page.nextAfterId;
    throughId = page.throughId;
  }
}
