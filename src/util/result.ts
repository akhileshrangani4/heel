/**
 * The failure side of a result (docs/adr/0007). A function that can fail in
 * an expected way returns `{ ok: true, ...named fields } | Failure<Code>`.
 */
export interface Failure<Code extends string> {
  ok: false;
  /** Stable and snake_case: what a caller branches on. */
  code: Code;
  /** For a person, shown as written. */
  message: string;
}
