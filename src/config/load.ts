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
  /** Why this config can't be used: `--config` names a file outside an explicit HEEL_HOME. */
  conflict?: string;
}

/**
 * Picks $HEEL_HOME and the config file. A `--config` flag beats
 * HEEL_CONFIG, which beats `$HEEL_HOME/heel.yaml`. Without HEEL_HOME, the
 * home is `fallbackHome` (`defaultHeelHome()` unless a test passes one).
 *
 * `--config` also decides which heel a command reaches: without HEEL_HOME,
 * the home (and so the admin socket and database) is the config file's
 * folder. With a HEEL_HOME the file isn't in, the source carries a
 * `conflict` and loading it fails, rather than quietly changing another
 * heel. HEEL_CONFIG keeps its own folder, as the OCI image sets it.
 */
export function resolveConfigSource(
  env: Readonly<Record<string, string | undefined>>,
  configFlag?: string,
  fallbackHome: () => string = defaultHeelHome,
): ConfigSource {
  const envHome = env["HEEL_HOME"];
  const named = env["HEEL_CONFIG"];
  if (configFlag !== undefined && configFlag !== "") {
    const file = resolve(configFlag);
    if (envHome === undefined || envHome === "") {
      return { home: dirname(file), file, explicit: true };
    }
    const home = resolve(envHome);
    if (agrees(file, home, named)) return { home, file, explicit: true };
    return {
      home,
      file,
      explicit: true,
      conflict: `--config ${file} is not in HEEL_HOME (${home}), so it's unclear which heel to use. Unset HEEL_HOME, or set it to ${dirname(file)}.`,
    };
  }
  const home = resolve(envHome ?? fallbackHome());
  if (named) return { home, file: resolve(named), explicit: true };
  return { home, file: join(home, "heel.yaml"), explicit: false };
}

/** Whether a `--config` file belongs to this HEEL_HOME: in its folder, or the HEEL_CONFIG it already uses. */
function agrees(file: string, home: string, envConfig: string | undefined): boolean {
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
