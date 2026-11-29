import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { type DeliveryTarget, webPushSender } from "../../src/notify/channels.ts";
import { noticeText } from "../../src/notify/message.ts";
import { Notifier } from "../../src/notify/notifier.ts";
import { requestConnection } from "../../src/requests/connection.ts";
import { findRequest, rejectRequest } from "../../src/store/agent-requests.ts";
import { savePushSubscription } from "../../src/store/notifications.ts";
import { notificationDeliveries } from "../../src/store/schema/notifications.ts";
import { agents } from "../../src/store/schema/org.ts";
import { agentRequests } from "../../src/store/schema/proposals.ts";
import { captureLogger } from "../helpers/log.ts";
import { mcpHarness } from "../helpers/mcp.ts";
import { oneRule } from "../helpers/pipeline.ts";
import { fakeSender, NOW, PHONE, PUBLIC_URL, setUp } from "./agent-requests-setup.ts";

/**
 * Connection requests reach their owner: one notification per channel and
 * target, with the agent's why. The outbox and the request store are real;
 * senders are fakes.
 */

const TABLET = "https://push.example.com/send/tablet-1";

describe("connection request notifications", () => {
  it("reach the agent's owner with the agent's why, and stop once the request is decided", async () => {
    const { t, notifierWith } = setUp();
    const agent = t.db.select().from(agents).get();
    if (agent === undefined) throw new Error("the agent exists");
    const asked = requestConnection(
      t.db,
      { orgId: t.orgId, ownerId: t.ownerId, agentId: agent.id },
      { service: "gmail", alias: "inbox-new", why: "so I can triage your mail" },
      NOW,
    );
    if (!asked.ok) throw new Error(asked.message);
    const email = fakeSender("email");
    const notifier = notifierWith([email.sender]);
    notifier.agentRequested(asked.requestId);
    await notifier.drain();
    expect(email.sent.map((s) => s.notice)).toEqual([
      {
        kind: "connection",
        agent: "repo-bot",
        service: "Gmail",
        reason: "so I can triage your mail",
        url: `https://heel.example.com/requests/${asked.requestId}`,
        tag: `connection:${agent.id}:inbox-new`,
      },
    ]);
    // What the owner reads names the service, not the alias the agent picked.
    expect(email.sent.map((s) => noticeText(s.notice))).toEqual([
      { title: "Connect Gmail?", body: "repo-bot gave a reason. Open heel to read it." },
    ]);

    // A second request, rejected before its notice goes out, sends nothing.
    const second = requestConnection(
      t.db,
      { orgId: t.orgId, ownerId: t.ownerId, agentId: agent.id },
      { service: "outlook", alias: "outlook-new" },
      NOW,
    );
    if (!second.ok) throw new Error(second.message);
    const row = findRequest(t.db, t.orgId, second.requestId);
    if (row === null) throw new Error("stored");
    rejectRequest(t.db, row, t.ownerId, NOW);
    notifier.agentRequested(second.requestId);
    await notifier.drain();
    expect(email.sent).toHaveLength(1);
  });
});

describe("one connection request, one notification", () => {
  it("queues exactly one delivery per channel and target, and sends each once", async () => {
    const { t, agentId, notifierWith } = setUp();
    savePushSubscription(t.db, {
      orgId: t.orgId,
      userId: t.ownerId,
      endpoint: TABLET,
      p256dh: "p256dh-key-2",
      auth: "auth-secret-2",
      now: NOW,
    });
    const asked = requestConnection(
      t.db,
      { orgId: t.orgId, ownerId: t.ownerId, agentId },
      { service: "linear", alias: "notify-test", why: "Notification test only." },
      NOW,
    );
    if (!asked.ok) throw new Error(asked.message);
    const push = fakeSender("web_push");
    const email = fakeSender("email");
    const slack = fakeSender("slack");
    const notifier = notifierWith([push.sender, email.sender, slack.sender]);

    // Told twice, and drained again and again: nothing goes out a second time.
    notifier.agentRequested(asked.requestId);
    notifier.agentRequested(asked.requestId);
    await Promise.all([notifier.drain(), notifier.drain()]);
    await notifier.drain();

    const rows = t.db
      .select()
      .from(notificationDeliveries)
      .where(eq(notificationDeliveries.requestId, asked.requestId))
      .all();
    expect(rows.map((d) => [d.channel, d.target, d.status, d.attempts]).sort()).toEqual(
      [
        ["email", "owner@example.com", "sent", 0],
        ["slack", "owner@example.com", "sent", 0],
        ["web_push", PHONE, "sent", 0],
        ["web_push", TABLET, "sent", 0],
      ].sort(),
    );
    const endpoint = (target: DeliveryTarget) => {
      if (target.channel === "web_push") return target.subscription.endpoint;
      return target.email;
    };
    expect(push.sent.map((s) => endpoint(s.target)).sort()).toEqual([PHONE, TABLET].sort());
    expect(email.sent).toHaveLength(1);
    expect(slack.sent).toHaveLength(1);
  });

  it("gives a request that replaces a waiting one the same tag, so a device shows it once", async () => {
    const { t, agentId, notifierWith } = setUp();
    const push = fakeSender("web_push");
    const notifier = notifierWith([push.sender]);
    const who = { orgId: t.orgId, ownerId: t.ownerId, agentId };
    const ask = (alias: string) => {
      const asked = requestConnection(t.db, who, { service: "linear", alias }, NOW);
      if (!asked.ok) throw new Error(asked.message);
      notifier.agentRequested(asked.requestId);
      return asked.requestId;
    };

    const first = ask("notify-test");
    await notifier.drain();
    // The agent asks again for the same name: the first request is replaced.
    const again = ask("notify-test");
    await notifier.drain();
    const other = ask("linear-work");
    await notifier.drain();

    expect(findRequest(t.db, t.orgId, first)?.status).toBe("superseded");
    const [a, b, c] = push.sent.map((s) => s.notice);
    expect(a?.url).not.toBe(b?.url);
    expect(a?.tag).toBe(b?.tag);
    expect(c?.tag).not.toBe(a?.tag);
    expect(b?.url).toContain(again);
    expect(c?.url).toContain(other);
  });

  it("ends with a web push delivery marked sent, from the agent's heel_request_connection", async () => {
    const pushes: { payload: unknown }[] = [];
    let notifier: Notifier | null = null;
    const h = await mcpHarness({
      owner: oneRule("{ action: email.send }", "ask"),
      onAgentRequest: (requestId) => notifier?.agentRequested(requestId),
    });
    const log = captureLogger();
    notifier = new Notifier({
      db: h.t.db,
      orgId: h.t.orgId,
      log: log.logger,
      publicUrl: PUBLIC_URL,
      // The real web push sender; only the push service is a fake.
      senders: [
        webPushSender({
          keys: { publicKey: "pub", privateKey: "priv" },
          subject: "mailto:ops@example.com",
          send: async (_subscription, payload) => {
            pushes.push({ payload: JSON.parse(String(payload)) });
            return { statusCode: 201, body: "", headers: {} };
          },
        }),
      ],
    });
    savePushSubscription(h.t.db, {
      orgId: h.t.orgId,
      userId: h.t.ownerId,
      endpoint: PHONE,
      p256dh: "p256dh-key",
      auth: "auth-secret",
      now: new Date(),
    });

    const client = await h.connect("/mcp/notes");
    const result = await client.callTool({
      name: "heel_request_connection",
      arguments: {
        service: "linear",
        alias: "notify-test",
        why: "Notification test only. Please reject this request.",
      },
    });
    expect(result.structuredContent).toMatchObject({ status: "requested" });
    await notifier.drain();

    const [request] = h.t.db.select().from(agentRequests).all();
    if (request === undefined) throw new Error("the request is stored");
    expect(
      h.t.db
        .select()
        .from(notificationDeliveries)
        .where(eq(notificationDeliveries.requestId, request.id))
        .all(),
    ).toMatchObject([
      { channel: "web_push", target: PHONE, status: "sent", attempts: 0, lastError: null },
    ]);
    expect(pushes).toEqual([
      {
        payload: {
          title: "Connect Linear?",
          body: "inbox-bot: Notification test only. Please reject this request.",
          url: `https://heel.example.com/requests/${request.id}`,
          tag: `connection:${request.agentId}:notify-test`,
        },
      },
    ]);
    expect(log.output()).toContain('"msg":"notification sent"');
    expect(log.output()).toContain(request.id);
  });
});
