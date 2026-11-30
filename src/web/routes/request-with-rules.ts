import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { Hono } from "hono";
import { applyProposal } from "../../proposals/decide.ts";
import { rulesNaming } from "../../proposals/names-account.ts";
import { approveRequest, type ConnectionRequestRow } from "../../store/agent-requests.ts";
import { findProposal, type ProposalRow } from "../../store/proposals.ts";
import type { Failure } from "../../util/result.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import {
  jsonBody,
  nameOf,
  passkeyChallenge,
  passkeyFailed,
  requireCsrfHeader,
  requireSession,
  type SignedInEnv,
  stringField,
  verifiedBinding,
} from "../http.ts";
import type { SessionView } from "../sessions.ts";
import { proposalEffect } from "./proposal-effect.ts";
import { approvedHref, connectFromRequest, connectionInput } from "./request-connect.ts";
import { connectionProblem, requestHash } from "./request-view.ts";
import { ownRequest } from "./requests.ts";

/**
 * Connecting an account and adding the rule proposal that names it, with one
 * passkey (#257). The challenge binds the request and its hash, and the
 * proposal and the sha of the rules file it makes; if either changed, the
 * assertion is refused and nothing changes (I-56). Both happen, or neither
 * does (I-81): one transaction makes the account, writes the rules file
 * last and records the proposal as added with this request. If anything
 * fails after the write, the file goes back to what it was.
 *
 * A sign-in the account still needs comes after, from the request's page, as
 * when connecting it alone. The rules stay if that sign-in is cancelled or
 * the account is later removed: the owner saw them in full and added them.
 */

type Bound = { request: string; hash: string; proposal: string; sha: string };

type Checked =
  | {
      ok: true;
      row: ConnectionRequestRow;
      proposal: ProposalRow;
      where: NonNullable<ReturnType<typeof proposalEffect>["where"]>;
      effect: Extract<ReturnType<typeof proposalEffect>["effect"], { ok: true }>;
    }
  | (Failure<"not_waiting" | "changed" | "unusable"> & { status: 404 | 409 });

const notWaiting = (message: string, status: 404 | 409 = 409): Checked => ({
  ok: false,
  code: "not_waiting",
  message,
  status,
});

/** Why the proposal no longer waits, in words the owner can act on. */
function goneProposal(proposal: ProposalRow | null): Checked {
  if (proposal?.status === "superseded") {
    return notWaiting("The agent replaced these rules. Reload to see the new ones.");
  }
  return notWaiting("These rules aren't waiting any more.");
}

/**
 * Everything both the challenge and the confirm check, read fresh from the
 * store and the rules file: synchronous, so nothing can change between this
 * and the transaction that follows it on confirm.
 */
function check(deps: HumanPlaneDeps, session: SessionView, bound: Bound, now: Date): Checked {
  const found = ownRequest(deps, session, bound.request);
  if (found === null || found.kind !== "connection") {
    return notWaiting("That request isn't waiting for you.", 404);
  }
  const row = found;
  if (row.status !== "pending" || row.expiresAt <= now) {
    return notWaiting("That request isn't waiting for you.", 404);
  }
  if (bound.hash !== requestHash(row)) {
    return {
      ok: false,
      code: "changed",
      message: "This request changed. Reload the page.",
      status: 409,
    };
  }
  const problem = connectionProblem(deps, row);
  if (problem !== null) return { ok: false, code: "unusable", message: problem, status: 409 };
  const proposal = findProposal(deps.db, deps.orgId, bound.proposal);
  if (
    proposal === null ||
    proposal.ownerId !== session.userId ||
    proposal.agentId !== row.agentId ||
    proposal.origin !== "agent"
  ) {
    return goneProposal(null);
  }
  if (proposal.status !== "pending" || proposal.expiresAt <= now) return goneProposal(proposal);
  if (rulesNaming(proposal.rules, row.details) === null) {
    return goneProposal(null);
  }
  const { where, effect } = proposalEffect(deps, proposal);
  if (!effect.ok) return { ok: false, code: "unusable", message: effect.message, status: 409 };
  if (where === null) return goneProposal(null);
  if (effect.sha !== bound.sha) {
    return {
      ok: false,
      code: "changed",
      message: "Your rules file or the agent's workdirs changed. Reload the page.",
      status: 409,
    };
  }
  return { ok: true, row, proposal, where, effect };
}

/** What the page sent to start: the request and proposal ids and what it showed of each. */
function boundFrom(body: Record<string, unknown> | null): Bound {
  return {
    request: stringField(body, "requestId") ?? "",
    hash: stringField(body, "hash") ?? "",
    proposal: stringField(body, "proposalId") ?? "",
    sha: stringField(body, "sha") ?? "",
  };
}

/**
 * Puts the owner's rules file back as it was after a write that didn't
 * stick, only while it still holds exactly what heel wrote. If it changed
 * in between (the owner edited it), it's left alone: theirs wins.
 */
export function restore(
  file: string,
  wrote: string,
  before: string,
  existed: boolean,
): "restored" | "changed_since" {
  if (!existsSync(file)) {
    if (existed) return "changed_since";
    return "restored";
  }
  if (readFileSync(file, "utf8") !== wrote) return "changed_since";
  if (existed) writeFileSync(file, before);
  else rmSync(file, { force: true });
  return "restored";
}

export function requestWithRulesRoutes(deps: HumanPlaneDeps): Hono<SignedInEnv> {
  const app = new Hono<SignedInEnv>();

  /** After a failed approve: put the file back, or say loudly why it was left. */
  function undoWrite(
    where: { file: string; display: string },
    effect: { before: string; after: string },
    existed: boolean,
    request: string,
    proposal: string,
  ): void {
    const undone = restore(where.file, effect.after, effect.before, existed);
    if (undone === "restored") return;
    deps.log.error(
      { request, proposal, file: where.display },
      "the rules file changed after heel wrote it and the approval failed; left as it is, check it",
    );
  }
  const signedIn = requireSession(deps);

  app.post("/requests/with-rules/challenge", signedIn, requireCsrfHeader(), async (c) => {
    const session = c.get("session");
    // The page showed the request and the rules file as they were; sign only those.
    const bound = boundFrom(await jsonBody(c));
    const checked = check(deps, session, bound, deps.now());
    if (!checked.ok) return c.json({ ok: false, message: checked.message }, checked.status);
    const binding = {
      request: checked.row.id,
      hash: bound.hash,
      proposal: checked.proposal.id,
      sha: checked.effect.sha,
    };
    return passkeyChallenge(c, deps, "connection_rules", binding);
  });

  app.post("/requests/with-rules/confirm", signedIn, requireCsrfHeader(), async (c) => {
    const session = c.get("session");
    const body = await jsonBody(c);
    const binding = await verifiedBinding(c, deps, "connection_rules");
    if (binding === null) return passkeyFailed(c);
    // What to connect and add comes from the signed challenge and the store, never this body.
    const bound: Bound = {
      request: binding["request"] ?? "",
      hash: binding["hash"] ?? "",
      proposal: binding["proposal"] ?? "",
      sha: binding["sha"] ?? "",
    };
    const first = check(deps, session, bound, deps.now());
    if (!first.ok) return c.json({ ok: false, message: first.message }, 409);
    const input = await connectionInput(deps, first.row, body);
    if (!input.ok) return c.json({ ok: false, message: input.message }, input.status);
    // Checked again after the key and host checks, which wait on the network: the agent
    // may have replaced its proposal, or the file changed, in the meantime.
    const now = deps.now();
    const checked = check(deps, session, bound, now);
    if (!checked.ok) return c.json({ ok: false, message: checked.message }, 409);
    const { row, proposal, where, effect } = checked;
    const existed = existsSync(where.file);
    let wrote = false;
    let done = false;
    let approved: ReturnType<typeof approveRequest>;
    try {
      approved = approveRequest(deps.db, row, session.userId, now, () => {
        const connected = connectFromRequest(deps, row, input.pasted, now);
        if (!connected.ok) return connected;
        // The file is written last, so nothing before it can fail after it.
        wrote = true;
        const applied = applyProposal(
          deps.db,
          proposal,
          where.file,
          effect,
          bound.sha,
          session.userId,
          now,
          where.display,
          row.id,
        );
        if (!applied.ok) return applied;
        return connected;
      });
      done = approved.ok;
    } finally {
      if (wrote && !done) undoWrite(where, effect, existed, row.id, proposal.id);
    }
    if (!approved.ok) return c.json({ ok: false, message: approved.message }, 409);
    // Load the rules now rather than waiting for the file watcher.
    deps.ruleFiles?.reload();
    deps.log.warn(
      {
        request: row.id,
        proposal: proposal.id,
        agent: nameOf(deps, "agent", row.agentId),
        account: row.details.alias,
        provider: row.details.provider,
        file: where.display,
        by: session.userId,
      },
      "requested connection added with its proposed rules",
    );
    return c.json({ ok: true, next: approvedHref(row.id, input.checked) });
  });

  return app;
}
