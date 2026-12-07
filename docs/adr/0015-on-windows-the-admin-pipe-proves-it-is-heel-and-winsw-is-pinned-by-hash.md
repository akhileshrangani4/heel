# On Windows, the admin pipe proves it is heel before a command says anything, and WinSW is pinned by its hash

2026-12-06, settled in the PR that adds it. Part of [#433](https://github.com/akhileshrangani4/heel/issues/433). Replaces two parts of [0014](0014-on-windows-heel-runs-as-a-virtual-service-account.md): that the pipe's default DACL is enough, and that WinSW is signed.

Before writing the Windows install, a throwaway CI job on `windows-2025` checked 0014's claims. It ran a Node server under WinSW as `NT SERVICE\heel-spike` with the data folder's ACL set as 0014 says, then probed it as a new standard user:

| Check | Result |
| --- | --- |
| The service runs as its virtual account | Yes: `whoami` is `nt service\heel-spike` |
| A standard user lists the data folder or reads `master.key` | Refused (EPERM) |
| A standard user opens the pipe to write, or connects with `net.connect` | Refused (EPERM) |
| A standard user opens the pipe read-only | **Allowed** |
| A standard user makes a second pipe of the same name while heel runs | Refused (EADDRINUSE) |
| A standard user makes the pipe first, while heel is stopped | **Allowed**: heel then fails to bind (EADDRINUSE), and an admin's client connects to the standard user's pipe |
| WinSW 2.12.0 and 2.14.2 carry an Authenticode signature | **No**, neither |

So the account, the folder and the running pipe hold, but two things in 0014 don't:

**A pipe name can be taken before heel starts.** On macOS and Linux the admin socket sits in a folder only heel's user can write, so no one else can put a socket there. Windows pipe names are one namespace anyone can create in. An agent that creates `\\.\pipe\heel-admin` while heel is stopped would get every admin command sent to it, including the credentials `heel connect` passes. heel failing to bind is fail-closed for heel, but the client doesn't know.

So on Windows, the client checks it is talking to heel before it sends a command:

- `heel install` writes `admin-pipe.key`, 32 random bytes, in `%ProgramData%\heel`, readable only by SYSTEM, Administrators and `NT SERVICE\heel`.
- The client sends a random 32-byte challenge first. heel answers with HMAC-SHA256 of it under the key; the client checks the answer in constant time and refuses, sending nothing more, if it is wrong or late. heel then sends its own challenge, and the client answers the same way, so heel too knows it is talking to someone who can read the key.
- Only then does the command go over the pipe. A process that can't read the key, which is every process not elevated, can neither pass as heel nor as an admin.
- A read-only open of the pipe gets nothing: heel never writes first, and a client that sends no valid answer is dropped.

The Windows CI job repeats the squatting check against the real install: with heel stopped, a standard user takes the pipe name, and an elevated `heel status` must refuse without sending a command.

**WinSW is not signed.** heel pins WinSW 2.14.2 by the SHA-256 in heel's source, one per architecture (`WinSW-x64.exe`, `WinSW-arm64.exe`), and checks the download against both the pinned hash and the digest GitHub reports for the asset, as `heel install` does for cloudflared. A changed release asset fails the install; moving to a new WinSW is a change to heel's source, reviewed like any other.

Turned down:

- **A random pipe name, kept in the data folder.** A standard user can list pipe names while heel runs, and claim the old name once heel stops; the client, reading the file, would connect to it.
- **Checking the pipe server's process with `GetNamedPipeServerProcessId`.** Node has no binding for it; a native addon is a build heel doesn't have.
- **Loopback TCP instead of a pipe.** A port can be taken first in the same way, and any local process can connect to it.
- **WinSW 3.** Still alpha, with no arm64 build.
