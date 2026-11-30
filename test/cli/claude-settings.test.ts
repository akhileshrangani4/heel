import { chmodSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  claudeSettingsPath,
  clearHeelRunEnv,
  setHeelRunEnv,
  settingsToken,
} from "../../src/cli/claude-settings.ts";
import { tempDir } from "../helpers/store.ts";

const URL = "http://127.0.0.1:7300";

function read(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

describe("Claude Code's settings for heel run", () => {
  it("lives in ~/.claude/settings.json, or under CLAUDE_CONFIG_DIR; nowhere without either", () => {
    expect(claudeSettingsPath({ HOME: "/Users/me" })).toBe("/Users/me/.claude/settings.json");
    expect(claudeSettingsPath({ HOME: "/Users/me", CLAUDE_CONFIG_DIR: "" })).toBe(
      "/Users/me/.claude/settings.json",
    );
    expect(claudeSettingsPath({ HOME: "/Users/me", CLAUDE_CONFIG_DIR: "/cfg" })).toBe(
      "/cfg/settings.json",
    );
    expect(claudeSettingsPath({})).toBeUndefined();
  });

  it("creates a missing file, and its directory, readable only by its user", () => {
    const path = join(tempDir("heel-claude-"), ".claude", "settings.json");
    expect(setHeelRunEnv(path, { token: "heel_a", url: URL })).toEqual({
      ok: true,
      replaced: false,
    });
    expect(read(path)).toEqual({ env: { HEEL_TOKEN: "heel_a", HEEL_URL: URL } });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(settingsToken(path)).toBe("heel_a");
  });

  it("changes only its two variables, keeping every other setting, their order and the mode", () => {
    const path = join(tempDir("heel-claude-"), "settings.json");
    const before = {
      model: "opus",
      env: { DEBUG: "1", HEEL_URL: "http://old:7300" },
      permissions: { allow: ["Bash(ls)"] },
    };
    writeFileSync(path, JSON.stringify(before));
    chmodSync(path, 0o644);
    setHeelRunEnv(path, { token: "heel_a", url: URL });
    const after = read(path) as Record<string, unknown>;
    expect(after).toEqual({
      model: "opus",
      env: { DEBUG: "1", HEEL_URL: URL, HEEL_TOKEN: "heel_a" },
      permissions: { allow: ["Bash(ls)"] },
    });
    expect(Object.keys(after)).toEqual(["model", "env", "permissions"]);
    expect(readFileSync(path, "utf8")).toMatch(/^\{\n {2}"model": "opus",\n[\s\S]*\}\n$/);
    expect(statSync(path).mode & 0o777).toBe(0o644);
  });

  it("says when it replaced a different token, and not when the token was the same", () => {
    const path = join(tempDir("heel-claude-"), "settings.json");
    writeFileSync(path, JSON.stringify({ env: { HEEL_TOKEN: "heel_other" } }));
    expect(setHeelRunEnv(path, { token: "heel_a", url: URL })).toEqual({
      ok: true,
      replaced: true,
    });
    expect(setHeelRunEnv(path, { token: "heel_a", url: URL })).toEqual({
      ok: true,
      replaced: false,
    });
  });

  it("writes through a linked settings file to the file it points at", () => {
    const dir = tempDir("heel-claude-");
    const real = join(dir, "dotfiles-settings.json");
    const link = join(dir, "settings.json");
    writeFileSync(real, '{"theme":"dark"}');
    symlinkSync(real, link);
    setHeelRunEnv(link, { token: "heel_a", url: URL });
    expect(read(real)).toEqual({ theme: "dark", env: { HEEL_TOKEN: "heel_a", HEEL_URL: URL } });
    expect(statSync(link).isFile()).toBe(true);
    expect(readFileSync(link, "utf8")).toBe(readFileSync(real, "utf8"));
  });

  it("refuses a file it can't read as JSON settings, and leaves it as it was", () => {
    const path = join(tempDir("heel-claude-"), "settings.json");
    for (const text of ["{ not json", "[1, 2]", '{"env": "DEBUG=1"}']) {
      writeFileSync(path, text);
      const set = setHeelRunEnv(path, { token: "heel_a", url: URL });
      expect(set).toMatchObject({ ok: false, code: "invalid_settings" });
      expect(clearHeelRunEnv(path)).toMatchObject({ ok: false, code: "invalid_settings" });
      expect(readFileSync(path, "utf8")).toBe(text);
      expect(settingsToken(path)).toBeNull();
    }
  });

  it("clears both variables, and drops env when nothing else is in it", () => {
    const path = join(tempDir("heel-claude-"), "settings.json");
    writeFileSync(
      path,
      JSON.stringify({ env: { DEBUG: "1", HEEL_TOKEN: "heel_a", HEEL_URL: URL }, model: "x" }),
    );
    expect(clearHeelRunEnv(path)).toEqual({ ok: true });
    expect(read(path)).toEqual({ env: { DEBUG: "1" }, model: "x" });
    setHeelRunEnv(path, { token: "heel_a", url: URL });
    writeFileSync(path, JSON.stringify({ env: { HEEL_TOKEN: "heel_a", HEEL_URL: URL } }));
    clearHeelRunEnv(path);
    expect(read(path)).toEqual({});
    expect(settingsToken(path)).toBeNull();
  });
});
