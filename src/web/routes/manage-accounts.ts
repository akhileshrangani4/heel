import { Hono } from "hono";
import { resolveAll } from "../../definitions/mcp/public-only.ts";
import { needsKey, publicHostProblem } from "../../requests/connection.ts";
import { SharingError, unshareAccount } from "../../store/sharing.ts";
import { connectAccount } from "../../vault/connect.ts";
import { ConnectError } from "../../vault/connect-error.ts";
import type { KeyCheck } from "../../vault/key-check.ts";
import { removeAccount, setAccountCredential } from "../../vault/manage.ts";
import { accountNotes } from "../account-notes.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import {
  jsonBody,
  passkeyChallenge,
  passkeyFailed,
  requireCsrfField,
  requireCsrfHeader,
  requireSession,
  type SignedInEnv,
  stringField,
  verifiedBinding,
} from "../http.ts";
import type { SessionView } from "../sessions.ts";
import { applySharing, intentOf, owned, SERVICES } from "./account-changes.ts";

/**
 * Accounts from the web app, as `heel connect`, `heel account
 * set` and `heel account remove` do them on the host. Connecting one and
 * replacing its key ask for a passkey; removing one is a plain form, since it
 * only takes access away. People manage the accounts they own.
 *
 * A pasted key is read from the confirm body only, after the passkey, and goes
 * to the vault and nowhere else: not the challenge, a log line, or a redirect.
 * A key the service turns down is never stored.
 *
 * Sharing an account and naming its approvers (as `heel account share`
 * and `heel account approvers`) also ask for a passkey: both give someone
 * else a say. Owners share; only admins name approvers, so a
 * member can't remove the reviewer an admin put on their account. Unsharing
 * only takes access away, so it's a plain form.
 */

const MAX_KEY_CHARS = 8_192;

/** The service a pasted key is for: the account's own when replacing one, else the new one's. */
function keyProvider(
  deps: HumanPlaneDeps,
  session: SessionView,
  { op, alias, service }: { op: string | undefined; alias: string; service: string | undefined },
): string {
  if (op === "rekey") return owned(deps, session, alias)?.provider ?? "";
  return String(service);
}

/** What the service says about a pasted key; null when there's no key or no way to check one. */
async function checkedKey(
  deps: HumanPlaneDeps,
  wantsKey: boolean,
  provider: string,
  key: string,
): Promise<KeyCheck | null> {
  if (wantsKey && deps.checkKey !== undefined) return deps.checkKey(provider, key);
  return null;
}

/** Who an unshare names: a group, or a person. */
function principalKind(kind: unknown): "group" | "user" {
  if (kind === "group") return "group";
  return "user";
}

export function manageAccountRoutes(deps: HumanPlaneDeps): Hono<SignedInEnv> {
  const app = new Hono<SignedInEnv>();
  const signedIn = requireSession(deps);

  app.post("/connections/manage/challenge", signedIn, requireCsrfHeader(), async (c) => {
    const session = c.get("session");
    const intent = intentOf(deps, session, await jsonBody(c));
    if ("problem" in intent) return c.json({ ok: false, message: intent.problem }, 400);
    return passkeyChallenge(c, deps, "account", intent.binding);
  });

  app.post("/connections/manage/confirm", signedIn, requireCsrfHeader(), async (c) => {
    const session = c.get("session");
    const body = await jsonBody(c);
    const binding = await verifiedBinding(c, deps, "account");
    if (binding === null) return passkeyFailed(c);
    // What to do comes from the signed challenge; the one thing read from this body is a key.
    const { op, service, alias, url, oauth, account } = binding;
    if (op === "share" || op === "approvers") {
      try {
        const done = applySharing(deps, session, binding);
        if (!done.ok) return c.json({ ok: false, message: done.message }, 409);
        deps.log.warn(
          { account: done.alias, op, by: session.userId },
          "account sharing changed from the web app",
        );
        return c.json({
          ok: true,
          next: `/connections?note=${accountNotes(deps).add(session.userId, { kind: "sharing", alias: done.alias, unchecked: false })}`,
        });
      } catch (error) {
        if (error instanceof SharingError)
          return c.json({ ok: false, message: error.message }, 409);
        throw error;
      }
    }
    if (typeof alias !== "string")
      return c.json({ ok: false, message: "That change isn't yours to make." }, 409);
    const pasted = stringField(body, "key")?.trim() ?? "";
    const wantsKey =
      op === "rekey" || (op === "connect" && typeof service === "string" && needsKey(service));
    if (wantsKey && (pasted === "" || pasted.length > MAX_KEY_CHARS)) {
      return c.json({ ok: false, message: "Paste the key, then try again. Nothing changed." }, 400);
    }
    const provider = keyProvider(deps, session, { op, alias, service });
    const checked = await checkedKey(deps, wantsKey, provider, pasted);
    if (checked?.status === "rejected") return c.json({ ok: false, message: checked.message }, 409);
    const isUnchecked = checked?.status === "unchecked";
    try {
      if (op === "connect" && typeof service === "string" && SERVICES.has(service)) {
        if (typeof url === "string") {
          // heel contacts this server only on a public host.
          const unsafe = await publicHostProblem(url, deps.resolveHost ?? resolveAll);
          if (unsafe !== null) return c.json({ ok: false, message: unsafe }, 409);
        }
        connectAccount(
          deps.db,
          deps.upstreamOAuth?.vault ?? null,
          {
            orgId: deps.orgId,
            ownerId: session.userId,
            provider: service,
            alias,
            ...(typeof url === "string" && { url, oauth: oauth !== "no", publicOnly: true }),
            ...(needsKey(service) && { credential: { type: "static" as const, value: pasted } }),
          },
          deps.now(),
        );
        deps.log.warn(
          { account: alias, provider: service, by: session.userId },
          "account connected from the web app",
        );
        return c.json({
          ok: true,
          next: `/connections?note=${accountNotes(deps).add(session.userId, { kind: "added", alias, unchecked: isUnchecked })}`,
        });
      }
      if (op === "rekey") {
        const current = owned(deps, session, alias);
        if (current !== null && current.id === account && needsKey(current.provider)) {
          const set = setAccountCredential(
            deps.db,
            deps.upstreamOAuth?.vault ?? null,
            deps.orgId,
            alias,
            {
              type: "static",
              value: pasted,
            },
          );
          deps.onAccountConfigured?.(set.accountId);
          deps.log.warn(
            { account: alias, by: session.userId },
            "account key replaced from the web app",
          );
          return c.json({
            ok: true,
            next: `/connections?note=${accountNotes(deps).add(session.userId, { kind: "rekeyed", alias, unchecked: isUnchecked })}`,
          });
        }
      }
    } catch (error) {
      if (error instanceof ConnectError) return c.json({ ok: false, message: error.message }, 409);
      throw error;
    }
    return c.json({ ok: false, message: "That change isn't yours to make." }, 409);
  });

  // Only takes access away: a plain form, no passkey.
  app.post("/connections/:alias/remove", signedIn, requireCsrfField(), (c) => {
    const session = c.get("session");
    const alias = c.req.param("alias");
    if (owned(deps, session, alias) === null)
      return c.text("There's no account of yours by that name.", 404);
    const removed = removeAccount(deps.db, deps.orgId, alias, deps.now());
    deps.onAccountConfigured?.(removed.accountId);
    deps.log.warn({ account: alias, by: session.userId }, "account removed from the web app");
    const note = accountNotes(deps).add(session.userId, {
      kind: "removed",
      alias,
      unchecked: false,
    });
    return c.redirect(`/connections?note=${note}`, 303);
  });

  // Only takes access away: a plain form, no passkey.
  app.post("/connections/:alias/unshare", signedIn, requireCsrfField(), async (c) => {
    const session = c.get("session");
    const alias = c.req.param("alias");
    if (owned(deps, session, alias) === null)
      return c.text("There's no account of yours by that name.", 404);
    const form = await c.req.parseBody();
    const name = stringField(form, "name") ?? "";
    try {
      unshareAccount(deps.db, deps.orgId, alias, { kind: principalKind(form["kind"]), name });
    } catch (error) {
      if (error instanceof SharingError) return c.text(error.message, 400);
      throw error;
    }
    deps.log.warn({ account: alias, by: session.userId }, "account unshared from the web app");
    const note = accountNotes(deps).add(session.userId, {
      kind: "sharing",
      alias,
      unchecked: false,
    });
    return c.redirect(`/connections?note=${note}`, 303);
  });

  return app;
}
