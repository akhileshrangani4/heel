import { type Context, Hono } from "hono";
import { applyProposal, rejectProposal } from "../../proposals/decide.ts";
import { ownerRulesFile, previewProposal } from "../../proposals/preview.ts";
import { rememberRejected, stillSuggested } from "../../store/learning.ts";
import { findPerson } from "../../store/people.ts";
import { findProposal, type ProposalRow, pendingProposals } from "../../store/proposals.ts";
import { listRuleChanges } from "../../store/rule-changes.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import {
  jsonBody,
  nameOf,
  notFoundPage,
  passkeyChallenge,
  passkeyFailed,
  renderPage,
  requireCsrfField,
  requireCsrfHeader,
  requireSession,
  type SignedInEnv,
  stringField,
  verifiedBinding,
  viewerOf,
} from "../http.ts";
import type { SessionView } from "../sessions.ts";
import { clientScript } from "../ui/client.ts";
import { html } from "../ui/html.ts";
import { proposalPage } from "../ui/proposals.ts";
import { ruleHistoryPage } from "../ui/rule-history.ts";
import { proposalView } from "./proposal-view.ts";

/**
 * Rules an agent proposed, on the human plane.
 *
 * - `GET /proposals/:id` shows the rules, the agent's why, where they would
 *   go and the file after the change.
 * - `POST /proposals/challenge` then `POST /proposals/confirm` add them,
 *   with a fresh passkey assertion bound to the proposal and to a hash of
 *   the exact file heel will write. If the file changed in between, the
 *   hash differs and nothing is written.
 * - `POST /proposals/:id/reject` is a plain form: it only keeps things as
 *   they are.
 *
 * Only the owner whose file it is can see or decide a proposal.
 */

/** The proposal, if it exists and this person owns the file it targets. */
function ownProposal(
  deps: HumanPlaneDeps,
  session: SessionView,
  id: string | undefined,
): ProposalRow | null {
  if (typeof id !== "string") return null;
  const row = findProposal(deps.db, deps.orgId, id);
  if (row !== null && row.ownerId === session.userId) return row;
  return null;
}

/** Whose rule changes the history shows: everyone's for an admin, else your own. */
function historyOwners(session: SessionView): string[] | null {
  if (session.role === "admin") return null;
  return [session.userId];
}

export function proposalRoutes(deps: HumanPlaneDeps): Hono<SignedInEnv> {
  const app = new Hono<SignedInEnv>();
  const signedIn = requireSession(deps);

  /**
   * heel's own suggestion is checked again when it's added: a decision
   * made since, or a changed rule, can make it one heel wouldn't suggest now.
   */
  function staleSuggestion(row: ProposalRow): string | null {
    if (row.origin !== "heel") return null;
    const learning = { db: deps.db, rules: deps.rules.set, threshold: deps.learning ?? null };
    const fits = row.rules.every((r) =>
      stillSuggested(
        learning,
        { orgId: row.orgId, userId: row.ownerId },
        row.agentId,
        r.rule,
        deps.now(),
      ),
    );
    if (fits) return null;
    return "heel wouldn't suggest this now: you decided a request it covers differently since, or your rules changed. Reject it.";
  }

  function target(row: ProposalRow) {
    const files = deps.ruleFiles;
    if (files === undefined) return null;
    const owner = findPerson(deps.db, deps.orgId, row.ownerId)?.name;
    if (owner === undefined) return null;
    const file = ownerRulesFile(files.paths, owner);
    if (file === null) return null;
    return {
      file,
      home: files.paths.home,
      display: `rules/${owner}.yaml`,
      agent: nameOf(deps, "agent", row.agentId),
    };
  }

  function preview(row: ProposalRow) {
    const where = target(row);
    if (where === null) {
      return {
        where,
        effect: {
          ok: false as const,
          code: "file_unusable" as const,
          message: "heel can't write this person's rules file from the approval page.",
        },
      };
    }
    const workdirs = {
      db: deps.db,
      orgId: deps.orgId,
      protectedPaths: [where.home, ...(deps.statePaths ?? [])],
    };
    return {
      where,
      effect: previewProposal(row, where.file, where.display, where.agent, workdirs),
    };
  }

  const notFound = (c: Context<SignedInEnv>) =>
    notFoundPage(c, html`There's no proposal with that id for your rules.`);

  app.get("/proposals/:id", signedIn, (c) => {
    const session = c.get("session");
    const now = deps.now();
    pendingProposals(deps.db, deps.orgId, session.userId, now); // expires old ones first
    const row = ownProposal(deps, session, c.req.param("id"));
    if (row === null) return notFound(c);
    return renderPage(c, {
      title: "Proposed rules",
      viewer: viewerOf(session),
      current: "approvals",
      body: proposalPage(proposalView(deps, session, row, preview(row), c.req.query(), now)),
      script: clientScript(session.csrfToken),
    });
  });

  // Every change to the rules files: your own; admins see everyone's and the org file.
  app.get("/rules/history", signedIn, (c) => {
    const session = c.get("session");
    const everyone = session.role === "admin";
    return renderPage(c, {
      title: "Rule history",
      viewer: viewerOf(session),
      current: "rule-history",
      body: ruleHistoryPage({
        changes: listRuleChanges(deps.db, deps.orgId, historyOwners(session)),
        now: deps.now(),
        everyone,
      }),
    });
  });

  app.post("/proposals/:id/reject", signedIn, requireCsrfField(), (c) => {
    const session = c.get("session");
    const row = ownProposal(deps, session, c.req.param("id"));
    if (row === null) return notFound(c);
    rejectProposal(deps.db, row, session.userId, deps.now());
    rememberRejected(deps.db, row, deps.now());
    deps.log.info({ proposal: row.id, by: session.userId }, "rule proposal rejected");
    return c.redirect(`/proposals/${encodeURIComponent(row.id)}?rejected`, 303);
  });

  app.post("/proposals/challenge", signedIn, requireCsrfHeader(), async (c) => {
    const session = c.get("session");
    const body = await jsonBody(c);
    const row = ownProposal(deps, session, stringField(body, "proposalId") ?? "");
    if (row === null || row.status !== "pending") {
      return c.json({ ok: false, message: "That proposal isn't waiting for you." }, 404);
    }
    const { effect } = preview(row);
    if (!effect.ok) return c.json({ ok: false, message: effect.message }, 409);
    const stale = staleSuggestion(row);
    if (stale !== null) return c.json({ ok: false, message: stale }, 409);
    // The page showed the file as it was when it loaded; sign only that file.
    if (stringField(body, "sha") !== effect.sha) {
      return c.json(
        {
          ok: false,
          message:
            "The rules file or the agent's workdirs changed since you opened this page. Reload it.",
        },
        409,
      );
    }
    return passkeyChallenge(c, deps, "rules", { proposal: row.id, sha: effect.sha });
  });

  app.post("/proposals/confirm", signedIn, requireCsrfHeader(), async (c) => {
    const session = c.get("session");
    const binding = await verifiedBinding(c, deps, "rules");
    if (binding === null) return passkeyFailed(c);
    // What to add comes from the signed challenge, never from this body.
    const { proposal, sha } = binding;
    const row = ownProposal(deps, session, proposal);
    if (row === null || typeof sha !== "string") {
      return c.json({ ok: false, message: "That proposal isn't waiting for you." }, 409);
    }
    const stale = staleSuggestion(row);
    if (stale !== null) return c.json({ ok: false, message: stale }, 409);
    const { where, effect } = preview(row);
    if (!effect.ok) return c.json({ ok: false, message: effect.message }, 409);
    if (where === null) return c.json({ ok: false, message: "heel can't write rules here." }, 409);
    const applied = applyProposal(
      deps.db,
      row,
      where.file,
      effect,
      sha,
      session.userId,
      deps.now(),
      where.display,
    );
    if (!applied.ok) return c.json({ ok: false, message: applied.message }, 409);
    deps.log.warn(
      {
        proposal: row.id,
        agent: where.agent,
        file: where.display,
        workdirs: effect.workRoots,
        by: session.userId,
      },
      "proposed rules added",
    );
    // Load them now rather than waiting for the file watcher.
    deps.ruleFiles?.reload();
    return c.json({ ok: true, next: `/proposals/${encodeURIComponent(row.id)}?applied` });
  });

  return app;
}
