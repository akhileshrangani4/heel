import { eq } from "drizzle-orm";
import { requestConnection } from "../../src/requests/connection.ts";
import { accounts } from "../../src/store/schema/org.ts";
import type { KeyCheck } from "../../src/vault/key-check.ts";
import { humanPlaneHarness } from "../helpers/human-plane.ts";
import { oneRule } from "../helpers/pipeline.ts";

export const READS = oneRule("{ kind: read }", "allow");

export function setUp(
  details: Parameters<typeof requestConnection>[2] = {
    service: "gmail",
    alias: "inbox-new",
    why: "so I can triage your work mail",
  },
  checkKey?: (provider: string, key: string) => Promise<KeyCheck>,
) {
  let fetched = 0;
  const h = humanPlaneHarness({
    owner: READS,
    ...(checkKey === undefined ? {} : { checkKey }),
    upstreamOAuth: {
      fetch: async () => {
        fetched++;
        return new Response("{}", { status: 500 });
      },
    },
  });
  const asked = requestConnection(
    h.t.db,
    { orgId: h.t.orgId, ownerId: h.t.ownerId, agentId: h.agent.agentId },
    details,
    h.clock.now,
  );
  if (!asked.ok) throw new Error(asked.problem);
  return { h, id: asked.requestId, fetched: () => fetched };
}

export const accountNamed = (h: ReturnType<typeof humanPlaneHarness>, alias: string) =>
  h.t.db.select().from(accounts).where(eq(accounts.alias, alias)).get();
