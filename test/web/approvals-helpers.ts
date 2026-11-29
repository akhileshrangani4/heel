import { pendingId, SEND } from "../helpers/approvals.ts";
import { type Browser, type HumanPlaneHarness, humanPlaneHarness } from "../helpers/human-plane.ts";
import { oneRule } from "../helpers/pipeline.ts";

export const ASK_SENDS = oneRule("{ action: email.send }", "ask");

export async function setUp(): Promise<{
  h: HumanPlaneHarness;
  owner: Browser;
  approvalId: string;
  callHash: string;
}> {
  const h = humanPlaneHarness({ owner: ASK_SENDS });
  const owner = await h.signIn(await h.enroll());
  const approvalId = pendingId(await h.call({ args: SEND }));
  const callHash = h.audit().find((row) => row.approvalId === approvalId)?.callHash ?? "";
  return { h, owner, approvalId, callHash };
}

export function decide(
  h: HumanPlaneHarness,
  as: Browser,
  approvalId: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return h.ceremony(
    as,
    { url: `/approvals/${approvalId}/challenge`, body },
    `/approvals/${approvalId}/decide`,
  );
}
