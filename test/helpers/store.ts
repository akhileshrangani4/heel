import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import { type HeelDb, openStore, type Store } from "../../src/store/db.ts";
import { newId } from "../../src/store/ids.ts";
import { ensureInstall, ensureLocalOwner } from "../../src/store/install.ts";
import { accounts, agents, orgs, users } from "../../src/store/schema/org.ts";

/** A private temp directory removed when the current test finishes. */
export function tempDir(prefix = "heel-test-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export interface TestStore {
  dir: string;
  path: string;
  store: Store;
  db: HeelDb;
  orgId: string;
  ownerId: string;
}

/**
 * A file-backed store (so restarts can be simulated) with the install's org
 * and local owner created. Closed and deleted when the test finishes.
 */
export function testStore(dir: string = tempDir()): TestStore {
  const path = join(dir, "heel.db");
  const store = openStore(path);
  onTestFinished(() => {
    if (store.sqlite.open) store.close();
  });
  const now = new Date();
  const { orgId } = ensureInstall(store.db, now);
  const ownerId = ensureLocalOwner(store.db, orgId, now);
  return { dir, path, store, db: store.db, orgId, ownerId };
}

/** Reopens the same database file, as a heel restart would. */
export function reopen(previous: TestStore): TestStore {
  if (previous.store.sqlite.open) previous.store.close();
  const store = openStore(previous.path);
  onTestFinished(() => {
    if (store.sqlite.open) store.close();
  });
  return { ...previous, store, db: store.db };
}

export function addAccount(
  t: Pick<TestStore, "db" | "orgId" | "ownerId">,
  alias: string,
  provider: string,
): string {
  const id = newId("account");
  t.db
    .insert(accounts)
    .values({
      id,
      orgId: t.orgId,
      ownerId: t.ownerId,
      alias,
      provider,
      settings: {},
      status: "active",
      createdAt: new Date(),
    })
    .run();
  return id;
}

/** A second org on the same heel: one admin and one agent of theirs. */
export interface OtherOrg {
  orgId: string;
  userId: string;
  userName: string;
  agentId: string;
  agentName: string;
}

/**
 * Adds another org with a person and an agent, named so a page or a message
 * that shows them gives itself away. Org ids, user ids and agent ids are
 * unique across heel; names are unique only within an org.
 */
export function addOtherOrg(db: HeelDb, userName = "org-b-person"): OtherOrg {
  const now = new Date();
  const orgId = newId("org");
  db.insert(orgs).values({ id: orgId, name: "org b", createdAt: now }).run();
  const userId = newId("user");
  db.insert(users)
    .values({ id: userId, orgId, name: userName, role: "admin", oidcSubject: null, createdAt: now })
    .run();
  const agentName = "org-b-agent";
  const agentId = newId("agent");
  db.insert(agents)
    .values({ id: agentId, orgId, ownerId: userId, name: agentName, createdAt: now })
    .run();
  return { orgId, userId, userName, agentId, agentName };
}
