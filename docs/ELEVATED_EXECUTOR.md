# The elevated executor

Hearth runs as its own account and never as root. Some legitimate homelab work needs more than
that account may do: editing a Compose file that belongs to you, changing a protected system's
configuration, tightening a file's permissions, restarting a system service. The elevated
executor is how Ember does that work, with your approval, without ever holding root itself.

## What it is

A small program (`/usr/local/libexec/hearth/hearth-elevated.mjs`, owned by root) that systemd
starts once per request on a socket only Hearth's account can reach. It does one approved
operation, records it, and exits.

- **A fixed catalog.** It knows typed operations, not commands: write a file, restore a file from
  its own backup, remove a file, set a file's mode and owner, create or remove an empty folder,
  bring a Compose project up or down, start or stop a listed systemd unit, and undo an earlier
  operation. There is no shell and no "run this".
- **Only approved steps.** Hearth's backend asks it to act only while carrying out a step of a
  plan you approved. Each request carries an authorization for exactly that request (its
  fingerprint), valid once, for at most 15 minutes, signed with a key only root and Hearth's
  account can read. A replayed, altered, expired, or forged request does nothing.
- **Your passkey for every change.** Hearth's account can read that key, and Ember's shell runs
  as that account, so the key alone is not enough. Every operation that changes something also
  needs a signature from one of your passkeys over exactly that operation (see "Your passkey"
  below). Ember can't make one, whatever account it runs as.
- **Your scope.** It acts only inside the folders, operations, and units in its scope file
  (`/etc/hearth/elevation.json`, owned by root). systemd also makes everything outside those folders
  read-only to it, so the scope is enforced by the kernel too. Only you change the scope, on the
  machine itself.
- **Never its own files, never raw privilege.** It refuses its own program, scope, key, state, and
  log, Hearth's own services, and files that would hand out raw privileged access (sudo, accounts,
  logins, SSH keys), whatever the scope says.
- **Safe with the target.** It does nothing when the target is no longer exactly as approved. It
  never follows a symbolic link, never accepts a path with `..`, and never changes a file with other
  hard links.
- **Backed up and verified.** Before a change it backs the file up in the host's backup ledger
  (`<service>/<time>-hearth-elevated-<reason>/`, owned by root, readable by Hearth). After it, it
  reads the result back (content fingerprint, owner, mode, access list) and puts the original back
  if that does not match. A successful exit code is never taken as success on its own.
- **Its own record.** Every request, done or refused, is appended to
  `/var/log/hearth/elevated.jsonl`, each record chained to the one before by its fingerprint (and
  append-only where the filesystem allows), so a removed or edited record shows.

The AI never sees the key, the socket, or a request, and never gets a shell or credentials.
Ember plans steps; Hearth's backend computes the exact change; you approve it with your passkey;
the executor checks your signature and carries it out.

## Your passkey

Each change the executor makes needs a tap of one of your passkeys (with its PIN, face or
fingerprint), signing exactly that operation: what it does, the exact request, the plan and step,
and until when (at most an hour). Each signed operation runs once.

- **When you approve a plan,** the root actions Hearth already knows (installing Docker or
  Tailscale) are signed with that one tap.
- **A step that only works out its root action while it runs** (a Compose file Hearth writes,
  RAID changes, undoing an earlier change) shows "A step of your plan needs your passkey", with
  the action in plain words. Approve it with your passkey, or Decline. If nobody answers within
  15 minutes, the step stops and nothing is changed.
- **Which passkeys count** is decided only at the machine, as root: the setup step lists the
  passkeys you have in Hearth (by name, date and the end of their id, which Settings, Security
  also shows) and you type the numbers to trust (the switch in Settings trusts the one passkey you
  tapped to turn it on). They are kept in `/etc/hearth/owner-keys.json`
  (on Windows, `owner-keys.json` beside the scope), owned by root. Hearth's account can offer
  passkeys but never trust one: without a terminal (Hearth's Install button), the list is trusted
  only when none is trusted yet.
- **After adding a passkey in Hearth,** trust it with
  `sudo bash deploy/linux/install-elevation.sh --service hearth --trust-passkeys`
  (Windows: `install-elevation.ps1 -TrustPasskeys`, as administrator).
- **Passkeys need Hearth's name.** Open Hearth at its name (its Tailscale name, `hearth.local`, or
  your own domain), not at a number address, to approve root actions.
- **An older executor** (installed before this) keeps working without asking; Hearth says so and
  running the setup step again updates it.
- **Reads** (drive health, storage reads) change nothing and need no tap.

What this doesn't cover: a tap approves what Hearth's page shows. If Hearth itself were taken over
while you approve, it could show one action and ask you to sign another; the executor's own log
records exactly what was signed and done.

## What it does not protect against

Hearth's account is usually in the `docker` group, which can already reach anything on the
machine through Docker. The executor does not change that. What it adds is that no privilege
reaches the AI, root work goes through a reviewed catalog instead of arbitrary commands,
every change is checked a second time by separate code, and its record and backups are out of
Hearth's reach.

## Turning it on from Hearth: Admin rights for Ember

**Settings, Security, Admin rights for Ember** is one switch, off until you turn it on. It sets
the executor up, pauses it and removes it without a terminal, from any device, a phone included.
Everything above still holds once it is on: every change is a step of a plan you approved, signed
with your passkey.

- **Turning it on**: the page shows what admin rights will include (below), then asks for a tap
  of one of your passkeys, then for **your computer's password** once: the password of the account
  Hearth runs as on that computer (the page names both). Hearth uses it to run this release's
  `deploy/linux/install-elevation.sh` through `sudo`, the same script as "Setting it up" below,
  then forgets it. Hearth is not restarted, so plans that are running carry on.
- **What it includes at first**: file and Compose changes inside the folders Hearth already
  manages (`DC_HOMELAB_ROOTS`, and where your Compose projects are), and reading drive health.
  **Change what's included** adds or removes folders, system services, drive tests, installing
  Docker and Tailscale, and RAID, with the same tap and password. A whole system folder (`/etc`,
  `/usr`, `/home`), anything under `/proc`, `/sys`, `/dev`, `/run`, `/boot` or `/usr`, a link, and
  Hearth's own folders are refused here; a narrower folder inside (`/etc/caddy`) is fine.
- **Which passkey approves its changes**: the one you tapped to turn it on, and only that one
  (the page lists it afterwards). Hearth hands it to the setup from its own memory; the list in
  Hearth's data folder is not read on this path. To trust another passkey, use the
  `--trust-passkeys` command below, or **Remove the helper from this computer** and turn it on
  again with the other passkey. The executor checks ES256, EdDSA and RS256 passkeys; one of
  a newer kind (some browsers now make post-quantum ones) signs in to Hearth but can't approve
  admin steps, and the switch says so at the tap, before any password is typed.
- **Turning it off** takes effect at once and asks for nothing: Hearth stops asking the executor
  for anything, reads included. The program stays on the computer, unused. Turning it back on
  then needs only your passkey. Off is Hearth's own switch, not a lock on the helper: what keeps
  the helper from acting without you is still your passkey, which only root's list decides.
  To be rid of the helper itself, remove it. **Remove the helper from this computer** uninstalls it (tap and
  password); its log, state and backups are kept.
- **Ember asks, you answer**: when Ember's work needs admin rights and they are off, or a folder
  or kind of change is not included, she says "I need admin rights for this: (what she was
  doing). Give me admin rights? You'll be asked for your computer's password once." with **Yes**
  and **No**, in the Lair, the War Room and a Council, and in Home's "needs you" list. Yes opens
  the switch. Once it is on, the conversation whose Yes you pressed is told to carry on, once; a
  waiting plan step carries on by itself. Any other question that was waiting shows **Continue
  this** where it was asked, so one Yes never speaks for you in another conversation. A question
  nobody answers lapses after a day. No leaves the work stopped with a plain note, and that
  conversation can't ask again for ten minutes. A folder, service or kind of change Ember asked
  for is offered beside the list, marked **Ember asked**, for you to add: it is never added by
  itself. Ember can only ask (`request_admin_rights`): she can't turn the switch, read its page,
  or see the password.

How the password is handled (`apps/server/src/admin/admin-rights-sudo.ts`):

- It is sent as the request's own bytes, not inside JSON, and is given to `sudo -S` on its
  standard input. It is never an argument, an environment variable, a log line, an audit record,
  a setting, part of a plan, or anything an AI reads. The bytes are overwritten once sudo has
  them. (The page, the browser and any proxy in front of Hearth still see it in transit: use
  https, as for signing in.)
- `sudo -k` asks every time and keeps no session afterwards, so nothing else Hearth's account
  starts (Ember's shell included) can ride on it.
- The command is fixed: bash, a constant wrapper, and arguments built from checked values.
  Nothing typed into the page reaches a shell.
- Root is never given a file from Hearth's own folder to run. That folder belongs to Hearth's
  account, which Ember's shell also runs as, so: the script's text is read once when Hearth
  starts and handed to sudo from memory (on its input, after the password line); the helper
  program and, where Hearth brought its own, Node.js are copied to root's folder first and
  installed only if that copy has the SHA-256 Hearth read at start. On an installed Hearth,
  Ember's file tools and shell are also refused anything under `deploy/` and
  `apps/server/dist-elevated/` (`admin/setup-programs.ts`).
- Every try needs its own passkey tap, and two wrong passwords stop all tries for a quarter of
  an hour (below the three that lock an account on some systems). Only a signed-in owner session
  may do any of it: no access key, no linked PC, and not Ember.
- Typing your computer's password into Hearth trusts Hearth for that moment, the way Cockpit's
  "Administrative access" does. If you would rather not, the terminal steps below do the same.

Where the switch can't work, it says so with the one fix instead of a broken toggle:

- **Windows**: "Linux only for now". The Windows executor (Storage Spaces only) is still set up
  in PowerShell, below.
- **Hearth in Docker**: the executor lives on the computer itself; a container can't install it.
- **A locked service** (`deploy/linux/install.sh` sets `NoNewPrivileges=yes`, so nothing Hearth
  starts can become root): run the setup once at the computer; the page shows the exact command.
  Hearth installed with `get.sh` (a user service) is not locked this way.
- **The account can't use sudo**: an administrator allows it once
  (`sudo usermod -aG sudo <account>`; `wheel` on Fedora).

## Setting it up

From Hearth's release or project folder, as root. Look first with `--dry-run`:

```sh
sudo bash deploy/linux/install-elevation.sh --service hearth \
  --root /srv/docker/compose --root /srv/docker/config --dry-run
```

Then without `--dry-run`, then check it:

```sh
sudo bash deploy/linux/install-elevation.sh --service hearth --verify
```

The installer writes the program, the scope file, the key, the state and log folders, a socket
and a service unit, and a small drop-in that tells Hearth where the executor is. It asks which of
your passkeys may approve its changes (add one in Hearth first: Settings, Security). It restarts
Hearth once. It changes nothing in your homelab.

## Changing the scope

Ember tells you when a task needs a folder or unit outside the scope, and exactly what would
allow it. Widening or narrowing it is your step:

```sh
sudo bash deploy/linux/install-elevation.sh --service hearth --add-root /etc/caddy
sudo bash deploy/linux/install-elevation.sh --service hearth --add-unit nginx.service
sudo bash deploy/linux/install-elevation.sh --service hearth --remove-root /etc/caddy
```

`--status` shows the scope and checks the log; Settings > Ember > Administration shows the same.
The same changes are in Settings, Security, Admin rights for Ember (**Change what's included**).

### Drive Health (drive.health.read, drive.health.list, drive.test, drive.speed, drive.monitor)

Storage's Drive Health tab reads every drive's SMART through these operations. Switch them on
together (no folders are needed):

```sh
sudo bash deploy/linux/install-elevation.sh --service hearth --add-operation drive-health --dry-run
```

The two reads need no per-request authorization, because they change nothing: switching them on
is your approval, and every read is still recorded in the log.

- `drive.health.list`: the machine's whole drives, from the kernel (`lsblk -J -d -b`), with the
  USB bridge each sits behind (its maker's id, from sysfs).
- `drive.health.read`: smartctl's report for one drive (`smartctl --json=c -a -n standby,0`, so a
  sleeping drive stays asleep). The drive must be a whole drive the kernel lists right now
  (`/dev/sdX`, `/dev/nvmeXnY`); the executor checks that itself, it never trusts Hearth's word.
  For a USB drive it finds the bridge type that passes SMART through, trying only the types
  smartmontools documents for that bridge's maker (JMicron: `sat`, `sat,12`, `usbjmicron,0`,
  `usbjmicron,1`; Prolific, Sunplus, Cypress: their own type, then `sat`; others: `sat`,
  `sat,12`), and remembers the one that works in its state folder (`drive-types.json`, by serial
  number). An enclosure that answers but blanks every figure is remembered as hiding SMART and is
  asked again at most once a week (or an hour after you press **Read drives again**). It also
  counts the kernel's read errors for that drive and its USB port's resets since boot
  (`journalctl -k -b`), the only sign a hiding enclosure leaves. Every answer is size-capped and
  every command has a timeout. `smart.read` is its older name, still honoured.

The three changes are plan steps (`storage-drive`) you approve, each signed with your passkey
like every root action. None changes what is stored on a drive.

- `drive.test`: starts the drive's own short or long self-test (`smartctl -t short|long`), or
  stops the running one (`-X`). Refused for an enclosure that hides SMART.
- `drive.speed`: reads 512 MB at the start, middle and end of the drive with direct I/O
  (`dd if=<drive> of=/dev/null iflag=direct`); nothing is written.
- `drive.monitor`: installs smartmontools from the distribution's own packages if it is missing
  and switches smartd on at boot (outside the sandbox, through `systemd-run`, like the software
  installs). smartd's settings file is left as the distribution ships it.

With any drive operation on, the executor's unit (and only then) may open whole drives
read-only (`DeviceAllow=... r`, every other device closed) and holds the two capabilities SMART
commands need (`CAP_SYS_RAWIO` for ATA passthrough, `CAP_SYS_ADMIN` for NVMe logs). Hearth's own
account gets nothing: it is not added to the `disk` group, `/dev` permissions are not opened, and
it never opens a drive itself, so it can never read a drive's raw contents.

### RAID / Arrays (raid.*, zfs.*, btrfs.*, snapraid.run, storage.read)

The RAID / Arrays tab's changes on Linux: software RAID (mdadm), ZFS, Btrfs, and SnapRAID, and
the few storage reads that need root. Off until you switch them on together:

```sh
sudo bash deploy/linux/install-elevation.sh --service hearth --add-operation raid --dry-run
```

Each takes only array, pool, mount point, and drive names (`/dev/md0`, `tank`, `/srv/vault`,
`/dev/sdb`) and runs fixed commands (mdadm, zpool, btrfs, snapraid). Before writing to a drive,
the executor reads the machine itself: it refuses the drive holding the system, a mounted drive,
one in another array or an imported ZFS pool, LVM, or encryption, a drive whose serial is not
the approved one, and a drive holding data unless erasing it was approved with its serial.
Failing or taking offline a member is refused when nothing is left to spare. Afterwards it reads
the state back. Existing ZFS members are named to zpool by GUID, and new drives by their
/dev/disk/by-id name, so a renamed device can never point a command at the wrong drive.

Long work runs outside the request, in its own systemd unit, through systemd-run: a SnapRAID job
(`hearth-snapraid`: the same program in job mode, reporting its progress beside the log where
Hearth reads it), removing a Btrfs drive (`hearth-btrfs`), and creating a ZFS pool (so its mount
is the machine's, not only the sandbox's). One SnapRAID job at a time; snapraid.conf only in its
usual places. storage.read reads SnapRAID's status and differences and Btrfs's error counters
and last scrub, nothing else.

With these on, the executor's unit may write to drives, the kernel's md files, ZFS's pool cache,
and Btrfs's scrub records (`DevicePolicy=auto`, `ProtectKernelTunables=no`, `CAP_SYS_ADMIN`,
netlink for udev); Hearth's own account still never opens a drive. Loop devices are refused
unless the scope file says `"raidAllowLoop": true` (throwaway test arrays only). CI runs every
one of these on loop devices: mdadm, ZFS, Btrfs, and SnapRAID.

### Installing Docker and Tailscale (docker.install, tailscale.install)

For a beginner's homelab plan (Build my plan, docs/design/BUILDER.md). Each takes no settings:
it installs from the vendor's own package repository (download.docker.com, pkgs.tailscale.com,
never a piped install script) on Ubuntu, Debian, Fedora and the systems built on them, and acts
only for the scope file's `serviceUser` (Hearth's account, written by root at setup). Docker:
the Engine and Compose, started at boot, the account added to the docker group and allowed on
Docker's socket now (an ACL, renewed each time Docker starts) so Hearth needs no sign-out.
Tailscale: installed, started, and the account made its operator, so Hearth can fetch the
sign-in link for the owner. Package managers write all over the system, so each runs through
`systemd-run` outside the executor's sandbox, like the RAID jobs, and the executor reports
success only on the script's closing line. Both are protected plan steps: approving asks the
owner to confirm it's them (Docker access is close to administrator access).

Hearth's Linux installer (get.sh) offers to set the executor up with only these two switched
on. On its own, for a get.sh installation (a user service), no folders needed:

```sh
sudo bash ~/hearth/app/deploy/linux/install-elevation.sh --service hearth --user-service   --operations docker.install,tailscale.install
```

Already set up: `--add-operation build` switches both on. When the account's own Node.js is the
one get.sh brought, the executor gets a root-owned copy of it.

### Windows (spaces.*)

On Windows the executor is the same program and protocol, run by a startup task as SYSTEM and
listening on the named pipe `\\.\pipe\hearth-elevated` (there is no systemd to start one per
request). Set it up once, in PowerShell as administrator:

```powershell
powershell -ExecutionPolicy Bypass -File deploy\windows\install-elevation.ps1 -Operations storage -DryRun
```

It copies Node.js and the program to `C:\Program Files\Hearth\elevated` and keeps its scope,
key, state, log, and backups in `C:\ProgramData\Hearth\elevation`, with inheritance switched
off: SYSTEM and Administrators may change them, Hearth's own account may read the key, the log,
and the backups, nobody else may read the key. Before every request it checks those permissions
by SID (so it holds in any Windows language) and refuses everything if anyone else could change
its files. It offers only the Storage Spaces operations (spaces.member, spaces.repair,
spaces.grow, spaces.create). Every value is checked against a strict pattern before it reaches
PowerShell, and the script checks the drive in Windows itself: never the drive holding Windows,
never a drive with a lettered volume, never a drive whose serial is not the approved one, never
erasing unless approved with its serial. Hearth finds the executor on its own (its key file).
`-Verify` checks it; `-Uninstall` removes it (the log stays). SnapRAID on Windows runs as the
owner's own account, so it needs no executor. CI installs it on a throwaway Windows machine and
runs Storage Spaces end to end on virtual drives.

## Removing it

```sh
sudo bash deploy/linux/install-elevation.sh --service hearth --uninstall
```

Or **Remove the helper from this computer** in Settings, Security, Admin rights for Ember.
`--no-restart` (which that switch uses) leaves Hearth running. The program, units, scope, key,
and drop-in are removed; the log, its state, and its backups are kept. Protected changes then go back to being possible only for files Hearth's own account may
write.

## Adding an operation

An operation is one entry in the catalog in `apps/server/src/elevated/executor.ts` (its checks,
how it is verified, and what undoing it does), its name in `protocol.ts`, and tests. The
authorization, scope, log, transport, and installer stay as they are. A new operation is off
until the owner lists it in the scope.
