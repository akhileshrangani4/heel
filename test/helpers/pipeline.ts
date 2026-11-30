import { and, asc, eq } from "drizzle-orm";
import { compileRulesText } from "../../src/config/rules.ts";
import type { LooksLikeJudge } from "../../src/core/hide.ts";
import type { CompiledRulesFile, Layer } from "../../src/core/rules/compile.ts";
import type { RuleSet } from "../../src/core/rules/evaluate.ts";
import type { AuthenticatedAgent } from "../../src/gateway/agent-tokens.ts";
import type { PipelineTimeouts, RulesSource } from "../../src/gateway/pipeline/context.ts";
import { createPipeline, type Pipeline } from "../../src/gateway/pipeline/pipeline.ts";
import type {
  ApprovalStore,
  CallRequest,
  DecisionAdapter,
  PipelineStage,
  ResponseAdapter,
} from "../../src/gateway/pipeline/ports.ts";
import type { PipelineResult } from "../../src/gateway/pipeline/result.ts";
import type { AdminAlert } from "../../src/notify/admin-alerts.ts";
import { hiddenFor } from "../../src/store/hidden-messages.ts";
import { newId } from "../../src/store/ids.ts";
import { LOCAL_OWNER_NAME } from "../../src/store/install.ts";
import type { PauseStore } from "../../src/store/pauses.ts";
import { auditLog } from "../../src/store/schema/audit.ts";
import { countEvents } from "../../src/store/schema/controls.ts";
import { accounts, agents } from "../../src/store/schema/org.ts";
import { FakeProvider } from "./fake-provider.ts";
import { FakeApprovalStore, FakePauseStore } from "./fake-stores.ts";
import { captureLogger } from "./log.ts";
import { addAccount, type TestStore, testStore } from "./store.ts";

/**
 * A decision pipeline over a real SQLite store, with in-memory fakes for the
 * seams other deliverables fill in: the provider definition (D9/D11/D12),
 * and the pause and approval stores (D4b).
 */

/** The owner's rules file, as heel names it in rule refs. */
export const OWNER_FILE = `rules/${LOCAL_OWNER_NAME}.yaml`;

/** A rules file holding one rule. `match` is YAML flow text, e.g. `{ action: email.send }`. */
export function oneRule(match: string, then: "allow" | "deny" | "ask" = "allow"): string {
  return `rules:\n  - match: ${match}\n    then: ${then}\n`;
}

export function compileRules(files: { org?: string; owner?: string }): RuleSet {
  return { org: orgFile(files.org), owners: ownerFiles(files.owner) };
}

function compile(yaml: string, display: string, layer: Layer): CompiledRulesFile {
  const compiled = compileRulesText(yaml, `/heel/${display}`, display, layer);
  if (!compiled.ok) throw new Error(compiled.message);
  return compiled.file;
}

function orgFile(yaml: string | undefined): CompiledRulesFile | null {
  if (yaml === undefined) return null;
  return compile(yaml, "org-rules.yaml", "org");
}

function ownerFiles(yaml: string | undefined): ReadonlyMap<string, CompiledRulesFile> {
  if (yaml === undefined) return new Map();
  return new Map([[LOCAL_OWNER_NAME, compile(yaml, OWNER_FILE, "owner")]]);
}

function startingRules(options: HarnessOptions): RuleSet | null {
  if (options.noRules === true) return null;
  return compileRules(options);
}

/** Only an omitted `args` defaults; an explicit null reaches the pipeline as sent. */
function argsOf(input: CallInput): unknown {
  if ("args" in input) return input.args;
  return {};
}

// ── the harness ─────────────────────────────────────────────────────────────

export interface HarnessOptions {
  owner?: string;
  org?: string;
  /** `heel serve --watch`. */
  watch?: boolean;
  timeouts?: Partial<PipelineTimeouts>;
  /** Start with no valid rule set, as after an invalid rules file at boot. */
  noRules?: boolean;
  /**
   * A real rules source (D2's `RulesHolder` over files) in place of the
   * harness's own; `setRules` and `rules` then don't reach the pipeline.
   */
  rulesSource?: RulesSource;
  /**
   * D4b's SQLite stores in place of the in-memory fakes; the harness's
   * `pauses` and `approvals` then don't reach the pipeline.
   */
  pauseStore?: PauseStore;
  approvalStore?: ApprovalStore;
  /** Decision adapters, in chain order. */
  adapters?: readonly DecisionAdapter[];
  /** Response adapters, in chain order. */
  responseAdapters?: readonly ResponseAdapter[];
  /** The `looks_like` judge; omitted, the pipeline's fail-closed default. */
  looksLike?: LooksLikeJudge;
}

export interface CallInput {
  agent?: AuthenticatedAgent;
  account?: string;
  tool?: string;
  args?: unknown;
  runId?: unknown;
  surface?: CallRequest["surface"];
  /** The agent's own reason (`heel_reason`). */
  reason?: string;
}

/** The fake clock the pipeline reads; tests move it explicitly. */
export interface TestClock {
  now: Date;
  advance(ms: number): void;
}

export type AuditRow = typeof auditLog.$inferSelect;
export type CountRow = typeof countEvents.$inferSelect;

export interface PipelineHarness {
  t: TestStore;
  agent: AuthenticatedAgent;
  provider: FakeProvider;
  pauses: FakePauseStore;
  approvals: FakeApprovalStore;
  rules: { set: RuleSet | null };
  clock: TestClock;
  /** Stages in the order the pipeline entered them, across every call. */
  stages: PipelineStage[];
  /** Approval ids the pipeline asked to notify about. */
  notified: string[];
  /** The verdict of each row in the owner's log of hidden messages, sorted. */
  readonly hidden: string[];
  /** Admin alerts the pipeline raised. */
  alerts: AdminAlert[];
  /** Every log line written so far, as JSON lines. */
  logs(): string;
  pipeline: Pipeline;
  /** One call through the pipeline; defaults to `send` on `gmail-work` over MCP. */
  call(input?: CallInput): Promise<PipelineResult>;
  addAgent(name: string): AuthenticatedAgent;
  setRules(files: { org?: string; owner?: string }): void;
  audit(): AuditRow[];
  counts(): CountRow[];
  /** Providers with no definition in this harness. */
  undefinedProviders: Set<string>;
}

/** Accounts every harness starts with, all owned by the local owner. */
export const HARNESS_ACCOUNTS = {
  "gmail-work": "gmail",
  "gmail-personal": "gmail",
  github: "github",
  notion: "notion",
} as const;

export function pipelineHarness(options: HarnessOptions = {}): PipelineHarness {
  const t = testStore();
  for (const [alias, provider] of Object.entries(HARNESS_ACCOUNTS)) {
    addAccount(t, alias, provider);
  }
  const addAgent = (name: string): AuthenticatedAgent => {
    const agentId = newId("agent");
    t.db
      .insert(agents)
      .values({ id: agentId, orgId: t.orgId, ownerId: t.ownerId, name, createdAt: new Date() })
      .run();
    return { orgId: t.orgId, agentId, agentName: name, ownerId: t.ownerId, tokenId: "tok_test" };
  };
  const agent = addAgent("inbox-bot");

  const provider = new FakeProvider();
  const pauses = new FakePauseStore();
  const approvals = new FakeApprovalStore();
  const rules: { set: RuleSet | null } = {
    set: startingRules(options),
  };
  const start = new Date("2026-11-13T09:00:00.000Z");
  const clock: TestClock = {
    now: start,
    advance(ms) {
      clock.now = new Date(clock.now.getTime() + ms);
    },
  };
  const stages: PipelineStage[] = [];
  const notified: string[] = [];
  const alerts: AdminAlert[] = [];
  const undefinedProviders = new Set<string>(["notion"]);
  const { logger, output } = captureLogger();

  const pipeline = createPipeline({
    db: t.db,
    rules: options.rulesSource ?? rules,
    definitions: {
      forAccount: (account) => {
        if (undefinedProviders.has(account.provider)) return null;
        return provider.definition();
      },
    },
    pauses: options.pauseStore ?? pauses,
    approvals: options.approvalStore ?? approvals,
    log: logger,
    alerts: { raise: (alert) => alerts.push(alert) },
    watch: options.watch ?? false,
    now: () => clock.now,
    ...(options.timeouts !== undefined && { timeouts: options.timeouts }),
    onApprovalRequested: (id) => notified.push(id),
    trace: (stage) => stages.push(stage),
    ...(options.adapters !== undefined && { adapters: options.adapters }),
    ...(options.responseAdapters !== undefined && { responseAdapters: options.responseAdapters }),
    ...(options.looksLike !== undefined && { looksLike: options.looksLike }),
  });

  return {
    t,
    agent,
    provider,
    pauses,
    approvals,
    rules,
    clock,
    stages,
    notified,
    get hidden() {
      return hiddenFor(t.db, t.ownerId, clock.now)
        .map((row) => row.verdict)
        .sort();
    },
    alerts,
    logs: output,
    pipeline,
    undefinedProviders,
    addAgent,
    call: (input = {}) =>
      pipeline.run({
        agent: input.agent ?? agent,
        surface: input.surface ?? "mcp",
        account: input.account ?? "gmail-work",
        tool: input.tool ?? "send",
        args: argsOf(input),
        ...(input.runId !== undefined && { runId: input.runId }),
        ...(input.reason !== undefined && { reason: input.reason }),
      }),
    setRules: (files) => {
      rules.set = compileRules(files);
    },
    audit: () => t.db.select().from(auditLog).orderBy(asc(auditLog.id)).all(),
    counts: () => t.db.select().from(countEvents).orderBy(asc(countEvents.id)).all(),
  };
}

/** Marks an account as needing its OAuth grant reconnected. */
export function markReconnectRequired(h: PipelineHarness, alias: string): void {
  h.t.db
    .update(accounts)
    .set({ status: "reconnect_required" })
    .where(and(eq(accounts.orgId, h.t.orgId), eq(accounts.alias, alias)))
    .run();
}
