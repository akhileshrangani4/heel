import { detectAuth } from "../../definitions/mcp/detect-auth.ts";
import { publicOnlyFetch, resolveAll } from "../../definitions/mcp/public-only.ts";
import { upstreamSettings } from "../../definitions/mcp/settings.ts";
import { agentUrlProblem, REQUESTABLE_SERVICES } from "../../requests/connection.ts";
import { accountSettings } from "../../store/accounts.ts";
import { aliasTaken, ownedAccount, ownedAccountById } from "../../store/directory.ts";
import { findPerson, findPersonNamed } from "../../store/people.ts";
import {
  type Principal,
  type SharingRefusal,
  setApprovers,
  shareAccount,
} from "../../store/sharing.ts";
import type { Failure } from "../../util/result.ts";
import { isValidAlias } from "../../vault/connect.ts";
import { clientIdProblem } from "../../vault/manage.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import { stringField } from "../http.ts";
import type { SessionView } from "../sessions.ts";
import { typedName } from "../typed-name.ts";
import { holdsReplaceableKey } from "./account-key.ts";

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
  return ownedAccount(deps.db, deps.orgId, session.userId, alias);
}

/** An account this person owns, by its id (what a passkey signed). */
function ownedById(deps: HumanPlaneDeps, session: SessionView, id: unknown) {
  if (typeof id !== "string") return null;
  return ownedAccountById(deps.db, deps.orgId, session.userId, id);
}

/** Someone else on this heel who can be named, by name; null for anyone else. */
function personNamed(deps: HumanPlaneDeps, session: SessionView, name: string) {
  const user = findPersonNamed(deps.db, deps.orgId, name);
  if (user === null || user.disabledAt !== null || user.id === session.userId) return null;
  return user;
}

function personById(deps: HumanPlaneDeps, id: string) {
  const user = findPerson(deps.db, deps.orgId, id);
  if (user === null || user.disabledAt !== null) return null;
  return user.name;
}

/** A new account's name as people type it on a phone ("Gmail work"); existing ones are matched exactly. */
function aliasOf(op: string, typed: string): string {
  if (op === "connect") return typedName(typed);
  return typed;
}

/** The repo approvers are named for; null for every call on the account. */
function repoScope(repo: string | undefined): string | null {
  if (repo === "") return null;
  return repo ?? null;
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
        "heel's vault isn't open, so it can't store accounts. Start heel with its master key.",
    };
  }
  const alias = aliasOf(op, (stringField(body, "alias") ?? "").trim());
  if (op === "connect") {
    const service = stringField(body, "service") ?? "";
    if (!SERVICES.has(service)) return { problem: "Pick a service." };
    if (!isValidAlias(alias)) {
      return {
        problem: "A name is 1 to 64 lower-case letters, digits or '-', starting with a letter.",
      };
    }
    if (aliasTaken(deps.db, deps.orgId, alias)) {
      return { problem: `This heel already has an account named ${alias}.` };
    }
    if (service === "mcp") {
      const url = (stringField(body, "url") ?? "").trim();
      const problem = agentUrlProblem(url);
      if (problem !== null) return { problem };
      // How it signs in is asked of the server itself, before the passkey (`withSignIn`).
      return { binding: { op, service, alias, url } };
    }
    return { binding: { op, service, alias } };
  }
  if (op === "rekey") {
    const account = owned(deps, session, alias);
    if (account === null) return { problem: "There's no account of yours by that name." };
    if (!holdsReplaceableKey(deps.db, account)) {
      return { problem: "This account signs in instead of holding a key: sign in again below." };
    }
    // The account itself, not just its name: one removed and reconnected meanwhile isn't it.
    return { binding: { op, alias, account: account.id } };
  }
  if (op === "client") {
    const account = owned(deps, session, alias);
    if (account === null) return { problem: "There's no account of yours by that name." };
    const upstream = upstreamSettings(accountSettings(deps.db, account.id) ?? {});
    if (upstream?.transport !== "http" || !upstream.oauth) {
      return { problem: "Only an MCP server that signs in with OAuth takes an OAuth app." };
    }
    // Empty: back to heel registering itself. The id is public, so the passkey signs it.
    const clientId = (stringField(body, "clientId") ?? "").trim();
    if (clientId !== "") {
      const problem = clientIdProblem(clientId);
      if (problem !== null) return { problem };
    }
    // Dropping a stored secret turns the app public: the passkey signs that too.
    const dropSecret = stringField(body, "dropSecret") === "yes" && clientId !== "";
    return {
      binding: {
        op,
        alias,
        account: account.id,
        clientId,
        ...(dropSecret && { dropSecret: "yes" }),
      },
    };
  }
  if (op === "share") {
    const account = owned(deps, session, alias);
    if (account === null) return { problem: "There's no account of yours by that name." };
    if (stringField(body, "kind") === "group") {
      const name = stringField(body, "group") ?? "";
      const problem = groupProblem(deps, name);
      if (problem !== null) return { problem };
      return { binding: { op, account: account.id, kind: "group", principal: name } };
    }
    const person = personNamed(deps, session, stringField(body, "person") ?? "");
    if (person === null) return { problem: "Pick someone on this heel to share it with." };
    return { binding: { op, account: account.id, kind: "user", principal: person.id } };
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

/** Pure: `text` as one shell word, so a pasted command runs as shown. */
function shellWord(text: string): string {
  if (/^[\w@%+=:,./-]+$/.test(text)) return text;
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

/**
 * A new MCP server's binding with how it signs in, which heel asks the
 * server itself before the passkey, so the passkey signs what heel will do.
 * The probe runs before anyone has approved anything, so it reaches only
 * public hosts. A server that takes a key, or one heel couldn't reach, is
 * refused: "couldn't tell" never becomes "no sign-in".
 */
export async function withSignIn(
  deps: HumanPlaneDeps,
  binding: Readonly<Record<string, string>>,
): Promise<{ binding: Record<string, string> } | { problem: string }> {
  const { service, alias, url } = binding;
  if (service !== "mcp" || url === undefined || alias === undefined)
    return { binding: { ...binding } };
  const inner = deps.upstreamOAuth?.fetch ?? fetch;
  const detected = await detectAuth(url, publicOnlyFetch(inner, deps.resolveHost ?? resolveAll));
  if (detected.kind === "oauth") return { binding: { ...binding, oauth: "yes" } };
  if (detected.kind === "none") return { binding: { ...binding, oauth: "no" } };
  if (detected.kind === "key") {
    return {
      problem: `This server takes a key or token. Connect it on heel's host: heel connect mcp --as ${alias} --url ${shellWord(url)} --credential-stdin`,
    };
  }
  if (detected.refused !== null) return { problem: `${detected.refused}.` };
  return {
    problem: `heel couldn't reach ${url} to see how it signs in. Check the URL and try again.`,
  };
}

/** Shares an account, or names its approvers, exactly as a passkey signed it. */
export function applySharing(
  deps: HumanPlaneDeps,
  session: SessionView,
  binding: Readonly<Record<string, string>>,
): { ok: true; alias: string } | Failure<"not_yours" | "principal_gone" | SharingRefusal> {
  const account = ownedById(deps, session, binding["account"]);
  if (account === null) {
    return { ok: false, code: "not_yours", message: "That change isn't yours to make." };
  }
  // A person by the id that was signed, still on this heel: never by a name read now.
  const principalOf = (kind: unknown, principal: unknown): Principal | null => {
    if (typeof principal !== "string") return null;
    if (kind === "group") {
      if (groupProblem(deps, principal) === null) return { kind, name: principal };
      return null;
    }
    if (kind !== "user" || principal === session.userId) return null;
    const name = personById(deps, principal);
    if (name === null) return null;
    return { kind, name };
  };
  if (binding["op"] === "share") {
    const principal = principalOf(binding["kind"], binding["principal"]);
    if (principal === null) {
      return {
        ok: false,
        code: "principal_gone",
        message: "That person isn't on this heel any more.",
      };
    }
    const shared = shareAccount(deps.db, deps.orgId, account.alias, principal, deps.now());
    if (!shared.ok) return shared;
    return { ok: true, alias: account.alias };
  }
  let listed: unknown;
  try {
    listed = JSON.parse(binding["approvers"] ?? "");
  } catch {
    listed = null;
  }
  if (!Array.isArray(listed)) {
    return { ok: false, code: "not_yours", message: "That change isn't yours to make." };
  }
  const approvers: Principal[] = [];
  for (const entry of listed as { kind?: unknown; principal?: unknown }[]) {
    const principal = principalOf(entry?.kind, entry?.principal);
    if (principal === null) {
      return {
        ok: false,
        code: "principal_gone",
        message: "Someone you picked isn't on this heel any more.",
      };
    }
    approvers.push(principal);
  }
  // Checked again now: a role can change between the prompt and the tap.
  if (session.role !== "admin") {
    return { ok: false, code: "not_yours", message: "That change isn't yours to make." };
  }
  const set = setApprovers(
    deps.db,
    deps.orgId,
    account.alias,
    repoScope(binding["repo"]),
    approvers,
    deps.now(),
  );
  if (!set.ok) return set;
  return { ok: true, alias: account.alias };
}
