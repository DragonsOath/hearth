#!/bin/sh
# Starts Hearth in its image as PUID:PGID (Unraid's apps use 99:100), not root, with the group
# that owns the Docker socket when one is mounted, so Hearth reaches Docker without running as
# root. HOME is in the data folder, so Claude Code's install and sign-in survive image updates.
set -eu

uid="${PUID:-1000}"
gid="${PGID:-1000}"
data="${DC_DATA_DIR:-/data}"
export HOME="$data/home"
export PATH="$HOME/.local/bin:$PATH"
mkdir -p "$HOME"

# PUID=0 keeps root, for setups that want it.
if [ "$uid" = "0" ]; then
  exec "$@"
fi

# The data folder belongs to the account Hearth runs as (changed only when it doesn't already).
if [ "$(stat -c %u "$data")" != "$uid" ] || [ "$(stat -c %u "$HOME")" != "$uid" ]; then
  chown -R "$uid:$gid" "$data"
fi

sock="${DOCKER_HOST:-unix:///var/run/docker.sock}"
sock="${sock#unix://}"
docker_group=""
if [ -S "$sock" ]; then
  docker_group="$(stat -c %g "$sock")"
else
  echo "Hearth: no Docker socket at $sock, so Hearth can't see your containers. Mount /var/run/docker.sock to give it that." >&2
fi

# Claude Code (Ember's engine), installed once into the data folder by Anthropic's own installer.
# CLAUDE_CODE=no skips it; Hearth's AI Agent page signs it in.
if [ "${CLAUDE_CODE:-install}" != "no" ] && [ ! -x "$HOME/.local/bin/claude" ]; then
  (setpriv --reuid="$uid" --regid="$gid" --clear-groups -- sh -c \
    'curl -fsSL https://claude.ai/install.sh | bash' >"$data/claude-install.log" 2>&1 ||
    echo "Hearth: Claude Code did not install (see $data/claude-install.log); the AI Agent page says how to add it." >&2) &
fi

if [ -n "$docker_group" ]; then
  exec setpriv --reuid="$uid" --regid="$gid" --groups="$docker_group" -- "$@"
fi
exec setpriv --reuid="$uid" --regid="$gid" --clear-groups -- "$@"
