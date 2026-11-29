import { sql } from "drizzle-orm";
import { check, index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { PAUSE_SCOPES, type PauseScope } from "../../core/call.ts";
import { MODES, type Mode } from "../../core/modes.ts";
import { sqlList } from "./columns.ts";
import { agents, orgs } from "./org.ts";

/** What holds agents back besides rules: counts, pauses and rollout modes. */

/**
 * One row per call heel let run, written in the decision transaction. Kept 7 days; never refunded.
 */
export const countEvents = sqliteTable(
  "count_events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    /** Agent-supplied run id; scoped to `agent_id`. */
    runId: text("run_id"),
    /** The call's plain rule fields (account, action, repo, …) that count conditions match on. */
    fields: text("fields", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    items: integer("items").notNull(),
    at: integer("at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    index("count_events_agent_at").on(t.agentId, t.at),
    index("count_events_agent_run").on(t.agentId, t.runId),
  ],
);

/**
 * Active pauses. A row means "paused" and resume deletes it. `target` is the
 * agent id, account alias or provider, and "" for the global scope.
 */
export const pauses = sqliteTable(
  "pauses",
  {
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    scope: text("scope").$type<PauseScope>().notNull(),
    target: text("target").notNull(),
    pausedBy: text("paused_by").notNull(),
    pausedAt: integer("paused_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.scope, t.target] }),
    check("pauses_scope", sql`"scope" IN (${sqlList(PAUSE_SCOPES)})`),
    // The global pause has no target; every other scope names one.
    check("pauses_target", sql`("scope" = 'global') = ("target" = '')`),
  ],
);

/**
 * Rollout modes set on the human plane: one row for the org's default
 * (`owner_id` empty) and one per owner who has their own. With no row the
 * mode is `enforce`, or `shadow` under `heel serve --watch`. The strictest
 * row that applies wins.
 */
export const modes = sqliteTable(
  "modes",
  {
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    /** Empty for the org-wide default. */
    ownerId: text("owner_id").notNull(),
    mode: text("mode").$type<Mode>().notNull(),
    setBy: text("set_by").notNull(),
    setAt: integer("set_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.ownerId] }),
    check("modes_mode", sql`"mode" IN (${sqlList(MODES)})`),
  ],
);

/** Every mode switch, in order: who changed what, from what, and when. */
export const modeChanges = sqliteTable(
  "mode_changes",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    ownerId: text("owner_id").notNull(),
    from: text("from_mode").$type<Mode>().notNull(),
    to: text("to_mode").$type<Mode>().notNull(),
    changedBy: text("changed_by").notNull(),
    changedAt: integer("changed_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("mode_changes_org_at").on(t.orgId, t.changedAt)],
);
