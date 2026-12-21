import type { Icon } from "@modelcontextprotocol/client";
import type { Logger } from "../../log.ts";
import { iconStates, markIconChecked, storeAccountIcon } from "../../store/account-icons.ts";
import { accountSettings, accountState } from "../../store/accounts.ts";
import type { HeelDb } from "../../store/db.ts";
import { isMcpProvider } from "../../vault/providers.ts";
import type { IconImage } from "./icon-bytes.ts";
import { fetchIcon, type IconFetchDeps } from "./icon-fetch.ts";
import { upstreamSettings } from "./settings.ts";
import { largestSquare, siteIcon } from "./site-icon.ts";

/**
 * Keeps each remote MCP account's logo, for the Connections page.
 *
 * - When the account is connected, heel looks for the service's website icon.
 * - When the pool first connects to the server (signed in), heel reads the
 *   `icons` its `initialize` answer lists and keeps the first it can use,
 *   falling back to the website's.
 * - Either is looked for again at most once a week.
 *
 * All of it runs in the background: no call and no page waits on it, and a
 * failure leaves the row's letter. Agents see none of it.
 */

/** How long a found icon, or a look that found none, is kept before heel looks again. */
export const ICON_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
/** At most this many of a server's icons are tried. */
const MAX_SERVER_TRIES = 3;

export interface IconRefreshDeps extends IconFetchDeps {
  db: HeelDb;
  log: Logger;
  now: () => Date;
}

/** What the refresher needs of an account. */
export interface IconAccount {
  id: string;
  alias: string;
  settings: Record<string, unknown>;
}

/**
 * Pure: a server's icons in the order heel tries them. Not dark-theme ones
 * (the page is light first), not SVG, largest square first.
 */
export function serverIconOrder(icons: readonly Icon[]): Icon[] {
  const size = (icon: Icon) => largestSquare((icon.sizes ?? []).join(" "));
  return icons
    .filter((icon) => icon.theme !== "dark")
    .filter((icon) => !(icon.mimeType ?? "").includes("svg"))
    .filter((icon) => !/^data:image\/svg/i.test(icon.src))
    .sort((a, b) => size(b) - size(a));
}

export class IconRefresher {
  readonly #deps: IconRefreshDeps;
  readonly #running = new Map<string, Promise<void>>();
  /** When the server's own icons were last tried, per account: the pool reconnects often. */
  readonly #serverTried = new Map<string, number>();
  /** Server icons that arrived while a look was running: they get a look of their own after it. */
  readonly #queued = new Map<string, { account: IconAccount; icons: readonly Icon[] }>();

  constructor(deps: IconRefreshDeps) {
    this.#deps = deps;
  }

  /**
   * The account was just connected, or the Connections page shows it: look
   * for its website icon, unless heel looked in the last week.
   */
  refresh(account: IconAccount): void {
    this.#start(account, null);
  }

  /** An account was just connected, by id (from `heel connect` or the web app). */
  connected(accountId: string): void {
    // Only MCP servers: a built-in service keeps its own mark.
    if (!isMcpProvider(accountState(this.#deps.db, accountId)?.provider ?? "")) return;
    const settings = accountSettings(this.#deps.db, accountId);
    if (settings !== null) this.refresh({ id: accountId, alias: accountId, settings });
  }

  /** The pool connected to the account's server, which listed these icons (or none). */
  serverConnected(account: IconAccount, icons: readonly Icon[] | undefined): void {
    this.#start(account, icons ?? []);
  }

  /** Waits for every look in flight; for tests. */
  async settled(): Promise<void> {
    while (this.#running.size > 0) await Promise.allSettled([...this.#running.values()]);
  }

  #start(account: IconAccount, serverIcons: readonly Icon[] | null): void {
    const upstream = upstreamSettings(account.settings);
    if (upstream?.transport !== "http") return;
    if (this.#running.has(account.id)) {
      // A website look is running (the account was just connected): the server's own icons go next.
      if (serverIcons !== null) this.#queued.set(account.id, { account, icons: serverIcons });
      return;
    }
    const run = this.#run(account, upstream.url, serverIcons)
      .catch((error: unknown) =>
        this.#deps.log.warn({ account: account.alias, err: error }, "looking for a logo failed"),
      )
      .finally(() => {
        this.#running.delete(account.id);
        const queued = this.#queued.get(account.id);
        this.#queued.delete(account.id);
        if (queued !== undefined) this.#start(queued.account, queued.icons);
      });
    this.#running.set(account.id, run);
  }

  async #run(
    account: IconAccount,
    url: string,
    serverIcons: readonly Icon[] | null,
  ): Promise<void> {
    const { db, now } = this.#deps;
    const state = iconStates(db, [account.id]).get(account.id);
    const at = now().getTime();
    const fresh = state !== undefined && at - state.checkedAt.getTime() < ICON_MAX_AGE_MS;
    const tryServer =
      serverIcons !== null &&
      serverIcons.length > 0 &&
      at - (this.#serverTried.get(account.id) ?? -Infinity) >= ICON_MAX_AGE_MS &&
      !(fresh && state?.source === "server");
    if (tryServer) {
      this.#serverTried.set(account.id, at);
      const icon = await this.#firstServerIcon(serverIcons);
      if (icon !== null) {
        storeAccountIcon(db, account.id, { ...icon, source: "server" }, now());
        return;
      }
    }
    // A server's own icon is replaced only by another of its own, never by the website's.
    if (fresh || state?.source === "server") return;
    const site = await siteIcon(url, this.#deps);
    if (site === null) {
      markIconChecked(db, account.id, now());
      return;
    }
    storeAccountIcon(db, account.id, { ...site, source: "site" }, now());
  }

  async #firstServerIcon(icons: readonly Icon[]): Promise<IconImage | null> {
    for (const icon of serverIconOrder(icons).slice(0, MAX_SERVER_TRIES)) {
      const fetched = await fetchIcon(icon.src, this.#deps);
      if (fetched.ok) return fetched.icon;
    }
    return null;
  }
}
