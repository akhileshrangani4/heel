import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import type { StartSandboxed } from "../../src/definitions/cli/definition.ts";
import { UpstreamPool } from "../../src/definitions/mcp/upstream.ts";
import { definitionRegistry } from "../../src/definitions/registry.ts";
import { addAgent, setWorkRoots } from "../../src/gateway/agents.ts";
import { createPipeline } from "../../src/gateway/pipeline/pipeline.ts";
import { handleRun } from "../../src/gateway/run-route.ts";
import type { SandboxSlots } from "../../src/gateway/sandbox-slots.ts";
import type { SandboxOutcome } from "../../src/runner/run-state.ts";
import type { SandboxHost, SandboxSpec } from "../../src/runner/spec.ts";
import { workRootsOf } from "../../src/store/agents.ts";
import { SqliteApprovalStore } from "../../src/store/approvals.ts";
import { type PauseTarget, SqlitePauseStore } from "../../src/store/pauses.ts";
import { accounts } from "../../src/store/schema/org.ts";
import { KEY_BYTES } from "../../src/vault/crypto.ts";
import { Vault } from "../../src/vault/vault.ts";
import { captureLogger } from "./log.ts";
import { compileRules } from "./pipeline.ts";
import { addAccount, testStore } from "./store.ts";

/** A low-entropy stand-in for a GitHub token. */
export const GH_TEST_TOKEN = "gh-test-token-not-real";

const FAKE_HOST: SandboxHost = {
  bwrap: "/usr/bin/bwrap",
  prlimit: "/usr/bin/prlimit",
  node: "/usr/bin/node",
  relay: "/heel/relay.ts",
  arch: "x86_64" as SandboxHost["arch"],
  systemDirs: [],
};

function sandboxHost(
  sandbox: boolean | undefined,
  real: { host: SandboxHost } | undefined,
): SandboxHost | null {
  if (sandbox === false) return null;
  return real?.host ?? FAKE_HOST;
}

/**
 * The real pipeline and `/run` route with a `gh` CLI account, in front of a
 * fake sandbox that records each spec it's asked to start and answers with
 * `outcome` and `stdout`.
 */
export function cliPipeline(options: {
  owner: string;
  outcome?: SandboxOutcome;
  stdout?: string;
  sandbox?: boolean;
  /** A real sandbox host and runner, for the e2e suite; the fake one otherwise. */
  real?: { host: SandboxHost; start: StartSandboxed };
  /** The account's settings and credential, in place of `gh`'s. */
  settings?: Record<string, unknown>;
  credential?: string;
  /** GitHub's API, for `gh pr merge`; every read fails without it. */
  fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  /** Whether a pause covers a running command, as heel's proxy asks it. */
  paused?: (target: PauseTarget) => boolean;
  /** When each fake command ends; at once with `outcome` without it. */
  done?: () => Promise<SandboxOutcome>;
  /** How many commands may run at once; unlimited without it. */
  slots?: SandboxSlots;
}) {
  const t = testStore();
  const command = String(options.settings?.["command"] ?? "gh");
  const accountId = addAccount(t, "github", `cli:${command}`);
  t.db
    .update(accounts)
    .set({
      settings: options.settings ?? {
        transport: "cli",
        command: "gh",
        bin: "/usr/bin/gh",
        egress: ["api.github.com", "github.com"],
        credentialEnv: null,
      },
    })
    .where(eq(accounts.id, accountId))
    .run();
  const vault = Vault.open(t.db, { bytes: randomBytes(KEY_BYTES), source: "test" });
  vault.put(accountId, { type: "static", value: options.credential ?? GH_TEST_TOKEN });
  const started: SandboxSpec[] = [];
  /** Specs started outside the sandbox, for an account its owner connected with --no-sandbox. */
  const outside: SandboxSpec[] = [];
  const fakeStart: StartSandboxed = async (_host, spec) => {
    started.push(spec);
    return fakeProcess();
  };
  const fakeProcess = () => {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    stdout.end(options.stdout ?? "");
    stderr.end("");
    // Killing a fake command ends it, as killing a real sandbox does.
    let killed: (outcome: SandboxOutcome) => void = () => {};
    const kill = new Promise<SandboxOutcome>((resolve) => {
      killed = resolve;
    });
    return {
      stdin: null,
      stdout,
      stderr,
      done: Promise.race<SandboxOutcome>([
        options.done?.() ??
          Promise.resolve<SandboxOutcome>(options.outcome ?? { kind: "exited", code: 0 }),
        kill,
      ]),
      kill: () => killed({ kind: "exited", code: 137 }),
    };
  };
  /** The real runner when the test has one, recording each spec as the fake does. */
  const startWith = (real: { start: StartSandboxed } | undefined): StartSandboxed => {
    if (real === undefined) return fakeStart;
    return (host, spec, o) => {
      started.push(spec);
      return real.start(host, spec, o);
    };
  };
  const { logger } = captureLogger();
  const pipeline = createPipeline({
    db: t.db,
    rules: { set: compileRules({ owner: options.owner }) },
    definitions: definitionRegistry({
      upstream: new UpstreamPool({ vault: null, log: logger }),
      gmail: null,
      cli: {
        vault,
        sandbox: sandboxHost(options.sandbox, options.real),
        start: startWith(options.real),
        startUnsandboxed: async (spec) => {
          outside.push(spec);
          return fakeProcess();
        },
        workRoots: (orgId, agentId) => workRootsOf(t.db, orgId, agentId),
        fetch: options.fetch ?? (async () => new Response("{}", { status: 500 })),
        ...(options.paused !== undefined && { paused: options.paused }),
      },
    }),
    pauses: new SqlitePauseStore(),
    approvals: new SqliteApprovalStore(),
    log: logger,
    alerts: { raise: () => {} },
    watch: false,
  });
  const { agentId } = addAgent(
    t.db,
    { orgId: t.orgId, ownerId: t.ownerId, name: "coder" },
    new Date(),
  );
  const agent = {
    orgId: t.orgId,
    agentId,
    agentName: "coder",
    ownerId: t.ownerId,
    tokenId: "tok_1",
  };
  const root = realpathSync(mkdtempSync(join(tmpdir(), "heel-run-")));
  const repo = join(root, "repo");
  mkdirSync(repo);
  setWorkRoots(t.db, t.orgId, "coder", [root]);

  const app = new Hono();
  const deps = { db: t.db, pipeline, sandbox: options.sandbox !== false, slots: options.slots };
  // The x-test-agent header says which agent makes the call.
  app.post("/run", (c) => {
    if (c.req.header("x-test-agent") === "other") return handleRun(c, other, deps);
    return handleRun(c, agent, deps);
  });
  // A second agent of the same owner, with the same work root, for limits per agent.
  const otherId = addAgent(
    t.db,
    { orgId: t.orgId, ownerId: t.ownerId, name: "reviewer" },
    new Date(),
  ).agentId;
  setWorkRoots(t.db, t.orgId, "reviewer", [root]);
  const other = { ...agent, agentId: otherId, agentName: "reviewer", tokenId: "tok_2" };
  const run = async (
    body: Record<string, unknown>,
    as: "agent" | "other" = "agent",
    signal?: AbortSignal,
  ) => {
    const response = await app.request("/run", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-agent": as },
      body: JSON.stringify(body),
      ...(signal !== undefined && { signal }),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  return { t, agent, pipeline, started, outside, root, repo, run };
}
