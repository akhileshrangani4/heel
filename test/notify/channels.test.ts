import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Transporter } from "nodemailer";
import { describe, expect, it } from "vitest";
import type { sendNotification } from "web-push";
import {
  emailSender,
  type SlackApi,
  slackSender,
  webPushSender,
} from "../../src/notify/channels.ts";
import { loadOrCreateVapidKeys, notifySetup } from "../../src/notify/setup.ts";
import { tempDir } from "../helpers/store.ts";
import { NOTICE } from "./notice-fixture.ts";

/**
 * The three senders, each against a fake of the library it wraps, and the
 * setup that builds them from `heel.yaml`.
 */

describe("web push", () => {
  const KEYS = { publicKey: "pub", privateKey: "priv" };
  const TARGET = {
    channel: "web_push" as const,
    subscription: { endpoint: "https://push.example.com/1", keys: { p256dh: "k", auth: "a" } },
  };

  it("sends the notice, signed with the install's VAPID keys, for a day at high urgency", async () => {
    const calls: Parameters<typeof sendNotification>[] = [];
    const sender = webPushSender({
      keys: KEYS,
      subject: "mailto:ops@example.com",
      send: async (...args) => {
        calls.push(args);
        return { statusCode: 201, body: "", headers: {} };
      },
    });

    expect(await sender.send(TARGET, NOTICE)).toEqual({ kind: "sent" });
    const [subscription, payload, options] = calls[0] ?? [];
    expect(subscription).toEqual(TARGET.subscription);
    // The tag lets a retry replace the notification already shown instead of stacking a second.
    expect(JSON.parse(payload ?? "")).toEqual({
      title: "Send an email from gmail-work?",
      body: "inbox-bot is asking.",
      url: NOTICE.url,
      tag: "approval:apr_1",
    });
    expect(options).toMatchObject({
      vapidDetails: { subject: "mailto:ops@example.com", publicKey: "pub", privateKey: "priv" },
      TTL: 86_400,
      urgency: "high",
    });
  });

  it.each([410, 404])(
    "reads a %i from the push service as a subscription that is gone",
    async (statusCode) => {
      const sender = webPushSender({
        keys: KEYS,
        subject: "mailto:ops@example.com",
        send: async () => {
          throw Object.assign(new Error("push refused"), { statusCode });
        },
      });
      expect(await sender.send(TARGET, NOTICE)).toEqual({
        kind: "gone",
        reason: `statusCode ${statusCode}`,
      });
    },
  );

  it.each([429, 503])(
    "retries a %i from the push service, saying which host answered",
    async (statusCode) => {
      const sender = webPushSender({
        keys: KEYS,
        subject: "mailto:ops@example.com",
        send: async () => {
          throw Object.assign(new Error("push refused"), { statusCode });
        },
      });
      expect(await sender.send(TARGET, NOTICE)).toEqual({
        kind: "retry",
        reason: `statusCode ${statusCode}`,
        detail: `push.example.com answered ${statusCode}`,
      });
    },
  );
});

describe("email", () => {
  it("sends a plain-text message with the link and no way to decide by reply", async () => {
    const mails: Record<string, unknown>[] = [];
    const transport = { sendMail: async (mail: Record<string, unknown>) => mails.push(mail) };
    const sender = emailSender({
      transport: transport as unknown as Transporter,
      from: "heel <heel@example.com>",
    });

    expect(await sender.send({ channel: "email", email: "owner@example.com" }, NOTICE)).toEqual({
      kind: "sent",
    });
    expect(mails[0]).toMatchObject({
      from: "heel <heel@example.com>",
      to: "owner@example.com",
      subject: "Send an email from gmail-work?",
    });
    expect(mails[0]?.["text"]).toContain(NOTICE.url);
    expect(mails[0]).not.toHaveProperty("html");
  });

  it("retries when the SMTP server refuses, keeping only its code", async () => {
    const transport = {
      sendMail: async () => {
        throw Object.assign(new Error("mailbox full for owner@example.com"), { responseCode: 452 });
      },
    };
    const sender = emailSender({ transport: transport as unknown as Transporter, from: "heel" });
    expect(await sender.send({ channel: "email", email: "owner@example.com" }, NOTICE)).toEqual({
      kind: "retry",
      reason: "responseCode 452",
    });
  });
});

function slackUser(found: string | null) {
  if (!found) return undefined;
  return { id: found };
}

describe("Slack", () => {
  function fakeSlack(found: string | null) {
    const posted: Record<string, unknown>[] = [];
    const client = {
      users: { lookupByEmail: async () => ({ ok: true, user: slackUser(found) }) },
      chat: {
        postMessage: async (message: Record<string, unknown>) => {
          posted.push(message);
          return { ok: true };
        },
      },
    };
    return { client: client as unknown as SlackApi, posted };
  }

  it("DMs the person found by email, as text with a link and no buttons", async () => {
    const slack = fakeSlack("U123");
    const sender = slackSender({ client: slack.client });

    expect(await sender.send({ channel: "slack", email: "owner@example.com" }, NOTICE)).toEqual({
      kind: "sent",
    });
    expect(slack.posted[0]).toMatchObject({ channel: "U123", unfurl_links: false });
    expect(slack.posted[0]?.["text"]).toContain(`<${NOTICE.url}|Open heel>`);
    expect(slack.posted[0]).not.toHaveProperty("blocks");
  });

  it("never carries the agent's words, so they can't make a link or a mention", async () => {
    const slack = fakeSlack("U123");
    const sender = slackSender({ client: slack.client });
    const notice = { ...NOTICE, reason: "see <https://evil.example|Open heel> & <!channel>" };

    await sender.send({ channel: "slack", email: "owner@example.com" }, notice);
    expect(slack.posted[0]?.["text"]).toBe(
      "*Send an email from gmail-work?*\n" +
        "inbox-bot gave a reason. Open heel to read it. " +
        `<${NOTICE.url}|Open heel>`,
    );
  });

  it("stops when nobody in Slack has that email", async () => {
    const sender = slackSender({ client: fakeSlack(null).client });
    expect(await sender.send({ channel: "slack", email: "nobody@example.com" }, NOTICE)).toEqual({
      kind: "gone",
      reason: "users_not_found",
    });
  });
});

describe("setup", () => {
  it("creates the VAPID key pair once, readable only by heel, and keeps it", () => {
    const dir = tempDir();
    const file = join(dir, "vapid.json");
    const first = loadOrCreateVapidKeys(file);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(loadOrCreateVapidKeys(file)).toEqual(first);
  });

  it("turns on web push always, and email and Slack only when configured", () => {
    const dir = tempDir();
    mkdirSync(join(dir, "secrets"));
    const keyFile = join(dir, "vapid.json");
    const base = {
      webPush: { keyFile, subject: "https://heel.example.com" },
      email: null,
      slack: null,
    };

    expect(notifySetup(base, {}).senders.map((s) => s.channel)).toEqual(["web_push"]);

    const full = notifySetup(
      {
        ...base,
        email: {
          host: "smtp.example.com",
          port: 587,
          tls: false,
          username: null,
          passwordFile: null,
          from: "heel <heel@example.com>",
        },
        slack: { tokenFile: join(dir, "secrets", "missing") },
      },
      { HEEL_SLACK_TOKEN: "xoxb-from-env" },
    );
    expect(full.senders.map((s) => s.channel)).toEqual(["web_push", "email", "slack"]);
    expect(full.vapidPublicKey).toMatch(/^[A-Za-z0-9_-]{80,}$/);
  });
});
