import { and, eq } from "drizzle-orm";
import { agentUrlProblem, needsKey, REQUESTABLE_SERVICES } from "../../requests/connection.ts";
import { accounts, users } from "../../store/schema/org.ts";
import { type Principal, setApprovers, shareAccount } from "../../store/sharing.ts";
import { isValidAlias } from "../../vault/connect.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import { stringField } from "../http.ts";
import type { SessionView } from "../sessions.ts";
import { typedName } from "../typed-name.ts";

/**
 * What a person may change about an account from the web app: the change
 * they ask for, checked before the passkey (`intentOf`), and a sharing change
 * applied exactly as the passkey signed it (`applySharing`).
 */

/** The groups an approvers form lists, one per line: a group name may itself hold a comma. */
export function groupLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((g) => g.trim())
    .filter((g) => g !== "");
}
export const SERVICES = new Set<string>([...REQUESTABLE_SERVICES, "mcp"]);

export function owned(deps: HumanPlaneDeps, session: SessionView, alias: string) {
  return (
    deps.db
      .select({ id: accounts.id, provider: accounts.provider })
      .from(accounts)
      .where(
        and(
          eq(accounts.orgId, deps.orgId),
          eq(accounts.alias, alias),
          eq(accounts.ownerId, session.userId),
        ),
      )
      .get() ?? null
  );
}

/** An account this person owns, by its id (what a passkey signed). */
function ownedById(deps: HumanPlaneDeps, session: SessionView, id: unknown) {
  if (typeof id !== "string") return null;
  return (
    deps.db
      .select({ id: accounts.id, alias: accounts.alias, provider: accounts.provider })
      .from(accounts)
      .where(
        and(
          eq(accounts.orgId, deps.orgId),
          eq(accounts.id, id),
          eq(accounts.ownerId, session.userId),
        ),
      )
      .get() ?? null
  );
}

/** Someone else on this heel who can be named, by name; null for anyone else. */
function personNamed(deps: HumanPlaneDeps, session: SessionView, name: string) {
  const user = deps.db
    .select({ id: users.id, name: users.name, disabledAt: users.disabledAt })
    .from(users)
    .where(and(eq(users.orgId, deps.orgId), eq(users.name, name)))
    .get();
  return user === undefined || user.disabledAt !== null || user.id === session.userId ? null : user;
}

function personById(deps: HumanPlaneDeps, id: string) {
  const user = deps.db
    .select({ name: users.name, disabledAt: users.disabledAt })
    .from(users)
    .where(and(eq(users.orgId, deps.orgId), eq(users.id, id)))
    .get();
  return user === undefined || user.disabledAt !== null ? null : user.name;
}

/** A group as the IdP sends it, and only where people sign in with one. */
function groupProblem(deps: HumanPlaneDeps, name: string): string | null {
  if (deps.oidc == null) return "Groups come from a sign-in provider, and this heel has none.";
  if (name === "" || name.length > 256 || name.trim() !== name) {
    return "A group name is 1 to 256 characters, exactly as your sign-in provider sends it.";
  }
  return null;
}

export function intentOf(
  deps: HumanPlaneDeps,
  session: SessionView,
  body: Record<string, unknown> | null,
) {
  const op = stringField(body, "op") ?? "";
  // Without the vault there's nowhere to keep a key or a sign-in: say so before the passkey.
  if (deps.upstreamOAuth === null) {
    return {
      problem:
        "heel's vault isn't open (no master key), so it can't store accounts. Start heel with its master key.",
    };
  }
  const typed = (stringField(body, "alias") ?? "").trim();
  // A new account's name as people type it on a phone ("Gmail work"); existing ones are matched exactly.
  const alias = op === "connect" ? typedName(typed) : typed;
  if (op === "connect") {
    const service = stringField(body, "service") ?? "";
    if (!SERVICES.has(service)) return { problem: "Pick a service." };
    if (!isValidAlias(alias)) {
      return {
        problem: "A name is 1 to 64 lower-case letters, digits or '-', starting with a letter.",
      };
    }
    const taken = deps.db
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.orgId, deps.orgId), eq(accounts.alias, alias)))
      .get();
    if (taken !== undefined) return { problem: `This heel already has an account named ${alias}.` };
    if (service === "mcp") {
      const url = (stringField(body, "url") ?? "").trim();
      const problem = agentUrlProblem(url);
      if (problem !== null) return { problem };
      // Whether it signs in with OAuth (most do); one that doesn't connects as it is.
      const oauth = stringField(body, "oauth") === "no" ? "no" : "yes";
      return { binding: { op, service, alias, url, oauth } };
    }
    return { binding: { op, service, alias } };
  }
  if (op === "rekey") {
    const account = owned(deps, session, alias);
    if (account === null) return { problem: "There's no account of yours by that name." };
    if (!needsKey(account.provider)) {
      return { problem: "This account signs in instead of holding a key: sign in again below." };
    }
    // The account itself, not just its name: one removed and reconnected meanwhile isn't it.
    return { binding: { op, alias, account: account.id } };
  }
  if (op === "share") {
    const account = owned(deps, session, alias);
    if (account === null) return { problem: "There's no account of yours by that name." };
    const kind = stringField(body, "kind") === "group" ? "group" : "user";
    const name = stringField(body, kind === "group" ? "group" : "person") ?? "";
    if (kind === "group") {
      const problem = groupProblem(deps, name);
      if (problem !== null) return { problem };
      return { binding: { op, account: account.id, kind, principal: name } };
    }
    const person = personNamed(deps, session, name);
    if (person === null) return { problem: "Pick someone on this heel to share it with." };
    return { binding: { op, account: account.id, kind, principal: person.id } };
  }
  if (op === "approvers") {
    // Admins assign approvers: an owner can't clear the reviewer set on their account.
    if (session.role !== "admin") return { problem: "Only an admin names an account's approvers." };
    const account = owned(deps, session, alias);
    if (account === null) return { problem: "There's no account of yours by that name." };
    const repo = (stringField(body, "repo") ?? "").trim();
    // The form for a new repo, left empty, must not replace the approvers for every call.
    if (repo === "" && stringField(body, "scope") === "repo") return { problem: "Name the repo." };
    if (repo !== "" && account.provider !== "github" && account.provider !== "cli:gh") {
      return { problem: "Approvers for one repo are only for GitHub accounts." };
    }
    if (repo !== "" && !/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(repo)) {
      return { problem: "A repo is owner/name, like nodejs/node." };
    }
    const approvers: { kind: "user" | "group"; principal: string }[] = [];
    for (const [field, value] of Object.entries(body ?? {})) {
      if (!field.startsWith("user:") || value !== "on") continue;
      const person = personNamed(deps, session, field.slice("user:".length));
      if (person === null) return { problem: "Someone you picked isn't on this heel any more." };
      approvers.push({ kind: "user", principal: person.id });
    }
    const groups = groupLines(stringField(body, "groups") ?? "");
    for (const group of groups) {
      const problem = groupProblem(deps, group);
      if (problem !== null) return { problem };
      approvers.push({ kind: "group", principal: group });
    }
    if (approvers.length > 64) return { problem: "That's more approvers than heel keeps." };
    return {
      binding: { op, account: account.id, repo, approvers: JSON.stringify(approvers) },
    };
  }
  return { problem: "Unknown change." };
}

/** Shares an account, or names its approvers, exactly as a passkey signed it. */
export function applySharing(
  deps: HumanPlaneDeps,
  session: SessionView,
  binding: Readonly<Record<string, string>>,
): { ok: true; alias: string } | { ok: false; message: string } {
  const account = ownedById(deps, session, binding["account"]);
  if (account === null) return { ok: false, message: "That change isn't yours to make." };
  // A person by the id that was signed, still on this heel: never by a name read now.
  const principalOf = (kind: unknown, principal: unknown): Principal | null => {
    if (typeof principal !== "string") return null;
    if (kind === "group")
      return groupProblem(deps, principal) === null ? { kind, name: principal } : null;
    if (kind !== "user" || principal === session.userId) return null;
    const name = personById(deps, principal);
    return name === null ? null : { kind, name };
  };
  if (binding["op"] === "share") {
    const principal = principalOf(binding["kind"], binding["principal"]);
    if (principal === null)
      return { ok: false, message: "That person isn't on this heel any more." };
    shareAccount(deps.db, deps.orgId, account.alias, principal, deps.now());
    return { ok: true, alias: account.alias };
  }
  let listed: unknown;
  try {
    listed = JSON.parse(binding["approvers"] ?? "");
  } catch {
    listed = null;
  }
  if (!Array.isArray(listed)) return { ok: false, message: "That change isn't yours to make." };
  const approvers: Principal[] = [];
  for (const entry of listed as { kind?: unknown; principal?: unknown }[]) {
    const principal = principalOf(entry?.kind, entry?.principal);
    if (principal === null) {
      return { ok: false, message: "Someone you picked isn't on this heel any more." };
    }
    approvers.push(principal);
  }
  // Checked again now: a role can change between the prompt and the tap.
  if (session.role !== "admin") return { ok: false, message: "That change isn't yours to make." };
  const repo = binding["repo"] === "" ? null : (binding["repo"] ?? null);
  setApprovers(deps.db, deps.orgId, account.alias, repo, approvers, deps.now());
  return { ok: true, alias: account.alias };
}
