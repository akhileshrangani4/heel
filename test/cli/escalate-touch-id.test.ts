import { describe, expect, it } from "vitest";
import { TOUCH_ID_LINE, touchIdOff } from "../../src/cli/escalate/touch-id.ts";
import { main } from "../../src/cli/main.ts";
import { FakeHost, personIo } from "./fake-host.ts";

/** heel asks for the password on every admin command; on a Mac, a fingerprint can answer instead. */

const TEMPLATE = `# sudo_local: local config file which survives system update and is included for sudo
# uncomment following line to enable Touch ID for sudo
#auth       sufficient     pam_tid.so
`;
const SUDO =
  "auth       include        sudo_local\nauth       required       pam_opendirectory.so\n";

function mac(sudoLocal: string | null = null): FakeHost {
  const host = new FakeHost();
  host.texts.set("/etc/pam.d/sudo_local.template", TEMPLATE);
  host.texts.set("/etc/pam.d/sudo", SUDO);
  if (sudoLocal !== null) host.texts.set("/etc/pam.d/sudo_local", sudoLocal);
  return host;
}

describe("Touch ID for heel's password prompt", () => {
  it("says how to turn it on, before sudo asks, on a Mac that has the template and doesn't use it", async () => {
    const host = mac();
    const { io, out } = personIo(host);
    await main(["status"], io);
    expect(out.stderr).toBe(
      `Tap Touch ID instead of typing your password, once you run: ${TOUCH_ID_LINE}\n`,
    );
    expect(host.calls).toHaveLength(1);
  });

  it("the line it gives turns on macOS's own template line and nothing else", () => {
    expect(TOUCH_ID_LINE).toBe(
      "sed 's/^#auth/auth/' /etc/pam.d/sudo_local.template | sudo tee /etc/pam.d/sudo_local >/dev/null",
    );
    expect(TEMPLATE.replace(/^#auth/m, "auth")).toMatch(/^auth\s+sufficient\s+pam_tid\.so$/m);
  });

  it("says nothing once it's on, in sudo_local or in sudo itself", () => {
    expect(touchIdOff(mac("auth       sufficient     pam_tid.so\n"))).toBe(false);
    const edited = mac();
    edited.texts.set("/etc/pam.d/sudo", `auth sufficient pam_tid.so\n${SUDO}`);
    expect(touchIdOff(edited)).toBe(false);
    expect(touchIdOff(mac("#auth       sufficient     pam_tid.so\n"))).toBe(true);
  });

  it("says nothing on Linux, or on a Mac too old for the template", () => {
    const linux = mac();
    linux.platform = "linux";
    expect(touchIdOff(linux)).toBe(false);
    expect(touchIdOff(new FakeHost())).toBe(false);
  });

  it("says nothing as root, which sudo asks nothing of", async () => {
    const host = mac();
    host.uid = 0;
    const { io, out } = personIo(host);
    await main(["status"], io);
    expect(out.stderr).toBe("");
  });
});
