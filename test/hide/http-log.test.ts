import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { hidingFor, UNSURE_JUDGE } from "../../src/core/hide.ts";
import { filterResponse, parseHideMapping } from "../../src/definitions/http/hide-map.ts";
import { hiddenLog } from "../../src/gateway/pipeline/hidden-log.ts";
import { hiddenFor } from "../../src/store/hidden-messages.ts";
import { KEY_BYTES } from "../../src/vault/crypto.ts";
import { Vault } from "../../src/vault/vault.ts";
import { captureLogger } from "../helpers/log.ts";
import { addAccount, testStore } from "../helpers/store.ts";
import { compileFile } from "../rules/helpers.ts";

/** The log of hidden items on an HTTP account (ADR 0010): ids from `x-heel-hide`, or a keyed stand-in. */

const ENTRIES = compileFile(
  "rules: []\nhide:\n  - email: { from: boss@example.com }\n",
  "owner",
).hide;

function setUp(raw: Record<string, string>) {
  const t = testStore();
  const accountId = addAccount(t, "my-api", "http");
  const vault = Vault.open(t.db, { bytes: randomBytes(KEY_BYTES), source: "test" });
  const { logger } = captureLogger();
  const log = hiddenLog(
    {
      db: t.db,
      log: logger,
      now: () => new Date(),
      sealHidden: (c, p) => vault.sealBytes(c, p),
      digestHidden: (c, d) => vault.digestBytes(c, d),
    },
    { id: accountId, orgId: t.orgId, ownerId: t.ownerId, provider: "http" },
  );
  const parsed = parseHideMapping(raw, "GET /messages");
  if (!parsed.ok) throw new Error(parsed.message);
  const hiding = hidingFor(ENTRIES, UNSURE_JUDGE, log);
  const list = (...items: unknown[]) => filterResponse({ messages: items }, parsed.mapping, hiding);
  const rows = () => hiddenFor(t.db, t.ownerId, new Date());
  return { list, rows };
}

const BOSS = { id: 42, from: "boss@example.com", subject: "Raises" };

describe("hidden items on an HTTP account", () => {
  it("reads each item's id through the mapping's id path", () => {
    const { list, rows } = setUp({ items: "$.messages[*]", id: "$.id", from: "$.from" });
    expect(list(BOSS, { ...BOSS, id: 43 })).toMatchObject({ hidden: 2 });
    list(BOSS);
    expect(
      rows()
        .map((r) => r.messageId)
        .sort(),
    ).toEqual(["42", "43"]);
  });

  it("without an id path, counts an item once by a keyed digest, never its text", () => {
    const { list, rows } = setUp({ items: "$.messages[*]", from: "$.from", subject: "$.subject" });
    list(BOSS);
    list(BOSS);
    list({ ...BOSS, subject: "Bonus" });
    const ids = rows().map((r) => r.messageId ?? "");
    expect(ids).toHaveLength(2);
    for (const id of ids) {
      expect(id).toMatch(/^digest:/);
      expect(id).not.toContain(BOSS.from);
      expect(id).not.toContain("Raises");
    }
  });

  it("refuses an id path that isn't a path", () => {
    expect(parseHideMapping({ items: "$.m[*]", id: "id" }, "GET /m")).toMatchObject({ ok: false });
  });
});
