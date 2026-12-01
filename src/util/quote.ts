/** What JSON leaves raw that can still split a line or reorder text: DEL, C1 controls, line and paragraph separators, bidi controls. */
const RAW_IN_JSON = /[\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

/**
 * Pure: a name another program chose, quoted for people and agents to read.
 * Escaped as `\uXXXX` rather than dropped, so the name can be copied back
 * exactly.
 */
export function quoteName(name: string): string {
  return JSON.stringify(name).replace(
    RAW_IN_JSON,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}
