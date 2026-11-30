import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { hiddenHeaders } from "../../../src/definitions/mail/hidden-lookup.ts";
import type { AccountRecord } from "../../../src/store/directory.ts";
import type { HiddenRow } from "../../../src/store/hidden-messages.ts";
import { KEY_BYTES } from "../../../src/vault/crypto.ts";
import { Vault } from "../../../src/vault/vault.ts";
import { FakeGmail, GMAIL_TEST_TOKEN } from "../../helpers/fake-gmail.ts";
import { FakeGraph, GRAPH_TEST_TOKEN } from "../../helpers/fake-graph.ts";
import { addAccount, testStore } from "../../helpers/store.ts";

/** Reading a hidden message's sender and subject for its owner, live (ADR 0010). */

function account(
  provider: string,
  token: string,
  fetch: (input: string | URL, init?: RequestInit) => Promise<Response>,
) {
  const t = testStore();
  const id = addAccount(t, `${provider}-1`, provider);
  const vault = Vault.open(t.db, { bytes: randomBytes(KEY_BYTES), source: "test" });
  vault.put(id, { type: "oauth", accessToken: token, refreshToken: "r" });
  const record: AccountRecord = {
    id,
    orgId: t.orgId,
    ownerId: t.ownerId,
    ownerName: "owner",
    alias: `${provider}-1`,
    provider,
    status: "active",
    settings: {},
  };
  const row = (messageId: string | null, sealed: Buffer | null = null): HiddenRow => ({
    id: "hid_1",
    accountId: id,
    entryFile: "rules/owner.yaml",
    entryKey: "k",
    entryLine: 1,
    verdict: "matched",
    messageId,
    sealed,
    hiddenAt: new Date(),
  });
  const read = (r: HiddenRow) =>
    hiddenHeaders({ vault, fetch }, record, r, AbortSignal.timeout(5000));
  return { vault, read, row, id };
}

describe("hiddenHeaders", () => {
  it("reads Gmail live, and says when the message is gone", async () => {
    const gmail = new FakeGmail().add({
      id: "m1",
      threadId: "t1",
      from: "Apple <receipts@apple.example>",
      subject: "Your receipt",
    });
    const { read, row } = account("gmail", GMAIL_TEST_TOKEN, gmail.fetch);
    expect(await read(row("m1"))).toEqual({
      kind: "found",
      from: "Apple <receipts@apple.example>",
      subject: "Your receipt",
    });
    expect(await read(row("deleted"))).toEqual({ kind: "gone" });
  });

  it("reads Outlook live, and says when the message is gone", async () => {
    const graph = new FakeGraph().add({
      id: "o1",
      conversationId: "c1",
      folder: "inbox",
      from: "receipts@apple.example",
      subject: "Your receipt",
    });
    const { read, row } = account("outlook", GRAPH_TEST_TOKEN, graph.fetch);
    expect(await read(row("o1"))).toMatchObject({ kind: "found", subject: "Your receipt" });
    expect(await read(row("deleted"))).toEqual({ kind: "gone" });
  });

  it("opens an HTTP row's sealed headers, and only with the row's own context", async () => {
    const { vault, read, row, id } = account(
      "http",
      "unused",
      async () => new Response(null, { status: 500 }),
    );
    const headers = Buffer.from(JSON.stringify({ from: "a@b.example", subject: "Hi" }));
    const sealed = vault.sealBytes(`hidden:hid_1:${id}`, headers);
    expect(await read(row(null, sealed))).toEqual({
      kind: "found",
      from: "a@b.example",
      subject: "Hi",
    });
    const moved = vault.sealBytes(`hidden:hid_other:${id}`, headers);
    expect(await read(row(null, moved))).toEqual({ kind: "unavailable" });
  });
});
