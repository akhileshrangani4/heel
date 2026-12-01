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

On a Mac or Linux machine you use every day, run heel as a user of its own. Your agents run as you, so they can't read its master key, change its rules or replace the Node it runs. You need an administrator account for `sudo`.

1. Install heel:
   ```sh
   npm install -g useheel
   ```
2. Set it up as its own user:
   ```sh
   sudo heel install
   ```
   If `sudo` can't find `heel` (with nvm, for example), run `heel install` without `sudo`: it prints the exact line to run. To approve from your phone on your own domain, add `--approve-from cloudflare --hostname heel.example.com` (run `cloudflared tunnel login` first).
3. Create your passkey:
   ```sh
   heel user enroll owner
   ```
   heel asks for your password, then runs it as heel's user. Open the link it prints.

`heel install` asks before it starts, then says what it did and what was already there:

```text
✓ Created the _heel group (GID 450)
✓ Created the _heel user (UID 450), hidden from the login window
✓ Made /var/heel, which only _heel can open
✓ Downloaded Node 26 from nodejs.org, checked against its SHA-256
✓ Installed heel 0.2.21 in /opt/heel
✓ Put Node and heel in /opt/heel, root's, so agents can't change what heel runs
✓ Set heel up in /var/heel (heel init, as _heel)
✓ Wrote /Library/LaunchDaemons/dev.useheel.heel.plist
✓ Started heel, and at every boot (launchd)
✓ heel answers, as _heel

   heel   heel runs as its own user

  ✓ Runs as _heel
  ✓ Your user can't read /var/heel, so neither can your agents

  Approve at  http://localhost:7301
```

- **Already running heel in `~/.heel`?** `heel install` stops it, copies it to heel's home, points paths in `heel.yaml` and `cloudflared.yml` at the new place, starts heel and checks it answers. Agents, accounts and passkeys carry over. A symlink in `~/.heel` stops the move, since heel's user would follow it to a file your agents can change. Links in `~/.heel/mcp`, where local MCP servers work, move as they are. Then it asks to delete `~/.heel`, since your agents can still read that copy's master key. `--yes` deletes it without asking. If it isn't deleted, heel says so in bold.
- **Run it again any time.** It finds what's there and only does what's missing, such as moving `/opt/heel` to the heel you just installed with npm.
- **On Linux** heel's user is `heel`, its home is `/var/lib/heel`, and systemd starts it (`/etc/systemd/system/heel.service`).
- The approval page stays at `http://localhost:7301`.

### Use heel once it runs as its own user

Type `heel` commands as you always do. Admin commands (`heel status`, `heel connect`, `heel user`, `heel agent`, `heel logs`, `heel stop` and the rest) notice heel runs as its own user and run themselves as that user through `sudo`, so they ask for your password. `heel start` and `heel restart` ask launchd or systemd. `heel run` stays yours, so your agents keep working without a password.

- **Add Claude Code** with `heel agent add claude-code --client claude-code`. heel's user issues the token and hands it back to your own `heel`, which puts it in your Claude Code config. heel's user never writes in your home.
- **Run admin commands in a terminal.** sudo needs one to ask for your password. Without one (an agent's shell, say), heel says so and runs nothing, and plain `heel` only says where heel runs.
- **Files you name** (`heel rules test cases.yaml`, `--openapi api.json`) are read from the folder you're in, by heel's user. Your home folder is usually closed to other users, so heel says so before asking for the password; put the file where other users can read it.
- **Each admin command asks for your password.** heel leaves sudo no cached login that anything else on your terminal could use.
- **After `npm install -g useheel@latest`,** run `sudo heel install` before `heel agent add`, so both heels are the same version.
- heel only runs root's own Node and heel in `/opt/heel` as its user. If anything there isn't root's alone, it refuses and says to run `sudo heel install` again.
- `HEEL_HOME=/path heel …` reaches a different heel, as you, without `sudo`.

## With npm

To try heel out as your own user. For daily use, [run it as its own user](#run-heel-as-its-own-user).

1. Install heel:
   ```sh
   npm install -g useheel
   ```
2. Set it up in `~/.heel` (master key, `heel.yaml`, starter rules; existing files are kept):
   ```sh
   heel init
   ```
3. Start it in the background:
   ```sh
   heel start
   ```

Back up `master.key` off the machine: without it, stored credentials can't be read. `heel logs -f` follows the log, `heel stop` stops heel, and `heel serve` runs it in the terminal instead. heel doesn't start again after a reboot on its own; run `heel start`.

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

1. **Start heel on the server** [with npm](#with-npm) or [with Docker](#with-docker), keeping both ports on `127.0.0.1`.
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
   Then in Claude Code run `/mcp`, pick heel and choose Authenticate. On heel's page, change the agent name if you like (say, the computer's name), then choose **Connect with a passkey**. Only approve a sign-in you just started.

Each app on each computer becomes its own agent, named after the app unless you change it (a second one gets `-2`), so you can pause or revoke one alone. For an app that can't sign in, use a token: **Agents**, **+ Add agent**, or `heel agent add laptop-cursor` ([connect your agent](agents.md)).

**Or let an agent do it:** the [quickstart](quickstart.md) prompt asks where heel should run and can set it up on a server over SSH, with your OK.

What to know:

- **`heel run` needs the agent's directory on the server,** since commands run on heel's copy of it. From other machines, use the GitHub service over MCP.
- **The `heel` CLI works on the server only.** From other machines, use the web app.
- **Local MCP servers run on the server,** with its files and tools.
- **If the server is down, every call fails.** Keep it on a machine that stays up.

## Run heel as its own user on a Mac

`sudo heel install` [does all of this for you](#run-heel-as-its-own-user). These are the same steps by hand, for reference.

On a Mac you use every day, run heel as a hidden macOS user of its own, started at boot. Your agents run as you, so they can't read heel's files, and heel's sandbox can't see your programs' environments ([why](security.md#the-sandbox-on-macos)). You need an administrator account for `sudo`. The steps use the user `_heel`, heel's files in `/var/heel` and its install in `/opt/heel`.

1. **Create the user.** Role accounts have names that start with `_` and IDs from 450 to 499, and don't show at the login window. Check that 451 is free (both commands print nothing), or pick another:
   ```sh
   dscl . -list /Users UniqueID | awk '$2 == 451'
   dscl . -list /Groups PrimaryGroupID | awk '$2 == 451'
   ```
   Then create a group and the user, and heel's home. `sysadminctl` gives a role account the home `/var/empty` and the shell `/usr/bin/false`, so `dscl` sets the home afterwards:
   ```sh
   sudo dseditgroup -o create -i 451 -r heel _heel
   sudo sysadminctl -addUser _heel -fullName heel -UID 451 -GID 451 -roleAccount
   sudo dscl . -create /Users/_heel NFSHomeDirectory /var/heel
   sudo mkdir -p /var/heel/logs
   sudo chown -R _heel:_heel /var/heel
   sudo chmod -R 700 /var/heel
   ```
   heel's home is the user's home, so heel doesn't warn that its files are in a user's home folder.
2. **Install Node and heel in `/opt/heel`, owned by root.** Not Homebrew's Node or a version manager's: your account can change those, and so could your agents. This downloads Node 26 from nodejs.org and checks it:
   ```sh
   arch=$(uname -m | sed 's/x86_64/x64/')
   base=https://nodejs.org/dist/latest-v26.x
   file=$(curl -fsSL $base/SHASUMS256.txt | awk -v f="darwin-$arch.tar.gz" '$2 ~ f"$" {print $2}')
   curl -fsSLO "$base/$file"
   curl -fsSL $base/SHASUMS256.txt | grep " $file\$" | shasum -a 256 -c
   sudo mkdir -p /opt/heel
   sudo tar -xzf "$file" -C /opt/heel --strip-components 1
   sudo /opt/heel/bin/node /opt/heel/bin/npm install -g --prefix /opt/heel useheel
   sudo chown -R root:wheel /opt/heel
   ```
   The `chown` matters: `tar` keeps the archive's owner, which is your account, so without it your agents could replace the `node` heel runs.
3. **Give yourself a `heel-admin` command.** heel's admin socket only answers its own user, so you run admin commands as `_heel`. Add this to `~/.zshrc` and open a new terminal. It starts in `/` because `_heel` may not be able to open the folder you're in:
   ```sh
   heel-admin() { (cd / && sudo -u _heel /usr/bin/env HEEL_HOME=/var/heel PATH=/opt/heel/bin:/usr/bin:/bin heel "$@") }
   ```
   Use another name than `heel`: your agents still need your own `heel` for `heel run`.
4. **Set heel up:**
   ```sh
   heel-admin init --yes --approve-from this-computer
   ```
   Keep secrets in files that `_heel` owns with `chmod 600`, named by the `*_file` settings (`vault.key_file` for the master key, [configuration](configuration.md)), not in `HEEL_*` variables: on a Mac the sandbox stays off while one of those is set. Back up `/var/heel/master.key` off the machine (`sudo cat /var/heel/master.key`).
5. **Start heel at boot.** Save this as `/Library/LaunchDaemons/dev.useheel.heel.plist`:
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
   Then check it and start it:
   ```sh
   sudo chown root:wheel /Library/LaunchDaemons/dev.useheel.heel.plist
   sudo chmod 644 /Library/LaunchDaemons/dev.useheel.heel.plist
   plutil -lint /Library/LaunchDaemons/dev.useheel.heel.plist
   sudo launchctl bootstrap system /Library/LaunchDaemons/dev.useheel.heel.plist
   ```
   macOS may notify you that a background item was added. launchd restarts heel if it crashes. `heel-admin logs -f` follows the log, `heel-admin stop` stops heel until `sudo launchctl kickstart system/dev.useheel.heel`, and `sudo launchctl bootout system/dev.useheel.heel` stops it from starting at boot.
6. **Check it:**
   ```sh
   heel-admin status
   ```
   ```text
     ...
     Code mode  ready
     heel run   ready
   ```
   **Needs you** no longer says heel runs as you.
7. **Enroll your passkey and add your agents.** `heel-admin user enroll owner` prints a link to open in your browser. `heel-admin agent add my-agent` prints a token; add it as yourself, not with `--client`, which would set up Claude Code for `_heel`:
   ```sh
   claude mcp add --scope user --transport http heel http://127.0.0.1:7300/mcp --header "Authorization: Bearer heel_…"
   ```
   The approval page stays at `http://localhost:7301`. Connect accounts with `heel-admin connect …`; a `--bin` path must be one `_heel` can read, such as Homebrew's.

**Moving an existing heel** from `~/.heel`: stop it with `heel stop`, do steps 1 to 3, and copy it over instead of step 4:
```sh
sudo cp -R ~/.heel/. /var/heel/
sudo chown -R _heel:_heel /var/heel
sudo chmod -R go-rwx /var/heel
```
Fix any absolute path into `~/.heel` in `heel.yaml`. Agents, accounts and passkeys carry over. Once `heel-admin status` works, delete `~/.heel`: your agents can still read that copy of the master key.

### Let heel run work in a project

`heel run` runs commands as `_heel`, in your project's folder at the same path. What `_heel` can do there depends on the folder's permissions:

- **It can read most of your home folder.** macOS puts every local account, `_heel` included, in the group `staff`, and your home folder and most files in it are readable by that group. So `_heel` can read files such as `~/.zshrc`. A command you approve through `heel run` is sandboxed to its workdir and reads nothing else of your home, but heel itself and any program `_heel` runs outside the sandbox can read those files.
- **It can't write there.** In a project in your home, read-only commands work and commands that write fail.
- **It can't open `~/Documents`,** which only you can open, and usually not `~/Desktop` or `~/Downloads` either. `heel-admin agent workdir` then says the folder isn't usable because it doesn't exist; that means `_heel` can't open it.

Keep projects for `heel run` outside those three folders, such as in `~/code`. To let `_heel` write in one, run this as yourself, with your project's path:
```sh
chmod -R +a "_heel allow read,write,append,delete,list,search,add_file,add_subdirectory,delete_child,readattr,writeattr,readextattr,writeextattr,readsecurity,file_inherit,directory_inherit" ~/code/my-project
chmod -R +a "$(id -un) allow read,write,append,delete,list,search,add_file,add_subdirectory,delete_child,readattr,writeattr,readextattr,writeextattr,readsecurity,file_inherit,directory_inherit" ~/code/my-project
```
The first lets `_heel` change the files that are there and the ones added later. The second lets you edit and delete the files `_heel` creates, which it owns. `-R` matters: without it, `_heel` still can't write to the files already there.

### Upgrade heel in /opt/heel

`heel update` can't write to `/opt/heel`. Update your own heel, then rerun `sudo heel install`, which moves `/opt/heel` to the same version and restarts heel:
```sh
npm install -g useheel@latest
sudo heel install
```
Or by hand:
```sh
sudo /opt/heel/bin/node /opt/heel/bin/npm install -g --prefix /opt/heel useheel@latest
sudo chown -R root:wheel /opt/heel
sudo launchctl kickstart -k system/dev.useheel.heel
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

With npm it installs the newest `useheel` and restarts a heel you started with `heel start`. With Docker it prints the steps (`docker pull`, then start a new container on the same volume). A git checkout is told to `git pull && pnpm install`. heel migrates its database on start and never updates itself in the background.
