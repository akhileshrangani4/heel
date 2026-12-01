import { symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { defaultHeelHome, loadConfig, resolveConfigSource } from "../../src/config/load.ts";
import { humanPlaneUrlProblem, parseListenAddress } from "../../src/config/schema.ts";
import { publicUrlPortProblem } from "../../src/serve/warnings.ts";
import { tempDir } from "../helpers/store.ts";
import { home, loaded, useConfigHome, validationIssues, writeConfig } from "./config-home.ts";

useConfigHome();

describe("heel.yaml loader", () => {
  it("uses defaults when the default config file is absent", () => {
    const config = loaded(loadConfig(resolveConfigSource({ HEEL_HOME: home })));
    expect(config.configFile).toBeNull();
    expect(config.databasePath).toBe(join(home, "heel.db"));
    expect(config.listen.agent).toEqual({ host: "127.0.0.1", port: 7300 });
    expect(config.listen.human).toEqual({ host: "127.0.0.1", port: 7301 });
    expect(config.adminSocketPath).toBe(join(home, "admin.sock"));
    expect(config.vault.keyFile).toBe(join(home, "master.key"));
    expect(config.publicUrl.href).toBe("http://localhost:7301/");
  });

  it("keeps a server install's admin socket in /run/heel", () => {
    const config = loaded(loadConfig(resolveConfigSource({ HEEL_HOME: "/var/lib/heel" })));
    expect(config.adminSocketPath).toBe("/run/heel/admin.sock");
    expect(
      loaded(loadConfig(resolveConfigSource({}, undefined, () => "/var/lib/heel"))).adminSocketPath,
    ).toBe("/run/heel/admin.sock");
  });

  it("without HEEL_HOME, uses /var/lib/heel when it exists and ~/.heel otherwise", () => {
    expect(defaultHeelHome((path) => path === "/var/lib/heel", "/home/heel-test-nobody")).toBe(
      "/var/lib/heel",
    );
    expect(defaultHeelHome(() => false, "/home/heel-test-nobody")).toBe(
      "/home/heel-test-nobody/.heel",
    );
    // heel serve and a heel connect in another terminal resolve the same socket.
    const personal = resolveConfigSource({}, undefined, () => "/home/heel-test-nobody/.heel");
    expect(personal.home).toBe("/home/heel-test-nobody/.heel");
    expect(loaded(loadConfig(personal)).adminSocketPath).toBe(
      "/home/heel-test-nobody/.heel/admin.sock",
    );
  });

  it("has no approval adapters unless heel.yaml names one", () => {
    expect(loaded(loadConfig(resolveConfigSource({ HEEL_HOME: home }))).adapters.approval).toEqual(
      [],
    );
    writeFileSync(
      join(home, "heel.yaml"),
      "adapters:\n  approval:\n    - jev: { api_key_file: keys/typesafe }\n",
    );
    expect(loaded(loadConfig(resolveConfigSource({ HEEL_HOME: home }))).adapters.approval).toEqual([
      { kind: "jev", model: "jev-latest", apiKeyFile: join(home, "keys/typesafe") },
    ]);
  });

  it("limits sandboxes to 4 per agent by default, and takes both limits from heel.yaml", () => {
    expect(loaded(loadConfig(resolveConfigSource({ HEEL_HOME: home }))).sandboxes).toEqual({
      perAgent: 4,
      total: null,
    });
    writeConfig("sandboxes:\n  per_agent: 2\n  total: 8\n");
    expect(loaded(loadConfig(resolveConfigSource({ HEEL_HOME: home }))).sandboxes).toEqual({
      perAgent: 2,
      total: 8,
    });
    writeConfig("sandboxes:\n  per_agent: 0\n");
    expect(
      validationIssues(() => loadConfig(resolveConfigSource({ HEEL_HOME: home }))),
    ).not.toEqual([]);
  });

  it("refuses a config file that was named but does not exist", () => {
    const source = resolveConfigSource({ HEEL_HOME: home }, join(home, "missing.yaml"));
    expect(loadConfig(source)).toEqual({
      ok: false,
      code: "config_not_found",
      message: `config file not found: ${join(home, "missing.yaml")}`,
    });
  });

  it("resolves relative paths against HEEL_HOME and keeps absolute ones", () => {
    writeConfig(
      [
        "database: data/heel.sqlite",
        "admin_socket: /tmp/heel-admin.sock",
        "public_url: https://heel.example.com",
        "listen:",
        "  agent: 0.0.0.0:9000",
        '  human: "[::1]:9001"',
        "vault:",
        "  key_file: keys/master.key",
      ].join("\n"),
    );
    const config = loaded(loadConfig(resolveConfigSource({ HEEL_HOME: home })));
    expect(config.databasePath).toBe(join(home, "data/heel.sqlite"));
    expect(config.adminSocketPath).toBe("/tmp/heel-admin.sock");
    expect(config.vault.keyFile).toBe(join(home, "keys/master.key"));
    expect(config.listen.agent).toEqual({ host: "0.0.0.0", port: 9000 });
    expect(config.listen.human).toEqual({ host: "::1", port: 9001 });
  });

  it("reports an unknown key with its file, line and column", () => {
    const file = writeConfig("database: heel.db\nlisten:\n  agnet: 127.0.0.1:7300\n");
    const issues = validationIssues(() => loadConfig(resolveConfigSource({ HEEL_HOME: home })));
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ file, line: 3, path: "listen" });
    expect(issues[0]?.message).toMatch(/agnet/);
  });

  it("reports a bad value at the value's position", () => {
    const file = writeConfig("listen:\n  agent: localhost\n");
    const issues = validationIssues(() => loadConfig(resolveConfigSource({ HEEL_HOME: home })));
    expect(issues[0]).toMatchObject({ file, line: 2, col: 10, path: "listen.agent" });
    expect(issues[0]?.message).toMatch(/host:port/);
  });

  it("rejects duplicate keys", () => {
    writeConfig("database: a.db\ndatabase: b.db\n");
    const issues = validationIssues(() => loadConfig(resolveConfigSource({ HEEL_HOME: home })));
    expect(issues[0]?.line).toBe(2);
    expect(issues[0]?.message).toMatch(/unique/i);
  });

  it("prefers --config over HEEL_CONFIG over $HEEL_HOME/heel.yaml", () => {
    expect(resolveConfigSource({ HEEL_HOME: home })).toEqual({
      home,
      file: join(home, "heel.yaml"),
      explicit: false,
    });
    expect(resolveConfigSource({ HEEL_HOME: home, HEEL_CONFIG: "/etc/heel.yaml" }).file).toBe(
      "/etc/heel.yaml",
    );
    expect(
      resolveConfigSource({ HEEL_HOME: home, HEEL_CONFIG: "/etc/heel.yaml" }, "/opt/heel.yaml")
        .file,
    ).toBe("/opt/heel.yaml");
  });
});

describe("--config never moves heel's home (#385)", () => {
  function elsewhere(): string {
    const file = join(tempDir("heel-other-"), "heel.yaml");
    writeFileSync(file, "");
    return file;
  }

  it("refuses a --config outside the default home, so an install never starts on a new database or key", () => {
    const file = elsewhere();
    const result = loadConfig(resolveConfigSource({}, file, () => home));
    expect(result).toMatchObject({ ok: false, code: "config_home_mismatch" });
    if (!result.ok) {
      expect(result.message).toContain(`isn't in heel's home, ${home}`);
      expect(result.message).toContain(`set HEEL_HOME=${dirname(file)}`);
      expect(result.message).toContain(`set HEEL_CONFIG=${file}`);
    }
    const inside = writeConfig("");
    expect(loaded(loadConfig(resolveConfigSource({}, inside, () => home))).home).toBe(home);
  });

  it("refuses a --config outside HEEL_HOME rather than change the wrong heel", () => {
    const result = loadConfig(resolveConfigSource({ HEEL_HOME: home }, elsewhere()));
    expect(result).toMatchObject({ ok: false, code: "config_home_mismatch" });
  });

  it("takes a --config inside HEEL_HOME, through a symlink too", () => {
    writeConfig("");
    const linked = join(tempDir("heel-link-"), "home");
    symlinkSync(home, linked);
    const config = loaded(
      loadConfig(resolveConfigSource({ HEEL_HOME: linked }, join(home, "heel.yaml"))),
    );
    expect(config.home).toBe(linked);
  });

  it("keeps HEEL_CONFIG in its own folder, as the OCI image sets it, and a --config naming it", () => {
    const etc = tempDir("heel-etc-");
    writeFileSync(join(etc, "heel.yaml"), "");
    const env = { HEEL_HOME: home, HEEL_CONFIG: join(etc, "heel.yaml") };
    expect(loaded(loadConfig(resolveConfigSource(env))).home).toBe(home);
    expect(loaded(loadConfig(resolveConfigSource(env, join(etc, "heel.yaml")))).home).toBe(home);
  });
});

describe("listen addresses", () => {
  it.each([
    ["127.0.0.1:7300", { host: "127.0.0.1", port: 7300 }],
    ["[::1]:80", { host: "::1", port: 80 }],
    ["heel.internal:0", { host: "heel.internal", port: 0 }],
  ])("parses %s", (text, expected) => {
    expect(parseListenAddress(text)).toEqual(expected);
  });

  it.each(["localhost", ":7300", "::1:80", "host:65536", "host:-1", "a b:80"])(
    "rejects %s",
    (text) => {
      expect(parseListenAddress(text)).toBeNull();
    },
  );
});

describe("human plane public URL", () => {
  it("allows https anywhere and http only on localhost", () => {
    expect(humanPlaneUrlProblem(new URL("https://heel.example.com"))).toBeNull();
    expect(humanPlaneUrlProblem(new URL("http://localhost:7301"))).toBeNull();
    expect(humanPlaneUrlProblem(new URL("http://127.0.0.1:7301"))).toBeNull();
    expect(humanPlaneUrlProblem(new URL("http://[::1]:7301"))).toBeNull();
    expect(humanPlaneUrlProblem(new URL("http://heel.example.com"))).toMatch(/https/);
  });
});

describe("public_url follows listen.human (T8)", () => {
  const resolved = (yaml: string) =>
    loaded(loadConfig(resolveConfigSource({ HEEL_HOME: home, HEEL_CONFIG: writeConfig(yaml) })));

  it("is http://localhost on the approval page's port when unset", () => {
    expect(resolved("listen:\n  human: 127.0.0.1:8301\n").publicUrl.href).toBe(
      "http://localhost:8301/",
    );
    expect(resolved("{}\n").publicUrl.href).toBe("http://localhost:7301/");
    expect(resolved("listen:\n  human: 127.0.0.1:8301\n").publicUrlSet).toBe(false);
  });

  it("keeps a public_url that is set, and warns when a loopback one names another port", () => {
    const set = resolved("public_url: http://localhost:7301\nlisten:\n  human: 127.0.0.1:8301\n");
    expect(set.publicUrl.href).toBe("http://localhost:7301/");
    expect(publicUrlPortProblem(set)).toContain("approval page listens on port 8301");
    expect(publicUrlPortProblem(resolved("listen:\n  human: 127.0.0.1:8301\n"))).toBeNull();
    // Behind a proxy or tunnel the ports differ on purpose.
    expect(
      publicUrlPortProblem(
        resolved("public_url: https://heel.example.com\nlisten:\n  human: 127.0.0.1:8301\n"),
      ),
    ).toBeNull();
  });
});
