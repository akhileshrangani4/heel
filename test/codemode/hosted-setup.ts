import { fileURLToPath } from "node:url";
import type { Pipeline } from "../../src/gateway/pipeline/pipeline.ts";
import type { CallRequest } from "../../src/gateway/pipeline/ports.ts";
import type { PipelineResult } from "../../src/gateway/pipeline/result.ts";

export const INSTALL_DIR = fileURLToPath(new URL("../..", import.meta.url));
export const AGENT = {
  orgId: "org",
  agentId: "agt",
  agentName: "bot",
  ownerId: "usr",
  tokenId: "tok",
};
export const RULE = { name: null, file: "rules/owner.yaml", line: 1 };

export function pipeline(onCall: (tool: string) => void = () => {}): Pipeline {
  return {
    async run(request: CallRequest): Promise<PipelineResult> {
      onCall(request.tool);
      return request.tool === "ask"
        ? { status: "pending", approvalId: "apr_1", rule: RULE }
        : {
            status: "allowed",
            result: { ok: true },
            via: { kind: "rule", rule: RULE, standingApprovalId: null },
          };
    },
  };
}
