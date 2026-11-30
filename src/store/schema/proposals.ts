import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { createdAt, sqlList } from "./columns.ts";
import { accounts, agents, orgs, users } from "./org.ts";

/** What an agent asks its owner for: rules it proposes, and connections it requests. */

export const RULE_PROPOSAL_STATUSES = [
  "pending",
  "applied",
  "rejected",
  "superseded",
  "expired",
] as const;
export type RuleProposalStatus = (typeof RULE_PROPOSAL_STATUSES)[number];

/** Who drafted a proposal: its agent, or heel from the owner's own decisions. */
export const RULE_PROPOSAL_ORIGINS = ["agent", "heel"] as const;
export type RuleProposalOrigin = (typeof RULE_PROPOSAL_ORIGINS)[number];

/**
 * Rules an agent proposed for its owner's file. An agent can
 * only add rules, and only to its owner's file; the owner applies them with a
 * passkey. Rows are never edited after they're decided, so they are also the
 * history of who proposed which rules and who applied them.
 */
export const ruleProposals = sqliteTable(
  "rule_proposals",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    /** Whose rules file the rules would go into: always the proposing agent's owner. */
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    /** The proposed rules, as validated objects; heel writes the YAML, never the agent. */
    rules: text("rules", { mode: "json" }).$type<ProposedRule[]>().notNull(),
    /** Hide entries to add to the file's `hide:` list; each only hides more from agents. */
    hide: text("hide", { mode: "json" }).$type<ProposedHide[]>().notNull().default([]),
    /** Directories the agent asks `heel run` to work in, added to its own; never another agent's. */
    workdirs: text("workdirs", { mode: "json" }).$type<ProposedWorkdir[]>().notNull().default([]),
    /** The agent's own words on why, shown as its claim; for heel's own, the evidence. */
    reason: text("reason"),
    /**
     * `heel` when heel drafted it from the owner's decisions: `agentId`
     * is then the agent the decisions were about, not one that asked.
     */
    origin: text("origin", { enum: RULE_PROPOSAL_ORIGINS }).notNull().default("agent"),
    status: text("status", { enum: RULE_PROPOSAL_STATUSES }).notNull(),
    createdAt: createdAt(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    decidedBy: text("decided_by").references(() => users.id),
    decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
    /**
     * The connection request the owner approved it with, under one passkey;
     * null when it was added on its own page. Links the two decisions.
     */
    requestId: text("request_id"),
  },
  (t) => [
    index("rule_proposals_owner_status").on(t.ownerId, t.status),
    check("rule_proposals_status", sql`"status" IN (${sqlList(RULE_PROPOSAL_STATUSES)})`),
    check("rule_proposals_origin", sql`"origin" IN (${sqlList(RULE_PROPOSAL_ORIGINS)})`),
  ],
);

/** One rule an agent proposed, with its one-line why. */
export interface ProposedRule {
  rule: Record<string, unknown>;
  why: string | null;
  /**
   * The hash of the owner rule it goes right before, for heel's suggestions:
   * the rule that asked. Absent: first in the file, as agents' go.
   */
  before?: string;
}

/** One hide entry an agent proposed, with its one-line why. */
export interface ProposedHide {
  entry: Record<string, unknown>;
  why: string | null;
}

/** One directory an agent proposed for its own `heel run`, with its why. */
export interface ProposedWorkdir {
  path: string;
  why: string | null;
}

export const AGENT_REQUEST_KINDS = ["connection", "rename"] as const;
export type AgentRequestKind = (typeof AGENT_REQUEST_KINDS)[number];

/**
 * `connected`: the owner connected the same name and service another way
 * (`heel connect`, Connections), so the request closed with no passkey
 * decision on it. `approved` is only ever a passkey decision (I-56).
 */
export const AGENT_REQUEST_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "superseded",
  "expired",
  "connected",
] as const;
export type AgentRequestStatus = (typeof AGENT_REQUEST_STATUSES)[number];

/** What a connection request asks for; never a credential. */
export interface ConnectionRequestDetails {
  /** A built-in sign-in service, or `mcp` for a remote MCP server. */
  provider: string;
  alias: string;
  /** For `mcp`: the server's URL, and whether it wants OAuth sign-in. */
  url?: string;
  oauth?: boolean;
}

/** What a rename request asks for: the agent's name when it asked, and the name it wants. */
export interface RenameRequestDetails {
  from: string;
  to: string;
}

/** What a request asks for; its `kind` says which. */
export type AgentRequestDetails = ConnectionRequestDetails | RenameRequestDetails;

/**
 * Something an agent asks its owner to set up: a connection, or a new name
 * for itself. It waits for the owner, who approves with a passkey. Nothing is
 * created and nothing the agent named is contacted before that. Rows are
 * never changed once decided, so they are the history too.
 */
export const agentRequests = sqliteTable(
  "agent_requests",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    /** Who decides: always the requesting agent's owner. */
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    kind: text("kind", { enum: AGENT_REQUEST_KINDS }).notNull(),
    details: text("details", { mode: "json" }).$type<AgentRequestDetails>().notNull(),
    /** The agent's own words on why, shown as its claim. */
    why: text("why"),
    status: text("status", { enum: AGENT_REQUEST_STATUSES }).notNull(),
    createdAt: createdAt(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    decidedBy: text("decided_by").references(() => users.id),
    decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
    /** What approving made: the account's id. */
    accountId: text("account_id").references(() => accounts.id),
  },
  (t) => [
    index("agent_requests_owner_status").on(t.ownerId, t.status),
    index("agent_requests_agent_status").on(t.agentId, t.status),
    check("agent_requests_kind", sql`"kind" IN (${sqlList(AGENT_REQUEST_KINDS)})`),
    check("agent_requests_status", sql`"status" IN (${sqlList(AGENT_REQUEST_STATUSES)})`),
  ],
);
