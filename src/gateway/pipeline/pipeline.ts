import { accountNeed } from "../../core/account-needs.ts";
import type { Call, Surface } from "../../core/call.ts";
import { hidingFor, UNSURE_JUDGE } from "../../core/hide.ts";
import { SINGLE_ITEM } from "../../core/items.ts";
import type { CompiledRule } from "../../core/rules/compile.ts";
import { hideEntriesFor } from "../../core/rules/evaluate.ts";
import { factsOf } from "../../core/rules/facts.ts";
import { parseRunId } from "../../core/run-id.ts";
import { compileGrant } from "../../grants/compile.ts";
import { mayUseAccount } from "../../store/account-access.ts";
import { appendAudit } from "../../store/audit.ts";
import { findAccount } from "../../store/directory.ts";
import type { GrantRow } from "../../store/grants.ts";
import { findPerson } from "../../store/people.ts";
import { withDeadline } from "../../util/deadline.ts";
import { errorShape } from "../../util/error-shape.ts";
import { checkAdapterNames, respond } from "./adapters.ts";
import {
  DEFAULT_PIPELINE_TIMEOUTS,
  logContext,
  type PipelineContext,
  type PipelineDeps,
  type PipelineTimeouts,
} from "./context.ts";
import { decideWithState, pauseTarget } from "./decide.ts";
import { type Attempt, denyUnrepresentable, failClosed, track } from "./fail-closed.ts";
import { hiddenLog } from "./hidden-log.ts";
import { NormalizationContractError, normalizationViolations, normalize } from "./normalize.ts";
import {
  type CallRequest,
  CredentialRejectedError,
  KeyLacksAccessError,
  keyRejectedMessage,
  type PipelineStage,
  ResponseUnparseableError,
  UpstreamError,
} from "./ports.ts";
import { ACCOUNT_NEED_DETAIL, type PipelineDenyReason, type PipelineResult } from "./result.ts";

/**
 * The single decision pipeline every surface calls. The surface has already authenticated the agent token
 * (step 1); `run` takes it from there:
 *
 * 2. account and pause: the account must exist and be usable by the agent's
 *    owner, and no pause may cover the call;
 * 3. normalize through the provider definition (its reads may deny);
 * 4. hard denies the definition applies while normalizing;
 * 5–7. in one `BEGIN IMMEDIATE` transaction: pause again, the approval that
 *    governs this call hash, rules with counts and lazily resolved state
 *    checks, the decision, the count reservation and the audit row;
 * 8. execute, with the credential the definition attaches;
 * 9. hide, before the result reaches the agent.
 *
 * Decision adapters (core/adapters.ts) join step 7 when any are configured:
 * once the rules would let a call run or ask about it, every adapter is
 * consulted outside the transaction, and any deny stops the call. Response
 * adapters run after step 9 and can withhold the result.
 *
 * Every failure before execution denies (`internal` when nothing more
 * specific applies). A failure after the request may have reached the
 * upstream is `upstream_outcome_unknown`: the items stay counted and heel
 * never retries.
 */

export interface Pipeline {
  run(request: CallRequest): Promise<PipelineResult>;
}

export function createPipeline(deps: PipelineDeps): Pipeline {
  return new DecisionPipeline(deps);
}

/** The provider recorded for a call whose account doesn't resolve. */
export const UNKNOWN_PROVIDER = "unknown";

class DecisionPipeline implements Pipeline {
  /** Intent grants compiled once each, by id; a grant's match never changes after signing. */
  readonly #grantRules = new Map<string, CompiledRule | null>();

  #grantRule(row: GrantRow): CompiledRule | null {
    let rule = this.#grantRules.get(row.id);
    if (rule === undefined) {
      // Validated when signed; one that no longer compiles allows nothing.
      rule = null;
      try {
        const compiled = compileGrant(row.match, { id: row.id });
        if (compiled.ok) rule = compiled.rule;
        else
          this.#deps.log.error(
            { grant: row.id, code: compiled.code, problem: compiled.message },
            "grant didn't compile",
          );
      } catch (error) {
        this.#deps.log.error({ grant: row.id, error: errorShape(error) }, "grant didn't compile");
      }
      this.#grantRules.set(row.id, rule);
    }
    return rule;
  }

  readonly #deps: PipelineDeps;
  readonly #timeouts: PipelineTimeouts;
  readonly #now: () => Date;
  readonly #ctx: PipelineContext;

  constructor(deps: PipelineDeps) {
    this.#deps = deps;
    this.#timeouts = { ...DEFAULT_PIPELINE_TIMEOUTS, ...deps.timeouts };
    this.#now = deps.now ?? (() => new Date());
    checkAdapterNames(
      "decision",
      (deps.adapters ?? []).map((adapter) => adapter.name),
    );
    checkAdapterNames(
      "response",
      (deps.responseAdapters ?? []).map((adapter) => adapter.name),
    );
    this.#ctx = {
      deps,
      timeouts: this.#timeouts,
      now: this.#now,
      trace: (stage) => this.#trace(stage),
      grantRule: (row) => this.#grantRule(row),
    };
  }

  async run(request: CallRequest): Promise<PipelineResult> {
    const attempt: Attempt = { call: null, hash: null, executing: false };
    try {
      return await this.#run(request, attempt);
    } catch (error) {
      return failClosed(this.#ctx, request, attempt, error);
    }
  }

  async #run(request: CallRequest, attempt: Attempt): Promise<PipelineResult> {
    const { db, log } = this.#deps;
    const { agent } = request;
    const runId = this.#runId(request);
    let call: Call = {
      orgId: agent.orgId,
      agentId: agent.agentId,
      ownerId: agent.ownerId,
      ...(runId !== undefined && { runId }),
      ...(request.scriptId !== undefined && { scriptId: request.scriptId }),
      surface: request.surface,
      account: request.account,
      provider: UNKNOWN_PROVIDER,
      tool: request.tool,
      args: request.args,
      items: SINGLE_ITEM,
    };
    // The provider isn't part of the identity, so this hash holds until normalization rewrites.
    const identity = track(attempt, call);
    if (!identity.ok) return denyUnrepresentable(this.#ctx, request, attempt);
    const identityHash = identity.hash;

    this.#trace("account");
    const account = findAccount(db, agent.orgId, request.account);
    // An agent may use an account only if its owner may.
    if (account === null || !mayUseAccount(db, account, agent.ownerId)) {
      return this.#deny(call, identityHash, "account_unavailable");
    }
    call = { ...call, provider: account.provider };
    attempt.call = call;
    const owner = findPerson(db, agent.orgId, agent.ownerId)?.name ?? null;
    if (owner === null) throw new Error("the agent's owner is not a user in its org");

    this.#trace("pause");
    const scope = this.#deps.pauses.find(db, pauseTarget(call));
    if (scope !== null) {
      appendAudit(
        db,
        { kind: "paused", call, callHash: identityHash, pauseScope: scope },
        this.#now(),
      );
      return { status: "paused", scope };
    }
    const need = accountNeed(account.status);
    if (need !== null) return this.#deny(call, identityHash, need, ACCOUNT_NEED_DETAIL[need]);
    const definition = this.#deps.definitions.forAccount(account);
    if (definition === null) return this.#deny(call, identityHash, "provider_unavailable");
    // One rule set decides the whole call, even if a reload lands mid-call.
    const set = this.#deps.rules.set;
    if (set === null) return this.#deny(call, identityHash, "rules_unavailable");
    const hide = hidingFor(
      hideEntriesFor(set, account.ownerName),
      this.#deps.looksLike ?? UNSURE_JUDGE,
      hiddenLog({ ...this.#deps, now: this.#now }, account),
    );

    this.#trace("normalize");
    const normalized = await normalize(this.#ctx, definition, call, hide);
    if (!normalized.ok) {
      return this.#deny(call, identityHash, normalized.reason, normalized.detail);
    }
    const violations = normalizationViolations(call, normalized.call);
    if (violations.length > 0) throw new NormalizationContractError(violations);
    call = normalized.call;
    // The approval key covers the arguments as they will run (I-52).
    const tracked = track(attempt, call);
    if (!tracked.ok) return denyUnrepresentable(this.#ctx, request, attempt);
    const { hash } = tracked;

    const decided = await decideWithState(this.#ctx, definition, {
      call,
      hash,
      facts: factsOf(call, agent.agentName),
      set,
      owner,
      states: new Map(),
      adapters: new Map(),
      reason: request.reason ?? null,
      script: request.script ?? null,
      noAsk: request.noAsk === true,
      client: clientFor(request.surface, agent.clientName ?? null),
    });
    if (decided.kind === "final") {
      if (decided.requestedApprovalId !== undefined) {
        this.#notify(decided.requestedApprovalId);
      }
      return decided.result;
    }

    attempt.executing = true;
    this.#trace("execute");
    let result: unknown;
    try {
      result = await withDeadline(
        definition.executeTimeoutMs ?? this.#timeouts.upstreamMs,
        (signal) => definition.execute(call, signal),
        request.signal,
      );
    } catch (error) {
      if (error instanceof CredentialRejectedError) {
        const message = keyRejectedMessage(error.service, call.account);
        log.warn(logContext(call), message);
        return { status: "upstream_error", upstreamStatus: 401, body: error.body, message };
      }
      if (error instanceof UpstreamError) {
        const hint = error instanceof KeyLacksAccessError && { message: error.hint(call.account) };
        return {
          status: "upstream_error",
          upstreamStatus: error.status,
          body: error.body,
          ...hint,
        };
      }
      log.warn(
        { ...logContext(call), error: errorShape(error) },
        "upstream outcome unknown; the call stays counted and is not retried",
      );
      return { status: "upstream_outcome_unknown" };
    }

    if (definition.hide === undefined) return respond(this.#ctx, call, result, decided.via);
    this.#trace("hide");
    const filter = definition.hide.bind(definition);
    let visible: unknown;
    try {
      visible = await withDeadline(this.#timeouts.upstreamMs, () => filter(call, result, hide));
    } catch (error) {
      // The call ran, but an unfiltered result never reaches the agent.
      const reason = hideFailure(error);
      log.error(
        { ...logContext(call), reason, error: errorShape(error) },
        "result withheld: hiding failed after the call ran",
      );
      return { status: "denied", reason, rule: null, executed: true };
    }
    return respond(this.#ctx, call, visible, decided.via);
  }

  #runId(request: CallRequest): string | undefined {
    const parsed = parseRunId(request.runId);
    if (parsed.kind === "invalid") {
      // Ignored, never echoed: the call proceeds as one with no run id.
      this.#deps.log.warn(
        { agentId: request.agent.agentId, surface: request.surface, problem: parsed.problem },
        "run id ignored",
      );
    }
    if (parsed.kind === "valid") return parsed.runId;
    return undefined;
  }

  #deny(call: Call, hash: string, reason: PipelineDenyReason, detail?: string): PipelineResult {
    appendAudit(
      this.#deps.db,
      { kind: "deny", call, callHash: hash, rule: null, reason },
      this.#now(),
    );
    return { status: "denied", reason, rule: null, ...(detail !== undefined && { detail }) };
  }

  #notify(approvalId: string): void {
    try {
      this.#deps.onApprovalRequested?.(approvalId);
    } catch (error) {
      // The request is committed and listed on the approval page; only the nudge failed.
      this.#deps.log.error(
        { approvalId, error: errorShape(error) },
        "approval notification failed",
      );
    }
  }

  #trace(stage: PipelineStage): void {
    this.#deps.trace?.(stage);
  }
}

/**
 * Pure: the MCP client to record on a call's approval. The client an agent
 * names in `initialize` is stored on its token, so it is only true of MCP
 * and code-mode calls; an HTTP proxy request or a `heel run` command with the
 * same token records none, and the approval page names its surface instead.
 */
export function clientFor(surface: Surface, mcpClient: string | null): string | null {
  if (surface === "mcp" || surface === "code") return mcpClient;
  return null;
}

function hideFailure(error: unknown): PipelineDenyReason {
  if (error instanceof ResponseUnparseableError) return "response_unparseable";
  return "internal";
}
