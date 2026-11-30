import { Hono } from "hono";
import { normalizeAddress } from "../../core/rules/address.ts";
import { hideEntryKey } from "../../core/rules/hide-entry.ts";
import { type HiddenHeaders, hiddenHeaders } from "../../definitions/mail/hidden-lookup.ts";
import { mapLimit } from "../../definitions/mail/map-limit.ts";
import { viewRules } from "../../proposals/edit.ts";
import { accountsOwnedBy } from "../../store/directory.ts";
import { type HiddenRow, hiddenFor, isUnjudged } from "../../store/hidden-messages.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import { renderPage, requireSession, type SignedInEnv, viewerOf } from "../http.ts";
import { hiddenPage } from "../ui/hidden-page.ts";
import { hideInWords } from "../ui/hide-words.ts";
import { orgRulesFile, ownRulesFile } from "./own-rules-file.ts";

/**
 * `GET /rules/hidden?file=…&entry=…`: what one hide entry hid in the
 * signed-in person's own accounts in the last 30 days (ADR 0010). Rows are
 * read by owner, so an org file's entry shows each person only their own
 * hits. Sender and subject are read live with the account's credential.
 */

/** Rows shown per entry, newest first. */
const MAX_ROWS = 100;
/** How long the page waits on the mailboxes before showing what it has. */
const LOOKUP_MS = 10_000;

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

/** The entry with this key in a file's text, with its index; null when the file has none. */
function entryIn(text: string, display: string, key: string) {
  const view = viewRules(text, display);
  const found = view.hide.find((h) => hideEntryKey(asObject(h.entry["email"])) === key);
  return found ?? null;
}

export function hiddenRoutes(deps: HumanPlaneDeps): Hono<SignedInEnv> {
  const app = new Hono<SignedInEnv>();
  const signedIn = requireSession(deps);

  app.get("/rules/hidden", signedIn, async (c) => {
    const session = c.get("session");
    const file = c.req.query("file") ?? "";
    const key = c.req.query("entry") ?? "";
    const now = deps.now();
    const rows = hiddenFor(deps.db, session.userId, now)
      .filter((row) => row.entryFile === file && row.entryKey === key)
      .slice(0, MAX_ROWS);
    const accounts = new Map(
      accountsOwnedBy(deps.db, deps.orgId, session.userId).map((a) => [a.id, a]),
    );
    const own = ownRulesFile(deps, session.userId);
    const org = orgRulesFile(deps);
    let entry: { index: number; entry: Record<string, unknown> } | null = null;
    let mine = false;
    if (own !== null && own.display === file) {
      entry = entryIn(own.text, own.display, key);
      mine = entry !== null;
    } else if (org !== null && org.display === file) {
      entry = entryIn(org.text, org.display, key);
    }
    const signal = AbortSignal.timeout(LOOKUP_MS);
    const lookup = deps.hiddenLookup;
    const headersOf = async (row: HiddenRow): Promise<HiddenHeaders> => {
      const account = accounts.get(row.accountId);
      if (lookup === undefined || account === undefined) return { kind: "unavailable" };
      return hiddenHeaders(lookup, account, row, signal);
    };
    const headers = await mapLimit(rows, 5, headersOf);
    const unhideLink = (h: HiddenHeaders): string | null => {
      if (!mine || entry === null || h.kind !== "found") return null;
      const from = normalizeAddress(h.from ?? "");
      if (from === null) return null;
      const query = new URLSearchParams({
        op: "unhide",
        index: String(entry.index),
        from,
        csrf: session.csrfToken,
      });
      return `/rules?${query.toString()}`;
    };
    let words: string | null = null;
    if (entry !== null) words = hideInWords(entry.entry);
    return renderPage(c, {
      title: "What heel hid",
      viewer: viewerOf(session),
      current: "rules",
      body: hiddenPage({
        entry: words,
        file,
        unjudged: isUnjudged({ entryFile: file, entryKey: key }),
        now,
        items: rows.map((row, i) => {
          const h = headers[i] ?? { kind: "unavailable" as const };
          return {
            account: accounts.get(row.accountId)?.alias ?? "?",
            verdict: row.verdict,
            hiddenAt: row.hiddenAt,
            headers: h,
            unhide: unhideLink(h),
          };
        }),
      }),
    });
  });

  return app;
}
