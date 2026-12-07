// Run by test/e2e/windows/install.ps1 as a standard user: what can an agent
// running as a person, not an Administrator, get at in heel's install?
// Writes one JSON line per check to the file named by its second argument.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";

const [home, out] = process.argv.slice(2);
const results = {};

function attempt(name, fn) {
  try {
    fn();
    results[name] = "allowed";
  } catch (error) {
    results[name] = String(error.code ?? error);
  }
}

attempt("list data", () => readdirSync(home));
attempt("read master.key", () => readFileSync(`${home}\\master.key`));
attempt("read admin-pipe.key", () => readFileSync(`${home}\\admin-pipe.key`));
attempt("read heel.db", () => readFileSync(`${home}\\heel.db`));

const pipe = `\\\\.\\pipe\\heel-${createHash("sha256").update(home.toLowerCase()).digest("hex").slice(0, 16)}`;
// Opening the pipe is allowed (ADR 0015); without the key, heel must send nothing back.
const socket = connect(pipe);
let heard = 0;
socket.on("data", (chunk) => {
  heard += chunk.length;
});
socket.on("error", (error) => {
  results["pipe"] = String(error.code);
});
socket.on("connect", () => {
  socket.write(Buffer.alloc(32, 7));
  socket.write(Buffer.alloc(32, 9));
  socket.write('{"command":"status"}\n');
});
setTimeout(() => {
  results["pipe"] ??= `heard ${heard} bytes`;
  if (heard > 32 + 32) results["pipe"] = `heel answered: ${heard} bytes`;
  socket.destroy();
  writeFileSync(out, `${JSON.stringify(results)}\n`);
}, 3000);
