#!/usr/bin/env bash
# CI only (a throwaway Linux machine, as root): installs the elevated executor for a stand-in
# Hearth service, then proves the real mechanism end to end: systemd socket activation, the
# kernel-enforced scope, the socket's permissions, a signed single-use write the service account
# could not make itself, the owner's passkey (F31: trusted at setup, required for every change,
# never added later by Hearth's account), replay refusal, revert, the chained log, --verify, and
# --uninstall.
set -euo pipefail
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
user_node="$(command -v node)"
# The executor runs as root, so it needs a Node.js only root can change: a root-owned copy here.
install -d -o root -g root -m 0755 /usr/lib/hearth-ci-node
install -o root -g root -m 0755 "$user_node" /usr/lib/hearth-ci-node/node
node_bin=/usr/lib/hearth-ci-node/node
svc=hearth-ci
user=hearth-ci-svc
base=/srv/hearth-ci
file="$base/compose/app/compose.yml"
pass() { echo "ok    $*"; }
fail() {
  echo "FAIL  $*"
  echo "== the executor's own messages"
  journalctl --no-pager -n 80 -u 'hearth-elevated@*' -u hearth-elevated.socket || true
  exit 1
}

id "$user" >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin "$user"
mkdir -p "$base/compose/app" "$base/backups" "$base/data"
printf 'services:\n  app:\n    image: nginx:1.27\n' >"$file"
chown -R root:root "$base"
chmod 0644 "$file"
# The service account must be able to reach the repository (it runs the client from it).
d="$repo"
while [[ "$d" != / ]]; do chmod o+x "$d"; d="$(dirname "$d")"; done
chmod -R o+rX "$repo/scripts" "$repo/apps/server/src/elevated"

unit_with() {
  cat >/etc/systemd/system/$svc.service <<UNIT
[Service]
User=$user
WorkingDirectory=$repo
Environment="DC_SERVICE_BACKUP_DIR=$base/backups"
Environment="DC_DATA_DIR=$base/data"
ExecStart=$1 -e "setInterval(() => {}, 1e9)"
UNIT
  systemctl daemon-reload
}

echo "== a Node.js another account can change is refused"
unit_with "$user_node"
if bash "$repo/deploy/linux/install-elevation.sh" --service "$svc" --root "$base/compose" >/tmp/refused.txt 2>&1; then
  fail "installed with a Node.js the runner account can change"
fi
grep -q "other than root" /tmp/refused.txt || fail "unexpected refusal: $(cat /tmp/refused.txt)"
pass "user-owned Node.js refused"

unit_with "$node_bin"
systemctl start "$svc"

echo "== dry run changes nothing"
bash "$repo/deploy/linux/install-elevation.sh" --service "$svc" --root "$base/compose" --dry-run >/tmp/dry.txt 2>&1 || { cat /tmp/dry.txt; fail "dry run"; }
grep -q "would write /etc/hearth/elevation.json" /tmp/dry.txt || fail "dry run did not describe the scope"
[[ ! -e /etc/hearth/elevation.json ]] || fail "dry run wrote the scope"
pass "dry run"

echo "== install, trusting the owner's passkey that Hearth offers"
passkey=/tmp/hearth-ci-passkey.json
passkey_id="$("$node_bin" "$repo/scripts/elevation-ci-client.ts" - - "$passkey" passkey "$base/data/root-passkeys.json")"
chown "$user" "$passkey"
bash "$repo/deploy/linux/install-elevation.sh" --service "$svc" --root "$base/compose" </dev/null >/tmp/install.txt 2>&1 || { cat /tmp/install.txt; fail "install"; }
grep -q "Trusted for root actions: CI passkey" /tmp/install.txt || { cat /tmp/install.txt; fail "the passkey was not trusted"; }
grep -qF -- "$passkey_id" /etc/hearth/owner-keys.json || fail "owner-keys.json lacks the passkey"
[[ "$(stat -c %U:%a /etc/hearth/owner-keys.json)" == "root:644" ]] || fail "owner-keys.json not root's"
bash "$repo/deploy/linux/install-elevation.sh" --service "$svc" --verify || fail "verify"
pass "installed and verified, passkey trusted"

client() { sudo -u "$user" "$node_bin" "$repo/scripts/elevation-ci-client.ts" /run/hearth/elevated.sock /etc/hearth/elevation.key "$passkey" "$@"; }

echo "== the service account cannot write the file itself"
if sudo -u "$user" bash -c "echo x >> '$file'" 2>/dev/null; then fail "it could write directly"; fi
pass "direct write refused by the system"

echo "== Hearth's key alone is not enough: no passkey signature, nothing written"
if out="$(client unsigned "$file" app $'services: {}\n')"; then fail "wrote without the passkey: $out"; fi
echo "$out" | grep -q "no passkey signature" || fail "unexpected answer: $out"
grep -q "nginx:1.27" "$file" || fail "the file changed"
pass "unsigned write refused"

echo "== an approved write through the executor"
new=$'services:\n  app:\n    image: nginx:1.28\n'
out="$(client write "$file" app "$new")" || fail "write: $out"
echo "$out"
printf '%s' "$new" | cmp -s - "$file" || fail "content not written as approved"
[[ "$(stat -c %U:%a "$file")" == "root:644" ]] || fail "owner or mode changed: $(stat -c %U:%a "$file")"
backup="$(echo "$out" | "$node_bin" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).backup))')"
receipt="$(echo "$out" | "$node_bin" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).receipt))')"
[[ "$(stat -c %U "$base/backups/$backup")" == root ]] || fail "backup not root-owned"
pass "written, verified, backed up ($backup)"

echo "== replaying the same authorization is refused"
if out="$(client replay)"; then fail "replay ran: $out"; fi
echo "$out" | grep -q "already used" || fail "unexpected replay answer: $out"
pass "replay refused"

echo "== outside the scope is refused"
if out="$(client write /etc/hostname x "x")"; then fail "wrote outside the scope: $out"; fi
pass "outside scope refused: $out"

echo "== revert puts it back"
client revert "$receipt" || fail "revert"
grep -q "nginx:1.27" "$file" || fail "not put back"
pass "reverted"

echo "== the log"
"$node_bin" /usr/local/libexec/hearth/hearth-elevated.mjs --config /etc/hearth/elevation.json --verify-log | grep -q '"records"' || fail "log"
lsattr /var/log/hearth/elevated.jsonl 2>/dev/null || true
pass "log chain intact"

echo "== widening the scope; a passkey Hearth's account adds later is not trusted"
mkdir -p "$base/other"
"$node_bin" "$repo/scripts/elevation-ci-client.ts" - - /tmp/hearth-ci-other.json passkey "$base/data/root-passkeys.json" >/dev/null
bash "$repo/deploy/linux/install-elevation.sh" --service "$svc" --add-root "$base/other" </dev/null >/dev/null
grep -q "$base/other" /etc/hearth/elevation.json || fail "scope not widened"
grep -q "$base/other" /etc/systemd/system/hearth-elevated@.service || fail "unit not widened"
grep -qF -- "$passkey_id" /etc/hearth/owner-keys.json || fail "the owner's passkey was dropped"
[[ "$("$node_bin" -p 'JSON.parse(require("fs").readFileSync("/etc/hearth/owner-keys.json","utf8")).length')" == 1 ]] || fail "a passkey was added without the owner"
pass "scope widened, still only the owner's passkey"

echo "== Drive Health: switched on together, drives readable only, and only then"
unit=/etc/systemd/system/hearth-elevated@.service
grep -q "DeviceAllow=block-sd" "$unit" && fail "drive access before Drive Health was on"
bash "$repo/deploy/linux/install-elevation.sh" --service "$svc" --add-operation drive-health </dev/null >/dev/null
for op in drive.health.read drive.health.list drive.test drive.speed drive.monitor; do
  grep -q "\"$op\"" /etc/hearth/elevation.json || fail "$op not switched on"
done
grep -q "DevicePolicy=closed" "$unit" || fail "Drive Health unit does not close other devices"
grep -q "DeviceAllow=block-sd r$" "$unit" || fail "Drive Health unit may do more than read drives"
grep -q "CAP_SYS_RAWIO" "$unit" || fail "Drive Health unit cannot send SMART commands"
grep -q "DevicePolicy=auto" "$unit" && fail "Drive Health gave write access to drives"
pass "Drive Health on, drives read-only"

echo "== RAID operations: switched on together, and only then may the unit write to drives"
grep -q "DevicePolicy=auto" /etc/systemd/system/hearth-elevated@.service && fail "drive access before RAID was on"
bash "$repo/deploy/linux/install-elevation.sh" --service "$svc" --add-operation raid >/dev/null
for op in raid.member raid.sync raid.speed raid.grow raid.create zfs.member zfs.create btrfs.member btrfs.balance snapraid.run storage.read; do
  grep -q "\"$op\"" /etc/hearth/elevation.json || fail "$op not switched on"
done
grep -q "DevicePolicy=auto" /etc/systemd/system/hearth-elevated@.service || fail "RAID unit has no drive access"
grep -q "ProtectKernelTunables=no" /etc/systemd/system/hearth-elevated@.service || fail "RAID unit cannot write md files"
grep -q -- "-/etc/zfs" /etc/systemd/system/hearth-elevated@.service || fail "RAID unit cannot update the ZFS pool cache"
pass "RAID operations on"

echo "== uninstall"
bash "$repo/deploy/linux/install-elevation.sh" --service "$svc" --uninstall
[[ ! -e /run/hearth/elevated.sock ]] || fail "socket still there"
[[ -f /var/log/hearth/elevated.jsonl ]] || fail "log not kept"
pass "uninstalled, log kept"

echo "== Admin rights for Ember: Hearth's own switch, through a real sudo"
# Settings, Security, Admin rights for Ember runs this same setup with the password of the account
# Hearth runs as. Here: an account with a password and sudo rights, and the very code the switch
# uses to start sudo (apps/server/src/admin/admin-rights-sudo.ts), against the real thing.
# This part makes an account that may use sudo. Only ever on a CI machine that is thrown away
# afterwards: on anything else it is skipped, so no real computer is left with such an account.
if [[ "${GITHUB_ACTIONS:-}" != "true" ]]; then
  echo "skipped: the real-sudo check makes a sudo account, so it runs on GitHub's CI machines only"
  exit 0
fi
admin=hearth-ci-admin
password_file=""
# Whatever happens next, the account, its sudo rights and its password file are gone at the end.
admin_cleanup() {
  rm -f /etc/sudoers.d/hearth-ci-admin "${password_file:-}"
  pkill -KILL -u "$admin" 2>/dev/null || true
  userdel --remove "$admin" 2>/dev/null || true
}
trap admin_cleanup EXIT
# A password nobody knows, new each run, with characters a shell would act on: it must reach sudo
# exactly as typed.
admin_password="ci $(head -c 18 /dev/urandom | base64) \"\$(id)\" \`w0rd\` \\ end"
id "$admin" >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$admin"
printf '%s:%s\n' "$admin" "$admin_password" | chpasswd
printf '%s ALL=(ALL) ALL\n' "$admin" >/etc/sudoers.d/hearth-ci-admin
chmod 0440 /etc/sudoers.d/hearth-ci-admin
chmod -R o+rX "$repo/apps/server/src/admin" "$repo/apps/server/dist-elevated" "$repo/deploy"
[[ ! -e /etc/hearth/elevation.json ]] || fail "the executor should be uninstalled before this part"
# The test is handed the password in a file only that account can read: never in an argument or
# the environment, which is exactly what it then checks for.
password_file="$(mktemp)"
printf '%s' "$admin_password" >"$password_file"
chown "$admin" "$password_file"
chmod 0600 "$password_file"
runuser -u "$admin" -- "$node_bin" "$repo/scripts/admin-rights-ci.ts" \
  "$repo/deploy/linux/install-elevation.sh" "$svc" "$base/compose" "$password_file" \
  || fail "Hearth's switch through a real sudo"
[[ ! -e /run/hearth/elevated.sock ]] || fail "socket still there after the switch removed the helper"
pass "the switch's own sudo path: wrong password refused, right one installs and removes, nothing restarted"
