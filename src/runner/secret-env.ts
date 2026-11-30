/**
 * heel's own secrets that it can read from its environment, and the file
 * setting that holds each one instead.
 *
 * On macOS any process of heel's user, sandboxed or not, can read heel's
 * starting environment through `sysctl` (KERN_PROCARGS2), which Seatbelt
 * doesn't mediate. Deleting a variable from `process.env` doesn't help: the
 * kernel returns the environment the process started with. So with any of
 * these set, the sandbox stays off on macOS (see probe.ts).
 */
import type { Failure } from "../util/result.ts";

/** Each secret variable heel reads, and the heel.yaml setting to use instead. */
export const SECRET_ENV: Readonly<Record<string, string>> = {
  HEEL_MASTER_KEY: "vault.key_file",
  HEEL_DRAFTING_API_KEY: "drafting.api_key_file",
  HEEL_TYPESAFE_API_KEY: "adapters.approval[].jev.api_key_file",
  HEEL_OIDC_CLIENT_SECRET: "oidc.client_secret_file",
  HEEL_GOOGLE_CLIENT_SECRET: "providers.google.client_secret_file",
  HEEL_MICROSOFT_CLIENT_SECRET: "providers.microsoft.client_secret_file",
  HEEL_SMTP_PASSWORD: "notify.email.password_file",
  HEEL_SLACK_TOKEN: "notify.slack.token_file",
  HEEL_SIEM_TOKEN: "audit.siem.auth.token_file",
};

/** Pure: the secret variables set (non-empty) in `env`, in `SECRET_ENV` order. */
export function secretEnvSet(env: Readonly<Record<string, string | undefined>>): string[] {
  return Object.keys(SECRET_ENV).filter((name) => (env[name] ?? "") !== "");
}

/** Pure: why the sandbox stays off, when `env` holds one of heel's secrets. */
export function secretEnvFailure(
  env: Readonly<Record<string, string | undefined>>,
): Failure<"secret_in_environment"> | undefined {
  const set = secretEnvSet(env);
  if (set.length === 0) return undefined;
  const moves = set.map((name) => `${name} (use ${SECRET_ENV[name]})`).join(", ");
  return {
    ok: false,
    code: "secret_in_environment",
    message: `on macOS any program of heel's user can read heel's environment, so the sandbox stays off while it holds a secret: ${moves}. Put each in the file setting named and unset the variable.`,
  };
}
