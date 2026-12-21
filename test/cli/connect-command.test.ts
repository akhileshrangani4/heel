import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type CliIo, EXIT } from "../../src/cli/common.ts";
import type { HiddenAnswer } from "../../src/cli/hidden-input.ts";
import { main } from "../../src/cli/main.ts";
import { heelHome, run, serveIn } from "./run-cli.ts";

describe("heel CLI", () => {
  it("I-02: connect reads the credential from stdin and never echoes it", async () => {
    const home = heelHome();
    await serveIn(home);
    const secret = `ghp_${randomBytes(12).toString("hex")}`;

    const connected = await run(
      ["connect", "github", "--as", "gh-work", "--credential-stdin"],
      { HEEL_HOME: home },
      [`${secret}\n`],
    );
    expect(connected.code).toBe(EXIT.ok);
    expect(connected.stdout).toBe(
      `✓ Connected github as gh-work\n  On  heel at ${home} (http://localhost:7301)\n`,
    );
    expect(connected.stdout + connected.stderr).not.toContain(secret);

    const withoutCredential = await run(["connect", "slack", "--as", "slack-work"], {
      HEEL_HOME: home,
    });
    expect(withoutCredential.stdout).toContain("(reconnect required)");

    const listed = await run(["account", "list"], { HEEL_HOME: home });
    expect(listed.stdout).not.toContain(secret);
  });

  it("I-02: in a terminal, connect asks for the key with hidden input instead of reading to EOF", async () => {
    const home = heelHome();
    await serveIn(home);
    const secret = `ghp_${randomBytes(12).toString("hex")}`;
    const prompts: string[] = [];
    let output = "";
    const io = (answer: HiddenAnswer): CliIo => ({
      env: { HEEL_HOME: home },
      // Never read: a terminal's stdin has no end until Ctrl-D.
      stdin: (async function* () {
        yield* [];
        throw new Error("read stdin to its end in a terminal");
      })(),
      stdout: { write: (text) => (output += text) },
      stderr: { write: (text) => (output += text) },
      askSecret: async (prompt) => {
        prompts.push(prompt);
        return answer;
      },
    });

    const code = await main(
      ["connect", "github", "--as", "gh-tty", "--credential-stdin"],
      io({ ok: true, value: secret }),
    );
    expect(code).toBe(EXIT.ok);
    expect(prompts).toEqual(["Paste the key (it won't show), then press Enter: "]);
    expect(output).toContain("Connected github as gh-tty");
    expect(output).not.toContain(secret);

    const cancelled = await main(
      ["connect", "github", "--as", "gh-cancel", "--credential-stdin"],
      io({ ok: false, code: "cancelled", message: "cancelled; heel stored nothing" }),
    );
    expect(cancelled).toBe(EXIT.failed);
    expect(output).toContain("heel: cancelled; heel stored nothing");
    expect((await run(["account", "list"], { HEEL_HOME: home })).stdout).not.toContain("gh-cancel");
  });

  it("connect refuses a key the service rejects, and notes one it couldn't check", async () => {
    const home = heelHome();
    await serveIn(home);
    const rejected = await run(
      ["connect", "github", "--as", "gh-bad", "--credential-stdin"],
      { HEEL_HOME: home },
      ["ghp_placeholder\n"],
      undefined,
      async () => ({
        status: "rejected",
        message: "GitHub rejected this key, so heel didn't connect it.",
      }),
    );
    expect(rejected.code).toBe(EXIT.failed);
    expect(rejected.stderr).toContain("GitHub rejected this key");
    expect((await run(["account", "list"], { HEEL_HOME: home })).stdout).not.toContain("gh-bad");

    const unchecked = await run(
      ["connect", "slack", "--as", "slack-work", "--credential-stdin"],
      { HEEL_HOME: home },
      ["xoxb-maybe\n"],
      undefined,
      async () => ({
        status: "unchecked",
        message: "heel couldn't check this key with the service.",
      }),
    );
    expect(unchecked.code).toBe(EXIT.ok);
    expect(unchecked.stdout).toContain("Connected slack as slack-work");
    expect(unchecked.stderr).toContain("couldn't check this key");
  });

  it("connect gmail without providers.google says how to set up Google sign-in", async () => {
    const home = heelHome();
    await serveIn(home);

    const gmail = await run(["connect", "gmail", "--as", "gmail-work"], { HEEL_HOME: home });
    expect(gmail.code).toBe(EXIT.ok);
    expect(gmail.stdout).toContain("Connected gmail as gmail-work");
    expect(gmail.stdout).toContain("providers.google");
    expect(gmail.stdout).toContain("https://useheel.dev/docs/connect#google-sign-in");
    expect(gmail.stdout.trimEnd().split("\n")).toHaveLength(3);

    const calendar = await run(["connect", "google-calendar", "--as", "cal"], { HEEL_HOME: home });
    expect(calendar.stdout).toContain("https://useheel.dev/docs/connect#google-sign-in");

    const github = await run(["connect", "github", "--as", "gh"], { HEEL_HOME: home });
    expect(github.stdout).not.toContain("providers.");
    expect(github.stdout).not.toContain("Connections page");
  });

  it("connect gmail with providers.google points at the Connections page", async () => {
    const home = heelHome();
    writeFileSync(
      join(home, "heel.yaml"),
      "admin_socket: run/admin.sock\nlisten:\n  agent: 127.0.0.1:0\n  human: 127.0.0.1:0\n" +
        "providers:\n  google:\n    client_id: test-client.apps.googleusercontent.com\n",
    );
    await serveIn(home, { HEEL_GOOGLE_CLIENT_SECRET: "test-secret" });

    const gmail = await run(["connect", "gmail", "--as", "gmail-work"], { HEEL_HOME: home });
    expect(gmail.code).toBe(EXIT.ok);
    expect(gmail.stdout).not.toContain("providers.google");
    expect(gmail.stdout).toContain("http://localhost:7301/connections");
  });

  it("connect mcp --url asks the server how it signs in, and says what it found", async () => {
    const home = heelHome();
    await serveIn(home);
    const asked: string[] = [];
    let output = "";
    const io: CliIo = {
      env: { HEEL_HOME: home },
      stdin: (async function* () {
        yield* [];
      })(),
      stdout: { write: (text) => (output += text) },
      stderr: { write: (text) => (output += text) },
      fetch: async (input, init) => {
        const url = new URL(String(input));
        asked.push(url.host);
        const path = url.pathname;
        if (
          url.host === "oauth.example.com" &&
          path === "/.well-known/oauth-protected-resource/mcp"
        ) {
          return Response.json({ resource: "https://oauth.example.com/mcp" });
        }
        if (path !== "/mcp" || init?.method !== "POST") return new Response(null, { status: 404 });
        if (url.host === "plain.example.com") return Response.json({ jsonrpc: "2.0", id: 1 });
        if (url.host === "down.example.com") throw new TypeError("fetch failed");
        return new Response(null, { status: 401 });
      },
    };
    const connect = (alias: string, host: string, ...flags: string[]) =>
      main(["connect", "mcp", "--as", alias, "--url", `https://${host}/mcp`, ...flags], io);

    expect(await connect("signs-in", "oauth.example.com")).toBe(EXIT.ok);
    expect(output).toContain("Connected mcp:signs-in as signs-in (sign in needed)");
    expect(output).toContain(
      "Found  the server signs in with OAuth: sign in at http://localhost:7301/connections",
    );

    output = "";
    expect(await connect("plain", "plain.example.com")).toBe(EXIT.ok);
    expect(output).toContain("Found  the server needs no sign-in");
    expect(output).not.toContain("sign in needed");

    output = "";
    expect(await connect("keyed", "keyed.example.com")).toBe(EXIT.failed);
    expect(output).toContain("takes a key or token: pipe it in with --credential-stdin");

    output = "";
    expect(await connect("down", "down.example.com")).toBe(EXIT.failed);
    expect(output).toContain("heel couldn't reach https://down.example.com/mcp");

    // --oauth says how, so heel doesn't ask.
    asked.length = 0;
    expect(await connect("told", "keyed.example.com", "--oauth")).toBe(EXIT.ok);
    expect(asked).toEqual([]);

    const listed = await run(["account", "list"], { HEEL_HOME: home });
    expect(listed.stdout).not.toContain("keyed ");
    expect(listed.stdout).not.toContain("down ");
  });

  it("I-02: connect mcp --client-id signs in with the owner's own app, its secret from stdin only", async () => {
    const home = heelHome();
    await serveIn(home);
    const secret = `app-secret-${randomBytes(8).toString("hex")}`;
    const url = "https://api.githubcopilot.com/mcp/";

    // --client-id says how it signs in, so heel asks the server nothing.
    const connected = await run(
      ["connect", "mcp", "--as", "copilot", "--url", url, "--client-id", "Iv1.abc"],
      { HEEL_HOME: home },
    );
    expect(connected.code).toBe(EXIT.ok);
    expect(connected.stdout).toContain("Connected mcp:copilot as copilot (sign in needed)");
    expect(connected.stdout).toContain(
      "Redirect URI  http://localhost:7301/oauth/upstream/callback: list it in your OAuth app's settings",
    );

    const confidential = await run(
      [
        "connect",
        "mcp",
        "--as",
        "copilot-2",
        "--url",
        url,
        "--client-id",
        "Iv1.def",
        "--client-secret-stdin",
      ],
      { HEEL_HOME: home },
      [`${secret}\n`],
    );
    expect(confidential.code).toBe(EXIT.ok);
    expect(confidential.stdout + confidential.stderr).not.toContain(secret);
    const listed = await run(["account", "list"], { HEEL_HOME: home });
    expect(listed.stdout).toContain("copilot-2");
    expect(listed.stdout).not.toContain(secret);
  });

  it("connect mcp refuses client flags that don't fit together", async () => {
    const home = heelHome();
    await serveIn(home);
    const url = "https://api.githubcopilot.com/mcp/";
    const refused = async (args: string[], message: string) => {
      const result = await run(["connect", "mcp", "--as", "x", ...args], { HEEL_HOME: home }, [
        "s\n",
      ]);
      expect(result.code).toBe(EXIT.usage);
      expect(result.stderr).toContain(message);
    };
    await refused(
      ["--url", url, "--client-secret-stdin"],
      "--client-secret-stdin needs --client-id",
    );
    await refused(
      ["--url", url, "--client-id", "a", "--credential-stdin"],
      "give no --credential-stdin",
    );
    await refused(["--command", "/bin/true", "--client-id", "a"], "--client-id is for remote");
  });
});
