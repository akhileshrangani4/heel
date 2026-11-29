import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isSiemBacklogged, SIEM_MAX_BACKOFF_MS, siemBackoffMs } from "../../src/audit/siem.ts";
import { advanceSiemCursor, readSiemCursor } from "../../src/store/audit.ts";
import { reopen, testStore } from "../helpers/store.ts";
import { appendRows, fakeSiem, siemConfig, sink, T0, TOKEN } from "./fake-siem.ts";

describe("siemBackoffMs", () => {
  it("doubles from the interval and caps at five minutes", () => {
    expect([1, 2, 3, 4].map((n) => siemBackoffMs(n, 5_000))).toEqual([
      5_000, 10_000, 20_000, 40_000,
    ]);
    expect(siemBackoffMs(10, 5_000)).toBe(SIEM_MAX_BACKOFF_MS);
    expect(siemBackoffMs(1_000, 5_000)).toBe(SIEM_MAX_BACKOFF_MS);
  });

  it("never waits less than the interval", () => {
    expect(siemBackoffMs(0, 5_000)).toBe(5_000);
    expect(siemBackoffMs(3, 10 * 60_000)).toBe(10 * 60_000);
  });
});

describe("isSiemBacklogged", () => {
  const threshold = { rows: 10, ageMs: 60_000 };

  it.each([
    [{ rows: 0, oldestAt: null }, false],
    [{ rows: 9, oldestAt: T0 }, false],
    [{ rows: 10, oldestAt: T0 }, true],
    [{ rows: 1, oldestAt: new Date(T0.getTime() - 60_000) }, true],
    [{ rows: 1, oldestAt: new Date(T0.getTime() - 59_999) }, false],
  ])("%j → %s", (backlog, expected) => {
    expect(isSiemBacklogged(backlog, threshold, T0)).toBe(expected);
  });
});

describe("SIEM sink delivery", () => {
  it("POSTs batches of JSON Lines in append order and advances the cursor", async () => {
    const siem = await fakeSiem();
    const t = testStore();
    const ids = appendRows(t, 250);
    const s = sink(t, siemConfig(siem.url));

    expect(await s.deliverOnce()).toEqual({
      kind: "delivered",
      rows: 100,
      throughId: ids[99],
      more: true,
    });
    await s.deliverOnce();
    expect(await s.deliverOnce()).toMatchObject({ kind: "delivered", rows: 50, more: false });
    expect(await s.deliverOnce()).toEqual({ kind: "idle" });

    expect(siem.received.map((batch) => batch.lines.length)).toEqual([100, 100, 50]);
    expect(siem.ids()).toEqual(ids);
    expect(siem.received[0]?.headers["content-type"]).toBe("application/x-ndjson");
    expect(siem.received[0]?.lines[0]).toMatchObject({ kind: "deny", args: { id: "msg-0" } });
    expect(readSiemCursor(t.db, t.orgId, siem.url.href)).toBe(ids.at(-1));
  });

  it("keeps its cursor across a restart and never re-sends acknowledged rows", async () => {
    const siem = await fakeSiem();
    const t = testStore();
    const first = appendRows(t, 3);
    await sink(t, siemConfig(siem.url)).deliverOnce();

    const restarted = reopen(t);
    const second = appendRows(restarted, 2);
    await sink(restarted, siemConfig(siem.url)).deliverOnce();
    expect(siem.ids()).toEqual([...first, ...second]);
  });

  it("never moves the cursor backwards", () => {
    const t = testStore();
    advanceSiemCursor(t.db, t.orgId, "https://siem.example/", 40, T0);
    advanceSiemCursor(t.db, t.orgId, "https://siem.example/", 12, T0);
    expect(readSiemCursor(t.db, t.orgId, "https://siem.example/")).toBe(40);
  });

  it("sends the token from the environment with its scheme", async () => {
    const siem = await fakeSiem();
    const t = testStore();
    appendRows(t, 1);
    const config = siemConfig(siem.url, {
      auth: { header: "Authorization", scheme: "Bearer", tokenFile: join(t.dir, "absent") },
    });
    await sink(t, config, { env: { HEEL_SIEM_TOKEN: TOKEN } }).deliverOnce();
    expect(siem.received[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("sends nothing and keeps the rows when the token is unavailable", async () => {
    const siem = await fakeSiem();
    const t = testStore();
    appendRows(t, 1);
    const config = siemConfig(siem.url, {
      auth: { header: "X-Api-Key", scheme: "", tokenFile: join(t.dir, "absent") },
    });
    const outcome = await sink(t, config).deliverOnce();
    expect(outcome).toMatchObject({ kind: "failed" });
    if (outcome.kind === "failed") expect(outcome.error).toMatch(/^token unavailable: /);
    expect(siem.received).toEqual([]);
    expect(readSiemCursor(t.db, t.orgId, siem.url.href)).toBe(0);
  });

  it("treats a redirect as a failure and never follows it", async () => {
    const siem = await fakeSiem();
    const t = testStore();
    appendRows(t, 1);
    siem.setMode("redirect");
    const config = siemConfig(siem.url, {
      auth: { header: "Authorization", scheme: "Bearer", tokenFile: join(t.dir, "absent") },
    });
    const outcome = await sink(t, config, { env: { HEEL_SIEM_TOKEN: TOKEN } }).deliverOnce();
    expect(outcome.kind).toBe("failed");
    expect(siem.redirectHits()).toBe(0);
    expect(readSiemCursor(t.db, t.orgId, siem.url.href)).toBe(0);
  });

  it("gives up on a hung sink after the timeout", async () => {
    const siem = await fakeSiem();
    const t = testStore();
    appendRows(t, 1);
    siem.setMode("hang");
    const outcome = await sink(t, siemConfig(siem.url, { timeoutMs: 100 })).deliverOnce();
    expect(outcome).toEqual({ kind: "failed", error: "timeout" });
  });
});
