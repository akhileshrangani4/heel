import type { CallRecord } from "./call-record.ts";
import { parkScript } from "./parking.ts";
import type { RunScriptInput } from "./run.ts";
import type { Step } from "./worker.ts";

/** The script runScript is parking, as far as it has got. `calls` is the run's own, not a copy. */
export interface ParkingRun {
  input: RunScriptInput;
  scriptId: string;
  code: string;
  calls: readonly CallRecord[];
}

type CallStep = Extract<Step, { kind: "call" }>;

/** Saves the script suspended at an asking call: `{ resume }`, or `{ notParked }` saying why not. */
export async function parkAt(
  run: ParkingRun,
  at: CallStep,
  approvalId: string,
): Promise<{ resume: string } | { notParked: string } | Record<string, never>> {
  const parking = run.input.parking;
  if (parking === undefined) return {};
  // Whatever goes wrong here, the agent still gets its pending answer and approval id.
  try {
    return await saveParked(run, parking, at, approvalId);
  } catch (error) {
    return { notParked: `the script couldn't be saved: ${messageOf(error)}` };
  }
}

async function saveParked(
  run: ParkingRun,
  parking: NonNullable<RunScriptInput["parking"]>,
  at: CallStep,
  approvalId: string,
): Promise<{ resume: string } | { notParked: string }> {
  const saved = await at.park();
  if (saved.kind === "failed") return { notParked: saved.error };
  if (saved.kind !== "parked") return { notParked: "the script couldn't be saved" };
  const { input } = run;
  const row = parkScript(
    parking.db,
    parking.sealer,
    {
      orgId: input.agent.orgId,
      agentId: input.agent.agentId,
      approvalId,
      runId: input.runId,
      reason: input.reason,
      scriptId: run.scriptId,
      code: run.code,
      calls: [...(input.resume?.calls.slice(0, -1) ?? []), ...run.calls],
      modules: input.modules,
      snapshot: saved.snapshot,
    },
    parking.now(),
  );
  if (row.ok) return { resume: row.id };
  return { notParked: row.message };
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
