import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { hasErrnoCode } from "../util/errno.ts";
import type { Failure } from "../util/result.ts";
import { type HeelConfig, resolveConfig, SERVER_HOME } from "./resolve.ts";
import { HeelConfigFileSchema } from "./schema.ts";
import { type InvalidYaml, parseYamlStrict } from "./yaml.ts";

/**
 * Where heel lives when HEEL_HOME isn't set: a server install's
 * /var/lib/heel when that exists, else `~/.heel`, where `heel init` puts a
 * personal one. Every command picks the same place, so `heel serve` and a
 * `heel connect` in another terminal find each other without an export.
 */
export function defaultHeelHome(
  exists: (path: string) => boolean = existsSync,
  userHome: string = homedir(),
): string {
  if (exists(SERVER_HOME)) return SERVER_HOME;
  return join(userHome, ".heel");
}

/** Where the config comes from; `explicit` means a person named the file. */
export interface ConfigSource {
  home: string;
  file: string;
  explicit: boolean;
  /** Why this config can't be used: `--config` names a file outside heel's home. */
  conflict?: string;
}

/**
 * Picks $HEEL_HOME and the config file. A `--config` flag beats
 * HEEL_CONFIG, which beats `$HEEL_HOME/heel.yaml`. Without HEEL_HOME, the
 * home is `fallbackHome` (`defaultHeelHome()` unless a test passes one).
 *
 * `--config` never moves the home, which holds the database, master key and
 * admin socket: a file outside it gives a `conflict`, and loading fails,
 * rather than reach another heel or start a fresh one beside the file.
 * HEEL_CONFIG may sit outside the home, as the OCI image sets it.
 */
export function resolveConfigSource(
  env: Readonly<Record<string, string | undefined>>,
  configFlag?: string,
  fallbackHome: () => string = defaultHeelHome,
): ConfigSource {
  const home = resolve(env["HEEL_HOME"] ?? fallbackHome());
  const named = env["HEEL_CONFIG"];
  if (configFlag) {
    const file = resolve(configFlag);
    if (belongsToHome(file, home, named)) return { home, file, explicit: true };
    const dir = dirname(file);
    return {
      home,
      file,
      explicit: true,
      conflict: `--config ${file} isn't in heel's home, ${home}, which holds its database and master key. To reach the heel in ${dir}, set HEEL_HOME=${dir}. To run the heel in ${home} with this file, set HEEL_CONFIG=${file} instead of --config.`,
    };
  }
  if (named) return { home, file: resolve(named), explicit: true };
  return { home, file: join(home, "heel.yaml"), explicit: false };
}

function belongsToHome(file: string, home: string, envConfig: string | undefined): boolean {
  if (realPath(dirname(file)) === realPath(home)) return true;
  return (
    envConfig !== undefined && envConfig !== "" && realPath(file) === realPath(resolve(envConfig))
  );
}

/** A path with its symlinks followed (macOS's /tmp is /private/tmp); as given when it isn't there. */
function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * Reads and validates heel.yaml. A missing default file means "all
 * defaults"; a missing file someone named is a failure, because silently
 * running on defaults would ignore the config they meant to apply. A file
 * that is there but can't be read throws the file system's error.
 */
export function loadConfig(
  source: ConfigSource,
):
  | { ok: true; config: HeelConfig }
  | InvalidYaml
  | Failure<"config_not_found" | "config_home_mismatch"> {
  if (source.conflict !== undefined) {
    return { ok: false, code: "config_home_mismatch", message: source.conflict };
  }
  let text: string;
  try {
    text = readFileSync(source.file, "utf8");
  } catch (error) {
    if (!hasErrnoCode(error, "ENOENT")) throw error;
    if (source.explicit) {
      return {
        ok: false,
        code: "config_not_found",
        message: `config file not found: ${source.file}`,
      };
    }
    return { ok: true, config: resolveConfig(HeelConfigFileSchema.parse({}), source.home, null) };
  }
  const file = parseYamlStrict(text, source.file, HeelConfigFileSchema);
  if (!file.ok) return file;
  return { ok: true, config: resolveConfig(file.data, source.home, source.file) };
}
