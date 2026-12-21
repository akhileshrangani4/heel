import { UPSTREAM_CALLBACK_PATH } from "../../definitions/mcp/upstream-oauth.ts";
import { startUpstreamSignIn } from "../../definitions/mcp/upstream-sign-in.ts";
import { failedSignIn } from "../../definitions/mcp/upstream-sign-ins.ts";
import type { AccountRecord } from "../../store/directory.ts";
import { errorShape } from "../../util/error-shape.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import { stuckNotice } from "../ui/sign-in-failure.ts";
import { back, type FailureNotes } from "./connection-notices.ts";

/**
 * Where to send the browser to start signing an account in to its remote
 * MCP server: the server's sign-in page or, when it can't start, back to
 * Connections with why. `identity: false` starts it without asking who the
 * person is, after the server refused that once.
 */
export async function upstreamSignInLocation(
  deps: Pick<HumanPlaneDeps, "log">,
  oauthDeps: Parameters<typeof startUpstreamSignIn>[0],
  failures: FailureNotes,
  start: { account: AccountRecord; userId: string; identity?: boolean },
): Promise<string> {
  const { account } = start;
  try {
    const url = await startUpstreamSignIn(oauthDeps, account, start.userId, {
      ...(start.identity === false && { identity: false }),
    });
    return url.toString();
  } catch (error) {
    deps.log.warn(
      { account: account.alias, error: errorShape(error) },
      "upstream sign-in couldn't start",
    );
    const failure = failedSignIn(error);
    oauthDeps.signIns.failed(account.id, failure);
    let message = "heel couldn't reach the server's sign-in.";
    const callbackUrl = new URL(UPSTREAM_CALLBACK_PATH, oauthDeps.publicUrl).toString();
    if (!failure.retryHelps) message = stuckNotice(failure.reason, callbackUrl);
    return back({ account: account.alias, failed: failures.add(account.alias, message) });
  }
}
