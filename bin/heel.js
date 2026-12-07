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
  askYesInTerminal,
  claudeSettingsPath,
  wantsColor,
  realInstallSystem,
  realWindowsSystem,
  realHost,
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
  install: realInstallSystem(),
  ...(process.platform === "win32" && { windowsInstall: realWindowsSystem() }),
  host: realHost(process.env),
  ...settingsFile(claudeSettingsPath(process.env)),
  // Only a terminal is asked: a key without echo, or a yes or no question. A pipe is read as is.
  ...(process.stdin.isTTY === true && {
    askSecret: askKeyInTerminal,
    askYes: (question) => askYesInTerminal(question, wantsColor(process.stderr.isTTY, process.env)),
  }),
});
