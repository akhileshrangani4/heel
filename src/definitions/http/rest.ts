import { githubRest } from "./github-rest.ts";
import { gmailRest } from "./gmail-rest.ts";

/**
 * The built-in providers' REST paths: a request to a provider's own API,
 * sent through
 * `/http/<account>/...`, becomes a call to heel's native tool for it, so
 * actions, recipients, items, state checks and hiding behave exactly as
 * over MCP. The answer is the tool's own result, as JSON. Paths heel has no
 * mapping for are refused. Pure. Each provider's routes are in
 * `gmail-rest.ts` and `github-rest.ts`.
 */

export interface RestCall {
  tool: string;
  args: Record<string, unknown>;
}

export interface RestRequest {
  method: string;
  path: string;
  query: Record<string, string | string[]>;
  /** The JSON body, parsed; undefined when there is none. */
  json?: unknown;
}

/** The REST map for a built-in provider, or undefined when it has none. */
export function restMapFor(
  provider: string,
): ((request: RestRequest) => RestCall | null) | undefined {
  if (provider === "gmail") return gmailRest;
  if (provider === "github") return githubRest;
  return undefined;
}
