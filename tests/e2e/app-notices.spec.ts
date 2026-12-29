import { expect, test, type Page } from "@playwright/test";

// Notifications in the Hearth app (owner 12-28: "In the app settings in notifications category...
// a bunch of options for notifications that you can toggle on or off"). The page is opened as the
// app would open it: with the app's own bridge (window.HearthApp), which answers like the phone
// and records what the page asks of it. Hearth's side is the real one.

type Devices = { devices: { id: string; name: string; routes: string[]; requests: boolean }[] };

/** The app's bridge, as the page sees it. `allow`: what the owner answers Android's question. */
async function insideTheApp(page: Page, phone: string, allow: boolean) {
  await page.addInitScript(
    ({ phone, allow }) => {
      const asked: unknown[][] = [];
      const state = { on: false, id: null as string | null, permission: "ask" };
      const changed = () => window.dispatchEvent(new Event("hearth-notices"));
      (window as unknown as { __asked: unknown[][] }).__asked = asked;
      (window as unknown as { HearthApp: object }).HearthApp = {
        version: () => "0.140.0",
        noticesStatus: () =>
          JSON.stringify({
            supported: true,
            on: state.on,
            id: state.id,
            permission: state.permission,
            // The owner switched Weekly summary off in Android's own settings.
            muted: state.on ? ["weekly"] : [],
            phone,
          }),
        noticesAsk: () => {
          asked.push(["noticesAsk"]);
          state.permission = allow ? "granted" : "denied";
          changed();
        },
        noticesStart: (key: string, id: string) => {
          asked.push(["noticesStart", key.slice(0, 4), id]);
          state.on = true;
          state.id = id;
          changed();
        },
        noticesStop: () => {
          asked.push(["noticesStop"]);
          state.on = false;
          changed();
        },
        noticesSettings: () => asked.push(["noticesSettings"]),
      };
    },
    { phone, allow },
  );
}
const asked = (page: Page) =>
  page.evaluate(() => (window as unknown as { __asked: unknown[][] }).__asked);

test("inside the Hearth app: this phone turns notifications on, picks what it hears, and turns them off", async ({
  page,
}, testInfo) => {
  const phone = `Pixel 9 ${testInfo.project.name}${Date.now() % 100000}`;
  await insideTheApp(page, phone, true);
  await page.goto("/notifications");
  const here = page.locator("#this-phone");
  await expect(here).toContainText("This phone");
  const main = here.getByRole("switch", { name: "Notifications on this phone" });
  await expect(main).toHaveAttribute("aria-checked", "false");
  await expect(page.getByTestId("this-phone-categories")).toBeHidden();

  // On: Android is asked first, and only then does Hearth make this phone's key.
  await main.click();
  await expect(main).toHaveAttribute("aria-checked", "true");
  const calls = await asked(page);
  expect(calls[0]).toEqual(["noticesAsk"]);
  expect(calls[1]![0]).toBe("noticesStart");
  expect(calls[1]![1]).toBe("dcn_");
  const id = String(calls[1]![2]);
  expect(id).toMatch(/^app-[0-9a-f]{8}$/);

  try {
    // What matters most starts on; the rest are off until turned on.
    const kind = (name: string) =>
      here.getByRole("switch", { name: `${name}: on or off for this phone` });
    for (const name of [
      "Systems down",
      "Needs your attention",
      "Requests waiting for you",
      "Ember finished a task",
    ])
      await expect(kind(name)).toHaveAttribute("aria-checked", "true");
    for (const name of [
      "Fixed automatically",
      "Repair didn't hold",
      "Titles grabbed",
      "New in your library",
      "Hearth updates",
      "Long work",
      "Weekly summary",
    ])
      await expect(kind(name)).toHaveAttribute("aria-checked", "false");

    // A switch here is the same choice as What goes where: Hearth keeps one answer.
    await kind("Weekly summary").click();
    await expect(kind("Weekly summary")).toHaveAttribute("aria-checked", "true");
    // Android has that category switched off: the page says so.
    await expect(page.getByTestId("this-phone-weekly")).toContainText(
      "Switched off in Android's settings",
    );
    await kind("Requests waiting for you").click();
    await expect(kind("Requests waiting for you")).toHaveAttribute("aria-checked", "false");
    await expect
      .poll(async () => {
        const view = (await (await page.request.get("/api/notifications/app")).json()) as Devices;
        const d = view.devices.find((x) => x.id === id);
        return d ? { weekly: d.routes.includes("weekly"), requests: d.requests } : undefined;
      })
      .toEqual({ weekly: true, requests: false });

    // The phone is a destination like the others, under its own name.
    const row = page.getByTestId(`channel-${id}`);
    await expect(row).toContainText(phone);
    await expect(row).toContainText("Hearth app");
    await expect(row.getByTestId(`change-${id}`)).toHaveCount(0);
    await expect(
      page.getByRole("group", { name: "Channels for Weekly summary" }).getByRole("button", {
        name: phone,
      }),
    ).toHaveAttribute("aria-pressed", "true");
    await testInfo.attach("this-phone", {
      body: await page.screenshot(),
      contentType: "image/png",
    });

    // Android's own settings are one press away.
    await page.getByTestId("this-phone-android").click();
    expect(await asked(page)).toContainEqual(["noticesSettings"]);

    // Off: the phone forgets its key and is gone from Hearth's list.
    await main.click();
    await expect(main).toHaveAttribute("aria-checked", "false");
    expect(await asked(page)).toContainEqual(["noticesStop"]);
    await expect(row).toHaveCount(0);
    await expect(page.getByTestId("this-phone-categories")).toBeHidden();
  } finally {
    await page.request.delete(`/api/notifications/channels/${id}`);
  }
});

test("when Android says no, nothing is turned on and the page says how to allow it", async ({
  page,
}, testInfo) => {
  const phone = `Refused ${testInfo.project.name}${Date.now() % 100000}`;
  await insideTheApp(page, phone, false);
  await page.goto("/notifications");
  const here = page.locator("#this-phone");
  const main = here.getByRole("switch", { name: "Notifications on this phone" });
  await main.click();
  const blocked = page.getByTestId("this-phone-blocked");
  await expect(blocked).toContainText("Android is not letting Hearth show notifications");
  await expect(main).toHaveAttribute("aria-checked", "false");
  // No key was made: Hearth knows no such phone.
  expect(await asked(page)).toEqual([["noticesAsk"]]);
  const view = (await (await page.request.get("/api/notifications/app")).json()) as Devices;
  expect(view.devices.some((d) => d.name === phone)).toBe(false);
  await blocked.getByRole("button", { name: "Open Android's settings" }).click();
  expect(await asked(page)).toContainEqual(["noticesSettings"]);
});

test("in a browser, the Hearth app's entry says where to turn it on", async ({ page }) => {
  await page.goto("/notifications");
  await expect(page.locator("#this-phone")).toHaveCount(0);
  await expect(page.getByTestId("channel-app")).toContainText("Hearth app");
  await expect(page.getByTestId("app-notices-hint")).toContainText(
    "Turned on from the Hearth app on your phone",
  );
});

test("Ember asks whether to notify when a task takes a while, and Yes reaches the phone once", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  // The test AI answers (connected for this test, put back as it was after).
  const ws = (await (await page.request.get("/api/workspace")).json()) as {
    operator: { agentId?: string | null };
  };
  const wasConnected = Boolean(ws.operator.agentId);
  await page.request.post("/api/agent/providers/claude-code/connect", { data: {} });
  // A phone that has notifications on (its key is what the phone would fetch with).
  const phone = `Bell ${testInfo.project.name}${Date.now() % 100000}`;
  const made = await page.request.post("/api/notifications/app", { data: { name: phone } });
  expect(made.status(), await made.text()).toBe(200);
  const { id, key } = (await made.json()) as { id: string; key: string };
  const inbox = async () =>
    (
      (await (
        await page.request.get("/api/app-notify/inbox", {
          headers: { authorization: `Bearer ${key}` },
        })
      ).json()) as { notices: { category: string; title: string; body: string; path: string }[] }
    ).notices;
  try {
    await page.goto("/ask");
    await page.locator("textarea").first().fill("tidy the downloads slowly");
    await page.getByRole("button", { name: "Send" }).first().click();

    // Not at once: only when the answer is taking a while.
    const ask = page.getByTestId("notify-when-done");
    await expect(ask).toHaveCount(0);
    await expect(ask).toContainText("Would you like to be notified when it's done?", {
      timeout: 30_000,
    });
    await expect(ask.getByTestId("notify-no")).toBeVisible();
    await ask.getByTestId("notify-yes").click();
    await expect(ask).toContainText("I'll send you a notification when this is done.");
    expect(await inbox()).toEqual([]);

    // The answer arrives: the question goes with it, and the phone hears once.
    await expect(page.getByTestId("answer").last()).toContainText("The downloads folder is tidy", {
      timeout: 60_000,
    });
    await expect(ask).toHaveCount(0);
    await expect
      .poll(async () => (await inbox()).map((n) => `${n.category}: ${n.body}`))
      .toEqual(["ember-done: The downloads folder is tidy: 12 leftovers removed. (test agent)"]);
    const [told] = await inbox();
    expect(told!.title).toMatch(/finished a task$/);
    expect(told!.path).toMatch(/^\/ask\/[0-9a-f-]{36}$/);
  } finally {
    await page.request.delete(`/api/notifications/channels/${id}`);
    if (!wasConnected) await page.request.post("/api/agent/disconnect", { data: {} });
  }
});

test("a problem's \"Ask Ember\" opens Hearth with the question in Ember's box, not sent", async ({
  page,
}) => {
  let sent = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && /\/api\/cave\/.*messages|\/api\/agent\/ask/.test(r.url())) sent++;
  });
  const question =
    'Hearth told me: "Critical: Radarr is not answering". What\'s wrong, and can you fix it?';
  await page.goto(`/notifications?ask=${encodeURIComponent(question)}`);
  const box = page.getByLabel("Ask Ember").last();
  await expect(box).toHaveValue(question);
  // The link's question is gone from the address, so a reload does not type it again.
  await expect(page).not.toHaveURL(/ask=/);
  expect(sent).toBe(0);
});
