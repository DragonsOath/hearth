# Backups and restoring

What Hearth backs up, the keys you must keep yourself, and how to get everything back on a new
machine. The procedure below is checked by a test ("restores on a new machine from a backup and
the saved vault key" in `apps/server/src/app.test.ts`).

## What a backup holds

Every night after 03:00 (and on **Back up now**), Hearth copies its whole database: settings,
services, the homelab memory and journal, plans and their history, the audit log, and the vault
(secrets are stored encrypted). The copy is checked before it is kept.

| Where | What | Kept |
|---|---|---|
| `DC_BACKUP_DIR` (default `<home>/backups`) | `dragon-control-YYYY-MM-DD-HHMMSS.db`, a plain SQLite copy (owner-only file) | the newest of each of the last 14 days, plus the newest 3 |
| `DC_BACKUP_COPY_DIR` (optional) | the same files on a second disk | the same |
| Off-machine (optional, `DC_OFFSITE_NAME`) | `.dcbak` files encrypted with the backup key, fetched by another machine | until that machine confirms it has them |
| `DC_BACKUP_DIR/before-update/` | a copy taken just before an update changes the database | the last 3 |

## The keys a backup does not hold

Keep these somewhere safe (a password manager), away from the machine. Settings, Backups,
**Keys to keep safe** shows them after you confirm it's you.

| Key | Opens | Without it |
|---|---|---|
| Your **password** (or **recovery key**) | You, and secrets you marked protected | Use the recovery key; without both, protected secrets are lost |
| **Vault key** (`vault.key` in `DC_KEY_DIR`; Linux and Docker) | Background secrets (API keys Hearth uses on its own) | Hearth makes a new key at start and can't open the old background secrets: you enter those app keys again |
| **Backup key** (`backup.key` in `DC_KEY_DIR`) | Off-machine `.dcbak` copies | Off-machine copies can't be opened |

**Windows:** background secrets are sealed by Windows for your account on that PC (DPAPI), so there
is no vault key file to save. A restore on another PC or account can't open them: you enter those
app keys again (Hearth shows which secrets can't be opened). This is a known limitation; see
[ENGINEERING.md](ENGINEERING.md).

**Docker:** the database, the keys and the backups all live in the `/data` volume. Back up the
volume to somewhere else, or set `DC_BACKUP_COPY_DIR` to a mount on another disk.

## Restoring on a new machine

1. Install Hearth the usual way, then stop it:
   Linux `systemctl --user stop hearth`; Windows `& "$env:LOCALAPPDATA\Hearth\hearth.ps1" stop`;
   Docker `docker stop hearth`.
2. If your copy is an off-machine `.dcbak`, open it with the backup key first:
   ```sh
   node apps/server/dist/tools-cli.js decrypt dragon-control-2026-12-01-030000.dcbak restored.db --key-file backup.key
   ```
   (run it in Hearth's app folder, using the Node.js Hearth installed; `backup.key` holds the key
   text from Keys to keep safe). It checks the result and says if it isn't sound.
3. Copy the backup over the database: `DC_DATA_DIR/dragon-control.db`. Delete
   `dragon-control.db-wal` and `dragon-control.db-shm` beside it if they exist.
4. Put the saved keys back in `DC_KEY_DIR` before starting: the vault key as `vault.key` and the
   backup key as `backup.key`, each holding just the key text, readable only by you
   (`chmod 600` on Linux).
5. Start Hearth and sign in with your password (or your recovery key). Check Settings, Vault:
   any secret that can't be opened is listed, so you can enter it again.

## Rolling back an update

See [INSTALL_RELEASE.md](INSTALL_RELEASE.md#rolling-back): the installer does it on its own when an
update fails to start, and the steps to do it by hand are there.
