import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { askHidden, type TerminalInput } from "../../src/cli/hidden-input.ts";

/** A terminal stdin that records raw mode and lets a test type into it. */
function fakeTerminal(): TerminalInput & { raw: boolean[]; type(text: string): void } {
  const events = new EventEmitter();
  const raw: boolean[] = [];
  return {
    raw,
    setRawMode: (mode) => raw.push(mode),
    setEncoding: () => undefined,
    on: (event, listener) => events.on(event, listener),
    off: (event, listener) => events.off(event, listener),
    resume: () => undefined,
    pause: () => undefined,
    type: (text) => events.emit("data", text),
  };
}

describe("askHidden", () => {
  it("I-02: reads one line in raw mode and writes only the prompt", async () => {
    const terminal = fakeTerminal();
    let written = "";
    const answer = askHidden("Key: ", terminal, { write: (text) => (written += text) });
    terminal.type("ghp_sec");
    terminal.type("retx\u007f\r");
    terminal.type("left over\n");

    expect(await answer).toEqual({ ok: true, value: "ghp_secret" });
    expect(written).toBe("Key: \n");
    expect(terminal.raw).toEqual([true, false]);
  });

  it("ends on Ctrl-D and drops bracketed-paste markers", async () => {
    const terminal = fakeTerminal();
    const answer = askHidden("Key: ", terminal, { write: () => undefined });
    terminal.type("\u001b[200~xoxb-1\u001b[201~\u0004");
    expect(await answer).toEqual({ ok: true, value: "xoxb-1" });
  });

  it("Ctrl-C cancels and leaves raw mode", async () => {
    const terminal = fakeTerminal();
    const answer = askHidden("Key: ", terminal, { write: () => undefined });
    terminal.type("ghp_half\u0003");
    const result = await answer;
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("ghp_half");
    expect(terminal.raw).toEqual([true, false]);
  });
});
