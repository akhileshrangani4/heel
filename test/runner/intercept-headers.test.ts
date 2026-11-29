import { describe, expect, it } from "vitest";
import {
  type CredentialAuth,
  newPlaceholder,
  parseCredentialAuth,
  rewriteAuth,
} from "../../src/runner/credential-auth.ts";
import { forwardHeaders, hostMatches } from "../../src/runner/tunnel-headers.ts";
import { BEARER, KEY, PLACEHOLDER, TOKEN } from "./intercept-helpers.ts";

const GH: CredentialAuth = { type: "authorization", schemes: ["token", "bearer"] };
const BASIC: CredentialAuth = { type: "authorization", schemes: ["basic"] };
const b64 = (text: string) => Buffer.from(text).toString("base64");

describe("rewriteAuth", () => {
  it.each([
    ["bearer", BEARER, ["Authorization", `Bearer ${PLACEHOLDER}`], `Bearer ${TOKEN}`],
    ["bearer, any case", BEARER, ["authorization", `bearer ${PLACEHOLDER}`], `bearer ${TOKEN}`],
    ["gh's token scheme", GH, ["Authorization", `token ${PLACEHOLDER}`], `token ${TOKEN}`],
    [
      "basic, placeholder as password",
      BASIC,
      ["Authorization", `Basic ${b64(`me:${PLACEHOLDER}`)}`],
      `Basic ${b64(`me:${TOKEN}`)}`,
    ],
    [
      "basic, placeholder as user (Stripe style)",
      BASIC,
      ["Authorization", `Basic ${b64(`${PLACEHOLDER}:`)}`],
      `Basic ${b64(`${TOKEN}:`)}`,
    ],
  ] as const)("%s: puts the credential in the auth position", (_, auth, header, expected) => {
    const result = rewriteAuth(["Host", "api.test", ...header], auth, PLACEHOLDER, TOKEN);
    expect(result).toEqual({
      ok: true,
      headers: ["Host", "api.test", header[0], expected],
      injected: true,
    });
  });

  it("a named header carries the credential alone", () => {
    expect(rewriteAuth(["X-Api-Key", PLACEHOLDER], KEY, PLACEHOLDER, TOKEN)).toEqual({
      ok: true,
      headers: ["X-Api-Key", TOKEN],
      injected: true,
    });
  });

  it("a user:password credential replaces the whole basic userinfo", () => {
    const result = rewriteAuth(
      ["Authorization", `Basic ${b64(`${PLACEHOLDER}:`)}`],
      BASIC,
      PLACEHOLDER,
      "alice:s3cret",
    );
    expect(result).toMatchObject({
      ok: true,
      headers: ["Authorization", `Basic ${b64("alice:s3cret")}`],
    });
  });

  it("leaves the placeholder everywhere else exactly as it was", () => {
    const headers = [
      "Host",
      "api.test",
      "X-Reflect",
      PLACEHOLDER,
      "Cookie",
      `session=${PLACEHOLDER}`,
      "Authorization",
      `Bearer ${PLACEHOLDER}`,
    ];
    const result = rewriteAuth(headers, BEARER, PLACEHOLDER, TOKEN);
    expect(result.ok && result.headers).toEqual([
      ...headers.slice(0, 6),
      "Authorization",
      `Bearer ${TOKEN}`,
    ]);
    // In header mode the Authorization header isn't the auth position, so it isn't touched either.
    const keyed = rewriteAuth(["Authorization", `Bearer ${PLACEHOLDER}`], KEY, PLACEHOLDER, TOKEN);
    expect(keyed).toEqual({
      ok: true,
      headers: ["Authorization", `Bearer ${PLACEHOLDER}`],
      injected: false,
    });
  });

  it("forwards a request with no auth header as it is, without a credential", () => {
    expect(rewriteAuth(["Host", "api.test"], BEARER, PLACEHOLDER, TOKEN)).toEqual({
      ok: true,
      headers: ["Host", "api.test"],
      injected: false,
    });
  });

  it.each([
    ["a foreign bearer", BEARER, ["Authorization", "Bearer someone-elses-token"]],
    ["the placeholder with extra text", BEARER, ["Authorization", `Bearer ${PLACEHOLDER}x`]],
    ["the wrong scheme", BEARER, ["Authorization", `token ${PLACEHOLDER}`]],
    [
      "basic where bearer is configured",
      BEARER,
      ["Authorization", `Basic ${b64(`u:${PLACEHOLDER}`)}`],
    ],
    ["a bare placeholder", BEARER, ["Authorization", PLACEHOLDER]],
    [
      "basic with the placeholder in both slots",
      BASIC,
      ["Authorization", `Basic ${b64(`${PLACEHOLDER}:${PLACEHOLDER}`)}`],
    ],
    ["basic with no colon", BASIC, ["Authorization", `Basic ${b64(PLACEHOLDER)}`]],
    [
      "basic that isn't canonical base64",
      BASIC,
      ["Authorization", `Basic ${b64(`u:${PLACEHOLDER}`).replace(/=+$/, "")}`],
    ],
    ["a foreign named header", KEY, ["X-Api-Key", "not-the-placeholder"]],
  ] as const)("refuses %s", (_, auth, headers) => {
    expect(rewriteAuth(headers, auth, PLACEHOLDER, TOKEN)).toEqual({
      ok: false,
      code: "credential_mismatch",
      message: "the auth header doesn't hold the sandbox's placeholder",
    });
  });

  it("refuses two auth headers", () => {
    const headers = [
      "Authorization",
      `Bearer ${PLACEHOLDER}`,
      "authorization",
      `Bearer ${PLACEHOLDER}`,
    ];
    expect(rewriteAuth(headers, BEARER, PLACEHOLDER, TOKEN)).toEqual({
      ok: false,
      code: "credential_mismatch",
      message: "the request has two auth headers",
    });
  });

  it.each(["", "a\r\nX-Evil: 1", "nul\0"])(
    "refuses a credential that could break the header: %j",
    (credential) => {
      expect(
        rewriteAuth(["Authorization", `Bearer ${PLACEHOLDER}`], BEARER, PLACEHOLDER, credential),
      ).toEqual({
        ok: false,
        code: "credential_unusable",
        message: "the credential can't be put in a header",
      });
    },
  );
});

describe("parseCredentialAuth", () => {
  it.each([
    ["bearer", BEARER],
    ["basic", BASIC],
    ["header:X-Api-Key", KEY],
    ["header:Authorization", BEARER],
  ] as const)("%s", (text, expected) => {
    expect(parseCredentialAuth(text)).toEqual(expected);
  });

  it.each(["query:api_key", "token", "header:", "header:Host", "header:Cookie", "header:a b", ""])(
    "refuses %j",
    (text) => {
      expect(parseCredentialAuth(text)).toBeNull();
    },
  );
});

describe("hostMatches", () => {
  const target = { host: "api.github.com", port: 443 };
  it.each(["api.github.com", "API.GitHub.com", "api.github.com:443"])(
    "%s names the target",
    (host) => {
      expect(hostMatches(host, target)).toBe(true);
    },
  );
  it.each([
    undefined,
    "",
    "github.com",
    "api.github.com:8443",
    "api.github.com.evil.test",
    "api.github.com@evil",
  ])("%j doesn't", (host) => {
    expect(hostMatches(host, target)).toBe(false);
  });
  it("needs the port when it isn't 443, and brackets for IPv6", () => {
    expect(hostMatches("127.0.0.1:8443", { host: "127.0.0.1", port: 8443 })).toBe(true);
    expect(hostMatches("127.0.0.1", { host: "127.0.0.1", port: 8443 })).toBe(false);
    expect(hostMatches("[::1]:9", { host: "::1", port: 9 })).toBe(true);
  });
});

describe("forwardHeaders", () => {
  it("drops hop-by-hop headers and asks for an identity body", () => {
    expect(
      forwardHeaders(
        [
          "Host",
          "a.test",
          "Connection",
          "keep-alive",
          "Accept-Encoding",
          "gzip",
          "Proxy-Authorization",
          "x",
          "TE",
          "trailers",
          "X-Ok",
          "1",
        ],
        false,
      ),
    ).toEqual(["Host", "a.test", "X-Ok", "1", "Accept-Encoding", "identity"]);
  });
});

describe("newPlaceholder", () => {
  it("is heel-prefixed, random, and safe in every auth position", () => {
    const a = newPlaceholder();
    expect(a).toMatch(/^heel-placeholder-[0-9a-f]{40}$/);
    expect(newPlaceholder()).not.toBe(a);
  });
});
