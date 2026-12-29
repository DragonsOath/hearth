import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SERVER_ROOT } from "../config";
import {
  SNAPSHOT_POINTER,
  openDatabase,
  pendingMigrations,
  runMigrations,
  snapshotBeforeMigrating,
} from "./client";

const realMigrations = path.join(SERVER_ROOT, "drizzle");
const cleanup: (() => void)[] = [];

afterEach(() => {
  for (const fn of cleanup.splice(0).reverse()) fn();
});

/** A copy of the migrations folder containing only the first `count` migrations. */
function migrationsUpTo(count: number): string {
  const dir = mkdtempSync(path.join(tmpdir(), "dc-mig-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(realMigrations, dir, { recursive: true });
  const journalPath = path.join(dir, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: unknown[] };
  journal.entries = journal.entries.slice(0, count);
  writeFileSync(journalPath, JSON.stringify(journal));
  return dir;
}

function scalar(handle: ReturnType<typeof openDatabase>, sql: string): unknown {
  const row = handle.sqlite.prepare(sql).get() as Record<string, unknown>;
  return Object.values(row)[0];
}

describe("migrations", () => {
  it("upgrades an M2 database without losing rows that reference rebuilt tables", async () => {
    const handle = openDatabase(":memory:");
    cleanup.push(() => handle.close());
    await runMigrations(handle, migrationsUpTo(2)); // the M2 schema

    handle.sqlite.exec(`
      INSERT INTO hosts (id, name, role, os, address, cpu_model, cpu_cores, cpu_usage_pct,
        mem_total_gb, mem_used_gb, uptime_hours, connection, docker, health, last_seen_at)
        VALUES ('h1', 'Host', 'Server', 'Linux', '10.0.0.1', 'CPU', 4, 1, 8, 1, 1, 'agent', 1, 'healthy', '2026-01-01T00:00:00Z');
      INSERT INTO services (id, name, category, host_id, kind, local_url, health, uptime_pct, autonomy_area)
        VALUES ('web', 'Web', 'Media', 'h1', 'container', 'http://10.0.0.1:80', 'healthy', 99.9, 'media'),
               ('proxy', 'Proxy', 'Network', 'h1', 'container', 'http://10.0.0.1:443', 'healthy', 99.9, 'proxy');
      INSERT INTO service_dependencies (service_id, depends_on_id) VALUES ('web', 'proxy');
      INSERT INTO incidents (id, title, severity, status, opened_at, summary, handled_by, service_id)
        VALUES ('i1', 'Down', 'warning', 'resolved', '2026-01-01T00:00:00Z', 'x', 'runbook', 'web');
    `);

    await runMigrations(handle, realMigrations); // upgrade to current

    expect(scalar(handle, "SELECT count(*) FROM services")).toBe(2);
    expect(scalar(handle, "SELECT count(*) FROM service_dependencies")).toBe(1);
    expect(scalar(handle, "SELECT service_id FROM incidents WHERE id = 'i1'")).toBe("web");
    expect(scalar(handle, "SELECT local_url FROM services WHERE id = 'web'")).toBe(
      "http://10.0.0.1:80",
    );
    expect(scalar(handle, "SELECT proxy_service_id FROM services WHERE id = 'web'")).toBeNull();
    // Enforcement is back on after migrating.
    expect(scalar(handle, "PRAGMA foreign_keys")).toBe(1);
  });

  it("keeps agent sessions through the M7 rebuild of their table", async () => {
    const handle = openDatabase(":memory:");
    cleanup.push(() => handle.close());
    await runMigrations(handle, migrationsUpTo(11)); // just before M7
    handle.sqlite.exec(`
      INSERT INTO agent_sessions (id, at, incident_id, summary, outcome)
        VALUES ('s1', '2026-01-01T00:00:00Z', 'inc-1', 'Restarted FlareSolverr', 'resolved');
    `);
    await runMigrations(handle, realMigrations);
    expect(scalar(handle, "SELECT summary FROM agent_sessions WHERE id = 's1'")).toBe(
      "Restarted FlareSolverr",
    );
    expect(scalar(handle, "SELECT conversation_id FROM agent_sessions WHERE id = 's1'")).toBeNull();
  });

  it("makes conversations from before the memory existed searchable", async () => {
    const handle = openDatabase(":memory:");
    cleanup.push(() => handle.close());
    await runMigrations(handle, migrationsUpTo(12)); // just before the homelab memory
    handle.sqlite.exec(`
      INSERT INTO conversations (id, source, title, status, created_at, updated_at)
        VALUES ('c1', 'voice', 'Plex', 'idle', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z');
      INSERT INTO conversation_messages (conversation_id, role, text, at)
        VALUES ('c1', 'you', 'Plex keeps buffering on the tablet', '2026-10-01T00:00:00Z');
    `);
    await runMigrations(handle, realMigrations);
    expect(
      scalar(handle, "SELECT ref FROM memory_search WHERE memory_search MATCH 'buffering'"),
    ).toBe("c1:1");
  });

  it("is a no-op when already up to date", async () => {
    const handle = openDatabase(":memory:");
    cleanup.push(() => handle.close());
    await runMigrations(handle, realMigrations);
    await expect(runMigrations(handle, realMigrations)).resolves.toBeUndefined();
  });
  it("marks installs claimed before the welcome existed as already through it", async () => {
    const journal = JSON.parse(
      readFileSync(path.join(realMigrations, "meta", "_journal.json"), "utf8"),
    ) as { entries: { tag: string }[] };
    const before = journal.entries.findIndex((e) => e.tag === "0046_onboarding_existing_installs");
    expect(before).toBeGreaterThan(0);
    const owner = `INSERT INTO owner (id, password_hash, recovery_hash, created_at, password_changed_at)
      VALUES (1, 'x', 'y', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`;

    // An owner already there: marked done, so the welcome is never pushed on them.
    const claimed = openDatabase(":memory:");
    cleanup.push(() => claimed.close());
    await runMigrations(claimed, migrationsUpTo(before));
    claimed.sqlite.exec(owner);
    await runMigrations(claimed, realMigrations);
    const done = scalar(claimed, "SELECT value FROM settings WHERE key = 'onboarding_done_at'");
    expect(JSON.parse(String(done))).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    // A brand new installation: nothing set, so its owner is welcomed after claiming it.
    const fresh = openDatabase(":memory:");
    cleanup.push(() => fresh.close());
    await runMigrations(fresh, realMigrations);
    expect(scalar(fresh, "SELECT count(*) FROM settings WHERE key = 'onboarding_done_at'")).toBe(0);
  });
});

describe("season following (migration 0095)", () => {
  it("adds its two tables to an existing install and keeps one row per account, show and season", async () => {
    const handle = openDatabase(":memory:");
    cleanup.push(() => handle.close());
    await runMigrations(handle, migrationsUpTo(95)); // everything before season following
    handle.sqlite.exec(
      "INSERT INTO settings (key, value) VALUES ('instance-name', '\"Home lab\"');",
    );
    expect(scalar(handle, "SELECT count(*) FROM sqlite_master WHERE name = 'season_follows'")).toBe(
      0,
    );
    // Its own (0095) and part two's (0096: each show's next season, each server's row).
    expect(pendingMigrations(handle, realMigrations)).toBe(2);
    await runMigrations(handle, realMigrations);
    expect(scalar(handle, "SELECT value FROM settings WHERE key = 'instance-name'")).toBe(
      '"Home lab"',
    );

    const insert = (season: number, state: string) =>
      handle.sqlite.exec(`
        INSERT INTO season_follows (service_id, app, account_id, account_name, show_key,
          server_show_id, title, tvdb, season, state, last_played_at, plays, watched, total,
          source, updated_at)
        VALUES ('plex-1', 'plex', '1', 'Alex', 'tvdb:990200', '200', 'Signal Hill', 990200,
          ${season}, '${state}', '2026-12-01T00:00:00.000Z', '{"1":1798000000000}', 1, 3,
          'plex-history', '2026-12-01T00:00:00.000Z');
      `);
    insert(1, "following");
    insert(2, "watching");
    // The same account, show and season twice is one row, never two.
    expect(() => insert(2, "stopped")).toThrow(/UNIQUE|constraint/i);
    expect(scalar(handle, "SELECT count(*) FROM season_follows")).toBe(2);
    handle.sqlite.exec(`
      INSERT INTO season_follow_sync (service_id, cursor, updated_at)
        VALUES ('plex-1', '{"plex":1798000000}', '2026-12-01T00:00:00.000Z');
    `);
    expect(scalar(handle, "SELECT cursor FROM season_follow_sync")).toBe('{"plex":1798000000}');
    expect(
      scalar(
        handle,
        "SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name IN ('season_follows_show_idx', 'season_follows_server_show_idx')",
      ),
    ).toBe(2);
  });

  it("part two (0096) adds a row per show and season, and one row per server's New seasons row", async () => {
    const handle = openDatabase(":memory:");
    cleanup.push(() => handle.close());
    await runMigrations(handle, migrationsUpTo(96)); // part one is there already
    handle.sqlite.exec(`
      INSERT INTO season_follows (service_id, app, account_id, account_name, show_key,
        server_show_id, title, tvdb, season, state, last_played_at, plays, watched, total,
        source, updated_at)
      VALUES ('plex-1', 'plex', '1', 'Alex', 'tvdb:990200', '200', 'Signal Hill', 990200,
        1, 'following', '2026-12-01T00:00:00.000Z', '{"1":1798000000000}', 1, 3,
        'plex-history', '2026-12-01T00:00:00.000Z');
    `);
    expect(pendingMigrations(handle, realMigrations)).toBe(1);
    await runMigrations(handle, realMigrations);
    // What part one kept is untouched.
    expect(scalar(handle, "SELECT count(*) FROM season_follows")).toBe(1);

    const season = (n: number, status: string) =>
      handle.sqlite.exec(`
        INSERT INTO season_news (show_key, season, title, last_followed, status, checked_at,
          updated_at)
        VALUES ('tvdb:990200', ${n}, 'Signal Hill', 1, '${status}',
          '2026-12-29T00:00:00.000Z', '2026-12-29T00:00:00.000Z');
      `);
    season(2, "declined");
    season(3, "ask");
    // One row per show and season: a season is never asked about twice by having two rows.
    expect(() => season(2, "ask")).toThrow(/UNIQUE|constraint/i);
    expect(scalar(handle, "SELECT in_sonarr FROM season_news WHERE season = 3")).toBe(0);
    handle.sqlite.exec(`
      INSERT INTO season_rows (service_id, tiles, updated_at)
        VALUES ('plex-1', '[]', '2026-12-29T00:00:00.000Z');
    `);
    // Not chosen yet: the row is on only where Home rows is already set up.
    expect(scalar(handle, "SELECT enabled FROM season_rows")).toBeNull();
    expect(() =>
      handle.sqlite.exec(
        "INSERT INTO season_rows (service_id, tiles, updated_at) VALUES ('plex-1', '[]', 'x');",
      ),
    ).toThrow(/UNIQUE|constraint/i);
  });
});

describe("a copy of the database before an update changes it", () => {
  it("is taken only when this version has changes to make, holds the old data, and keeps the last three", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "dc-snap-"));
    cleanup.push(() => rmSync(home, { recursive: true, force: true }));
    const dbFile = path.join(home, "dragon-control.db");
    const snapDir = path.join(home, "backups", "before-update");

    // A new install: nothing to protect, so no copy.
    const fresh = openDatabase(dbFile);
    expect(pendingMigrations(fresh, realMigrations)).toBe(0);
    expect(snapshotBeforeMigrating(fresh, realMigrations, snapDir, home)).toBeUndefined();
    await runMigrations(fresh, migrationsUpTo(2));
    fresh.sqlite.exec("CREATE TABLE keep_me (v TEXT); INSERT INTO keep_me VALUES ('old data');");

    // An update with changes to make: a full copy first, and the installer is told where.
    expect(pendingMigrations(fresh, realMigrations)).toBeGreaterThan(0);
    const copy = snapshotBeforeMigrating(fresh, realMigrations, snapDir, home)!;
    expect(readFileSync(path.join(home, SNAPSHOT_POINTER), "utf8").trim()).toBe(copy);
    await runMigrations(fresh, realMigrations);
    expect(pendingMigrations(fresh, realMigrations)).toBe(0);
    expect(snapshotBeforeMigrating(fresh, realMigrations, snapDir, home)).toBeUndefined();
    fresh.close();

    const back = openDatabase(copy);
    expect(scalar(back, "SELECT v FROM keep_me")).toBe("old data");
    expect(scalar(back, "SELECT COUNT(*) FROM __drizzle_migrations")).toBe(2);
    back.close();

    // Only the last three are kept.
    for (let i = 0; i < 4; i++) {
      const h = openDatabase(path.join(home, `older-${i}.db`));
      await runMigrations(h, migrationsUpTo(2));
      snapshotBeforeMigrating(h, realMigrations, snapDir, home);
      h.close();
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(readdirSync(snapDir).filter((f) => f.endsWith(".db"))).toHaveLength(3);
  });
});
