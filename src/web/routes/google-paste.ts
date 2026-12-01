/** A pasted Google address, from a browser that couldn't load the loopback redirect. */

/** Why a pasted Google address was refused, for the log; never the address itself. */
export function pasteRefusal(
  pending: { userId: string } | null,
  userId: string,
  pasted: URL | null,
  state: string,
): string {
  if (pending === null) return "no such sign-in, or it expired";
  if (pending.userId !== userId) return "another person's sign-in";
  if (pasted === null) return "not an address";
  if (pasted.searchParams.get("state") !== state) return "another sign-in's address";
  return "not this sign-in's listener";
}

/** Some browsers copy the address without its scheme. */
export function withScheme(typed: string): string {
  if (/^https?:\/\//i.test(typed)) return typed;
  return `http://${typed}`;
}
