import { and, count, eq, isNull } from "drizzle-orm";
import type { Failure } from "../util/result.ts";
import type { HeelDb, HeelQuery } from "./db.ts";
import { newId } from "./ids.ts";
import { passkeys, users } from "./schema/org.ts";

/**
 * The people on one heel. With a sign-in provider, people
 * join by signing in. Without one, an admin adds a person by name (`heel user
 * add`, or the People page) and gives them an enrollment link for their
 * passkey. A new person is a member: they own their own agents, accounts and
 * rules file (`rules/<name>.yaml`), and see nobody else's.
 */

/** A name heel can use for a person, and their rules file: lower-case, starting with a letter. */
const NAME = /^[a-z][a-z0-9._-]{0,63}$/;

export function personNameProblem(name: string): string | null {
  if (NAME.test(name)) return null;
  return "A name is 1 to 64 lower-case letters, digits, '.', '_' or '-', starting with a letter.";
}

type AddedPerson = { ok: true; id: string } | Failure<"invalid_name" | "name_taken">;

/** Adds a member by name. Names are unique without regard to case, since each names a file. */
export function addPerson(db: HeelDb, orgId: string, name: string, now: Date): AddedPerson {
  const problem = personNameProblem(name);
  if (problem !== null) return { ok: false, code: "invalid_name", message: problem };
  return db.transaction((tx): AddedPerson => {
    const taken = tx
      .select({ name: users.name })
      .from(users)
      .where(eq(users.orgId, orgId))
      .all()
      .some((u) => u.name.toLowerCase() === name);
    if (taken) {
      return { ok: false, code: "name_taken", message: `Someone here is already named ${name}.` };
    }
    const id = newId("user");
    tx.insert(users)
      .values({ id, orgId, name, role: "member", oidcSubject: null, createdAt: now })
      .run();
    return { ok: true, id };
  });
}

export interface PersonView {
  id: string;
  name: string;
  role: "admin" | "member";
  email: string | null;
  disabled: boolean;
  passkeys: number;
}

/** Everyone on this heel, by name. */
export function listPeople(db: HeelQuery, orgId: string): PersonView[] {
  const keys = new Map(
    db
      .select({ userId: passkeys.userId, n: count() })
      .from(passkeys)
      .groupBy(passkeys.userId)
      .all()
      .map((row) => [row.userId, row.n]),
  );
  return db
    .select({
      id: users.id,
      name: users.name,
      role: users.role,
      email: users.email,
      disabledAt: users.disabledAt,
    })
    .from(users)
    .where(eq(users.orgId, orgId))
    .all()
    .map((u) => ({
      id: u.id,
      name: u.name,
      role: u.role,
      email: u.email,
      disabled: u.disabledAt !== null,
      passkeys: keys.get(u.id) ?? 0,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** A person on this heel, enabled or not. */
export interface PersonRecord {
  id: string;
  name: string;
  disabledAt: Date | null;
}

/** The person with this id in an org; null when there is none. */
export function findPerson(db: HeelDb, orgId: string, id: string): PersonRecord | null {
  return (
    db
      .select({ id: users.id, name: users.name, disabledAt: users.disabledAt })
      .from(users)
      .where(and(eq(users.orgId, orgId), eq(users.id, id)))
      .get() ?? null
  );
}

/** The person named `name` in an org; null when there is none. */
export function findPersonNamed(db: HeelDb, orgId: string, name: string): PersonRecord | null {
  return (
    db
      .select({ id: users.id, name: users.name, disabledAt: users.disabledAt })
      .from(users)
      .where(and(eq(users.orgId, orgId), eq(users.name, name)))
      .get() ?? null
  );
}

/** Everyone in an org who isn't disabled, by id and name. */
export function activePeople(db: HeelDb, orgId: string): { id: string; name: string }[] {
  return db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.orgId, orgId), isNull(users.disabledAt)))
    .all();
}

/** Every user's id and name, in any org. */
export function allUserNames(db: HeelDb): { id: string; name: string }[] {
  return db.select({ id: users.id, name: users.name }).from(users).all();
}

/** A user's name by id alone, in any org; null when the id is unknown. */
export function userNameById(db: HeelDb, userId: string): string | null {
  return (
    db.select({ name: users.name }).from(users).where(eq(users.id, userId)).get()?.name ?? null
  );
}

/** Whether a user has registered at least one passkey. */
export function hasPasskey(db: HeelDb, userId: string): boolean {
  return (
    db.select({ id: passkeys.id }).from(passkeys).where(eq(passkeys.userId, userId)).get() !==
    undefined
  );
}

/** How many passkeys people on this heel have: none means nobody can approve yet. */
export function countPasskeys(db: HeelDb, orgId: string): number {
  return db.select({ n: count() }).from(passkeys).where(eq(passkeys.orgId, orgId)).get()?.n ?? 0;
}
