import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { APP_NOTICE_CATEGORIES } from "@dragon-control/core";
import type { Vault } from "../auth/vault";
import { SERVER_ROOT } from "../config";
import { openDatabase, runMigrations, type DbHandle } from "../db/client";
import * as t from "../db/schema";
import { setRouteChannels } from "../store/mutations";
import { setSetting } from "../store/settings";
import { APP_NOTICE_KEEP_MS, APP_NOTICE_MAX, AppNotices, pathOf } from "./app-notices";
import { ensureNotificationCatalog } from "./catalog";
import { Notifier } from "./notifier";
import { PROVIDERS, type Message, type Provider } from "./providers";

/**
 * Notifications in the Hearth app: each phone's own line (what waits, what was shown, what is
 * dropped), and the phone as a destination that What goes where sends to like any other.
 */

const handles: DbHandle[] = [];
afterEach(() => {
  for (const h of handles.splice(0)) h.close();
});

async function database() {
  const handle = openDatabase(":memory:");
  await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
  handles.push(handle);
  await ensureNotificationCatalog(handle.db);
  return handle;
}

const note = (title: string): Message => ({ title, lines: ["What happened."], severity: "info" });

describe("a phone's line of notifications", () => {
  it("hands over what came after the last one shown, and never the same one twice", async () => {
    const handle = await database();
    const line = new AppNotices(handle);
    await line.add("app-1", note("One"), "critical", "/incidents/a");
    await line.add("app-1", note("Two"), "needs-you", "/");
    // Another phone's line is its own.
    await line.add("app-2", note("Other phone"), "critical", "/");

    const first = await line.inbox("app-1", 0);
    expect(first.notices.map((n) => n.title)).toEqual(["One", "Two"]);
    expect(first.notices[0]).toMatchObject({ category: "critical", path: "/incidents/a" });
    expect(first.cursor).toBe(first.notices[1]!.id);

    // Not confirmed yet (the phone asks from the same place): the same two again.
    expect((await line.inbox("app-1", 0)).notices).toHaveLength(2);

    // Confirmed by asking from the last one shown: they are gone for good.
    const second = await line.inbox("app-1", first.cursor);
    expect(second.notices).toEqual([]);
    expect(second.cursor).toBe(first.cursor);
    expect(await line.waiting("app-1")).toBe(0);
    // Even a phone that forgot its place does not see them again.
    expect((await line.inbox("app-1", 0)).notices).toEqual([]);
    // The other phone still has its own.
    expect((await line.inbox("app-2", 0)).notices.map((n) => n.title)).toEqual(["Other phone"]);
  });

  it("lets a waiting phone go the moment a notification arrives", async () => {
    const handle = await database();
    const line = new AppNotices(handle);
    const started = Date.now();
    const waiting = line.inbox("app-1", 0, 5_000);
    await new Promise((r) => setTimeout(r, 20));
    await line.add("app-1", note("Just now"), "ember-done", "/ask/c1");
    const got = await waiting;
    expect(got.notices.map((n) => n.title)).toEqual(["Just now"]);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("answers empty after the wait when nothing came", async () => {
    const handle = await database();
    const line = new AppNotices(handle);
    expect(await line.inbox("app-1", 0, 30)).toEqual({ notices: [], cursor: 0 });
  });

  it("drops what nobody fetched in two days, and keeps the line short", async () => {
    const handle = await database();
    let now = new Date("2026-12-28T10:00:00Z");
    const line = new AppNotices(handle, () => now);
    await line.add("app-1", note("Old news"), "critical", "/");
    now = new Date(now.getTime() + APP_NOTICE_KEEP_MS + 60_000);
    await line.add("app-1", note("Fresh"), "critical", "/");
    expect((await line.inbox("app-1", 0)).notices.map((n) => n.title)).toEqual(["Fresh"]);

    for (let i = 0; i < APP_NOTICE_MAX + 5; i++)
      await line.add("app-3", note(`N${i}`), "weekly", "/");
    expect(await line.waiting("app-3")).toBe(APP_NOTICE_MAX);
  });

  it("starts over when the phone names a number Hearth never gave out", async () => {
    const handle = await database();
    const line = new AppNotices(handle);
    await line.add("app-1", note("Still here"), "critical", "/");
    // Hearth's database was put back from a backup: the phone's place is ahead of it.
    const got = await line.inbox("app-1", 9_999);
    expect(got.notices.map((n) => n.title)).toEqual(["Still here"]);
  });

  it("files an unknown kind of message under Other messages", async () => {
    const handle = await database();
    const line = new AppNotices(handle);
    await line.add("app-1", note("A brief"), "brief", "/");
    expect((await line.inbox("app-1", 0)).notices[0]!.category).toBe("other");
  });

  it("turns a message's link into a page of Hearth, and anything else into Home", () => {
    expect(pathOf("http://10.0.0.5:7600/incidents/abc", "http://10.0.0.5:7600")).toBe(
      "/incidents/abc",
    );
    expect(pathOf("https://hearth.example.com/settings#about", "http://10.0.0.5:7600")).toBe(
      "/settings#about",
    );
    expect(pathOf(undefined, "http://10.0.0.5:7600")).toBe("/");
    expect(pathOf("http://10.0.0.5:7600", "http://10.0.0.5:7600")).toBe("/");
    expect(pathOf("javascript:alert(1)")).toBe("/");
    expect(pathOf("//evil.example.com/x")).toBe("/");
  });
});

describe("a phone as a destination", () => {
  /** Other channels deliver to an outbox; the phone's line is the real one. */
  async function setup(opts: { localTime?: () => Date } = {}) {
    const handle = await database();
    const sent: { kind: string; message: Message }[] = [];
    const fake = (kind: keyof typeof PROVIDERS): Provider => ({
      validate: PROVIDERS[kind].validate,
      describe: PROVIDERS[kind].describe,
      async send(message) {
        sent.push({ kind, message });
      },
    });
    const providers = Object.fromEntries(
      (Object.keys(PROVIDERS) as (keyof typeof PROVIDERS)[]).map((k) => [k, fake(k)]),
    ) as typeof PROVIDERS;
    const notifier = new Notifier(handle, {} as Vault, {
      providers,
      ...(opts.localTime ? { localTime: opts.localTime } : {}),
      needsYouGraceMs: 0,
    });
    const routesOf = async (id: string) =>
      (await handle.db.select().from(t.notificationRoutes))
        .filter((r) => r.channels.includes(id))
        .map((r) => r.id)
        .sort();
    return { handle, notifier, sent, routesOf };
  }

  it("starts with what matters most switched on, and the rest off", async () => {
    const { notifier, routesOf } = await setup();
    const { id } = await notifier.appTurnOn({ name: "Pixel 9" });
    expect(id).toMatch(/^app-[0-9a-f]{8}$/);
    expect(await routesOf(id)).toEqual(["critical", "ember-done", "needs-you"]);
    // The same list the page and the phone show: what is on at first is marked there.
    expect(
      APP_NOTICE_CATEGORIES.filter((c) => c.on)
        .map((c) => c.id)
        .sort(),
    ).toEqual(["critical", "ember-done", "needs-you", "requests-waiting"]);
    const [phone] = await notifier.appDevices();
    expect(phone).toMatchObject({ id, name: "Pixel 9", enabled: true, requests: true });
  });

  it("keeps a phone's choices when it turns notifications on again, and names two phones apart", async () => {
    const { handle, notifier, routesOf } = await setup();
    const { id } = await notifier.appTurnOn({ name: "Pixel 9" });
    await setRouteChannels(handle, "weekly", [id]);
    expect((await notifier.appTurnOn({ id, name: "Pixel 9" })).id).toBe(id);
    expect(await routesOf(id)).toContain("weekly");
    const other = await notifier.appTurnOn({ name: "Pixel 9" });
    expect(other.id).not.toBe(id);
    expect((await notifier.appDevices()).map((d) => d.name).sort()).toEqual([
      "Pixel 9",
      "Pixel 9 2",
    ]);
  });

  it("gets a problem under its own category, with the page a tap opens", async () => {
    const { handle, notifier } = await setup();
    const { id } = await notifier.appTurnOn({ name: "Pixel 9" });
    await handle.db.insert(t.incidents).values({
      id: "inc-1",
      title: "Plex is not answering",
      severity: "critical",
      status: "open",
      openedAt: new Date().toISOString(),
      summary: "Plex stopped answering on the living room server.",
      handledBy: "you",
    });
    await notifier.scan();
    const got = (await notifier.app.inbox(id, 0)).notices;
    expect(got.map((n) => n.category)).toContain("critical");
    const critical = got.find((n) => n.category === "critical")!;
    expect(critical.title).toContain("Plex is not answering");
    expect(critical.path).toBe("/incidents/inc-1");
    expect(critical.severity).toBe("critical");
    // Told once: another look sends nothing more.
    const count = got.length;
    await notifier.scan();
    expect((await notifier.app.inbox(id, 0)).notices).toHaveLength(count);
  });

  it("sends a kind of message only to the phones that have it on", async () => {
    const { handle, notifier } = await setup();
    const a = await notifier.appTurnOn({ name: "Phone A" });
    const b = await notifier.appTurnOn({ name: "Phone B" });
    await setRouteChannels(handle, "hearth-updates", [a.id]);
    await notifier.announceHearthUpdate({
      version: "0.120.0",
      notes: "Fixes.",
      current: "0.119.0",
    });
    const gotA = (await notifier.app.inbox(a.id, 0)).notices;
    expect(gotA).toHaveLength(1);
    expect(gotA[0]).toMatchObject({ category: "hearth-updates", path: "/settings#about" });
    expect((await notifier.app.inbox(b.id, 0)).notices).toEqual([]);
  });

  it("holds routine messages in quiet hours, and lets critical ones through", async () => {
    // 23:30 local time, quiet hours on.
    const { handle, notifier } = await setup({ localTime: () => new Date("2026-12-28T23:30:00") });
    await setSetting(handle.db, "quiet_hours", true);
    const { id } = await notifier.appTurnOn({ name: "Pixel 9" });
    const at = new Date().toISOString();
    await handle.db.insert(t.incidents).values([
      {
        id: "inc-warn",
        title: "Backups are late",
        severity: "warning",
        status: "awaiting-approval",
        openedAt: at,
        summary: "Last night's backup did not run.",
        handledBy: "you",
      },
      {
        id: "inc-crit",
        title: "The storage server is offline",
        severity: "critical",
        status: "open",
        openedAt: at,
        summary: "It stopped answering.",
        handledBy: "you",
      },
    ]);
    await notifier.scan();
    const got = (await notifier.app.inbox(id, 0)).notices;
    expect(got.map((n) => n.category)).toEqual(["critical"]);
    const held = (await handle.db.select().from(t.notificationLog)).filter(
      (l) => l.status === "held",
    );
    expect(held.map((l) => l.incidentId)).toContain("inc-warn");
  });

  it("shows a request waiting under its own switch, not under Needs your attention", async () => {
    const { notifier, sent } = await setup();
    const a = await notifier.appTurnOn({ name: "Phone A" });
    const b = await notifier.appTurnOn({ name: "Phone B" });
    await notifier.appSetRequests(b.id, false);
    await notifier.announceTextRequest({
      message: {
        title: "Mary asked for Harbor Lights (2019)",
        lines: ["Approve or decline."],
        severity: "info",
      },
    });
    const gotA = (await notifier.app.inbox(a.id, 0)).notices;
    // Once, though the phone also gets Needs your attention.
    expect(gotA).toHaveLength(1);
    expect(gotA[0]).toMatchObject({ category: "requests-waiting", path: "/#needs-you" });
    expect((await notifier.app.inbox(b.id, 0)).notices).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("sends nothing once the phone is switched off, and forgets its line when it is removed", async () => {
    const { handle, notifier, routesOf } = await setup();
    const { id } = await notifier.appTurnOn({ name: "Pixel 9" });
    await notifier.setEnabled(id, false);
    await notifier.announceEmberDone({
      conversationId: "c1",
      title: "Ember finished",
      outcome: "Done.",
    });
    expect((await notifier.app.inbox(id, 0)).notices).toEqual([]);
    await notifier.setEnabled(id, true);
    expect(
      await notifier.announceEmberDone({
        conversationId: "c1",
        title: "Ember finished",
        outcome: "Done.",
      }),
    ).toBe(true);
    expect(await notifier.app.waiting(id)).toBe(1);
    await notifier.remove(id);
    expect(await notifier.app.waiting(id)).toBe(0);
    expect(await notifier.appDevice(id)).toBeUndefined();
    expect(await routesOf(id)).toEqual([]);
    expect(await handle.db.select().from(t.notificationChannels)).not.toContainEqual(
      expect.objectContaining({ id }),
    );
  });

  it("is never set up any other way than from the phone", async () => {
    const { notifier } = await setup();
    await expect(
      notifier.addDestination({ kind: "app", name: "Fake phone", audience: "private" }),
    ).rejects.toThrow(/from the Hearth app on your phone/);
    await expect(notifier.configure("app", {})).rejects.toThrow(
      /from the Hearth app on your phone/,
    );
  });
});
