// Run by test/e2e/windows/install.ps1 as a standard user while heel is
// stopped: takes heel's pipe name, as anyone can (ADR 0015), and records
// what an elevated heel client sends it. Without heel's key it can't answer
// the client's challenge, so the client must send no command.
import { createHash } from "node:crypto";
import { appendFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";

const [home, out] = process.argv.slice(2);
const pipe = `\\\\.\\pipe\\heel-${createHash("sha256").update(home.toLowerCase()).digest("hex").slice(0, 16)}`;
writeFileSync(out, "");
const server = createServer((socket) => {
  socket.on("data", (chunk) => appendFileSync(out, `got ${chunk.length} bytes\n`));
  // A made-up answer to the challenge, then a challenge of its own.
  socket.write(Buffer.alloc(64, 1));
});
server.listen(pipe, () => appendFileSync(out, "listening\n"));
server.on("error", (error) => appendFileSync(out, `error ${error.code}\n`));
setTimeout(() => process.exit(0), 60_000);
