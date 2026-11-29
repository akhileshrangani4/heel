import { newId } from "../../src/store/ids.ts";
import { users } from "../../src/store/schema/org.ts";
import { createEnrollment } from "../../src/web/enrollments.ts";
import { finishRegistration, registrationOptions } from "../../src/web/passkey-registration.ts";
import type { Passkeys } from "../../src/web/passkeys.ts";
import { SoftAuthenticator } from "../helpers/authenticator.ts";
import type { TestStore } from "../helpers/store.ts";

export const PUBLIC_URL = new URL("https://heel.example.com");
export const ORIGIN = PUBLIC_URL.origin;
export const T0 = new Date("2026-11-14T10:00:00Z");
export const at = (ms: number): Date => new Date(T0.getTime() + ms);

export function tokenOf(url: string): string {
  const token = new URL(url).pathname.split("/").at(-1);
  if (token === undefined || token === "") throw new Error(`no token in ${url}`);
  return token;
}

/** Enrolls a fresh authenticator for `userName` through the one-time link. */
export async function enroll(
  t: TestStore,
  pk: Passkeys,
  userName = "owner",
  now = T0,
  afterPasskey = false,
): Promise<SoftAuthenticator> {
  const link = createEnrollment(t.db, {
    orgId: t.orgId,
    userName,
    publicUrl: PUBLIC_URL,
    now,
    afterPasskey,
  });
  if (!link.ok) throw new Error(link.message);
  const token = tokenOf(link.url);
  const options = await registrationOptions(t.db, pk.relyingParty, { token, now });
  if (!options.ok) throw new Error(`registration options refused: ${options.reason}`);
  const authenticator = new SoftAuthenticator();
  const finished = await finishRegistration(t.db, pk.relyingParty, {
    token,
    challengeId: options.challengeId,
    response: authenticator.register(options.options, ORIGIN),
    now,
  });
  if (!finished.ok) throw new Error(`registration refused: ${finished.reason}`);
  return authenticator;
}

export function addUser(t: TestStore, name: string): string {
  const id = newId("user");
  t.db.insert(users).values({ id, orgId: t.orgId, name, role: "member", createdAt: T0 }).run();
  return id;
}

export const DECISION = { intent: "approve-once", approvalId: "apr_1", callHash: "a".repeat(64) };
