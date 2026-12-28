import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { APP_NOTICES_HOW, asksToBeNotified } from "@dragon-control/core";
import { SERVER_ROOT } from "../config";
import { openDatabase, runMigrations, type DbHandle } from "../db/client";
import { emberRefusal, planRefusal } from "./hearth-api";
import {
  NOTIFY_DONE_KEEP_MS,
  NotifyWhenDone,
  WALKED_OFF_MS,
  oneLine,
  type DoneNotice,
} from "./notify-done";

/**
 * "Would you like to be notified when it's done?" Yes or No, and no answer is a No (owner
 * 12-28). A yes covers the task under way: one notice when it ends, with how it ended.
 */

const handles: DbHandle[] = [];
afterEach(() => {
  for (const h of handles.splice(0)) h.close();
});

async function setup(opts: { ready?: boolean } = {}) {
  const handle = openDatabase(":memory:");
  await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
  handles.push(handle);
  const state = { ready: opts.ready ?? true, now: new Date("2026-12-28T15:00:00Z") };
  const sent: DoneNotice[] = [];
  const make = () =>
    new NotifyWhenDone({
      handle,
      ready: async () => state.ready,
      announce: async (n) => {
        sent.push(n);
        return true;
      },
      now: () => state.now,
    });
  return { state, sent, notify: make(), restart: make };
}

describe("notify me when this is done", () => {
  it("is a No until the owner says yes: an answer nobody asked to hear about sends nothing", async () => {
    const { sent, notify } = await setup();
    expect(await notify.state("c1")).toEqual({ on: false, ready: true });
    expect(await notify.answered({ conversationId: "c1", text: "All done." })).toBe(false);
    expect(await notify.planEnded({ conversationId: "c1", line: "It ran.", ok: true })).toBe(false);
    expect(sent).toEqual([]);
  });

  it("a yes sends one notice when the answer is given, with the outcome in one line", async () => {
    const { sent, notify } = await setup();
    expect(await notify.arm("c1", "button")).toEqual({ on: true });
    expect((await notify.state("c1")).on).toBe(true);
    expect(
      await notify.answered({
        conversationId: "c1",
        text: "**Sonarr is updated** to 4.0.11 and all 212 shows are intact [E1].\n\nNothing else changed.",
      }),
    ).toBe(true);
    expect(sent).toEqual([
      {
        conversationId: "c1",
        title: "Ember finished a task",
        outcome: "Sonarr is updated to 4.0.11 and all 212 shows are intact.",
      },
    ]);
    // The yes was for that task: the next answer says nothing.
    expect((await notify.state("c1")).on).toBe(false);
    expect(await notify.answered({ conversationId: "c1", text: "Anything else?" })).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it("a yes in one conversation says nothing about another", async () => {
    const { sent, notify } = await setup();
    await notify.arm("c1", "words");
    expect(await notify.answered({ conversationId: "c2", text: "Done." })).toBe(false);
    expect(sent).toEqual([]);
    expect((await notify.state("c1")).on).toBe(true);
  });

  it("says when the task could not be finished", async () => {
    const { sent, notify } = await setup();
    await notify.arm("c1", "button");
    await notify.answered({
      conversationId: "c1",
      text: "I couldn't finish that, even after trying again (the AI did not answer).",
      problem: true,
    });
    expect(sent[0]).toMatchObject({ title: "Ember could not finish the task", problem: true });
  });

  it("waits for a plan to run: the owner hears at its end, not when it is only proposed", async () => {
    const { sent, notify } = await setup();
    await notify.arm("c1", "button");
    // A quick answer with a plan to approve: they are still looking at the chat.
    expect(
      await notify.answered({
        conversationId: "c1",
        text: "Here is my plan to update Sonarr.",
        planOpen: true,
        tookMs: 8_000,
      }),
    ).toBe(false);
    expect(sent).toEqual([]);
    expect((await notify.state("c1")).on).toBe(true);
    expect(
      await notify.planEnded({
        conversationId: "c1",
        line: "Update Sonarr finished: all 3 steps done.",
        ok: true,
      }),
    ).toBe(true);
    expect(sent).toEqual([
      {
        conversationId: "c1",
        title: "Ember finished a task",
        outcome: "Update Sonarr finished: all 3 steps done.",
      },
    ]);
    expect((await notify.state("c1")).on).toBe(false);
  });

  it("tells them a plan waits for their OK when the answer took long enough to walk off", async () => {
    const { sent, notify } = await setup();
    await notify.arm("c1", "words");
    await notify.answered({
      conversationId: "c1",
      text: "I found the cause. Here is my plan to fix it.",
      planOpen: true,
      tookMs: WALKED_OFF_MS + 5_000,
    });
    expect(sent.map((s) => s.title)).toEqual(["Ember has a plan waiting for your OK"]);
    // Still on: the plan's own end is told too, and a plan that failed says so.
    await notify.planEnded({
      conversationId: "c1",
      line: "Fix Plex did not finish: step 2 failed.",
      ok: false,
    });
    expect(sent[1]).toMatchObject({ title: "Ember's plan did not finish", problem: true });
  });

  it("says nothing after Stop, or for a plan the owner stopped themselves", async () => {
    const { sent, notify } = await setup();
    await notify.arm("c1", "button");
    await notify.disarm("c1");
    expect(await notify.answered({ conversationId: "c1", text: "Stopped." })).toBe(false);
    await notify.arm("c1", "button");
    expect(
      await notify.planEnded({
        conversationId: "c1",
        line: "It was stopped.",
        ok: false,
        quiet: true,
      }),
    ).toBe(false);
    expect((await notify.state("c1")).on).toBe(false);
    expect(sent).toEqual([]);
  });

  it("promises nothing when no notice could reach the owner, and says how to turn them on", async () => {
    const { state, sent, notify } = await setup({ ready: false });
    expect(await notify.arm("c1", "button")).toEqual({ on: false, how: APP_NOTICES_HOW });
    expect(await notify.state("c1")).toEqual({ on: false, ready: false });
    expect(await notify.answered({ conversationId: "c1", text: "Done." })).toBe(false);
    expect(sent).toEqual([]);
    // Turned on since: a yes now holds.
    state.ready = true;
    expect(await notify.arm("c1", "button")).toEqual({ on: true });
  });

  it("keeps a yes across a restart, and forgets one that nothing came of", async () => {
    const { state, sent, notify, restart } = await setup();
    await notify.arm("c1", "button");
    expect(
      await restart().answered({ conversationId: "c1", text: "Done after the restart." }),
    ).toBe(true);
    expect(sent).toHaveLength(1);
    await notify.arm("c2", "button");
    state.now = new Date(state.now.getTime() + NOTIFY_DONE_KEEP_MS + 60_000);
    expect(await notify.answered({ conversationId: "c2", text: "Much later." })).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it("uses the name the owner gave their AI", async () => {
    const handle = openDatabase(":memory:");
    await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
    handles.push(handle);
    const sent: DoneNotice[] = [];
    const notify = new NotifyWhenDone({
      handle,
      ready: async () => true,
      announce: async (n) => {
        sent.push(n);
        return true;
      },
      aiName: async () => "Sprocket",
    });
    await notify.arm("c1", "button");
    await notify.answered({ conversationId: "c1", text: "Done." });
    expect(sent[0]!.title).toBe("Sprocket finished a task");
  });

  it("makes one plain line of an answer", () => {
    expect(oneLine("## Result\n- The backup **ran** fine [E2] [C1]")).toBe("The backup ran fine");
    expect(oneLine("# Only a heading")).toBe("Only a heading");
    expect(oneLine("\n\n`df -h` shows 80% used.")).toBe("df -h shows 80% used.");
    expect(oneLine("")).toBe("It is done.");
    const long = oneLine(`${"The first sentence is here and it is a fairly long one. ".repeat(6)}`);
    expect(long.length).toBeLessThanOrEqual(180);
    expect(long.endsWith(".")).toBe(true);
  });
});

describe("the owner's own words", () => {
  it("hears a request to be told when the task is done", () => {
    for (const said of [
      "notify me when this is done",
      "Hey Ember, notify me when this task is done.",
      "Update Sonarr and let me know when it's finished",
      "restart plex, ping me once you're done",
      "tell me when you have finished",
      "Run the backup now and send me a notification when it is complete",
      "can you notify me when that's done?",
      "scan the library and let me know when the scan completes",
      "Check every drive. Notify me when done.",
      "let me know when it’s ready",
    ])
      expect(asksToBeNotified(said), said).toBe(true);
  });

  it("does not take other talk about notifications for one", () => {
    for (const said of [
      "can you notify me when a download finishes?",
      "notify me when titles are grabbed",
      "how do notifications work when a backup is done",
      "is the backup done?",
      "tell me about my drives",
      "let me know what you think",
      "when this is done, what happens next?",
      "turn off notifications",
    ])
      expect(asksToBeNotified(said), said).toBe(false);
  });
});

describe("a phone's key is the owner's alone", () => {
  it("Ember cannot turn a phone on or read a phone's line, not even through a plan", () => {
    for (const p of [
      "/api/notifications/app",
      "/api/notifications/app/app-1a2b3c4d",
      "/api/app-notify/inbox",
    ]) {
      expect(emberRefusal("GET", p), p).toMatch(/owner's alone/);
      expect(emberRefusal("POST", p), p).toMatch(/owner's alone/);
      expect(planRefusal("POST", p), p).toBeTruthy();
      expect(planRefusal("DELETE", p), p).toBeTruthy();
    }
    // What goes to a phone is still Ember's to change in a plan, like any other destination.
    expect(planRefusal("PUT", "/api/notifications/routes/weekly")).toBeUndefined();
  });
});
