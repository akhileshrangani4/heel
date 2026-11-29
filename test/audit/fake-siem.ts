import { randomBytes } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { onTestFinished } from "vitest";
import { SiemSink } from "../../src/audit/siem.ts";
import type { SiemConfig } from "../../src/config/integrations.ts";
import type { AuditEvent } from "../../src/core/audit.ts";
import { createLogger } from "../../src/log.ts";
import type { AdminAlert, AdminAlerts } from "../../src/notify/admin-alerts.ts";
import { appendAudit } from "../../src/store/audit.ts";
import type { TestStore } from "../helpers/store.ts";

export const T0 = new Date("2026-11-13T09:00:00.000Z");
// Generated per run so no credential-shaped literal lives in the repo.
export const TOKEN = randomBytes(16).toString("hex");

type Mode = "up" | "down" | "hang" | "redirect";

interface Received {
  headers: IncomingHttpHeaders;
  lines: Array<{ id: number; [key: string]: unknown }>;
}

/** A loopback SIEM collector whose behaviour a test can switch. */
export async function fakeSiem(): Promise<{
  url: URL;
  received: Received[];
  ids: () => number[];
  setMode: (mode: Mode) => void;
  redirectHits: () => number;
}> {
  let mode: Mode = "up";
  let redirectHits = 0;
  const received: Received[] = [];
  const listen = async (server: Server): Promise<URL> => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    onTestFinished(
      () =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    );
    return new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/ingest`);
  };
  const elsewhere = await listen(
    createServer((req, res) => {
      redirectHits += 1;
      req.resume();
      res.end();
    }),
  );
  const url = await listen(
    createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
      req.on("end", () => {
        if (mode === "hang") return;
        if (mode === "down") {
          res.writeHead(503).end("unavailable");
          return;
        }
        if (mode === "redirect") {
          res.writeHead(307, { location: elsewhere.href }).end();
          return;
        }
        const lines = body
          .split("\n")
          .filter((line) => line !== "")
          .map((line) => JSON.parse(line));
        received.push({ headers: req.headers, lines });
        res.writeHead(204).end();
      });
    }),
  );
  return {
    url,
    received,
    ids: () => received.flatMap((batch) => batch.lines.map((line) => line.id)),
    setMode: (next) => {
      mode = next;
    },
    redirectHits: () => redirectHits,
  };
}

export function siemConfig(url: URL, overrides: Partial<SiemConfig> = {}): SiemConfig {
  return {
    url,
    auth: null,
    batchSize: 100,
    intervalMs: 5,
    timeoutMs: 2_000,
    backlogAlert: { rows: 10, ageMs: 15 * 60_000 },
    ...overrides,
  };
}

function denyEvent(t: Pick<TestStore, "orgId" | "ownerId">, n: number): AuditEvent {
  return {
    kind: "deny",
    call: {
      orgId: t.orgId,
      agentId: "agt_inboxbot",
      ownerId: t.ownerId,
      surface: "mcp",
      account: "gmail-work",
      provider: "gmail",
      tool: "trash",
      args: { id: `msg-${n}` },
      items: 1,
    },
    callHash: n.toString(16).padStart(64, "0"),
    rule: null,
    reason: "no rule matched",
  };
}

export function appendRows(
  t: Pick<TestStore, "db" | "orgId" | "ownerId">,
  count: number,
): number[] {
  const ids: number[] = [];
  for (let n = 0; n < count; n++) ids.push(appendAudit(t.db, denyEvent(t, n), T0));
  return ids;
}

export function recordAlerts(): AdminAlerts & { alerts: AdminAlert[] } {
  const alerts: AdminAlert[] = [];
  return { alerts, raise: (alert) => alerts.push(alert) };
}

export function sink(
  t: TestStore,
  config: SiemConfig,
  extra: { alerts?: AdminAlerts; env?: Record<string, string>; now?: () => Date } = {},
): SiemSink {
  const created = new SiemSink({
    db: t.db,
    orgId: t.orgId,
    config,
    env: extra.env ?? {},
    log: createLogger("silent"),
    alerts: extra.alerts ?? recordAlerts(),
    now: extra.now ?? (() => T0),
  });
  onTestFinished(() => created.close());
  return created;
}
