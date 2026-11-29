import { findAccount } from "../../src/store/directory.ts";
import { newId } from "../../src/store/ids.ts";
import { users } from "../../src/store/schema/org.ts";
import { addAccount, testStore } from "../helpers/store.ts";

export function setUp() {
  const t = testStore();
  const now = new Date();
  const person = (name: string, groups: string[] = [], role: "admin" | "member" = "member") => {
    const id = newId("user");
    t.db
      .insert(users)
      .values({ id, orgId: t.orgId, name, role, groups, groupsSyncedAt: now, createdAt: now })
      .run();
    return id;
  };
  const bea = person("bea", ["support"]);
  const cal = person("cal", ["engineering"]);
  const ada = person("ada", [], "admin");
  addAccount(t, "github", "github");
  const account = findAccount(t.db, t.orgId, "github");
  if (account === null) throw new Error("no account");
  return { t, now, bea, cal, ada, account };
}
