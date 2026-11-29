import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { mcpPassthrough } from "../../src/definitions/mcp/passthrough.ts";
import {
  MAX_MESSAGE_BYTES,
  MessageTooLargeError,
  SandboxStdioTransport,
} from "../../src/definitions/mcp/sandbox-transport.ts";
import { upstreamSettings } from "../../src/definitions/mcp/settings.ts";
import { UpstreamError } from "../../src/gateway/pipeline/ports.ts";
import { SandboxSlots } from "../../src/gateway/sandbox-slots.ts";
import { callFor, STDIO, setUp, TOKEN } from "./stdio-setup.ts";

/**
 * Local (stdio) MCP servers (D5b). Here the fixture server runs as a plain
 * child process, so the transport, pool and passthrough are tested on every
 * OS; e2e/runner/mcp-stdio.test.ts runs the same server under bubblewrap.
 */

describe("local MCP servers", () => {
  it("stores how to start the server, never the credential", () => {
    const { account } = setUp();
    expect(account.provider).toBe("mcp:local-notes");
    expect(upstreamSettings(account.settings)).toEqual({ transport: "stdio", ...STDIO });
    expect(JSON.stringify(account.settings)).not.toContain(TOKEN);
  });

  it("lists and calls the server's tools over stdio", async () => {
    const { pool, account } = setUp();
    const definition = mcpPassthrough(account, pool);
    const signal = AbortSignal.timeout(10_000);

    expect((await pool.listTools(account, signal)).map((tool) => tool.name)).toEqual([
      "echo",
      "token",
      "big",
      "request",
      "sweep",
    ]);
    const result = await definition.execute(
      { ...callFor(account), tool: "echo", args: { text: "hi" } },
      signal,
    );
    expect(result).toMatchObject({ content: [{ type: "text", text: "hi" }] });
  });

  it("I-02: gives the server its credential in one variable, and scrubs it from results", async () => {
    const { pool, account } = setUp();
    const result = await mcpPassthrough(account, pool).execute(
      { ...callFor(account), tool: "token", args: {} },
      AbortSignal.timeout(10_000),
    );
    expect(result).toMatchObject({ content: [{ text: "token: [redacted by heel]" }] });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it("fails only the call whose response is too large, and restarts the server for the next", async () => {
    const { pool, account, log, launches } = setUp();
    const definition = mcpPassthrough(account, pool);
    const signal = AbortSignal.timeout(10_000);
    const started = Date.now();

    const failed = definition
      .execute(
        { ...callFor(account), tool: "big", args: { bytes: MAX_MESSAGE_BYTES + 1024 } },
        signal,
      )
      .then(
        () => null,
        (error: unknown) => error,
      );
    const error = await failed;
    expect(error).toBeInstanceOf(UpstreamError);
    expect((error as UpstreamError).body).toEqual({
      error: expect.stringMatching(/more than 10 MB/),
    });
    // Failed when the connection dropped, not when the call timed out.
    expect(Date.now() - started).toBeLessThan(8_000);
    expect(log()).toContain("too large to read");

    const result = await definition.execute(
      { ...callFor(account), tool: "echo", args: { text: "still here" } },
      signal,
    );
    expect(result).toMatchObject({ content: [{ type: "text", text: "still here" }] });
    expect(launches()).toBe(2);
  });

  it("counts a running server against the sandbox limit until it stops (red-team round 3)", async () => {
    const slots = new SandboxSlots({ perAgent: 4, total: 2 });
    const { pool, account } = setUp({ slots });
    await pool.listTools(account, AbortSignal.timeout(10_000));
    expect(slots.inUse()).toBe(1);
    // One place left for scripts and commands, not two.
    const first = slots.tryAcquire("agt_1");
    expect(first.ok).toBe(true);
    expect(slots.tryAcquire("agt_1")).toMatchObject({ ok: false, limit: "total" });
    if (first.ok) first.release();
    await pool.close();
    expect(slots.inUse()).toBe(0);
  });
});

describe("the stdio transport", () => {
  it("drops the connection on a message too large to read, and reads nothing after it", async () => {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const stdin = new PassThrough();
    let killed = false;
    let exit: () => void = () => {};
    const transport = new SandboxStdioTransport(
      {
        stdin,
        stdout,
        stderr,
        done: new Promise<void>((resolve) => {
          exit = resolve;
        }),
        kill: () => {
          killed = true;
        },
      },
      () => {},
      1024,
    );
    const messages: unknown[] = [];
    const errors: Error[] = [];
    let closes = 0;
    transport.onmessage = (message) => messages.push(message);
    transport.onerror = (error) => errors.push(error);
    transport.onclose = () => closes++;
    await transport.start();

    // Over the cap with no newline yet: before the fix this threw out of the data handler.
    expect(() => stdout.emit("data", Buffer.from("x".repeat(2048)))).not.toThrow();
    // What follows could be the tail of that message dressed as an answer; it is never read.
    stdout.emit(
      "data",
      Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [] } })}\n`),
    );

    expect(messages).toEqual([]);
    expect(errors.map((error) => error.name)).toEqual(["MessageTooLargeError"]);
    expect(transport.failure).toBeInstanceOf(MessageTooLargeError);
    expect(killed).toBe(true);
    expect(closes).toBe(1);
    await expect(transport.send({ jsonrpc: "2.0", id: 2, method: "ping" })).rejects.toBeInstanceOf(
      MessageTooLargeError,
    );
    // The process exiting afterwards doesn't close it twice.
    exit();
    await new Promise((resolve) => setImmediate(resolve));
    expect(closes).toBe(1);
  });
});
