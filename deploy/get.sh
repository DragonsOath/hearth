#!/usr/bin/env bash
# Hearth in one command, on Linux. Downloads the newest Hearth release, brings its own Node.js 24
# when this machine has none, runs Hearth as your own service (it starts with the machine), and
# opens its setup page. Run it again any time to update: your data and settings are kept.
#
#     curl -fsSL https://raw.githubusercontent.com/DragonsOath/hearth/main/deploy/get.sh | bash
#   Joining a Hearth you already have (the command from its "Add a PC" has this in it):
#     ... | HEARTH_JOIN='http://192.168.1.10:7600/join?code=...' bash
#   From a downloaded copy:
#     bash get.sh [--dry-run | --uninstall]
#
# Everything lives in one folder (HEARTH_HOME, default ~/hearth): the app in app/, your data,
# vault key and backups beside it, and install.json saying how it was installed (so Hearth can
# also remove itself, from any of your devices). Hearth runs as a systemd user service, as you,
# never as root. The only sudo it may ask for, once, lets that service run while nobody is
# signed in (loginctl enable-linger).
#
# Settings (all optional): HEARTH_HOME, HEARTH_VERSION (like 0.29.0; default the newest on the
# channel), HEARTH_CHANNEL=stable|fast (stable when not set: releases marked stable; fast: every
# release as soon as it is out), HEARTH_NETWORK=yes|no (open it to other devices on your home
# network), HEARTH_PORT (7600), HEARTH_SERVICE (the service's name, default hearth), HEARTH_JOIN
# (a join link), HEARTH_HELPER=yes|no (set up the admin helper now; when not set it is not set up
# here, and Hearth asks inside its plan page the first time a plan needs Docker or Tailscale).
#
# With no terminal to ask in (run by a script or an AI assistant), every question takes "no" and
# the installer prints what it chose. Pass HEARTH_NETWORK and HEARTH_HELPER to choose instead.
set -euo pipefail

REPO="DragonsOath/hearth"
dry_run=""
uninstall=""
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry_run=1 ;;
    --uninstall) uninstall=1 ;;
    *) echo "Unknown option: $arg (options: --dry-run, --uninstall)"; exit 2 ;;
  esac
done

say() { printf '\n\033[1;33m== %s\033[0m\n' "$*"; }
fail() { printf '\n\033[1;31m%s\033[0m\n' "$*" >&2; exit 1; }
# Questions read from the terminal, so they work when this script is piped into bash.
has_tty() { { true </dev/tty; } 2>/dev/null; }
ask() {
  local question="$1" default="$2" answer=""
  { read -r -p "$question " answer </dev/tty; } 2>/dev/null || true
  echo "${answer:-$default}"
}

# Open to the home network? HEARTH_NETWORK when given; a joining PC never (it dials out); asked
# when there is a terminal; with none, no (this computer only). Prints the choice either way.
choose_network() {
  local n="${HEARTH_NETWORK:-}"
  case "$n" in
    [yY]*) n=yes ;;
    [nN]*) n=no ;;
    "")
      if [[ -n "${HEARTH_JOIN:-}" ]]; then
        n=no
      elif has_tty; then
        say "One question" >&2
        echo "Will you open this Hearth from other devices at home, like a phone or a laptop?" >&2
        echo "  Yes: any device on your home network can open its sign-in page." >&2
        echo "  No: only this computer can. Pick this if you'll use Hearth only here, or this" >&2
        echo "      computer joins a Hearth you already have and you use that one from your devices." >&2
        echo "You can change it later." >&2
        while [[ -z "$n" ]]; do
          case "$(ask "Open it to your home network? [y/n]" "")" in
            [yY]*) n=yes ;; [nN]*) n=no ;; *) echo "Type y or n." >&2 ;;
          esac
        done
      else
        n=no
        echo "No terminal to ask in, so Hearth stays on this computer only (home network: no)." >&2
        echo "To open it to your home network, run this again with HEARTH_NETWORK=yes." >&2
      fi
      ;;
    *) fail "HEARTH_NETWORK is yes or no, not '$n'." ;;
  esac
  echo "Home network: $n" >&2
  echo "$n"
}

# Set up the admin helper now? Only when HEARTH_HELPER=yes. Otherwise Hearth asks inside its plan
# page, with the reason, the first time a plan needs Docker or Tailscale.
choose_helper() {
  case "${HEARTH_HELPER:-}" in
    [yY]*) echo yes ;;
    "" | [nN]*) echo no ;;
    *) fail "HEARTH_HELPER is yes or no, not '${HEARTH_HELPER}'." ;;
  esac
}

# stable (the default) or fast.
choose_channel() {
  case "${HEARTH_CHANNEL:-stable}" in
    stable | fast) echo "${HEARTH_CHANNEL:-stable}" ;;
    *) fail "HEARTH_CHANNEL is stable or fast, not '${HEARTH_CHANNEL}'." ;;
  esac
}

# Tests read the functions above without running the installer.
# Where Hearth is. Run from inside an install (its own app/deploy/get.sh, as the goodbye line
# says), it is that install, never the default one: a second Hearth's --uninstall must not remove
# the first (11-21).
install_home() {
  if [[ -n "${HEARTH_HOME:-}" ]]; then echo "$HEARTH_HOME"; return; fi
  local src="${BASH_SOURCE[0]:-}" own=""
  if [[ -f "$src" ]]; then
    own="$(cd "$(dirname "$(readlink -f "$src")")/../.." 2>/dev/null && pwd)"
    [[ -f "$own/install.json" ]] && { echo "$own"; return; }
  fi
  echo "$HOME/hearth"
}

[[ -z "${HEARTH_GET_FUNCTIONS_ONLY:-}" ]] || return 0

[[ "$(uname -s)" == Linux ]] || fail "This installer is for Linux. On Windows, use deploy/get.ps1."
[[ "$(id -u)" != 0 ]] || fail "Run this as your everyday account, not root."
command -v systemctl >/dev/null || fail "Hearth needs systemd to run as a service, and this machine does not have it."

home="$(install_home)"
app="$home/app"
units="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
service="${HEARTH_SERVICE:-}"
if [[ -z "$service" && -f "$home/install.json" ]]; then
  service="$(sed -n 's/.*"service": *"\([^"]*\)".*/\1/p' "$home/install.json")"
fi
service="${service:-hearth}"

# --- Removing it: the service, then (only if you say so) its folder ----------------------------
if [[ -n "$uninstall" ]]; then
  # The Crucible's request checkpoint is on: Seerr's requests wait on a Radarr profile that never
  # downloads until Hearth sorts them. Removing Hearth from here skips the clean exit.
  if [[ -f "${DC_DATA_DIR:-$home/data}/crucible-checkpoint.json" ]]; then
    echo ""
    echo "WARNING: Hearth's Crucible is holding Seerr's movie requests for you."
    echo "Removing Hearth from here leaves new requests on the Radarr profile"
    echo "\"Hearth · Waiting for the Crucible\", where nothing is ever downloaded for them."
    echo "Uninstall from inside Hearth instead (PCs > Uninstall): it hands them back first."
    echo "Or afterwards: in Seerr, turn \"Enable Automatic Search\" back on and pick your old"
    echo "profile; in Radarr, move any movies on that profile to another one and search them."
    echo ""
  fi
  [[ -d "$home" ]] || fail "Hearth is not installed in $home."
  say "Removing Hearth ($service, in $home)"
  systemctl --user disable --now "$service" 2>/dev/null || true
  rm -f "$units/$service.service"
  systemctl --user daemon-reload
  # Its app menu entry and desktop icon.
  data_home="${XDG_DATA_HOME:-$HOME/.local/share}"
  wl_host="$(sed -E 's#^[a-z]+://##; s#[:/].*$##' "$home/app-url" 2>/dev/null || true)"
  [[ -n "$wl_host" ]] && rm -f "$data_home/applications/chrome-${wl_host}__-Default.desktop"
  rm -f "$data_home/applications/$service.desktop" "$data_home/icons/$service.png" \
    "$(xdg-user-dir DESKTOP 2>/dev/null || echo "$HOME/Desktop")/$service.desktop"
  echo "Stopped Hearth and removed its service ($service) and its app icon."
  echo
  echo "Your Hearth folder is still here: $home (your settings, vault, backups, and the app)."
  case "$(ask "Delete it too? This cannot be undone. [y/N]" n)" in
    [yY]*) rm -rf "$home" && echo "Deleted $home." ;;
    *) echo "Kept $home. Running the installer again brings Hearth back with everything in it." ;;
  esac
  exit 0
fi

for tool in curl tar sha256sum; do
  command -v "$tool" >/dev/null || fail "Hearth's installer needs '$tool'. Install it (for example: sudo apt install $tool) and run this again."
done
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

say "Hearth installer"
echo "Hearth goes in:  $home"
update=""
if [[ -f "$app/RELEASE" ]]; then
  update=1
  echo "Already installed: $(sed -n 's/^version=//p' "$app/RELEASE"). This updates it, keeping your data and settings."
fi

# --- Node.js 24 ---------------------------------------------------------------------------------
node_ok() { command -v node >/dev/null && (($(node -p 'process.versions.node.split(".")[0]') >= 24)); }
own_node="$home/node"
[[ -x "$own_node/bin/node" ]] && export PATH="$own_node/bin:$PATH"
# Hearth's own Node.js (not one the system has) follows Node's security releases: on every
# install or update it moves to the newest Node.js 24, checked against nodejs.org's checksums
# (security checklist F12). A Node.js the system provides is the system's to update.
own_in_use() { [[ -x "$own_node/bin/node" && "$(command -v node)" == "$own_node/bin/node" ]]; }
case "$(uname -m)" in
  x86_64) arch=x64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) arch="" ;;
esac
node_base="https://nodejs.org/dist/latest-v24.x"
node_get=""
if ! node_ok; then
  [[ -n "$arch" ]] || fail "No Node.js 24 for this processor ($(uname -m)). Install Node.js 24 yourself, then run this again."
  node_get="install"
elif own_in_use && [[ -n "$arch" ]]; then
  if curl -fsSL "$node_base/SHASUMS256.txt" -o "$work/SHASUMS256.txt" 2>/dev/null; then
    latest="$(grep -o "node-v24[0-9.]*-linux-$arch.tar.xz" "$work/SHASUMS256.txt" | head -1 | sed -E 's/^node-v([0-9.]+)-.*/\1/')"
    have="$("$own_node/bin/node" -p 'process.versions.node')"
    # Only ever newer: sort -V puts the higher version last.
    if [[ -n "$latest" && "$latest" != "$have" && "$(printf '%s\n%s\n' "$have" "$latest" | sort -V | tail -1)" == "$latest" ]]; then
      node_get="update"
    fi
  else
    echo "(could not check for a newer Node.js 24; keeping $("$own_node/bin/node" -v))"
  fi
fi
if [[ -n "$node_get" ]]; then
  if [[ "$node_get" == install ]]; then
    say "Getting Node.js 24 (just for Hearth, in $own_node)"
  else
    say "Updating Hearth's Node.js $("$own_node/bin/node" -v) to the newest Node.js 24"
  fi
  [[ -f "$work/SHASUMS256.txt" ]] || curl -fsSL "$node_base/SHASUMS256.txt" -o "$work/SHASUMS256.txt"
  file="$(grep -o "node-v24[0-9.]*-linux-$arch.tar.xz" "$work/SHASUMS256.txt" | head -1)"
  [[ -n "$file" ]] || fail "Could not find Node.js 24 for linux-$arch on nodejs.org."
  curl -fsSL "$node_base/$file" -o "$work/$file"
  (cd "$work" && grep " $file\$" SHASUMS256.txt | sha256sum -c --quiet -) || fail "The Node.js download did not match its checksum; nothing was installed."
  if [[ -z "$dry_run" ]]; then
    # Unpacked into the work folder first, then swapped in: a failed unpack keeps the old one.
    mkdir -p "$work/node-new"
    tar -xJf "$work/$file" -C "$work/node-new" --strip-components=1
    "$work/node-new/bin/node" -v >/dev/null || fail "The new Node.js does not run; the old one is kept."
    if [[ -d "$own_node" ]]; then mv "$own_node" "$work/node-old"; fi
    mv "$work/node-new" "$own_node"
    export PATH="$own_node/bin:$PATH"
  else
    echo "(dry run: would unpack $file into $own_node)"
  fi
fi
node_ok || [[ -n "$dry_run" ]] || fail "Node.js 24 is still missing."
command -v node >/dev/null && echo "Node.js $(node -v)"

# --- The release ----------------------------------------------------------------------------------
say "Downloading Hearth"
version="${HEARTH_VERSION:-}"
channel="$(choose_channel)"
# Stable: releases marked stable (GitHub's non-prerelease ones). Fast: every published release.
use_gh=""
command -v gh >/dev/null && gh auth status >/dev/null 2>&1 && use_gh=1
if [[ -n "$version" ]]; then
  tag="v${version#v}"
elif [[ -n "$use_gh" ]]; then
  # The highest version (the list is in the order releases were made): Hearth releases only
  # (other releases, like the voices, have other names), never a draft.
  pick='.[] | select((.isDraft | not) and (.tagName | test("^v[0-9]+[.][0-9]+[.][0-9]+$")))'
  [[ "$channel" == stable ]] && pick="$pick | select(.isPrerelease | not)"
  tag="$(gh release list -R "$REPO" --limit 100 --json tagName,isDraft,isPrerelease -q "$pick | .tagName" | sort -V | tail -1)"
elif [[ "$channel" == stable ]]; then
  # A public repository needs no sign-in. GitHub's "latest" is never a prerelease or a draft.
  tag="$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" 2>/dev/null | grep -o '"tag_name": *"[^"]*"' | head -1 | cut -d'"' -f4 || true)"
else
  # The public list never shows drafts to someone signed out.
  tag="$(curl -fsSL "https://api.github.com/repos/$REPO/releases?per_page=100" 2>/dev/null | grep -o '"tag_name": *"v[0-9]*\.[0-9]*\.[0-9]*"' | cut -d'"' -f4 | sort -V | tail -1 || true)"
fi
[[ -n "$tag" ]] || fail "Could not find a Hearth release. Check this machine can reach github.com, then run this again."
version="${tag#v}"
echo "Channel: $channel (Hearth $version)"
# An update never moves to an older release on its own (a fast install run again on stable).
if [[ -z "${HEARTH_VERSION:-}" && -f "$app/RELEASE" ]]; then
  have="$(sed -n 's/^version=//p' "$app/RELEASE")"
  if [[ -n "$have" && "$have" != "$version" && "$(printf '%s\n%s\n' "$have" "$version" | sort -V | tail -1)" == "$have" ]]; then
    echo "This Hearth ($have) is newer than the newest $channel release ($version), so it stays as it is."
    echo "To follow every release, run this again with HEARTH_CHANNEL=fast."
    exit 0
  fi
fi
if [[ -n "${HEARTH_ARCHIVE:-}" ]]; then
  # An update Hearth started: the archive it already downloaded and checked against GitHub's
  # build attestation (security checklist F24). Its checksum is still checked below.
  [[ -f "$HEARTH_ARCHIVE" && -f "$HEARTH_ARCHIVE.sha256" ]] || fail "The checked archive is missing ($HEARTH_ARCHIVE)."
  cp "$HEARTH_ARCHIVE" "$HEARTH_ARCHIVE.sha256" "$work/"
elif [[ -n "$use_gh" ]]; then
  gh release download "$tag" -R "$REPO" -p 'hearth-*-linux.tar.gz*' -D "$work"
else
  urls="$(curl -fsSL "https://api.github.com/repos/$REPO/releases/tags/$tag" 2>/dev/null | grep -o '"browser_download_url": *"[^"]*linux.tar.gz[^"]*"' | cut -d'"' -f4 || true)"
  [[ -n "$urls" ]] || fail "Could not download Hearth. Check this machine can reach github.com, then run this again."
  for u in $urls; do curl -fsSL "$u" -o "$work/$(basename "$u")"; done
fi
archive="$(ls "$work"/hearth-*-linux.tar.gz | head -1)"
(cd "$work" && sha256sum -c --quiet "$(basename "$archive").sha256") || fail "The download did not match its checksum; nothing was installed."
tar -xzf "$archive" -C "$work"
fresh="$(find "$work" -maxdepth 1 -type d -name 'hearth-*-linux' | head -1)"
echo "Hearth $(sed -n 's/^version=//p' "$fresh/RELEASE")"

# --- Settings: kept on an update; a new install asks one question --------------------------------
envfile="$home/hearth.env"
if [[ -z "$update" || ! -f "$envfile" ]]; then
  network="$(choose_network)"
  port="${HEARTH_PORT:-7600}"
  # Another program already on that port: take the next free one.
  while (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; do port=$((port + 1)); done
  host=127.0.0.1
  [[ "$network" == yes ]] && host=0.0.0.0
else
  port="$(sed -n 's/^DC_PORT=//p' "$envfile")"
fi

if [[ -n "$dry_run" ]]; then
  echo "(dry run: would put Hearth in $app, run it as the user service '$service' on port ${port:-?},"
  echo " keep its data in $home/data, and start it now and with the machine)"
  exit 0
fi

# --- Install ----------------------------------------------------------------------------------------
say "Installing"
mkdir -p "$home/data" "$home/keys" "$home/backups" "$units"
chmod 700 "$home/data" "$home/keys" "$home/backups"
systemctl --user stop "$service" 2>/dev/null || true
rm -rf "$home/app.previous"
[[ -d "$app" ]] && mv "$app" "$home/app.previous"
mv "$fresh" "$app"

if [[ -z "$update" || ! -f "$envfile" ]]; then
  claude_path="$(command -v claude || true)"
  [[ -z "$claude_path" && -x "$HOME/.local/bin/claude" ]] && claude_path="$HOME/.local/bin/claude"
  cat >"$envfile" <<ENV
NODE_ENV=production
DC_FIRST_START=empty
DC_HOST=$host
DC_PORT=$port
DC_DATA_DIR=$home/data
DC_KEY_DIR=$home/keys
DC_BACKUP_DIR=$home/backups
${claude_path:+DC_CLAUDE_PATH=$claude_path}
ENV
  chmod 600 "$envfile"
fi
cat >"$home/install.json" <<JSON
{ "kind": "linux-user-service", "home": "$home", "service": "$service", "channel": "$channel" }
JSON
# A join link from your Hearth's "Add a PC": Hearth joins with it when it starts.
if [[ -n "${HEARTH_JOIN:-}" ]]; then
  printf '%s\n' "$HEARTH_JOIN" >"$home/data/join-link"
  chmod 600 "$home/data/join-link"
fi

node_bin="$(command -v node)"
cat >"$units/$service.service" <<UNIT
[Unit]
Description=Hearth ($service)
After=network-online.target

[Service]
Type=simple
WorkingDirectory=$app
EnvironmentFile=$envfile
Environment="PATH=$(dirname "$node_bin"):$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"
ExecStart=$node_bin apps/server/dist/index.js
Restart=on-failure
RestartSec=5
# Stopping signals Hearth only, so an answer being written can finish (up to a minute).
KillMode=mixed
TimeoutStopSec=90

[Install]
WantedBy=default.target
UNIT
systemctl --user daemon-reload
systemctl --user enable "$service" >/dev/null 2>&1
# The copy of the database Hearth saves before an update changes it (named in this file).
snapshot_before="$(cat "$home/data/last-update-snapshot" 2>/dev/null || true)"
systemctl --user restart "$service"

# Keep running while nobody is signed in (a server, or after a restart): once per account.
if [[ "$(loginctl show-user "$USER" -p Linger --value 2>/dev/null)" != yes ]]; then
  if ! loginctl enable-linger "$USER" 2>/dev/null; then
    echo "So Hearth also runs when nobody is signed in, it asks for your password once:"
    sudo loginctl enable-linger "$USER" || echo "Skipped: Hearth runs while you are signed in."
  fi
fi

say "Starting"
# Up means answering AND not reporting its database down (the body says "down"; the code stays 200).
healthy() {
  local body
  body="$(curl -sf "http://127.0.0.1:$port/api/health")" || return 1
  [[ "$body" != *'"status":"down"'* ]]
}
for _ in $(seq 1 60); do
  healthy && break
  sleep 1
done
if ! healthy; then
  journalctl --user -u "$service" -n 30 --no-pager 2>/dev/null || true
  if [[ -d "$home/app.previous" ]]; then
    systemctl --user stop "$service" || true
    rm -rf "$app"
    mv "$home/app.previous" "$app"
    # This update had already changed the database: put back the copy saved just before, so the
    # previous version gets the database it knows. The changed one is kept beside it.
    snapshot_after="$(cat "$home/data/last-update-snapshot" 2>/dev/null || true)"
    if [[ -n "$snapshot_after" && "$snapshot_after" != "$snapshot_before" && -f "$snapshot_after" ]]; then
      db="$home/data/dragon-control.db"
      mv "$db" "$db.failed-update" 2>/dev/null || true
      rm -f "$db-wal" "$db-shm"
      cp "$snapshot_after" "$db"
      chmod 600 "$db"
      echo "Put the database back as it was before this update (the changed one is $db.failed-update)."
    fi
    systemctl --user restart "$service" || true
    echo "Put the previous version back and started it."
  fi
  fail "Hearth did not start. The messages above say why."
fi
rm -rf "$home/app.previous"

# --- The admin helper: set up here only when HEARTH_HELPER=yes. Otherwise Hearth asks inside its
# plan page, with the reason, the first time a plan needs Docker or Tailscale (and shows the
# official install command instead, for anyone who would rather run it themselves). It is a
# root-owned program with a fixed list of operations (docs/ELEVATED_EXECUTOR.md).
helper_cfg=/etc/hearth/elevation.json
if [[ -z "$dry_run" && -z "${HEARTH_JOIN:-}" ]] && ! grep -qs '"docker.install"' "$helper_cfg"; then
  if [[ "$(choose_helper)" == yes ]]; then
    if [[ -f "$helper_cfg" ]]; then helper_args=(--add-operation build)
    else helper_args=(--operations docker.install,tailscale.install); fi
    sudo bash "$app/deploy/linux/install-elevation.sh" --service "$service" --user-service "${helper_args[@]}" \
      || echo "The admin helper was not set up. Hearth works without it; its plan page shows how to add it later."
    echo "Admin helper: yes"
  else
    echo "Admin helper: not set up. If a plan needs Docker or Tailscale, Hearth's plan page asks then."
  fi
fi
if ! id -nG | grep -qw docker && command -v docker >/dev/null; then
  echo "Note: your account is not in the docker group, so Hearth can't see your containers yet."
  echo "To let it: sudo usermod -aG docker $USER, then sign out and back in, then: systemctl --user restart $service"
fi

# --- The Hearth app: its own window (no tabs or address bar), from the app menu and the desktop ----
# A joined PC opens your main Hearth, where its projects and systems are.
app_url="http://localhost:$port"
if [[ -n "${HEARTH_JOIN:-}" ]]; then
  app_url="$(printf '%s' "$HEARTH_JOIN" | sed -E 's#^(https?://[^/]+).*#\1#')"
elif [[ -f "$home/app-url" ]]; then
  app_url="$(cat "$home/app-url")"
fi
printf '%s\n' "$app_url" >"$home/app-url"
data_home="${XDG_DATA_HOME:-$HOME/.local/share}"
mkdir -p "$data_home/applications" "$data_home/icons"
cp "$app/apps/web/dist/icon-512.png" "$data_home/icons/$service.png" 2>/dev/null || true
cat >"$home/open-hearth" <<'OPEN'
#!/usr/bin/env bash
# Opens Hearth in its own window, in the first Chromium-family browser found; else the default one.
# Its own browser profile makes it its own app: the taskbar shows Hearth's icon (it can be pinned)
# instead of filing the window under the browser. Signing in there is remembered there.
dir="$(dirname "$(readlink -f "$0")")"
url="${1:-$(cat "$dir/app-url")}"
# A hearth://open/<page> link (Hearth in a browser tab on this PC, "Open the Hearth app"): Hearth's
# own address and that page. Only a plain page path is kept; anything else opens Hearth's start.
case "$url" in
  # hearth://browse/?u=<address>: another site, from Hearth's window, opens in the default browser,
  # where the person's sign-ins are (Hearth's window has its own profile). http(s) only.
  hearth://browse*)
    u="${url#*[?&]u=}"
    u="${u%%&*}"
    u="$(printf '%b' "${u//%/\\x}")"
    [[ "$u" =~ ^https?://[^[:space:]]+$ ]] && exec xdg-open "$u"
    exit 0
    ;;
  # hearth://helper: Hearth's Install button (12-05: a beginner was told to paste a sudo command
  # into a terminal). The desktop's own password box asks, then this install's own helper setup
  # runs with its fixed list. Nothing is taken from the link but its name.
  hearth://helper*)
    svc="$(sed -n 's/.*"service": *"\([^"]*\)".*/\1/p' "$dir/install.json" 2>/dev/null)"
    svc="${svc:-hearth}"
    [[ "$svc" =~ ^[A-Za-z0-9_.-]+$ ]] || exit 1
    command -v pkexec >/dev/null || exit 1
    if grep -qs '"docker.install"' /etc/hearth/elevation.json; then exit 0; fi
    if [[ -f /etc/hearth/elevation.json ]]; then ops=(--add-operation build)
    else ops=(--operations docker.install,tailscale.install); fi
    exec pkexec /bin/bash "$dir/app/deploy/linux/install-elevation.sh" --service "$svc" --user-service "${ops[@]}"
    ;;
  hearth:*)
    page="${url#hearth://open}"
    [[ "$page" =~ ^/[A-Za-z0-9/_.?=\&%-]*$ ]] || page=""
    url="$(cat "$dir/app-url")$page"
    ;;
esac
# Marks Hearth's own window, so Hearth knows it is not a browser tab (never the fallback tab).
case "$url" in *\?*) own="$url&window=app" ;; *) own="$url?window=app" ;; esac
for b in google-chrome google-chrome-stable chromium chromium-browser microsoft-edge microsoft-edge-stable brave-browser; do
  command -v "$b" >/dev/null && exec "$b" --user-data-dir="$dir/app-window" --no-first-run --no-default-browser-check --autoplay-policy=no-user-gesture-required --class=Hearth --app="$own"
done
exec xdg-open "$url"
OPEN
chmod +x "$home/open-hearth"
cat >"$data_home/applications/$service.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Hearth
Comment=Your homelab, with Ember
Exec=$home/open-hearth %u
Icon=$data_home/icons/$service.png
Terminal=false
Categories=System;
StartupWMClass=Hearth
MimeType=x-scheme-handler/hearth;
DESKTOP
desktop_dir="$(xdg-user-dir DESKTOP 2>/dev/null || echo "$HOME/Desktop")"
if [[ -d "$desktop_dir" ]]; then
  cp "$data_home/applications/$service.desktop" "$desktop_dir/$service.desktop"
  chmod +x "$desktop_dir/$service.desktop"
  gio set "$desktop_dir/$service.desktop" metadata::trusted true 2>/dev/null || true
fi
# On Wayland the taskbar knows Chrome's app window by Chrome's own name for it, not --class:
# a hidden entry by that name gives the window Hearth's icon, not a generic one (11-22).
wl_host="$(printf '%s' "$app_url" | sed -E 's#^[a-z]+://##; s#[:/].*$##')"
cat >"$data_home/applications/chrome-${wl_host}__-Default.desktop" <<WAYLAND
[Desktop Entry]
Type=Application
Name=Hearth
Exec=$home/open-hearth
Icon=$data_home/icons/$service.png
NoDisplay=true
WAYLAND
update-desktop-database "$data_home/applications" 2>/dev/null || true
# hearth:// links open this Hearth's own window: Hearth in a browser tab on this PC offers
# "Open the Hearth app" (11-22, the owner: nothing told a beginner an app landed on their PC).
xdg-mime default "$service.desktop" x-scheme-handler/hearth 2>/dev/null || true
echo "Hearth is in your app menu$([[ -d "$desktop_dir" ]] && echo " and on your desktop"): it opens in its own window."

# --- Done ---------------------------------------------------------------------------------------------
if [[ -n "${HEARTH_JOIN:-}" ]]; then
  for _ in $(seq 1 20); do
    [[ -f "$home/data/join-link" ]] || break
    sleep 1
  done
  say "Hearth is installed and joined your Hearth."
  echo "This PC now shows up there, under PCs and devices. Use Hearth from there, on any device."
elif [[ -f "$home/data/setup-code.txt" ]]; then
  link="http://localhost:$port/setup?code=$(cat "$home/data/setup-code.txt")"
  say "Hearth is running. Finish setting it up here:"
  printf '\n    %s\n\n' "$link"
  # In Hearth's own window (the desktop icon's), not a browser tab: setting up and signing in
  # there is remembered there, so the icon opens Hearth ready to use (11-22).
  if [[ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]]; then
    (nohup "$home/open-hearth" "$link" >/dev/null 2>&1 &) || true
  fi
else
  say "Hearth is updated and running. Sign in as usual."
fi
echo "Remove it later with: bash $app/deploy/get.sh --uninstall"
