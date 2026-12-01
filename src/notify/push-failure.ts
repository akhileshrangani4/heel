/**
 * What went wrong with one web push, in words an operator can act on, for
 * the log. A push endpoint's path is a bearer capability for that device, so
 * the detail names only the push service's host, and any URL in the error's
 * message or the service's reply is cut down to its origin. Subscription keys
 * and the VAPID private key are never in a thrown error, so nothing else is
 * scrubbed.
 */

/** The longest reply excerpt kept: enough for `{"reason":"BadJwtToken"}` or FCM's sentence. */
const MAX_EXCERPT = 160;

const URL_PATTERN = /https?:\/\/[^\s"'<>]+/g;

function originOf(url: string): string {
  if (!URL.canParse(url)) return "a URL";
  return new URL(url).origin;
}

function hostOf(endpoint: string): string {
  if (!URL.canParse(endpoint)) return "an unreadable endpoint";
  return new URL(endpoint).host;
}

/** One line, no URL paths, at most `MAX_EXCERPT` characters. */
export function scrubbed(text: string, endpoint: string): string {
  const oneLine = text.replaceAll(endpoint, originOf(endpoint)).replace(/\s+/g, " ").trim();
  const noPaths = oneLine.replace(URL_PATTERN, (url) => originOf(url));
  if (noPaths.length <= MAX_EXCERPT) return noPaths;
  return `${noPaths.slice(0, MAX_EXCERPT)}...`;
}

function stringField(fields: Record<string, unknown>, key: string): string | null {
  const value = fields[key];
  if (typeof value === "string" && value !== "") return value;
  return null;
}

/**
 * The detail for a failed push: the push service's status and reply when it
 * answered, or the thrown error's code and message when the request never
 * got that far (a bad VAPID subject, a network error, a timeout).
 */
export function pushFailureDetail(error: unknown, endpoint: string): string {
  const host = hostOf(endpoint);
  if (typeof error !== "object" || error === null) return `push to ${host} failed`;
  const fields = error as Record<string, unknown>;
  const status = fields["statusCode"];
  if (typeof status === "number") {
    const body = stringField(fields, "body");
    if (body === null) return `${host} answered ${status}`;
    return `${host} answered ${status}: ${scrubbed(body, endpoint)}`;
  }
  const code = stringField(fields, "code");
  const message = stringField(fields, "message") ?? "no message";
  if (code === null) return `push to ${host} failed: ${scrubbed(message, endpoint)}`;
  return `push to ${host} failed: ${code}: ${scrubbed(message, endpoint)}`;
}
