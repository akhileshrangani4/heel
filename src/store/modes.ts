import { and, eq } from "drizzle-orm";
import { type Mode, strictest } from "../core/modes.ts";
import type { HeelDb, HeelTx } from "./db.ts";
import { modeChanges, modes } from "./schema/controls.ts";

/**
 * Rollout modes in SQLite. The org default is the row with an empty
 * `owner_id`; an owner may also have their own row. The pipeline reads the
 * mode once per call, inside its decision transaction, so a switch applies
 * from the next call on. Every switch is recorded in `mode_changes`.
 */

/** The org-wide default's `owner_id`. */
export const ORG_DEFAULT = "";

/**
 * The mode for one owner's calls: the strictest of the org default and the
 * owner's own row, where a missing org default is `fallback` (`enforce`, or
 * `shadow` under `--watch`). So an owner's row can only tighten what the org
 * runs at, whether or not the org row was ever stored.
 */
export function modeFor(db: HeelDb | HeelTx, orgId: string, ownerId: string, fallback: Mode): Mode {
  const org = storedMode(db, orgId, ORG_DEFAULT) ?? fallback;
  if (ownerId === ORG_DEFAULT) return strictest([org], fallback);
  const own = storedMode(db, orgId, ownerId);
  if (own === null) return strictest([org], fallback);
  return strictest([org, own], fallback);
}

/** The stored mode of one row (the org default, or one owner's), or null when unset. */
export function storedMode(db: HeelDb | HeelTx, orgId: string, ownerId: string): Mode | null {
  return (
    db
      .select({ mode: modes.mode })
      .from(modes)
      .where(and(eq(modes.orgId, orgId), eq(modes.ownerId, ownerId)))
      .get()?.mode ?? null
  );
}

/** Sets a row's mode and records the switch; `from` is the row's stored mode, `enforce` when unset. */
export function setMode(
  db: HeelDb,
  input: { orgId: string; ownerId: string; mode: Mode; by: string; at: Date },
): void {
  db.transaction((tx) => {
    const from = storedMode(tx, input.orgId, input.ownerId) ?? "enforce";
    tx.insert(modes)
      .values({
        orgId: input.orgId,
        ownerId: input.ownerId,
        mode: input.mode,
        setBy: input.by,
        setAt: input.at,
      })
      .onConflictDoUpdate({
        target: [modes.orgId, modes.ownerId],
        set: { mode: input.mode, setBy: input.by, setAt: input.at },
      })
      .run();
    tx.insert(modeChanges)
      .values({
        orgId: input.orgId,
        ownerId: input.ownerId,
        from,
        to: input.mode,
        changedBy: input.by,
        changedAt: input.at,
      })
      .run();
  });
}
