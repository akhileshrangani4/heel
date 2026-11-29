import { oidcSubjectOf } from "../store/directory.ts";
import { setUserEmail } from "../store/notifications.ts";
import { addPerson } from "../store/people.ts";
import { createEnrollment, type EnrollmentFailure } from "../web/enrollments.ts";
import { type AdminDeps, type AdminMethodHandlers, Refused } from "./deps.ts";
import type { AdminErrorCode } from "./protocol.ts";

const ENROLLMENT_ERROR_CODES: Record<EnrollmentFailure["code"], AdminErrorCode> = {
  unknown_user: "not_found",
  user_disabled: "conflict",
};

/** `heel user`. */
export function userMethods(deps: AdminDeps, now: Date) {
  const { db, orgId } = deps;
  return {
    "user.add": (request) => {
      if (deps.teamSignIn === true) {
        throw new Refused(
          "invalid",
          "people join this heel by signing in with its sign-in provider, not by name",
        );
      }
      const added = addPerson(db, orgId, request.params.name, now);
      if (!added.ok) throw new Refused("invalid", added.problem);
      return { name: request.params.name };
    },
    "user.enroll": (request) => {
      const enrollment = createEnrollment(db, {
        orgId,
        userName: request.params.name,
        publicUrl: deps.publicUrl,
        now,
      });
      if (!enrollment.ok) {
        throw new Refused(ENROLLMENT_ERROR_CODES[enrollment.code], enrollment.message);
      }
      // On a team install, say whose IdP identity this name is, so the admin enrolls the right person.
      const subject = oidcSubjectOf(db, orgId, request.params.name);
      return {
        url: enrollment.url,
        expiresAt: enrollment.expiresAt.toISOString(),
        activeFrom: enrollment.activeFrom?.toISOString() ?? null,
        subject,
      };
    },
    "user.email": (request) => {
      const { name, email } = request.params;
      if (!setUserEmail(db, orgId, name, email)) {
        throw new Refused("not_found", `no user named "${name}"`);
      }
      return { name, email };
    },
  } satisfies Partial<AdminMethodHandlers>;
}
