import { spawn } from "node:child_process";
import { adminAddress, adminCall } from "../admin/client.ts";
import type { AdminMethod, AdminRequestOf, AdminResults } from "../admin/protocol.ts";
import type { HeelConfig } from "../config/resolve.ts";
import { wantsColor } from "./style.ts";
import { handleKey, INITIAL_STATE, type TuiData, withProposals } from "./tui-state.ts";
import { renderTui } from "./tui-view.ts";

/**
 * `heel tui`: a full-screen view of a running heel from the
 * terminal it runs on. It reads through the admin socket and changes only
 * what a plain admin command can: it pauses an agent (one key, then a
 * confirm). Deciding a request needs a passkey, which a terminal can't
 * give, so Enter opens that request's page in the browser instead.
 *
 * Drawing (`renderTui`, tui-view.ts) and keys (`handleKey`, tui-state.ts)
 * are pure so tests can check them without a terminal; `runTui` is the loop
 * around them.
 */

async function call<M extends AdminMethod>(
  config: HeelConfig,
  request: AdminRequestOf<M>,
): Promise<AdminResults[M]> {
  const response = await adminCall(adminAddress(config), request);
  if (!response.ok) throw new Error(response.error.message);
  return response.result;
}

/** One refresh: everything the screen shows, newest activity first. */
async function load(config: HeelConfig, previous: TuiData): Promise<TuiData> {
  try {
    const [ping, approvals, proposals, activity, agents, accounts, pauses] = await Promise.all([
      call(config, { method: "ping" }),
      call(config, { method: "approvals.list" }),
      call(config, { method: "proposals.list" }),
      call(config, { method: "activity.list", params: { limit: 200 } }),
      call(config, { method: "agent.list" }),
      call(config, { method: "account.list" }),
      call(config, { method: "pause.list" }),
    ]);
    return {
      version: ping.version,
      url: previous.url,
      approvals: withProposals(approvals, proposals),
      activity,
      agents,
      accounts,
      pauses,
      error: null,
    };
  } catch (error) {
    return {
      ...previous,
      error: `Can't reach heel at ${config.adminSocketPath}: ${(error as Error).message}. Retrying.`,
    };
  }
}

/** The command that opens a URL in the default browser on this platform. */
function opener(url: string): [string, string[]] {
  if (process.platform === "darwin") return ["open", [url]];
  if (process.platform === "win32") return ["cmd", ["/c", "start", "", url]];
  return ["xdg-open", [url]];
}

function openInBrowser(url: string): void {
  const [command, args] = opener(url);
  try {
    spawn(command, args, { detached: true, stdio: "ignore" })
      .on("error", () => {})
      .unref();
  } catch {
    // The URL is on screen; over SSH there may be no browser to open.
  }
}

const EMPTY: TuiData = {
  version: null,
  url: null,
  approvals: [],
  activity: [],
  agents: [],
  accounts: [],
  pauses: [],
  error: null,
};

/** The loop: alternate screen, a refresh every two seconds, keys from stdin. */
export async function runTui(config: HeelConfig): Promise<number> {
  const { stdin, stdout } = process;
  const color = wantsColor(stdout.isTTY, process.env);
  let data = await load(config, { ...EMPTY, url: config.publicUrl.origin });
  let state = INITIAL_STATE;
  const paint = () => {
    stdout.write(
      `\u001b[H\u001b[2J${renderTui(data, state, { columns: stdout.columns ?? 100, rows: stdout.rows ?? 30 }, new Date(), color)}`,
    );
  };
  const { emitKeypressEvents } = await import("node:readline");
  emitKeypressEvents(stdin);
  stdin.setRawMode(true);
  stdout.write("\u001b[?1049h\u001b[?25l");
  paint();
  return new Promise<number>((resolve) => {
    const timer = setInterval(async () => {
      data = await load(config, data);
      paint();
    }, 2000);
    const done = () => {
      clearInterval(timer);
      stdin.setRawMode(false);
      stdin.off("keypress", onKey);
      stdin.pause();
      stdout.off("resize", paint);
      stdout.write("\u001b[?25h\u001b[?1049l");
      resolve(0);
    };
    const onKey = async (
      text: string | undefined,
      key: { name?: string; ctrl?: boolean } | undefined,
    ) => {
      if (key?.ctrl === true && key.name === "c") return done();
      const name = key?.name ?? text ?? "";
      const result = handleKey(state, name, data);
      state = result.state;
      if (result.effect?.kind === "quit") return done();
      if (result.effect?.kind === "open") openInBrowser(result.effect.url);
      if (result.effect?.kind === "pause") {
        try {
          await call(config, {
            method: "pause",
            params: { scope: "agent", name: result.effect.agent },
          });
          state = {
            ...state,
            message: `Paused ${result.effect.agent}. Resume it in the web app.`,
          };
        } catch (error) {
          state = { ...state, message: `Couldn't pause: ${(error as Error).message}` };
        }
        data = await load(config, data);
      }
      paint();
    };
    stdin.on("keypress", onKey);
    stdout.on("resize", paint);
  });
}
