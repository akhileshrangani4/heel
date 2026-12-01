import {
  createDecipheriv,
  createECDH,
  createPublicKey,
  hkdfSync,
  randomBytes,
  verify,
} from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  generateRequestDetails,
  generateVAPIDKeys,
  type PushSubscription,
  sendNotification,
} from "web-push";
import { defaultPushSubject, FALLBACK_PUSH_SUBJECT } from "../../src/config/integrations.ts";
import { webPushSender } from "../../src/notify/channels.ts";
import { NOTICE } from "./notice-fixture.ts";

/**
 * The request heel's web push library builds, checked the way a push service
 * checks it: the VAPID JWT (RFC 8292) and the aes128gcm body (RFC 8291). An
 * approval page on `http://localhost` used to default to an `http:` subject,
 * which the library refuses before any request is made (issue #378).
 */

/** A browser's side of a subscription: its ECDH key pair and auth secret. */
function browserSubscription(endpoint: string) {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);
  const subscription: PushSubscription = {
    endpoint,
    keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: auth.toString("base64url") },
  };
  return { ecdh, auth, subscription };
}

function jsonPart(part: string | undefined): Record<string, unknown> {
  return JSON.parse(Buffer.from(part ?? "", "base64url").toString("utf8"));
}

/** Checks the `vapid t=..., k=...` header's ES256 signature and returns its claims. */
function verifiedClaims(authorization: string, publicKey: string): Record<string, unknown> {
  const match = /^vapid t=([^,]+), k=(.+)$/.exec(authorization);
  expect(match?.[2]).toBe(publicKey);
  const [header, claims, signature] = (match?.[1] ?? "").split(".");
  expect(jsonPart(header)).toEqual({ typ: "JWT", alg: "ES256" });
  const raw = Buffer.from(publicKey, "base64url");
  const key = createPublicKey({
    key: {
      kty: "EC",
      crv: "P-256",
      x: raw.subarray(1, 33).toString("base64url"),
      y: raw.subarray(33, 65).toString("base64url"),
    },
    format: "jwk",
  });
  const signed = Buffer.from(`${header}.${claims}`);
  const sig = Buffer.from(signature ?? "", "base64url");
  expect(verify("sha256", signed, { key, dsaEncoding: "ieee-p1363" }, sig)).toBe(true);
  return jsonPart(claims);
}

/** Decrypts an aes128gcm push message the way the browser does (RFC 8291 section 3.4). */
function decrypt(body: Buffer, ecdh: ReturnType<typeof createECDH>, auth: Buffer): string {
  const salt = body.subarray(0, 16);
  const idLength = body.readUInt8(20);
  const serverKey = body.subarray(21, 21 + idLength);
  const sealed = body.subarray(21 + idLength);
  const secret = ecdh.computeSecret(serverKey);
  const info = Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), serverKey]);
  const ikm = Buffer.from(hkdfSync("sha256", secret, auth, info, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: aes128gcm\0", 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: nonce\0", 12));
  const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  const padded = Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
  // The last record ends with a 0x02 delimiter, then zero padding.
  return padded.subarray(0, padded.lastIndexOf(2)).toString("utf8");
}

describe("the VAPID subject heel signs pushes with", () => {
  it.each([
    ["http://localhost:7301", FALLBACK_PUSH_SUBJECT],
    ["http://127.0.0.1:7301", FALLBACK_PUSH_SUBJECT],
    ["http://[::1]:7301", FALLBACK_PUSH_SUBJECT],
    ["https://localhost:7301", FALLBACK_PUSH_SUBJECT],
    ["https://heel.localhost", FALLBACK_PUSH_SUBJECT],
    ["http://heel.lan:7301", FALLBACK_PUSH_SUBJECT],
    ["https://heel.example.com", "https://heel.example.com"],
  ])("for a public URL of %s is %s", (publicUrl, subject) => {
    expect(defaultPushSubject(new URL(publicUrl))).toBe(subject);
  });
});

describe("a push from an approval page on http://localhost", () => {
  const ENDPOINT = "https://fcm.googleapis.com/fcm/send/device-token-123";
  const keys = generateVAPIDKeys();

  it("is a request a push service accepts and the browser can read", () => {
    const { ecdh, auth, subscription } = browserSubscription(ENDPOINT);
    const subject = defaultPushSubject(new URL("http://localhost:7301"));
    const details = generateRequestDetails(subscription, '{"title":"hi"}', {
      vapidDetails: { subject, ...keys },
      TTL: 60,
    });

    expect(details.endpoint).toBe(ENDPOINT);
    expect(details.headers["Content-Encoding"]).toBe("aes128gcm");
    const claims = verifiedClaims(String(details.headers["Authorization"]), keys.publicKey);
    expect(claims["aud"]).toBe("https://fcm.googleapis.com");
    expect(claims["sub"]).toBe("https://useheel.dev");
    const now = Date.now() / 1000;
    expect(claims["exp"]).toBeGreaterThan(now);
    expect(claims["exp"]).toBeLessThanOrEqual(now + 24 * 60 * 60);
    expect(decrypt(details.body ?? Buffer.alloc(0), ecdh, auth)).toBe('{"title":"hi"}');
  });

  it("with the old http: subject, fails before sending and logs why", async () => {
    const { subscription } = browserSubscription(ENDPOINT);
    const sender = webPushSender({
      keys,
      subject: "http://localhost:7301",
      send: sendNotification,
    });
    const outcome = await sender.send({ channel: "web_push", subscription }, NOTICE);
    expect(outcome).toEqual({
      kind: "retry",
      reason: "Error",
      detail:
        "push to fcm.googleapis.com failed: Vapid subject is not an https: or mailto: URL. " +
        "http://localhost:7301",
    });
  });
});
