import { expect, request as api, test, type APIRequestContext } from "@playwright/test";

// The Request line (docs/design/TEXT_REQUESTS.md), with test texts from Settings and the sample
// Seerr (port 5055): a text becomes one approval on Home with the poster, approving it really
// asks Seerr, an unknown number waits for Allow or Block, and no text is ever sent for a test.
// Then the title lands in the sample Plex (port 32400): the arrival text carries the name that
// Plex was given (read from it, nothing typed), the trailer, the Plex link and the banner picture.
// A name typed in Settings, and words of the owner's own on the picture, replace them.

interface View {
  settings: { enabled: boolean; serverName: string; wording: Record<string, string> };
  serverName: string;
  serverDetected: { name: string; from: string };
  requestApp?: { id: string; name: string };
  people: { id: string; name: string; phone: string }[];
  requests: { id: string; from: string; state: string; test: boolean; title?: { title: string } }[];
  log: { id: number; direction: string; status: string; body: string; picture?: boolean }[];
}

/** The sample Plex, which has Harbor Lights (2019): where the watch link comes from. */
async function plexFor(request: APIRequestContext, run: string) {
  const host = `10.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}.32`;
  const res = await request.post("/api/services", {
    data: { name: `Plex: ${run}`, kind: "web", address: `http://${host}:32400`, category: "Media" },
  });
  expect(res.status(), await res.text()).toBe(201);
  const id = ((await res.json()) as { id: string }).id;
  const key = await request.post("/api/vault/secrets", {
    data: {
      name: `Plex ${run} token`,
      kind: "api-key",
      tier: "automation",
      scope: "approved-changes",
      serviceId: id,
      value: `e2e-texts-plex-${run}`,
    },
  });
  expect(key.ok(), await key.text()).toBe(true);
  return id;
}

async function seerrFor(request: APIRequestContext, run: string) {
  const host = `10.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}.9`;
  await request.post("/api/test/fake-apps", { data: { media: { reset: true } } });
  const res = await request.post("/api/services", {
    data: { name: `Seerr ${run}`, kind: "web", address: `http://${host}:5055`, category: "Media" },
  });
  expect(res.status(), await res.text()).toBe(201);
  const id = ((await res.json()) as { id: string }).id;
  const key = await request.post("/api/vault/secrets", {
    data: {
      name: `Seerr ${run} key`,
      kind: "api-key",
      tier: "automation",
      scope: "approved-changes",
      serviceId: id,
      value: `e2e-texts-${run}`,
    },
  });
  expect(key.ok(), await key.text()).toBe(true);
  return id;
}

/**
 * A drawn poster for the pictures this test takes. The stand-in for TMDB answers with a blank
 * image, which is right for a test and makes a screenshot look broken; the card is still checked
 * to ask Hearth's own poster route, never the internet.
 */
const poster = (title: string, a: string, b: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 360"><defs><linearGradient id="g" x1="0" y1="0" x2="0.6" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="240" height="360" fill="url(#g)"/><circle cx="170" cy="96" r="44" fill="#fff" opacity="0.16"/><path d="M0 250 Q60 215 120 245 T240 235 V360 H0Z" fill="#000" opacity="0.32"/><text x="20" y="318" font-family="Georgia, serif" font-size="27" fill="#fff">${title.split(" ")[0]}</text><text x="20" y="344" font-family="Georgia, serif" font-size="27" fill="#fff">${title.split(" ")[1] ?? ""}</text></svg>`;

const view = async (request: APIRequestContext) =>
  (await (await request.get("/api/text-requests")).json()) as View;

test("Request line: a text becomes one approval, approving it asks Seerr, and an unknown number waits for Allow", async ({
  page,
}, testInfo) => {
  test.setTimeout(210_000);
  const request = page.request;
  const run = `${testInfo.project.name}${Date.now() % 100000}`;
  const shots = `test-results/screens/${testInfo.project.name}`;
  // A number of its own per run, so the desktop and phone runs never share a person.
  const tail = String(1000 + (Date.now() % 9000));
  const mary = `555 010 ${tail}`;
  const stranger = `555 019 ${tail}`;
  const id = await seerrFor(request, run);
  const plex = await plexFor(request, run);
  const start = await view(request);
  const before = start.settings.serverName;
  await request.put("/api/text-requests/settings", { data: { serverName: "" } });
  // Tests share one Hearth, and an earlier one may have left a request app of its own: the
  // Request line uses whichever comes first. They all speak to the same sample Seerr.
  const used = start.requestApp!;
  await page.route("**/dashboard/poster?**", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: route.request().url().includes("9102")
        ? poster("Signal Hill", "#3b2a6b", "#b5547a")
        : poster("Harbor Lights", "#12314f", "#d98a3d"),
    }),
  );
  // The owner once closed "Waiting for you" (as every Settings section could be): what waits on
  // them is shown anyway.
  await page.addInitScript(() => {
    try {
      localStorage.setItem("section-open:settings:request-line-waiting", "0");
    } catch {
      // No storage: nothing to set.
    }
  });
  try {
    await page.goto("/settings#request-line");
    const line = page.getByTestId("request-line");
    await expect(line).toBeVisible({ timeout: 20_000 });
    // Off by default, and it says what is still missing in plain words.
    await expect(line.getByTestId("request-line-state")).toContainText("Off.");
    await expect(line.getByTestId("request-line-ready")).toContainText(
      `Requests go through ${used.name}`,
    );
    await expect(line.getByTestId("request-line-ready")).toContainText("No phone is connected yet");

    // Adding someone: a number that isn't one is refused in words, beside the field.
    await line.getByTestId("text-person-name").fill("Mary");
    await line.getByTestId("text-person-phone").fill("12");
    await line.getByTestId("text-person-add").click();
    await expect(line.getByText("That doesn't look like a mobile number")).toBeVisible();
    await line.getByTestId("text-person-phone").fill(mary);
    await line.getByTestId("text-person-add").click();
    await expect(line.getByTestId("text-person").filter({ hasText: "Mary" })).toBeVisible();

    // A test text from Mary: Ember reads it, and the approval appears with the real title.
    await line.getByTestId("test-from").selectOption({ label: "Mary" });
    await line.getByTestId("test-body").fill("Can you get the movie Harbor Lights?");
    await line.getByTestId("test-send").click();
    await expect(line.getByTestId("test-result")).toContainText("Ember understood it", {
      timeout: 20_000,
    });
    const card = line.getByTestId("text-request-card").filter({ hasText: "Mary wants" });
    await expect(card).toContainText("Mary wants Harbor Lights (2019)");
    // "Waiting for you" is open though the owner closed every section, and the page went to it.
    await expect(line.locator("#request-line-waiting")).toBeInViewport({ timeout: 10_000 });
    await expect(card).toBeInViewport();
    await expect(
      line.locator('[data-testid="section-toggle-settings:request-line-waiting"]'),
    ).toHaveCount(0);
    await expect(card).toContainText("Can you get the movie Harbor Lights?");
    await expect(card).toContainText("Test");
    await expect(card.getByTestId("text-request-approve")).toBeEnabled();
    // The poster is asked of Hearth's own route (never the internet), and has loaded.
    await expect(card.locator("img")).toHaveAttribute(
      "src",
      `/api/services/${used.id}/dashboard/poster?path=%2Fposter9101.jpg`,
    );
    await expect(card.locator("img")).toHaveAttribute("data-loaded", "true", { timeout: 15_000 });
    await expect(card.locator("img")).toHaveCSS("opacity", "1");
    // The whole page in one picture: the desktop layout scrolls inside itself, so it is given
    // a tall window for the picture only.
    const size = page.viewportSize()!;
    if (testInfo.project.name === "desktop") {
      await page.setViewportSize({ width: 1440, height: 3400 });
      await page.evaluate(() =>
        document.querySelectorAll("*").forEach((el) => {
          if (el.scrollTop) el.scrollTop = 0;
        }),
      );
    }
    await page.screenshot({ path: `${shots}/text-requests-settings.png`, fullPage: true });
    await card.screenshot({ path: `${shots}/text-requests-settings-card.png` });
    await page.setViewportSize(size);

    // An unknown number asks for a show: it waits once, with no reply, for Allow or Block.
    await line.getByTestId("test-from").selectOption({ label: "Another number" });
    await line.getByTestId("test-number").fill(stranger);
    await line.getByTestId("test-body").fill("can you get the show Signal Hill");
    await line.getByTestId("test-send").click();
    await expect(line.getByTestId("test-result")).toContainText("not on your list", {
      timeout: 20_000,
    });
    const unknown = line.getByTestId("text-request-card").filter({ hasText: "Unknown number" });
    await expect(unknown).toContainText("Unknown number asked for Signal Hill (2018)");
    // Allow needs a name: said in words, nothing happens.
    await unknown.getByTestId("text-request-allow").click();
    await expect(unknown.getByText("Give them a name first")).toBeVisible();
    await unknown.getByLabel("Who is this?").fill("Riley");
    await unknown.getByTestId("text-request-allow").click();
    await expect(unknown.getByTestId("text-request-done")).toContainText("Allowed");
    // Riley is on the list now, and their request went on to an approval of its own.
    const riley = line.getByTestId("text-request-card").filter({ hasText: "Riley wants" });
    await expect(riley).toContainText("Riley wants Signal Hill (2018)", { timeout: 15_000 });
    await expect(line.getByTestId("text-person").filter({ hasText: "Riley" })).toBeVisible();

    // Both wait on Home, counted with everything else that needs the owner.
    await page.goto("/#needs-you");
    const sheet = page.getByRole("dialog", { name: "Requires your attention" });
    await expect(sheet).toBeVisible({ timeout: 20_000 });
    const mine = sheet.getByTestId("text-request-card").filter({ hasText: "Mary wants" });
    await expect(mine).toContainText("Mary wants Harbor Lights (2019)");
    await expect(mine.locator("img")).toHaveAttribute("data-loaded", "true", { timeout: 15_000 });
    await expect(mine.locator("img")).toHaveCSS("opacity", "1");
    // The sheet has finished sliding in.
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${shots}/text-requests-approval.png` });
    await mine.screenshot({ path: `${shots}/text-requests-approval-card.png` });

    // Decline Riley's: nothing is asked of Seerr for it.
    const theirs = sheet.getByTestId("text-request-card").filter({ hasText: "Riley wants" });
    await theirs.getByTestId("text-request-decline").click();
    await expect(theirs.getByTestId("text-request-done")).toContainText("Declined");

    // Approve Mary's: the card says so, and Seerr really has the request.
    await mine.getByTestId("text-request-approve").click();
    await expect(mine.getByTestId("text-request-done")).toContainText("Approved");
    await expect
      .poll(
        async () => (await view(request)).requests.find((r) => r.from === "Mary" && r.test)?.state,
        { timeout: 30_000 },
      )
      .toBe("requested");
    const title = (await (
      await request.get(`/api/services/${id}/seerr/title?type=movie&id=9101`)
    ).json()) as { status: string };
    expect(title.status).not.toBe("not requested");
    const show = (await (
      await request.get(`/api/services/${id}/seerr/title?type=tv&id=9102`)
    ).json()) as { status: string };
    expect(show.status).toBe("not requested");

    // What Ember would have texted is in the log, marked as a test: nothing waits for a phone.
    const after = await view(request);
    const sent = after.log.filter((m) => m.direction === "out");
    // {server} is filled in with the media servers this Hearth watches.
    expect(
      sent.some((m) => m.body === "Approved: Harbor Lights (2019). I'll text you when it lands."),
    ).toBe(true);
    expect(sent.every((m) => m.status === "test")).toBe(true);
    expect(after.requests.find((r) => r.from === "Riley")?.state).toBe("declined");

    // Back on the Request line, both are in the history with what happened.
    await page.goto("/settings#request-line");
    const rows = page.getByTestId("text-request-row");
    await expect(rows.filter({ hasText: "Mary: Harbor Lights (2019)" }).first()).toContainText(
      "Requested",
      { timeout: 20_000 },
    );
    await expect(rows.filter({ hasText: "Riley: Signal Hill (2018)" }).first()).toContainText(
      "Declined",
    );
    await page.screenshot({ path: `${shots}/text-requests-history.png`, fullPage: true });

    // Nothing typed: {server} is the name the Plex server itself was given, and Settings says so.
    const again = page.getByTestId("request-line");
    expect((await view(request)).serverDetected).toEqual({ name: "Sample Plex", from: "plex" });
    await expect(again.getByTestId("preview-approved")).toContainText(
      "Approved: Tracker (2024), season 3. I'll text you when it lands.",
    );
    const name = again.getByTestId("server-name");
    await expect(name).toHaveValue("");
    await expect(name).toHaveAttribute("placeholder", "Sample Plex");
    await expect(again.getByTestId("server-name-hint")).toHaveText(
      "Using your Plex server's name: Sample Plex. Type another name to use that instead.",
    );
    await expect(again.getByTestId("preview-ready")).toContainText(
      "New on Sample Plex: Tracker (2024), season 3, your request.\n\n🔴 Trailer on YouTube\nhttps://www.youtube.com/watch?v=...\n\n━━━━━━━━━━━━\n\n🟠 Watch on Plex\nhttps://app.plex.tv/...",
    );
    const drawn = again.getByTestId("picture-ready").getByTestId("arrival-picture").locator("img");
    // The answer for a title already in the library reads the same way, with its own picture.
    await expect(again.getByTestId("preview-available")).toContainText(
      "Good news: Tracker (2024), season 3 is already on Sample Plex.\n\n🔴 Trailer on YouTube\nhttps://www.youtube.com/watch?v=...\n\n━━━━━━━━━━━━\n\n🟠 Watch on Plex\nhttps://app.plex.tv/...",
    );
    const haveDrawn = again
      .getByTestId("picture-available")
      .getByTestId("arrival-picture")
      .locator("img");
    await expect(haveDrawn).toHaveAttribute(
      "alt",
      "The picture they get: Already on Sample Plex, the title, and Ready to watch.",
    );
    await expect(haveDrawn).toHaveAttribute("data-loaded", "true", { timeout: 20_000 });
    const settled = async () => {
      await expect(drawn).toHaveAttribute("data-loaded", "true", { timeout: 20_000 });
      await expect(drawn).toHaveCSS("opacity", "1");
    };
    await settled();
    await name.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${shots}/text-requests-arrival-name.png` });
    await drawn.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${shots}/text-requests-arrival-settings.png` });
    await haveDrawn.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${shots}/text-requests-have-settings.png` });

    // A name of the owner's own, and their own words on the picture: the previews follow.
    await name.fill("The Den");
    await expect(again.getByTestId("server-name-hint")).toHaveText(
      "Using the name you typed. Clear it to go back to Sample Plex.",
    );
    await expect(again.getByTestId("preview-ready")).toContainText(
      "New on The Den: Tracker (2024), season 3, your request.",
    );
    await again.getByTestId("wording-bannerTop").fill("Fresh on {server}");
    await again.getByTestId("wording-bannerLabel").fill("For {name}");
    await expect(drawn).toHaveAttribute(
      "src",
      "/api/text-requests/preview/arrival?name=The+Den&top=Fresh+on+%7Bserver%7D&label=For+%7Bname%7D",
      { timeout: 10_000 },
    );
    await expect(drawn).toHaveAttribute(
      "alt",
      "The picture they get: Fresh on The Den, the title, and For Mary.",
    );
    await settled();
    await again.getByTestId("wording-save").click();
    await expect.poll(async () => (await view(request)).serverName).toBe("The Den");
    expect((await view(request)).settings.wording).toMatchObject({
      bannerTop: "Fresh on {server}",
      bannerLabel: "For {name}",
    });
    // Saved: the section shows what was kept.
    await expect(again.getByTestId("wording-save")).toBeDisabled();
    await expect(name).toHaveValue("The Den");
    await settled();
    await drawn.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${shots}/text-requests-arrival-custom.png` });

    // Cleared, it goes back to the server's own name and Hearth's own words.
    await name.fill("");
    await again.getByTestId("wording-bannerTop").fill("");
    await again.getByTestId("wording-bannerLabel").fill("");
    await expect(again.getByTestId("preview-ready")).toContainText("New on Sample Plex: Tracker");
    await again.getByTestId("wording-save").click();
    await expect.poll(async () => (await view(request)).serverName).toBe("Sample Plex");
    const kept = await view(request);
    expect(kept.settings.serverName).toBe("");
    expect(kept.settings.wording).toMatchObject({
      bannerTop: "New on {server}",
      bannerLabel: "Your request",
    });
    await expect(again.getByTestId("wording-bannerTop")).toHaveValue("New on {server}");

    // The movie lands. "Check now" finds it: Mary's request is ready, and the text she would get
    // names the Plex it landed on, links the title's own trailer and opens it in Plex, with the
    // banner.
    await request.post("/api/test/fake-apps", {
      data: { media: { have: { tmdbId: 9101, on: true } } },
    });
    await again.getByTestId("check-arrivals").click();
    await expect(
      page
        .getByTestId("text-request-row")
        .filter({ hasText: "Mary: Harbor Lights (2019)" })
        .first(),
    ).toContainText("Arrived", { timeout: 30_000 });
    const landed = (await view(request)).log.find(
      (m) => m.direction === "out" && m.body.startsWith("New on"),
    )!;
    expect(landed.body).toBe(
      "New on Sample Plex: Harbor Lights (2019), your request.\n\n🔴 Trailer on YouTube\nhttps://www.youtube.com/watch?v=harborTrl01\n\n━━━━━━━━━━━━\n\n🟠 Watch on Plex\nhttps://app.plex.tv/desktop/#!/server/sample-plex-machine/details?key=%2Flibrary%2Fmetadata%2F101",
    );
    expect(landed).toMatchObject({ status: "test", picture: true });
    // The picture is a real JPEG, small enough for a picture message, and only the owner's.
    const jpeg = await request.get(`/api/text-requests/messages/${landed.id}/picture`);
    expect(jpeg.headers()["content-type"]).toBe("image/jpeg");
    const bytes = await jpeg.body();
    expect(bytes.subarray(0, 3).toString("hex")).toBe("ffd8ff");
    expect(bytes.length).toBeLessThan(280_000);
    const shown = page.getByTestId("text-log-picture").first();
    await shown.scrollIntoViewIfNeeded();
    await expect
      .poll(() => shown.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
      .toBe(1200);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${shots}/text-requests-arrival-log.png` });
    await testInfo.attach("arrival-banner", { body: bytes, contentType: "image/jpeg" });

    // Now it is in the library: asked for again, Ember answers at once, like an arrival, with
    // the trailer, the Plex link and the "already here" picture. Nothing waits for approval.
    await page.getByTestId("test-from").selectOption({ label: "Mary" });
    await page.getByTestId("test-body").fill("do you have Harbor Lights?");
    await page.getByTestId("test-send").click();
    await expect(page.getByTestId("test-result")).toBeVisible({ timeout: 20_000 });
    await expect
      .poll(
        async () =>
          (await view(request)).log.find(
            (m) => m.direction === "out" && m.body.startsWith("Good news"),
          )?.body,
        { timeout: 20_000 },
      )
      .toBe(
        "Good news: Harbor Lights (2019) is already on Sample Plex.\n\n🔴 Trailer on YouTube\nhttps://www.youtube.com/watch?v=harborTrl01\n\n━━━━━━━━━━━━\n\n🟠 Watch on Plex\nhttps://app.plex.tv/desktop/#!/server/sample-plex-machine/details?key=%2Flibrary%2Fmetadata%2F101",
      );
    const have = (await view(request)).log.find(
      (m) => m.direction === "out" && m.body.startsWith("Good news"),
    )!;
    expect(have).toMatchObject({ status: "test", picture: true });
    const haveJpeg = await (
      await request.get(`/api/text-requests/messages/${have.id}/picture`)
    ).body();
    expect(haveJpeg.subarray(0, 3).toString("hex")).toBe("ffd8ff");
    expect(haveJpeg.length).toBeLessThan(280_000);
    expect(haveJpeg.equals(bytes)).toBe(false);
    await page.goto("/settings#request-line");
    const haveShown = page.getByTestId("text-log-picture").first();
    await haveShown.scrollIntoViewIfNeeded();
    await expect
      .poll(() => haveShown.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
      .toBe(1200);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${shots}/text-requests-have-log.png` });
    await (
      await import("node:fs/promises")
    ).writeFile(`${shots}/text-requests-have-banner.jpg`, haveJpeg);

    // The phone says how it reads messages, and the page says so in words. Plain texts only is
    // shown as something to fix, since most messages today are chat messages.
    const made = (await (
      await request.post("/api/text-requests/phone", { data: { name: "Pixel 7" } })
    ).json()) as { key: string };
    const phone = await api.newContext({
      baseURL: testInfo.project.use.baseURL,
      extraHTTPHeaders: { authorization: `Bearer ${made.key}` },
    });
    try {
      expect((await phone.get("/api/text-relay/outbox?paths=sms")).ok()).toBe(true);
      await page.goto("/settings#request-line");
      const reading = page.getByTestId("request-line-reading");
      await expect(reading).toContainText("Reading plain texts only", { timeout: 20_000 });
      expect((await phone.get("/api/text-relay/outbox?paths=chat,sms")).ok()).toBe(true);
      await expect(reading).toContainText(
        "Reading every message: chat messages (RCS), picture messages, group chats and plain texts.",
        { timeout: 20_000 },
      );
      await reading.scrollIntoViewIfNeeded();
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${shots}/text-requests-reading.png` });

      // The phone says which messages it saw and why one was not passed on (a contact's name it
      // could not put a number to): the page says so in words, with the fix next to it.
      const saw = JSON.stringify({
        l: true,
        c: true,
        m: [{ t: Date.now() - 30_000, r: "sender", s: "Jon Spare" }],
      });
      expect(
        (
          await phone.get("/api/text-relay/outbox?paths=chat,sms", {
            headers: { "x-hearth-saw": Buffer.from(saw).toString("base64url") },
          })
        ).ok(),
      ).toBe(true);
      const item = page.getByTestId("request-line-saw-item").first();
      await expect(item).toContainText("From Jon Spare: kept on the phone.", { timeout: 20_000 });
      await item.scrollIntoViewIfNeeded();
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${shots}/text-requests-saw.png` });
      await item.getByRole("button", { name: 'Add "Jon Spare" to Who can ask' }).click();
      await expect(page.getByTestId("text-person-name")).toHaveValue("Jon Spare");
      await expect(page.getByTestId("text-person-phone")).toBeFocused();
    } finally {
      await phone.dispose();
      await request.delete("/api/text-requests/phone");
    }
    await (
      await import("node:fs/promises")
    ).writeFile(`${shots}/text-requests-arrival-banner.jpg`, bytes);
  } finally {
    // Tests share one Hearth: leave nobody on the list and no stand-in request behind.
    const left = await view(request);
    for (const p of left.people.filter((x) => x.name === "Mary" || x.name === "Riley"))
      await request.delete(`/api/text-requests/people/${p.id}`);
    for (const r of left.requests.filter((x) => x.state === "pending"))
      await request.post(`/api/text-requests/${r.id}/decision`, { data: { decision: "decline" } });
    for (const r of left.requests.filter((x) => x.state === "unknown"))
      await request.post(`/api/text-requests/${r.id}/block`, { data: {} });
    for (const r of left.requests.filter((x) => x.state === "failed"))
      await request.post(`/api/text-requests/${r.id}/tell`, { data: { send: false } });
    await request.put("/api/text-requests/settings", { data: { serverName: before } });
    await request.post(`/api/services/${id}/remove`, { data: {} });
    await request.post(`/api/services/${plex}/remove`, { data: {} });
    await request.post("/api/test/fake-apps", { data: { media: { reset: true } } });
  }
});
