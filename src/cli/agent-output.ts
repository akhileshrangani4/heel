import type { ClientResult } from "./clients.ts";
import { done, fields, nextHint, type Paint, warn } from "./style.ts";

/**
 * What `heel agent` prints: short lines, the token and URL each whole on
 * its own line so they copy cleanly, and the exact command to run next.
 */

/** An issued token, as `heel agent add` and `rotate` print it. */
export interface Issued {
  name: string;
  token: string;
  expiresAt: string | null;
}

function lines(...parts: readonly string[]): string {
  return `${parts.join("\n")}\n`;
}

/** Pure: the token's value, or where it went when it went straight into an app. */
function tokenValue(token: string, client: { tokenShown: boolean } | null): string {
  if (client === null || client.tokenShown) return token;
  return "in Claude Code's config, not shown";
}

function expiryValue(expiresAt: string | null): string {
  if (expiresAt === null) return "never";
  return expiresAt.slice(0, 10);
}

/** Pure: the dim note under the token: shown once, and when to rotate it. */
export function tokenNote(
  p: Paint,
  issued: Issued,
  client: { tokenShown: boolean } | null,
): string {
  const rotate = `heel agent rotate ${issued.name}`;
  let when = `Renew it before it expires: ${rotate}`;
  if (issued.expiresAt === null) when = `If it leaks: ${rotate}`;
  if (client === null || client.tokenShown) return `  ${p.dim(`Shown once. ${when}`)}`;
  return `  ${p.dim(when)}`;
}

function clientPart(client: ClientResult | null): string[] {
  if (client === null) return [];
  return ["", client.text];
}

/** Pure: what `heel agent add` prints. */
export function addedText(
  p: Paint,
  issued: Issued,
  mcpUrl: string,
  client: ClientResult | null,
): string {
  return lines(
    done(p, `Added agent "${issued.name}"`),
    "",
    ...fields(p, [
      ["Token", tokenValue(issued.token, client)],
      ["MCP URL", mcpUrl],
      ["Expires", expiryValue(issued.expiresAt)],
    ]),
    "",
    tokenNote(p, issued, client),
    ...clientPart(client),
  );
}

/** Pure: what `heel agent rotate` prints, before anything about the old token. */
export function rotatedText(p: Paint, issued: Issued, client: ClientResult | null): string {
  return lines(
    done(p, `New token for "${issued.name}"; the old one no longer works`),
    "",
    ...fields(p, [
      ["Token", tokenValue(issued.token, client)],
      ["Expires", expiryValue(issued.expiresAt)],
    ]),
    "",
    tokenNote(p, issued, client),
    ...clientPart(client),
  );
}

/** Pure: an agent's workdirs; `set` when this command just changed them. */
export function workdirText(
  p: Paint,
  name: string,
  roots: readonly string[],
  set: boolean,
): string {
  if (roots.length === 0) {
    return lines(
      warn(p, `"${name}" has no workdirs, so heel run refuses its commands`),
      ...nextHint(p, [`heel agent workdir ${name} <dir>`]),
    );
  }
  let head = `"${name}" may run commands in:`;
  if (set) head = done(p, head);
  return lines(head, ...roots.map((root) => `  ${root}`));
}

/** Pure: what `heel agent rename` prints. */
export function renamedText(p: Paint, from: string, to: string): string {
  return lines(
    done(p, `Renamed "${from}" to "${to}". Its token, grants and history carry over.`),
    warn(p, `Rules that name "${from}" stop matching it. No other agent can take "${from}".`),
  );
}

/** Pure: heel took an old token out of Claude Code's settings, or couldn't. */
export function forgotText(
  p: Paint,
  name: string,
  why: string,
  cleared: { ok: true } | { ok: false; message: string },
): string {
  if (!cleared.ok) {
    return `\n${lines(warn(p, `Claude Code's settings still hold ${why} as HEEL_TOKEN, and heel couldn't remove it (${cleared.message})`))}`;
  }
  return `\n${lines(
    done(p, `Removed HEEL_TOKEN and HEEL_URL from Claude Code's settings: they held ${why}`),
    `  ${p.dim("Restart Claude Code to drop them. For a new token there:")}`,
    ...nextHint(p, [`heel agent rotate ${name} --client claude-code`]),
  )}`;
}
