import { describe, expect, it, onTestFinished } from "vitest";
import { openStore } from "../../src/store/db.ts";
import { newId } from "../../src/store/ids.ts";
import { agents } from "../../src/store/schema/org.ts";
import { backgroundScripts } from "../../src/store/schema/scripts.ts";
import { MASTER_KEY_ENV } from "../../src/vault/key.ts";
import { addAgentToken, adminOk, boot, configIn, newKey } from "../helpers/serve.ts";
import { addOtherOrg, tempDir } from "../helpers/store.ts";

/**
 * One heel can hold several orgs. `heel status` and the Agents page list the
 * running background scripts of this heel's org, not another org's.
 */

describe("background scripts of another org", () => {
  it("are left out of the admin socket's list", async () => {
    const config = configIn(tempDir("heel-boot-"));
    await boot(config, { [MASTER_KEY_ENV]: newKey() });
    await addAgentToken(config, "ci-bot");
    const store = openStore(config.databasePath);
    onTestFinished(() => store.close());
    const ours = store.db.select().from(agents).get();
    if (ours === undefined) throw new Error("ci-bot exists");
    const other = addOtherOrg(store.db);
    const now = new Date();
    for (const agent of [ours, { ...other, id: other.agentId, ownerId: other.userId }]) {
      store.db
        .insert(backgroundScripts)
        .values({
          id: newId("script"),
          orgId: agent.orgId,
          agentId: agent.id,
          ownerId: agent.ownerId,
          tokenId: "tok_test",
          status: "running",
          startedAt: now,
          updatedAt: now,
          expiresAt: new Date(now.getTime() + 60 * 60_000),
        })
        .run();
    }

    const listed = (await adminOk(config, { method: "scripts.list" })) as { agentName: string }[];

    expect(listed.map((s) => s.agentName)).toEqual(["ci-bot"]);
  });
});
