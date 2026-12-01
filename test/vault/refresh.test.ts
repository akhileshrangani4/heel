import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { accounts } from "../../src/store/schema/org.ts";
import {
  type OAuthRefresher,
  type OAuthTokens,
  RefreshUnavailableError,
} from "../../src/vault/refresh.ts";
import { Vault } from "../../src/vault/vault.ts";
import { addAccount, testStore } from "../helpers/store.ts";
import { ACCESS, codeOf, masterKey, REFRESH } from "./helpers.ts";

describe("Vault OAuth refresh", () => {
  const T0 = new Date("2026-11-13T12:00:00Z");

  function setup(refresher: OAuthRefresher | undefined) {
    const t = testStore();
    const onReconnectRequired = vi.fn<(accountId: string) => void>();
    const vault = Vault.open(t.db, masterKey(), {
      refreshers: (provider) => {
        if (provider === "gmail") return refresher;
        return undefined;
      },
      now: () => T0,
      onReconnectRequired,
    });
    const accountId = addAccount(t, "gmail-work", "gmail");
    return { t, vault, accountId, onReconnectRequired };
  }

  it("asks for the refresher of the client that issued the tokens, every time", async () => {
    const t = testStore();
    const asked: (string | undefined)[] = [];
    const refresher = vi.fn<OAuthRefresher>(async () => ({
      accessToken: "new-access",
      expiresAt: T0.getTime() + 30_000, // stale again at once, so the next call refreshes too
    }));
    const vault = Vault.open(t.db, masterKey(), {
      refreshers: (_provider, clientId) => {
        asked.push(clientId);
        return refresher;
      },
      now: () => T0,
    });
    const accountId = addAccount(t, "gmail-work", "gmail");
    vault.put(accountId, {
      type: "oauth",
      accessToken: ACCESS,
      refreshToken: REFRESH,
      expiresAt: T0.getTime(),
      clientId: "heel-built-in.apps.googleusercontent.com",
    });
    await vault.accessToken(accountId);
    await vault.accessToken(accountId);
    // The second refresh still knows the client: a refresh keeps it.
    expect(asked).toEqual([
      "heel-built-in.apps.googleusercontent.com",
      "heel-built-in.apps.googleusercontent.com",
    ]);
  });

  it("returns the stored token while it is fresh, without refreshing", async () => {
    const refresher = vi.fn<OAuthRefresher>();
    const { vault, accountId } = setup(refresher);
    vault.put(accountId, {
      type: "oauth",
      accessToken: ACCESS,
      refreshToken: REFRESH,
      expiresAt: T0.getTime() + 3_600_000,
    });
    expect((await vault.accessToken(accountId)).reveal()).toBe(ACCESS);
    expect(refresher).not.toHaveBeenCalled();
  });

  it("refreshes once for concurrent callers and persists a rotated refresh token first", async () => {
    let release: (tokens: OAuthTokens) => void = () => {};
    const refresher = vi.fn<OAuthRefresher>(
      () =>
        new Promise<OAuthTokens>((resolve) => {
          release = resolve;
        }),
    );
    const { vault, accountId } = setup(refresher);
    vault.put(accountId, {
      type: "oauth",
      accessToken: ACCESS,
      refreshToken: REFRESH,
      expiresAt: T0.getTime() + 30_000, // inside the 60 s refresh skew
    });

    const first = vault.accessToken(accountId);
    const second = vault.accessToken(accountId);
    await vi.waitFor(() => expect(refresher).toHaveBeenCalledTimes(1));
    expect(refresher.mock.calls[0]?.[0].refreshToken.reveal()).toBe(REFRESH);
    release({
      accessToken: "new-access",
      refreshToken: "new-refresh",
      expiresAt: T0.getTime() + 3_600_000,
    });

    expect((await first).reveal()).toBe("new-access");
    expect((await second).reveal()).toBe("new-access");
    expect(refresher).toHaveBeenCalledTimes(1);
    const stored = vault.get(accountId);
    expect(stored.type === "oauth" && stored.refreshToken?.reveal()).toBe("new-refresh");
    expect(stored.type === "oauth" && stored.expiresAt?.getTime()).toBe(T0.getTime() + 3_600_000);
  });

  it("keeps the old refresh token when the provider does not rotate it", async () => {
    const refresher = vi.fn<OAuthRefresher>(async () => ({ accessToken: "new-access" }));
    const { vault, accountId } = setup(refresher);
    vault.put(accountId, { type: "oauth", accessToken: ACCESS, refreshToken: REFRESH });
    expect((await vault.accessToken(accountId, { force: true })).reveal()).toBe("new-access");
    const stored = vault.get(accountId);
    expect(stored.type === "oauth" && stored.refreshToken?.reveal()).toBe(REFRESH);
  });

  it("leaves the account connected when the provider can't be reached to refresh", async () => {
    const refresher = vi.fn<OAuthRefresher>(async () => {
      throw new RefreshUnavailableError("503");
    });
    const { t, vault, accountId, onReconnectRequired } = setup(refresher);
    vault.put(accountId, {
      type: "oauth",
      accessToken: ACCESS,
      refreshToken: REFRESH,
      expiresAt: T0.getTime() - 1,
    });

    expect(await codeOf(() => vault.accessToken(accountId))).toBe("refresh_unavailable");
    expect(onReconnectRequired).not.toHaveBeenCalled();
    const account = t.db.select().from(accounts).where(eq(accounts.id, accountId)).get();
    expect(account?.status).toBe("active");
    // The next call tries again.
    expect(await codeOf(() => vault.accessToken(accountId))).toBe("refresh_unavailable");
    expect(refresher).toHaveBeenCalledTimes(2);
  });

  it("marks the account reconnect_required when refresh fails, and stays closed", async () => {
    const refresher = vi.fn<OAuthRefresher>(async () => {
      throw new Error("invalid_grant");
    });
    const { t, vault, accountId, onReconnectRequired } = setup(refresher);
    vault.put(accountId, {
      type: "oauth",
      accessToken: ACCESS,
      refreshToken: REFRESH,
      expiresAt: T0.getTime() - 1,
    });

    expect(await codeOf(() => vault.accessToken(accountId))).toBe("reconnect_required");
    expect(onReconnectRequired).toHaveBeenCalledWith(accountId);
    const account = t.db.select().from(accounts).where(eq(accounts.id, accountId)).get();
    expect(account?.status).toBe("reconnect_required");

    // Later calls fail without retrying the dead grant.
    expect(await codeOf(() => vault.accessToken(accountId))).toBe("reconnect_required");
    expect(refresher).toHaveBeenCalledTimes(1);

    // Reconnecting stores a fresh credential and reopens the account.
    vault.put(accountId, { type: "oauth", accessToken: "reconnected", refreshToken: REFRESH });
    expect((await vault.accessToken(accountId)).reveal()).toBe("reconnected");
  });

  it("refuses an account its owner hasn't signed in to yet, as sign_in_needed", async () => {
    const { t, vault, accountId } = setup(undefined);
    t.db.update(accounts).set({ status: "sign_in_needed" }).where(eq(accounts.id, accountId)).run();
    expect(await codeOf(() => vault.accessToken(accountId))).toBe("sign_in_needed");
  });

  it("marks reconnect_required when there is no refresher or no refresh token", async () => {
    const { vault, accountId } = setup(undefined);
    vault.put(accountId, { type: "oauth", accessToken: ACCESS, expiresAt: T0.getTime() - 1 });
    expect(await codeOf(() => vault.accessToken(accountId))).toBe("reconnect_required");
  });

  it("treats an invalid refresh response as a failed refresh", async () => {
    const refresher = vi.fn<OAuthRefresher>(async () => ({ accessToken: "" }));
    const { vault, accountId } = setup(refresher);
    vault.put(accountId, { type: "oauth", accessToken: ACCESS, refreshToken: REFRESH });
    expect(await codeOf(() => vault.accessToken(accountId, { force: true }))).toBe(
      "reconnect_required",
    );
  });

  it("returns static credentials as they are", async () => {
    const { vault, t } = setup(undefined);
    const slack = addAccount(t, "slack", "slack");
    vault.put(slack, { type: "static", value: "xoxb-example" });
    expect((await vault.accessToken(slack)).reveal()).toBe("xoxb-example");
  });
});
