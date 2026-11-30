import type { Failure } from "../util/result.ts";

/** The terminal side of stdin: `process.stdin` when it is a TTY. */
export interface TerminalInput {
  setRawMode(mode: boolean): unknown;
  setEncoding(encoding: "utf8"): unknown;
  on(event: "data", listener: (chunk: string) => void): unknown;
  off(event: "data", listener: (chunk: string) => void): unknown;
  resume(): unknown;
  pause(): unknown;
}

export type HiddenAnswer = { ok: true; value: string } | Failure<"cancelled">;

const CTRL_C = "\u0003";
const CTRL_D = "\u0004";
const BACKSPACE = new Set(["\u007f", "\b"]);
/** Markers a terminal with bracketed paste on wraps around pasted text. */
const PASTE_MARKERS = new RegExp(`${String.fromCharCode(0x1b)}\\[20[01]~`, "g");

/**
 * Asks for a secret in a terminal without echoing it: raw mode, so nothing
 * the person types or pastes is drawn, until Enter or Ctrl-D. Ctrl-C cancels.
 * Only the prompt and a closing newline are written.
 */
export function askHidden(
  prompt: string,
  input: TerminalInput,
  out: { write(text: string): unknown },
): Promise<HiddenAnswer> {
  out.write(prompt);
  input.setEncoding("utf8");
  input.setRawMode(true);
  input.resume();
  return new Promise((resolve) => {
    const typed: string[] = [];
    const finish = (answer: HiddenAnswer) => {
      input.off("data", onData);
      input.setRawMode(false);
      input.pause();
      out.write("\n");
      resolve(answer);
    };
    const onData = (chunk: string) => {
      for (const char of chunk.replace(PASTE_MARKERS, "")) {
        if (char === CTRL_C) {
          finish({ ok: false, code: "cancelled", message: "cancelled; heel stored nothing" });
          return;
        }
        if (char === "\r" || char === "\n" || char === CTRL_D) {
          finish({ ok: true, value: typed.join("") });
          return;
        }
        if (BACKSPACE.has(char)) typed.pop();
        else if (char >= " ") typed.push(char);
      }
    };
    input.on("data", onData);
  });
}
