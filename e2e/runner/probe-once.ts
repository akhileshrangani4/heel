/**
 * Runs the boot probe once and prints its verdict as one JSON line. The probe
 * e2e test runs this inside a user namespace whose nesting limit is zero, to
 * see the probe on a host where user namespaces are unavailable.
 */
import { probeSandbox, type SandboxProbe } from "../../src/runner/index.ts";

/** The probe's verdict, without the host it found. */
function verdict(probe: SandboxProbe) {
  if (probe.ok) return { ok: true };
  return { ok: false, reason: probe.reason, detail: probe.detail };
}

process.stdout.write(`${JSON.stringify(verdict(await probeSandbox()))}\n`);
