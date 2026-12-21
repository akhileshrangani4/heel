import { blob, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { createdAt } from "./columns.ts";

/**
 * An org and what it holds: its people and their passkeys, its agents and
 * their tokens, and the accounts agents call, with their credentials.
 */

export const orgs = sqliteTable("orgs", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  createdAt: createdAt(),
});

export const USER_ROLES = ["admin", "member"] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const users = sqliteTable(
  "users",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    name: text("name").notNull(),
    /** The IdP subject when OIDC is configured; null on single-user installs. */
    oidcSubject: text("oidc_subject"),
    role: text("role", { enum: USER_ROLES }).notNull(),
    /** Where email and Slack notifications reach this person; null until set. */
    email: text("email"),
    /** IdP groups as of the person's last OIDC sign-in; empty on single-user installs. */
    groups: text("groups", { mode: "json" }).$type<string[]>().notNull().default([]),
    /** When `groups` was last read from the IdP; groups older than a session's maximum don't count. */
    groupsSyncedAt: integer("groups_synced_at", { mode: "timestamp_ms" }),
    createdAt: createdAt(),
    disabledAt: integer("disabled_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    uniqueIndex("users_org_name").on(t.orgId, t.name),
    uniqueIndex("users_oidc_subject").on(t.oidcSubject),
  ],
);

export const agents = sqliteTable(
  "agents",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id),
    name: text("name").notNull(),
    /** Set for an agent created by connecting an OAuth client; reused when it connects again. */
    oauthClientId: text("oauth_client_id"),
    /**
     * Absolute directories `heel run` may use as its working directory.
     * Empty: the agent can't run commands.
     */
    workRoots: text("work_roots", { mode: "json" }).$type<string[]>().notNull().default([]),
    createdAt: createdAt(),
    /** A revoked agent's tokens stop working on the next call. */
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  },
  (t) => [uniqueIndex("agents_org_name").on(t.orgId, t.name)],
);

/**
 * Names an agent had before it was renamed. They stay reserved for good, as a
 * revoked agent's name does, so no other agent can take one and pick up the
 * rules that still name it. Only the agent that had it may take it back.
 */
export const retiredAgentNames = sqliteTable(
  "retired_agent_names",
  {
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    name: text("name").notNull(),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    retiredAt: integer("retired_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [uniqueIndex("retired_agent_names_org_name").on(t.orgId, t.name)],
);

/**
 * How an agent token was issued. A static token (`heel agent add`) never
 * expires. OAuth access tokens are short-lived; refresh tokens only ever buy
 * a new pair at the token endpoint and never authenticate a call.
 */
export const AGENT_TOKEN_KINDS = ["static", "oauth_access", "oauth_refresh"] as const;
export type AgentTokenKind = (typeof AGENT_TOKEN_KINDS)[number];

/** Agent bearer tokens. Only the SHA-256 of the token is ever stored (I-03). */
export const agentTokens = sqliteTable(
  "agent_tokens",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    /** Lower-case hex SHA-256 of the full token string. */
    tokenHash: text("token_hash").notNull(),
    kind: text("kind", { enum: AGENT_TOKEN_KINDS }).notNull().default("static"),
    /** Null for a static token. */
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
    createdAt: createdAt(),
    /**
     * The MCP client this token last connected with, as the client named
     * itself in `initialize` (e.g. "claude-code"). Self-reported: shown to the
     * approver as a label, never used to decide anything.
     */
    clientName: text("client_name"),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    uniqueIndex("agent_tokens_hash").on(t.tokenHash),
    index("agent_tokens_agent").on(t.agentId),
  ],
);

/**
 * Calls run only on an `active` account. One starts `active`,
 * `sign_in_needed` (it signs in with OAuth, and its owner hasn't yet) or
 * `reconnect_required` (a key it needs isn't stored). Storing a credential
 * makes it `active` and a failed refresh makes it `reconnect_required`;
 * nothing returns it to `sign_in_needed`.
 */
export const ACCOUNT_STATUSES = ["active", "sign_in_needed", "reconnect_required"] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

export const accounts = sqliteTable(
  "accounts",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id),
    /** The name agents and rules use, e.g. "gmail-work". */
    alias: text("alias").notNull(),
    provider: text("provider").notNull(),
    /** Non-secret settings (base URL, upstream command, …). Secrets live in `credentials`. */
    settings: text("settings", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    status: text("status", { enum: ACCOUNT_STATUSES }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("accounts_org_alias").on(t.orgId, t.alias)],
);

/**
 * Encrypted credentials (I-02). Envelope encryption: `ciphertext` is sealed
 * with a per-row data key, and `wrapped_key` is that data key sealed with the
 * master key version `key_version`. Both seals bind the row's identity as
 * associated data, so rows cannot be swapped between accounts.
 */
export const credentials = sqliteTable(
  "credentials",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    keyVersion: integer("key_version").notNull(),
    wrappedKey: blob("wrapped_key", { mode: "buffer" }).notNull(),
    ciphertext: blob("ciphertext", { mode: "buffer" }).notNull(),
    /** Plaintext so refresh can be scheduled without decrypting; null when it never expires. */
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
    createdAt: createdAt(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [uniqueIndex("credentials_account").on(t.accountId)],
);

/**
 * The secret of an OAuth client an account's owner registered with a remote
 * MCP server themselves (I-02). The client's id is public and lives in the
 * account's settings; its secret is sealed here with the master key, bound
 * to the account, and only ever sent to the server's token endpoint.
 */
export const clientSecrets = sqliteTable("client_secrets", {
  accountId: text("account_id")
    .primaryKey()
    .references(() => accounts.id),
  sealed: blob("sealed", { mode: "buffer" }).notNull(),
  createdAt: createdAt(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

/**
 * One row per master key version: a known value sealed with that key. Boot
 * opens it to prove the configured key is the one the credentials were
 * written with; a mismatch keeps the agent plane down.
 */
export const vaultKeys = sqliteTable("vault_keys", {
  version: integer("version").primaryKey(),
  check: blob("check", { mode: "buffer" }).notNull(),
  createdAt: createdAt(),
});

/**
 * Enrolled WebAuthn credentials. Enrollment runs only from a one-time link
 * printed over the admin socket.
 */
export const passkeys = sqliteTable(
  "passkeys",
  {
    /** The credential id, base64url, as the authenticator reports it. */
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    /** COSE public key. */
    publicKey: blob("public_key", { mode: "buffer" }).notNull(),
    /** Signature counter; an assertion that doesn't advance a nonzero counter is refused. */
    counter: integer("counter").notNull(),
    transports: text("transports", { mode: "json" }).$type<string[]>().notNull(),
    /**
     * The relying party (public_url's host) it was made for; it signs only
     * there. Null for passkeys made before heel recorded it.
     */
    rpId: text("rp_id"),
    createdAt: createdAt(),
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("passkeys_user").on(t.userId)],
);

/** One-time enrollment links from `heel user enroll`; valid 15 minutes. */
export const enrollments = sqliteTable(
  "enrollments",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    /** SHA-256 of the link token; the token itself is shown once and never stored. */
    tokenHash: text("token_hash").notNull(),
    createdAt: createdAt(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    /**
     * A recovery link (the user already has a passkey, and the link came from
     * the CLI rather than from one of their passkeys) works only from here, so
     * the person can cancel it if they didn't make it. Null: works at once.
     */
    notBefore: integer("not_before", { mode: "timestamp_ms" }),
    usedAt: integer("used_at", { mode: "timestamp_ms" }),
  },
  (t) => [uniqueIndex("enrollments_token_hash").on(t.tokenHash)],
);
