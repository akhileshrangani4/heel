import { z } from "zod";

/** A TCP listen address, `host:port` or `[ipv6]:port`. */
export interface ListenAddress {
  host: string;
  port: number;
}

export const LOG_LEVELS = ["fatal", "error", "warn", "info", "debug", "trace"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

const LISTEN_PATTERN = /^(?:\[(?<v6>[0-9A-Fa-f:.]+)\]|(?<host>[^\s:[\]]+)):(?<port>\d{1,5})$/;

/** Pure: parses `host:port`; returns null when the text is not one. */
export function parseListenAddress(text: string): ListenAddress | null {
  const groups = LISTEN_PATTERN.exec(text)?.groups;
  if (!groups) return null;
  const port = Number(groups["port"]);
  const host = groups["v6"] ?? groups["host"];
  if (host === undefined || !Number.isInteger(port) || port > 65_535) return null;
  return { host, port };
}

const listenAddress = z.string().transform((text, ctx): ListenAddress => {
  const parsed = parseListenAddress(text);
  if (parsed) return parsed;
  ctx.addIssue({ code: "custom", message: `expected host:port, got "${text}"` });
  return z.NEVER;
});

const httpUrl = z.url({ protocol: /^https?$/, error: "expected an http:// or https:// URL" });

const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Pure: true for http(s) URLs on this host, the one place plain http is tolerated. */
export function isLoopbackUrl(url: URL): boolean {
  return LOOPBACK_HOSTNAMES.has(url.hostname);
}

/**
 * An endpoint heel sends secrets or audit rows to: https://, or http:// on
 * loopback only (for development and in-process tests).
 */
const secureUrl = httpUrl.refine(
  (text) => {
    const url = new URL(text);
    return url.protocol === "https:" || isLoopbackUrl(url);
  },
  { error: "expected an https:// URL (http:// is allowed only on localhost)" },
);

/** An HTTP header field name (RFC 9110 token). */
const headerName = z.string().regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/, "expected a header name");

const groupName = z.string().min(1);

/**
 * `oidc:` turns on team sign-in. Without it the
 * install is single-user and passkey-only. `roles` maps IdP groups to heel
 * roles; at least one admin group is required, or nobody could edit org rules.
 */
/**
 * `drafting:` turns on `heel rules draft`: any OpenAI-compatible
 * endpoint. Without it, drafting is off and nothing else changes (I-17).
 */
const DraftingSectionSchema = z.strictObject({
  /** The API base, e.g. https://api.openai.com/v1; https, or http on localhost. */
  base_url: secureUrl,
  model: z.string().min(1).max(200),
  /** HEEL_DRAFTING_API_KEY in the environment takes precedence. Relative paths resolve against $HEEL_HOME. */
  api_key_file: z.string().min(1).optional(),
});

/**
 * `adapters.approval`: approval adapters, which add advisory hints to the
 * approval page for a pending request (core/hints.ts). They can't change a
 * verdict. Off by default; `jev` sends pending calls to TypeSafe.
 */
const ApprovalAdapterSchema = z.strictObject({
  jev: z.strictObject({
    model: z.string().min(1).max(100).default("jev-latest"),
    /** HEEL_TYPESAFE_API_KEY in the environment takes precedence. Relative to $HEEL_HOME. */
    api_key_file: z.string().min(1).optional(),
  }),
});

const OidcSectionSchema = z.strictObject({
  issuer: secureUrl,
  client_id: z.string().min(1),
  /**
   * Confidential clients only. HEEL_OIDC_CLIENT_SECRET in the environment
   * takes precedence. Without either, heel is a public client and relies on
   * PKCE alone. Relative paths resolve against $HEEL_HOME.
   */
  client_secret_file: z.string().min(1).optional(),
  scopes: z
    .array(z.string().regex(/^[\x21\x23-\x5B\x5D-\x7E]+$/, "expected a scope token"))
    .default(["openid", "profile", "email"])
    .refine((scopes) => scopes.includes("openid"), { error: 'scopes must include "openid"' }),
  /** The ID token or userinfo claim holding the user's groups; dotted paths reach nested claims. */
  groups_claim: z.string().min(1).default("groups"),
  roles: z.strictObject({
    admin: z.array(groupName).min(1),
    member: z.array(groupName).default([]),
  }),
});

/**
 * The optional SIEM sink: batched HTTPS POSTs of JSON
 * Lines, retried with backoff, with a backlog alert when it falls behind.
 */
/**
 * Where approval notifications go. Web push is always
 * available once someone turns it on from the approval page; email and Slack
 * are on when their section is present. Secrets live in files, with an
 * environment variable taking precedence, like the SIEM token.
 */
const NotifySectionSchema = z.strictObject({
  web_push: z
    .strictObject({
      /** The VAPID key pair, created on first boot. Relative to $HEEL_HOME. */
      key_file: z.string().min(1).default("vapid.json"),
      /**
       * A `mailto:` or `https:` contact push services can reach. Defaults to the
       * public URL, or heel's site when that is `http:` or localhost.
       */
      subject: z
        .string()
        .regex(/^(mailto:|https:\/\/)/, "expected a mailto: or https:// contact")
        .optional(),
    })
    .prefault({}),
  email: z
    .strictObject({
      host: z.string().min(1),
      port: z.int().min(1).max(65_535).default(587),
      /** true for implicit TLS (usually port 465); otherwise STARTTLS is required. */
      tls: z.boolean().default(false),
      username: z.string().min(1).optional(),
      /** HEEL_SMTP_PASSWORD in the environment takes precedence. Relative to $HEEL_HOME. */
      password_file: z.string().min(1).optional(),
      /** The From header, e.g. "heel <heel@example.com>". */
      from: z.string().min(3),
    })
    .optional(),
  slack: z
    .strictObject({
      /** A bot token with chat:write and users:read.email. HEEL_SLACK_TOKEN takes precedence. */
      token_file: z.string().min(1),
    })
    .optional(),
});

const SiemSectionSchema = z.strictObject({
  url: secureUrl,
  auth: z
    .strictObject({
      header: headerName.default("Authorization"),
      /** Prefix before the token, e.g. "Bearer" or "Splunk"; "" sends the bare token. */
      scheme: z
        .string()
        .regex(/^[A-Za-z0-9._~+/-]*$/, "expected an auth scheme")
        .default("Bearer"),
      /** HEEL_SIEM_TOKEN in the environment takes precedence. Relative to $HEEL_HOME. */
      token_file: z.string().min(1),
    })
    .optional(),
  batch_size: z.int().min(1).max(5_000).default(500),
  /** How often an idle sink looks for new rows. */
  interval_seconds: z.number().positive().max(3_600).default(5),
  timeout_seconds: z.number().positive().max(300).default(10),
  /** Alert admins when undelivered rows exceed `rows`, or the oldest is older than `minutes`. */
  backlog_alert: z
    .strictObject({
      rows: z.int().min(1).default(10_000),
      minutes: z.number().positive().default(15),
    })
    .prefault({}),
});

/**
 * The on-disk shape of `heel.yaml`. Keys are snake_case as written by
 * operators; unknown keys are errors so a typo never silently falls back to a
 * default.
 */
export const HeelConfigFileSchema = z.strictObject({
  /** SQLite file. Relative paths resolve against $HEEL_HOME. */
  database: z.string().min(1).default("heel.db"),
  /**
   * The human plane's public origin; its host becomes the WebAuthn RP ID.
   * Only https:// may serve the human plane, except localhost. Unset, it is http://localhost on
   * `listen.human`'s port, so moving the approval page's port moves its links.
   */
  public_url: httpUrl.optional(),
  /**
   * Where cloud agents (Claude, ChatGPT, Grok connectors) reach the agent
   * plane, e.g. through a reverse proxy. Setting it turns on OAuth for
   * connectors: heel's human plane becomes their authorization server.
   * https, or http on localhost.
   */
  agent_public_url: secureUrl.optional(),
  listen: z
    .strictObject({
      agent: listenAddress.default({ host: "127.0.0.1", port: 7300 }),
      human: listenAddress.default({ host: "127.0.0.1", port: 7301 }),
    })
    .prefault({}),
  /**
   * Unix socket for `heel connect`, `heel agent`, `heel pause`, … Defaults
   * to /run/heel/admin.sock for a server install (HEEL_HOME at
   * /var/lib/heel), and to $HEEL_HOME/admin.sock for any other home, so a
   * personal install needs no root-owned directory.
   */
  admin_socket: z.string().min(1).optional(),
  vault: z
    .strictObject({
      /**
       * File holding the base64 master key. HEEL_MASTER_KEY in the
       * environment takes precedence. Relative paths resolve against
       * $HEEL_HOME.
       */
      key_file: z.string().min(1).default("master.key"),
    })
    .prefault({}),
  log: z
    .strictObject({
      level: z.enum(LOG_LEVELS).default("info"),
    })
    .prefault({}),
  oidc: OidcSectionSchema.optional(),
  drafting: DraftingSectionSchema.optional(),
  adapters: z
    .strictObject({
      // One for now: adapters are stored by name, and the only kind is jev.
      approval: z.array(ApprovalAdapterSchema).max(1).default([]),
    })
    .prefault({}),
  audit: z
    .strictObject({
      siem: SiemSectionSchema.optional(),
    })
    .prefault({}),
  notify: NotifySectionSchema.prefault({}),
  /**
   * How many sandboxes (code-mode scripts and `heel run` commands) may run
   * at once, per agent and in all. A request over either is refused with
   * `busy`. `total` defaults to one per GiB of the host's memory, less one,
   * between 2 and 16.
   */
  sandboxes: z
    .strictObject({
      per_agent: z.int().min(1).max(1_000).default(4),
      total: z.int().min(1).max(10_000).optional(),
    })
    .prefault({}),
  /**
   * A tunnel heel runs alongside itself: `cloudflare.config` is
   * a cloudflared config file, relative to heel's home, that `heel init
   * --approve-from cloudflare` writes. heel runs `cloudflared tunnel run`
   * with it and restarts it if it stops.
   */
  tunnel: z
    .strictObject({
      cloudflare: z.strictObject({ config: z.string().min(1) }).optional(),
    })
    .prefault({}),
  /**
   * Suggested rules from what you approve and deny: after
   * `decisions` of the same kind on at least `days` different days, in the
   * last 30. `enabled: false` turns suggestions off.
   */
  learning: z
    .strictObject({
      enabled: z.boolean().default(true),
      decisions: z.int().min(2).max(1_000).default(5),
      days: z.int().min(1).max(30).default(2),
    })
    .prefault({}),
  providers: z
    .strictObject({
      /**
       * The operator's Google OAuth client (a "Web application" client in
       * Google Cloud), for signing in Gmail accounts. Its redirect URI is
       * `public_url` + /oauth/google/callback. Without it, Gmail accounts
       * can be connected but not signed in.
       */
      google: z
        .strictObject({
          client_id: z.string().min(1),
          /** HEEL_GOOGLE_CLIENT_SECRET in the environment takes precedence. Relative to $HEEL_HOME. */
          client_secret_file: z.string().min(1).default("google-client-secret"),
        })
        .optional(),
      /**
       * The operator's Microsoft app registration (a web platform with
       * delegated Mail permissions), for signing in Outlook accounts. Its
       * redirect URI is `public_url` + /oauth/microsoft/callback.
       */
      microsoft: z
        .strictObject({
          client_id: z.string().min(1),
          /** HEEL_MICROSOFT_CLIENT_SECRET in the environment takes precedence. Relative to $HEEL_HOME. */
          client_secret_file: z.string().min(1).default("microsoft-client-secret"),
          /** `common`, `organizations`, `consumers`, or a tenant id or domain. */
          tenant: z
            .string()
            .regex(
              /^[A-Za-z0-9.-]{1,100}$/,
              "expected common, organizations, consumers or a tenant",
            )
            .default("common"),
        })
        .optional(),
    })
    .prefault({}),
});

export type HeelConfigFile = z.output<typeof HeelConfigFileSchema>;

/**
 * Pure: why the human plane must not start on this public URL, or null when
 * it may. Passkeys are bound to the RP ID, so a plain-http origin anywhere but
 * localhost would let a network attacker phish approvals.
 */
export function humanPlaneUrlProblem(publicUrl: URL): string | null {
  if (publicUrl.protocol === "https:") return null;
  if (isLoopbackUrl(publicUrl)) return null;
  return `public_url must be https:// (got ${publicUrl.origin}); only localhost may use http://`;
}
