import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod";
import { setUserEmail } from "../../store/notifications.ts";
import {
  addPerson,
  findPerson,
  findPersonNamed,
  listPeople,
  personNameProblem,
} from "../../store/people.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import { createEnrollment, type EnrollmentFailure } from "../enrollments.ts";
import {
  jsonBody,
  passkeyChallenge,
  passkeyFailed,
  renderPage,
  requireCsrfHeader,
  requireSession,
  type SignedInEnv,
  stringField,
  verifiedBinding,
  viewerOf,
} from "../http.ts";
import type { SessionView } from "../sessions.ts";
import { typedName } from "../typed-name.ts";
import { clientScript } from "../ui/client.ts";
import { type PeopleLink, peoplePage, personLinkPage } from "../ui/people.ts";

/**
 * People in the web app, as `heel user add`, `heel user enroll`
 * and `heel user email` do on the host. Every change asks for a passkey.
 *
 * - Admins add a person by name (only without a sign-in provider: with one,
 *   people join by signing in) and make passkey links for others. A link for
 *   someone who already has a passkey is a recovery link: it works only after
 *   a day, and their approval page shows it with a way to cancel. An admin's
 *   passkey is never taken as theirs.
 * - Anyone sets where their own notifications go; admins, anyone's.
 *
 * A link is a credential: it's shown once, from memory, on a page no browser
 * keeps, to the admin who made it.
 */

const LINK_VIEW_MS = 10 * 60_000;
const Email = z.email().max(320);

/** An empty address clears it. */
function emailOrNone(email: string): string | null {
  if (email === "") return null;
  return email;
}

interface PendingLink extends PeopleLink {
  userId: string;
  until: number;
}

export function peopleRoutes(deps: HumanPlaneDeps): Hono<SignedInEnv> {
  const app = new Hono<SignedInEnv>();
  const signedIn = requireSession(deps);
  // In memory only: never stored, logged or put in a URL; a restart drops them.
  const links = new Map<string, PendingLink>();
  const teamSignIn = deps.oidc != null;

  function personById(id: unknown) {
    if (typeof id !== "string") return null;
    return findPerson(deps.db, deps.orgId, id);
  }

  function personNamed(name: string) {
    return findPersonNamed(deps.db, deps.orgId, name);
  }

  /** Whose notifications change: anyone an admin names, or a member's own. */
  function emailPerson(session: SessionView, body: Record<string, unknown> | null) {
    if (session.role === "admin") return personNamed(stringField(body, "name") ?? "");
    return personById(session.userId);
  }

  /** The link, to whoever made it, while it's fresh. */
  function freshLink(session: SessionView, pending: PendingLink | undefined) {
    if (
      pending !== undefined &&
      pending.userId === session.userId &&
      pending.until >= deps.now().getTime()
    ) {
      return pending;
    }
    return null;
  }

  /** A link for this person, kept for the admin to see once. */
  function makeLink(
    session: SessionView,
    name: string,
  ): { ok: true; id: string } | EnrollmentFailure {
    const enrollment = createEnrollment(deps.db, {
      orgId: deps.orgId,
      userName: name,
      publicUrl: deps.publicUrl,
      now: deps.now(),
      // Matches what the page says: anyone with any passkey gets a recovery link.
      anyPasskeyIsRecovery: true,
    });
    if (!enrollment.ok) return enrollment;
    const now = deps.now().getTime();
    for (const [id, pending] of links) if (pending.until < now) links.delete(id);
    const id = randomBytes(18).toString("base64url");
    links.set(id, {
      userId: session.userId,
      until: now + LINK_VIEW_MS,
      name,
      url: enrollment.url,
      expiresAt: enrollment.expiresAt.toISOString(),
      activeFrom: enrollment.activeFrom?.toISOString() ?? null,
    });
    return { ok: true, id };
  }

  /** What a request asks for, checked before the passkey; the binding it signs. */
  function intentOf(session: SessionView, body: Record<string, unknown> | null) {
    const op = stringField(body, "op") ?? "";
    const admin = session.role === "admin";
    if (op === "add") {
      if (!admin) return { problem: "Only an admin adds people." };
      if (teamSignIn) return { problem: "People join this heel by signing in." };
      const name = typedName(stringField(body, "name") ?? "");
      const problem = personNameProblem(name);
      if (problem !== null) return { problem };
      if (
        listPeople(deps.db, deps.orgId, deps.passkeys.relyingParty.id).some(
          (p) => p.name.toLowerCase() === name,
        )
      ) {
        return { problem: `Someone here is already named ${name}.` };
      }
      return { binding: { op, name } };
    }
    if (op === "link") {
      if (!admin) return { problem: "Only an admin makes passkey links." };
      const person = personNamed(stringField(body, "name") ?? "");
      if (person === null || person.disabledAt !== null) return { problem: "No such person." };
      // Your own other device: "Add a device" under Settings, Devices, which works at once.
      if (person.id === session.userId) {
        return { problem: "For a device of your own, use Add another device on Approvals." };
      }
      return { binding: { op, user: person.id } };
    }
    if (op === "email") {
      // Members can name only themselves, so they can't probe who else is here.
      const person = emailPerson(session, body);
      if (!admin && stringField(body, "name") !== person?.name) {
        return { problem: "You can only change where your own notifications go." };
      }
      if (person === null || person.disabledAt !== null) return { problem: "No such person." };
      const raw = (stringField(body, "email") ?? "").trim();
      if (raw !== "" && !Email.safeParse(raw).success)
        return { problem: "That isn't an email address." };
      return { binding: { op, user: person.id, email: raw } };
    }
    return { problem: "Unknown change." };
  }

  app.get("/people", signedIn, (c) => {
    const session = c.get("session");
    const everyone = listPeople(deps.db, deps.orgId, deps.passkeys.relyingParty.id);
    return renderPage(c, {
      title: "People",
      viewer: viewerOf(session),
      current: "people",
      body: peoplePage({
        people: everyone.filter((p) => session.role === "admin" || p.id === session.userId),
        viewerId: session.userId,
        admin: session.role === "admin",
        teamSignIn,
        saved: "saved" in c.req.query(),
      }),
      script: clientScript(session.csrfToken),
    });
  });

  app.post("/people/challenge", signedIn, requireCsrfHeader(), async (c) => {
    const session = c.get("session");
    const intent = intentOf(session, await jsonBody(c));
    if ("problem" in intent) return c.json({ ok: false, message: intent.problem }, 400);
    return passkeyChallenge(c, deps, "people", intent.binding);
  });

  app.post("/people/confirm", signedIn, requireCsrfHeader(), async (c) => {
    const session = c.get("session");
    const binding = await verifiedBinding(c, deps, "people");
    if (binding === null) return passkeyFailed(c);
    const { op, name, user, email } = binding;
    // Checked again now: a role can change between the prompt and the tap.
    const admin = session.role === "admin";
    const refused = c.json({ ok: false, message: "That change isn't yours to make." }, 409);
    if (op === "add" && admin && !teamSignIn && typeof name === "string") {
      const added = addPerson(deps.db, deps.orgId, name, deps.now());
      if (!added.ok) return c.json({ ok: false, message: added.message }, 409);
      deps.log.warn({ person: name, by: session.userId }, "person added from the web app");
      const link = makeLink(session, name);
      if (!link.ok) return c.json({ ok: false, message: link.message }, 409);
      return c.json({ ok: true, next: `/people/link/${link.id}` });
    }
    if (op === "link" && admin) {
      const person = personById(user);
      if (person === null || person.disabledAt !== null || person.id === session.userId) {
        return refused;
      }
      deps.log.warn(
        { person: person.name, by: session.userId },
        "passkey link made from the web app",
      );
      const link = makeLink(session, person.name);
      if (!link.ok) return c.json({ ok: false, message: link.message }, 409);
      return c.json({ ok: true, next: `/people/link/${link.id}` });
    }
    if (op === "email" && typeof email === "string") {
      const person = personById(user);
      if (person === null || (!admin && person.id !== session.userId)) return refused;
      if (!setUserEmail(deps.db, deps.orgId, person.name, emailOrNone(email))) {
        return refused;
      }
      return c.json({ ok: true, next: "/people?saved" });
    }
    return refused;
  });

  app.get("/people/link/:id", signedIn, (c) => {
    const session = c.get("session");
    const id = c.req.param("id");
    // The link is in this page: no browser or proxy may keep a copy.
    c.header("Cache-Control", "no-store");
    const pending = links.get(id);
    const shown = freshLink(session, pending);
    // Once, to whoever made it: someone else opening it doesn't use it up.
    if (pending?.userId === session.userId) links.delete(id);
    return renderPage(c, {
      title: "Passkey link",
      viewer: viewerOf(session),
      current: "people",
      body: personLinkPage(shown),
    });
  });

  return app;
}
