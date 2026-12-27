import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import type { TextRequest } from "@dragon-control/core";
import { LOG_WORDS, STATE_WORDS, replyPreview, testOutcome } from "./RequestLine";
import { readingWords } from "@dragon-control/core";
import { appLineStatus } from "../../data/textRequests";
import { TextRequestCard, requestDetail, requestHeadline } from "./TextRequestCard";

// The approval card: who asked for what in one sentence, the poster through Hearth, their own
// words, and the answer on the card itself.

const request = (o: Partial<TextRequest> = {}): TextRequest => ({
  id: "r1",
  at: new Date(Date.now() - 3 * 60_000).toISOString(),
  from: "Mary",
  phone: "+15550102233",
  personId: "p1",
  text: "can you get the new season of Tracker",
  state: "pending",
  title: { mediaType: "tv", tmdbId: 42, title: "Tracker", year: 2024, poster: "/tracker.jpg" },
  seasons: [3],
  serviceId: "seerr",
  serviceName: "Seerr",
  jobId: "job-1",
  approval: { fingerprint: "abc123", expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
  test: false,
  updatedAt: new Date().toISOString(),
  ...o,
});

const html = (r: TextRequest, linked = false) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <TextRequestCard request={r} linked={linked} />
      </MemoryRouter>
    </QueryClientProvider>,
  );

describe("the approval card", () => {
  it("says who wants what, with the poster, their words, and Approve and Decline", () => {
    const out = html(request());
    expect(out).toContain("Mary wants Tracker (2024), season 3");
    expect(out).toContain("TV show · Through Seerr");
    expect(out).toContain("can you get the new season of Tracker");
    expect(out).toContain("/api/services/seerr/dashboard/poster?path=%2Ftracker.jpg");
    expect(out).toContain('data-testid="text-request-approve"');
    expect(out).toContain('data-testid="text-request-decline"');
    expect(out).toContain("Text request awaiting your approval");
    expect(out).not.toContain("Test</span>");
  });

  it("shows their words as text, never as markup", () => {
    const out = html(request({ text: '<img src=x onerror="alert(1)"> can you get Dune' }));
    expect(out).not.toContain("<img src=x");
    expect(out).toContain("&lt;img src=x");
  });

  it("cannot approve without the plan it shows", () => {
    const out = html(request({ approval: undefined }));
    expect(out).toMatch(/disabled=""[^>]*data-testid="text-request-approve"/);
  });

  it("marks a test text, and says approving it is real", () => {
    const out = html(request({ test: true }));
    expect(out).toContain("Test</span>");
    expect(out).toContain("Approving it really requests the title; no text is sent.");
  });

  it("asks who an unknown number is, with Allow and Block and nothing to approve", () => {
    const r = request({
      state: "unknown",
      from: "+1 (555) 010-9999",
      phone: "+15550109999",
      personId: undefined,
      jobId: undefined,
      approval: undefined,
      title: { mediaType: "movie", tmdbId: 9101, title: "Harbor Lights", year: 2019 },
      seasons: undefined,
    });
    const out = html(r);
    expect(requestHeadline(r)).toBe("Unknown number asked for Harbor Lights (2019)");
    expect(requestDetail(r)).toBe("Movie · +1 (555) 010-9999");
    expect(out).toContain("Who is this?");
    expect(out).toContain('data-testid="text-request-allow"');
    expect(out).toContain('data-testid="text-request-block"');
    expect(out).not.toContain('data-testid="text-request-approve"');
  });

  it("says a title is already there instead of asking", () => {
    const r = request({ state: "have", have: "available", told: false, approval: undefined });
    const out = html(r);
    expect(requestHeadline(r)).toBe("Mary asked for Tracker (2024), season 3");
    expect(requestDetail(r)).toBe("TV show · Already in your library");
    expect(out).toContain("Tell Mary");
    expect(out).toContain('data-testid="text-request-clear"');
    expect(out).not.toContain('data-testid="text-request-approve"');
    expect(requestDetail(request({ state: "have", have: "requested" }))).toBe(
      "TV show · Already requested, on its way",
    );
  });

  it("never drops a request that did not work: the reason, Try again and Clear", () => {
    const r = request({
      state: "failed",
      approval: undefined,
      note: "Seerr did not answer, so Tracker could not be checked.",
    });
    const out = html(r);
    expect(requestHeadline(r)).toBe("Mary asked for Tracker (2024), season 3");
    expect(requestDetail(r)).toBe("TV show · It didn't work");
    expect(out).toContain("Seerr did not answer, so Tracker could not be checked.");
    expect(out).toContain('data-testid="text-request-retry"');
    expect(out).toContain('data-testid="text-request-clear"');
    expect(out).not.toContain('data-testid="text-request-approve"');
  });

  it("links to the Request line from Home, and says when a whole show is asked for", () => {
    expect(html(request(), true)).toContain('href="/settings#request-line"');
    expect(html(request())).not.toContain('href="/settings#request-line"');
    expect(requestDetail(request({ seasons: "all" }))).toBe(
      "TV show · All seasons · Through Seerr",
    );
  });
});

describe("the Request line's words", () => {
  it("has plain words for every state and every kind of log line", () => {
    for (const w of [...Object.values(STATE_WORDS), ...Object.values(LOG_WORDS)]) {
      expect(w.length).toBeGreaterThan(2);
      expect(w).not.toMatch(/\u2014/);
    }
  });
  it("says what a test text led to", () => {
    expect(testOutcome("pending")).toMatch(/approval is waiting/);
    expect(testOutcome("ignored")).toMatch(/did not read that as a request/);
    expect(testOutcome("unknown")).toMatch(/not on your list/);
    expect(testOutcome("anything else")).toBe("Nothing happened.");
  });
});

describe("the replies as Settings previews them", () => {
  const on = { server: "The Den", tellWhenReady: true };
  it("promises a text when it lands only while that text is on", () => {
    expect(replyPreview("approved", "", on)).toBe(
      "Approved: Tracker (2024), season 3. I'll text you when it lands.",
    );
    expect(replyPreview("approved", "", { ...on, tellWhenReady: false })).toBe(
      "Approved: Tracker (2024), season 3. It'll show up in The Den when it's ready.",
    );
    // The owner's own words are shown as written, whatever the switch says.
    expect(replyPreview("approved", "Yes, {name}!", { ...on, tellWhenReady: false })).toBe(
      "Yes, Mary!",
    );
  });
  it("shows the already-in-your-library answer with its links too", () => {
    expect(replyPreview("available", "", on)).toBe(
      "Good news: Tracker (2024), season 3 is already on The Den.\n\n🔴 Trailer on YouTube\nhttps://www.youtube.com/watch?v=...\n\n━━━━━━━━━━━━\n\n🟠 Watch on Plex\nhttps://app.plex.tv/...",
    );
    // The other texts stay one sentence.
    expect(replyPreview("requested", "", on)).not.toContain("Watch");
    expect(replyPreview("declined", "", on)).not.toContain("Watch");
  });
  it("shows the arrival text with the server's name and where the links go", () => {
    expect(replyPreview("ready", "", on)).toBe(
      "New on The Den: Tracker (2024), season 3, your request.\n\n🔴 Trailer on YouTube\nhttps://www.youtube.com/watch?v=...\n\n━━━━━━━━━━━━\n\n🟠 Watch on Plex\nhttps://app.plex.tv/...",
    );
    expect(replyPreview("ready", "{title} is here.", { ...on, server: "Plex" })).toMatch(
      /^Tracker \(2024\), season 3 is here\.\n\n🔴 Trailer on YouTube\n/,
    );
  });
});

describe("how the phone is reading messages, in words", () => {
  it("says when every kind of message is caught, and when chat messages are missing", () => {
    expect(readingWords(["chat", "sms"])).toEqual({
      all: true,
      text: "Reading every message: chat messages (RCS), picture messages, group chats and plain texts.",
    });
    expect(readingWords(["chat"]).all).toBe(true);
    expect(readingWords(["chat"]).text).toContain("through the messaging app's notifications");
    const plain = readingWords(["sms"]);
    expect(plain.all).toBe(false);
    expect(plain.text).toContain("turn on chat messages on the phone");
    expect(readingWords([]).text).toContain("Not reading any messages");
    // An app from before chat messages says nothing about how it reads.
    expect(readingWords(undefined).text).toContain("Update the Hearth app");
  });

  it("reads what the app says about itself, and leaves out what an older app does not say", () => {
    const app = (answer: object) =>
      ({
        requestLineStatus: () => JSON.stringify(answer),
        requestLineStart: () => undefined,
        requestLineStop: () => undefined,
      }) as never;
    expect(
      appLineStatus(
        app({
          supported: true,
          on: true,
          permission: true,
          phone: "Pixel 7",
          chat: true,
          sms: true,
          contacts: false,
        }),
      ),
    ).toEqual({
      supported: true,
      on: true,
      permission: true,
      phone: "Pixel 7",
      chat: true,
      sms: true,
      contacts: false,
    });
    const older = appLineStatus(
      app({ supported: true, on: true, permission: true, phone: "Pixel 7" }),
    )!;
    expect("chat" in older || "contacts" in older).toBe(false);
  });
});
