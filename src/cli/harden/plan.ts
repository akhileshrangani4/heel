import type { ApiResult, CloudflareApi } from "./api.ts";
import {
  bypassUris,
  type HardenState,
  type HardenTarget,
  RATE_LIMIT_TAG,
  type RateLimitRule,
} from "./probe.ts";

/**
 * Pure: what `heel harden` changes at Cloudflare, step by step, from what's
 * there now. A step that's already right is listed under `found` instead, so
 * a rerun changes nothing.
 */

export interface HardenStep {
  id: "login" | "access" | "bypass" | "rate-limit" | "dns";
  title: string;
  run: (api: CloudflareApi) => Promise<ApiResult<unknown>>;
}

export interface HardenPlan {
  steps: HardenStep[];
  found: string[];
}

/** How long an Access sign-in lasts: a month, so the phone isn't asked every day. */
const SESSION = "720h";

/** Requests one address may make to the approval page in 10 seconds (the Free plan's window). */
export const RATE_LIMIT_REQUESTS = 60;

/** Pure: the rate-limit rule heel adds, on the approval hostname only. */
export function rateLimitRule(hostname: string): RateLimitRule {
  return {
    description: RATE_LIMIT_TAG,
    expression: `(http.host eq "${hostname}")`,
    action: "block",
    ratelimit: {
      characteristics: ["ip.src", "cf.colo.id"],
      period: 10,
      requests_per_period: RATE_LIMIT_REQUESTS,
      mitigation_timeout: 10,
    },
  };
}

async function then<T>(
  first: Promise<ApiResult<T>>,
  next: (result: T) => Promise<ApiResult<unknown>>,
): Promise<ApiResult<unknown>> {
  const done = await first;
  if (!done.ok) return done;
  return next(done.result);
}

/** Pure: the steps that make Cloudflare match what heel harden promises. */
export function planHarden(state: HardenState, target: HardenTarget): HardenPlan {
  const steps: HardenStep[] = [];
  const found: string[] = [];
  const account = `/accounts/${state.zone.accountId}/access`;
  const { hostname, email } = target;

  if (state.loginMethods === 0) {
    steps.push({
      id: "login",
      title: "Added Access's one-time PIN login: Cloudflare emails a code to sign in",
      run: (api) =>
        api.send("POST", `${account}/identity_providers`, {
          name: "One-time PIN",
          type: "onetimepin",
          config: {},
        }),
    });
  } else {
    found.push(`${state.loginMethods} Access login method(s) at ${state.team}`);
  }

  if (state.app === null) {
    steps.push({
      id: "access",
      title: `Put Cloudflare Access in front of ${hostname}, letting in only ${email}`,
      run: (api) =>
        then(
          api.send<{ id: string }>("POST", `${account}/policies`, {
            name: `heel: ${email}`,
            decision: "allow",
            include: [{ email: { email } }],
            session_duration: SESSION,
          }),
          (policy) =>
            api.send("POST", `${account}/apps`, {
              name: "heel approvals",
              type: "self_hosted",
              domain: hostname,
              session_duration: SESSION,
              app_launcher_visible: false,
              policies: [{ id: policy.id, precedence: 1 }],
            }),
        ),
    });
  } else {
    found.push(`Access app "${state.app.name ?? state.app.id}" on ${hostname} (left as it is)`);
  }

  if (target.agentHostname !== null && state.bypass === null) {
    steps.push({
      id: "bypass",
      title: `Let agents reach ${hostname}'s sign-in paths past Access (/.well-known, /oauth/register, /oauth/token)`,
      run: (api) =>
        then(
          api.send<{ id: string }>("POST", `${account}/policies`, {
            name: "heel: agent sign-in paths",
            decision: "bypass",
            include: [{ everyone: {} }],
          }),
          (policy) =>
            api.send("POST", `${account}/apps`, {
              name: "heel agent sign-in",
              type: "self_hosted",
              destinations: bypassUris(hostname).map((uri) => ({ type: "public", uri })),
              app_launcher_visible: false,
              policies: [{ id: policy.id, precedence: 1 }],
            }),
        ),
    });
  } else if (state.bypass !== null) {
    found.push(`Access bypass for agents' sign-in paths on ${hostname}`);
  }

  const rules = state.rateLimit?.rules ?? [];
  // A rule of the owner's own on this hostname counts too: Cloudflare's Free plan allows one.
  const onHost = (rule: RateLimitRule) =>
    rule.description === RATE_LIMIT_TAG || (rule.expression ?? "").includes(`"${hostname}"`);
  const existing = rules.find(onHost);
  if (existing !== undefined) {
    found.push(
      `Rate limit on ${hostname} ("${existing.description ?? existing.id}", left as it is)`,
    );
  } else {
    const path = `/zones/${state.zone.id}/rulesets/phases/http_ratelimit/entrypoint`;
    // Cloudflare's own fields on the rules already there (version, last_updated) aren't sent back.
    const kept = rules.map(({ id, description, expression, action, ratelimit, enabled }) => ({
      id,
      description,
      expression,
      action,
      ratelimit,
      enabled,
    }));
    steps.push({
      id: "rate-limit",
      title: `Rate-limited ${hostname}: ${RATE_LIMIT_REQUESTS} requests per address every 10 seconds, then a block`,
      run: (api) => api.send("PUT", path, { rules: [...kept, rateLimitRule(hostname)] }),
    });
  }

  for (const record of state.staleDns) {
    steps.push({
      id: "dns",
      title: `Removed ${record.name}, a DNS name still pointing at heel's tunnel that heel no longer serves`,
      run: (api) => api.send("DELETE", `/zones/${state.zone.id}/dns_records/${record.id}`),
    });
  }
  if (state.staleDns.length === 0) found.push("No old DNS names pointing at heel's tunnel");

  return { steps, found };
}
