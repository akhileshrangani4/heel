import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach } from "vitest";
import { YamlValidationError } from "../../src/config/yaml.ts";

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

export function validationIssues(run: () => unknown): YamlValidationError["issues"] {
  try {
    run();
  } catch (error) {
    if (error instanceof YamlValidationError) return error.issues;
    throw error;
  }
  throw new Error("expected a YamlValidationError");
}
