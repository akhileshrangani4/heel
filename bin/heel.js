#!/usr/bin/env node
// From a checkout or the OCI image, Node runs heel's TypeScript source
// directly by stripping types. The npm package ships it compiled to dist,
// because Node won't strip types inside node_modules.
import { existsSync } from "node:fs";

const source = new URL("../src/cli/main.ts", import.meta.url);
// Under code mode's locked-down helper, checking a path heel may not read throws instead of
// answering false; it is only ever refused where there's no source to read.
function entryPoint() {
  try {
    if (existsSync(source)) return source;
  } catch {
    // Refused: there is no source here.
  }
  return new URL("../dist/cli/main.js", import.meta.url);
}
const {
  main,
  runProgram,
  checkKeyOnline,
  askKeyInTerminal,
  claudeSettingsPath,
  wantsColor,
  realInstallSystem,
} = await import(entryPoint().href);

function settingsFile(path) {
  if (path === undefined) return {};
  return { claudeSettings: path };
}

process.exitCode = await main(process.argv.slice(2), {
  env: process.env,
  color: wantsColor(process.stdout.isTTY, process.env),
  stdin: process.stdin,
  stdout: process.stdout,
  stderr: process.stderr,
  exec: runProgram,
  checkKey: checkKeyOnline,
  // Only `sudo heel install` uses it: the real machine, which no test gets.
  install: realInstallSystem(process.env),
  ...settingsFile(claudeSettingsPath(process.env)),
  // A key typed or pasted into a terminal is asked for without echo; a pipe is read as is.
  ...(process.stdin.isTTY === true && { askSecret: askKeyInTerminal }),
});
