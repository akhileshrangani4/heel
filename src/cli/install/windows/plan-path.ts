import type { WinStep } from "./actions.ts";
import { winRun } from "./actions.ts";
import { binDir, sys32, type WindowsLayout } from "./layout.ts";
import type { WindowsState } from "./probe.ts";

/**
 * Adds heel's bin folder to the machine's PATH, which comes before each
 * person's own, kept as an expandable string so `%SystemRoot%` and the
 * like stay as they were, then tells open programs the environment
 * changed, so new terminals see it without signing out.
 */
const ADD_TO_PATH = [
  "$key = 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'",
  "$path = (Get-Item -LiteralPath $key).GetValue('Path', '', 'DoNotExpandEnvironmentNames')",
  "if (($path -split ';') -notcontains $env:HEEL_BIN) {",
  "  Set-ItemProperty -LiteralPath $key -Name Path -Type ExpandString -Value ($path.TrimEnd(';') + ';' + $env:HEEL_BIN)",
  "}",
  "Add-Type -Namespace Heel -Name Env -MemberDefinition '[DllImport(\"user32.dll\", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint msg, UIntPtr wParam, string lParam, uint flags, uint timeout, out UIntPtr result);'",
  "$result = [UIntPtr]::Zero",
  "[void][Heel.Env]::SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$result)",
].join("\n");

export function pathSteps(state: WindowsState, layout: WindowsLayout, found: string[]): WinStep[] {
  if (state.onPath) {
    found.push(`${binDir(layout)} on the PATH`);
    return [];
  }
  const ps = sys32(layout, "WindowsPowerShell\\v1.0\\powershell.exe");
  return [
    {
      id: "path",
      title: `Put heel on the PATH for new terminals: ${binDir(layout)}`,
      actions: [
        winRun(ps, ["-NoProfile", "-NonInteractive", "-Command", ADD_TO_PATH], {
          env: { HEEL_BIN: binDir(layout) },
        }),
      ],
    },
  ];
}
