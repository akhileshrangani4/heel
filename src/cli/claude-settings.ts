import {
  chmodSync,
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { hasErrnoCode } from "../util/errno.ts";
import type { Failure } from "../util/result.ts";

/**
 * `heel run`'s two variables in Claude Code's user settings
 * (`~/.claude/settings.json`, its `env`), which Claude Code applies to every
 * command it runs. `heel agent add|rotate --client claude-code` writes them
 * beside heel's MCP entry, so both hold the same agent's token, or the
 * settings hold none. User settings only: heel adds itself at user scope, and
 * a project's settings sit in the work root heel run mounts into its sandbox,
 * where a token would also be one `git add` from being committed.
 */

/** The variables heel writes there, and the only ones it touches. */
export const HEEL_RUN_ENV = ["HEEL_TOKEN", "HEEL_URL"] as const;

/**
 * Pure: where Claude Code keeps its user settings; `CLAUDE_CONFIG_DIR` moves
 * them. Undefined without either that or `HOME` (code mode's helper runs
 * heel's binary with an empty environment), and heel then leaves them alone.
 */
export function claudeSettingsPath(
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const dir = env["CLAUDE_CONFIG_DIR"];
  if (dir !== undefined && dir !== "") return join(dir, "settings.json");
  const home = env["HOME"];
  if (home === undefined || home === "") return undefined;
  return join(home, ".claude", "settings.json");
}

type SettingsFailure = Failure<"unreadable" | "invalid_settings" | "unwritable">;

interface Loaded {
  ok: true;
  /** The real file (a link resolved), where the new copy is written beside. */
  file: string;
  settings: Record<string, unknown>;
  env: Record<string, unknown>;
  /** The file's permission bits, or null when it doesn't exist yet. */
  mode: number | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A missing file reads as empty settings; anything heel can't read as a JSON object is refused. */
function load(path: string): Loaded | SettingsFailure {
  let file = path;
  let text: string | null = null;
  let mode: number | null = null;
  try {
    file = realpathSync(path);
    mode = statSync(file).mode & 0o777;
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (!hasErrnoCode(error, "ENOENT")) {
      return { ok: false, code: "unreadable", message: `can't read ${path}` };
    }
  }
  if (text === null || text.trim() === "") return { ok: true, file, settings: {}, env: {}, mode };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, code: "invalid_settings", message: `${path} isn't valid JSON` };
  }
  if (!isRecord(parsed)) {
    return { ok: false, code: "invalid_settings", message: `${path} isn't a JSON object` };
  }
  const env = parsed["env"] ?? {};
  if (!isRecord(env)) {
    return { ok: false, code: "invalid_settings", message: `"env" in ${path} isn't an object` };
  }
  return { ok: true, file, settings: parsed, env, mode };
}

/**
 * Writes the settings to a new file beside the real one, then renames it over,
 * so Claude Code never reads half a file. Keeps the file's mode; a new file is 0600.
 */
function save(loaded: Loaded, env: Record<string, unknown>): { ok: true } | SettingsFailure {
  const settings: Record<string, unknown> = { ...loaded.settings, env };
  if (Object.keys(env).length === 0) delete settings["env"];
  const mode = loaded.mode ?? 0o600;
  const temp = join(dirname(loaded.file), `.${basename(loaded.file)}.heel-${process.pid}`);
  try {
    mkdirSync(dirname(loaded.file), { recursive: true, mode: 0o700 });
    const fd = openSync(temp, "wx", mode);
    try {
      writeSync(fd, `${JSON.stringify(settings, null, 2)}\n`);
    } finally {
      closeSync(fd);
    }
    // The process umask may have narrowed the mode `openSync` was given.
    chmodSync(temp, mode);
    renameSync(temp, loaded.file);
  } catch {
    rmSync(temp, { force: true });
    return { ok: false, code: "unwritable", message: `can't write ${loaded.file}` };
  }
  return { ok: true };
}

/** The `HEEL_TOKEN` the settings hold, or null when there's none (or no readable file). */
export function settingsToken(path: string): string | null {
  const loaded = load(path);
  if (!loaded.ok) return null;
  const token = loaded.env["HEEL_TOKEN"];
  if (typeof token === "string" && token !== "") return token;
  return null;
}

/**
 * Sets `HEEL_TOKEN` and `HEEL_URL`, leaving every other setting as it was.
 * `replaced` is true when a different token was there before: another
 * agent's, or an old one.
 */
export function setHeelRunEnv(
  path: string,
  values: { token: string; url: string },
): { ok: true; replaced: boolean } | SettingsFailure {
  const loaded = load(path);
  if (!loaded.ok) return loaded;
  const before = loaded.env["HEEL_TOKEN"];
  const replaced = typeof before === "string" && before !== "" && before !== values.token;
  const saved = save(loaded, { ...loaded.env, HEEL_TOKEN: values.token, HEEL_URL: values.url });
  if (!saved.ok) return saved;
  return { ok: true, replaced };
}

/** Removes `HEEL_TOKEN` and `HEEL_URL`, and `env` itself when nothing else is in it. */
export function clearHeelRunEnv(path: string): { ok: true } | SettingsFailure {
  const loaded = load(path);
  if (!loaded.ok) return loaded;
  const env = { ...loaded.env };
  for (const name of HEEL_RUN_ENV) delete env[name];
  return save(loaded, env);
}
