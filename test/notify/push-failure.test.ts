import { describe, expect, it } from "vitest";
import { WebPushError } from "web-push";
import { pushFailureDetail } from "../../src/notify/push-failure.ts";
import { captureLogger } from "../helpers/log.ts";
import { fakeSender, notifierFor, ownerWithRequest, PHONE } from "./notifier-setup.ts";

/**
 * What heel logs when a web push fails (issue #378): the push service's
 * status and reply, or the error that stopped the request, and never the
 * endpoint's path, which works like a password for that device.
 */

const ENDPOINT = "https://web.push.apple.com/QGx-secret-device-token";

describe("a failed web push's detail", () => {
  it("says which host answered, with what status and reply", () => {
    const error = new WebPushError(
      "Received unexpected response code",
      403,
      {},
      '{"reason":"BadJwtToken"}',
      ENDPOINT,
    );
    expect(pushFailureDetail(error, ENDPOINT)).toBe(
      'web.push.apple.com answered 403: {"reason":"BadJwtToken"}',
    );
  });

  it("names a network error by its code", () => {
    const error = Object.assign(new Error("getaddrinfo ENOTFOUND web.push.apple.com"), {
      code: "ENOTFOUND",
    });
    expect(pushFailureDetail(error, ENDPOINT)).toBe(
      "push to web.push.apple.com failed: ENOTFOUND: getaddrinfo ENOTFOUND web.push.apple.com",
    );
  });

  it("cuts every URL in a reply down to its origin, and long replies short", () => {
    const body = `subscription ${ENDPOINT} expired; see https://example.com/docs/a?b=c ${"x".repeat(300)}`;
    const error = new WebPushError("Received unexpected response code", 400, {}, body, ENDPOINT);
    const detail = pushFailureDetail(error, ENDPOINT);
    expect(detail).not.toContain("secret-device-token");
    expect(detail).not.toContain("/docs/");
    expect(detail).toContain(
      "subscription https://web.push.apple.com expired; see https://example.com xxx",
    );
    expect(detail.length).toBeLessThan(220);
  });
});

describe("the log line for a push that will be retried", () => {
  it("I-02: carries the detail, with no endpoint path or subscription keys", async () => {
    const { h, approvalId } = await ownerWithRequest();
    const failure = new WebPushError("Received unexpected response code", 403, {}, "", PHONE);
    const push = fakeSender("web_push", () => ({
      kind: "retry",
      reason: "statusCode 403",
      detail: pushFailureDetail(failure, PHONE),
    }));
    const { logger, output } = captureLogger();
    const notifier = notifierFor(h, [push], logger);

    notifier.approvalRequested(approvalId);
    await notifier.drain();

    const line = output()
      .split("\n")
      .find((l) => l.includes("notification not delivered"));
    expect(JSON.parse(line ?? "{}")).toMatchObject({
      channel: "web_push",
      reason: "statusCode 403",
      detail: "push.example.com answered 403",
    });
    expect(output()).not.toContain("/send/phone-1");
    expect(output()).not.toContain("p256dh-key");
    expect(output()).not.toContain("auth-secret");
  });
});
