import { z } from "zod";
import type { Failure } from "../util/result.ts";
import type { OAuthTokens } from "./refresh.ts";
import { Secret } from "./secret.ts";

const OAuthPayloadSchema = z.strictObject({
  type: z.literal("oauth"),
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1).optional(),
  expiresAt: z.number().int().optional(),
  scope: z.string().optional(),
  /**
   * The OAuth client that issued these tokens, so they refresh with the same
   * one: heel's built-in Google client, or the operator's own. Absent on
   * tokens stored before heel had a built-in client: those came from the
   * operator's.
   */
  clientId: z.string().min(1).optional(),
});

const StaticPayloadSchema = z.strictObject({
  type: z.literal("static"),
  /** An API key, personal access token, bot token, kubeconfig, … */
  value: z.string().min(1),
});

const CredentialPayloadSchema = z.discriminatedUnion("type", [
  OAuthPayloadSchema,
  StaticPayloadSchema,
]);

/** What `heel connect` hands the vault to store. */
export type CredentialPayload = z.output<typeof CredentialPayloadSchema>;
export type OAuthPayload = z.output<typeof OAuthPayloadSchema>;

/** A decrypted credential. Every secret field is wrapped so it cannot be logged. */
export type Credential =
  | {
      type: "oauth";
      accessToken: Secret;
      refreshToken: Secret | null;
      expiresAt: Date | null;
      scope: string | null;
    }
  | { type: "static"; value: Secret };

/**
 * Pure: validates a payload without letting a validation error carry it.
 * Returns the paths of the fields that failed, never their values.
 */
export function parsePayload(
  payload: unknown,
): { ok: true; payload: CredentialPayload } | (Failure<"invalid_fields"> & { fields: string }) {
  const parsed = CredentialPayloadSchema.safeParse(payload);
  if (parsed.success) return { ok: true, payload: parsed.data };
  const fields = parsed.error.issues.map((issue) => issue.path.join(".") || "(root)").join(", ");
  return {
    ok: false,
    code: "invalid_fields",
    message: `invalid credential fields: ${fields}`,
    fields,
  };
}

function optionalSecret(value: string | undefined): Secret | null {
  if (value === undefined) return null;
  return new Secret(value);
}

function optionalDate(epochMs: number | undefined): Date | null {
  if (epochMs === undefined) return null;
  return new Date(epochMs);
}

/** Pure: wraps a validated payload's secret fields. */
export function toCredential(payload: CredentialPayload): Credential {
  if (payload.type === "static") return { type: "static", value: new Secret(payload.value) };
  return {
    type: "oauth",
    accessToken: new Secret(payload.accessToken),
    refreshToken: optionalSecret(payload.refreshToken),
    expiresAt: optionalDate(payload.expiresAt),
    scope: payload.scope ?? null,
  };
}

/** Pure: the payload to store after a refresh; keeps the old refresh token unless rotated. */
export function refreshedPayload(previous: OAuthPayload, tokens: OAuthTokens): OAuthPayload {
  const refreshToken = tokens.refreshToken ?? previous.refreshToken;
  const scope = tokens.scope ?? previous.scope;
  return {
    type: "oauth",
    accessToken: tokens.accessToken,
    ...(refreshToken !== undefined && { refreshToken }),
    ...(tokens.expiresAt !== undefined && { expiresAt: tokens.expiresAt }),
    ...(scope !== undefined && { scope }),
    ...(previous.clientId !== undefined && { clientId: previous.clientId }),
  };
}
