# Run heel on a server

How to install, run and upgrade heel, and how to run one heel on a server for every computer you use.

heel is one process. Agents reach it on port 7300 (MCP, the HTTP proxy, `heel run`); you reach the approval page on port 7301. You need Node 26.13 or later, or Docker. `heel run` and local MCP servers also need Linux with bubblewrap, or macOS ([security](security.md)); elsewhere heel turns them off and everything else works.

## Choose where heel runs

heel only controls an agent that has to go through it. An agent that can read heel's folder can read the master key and edit the rules, so run heel where your agents can't reach its files.

| Where | Agents on the same machine | Good for |
| --- | --- | --- |
| **Another machine** (a VPS, a Mac mini). Recommended | See only the ports you share | Daily use: [one heel for every machine](#one-heel-for-every-machine) |
| **Its own OS user, or Docker** | Can't read its files without `sudo` or `docker` | Daily use on one machine: [`sudo heel install`](#run-heel-as-its-own-user) |
| **Your own user** (`~/.heel`) | Can read and change everything | Trying heel out ([with npm](#with-npm)) |

heel warns at startup when its files are in your home folder or a port is open beyond this machine.

## Run heel as its own user

On a Mac, Linux or Windows machine you use every day, run heel as a user of its own. Your agents run as you, so they can't read its master key, change its rules or replace the Node it runs. You need an administrator account for `sudo`.

1. Install heel:
   ```sh
   npm install -g useheel
   ```
2. Set it up as its own user:
   ```sh
   sudo heel install
   ```
   If `sudo` can't find `heel` (with nvm, for example), run `heel install` without `sudo`: it prints the exact line to run. To approve from your phone on your own domain, add `--approve-from cloudflare --hostname heel.example.com`. heel install downloads `cloudflared` and, if you haven't signed it in before, runs its sign-in: open the link it prints and pick your domain.

   It also puts heel on your PATH as `/usr/local/bin/heel`, which only root can change and which runs the heel in `/opt/heel`. From then on that's the one heel to type and to upgrade, so remove the one npm installed. heel prints the line, usually `npm rm -g useheel`.
3. Create your passkey:
   ```sh
   heel user enroll owner
   ```
   heel asks for your password, then runs it as heel's user. Open the link it prints.

`heel install` asks before it starts, then says what it did. On a heel that is already installed, it asks nothing and shows only what changed.

```text
✓ Created the _heel group (GID 450)
✓ Created the _heel user (UID 450), hidden from the login window
✓ Made /var/heel, which only _heel can open
✓ Downloaded Node 26 from nodejs.org, checked against its SHA-256
✓ Installed heel 0.2.21 in /opt/heel
✓ Put Node and heel in /opt/heel, root's, so agents can't change what heel runs
✓ Put heel on your PATH: /usr/local/bin/heel, root's, runs heel in /opt/heel
✓ Set heel up in /var/heel (heel init, as _heel)
✓ Wrote /Library/LaunchDaemons/dev.useheel.heel.plist
✓ Started heel, and at every boot (launchd)
✓ heel answers, as _heel

   heel   heel runs as its own user

  ✓ Runs as _heel
  ✓ Your user can't read /var/heel, so neither can your agents
  ! This heel is the one in /Users/you/.nvm/versions/node/v26.14.0/lib/node_modules/useheel. Remove it, so heel runs /usr/local/bin/heel, which only root can change: npm rm -g useheel

  Approve at  http://localhost:7301
```

- **Already running heel in `~/.heel`?** `heel install` stops it, copies it to heel's home, points paths in `heel.yaml` and `cloudflared.yml` at the new place, starts heel and checks it answers. Agents, accounts and passkeys carry over. A symlink in `~/.heel` stops the move, since heel's user would follow it to a file your agents can change. Links in `~/.heel/mcp`, where local MCP servers work, move as they are. Then it asks to delete `~/.heel`, since your agents can still read that copy's master key. `--yes` deletes it without asking. If it isn't deleted, heel says so in bold.
- **Run it again any time.** It finds what's there and only does what's missing. Run with the heel on your PATH, it also moves `/opt/heel` to npm's newest heel ([upgrade](#upgrade-heel-in-optheel)).
- **`/usr/local/bin` must be root's alone,** with every folder above it, since you type your password into the `heel` there. Where it isn't (Homebrew on an Intel Mac makes it yours), or a `heel` that heel install didn't write is already there, heel install changes nothing and says why.
- **With a Cloudflare tunnel,** heel install downloads `cloudflared` from Cloudflare's GitHub releases into `/opt/heel/bin` and checks it against the SHA-256 GitHub lists, so heel never runs a copy from Homebrew or your PATH that your agents could swap. If it can't reach GitHub or the file doesn't match, it installs nothing more and says why. Its sign-in runs as heel's user, so the login lands in heel's home, not yours. If you already ran `cloudflared tunnel login` yourself, heel copies that login instead.
- **On Linux** heel's user is `heel`, its home is `/var/lib/heel`, and systemd starts it (`/etc/systemd/system/heel.service`).
- **On Windows,** run `heel install` from a terminal opened with **Run as administrator**. heel runs as a Windows service with an account of its own, `NT SERVICE\heel`, from `C:\Program Files\heel`, which only Administrators can change. Its data is in `C:\ProgramData\heel`, which only SYSTEM, Administrators and heel's account can open, so agents running as you, without elevation, can't read it. It moves a heel in your profile's `.heel` the same way, and puts `C:\Program Files\heel\bin\heel.cmd` on the machine's PATH, which runs the heel in `C:\Program Files\heel`. From a normal terminal, `heel install` asks Windows to run it as an administrator itself. After that, admin commands (`heel status`, `heel user enroll owner` and the rest) do the same: Windows asks, and the command runs in a window of its own, which stays open until you press Enter. From a terminal opened with Run as administrator they run right there, and `heel start`, `heel stop` and `heel restart` ask the service. Without a terminal, as in an agent's shell, heel asks for nothing and runs nothing. To approve from your phone over Cloudflare, run `heel init --approve-from cloudflare --hostname heel.example.com` once it's installed. Windows asks before elevating, but that prompt isn't a security boundary: use a standard account for daily work, and an admin account only to elevate.
- The approval page stays at `http://localhost:7301`.

### Use heel once it runs as its own user

Type `heel` commands as you always do. Admin commands (`heel status`, `heel connect`, `heel user`, `heel agent`, `heel logs`, `heel stop` and the rest) notice heel runs as its own user and run themselves as that user through `sudo`, so they ask for your password. `heel start` and `heel restart` ask launchd or systemd. `heel run` stays yours, so your agents keep working without a password.

- **Add Claude Code** with `heel agent add claude-code --client claude-code`. heel's user issues the token and hands it back to your own `heel`, which puts it in your Claude Code config. heel's user never writes in your home.
- **Run admin commands in a terminal.** sudo needs one to ask for your password. Without one (an agent's shell, say), heel says so and runs nothing, and plain `heel` only says where heel runs.
- **Every admin command asks for your password.** heel tells sudo to keep no cached login, so a program on the same terminal, such as an agent you started there, can't run anything as root afterwards. To make it a fingerprint instead:
  - **On a Mac** (macOS 14 or later), turn on Touch ID for sudo once. heel shows this line before it asks until you do: `sed 's/^#auth/auth/' /etc/pam.d/sudo_local.template | sudo tee /etc/pam.d/sudo_local >/dev/null`. Inside tmux, Touch ID also needs `pam_reattach`. Over ssh, sudo asks for the password.
  - **On Linux** with a fingerprint reader, turn on fingerprint for sudo the way your distribution does it: `sudo pam-auth-update` (Ubuntu, Debian) or `sudo authselect enable-feature with-fingerprint` (Fedora). On a server you reach over ssh, there's no fingerprint to ask for, and sudo asks for your password.
  - To look around without a prompt per command, use the web page, which takes your passkey, or keep `heel tui` open: it asks once for the whole session.
- **Files you name** (`heel rules test cases.yaml`, `--openapi api.json`) are read from the folder you're in, by heel's user. Your home folder is usually closed to other users, so heel says so before asking for the password; put the file where other users can read it.
- **Each admin command asks for your password.** heel leaves sudo no cached login that anything else on your terminal could use.
- **An npm heel earlier on your PATH** than `/usr/local/bin/heel` says which heel it is, and how to remove it, each time you run an admin command with it. `heel run` and `heel --version` stay quiet, so agents never see it.
- heel only runs root's own Node and heel in `/opt/heel` as its user. If anything there isn't root's alone, it refuses and says to run `sudo heel install` again.
- `HEEL_HOME=/path heel …` reaches a different heel, as you, without `sudo`.

## With npm

To try heel out, or to work on it, as your own user. Your agents run as you too, so they can read its master key and change its rules: for daily use, [run it as its own user](#run-heel-as-its-own-user).

1. Install heel:
   ```sh
   npm install -g useheel
   ```
2. Set it up in `~/.heel` (master key, `heel.yaml`, starter rules; existing files are kept):
   ```sh
   heel init
   ```
3. Start it in the background. heel won't run as your own account unless you say so with `--as-me`:
   ```sh
   heel start --as-me
   ```

Without `--as-me`, `heel start`, `heel restart` and `heel serve` refuse and point to `sudo heel install`. heel's own user, root, system accounts and the Docker image need no flag. `sudo heel install` moves a heel in `~/.heel` whenever you're ready. On Windows, `heel install` sets heel up with an account of its own; [see below](#run-heel-as-its-own-user).

Back up `master.key` off the machine: without it, stored credentials can't be read. `heel logs -f` follows the log, `heel stop` stops heel, and `heel serve --as-me` runs it in the terminal instead. heel doesn't start again after a reboot on its own; run `heel start --as-me`.

## With Docker

1. Create the master key in heel's volume:
   ```sh
   docker run --rm -v heel-data:/var/lib/heel ghcr.io/akhileshrangani4/heel vault init
   ```
2. Start heel:
   ```sh
   docker run -d --name heel \
     -p 127.0.0.1:7300:7300 -p 127.0.0.1:7301:7301 \
     -v heel-data:/var/lib/heel \
     ghcr.io/akhileshrangani4/heel
   ```
3. Back up the key:
   ```sh
   docker cp heel:/var/lib/heel/master.key ./heel-master.key && chmod 600 heel-master.key
   ```
4. Run `heel` commands inside the container:
   ```sh
   docker exec heel heel user enroll owner
   ```

- **Keep `127.0.0.1:` in `-p`.** A bare `-p 7300:7300` opens heel to your network.
- **Never pass the key with `-e HEEL_MASTER_KEY=…`.** It shows in `ps` and `docker inspect`.
- **For `heel run` and code mode,** add `--security-opt seccomp=unconfined --security-opt systempaths=unconfined` (and `apparmor=unconfined` with AppArmor). `docker logs heel` names anything missing.
- **Anyone with Docker access can read the key.** Don't give agents Docker access.
- **Config:** mount your `heel.yaml` over `/etc/heel/heel.yaml`; rules go in `/var/lib/heel/rules/<user>.yaml`.

## One heel for every machine

Run one heel on an always-on machine and point the agents on every computer at it. Accounts are connected once, rules live in one place, and approvals come to one phone.

1. **Start heel on the server**, keeping both ports on `127.0.0.1`. Safest is [its own user](#run-heel-as-its-own-user), which takes Cloudflare in one line: `sudo heel install --approve-from cloudflare --hostname heel.example.com --agent-hostname heel-agents.example.com`, then skip to step 3. Otherwise [with Docker](#with-docker), or [with npm](#with-npm) as your login user there (`heel start --as-me`), which only holds if no agent runs as that user on the server.
2. **Give both planes HTTPS addresses.** This does it for you:
   ```sh
   heel init --approve-from tailscale
   ```
   (or `--approve-from cloudflare --hostname heel.example.com --agent-hostname heel-agents.example.com`; without `--agent-hostname`, the tunnel carries only the approval page). By hand, put HTTPS in front of 7301 and 7300 and set both in `heel.yaml`, then restart:
   ```yaml
   public_url: https://heel-box.your-tailnet.ts.net              # the approval page
   agent_public_url: https://heel-box.your-tailnet.ts.net:8443   # where agents connect
   ```
   Set `public_url` before you create a passkey; a passkey is tied to its address. [Approve from your phone](approvals.md#approve-from-your-phone) has the options.
3. **Create your passkey and connect accounts on the server:**
   ```sh
   heel user enroll owner
   ```
   Open the link on your phone.
4. **Add heel to the agent on each computer.** It signs in with your passkey, so no token is copied:
   ```sh
   claude mcp add --transport http --scope user heel https://heel-box.your-tailnet.ts.net:8443/mcp
   ```
   Then in Claude Code run `/mcp`, pick heel and choose Authenticate. On heel's page, change the agent name if you like (say, the computer's name), then choose **Connect**, which asks for your passkey. Only approve a sign-in you just started.

Each app on each computer becomes its own agent, named after the app unless you change it (a second one gets `-2`), so you can pause or revoke one alone. For an app that can't sign in, use a token: **Agents**, **+ Add agent**, or `heel agent add laptop-cursor` ([connect your agent](agents.md)).

**Or let an agent do it:** the [quickstart](quickstart.md) prompt asks where heel should run and can set it up on a server over SSH, with your OK.

What to know:

- **`heel run` needs the agent's directory on the server,** since commands run on heel's copy of it. From other machines, use the GitHub service over MCP.
- **The `heel` CLI works on the server only.** From other machines, use the web app.
- **Local MCP servers run on the server,** with its files and tools.
- **If the server is down, every call fails.** Keep it on a machine that stays up.

## What sudo heel install does

`sudo heel install` [sets all of this up](#run-heel-as-its-own-user); there are no steps to do by hand. Set up by hand, these steps had traps: Node's tarball is owned by your account, and root ran it before a `chown`. Root's `npm` read your `.npmrc`. The download sat in a folder your agents could write. Each one let an agent change what heel runs. The code is in [`src/cli/install`](https://github.com/akhileshrangani4/heel/tree/main/src/cli/install) if you want to check it. On a Mac it does this (on Linux, the same with `heel`, `/var/lib/heel` and a systemd unit):

- **heel's user.** A hidden role account, `_heel`, with a group of the same name and a free ID from 450 to 499.
- **heel's home.** `/var/heel`, which only `_heel` can open (`700`).
- **Node.** Downloaded from nodejs.org into a folder only root can open, checked against its SHA-256, and unpacked with `--no-same-owner`, so no file is ever your account's.
- **heel.** Installed in `/opt/heel` by root's `npm`, with an empty user config and the npm registry named, so no `.npmrc` of yours is read. Everything there is root's, and `/opt` must be root's alone.
- **heel on your PATH.** `/usr/local/bin/heel`, a script of root's (`755`) that runs `/opt/heel/bin/node /opt/heel/bin/heel`, so it never runs a Node from your PATH. It's written beside itself and renamed into place. It and every folder above it must be root's alone.
- **A LaunchDaemon.** `/Library/LaunchDaemons/dev.useheel.heel.plist` starts heel as `_heel` at boot and restarts it if it crashes.
- **An existing `~/.heel`** is stopped, copied and pointed at `/var/heel`, then deleted once the new heel answers (asked first).

The LaunchDaemon it writes, at `/Library/LaunchDaemons/dev.useheel.heel.plist`:

   ```xml
   <?xml version="1.0" encoding="UTF-8"?>
   <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
   <plist version="1.0">
   <dict>
     <key>Label</key>
     <string>dev.useheel.heel</string>
     <key>UserName</key>
     <string>_heel</string>
     <key>GroupName</key>
     <string>_heel</string>
     <key>ProgramArguments</key>
     <array>
       <string>/opt/heel/bin/node</string>
       <string>/opt/heel/bin/heel</string>
       <string>serve</string>
     </array>
     <key>EnvironmentVariables</key>
     <dict>
       <key>HEEL_HOME</key>
       <string>/var/heel</string>
       <key>HOME</key>
       <string>/var/heel</string>
       <key>PATH</key>
       <string>/opt/heel/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
     </dict>
     <key>RunAtLoad</key>
     <true/>
     <key>KeepAlive</key>
     <dict>
       <key>SuccessfulExit</key>
       <false/>
     </dict>
     <key>StandardOutPath</key>
     <string>/var/heel/logs/heel.log</string>
     <key>StandardErrorPath</key>
     <string>/var/heel/logs/heel.log</string>
   </dict>
   </plist>
   ```

Your own `heel` then runs admin commands as `_heel` ([how](#use-heel-once-it-runs-as-its-own-user)). Keep secrets in files `_heel` owns with `chmod 600`, named by the `*_file` settings (`vault.key_file` for the master key, [configuration](configuration.md)), not in `HEEL_*` variables: on a Mac the sandbox stays off while one of those is set.

### Let heel run work in a project

`heel run` runs commands as `_heel`, in your project's folder at the same path. What `_heel` can do there depends on the folder's permissions:

- **It can't open your home folder** when that is closed to other users, as it is by default on recent macOS (`ls -ld ~` shows `drwxr-x---`), so it can't open any project inside it. `heel agent workdir` then says the folder isn't usable. Let `_heel` through your home, without listing it, as yourself:
  ```sh
  chmod +a "_heel allow search" ~
  ```
- **It can't write in your projects,** and can't open `~/Documents`, `~/Desktop` or `~/Downloads`, which only you can open.

Keep projects for `heel run` outside those three folders, such as in `~/code`. To let `_heel` write in one, run this as yourself, with your project's path:
```sh
chmod -R +a "_heel allow read,write,append,delete,list,search,add_file,add_subdirectory,delete_child,readattr,writeattr,readextattr,writeextattr,readsecurity,file_inherit,directory_inherit" ~/code/my-project
chmod -R +a "$(id -un) allow read,write,append,delete,list,search,add_file,add_subdirectory,delete_child,readattr,writeattr,readextattr,writeextattr,readsecurity,file_inherit,directory_inherit" ~/code/my-project
```
The first lets `_heel` change the files that are there and the ones added later. The second lets you edit and delete the files `_heel` creates, which it owns. `-R` matters: without it, `_heel` still can't write to the files already there. A command you approve through `heel run` is sandboxed to its workdir either way.

### Upgrade heel in /opt/heel

Run `heel update`. When npm has a newer heel, it runs `sudo /usr/local/bin/heel install`, which asks for your password, moves `/opt/heel` to the newest heel and restarts heel:
```sh
heel update
```
It prints what changed and one line at the end:
```text
Updating heel from 0.2.26 to 0.2.28. sudo asks for your password.
✓ Moved heel in /opt/heel from 0.2.26 to 0.2.28
✓ Made /opt/heel root's, so agents can't change what heel runs
✓ Restarted heel
✓ heel 0.2.28 runs as _heel.
```
It always runs the root-owned `/usr/local/bin/heel`, never an npm heel earlier on your PATH. Without a terminal for sudo's password, it prints the line to type instead. Typing `sudo heel install` yourself does the same. Another heel never moves `/opt/heel` back to an older version: it refuses and names the heel to run.

Set up with heel 0.2.22 or earlier, there's no `/usr/local/bin/heel` yet. Update your own heel once, and `sudo heel install` puts it there:
```sh
npm install -g useheel@latest
sudo heel install
```

## Upgrading

1. Back up `HEEL_HOME` and the master key.
2. Check for a newer heel:
   ```sh
   heel update --check
   ```
3. Update the way you installed it:
   ```sh
   heel update
   ```

With npm it installs the newest `useheel` and restarts a heel you started with `heel start`. Where heel runs as its own user, it points at [`sudo heel install`](#upgrade-heel-in-optheel) instead. With Docker it prints the steps (`docker pull`, then start a new container on the same volume). A git checkout is told to `git pull && pnpm install`. heel migrates its database on start and never updates itself in the background.
