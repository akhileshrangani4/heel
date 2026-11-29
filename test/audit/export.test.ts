import { describe, expect, it } from "vitest";
import { exportAuditPage } from "../../src/audit/export.ts";
import { auditExportRecord, auditJsonLine } from "../../src/audit/jsonl.ts";
import { appendAudit, readAuditPage } from "../../src/store/audit.ts";
import { orgs } from "../../src/store/schema/org.ts";
import { testStore } from "../helpers/store.ts";
import { appendRows, call, denyEvent, drain, T0 } from "./audit-rows.ts";

describe("audit JSONL format", () => {
  it("has a fixed key set, ISO timestamps and explicit nulls", () => {
    const t = testStore();
    const [id] = appendRows(t, 1);
    const [row] = readAuditPage(t.db, {
      orgId: t.orgId,
      afterId: 0,
      throughId: Number.MAX_SAFE_INTEGER,
      limit: 1,
    });
    if (!row) throw new Error("expected a row");
    const line = auditJsonLine(row);
    expect(line.endsWith("\n")).toBe(true);
    expect(line.slice(0, -1)).not.toContain("\n");
    const parsed = JSON.parse(line);
    expect(Object.keys(parsed)).toEqual([
      "id",
      "at",
      "kind",
      "orgId",
      "agentId",
      "ownerId",
      "runId",
      "surface",
      "account",
      "provider",
      "tool",
      "action",
      "args",
      "callHash",
      "rule",
      "approvalId",
      "standingApprovalId",
      "approverId",
      "pauseScope",
      "reason",
      "adapter",
    ]);
    expect(parsed).toMatchObject({
      id,
      at: "2026-11-13T09:00:00.000Z",
      kind: "deny",
      args: { id: "msg-0" },
      rule: null,
      approvalId: null,
      reason: "no rule matched",
    });
    expect(parsed).toEqual(auditExportRecord(row));
  });

  it("escapes newlines inside values so every row stays one line", () => {
    const t = testStore();
    appendAudit(t.db, {
      ...denyEvent(t.orgId, t.ownerId, 0),
      call: { ...call(t.orgId, t.ownerId, 0), args: { body: "line one\nline two\r\n" } },
    });
    const { lines } = drain(t);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.split("\n")).toHaveLength(2);
    expect(JSON.parse(lines[0] ?? "").args.body).toBe("line one\nline two\r\n");
  });
});

describe("exportAuditPage", () => {
  it("pages through every row in append order, each exactly once", () => {
    const t = testStore();
    const ids = appendRows(t, 2_501);
    const { lines, pages } = drain(t);
    expect(pages).toBe(3);
    expect(lines.map((line) => JSON.parse(line).id)).toEqual(ids);
  });

  it("returns done with no lines on an empty log", () => {
    const t = testStore();
    expect(exportAuditPage(t.db, t.orgId, { afterId: 0, limit: 10 })).toEqual({
      lines: [],
      throughId: 0,
      nextAfterId: 0,
      done: true,
    });
  });

  it("pins its snapshot: rows appended mid-export are not included", () => {
    const t = testStore();
    const ids = appendRows(t, 5);
    const first = exportAuditPage(t.db, t.orgId, { afterId: 0, limit: 2 });
    expect(first.throughId).toBe(ids.at(-1));
    appendRows(t, 3, new Date(T0.getTime() + 60_000));
    const rest = exportAuditPage(t.db, t.orgId, {
      afterId: first.nextAfterId,
      throughId: first.throughId,
      limit: 100,
    });
    const exported = [...first.lines, ...rest.lines].map((line) => JSON.parse(line).id);
    expect(exported).toEqual(ids);
    expect(rest.done).toBe(true);
  });

  it("filters on since (inclusive) and until (exclusive)", () => {
    const t = testStore();
    const ids = appendRows(t, 10);
    const { lines } = drain(
      t,
      { since: new Date(T0.getTime() + 3_000), until: new Date(T0.getTime() + 7_000) },
      2,
    );
    expect(lines.map((line) => JSON.parse(line).id)).toEqual(ids.slice(3, 7));
  });

  it("exports only the requested org's rows", () => {
    const t = testStore();
    const otherOrg = "org_other";
    t.db.insert(orgs).values({ id: otherOrg, name: "other", createdAt: new Date() }).run();
    const ours = appendRows(t, 2);
    appendRows({ db: t.db, orgId: otherOrg, ownerId: "usr_other" }, 3);
    expect(drain(t).lines.map((line) => JSON.parse(line).id)).toEqual(ours);
  });
});
