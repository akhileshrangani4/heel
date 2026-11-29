import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { displayName, OIDC_CLIENT_SECRET_ENV, oidcSettings } from "../../src/teams/oidc.ts";
import { readGroupsClaim, roleForGroups } from "../../src/teams/roles.ts";
import { SecretFileError } from "../../src/vault/secret-file.ts";
import { tempDir } from "../helpers/store.ts";
import { ROLES } from "./oidc-helpers.ts";

describe("OIDC settings", () => {
  const base = {
    issuer: new URL("https://idp.example.com"),
    clientId: "heel",
    redirectUri: new URL("https://heel.example.com/auth/oidc/callback"),
    scopes: ["openid"],
    groupsClaim: "groups",
    roles: ROLES,
  };

  it("is a public client with no secret configured", () => {
    expect(oidcSettings({ ...base, clientSecretFile: null }, {}).clientSecret).toBeNull();
  });

  it("takes the secret from the environment before the file", () => {
    const settings = oidcSettings(
      { ...base, clientSecretFile: "/nonexistent/secret" },
      { [OIDC_CLIENT_SECRET_ENV]: "from-env" },
    );
    expect(settings.clientSecret?.reveal()).toBe("from-env");
  });

  it("reads a 0600 secret file and drops its trailing newline", () => {
    const file = join(tempDir("heel-oidc-"), "client-secret");
    writeFileSync(file, "from-file\n", { mode: 0o600 });
    const settings = oidcSettings({ ...base, clientSecretFile: file }, {});
    expect(settings.clientSecret?.reveal()).toBe("from-file");
    // The secret never prints.
    expect(JSON.stringify(settings)).not.toContain("from-file");
  });

  it("refuses a secret file others can read rather than downgrading to a public client", () => {
    const file = join(tempDir("heel-oidc-"), "client-secret");
    writeFileSync(file, "from-file\n");
    chmodSync(file, 0o644);
    expect(() => oidcSettings({ ...base, clientSecretFile: file }, {})).toThrow(SecretFileError);
  });

  it("refuses a configured secret file that is missing", () => {
    expect(() =>
      oidcSettings({ ...base, clientSecretFile: "/nonexistent/heel-secret" }, {}),
    ).toThrow(SecretFileError);
  });
});

describe("group to role mapping", () => {
  it.each([
    [["heel-admins"], "admin"],
    [["engineering"], "member"],
    [["support", "heel-admins"], "admin"],
    [["marketing"], null],
    [[], null],
    [["Heel-Admins"], null],
  ] as const)("groups %j grant %s", (groups, role) => {
    expect(roleForGroups(groups, ROLES)).toBe(role);
  });

  it("reads list, single-string, nested, dotted-name and malformed claims", () => {
    expect(readGroupsClaim({ groups: ["a", "b", "a"] }, "groups")).toEqual({
      state: "present",
      groups: ["a", "b"],
    });
    expect(readGroupsClaim({ groups: "a" }, "groups")).toEqual({ state: "present", groups: ["a"] });
    expect(readGroupsClaim({ ra: { roles: ["x"] } }, "ra.roles")).toEqual({
      state: "present",
      groups: ["x"],
    });
    expect(readGroupsClaim({ "https://x.io/groups": ["y"] }, "https://x.io/groups")).toEqual({
      state: "present",
      groups: ["y"],
    });
    expect(readGroupsClaim({}, "groups")).toEqual({ state: "absent" });
    expect(readGroupsClaim({ groups: null }, "groups")).toEqual({ state: "absent" });
    expect(readGroupsClaim({ groups: [1, 2] }, "groups")).toEqual({ state: "malformed" });
    expect(readGroupsClaim({ groups: 7 }, "groups")).toEqual({ state: "malformed" });
  });

  it("doesn't read inherited properties as claims", () => {
    expect(readGroupsClaim({}, "constructor.name")).toEqual({ state: "absent" });
  });

  it("names a person by preferred_username, then name, email, sub", () => {
    expect(displayName({ preferred_username: "al", name: "Al", email: "a@x" }, "s")).toBe("al");
    expect(displayName({ name: "Al", email: "a@x" }, "s")).toBe("Al");
    expect(displayName({ email: "a@x" }, "s")).toBe("a@x");
    expect(displayName({ preferred_username: "" }, "s")).toBe("s");
  });
});
