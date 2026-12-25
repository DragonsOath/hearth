import { expect, test, type APIRequestContext } from "@playwright/test";

// The Request line (docs/design/TEXT_REQUESTS.md), with test texts from Settings and the sample
// Seerr (port 5055): a text becomes one approval on Home with the poster, approving it really
// asks Seerr, an unknown number waits for Allow or Block, and no text is ever sent for a test.

interface View {
  settings: { enabled: boolean };
  people: { id: string; name: string; phone: string }[];
  requests: { id: string; from: string; state: string; test: boolean; title?: { title: string } }[];
  log: { direction: string; status: string; body: string }[];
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
  test.setTimeout(150_000);
  const request = page.request;
  const run = `${testInfo.project.name}${Date.now() % 100000}`;
  const shots = `test-results/screens/${testInfo.project.name}`;
  // A number of its own per run, so the desktop and phone runs never share a person.
  const tail = String(1000 + (Date.now() % 9000));
  const mary = `555 010 ${tail}`;
  const stranger = `555 019 ${tail}`;
  const id = await seerrFor(request, run);
  await page.route("**/dashboard/poster?**", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: route.request().url().includes("9102")
        ? poster("Signal Hill", "#3b2a6b", "#b5547a")
        : poster("Harbor Lights", "#12314f", "#d98a3d"),
    }),
  );
  try {
    await page.goto("/settings#request-line");
    const line = page.getByTestId("request-line");
    await expect(line).toBeVisible({ timeout: 20_000 });
    // Off by default, and it says what is still missing in plain words.
    await expect(line.getByTestId("request-line-state")).toContainText("Off.");
    await expect(line.getByTestId("request-line-ready")).toContainText(
      `Requests go through Seerr ${run}`,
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
    await expect(card).toContainText("Can you get the movie Harbor Lights?");
    await expect(card).toContainText("Test");
    await expect(card.getByTestId("text-request-approve")).toBeEnabled();
    // The poster is asked of Hearth's own route (never the internet), and has loaded.
    await expect(card.locator("img")).toHaveAttribute(
      "src",
      `/api/services/${id}/dashboard/poster?path=%2Fposter9101.jpg`,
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
      sent.some((m) =>
        /^Approved: Harbor Lights \(2019\)\. It'll show up in .+ when it's ready\.$/.test(m.body),
      ),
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
    await request.post(`/api/services/${id}/remove`, { data: {} });
    await request.post("/api/test/fake-apps", { data: { media: { reset: true } } });
  }
});
