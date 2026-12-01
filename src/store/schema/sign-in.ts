import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { createdAt } from "./columns.ts";
import { agents, orgs, users } from "./org.ts";

export const CHALLENGE_PURPOSES = [
  "enroll",
  "sign_in",
  "decide",
  "resume",
  "connect",
  "mode",
  "grant",
  "add_device",
  "rules",
  "connection",
  "connection_rules",
  "manage",
  "account",
  "people",
  "passkey",
] as const;
export type ChallengePurpose = (typeof CHALLENGE_PURPOSES)[number];

/**
 * One-time WebAuthn challenges. The challenge bytes are a hash over a random
 * nonce and the canonical `binding`, so an assertion proves the person saw
 * and confirmed exactly that decision (I-56). Each is used at most once.
 */
export const webauthnChallenges = sqliteTable(
  "webauthn_challenges",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    /** Who must answer; null for sign-in, where the passkey names the person. */
    userId: text("user_id").references(() => users.id),
    purpose: text("purpose", { enum: CHALLENGE_PURPOSES }).notNull(),
    /** base64url challenge the authenticator signs. */
    challenge: text("challenge").notNull(),
    /** What the assertion authorizes, e.g. `{ intent, approvalId, callHash }`. */
    binding: text("binding", { mode: "json" }).$type<Record<string, string>>().notNull(),
    createdAt: createdAt(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    usedAt: integer("used_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    uniqueIndex("webauthn_challenges_challenge").on(t.challenge),
    index("webauthn_challenges_expires").on(t.expiresAt),
  ],
);

export const SESSION_METHODS = ["passkey", "oidc"] as const;
export type SessionMethod = (typeof SESSION_METHODS)[number];

/**
 * Human-plane sessions, at most 12 h. A session lets a person
 * see requests, pause and revoke; it never decides anything on its own.
 */
export const sessions = sqliteTable(
  "sessions",
  {
    /** SHA-256 of the cookie value; the cookie itself is never stored. */
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    method: text("method", { enum: SESSION_METHODS }).notNull(),
    /** Echoed by every plain form post (pause, revoke). */
    csrfToken: text("csrf_token").notNull(),
    createdAt: createdAt(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    endedAt: integer("ended_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("sessions_user").on(t.userId)],
);

/**
 * OIDC sign-ins in progress: what heel must check when the person
 * comes back from the IdP. Keyed by the hash of a random cookie set on the
 * browser that started the sign-in, so a callback only completes in that
 * browser (no login CSRF), and used once.
 */
export const oidcSignIns = sqliteTable("oidc_sign_ins", {
  /** SHA-256 of the binding cookie's value. */
  id: text("id").primaryKey(),
  state: text("state").notNull(),
  nonce: text("nonce").notNull(),
  codeVerifier: text("code_verifier").notNull(),
  /** Where to go after signing in: a path on this site. */
  next: text("next").notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
});

/**
 * Clients registered through dynamic client registration (RFC 7591): Claude,
 * ChatGPT, Grok and other MCP hosts adding heel as a custom connector. They
 * are public clients (no secret), so every code exchange needs PKCE.
 */
export const oauthClients = sqliteTable("oauth_clients", {
  id: text("id").primaryKey(),
  orgId: text("org_id")
    .notNull()
    .references(() => orgs.id),
  /** What the client calls itself, e.g. "Claude"; shown on the consent page, never trusted. */
  name: text("name").notNull(),
  redirectUris: text("redirect_uris", { mode: "json" }).$type<string[]>().notNull(),
  createdAt: createdAt(),
});

/** One-time authorization codes, kept only as hashes, valid for a minute. */
export const oauthCodes = sqliteTable("oauth_codes", {
  codeHash: text("code_hash").primaryKey(),
  orgId: text("org_id")
    .notNull()
    .references(() => orgs.id),
  clientId: text("client_id")
    .notNull()
    .references(() => oauthClients.id),
  agentId: text("agent_id")
    .notNull()
    .references(() => agents.id),
  redirectUri: text("redirect_uri").notNull(),
  /** The PKCE S256 challenge the token request's verifier must match. */
  codeChallenge: text("code_challenge").notNull(),
  createdAt: createdAt(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  usedAt: integer("used_at", { mode: "timestamp_ms" }),
});
