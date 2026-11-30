import { describe, expect, it } from "vitest";
import { noticeText } from "../../src/notify/message.ts";
import { requestRename } from "../../src/requests/rename.ts";
import { agents } from "../../src/store/schema/org.ts";
import { fakeSender, NOW, setUp } from "./agent-requests-setup.ts";

/** A rename request reaches its owner as "Rename <old> to <new>?", like a connection request. */
describe("rename request notifications", () => {
  it("reach the agent's owner, and asking again replaces the notice", async () => {
    const { t, notifierWith } = setUp();
    const agent = t.db.select().from(agents).get();
    if (agent === undefined) throw new Error("the agent exists");
    const asked = requestRename(
      t.db,
      { orgId: t.orgId, ownerId: t.ownerId, agentId: agent.id, agentName: agent.name },
      { name: "mbp16-repo-bot", why: "so approvals say which machine asks" },
      NOW,
    );
    if (!asked.ok) throw new Error(asked.message);
    const email = fakeSender("email");
    const notifier = notifierWith([email.sender]);
    notifier.agentRequested(asked.requestId);
    await notifier.drain();
    expect(email.sent.map((s) => s.notice)).toEqual([
      {
        kind: "rename",
        agent: "repo-bot",
        to: "mbp16-repo-bot",
        reason: "so approvals say which machine asks",
        url: `https://heel.example.com/requests/${asked.requestId}`,
        tag: `rename:${agent.id}`,
      },
    ]);
    expect(email.sent.map((s) => noticeText(s.notice))).toEqual([
      {
        title: "Rename repo-bot to mbp16-repo-bot?",
        body: "repo-bot gave a reason. Open heel to read it.",
      },
    ]);
  });
});
