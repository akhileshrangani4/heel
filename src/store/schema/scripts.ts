import { sql } from "drizzle-orm";
import {
  blob,
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { createdAt, sqlList } from "./columns.ts";
import { agents, orgs, users } from "./org.ts";

/** One call a script made, as `run_code` reports it; kept with a parked script. */
export interface ParkedCall {
  account: string;
  tool: string;
  decision: string;
}

/**
 * A code-mode script parked at a call that asked for approval. The agent resumes it with `run_code({ resume })` once the
 * approval is decided; the parked call then runs through the pipeline again,
 * so the approval, not this row, decides it. The snapshot is Monty's dump of
 * the suspended script, which holds whatever it already read, so it is sealed
 * with the vault's key, bound to this row and its agent. A row is deleted
 * when it's resumed, and is useless after `expiresAt` (its approval's).
 */
export const parkedScripts = sqliteTable(
  "parked_scripts",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    /** The approval the parked call is waiting on. */
    approvalId: text("approval_id").notNull(),
    /** The script's run id, so per-run counts carry on after it resumes. */
    runId: text("run_id"),
    reason: text("reason"),
    /** Calls the script made before it parked, the parked one last; heel's 200-call limit counts them. */
    calls: text("calls", { mode: "json" }).$type<ParkedCall[]>().notNull(),
    /** heel's id for the script, kept across the park, so its calls stay grouped on Activity. */
    scriptId: text("script_id"),
    /** The script's code, so an ask later in a resumed script still shows the approver its script. */
    code: text("code").notNull().default(""),
    /** A hash of the modules the script ran against; a resume against different ones is refused. */
    modulesHash: text("modules_hash").notNull(),
    snapshot: blob("snapshot", { mode: "buffer" }).notNull(),
    createdAt: createdAt(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("parked_scripts_agent").on(t.agentId)],
);

export const BACKGROUND_SCRIPT_STATUSES = [
  "running",
  "parked",
  "completed",
  "error",
  "paused",
  "stopped",
  "ended",
] as const;
export type BackgroundScriptStatus = (typeof BACKGROUND_SCRIPT_STATUSES)[number];

/**
 * A code-mode script run in the background: started
 * by `run_code({ background: true })`, run by heel without a request held
 * open, followed with `heel_status({ script_id })`. The id is the script's
 * own (`scr_`). An agent has at most one running or parked at a time. What
 * it printed and returned holds what it read, so `result` is sealed with
 * the vault's key and readable only by the agent that started it.
 */
export const backgroundScripts = sqliteTable(
  "background_scripts",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id),
    /** The token that started it: heel checks it's still good before each call, and resumes as it. */
    tokenId: text("token_id").notNull(),
    status: text("status", { enum: BACKGROUND_SCRIPT_STATUSES }).notNull(),
    /** While parked: the approval it waits on, and its parked script. */
    approvalId: text("approval_id"),
    parkedId: text("parked_id"),
    /** How many calls it has made, for the owner's list. */
    calls: integer("calls").notNull().default(0),
    /** Once it ends: `{ stdout, output, calls, error }`, sealed. */
    result: blob("result", { mode: "buffer" }),
    startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    /** Its result is kept until then. */
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    index("background_scripts_owner").on(t.ownerId),
    // One running or parked script per agent, held by the database, not by memory.
    uniqueIndex("background_scripts_one_active")
      .on(t.agentId)
      .where(sql`"status" IN ('running', 'parked')`),
    check("background_scripts_status", sql`"status" IN (${sqlList(BACKGROUND_SCRIPT_STATUSES)})`),
  ],
);
