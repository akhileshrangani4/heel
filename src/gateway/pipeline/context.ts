import type { Logger } from "pino";
import type { Call } from "../../core/call.ts";
import type { LooksLikeJudge } from "../../core/hide.ts";
import type { CompiledRule } from "../../core/rules/compile.ts";
import type { RuleSet } from "../../core/rules/evaluate.ts";
import type { AdminAlerts } from "../../notify/admin-alerts.ts";
import type { HeelDb } from "../../store/db.ts";
import type { GrantRow } from "../../store/grants.ts";
import type { PauseStore } from "../../store/pauses.ts";
import type { DigestBytes, SealBytes } from "./hidden-log.ts";
import type {
  ApprovalStore,
  DecisionAdapter,
  DefinitionRegistry,
  PipelineStage,
  ResponseAdapter,
} from "./ports.ts";

/** What a decision pipeline is built from, and what it hands each step of a run. */

export interface PipelineTimeouts {
  /** Each state lookup (`all_in_thread`, `checks`): 5 s. */
  stateCheckMs: number;
  /**
   * Each upstream exchange: the call itself (60 s), and
   * the provider reads normalizing and hiding need, which talk to the same
   * upstream.
   */
  upstreamMs: number;
  /** Each decision or response adapter's answer: 5 s, the same as a state lookup. */
  adapterMs: number;
}

export const DEFAULT_PIPELINE_TIMEOUTS: PipelineTimeouts = {
  stateCheckMs: 5_000,
  upstreamMs: 60_000,
  adapterMs: 5_000,
};

/** Where the rules in force come from; `RulesHolder` is one. */
export interface RulesSource {
  readonly set: RuleSet | null;
}

export interface PipelineDeps {
  db: HeelDb;
  rules: RulesSource;
  definitions: DefinitionRegistry;
  pauses: PauseStore;
  approvals: ApprovalStore;
  log: Logger;
  /**
   * Where a store failure that denied a call is raised. A throw is logged;
   * the call stays denied.
   */
  alerts: AdminAlerts;
  /**
   * `heel serve --watch`: the mode is `shadow` wherever no mode is stored.
   * A stored mode, set on the human plane, takes precedence.
   */
  watch: boolean;
  now?: () => Date;
  timeouts?: Partial<PipelineTimeouts>;
  /**
   * Called once a new pending request has committed (never for a repeat
   * that joins one, I-51). Approvers are notified from here; a throw is
   * logged and the request stays pending.
   */
  onApprovalRequested?: (approvalId: string) => void;
  /** Called as each stage starts. */
  trace?: (stage: PipelineStage) => void;
  /** Checks beside the rules, in chain order. They can only tighten. */
  adapters?: readonly DecisionAdapter[];
  /** Checks on an allowed call's result after hiding, in chain order. */
  responseAdapters?: readonly ResponseAdapter[];
  /**
   * Judges `looks_like` hide entries. Without one, every message such an
   * entry covers is hidden (I-44).
   */
  looksLike?: LooksLikeJudge;
  /**
   * Seals a hidden message's sender and subject for the owner's log, on
   * accounts heel can't look a message up in (ADR 0010): `Vault.sealBytes`.
   * Without it, those rows keep only the message id.
   */
  sealHidden?: SealBytes;
  /** Stands in for an item id heel couldn't read in that log: `Vault.digestBytes`. */
  digestHidden?: DigestBytes;
}

/**
 * What each step of a run is handed: the pipeline's dependencies with its
 * defaults filled in. The pipeline builds one when it's created.
 */
export interface PipelineContext {
  readonly deps: PipelineDeps;
  readonly timeouts: PipelineTimeouts;
  readonly now: () => Date;
  readonly trace: (stage: PipelineStage) => void;
  /** An intent grant's rule, compiled once per pipeline; null when it no longer compiles. */
  readonly grantRule: (row: GrantRow) => CompiledRule | null;
}

/** What a log line may say about a call: who and where, never its arguments. */
export function logContext(call: Call): Record<string, string> {
  return { agentId: call.agentId, surface: call.surface, account: call.account };
}
