import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { SiemSink } from "../../src/audit/siem.ts";
import { loadConfig, resolveConfigSource } from "../../src/config/load.ts";
import { createLogger } from "../../src/log.ts";
import { startHeel } from "../../src/serve.ts";
import { readSiemCursor } from "../../src/store/audit.ts";
import { openStore } from "../../src/store/db.ts";
import { orgs } from "../../src/store/schema/org.ts";
import { encodeMasterKey, MASTER_KEY_ENV } from "../../src/vault/key.ts";
import { captureLogger } from "../helpers/log.ts";
import { tempDir, testStore } from "../helpers/store.ts";
import { appendRows, fakeSiem, recordAlerts, siemConfig, sink, T0, TOKEN } from "./fake-siem.ts";

describe("SIEM outage", () => {
  it("doesn't block or lose audit rows, alerts once, and clears on recovery", async () => {
    const siem = await fakeSiem();
    const t = testStore();
    const recorder = recordAlerts();
    const s = sink(t, siemConfig(siem.url, { batchSize: 4 }), { alerts: recorder });
    const before = appendRows(t, 3);
    await s.deliverOnce();

    siem.setMode("down");
    // Decisions keep writing audit rows while the sink is down.
    const during = appendRows(t, 12);
    expect(await s.deliverOnce()).toEqual({ kind: "failed", error: "HTTP 503" });
    await s.deliverOnce();
    expect(recorder.alerts).toEqual([
      {
        kind: "siem_backlog",
        sink: siem.url.href,
        pendingRows: 12,
        oldestPendingAgeMs: 0,
        lastError: "HTTP 503",
      },
    ]);
    expect(readSiemCursor(t.db, t.orgId, siem.url.href)).toBe(before.at(-1));

    siem.setMode("up");
    const after = appendRows(t, 1);
    for (let i = 0; i < 4; i++) await s.deliverOnce();
    expect(siem.ids()).toEqual([...before, ...during, ...after]);
    expect(recorder.alerts.at(-1)).toEqual({ kind: "siem_backlog_cleared", sink: siem.url.href });
    expect(recorder.alerts).toHaveLength(2);
  });

  it("alerts on age even when few rows are waiting", async () => {
    const t = testStore();
    const recorder = recordAlerts();
    // Nothing listens on port 9 on loopback: every delivery fails to connect.
    const config = siemConfig(new URL("http://127.0.0.1:9/ingest"));
    let now = T0;
    const s = sink(t, config, { alerts: recorder, now: () => now });
    appendRows(t, 1);
    await s.deliverOnce();
    expect(recorder.alerts).toEqual([]);

    now = new Date(T0.getTime() + config.backlogAlert.ageMs);
    const outcome = await s.deliverOnce();
    expect(outcome.kind).toBe("failed");
    expect(recorder.alerts).toMatchObject([
      { kind: "siem_backlog", pendingRows: 1, oldestPendingAgeMs: config.backlogAlert.ageMs },
    ]);
  });

  it("never writes the token to the log or into an alert", async () => {
    const siem = await fakeSiem();
    const t = testStore();
    siem.setMode("down");
    const { logger, output } = captureLogger();
    const recorder = recordAlerts();
    const config = siemConfig(siem.url, {
      intervalMs: 5,
      backlogAlert: { rows: 1, ageMs: 60_000 },
      auth: { header: "Authorization", scheme: "Bearer", tokenFile: join(t.dir, "absent") },
    });
    const s = new SiemSink({
      db: t.db,
      orgId: t.orgId,
      config,
      env: { HEEL_SIEM_TOKEN: TOKEN },
      log: logger,
      alerts: recorder,
    });
    appendRows(t, 2);
    s.start();
    await expect.poll(() => output()).toContain("SIEM delivery failed");
    await s.close();
    expect(output()).not.toContain(TOKEN);
    expect(JSON.stringify(recorder.alerts)).not.toContain(TOKEN);
  });
});

describe("SIEM sink loop", () => {
  it("drains a large backlog in back-to-back batches, then stops on close", async () => {
    const siem = await fakeSiem();
    const t = testStore();
    const ids = appendRows(t, 35);
    const s = sink(t, siemConfig(siem.url, { batchSize: 10, intervalMs: 60_000 }));
    s.start();
    // A 60 s interval: only immediate follow-ups after a full batch can drain 35 rows in time.
    await expect.poll(() => siem.ids().length).toBe(35);
    await s.close();
    expect(siem.ids()).toEqual(ids);

    appendRows(t, 1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(siem.ids()).toHaveLength(35);
  });

  it("is started by heel serve, and serve boots while the sink is down", async () => {
    const siem = await fakeSiem();
    siem.setMode("down");
    const home = tempDir("heel-siem-");
    writeFileSync(
      join(home, "heel.yaml"),
      [
        "admin_socket: run/admin.sock",
        "listen:",
        "  agent: 127.0.0.1:0",
        "  human: 127.0.0.1:0",
        "audit:",
        "  siem:",
        `    url: ${siem.url.href}`,
        "    interval_seconds: 0.01",
        "",
      ].join("\n"),
    );
    const env = { HEEL_HOME: home, [MASTER_KEY_ENV]: encodeMasterKey(randomBytes(32)) };
    const loaded = loadConfig(resolveConfigSource(env, undefined));
    if (!loaded.ok) throw new Error(loaded.message);
    const config = loaded.config;
    const heel = await startHeel({ config, env, log: createLogger("silent"), version: "test" });
    onTestFinished(() => heel.close());
    expect(heel.planes.agent.state).toBe("listening");

    const store = openStore(config.databasePath);
    onTestFinished(() => store.close());
    const org = store.db.select().from(orgs).get();
    if (!org) throw new Error("heel serve created no org");
    const ids = appendRows({ db: store.db, orgId: org.id, ownerId: "usr_x" }, 3);

    siem.setMode("up");
    // Backoff after the 503s is short (10 ms doubling), so delivery resumes quickly.
    await expect.poll(() => siem.ids(), { timeout: 5_000 }).toEqual(ids);
    await heel.close();
  });
});
