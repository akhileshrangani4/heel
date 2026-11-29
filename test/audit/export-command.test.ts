import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { createAdminHandler } from "../../src/admin/handlers.ts";
import { AUDIT_EXPORT_MAX_PAGE, parseAdminRequest } from "../../src/admin/protocol.ts";
import { parseExportTime } from "../../src/cli/commands/audit.ts";
import { type CliIo, EXIT } from "../../src/cli/common.ts";
import { main } from "../../src/cli/main.ts";
import { loadConfig, resolveConfigSource } from "../../src/config/load.ts";
import { createLogger } from "../../src/log.ts";
import { startHeel } from "../../src/serve.ts";
import { openStore } from "../../src/store/db.ts";
import { orgs } from "../../src/store/schema/org.ts";
import { encodeMasterKey, MASTER_KEY_ENV } from "../../src/vault/key.ts";
import { type TestStore, tempDir, testStore } from "../helpers/store.ts";
import { appendRows, drain, T0 } from "./audit-rows.ts";

describe("audit.export admin request", () => {
  it("defaults to the first page at the maximum size", () => {
    const parsed = parseAdminRequest('{"method":"audit.export"}');
    expect(parsed).toEqual({
      ok: true,
      request: {
        method: "audit.export",
        params: { afterId: 0, limit: AUDIT_EXPORT_MAX_PAGE },
      },
    });
  });

  it.each([
    ['{"method":"audit.export","params":{"limit":1001}}', "params.limit"],
    ['{"method":"audit.export","params":{"since":"yesterday"}}', "params.since"],
    ['{"method":"audit.export","params":{"afterId":-1}}', "params.afterId"],
    ['{"method":"audit.export","params":{"sql":"1"}}', "params"],
  ])("rejects %s", (line, field) => {
    const parsed = parseAdminRequest(line);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.response).toMatchObject({ ok: false, error: { code: "bad_request" } });
    if (!parsed.response.ok) expect(parsed.response.error.message).toContain(field);
  });

  it("answers with a page of JSON Lines", async () => {
    const t = testStore();
    const ids = appendRows(t, 3);
    const handle = createAdminHandler({
      db: t.db,
      orgId: t.orgId,
      vault: null,
      version: "test",
      publicUrl: new URL("https://heel.example.com"),
    });
    const response = await handle({
      method: "audit.export",
      params: { afterId: 0, limit: 3, since: new Date(T0.getTime() + 1_000).toISOString() },
    });
    expect(response).toMatchObject({
      ok: true,
      result: { throughId: ids[2], nextAfterId: ids[2], done: true },
    });
    if (!response.ok) return;
    const { lines } = response.result as { lines: string[] };
    expect(lines.map((line) => JSON.parse(line).id)).toEqual(ids.slice(1));
  });
});

describe("parseExportTime", () => {
  const now = new Date("2026-11-13T12:00:00.000Z");

  it.each([
    ["90m", "2026-11-13T10:30:00.000Z"],
    ["24h", "2026-11-12T12:00:00.000Z"],
    ["7d", "2026-11-06T12:00:00.000Z"],
    ["2026-11-01", "2026-11-01T00:00:00.000Z"],
    ["2026-11-13T09:30:00+02:00", "2026-11-13T07:30:00.000Z"],
    ["2026-11-13T09:30:00Z", "2026-11-13T09:30:00.000Z"],
  ])("reads %s", (text, iso) => {
    expect(parseExportTime(text, now)).toBe(iso);
  });

  it.each(["yesterday", "7w", "-1d", "2026-02-30", "2026-11-13T09:30:00", ""])(
    "refuses %j",
    (text) => {
      expect(parseExportTime(text, now)).toBeNull();
    },
  );
});

describe("heel audit export", () => {
  interface Run {
    code: number;
    stdout: string;
    stderr: string;
  }

  async function run(argv: string[], env: Record<string, string>): Promise<Run> {
    let stdout = "";
    let stderr = "";
    const io: CliIo = {
      env,
      stdin: (async function* () {})(),
      stdout: { write: (text) => (stdout += text) },
      stderr: { write: (text) => (stderr += text) },
    };
    return { code: await main(argv, io), stdout, stderr };
  }

  /** Boots heel in a temp HEEL_HOME and opens a second handle on its database. */
  async function serve(): Promise<{ env: Record<string, string>; t: TestStore }> {
    const home = tempDir("heel-audit-export-");
    writeFileSync(
      join(home, "heel.yaml"),
      "admin_socket: run/admin.sock\nlisten:\n  agent: 127.0.0.1:0\n  human: 127.0.0.1:0\n",
    );
    const env = { HEEL_HOME: home, [MASTER_KEY_ENV]: encodeMasterKey(randomBytes(32)) };
    const loaded = loadConfig(resolveConfigSource(env, undefined));
    if (!loaded.ok) throw new Error(loaded.message);
    const config = loaded.config;
    const heel = await startHeel({ config, env, log: createLogger("silent"), version: "test" });
    onTestFinished(() => heel.close());
    const store = openStore(config.databasePath);
    onTestFinished(() => store.close());
    const org = store.db.select().from(orgs).get();
    if (!org) throw new Error("heel serve created no org");
    return {
      env,
      t: {
        dir: home,
        path: config.databasePath,
        store,
        db: store.db,
        orgId: org.id,
        ownerId: "usr_x",
      },
    };
  }

  it("streams every row across pages as JSON Lines on stdout", async () => {
    const { env, t } = await serve();
    const ids = appendRows(t, AUDIT_EXPORT_MAX_PAGE + 5);
    const result = await run(["audit", "export"], env);
    expect(result.stderr).toBe("");
    expect(result.code).toBe(EXIT.ok);
    const lines = result.stdout.split("\n");
    expect(lines.pop()).toBe("");
    expect(lines.map((line) => JSON.parse(line).id)).toEqual(ids);
    expect(result.stdout).toBe(drain(t).lines.join(""));
  });

  it("applies --since and --until", async () => {
    const { env, t } = await serve();
    const ids = appendRows(t, 5);
    const result = await run(
      ["audit", "export", "--since", "2026-11-13T09:00:01Z", "--until", "2026-11-13T09:00:03Z"],
      env,
    );
    expect(result.code).toBe(EXIT.ok);
    const exported = result.stdout
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line).id);
    expect(exported).toEqual(ids.slice(1, 3));
  });

  it("writes nothing for an empty window", async () => {
    const { env, t } = await serve();
    appendRows(t, 2);
    const result = await run(["audit", "export", "--since", "1h"], env);
    expect(result).toEqual({ code: EXIT.ok, stdout: "", stderr: "" });
  });

  it.each([
    [["audit", "export", "--format", "csv"], "--format"],
    [["audit", "export", "--since", "last week"], "--since"],
    [["audit", "list"], "audit subcommand"],
  ])("exits 64 on %j", async (argv, message) => {
    const result = await run(argv, { HEEL_HOME: tempDir() });
    expect(result.code).toBe(EXIT.usage);
    expect(result.stderr).toContain(message);
  });

  it("exits 69 when heel serve is not running", async () => {
    const home = tempDir();
    writeFileSync(join(home, "heel.yaml"), "admin_socket: run/admin.sock\n");
    const result = await run(["audit", "export"], { HEEL_HOME: home });
    expect(result.code).toBe(EXIT.unavailable);
  });
});
