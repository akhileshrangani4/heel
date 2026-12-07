import type { WindowsRoots } from "../install/windows/layout.ts";

/**
 * What heel's own `heel` needs from Windows to reach the heel `heel install`
 * set up there (ADR 0014, 0016). Only the heel binary passes one
 * (`Host.windows`); without it nothing elevates, so no test can.
 */
export interface WindowsHost {
  /** Running elevated: a High or System integrity level. */
  elevated(): boolean;
  /** Program Files and ProgramData, from the registry; null when they can't be read. */
  roots(): Promise<WindowsRoots | null>;
  /** Each path's security descriptor as SDDL, in order; null for one that can't be read. */
  sddl(paths: readonly string[]): Promise<(string | null)[]>;
  /**
   * Runs `file` with `args` elevated, through Windows' prompt, in a window of
   * its own, and waits for it: its exit code, or null when Windows didn't
   * elevate it (the prompt was turned down).
   */
  elevate(file: string, args: readonly string[], cwd: string): Promise<number | null>;
  /** `sc.exe <action> heel`, from this terminal. */
  service(action: "start" | "stop"): Promise<{ code: number; output: string }>;
  /** Waits for Enter, where there's a terminal to press it in. */
  pause(): Promise<void>;
}
