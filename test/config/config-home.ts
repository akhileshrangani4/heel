import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach } from "vitest";
import type { loadConfig } from "../../src/config/load.ts";
import type { HeelConfig } from "../../src/config/resolve.ts";
import type { YamlIssue } from "../../src/config/yaml.ts";

/** This test's HEEL_HOME: a fresh directory, set by the hooks useConfigHome registers. */
export let home: string;

/** Gives each test in the calling file its own empty `home`, removed after the test. */
export function useConfigHome(): void {
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "heel-config-"));
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });
}

export function writeConfig(text: string): string {
  const file = join(home, "heel.yaml");
  writeFileSync(file, text);
  return file;
}

export function validationIssues(load: () => ReturnType<typeof loadConfig>): readonly YamlIssue[] {
  const loaded = load();
  if (!loaded.ok && loaded.code === "invalid_yaml") return loaded.issues;
  throw new Error("expected invalid YAML");
}

/** The config a load gave; a load that failed fails the test with its message. */
export function loaded(result: ReturnType<typeof loadConfig>): HeelConfig {
  if (!result.ok) throw new Error(result.message);
  return result.config;
}
