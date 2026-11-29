import { NO_STANDING_APPROVALS, type StandingApprovals } from "../../src/core/rules/evaluate.ts";
import type {
  ApprovalRequest,
  ApprovalStore,
  GoverningApproval,
  GoverningStatus,
} from "../../src/gateway/pipeline/ports.ts";
import type { PauseStore, PauseTarget } from "../../src/store/pauses.ts";

/** The D4b stores, in memory: pause state and approval requests. */

export interface FakePauseScopes {
  global: boolean;
  agents: Set<string>;
  accounts: Set<string>;
  providers: Set<string>;
}

/** Pause state in memory. A real store answers inside the decision transaction. */
export class FakePauseStore implements PauseStore {
  readonly paused: FakePauseScopes = {
    global: false,
    agents: new Set(),
    accounts: new Set(),
    providers: new Set(),
  };

  find(_db: unknown, target: PauseTarget) {
    if (this.paused.global) return "global" as const;
    if (this.paused.agents.has(target.agentId)) return "agent" as const;
    if (this.paused.accounts.has(target.account)) return "account" as const;
    if (this.paused.providers.has(target.provider)) return "provider" as const;
    return null;
  }
}

export interface FakeApproval {
  id: string;
  orgId: string;
  status: GoverningStatus | "executed";
  callHash: string;
  ruleHash: string;
  request: ApprovalRequest;
}

/**
 * Approval requests in memory. TTLs are the test's business: it moves a
 * request to `expired` or `denied` itself. Unlike D4b's store, writes here
 * don't roll back with the decision transaction.
 */
export class FakeApprovalStore implements ApprovalStore {
  readonly rows: FakeApproval[] = [];
  standingApprovals: StandingApprovals = NO_STANDING_APPROVALS;
  #next = 1;

  governing(_db: unknown, orgId: string, callHash: string): GoverningApproval | null {
    const row = this.rows.findLast(
      (r) => r.orgId === orgId && r.callHash === callHash && r.status !== "executed",
    );
    if (row === undefined || row.status === "executed") return null;
    return { id: row.id, status: row.status, ruleHash: row.ruleHash };
  }

  request(_db: unknown, input: ApprovalRequest): string {
    const id = `apr_test${this.#next++}`;
    this.rows.push({
      id,
      orgId: input.call.orgId,
      status: "pending",
      callHash: input.callHash,
      ruleHash: input.ruleHash,
      request: input,
    });
    return id;
  }

  consume(_db: unknown, orgId: string, approvalId: string): void {
    const row = this.get(approvalId);
    if (row.orgId !== orgId) throw new Error(`approval ${approvalId} isn't in ${orgId}`);
    if (row.status !== "approved") throw new Error(`approval ${approvalId} is ${row.status}`);
    row.status = "executed";
  }

  standing(): StandingApprovals {
    return this.standingApprovals;
  }

  get(approvalId: string): FakeApproval {
    const row = this.rows.find((r) => r.id === approvalId);
    if (row === undefined) throw new Error(`no approval ${approvalId}`);
    return row;
  }

  /** A person's decision, or the TTL running out. */
  set(approvalId: string, status: GoverningStatus): void {
    this.get(approvalId).status = status;
  }
}
