import { describe, expect, it } from "vitest";
import {
  PHONE_SAW_REASONS,
  REQUEST_LINE_DEFAULTS,
  TEXT_REQUEST_APPROVED_QUIET,
  TEXT_REQUEST_PICTURES,
  TEXT_REQUEST_PICTURE_WORDING,
  TEXT_REQUEST_WORDING,
  arrivalText,
  fillWording,
  serverNameHint,
  tidyTitle,
  isPersonNumber,
  normalizePhone,
  phoneSawWords,
  isShortCode,
  readPhoneSaw,
  samePhone,
  showPhone,
  textRequestTitle,
} from "./text-requests";

describe("phone numbers", () => {
  it("compare the same however they are written", () => {
    expect(normalizePhone("+1 (555) 010-2233")).toBe("+15550102233");
    expect(normalizePhone("555.010.2233")).toBe("5550102233");
    expect(samePhone("+1 (555) 010-2233", "5550102233")).toBe(true);
    expect(samePhone("15550102233", "+15550102233")).toBe(true);
    expect(samePhone("5550102233", "5550102234")).toBe(false);
    // Short numbers only match exactly: a short code is never someone's last ten digits.
    expect(samePhone("72645", "5550172645")).toBe(false);
    expect(samePhone("", "")).toBe(false);
  });

  it("tell a person's number from a short code or a sender's name", () => {
    expect(isPersonNumber("+15550102233")).toBe(true);
    expect(isPersonNumber("555 010 2233")).toBe(true);
    expect(isPersonNumber("72645")).toBe(false);
    expect(isPersonNumber("VERIZON")).toBe(false);
    expect(isPersonNumber("")).toBe(false);
    expect(isPersonNumber("1234567890123456")).toBe(false);
  });

  it("are shown the way people read them", () => {
    expect(showPhone("+15550102233")).toBe("+1 (555) 010-2233");
    expect(showPhone("5550102233")).toBe("(555) 010-2233");
    expect(showPhone("+447700900123")).toBe("+447700900123");
  });
});

describe("what a text says", () => {
  it("names the title, its year and the seasons asked for", () => {
    const show = { mediaType: "tv" as const, tmdbId: 1, title: "Tracker", year: 2024 };
    expect(textRequestTitle(show, [3])).toBe("Tracker (2024), season 3");
    expect(textRequestTitle(show, [1, 2])).toBe("Tracker (2024), seasons 1, 2");
    expect(textRequestTitle(show, "all")).toBe("Tracker (2024)");
    expect(textRequestTitle({ mediaType: "movie", tmdbId: 2, title: "Dune" }, [1])).toBe("Dune");
  });

  it("fills in the owner's wording and leaves unknown blanks as written", () => {
    const values = { title: "Dune (2021)", name: "Mary", server: "Plex" };
    expect(fillWording(TEXT_REQUEST_WORDING.approved, values)).toBe(
      "Approved: Dune (2021). I'll text you when it lands.",
    );
    expect(fillWording(TEXT_REQUEST_APPROVED_QUIET, values)).toBe(
      "Approved: Dune (2021). It'll show up in Plex when it's ready.",
    );
    expect(fillWording(TEXT_REQUEST_WORDING.ready, { ...values, server: "The Den" })).toBe(
      "New on The Den: Dune (2021), your request.",
    );
    expect(fillWording("Hi {name}, {title} is on {server}. {unknown}", values)).toBe(
      "Hi Mary, Dune (2021) is on Plex. {unknown}",
    );
    expect(fillWording("x".repeat(500), values)).toHaveLength(300);
  });
});

describe("the text when a title lands", () => {
  const sentence = "New on The Den: Dune (2021), your request.";
  it("adds the trailer and where to watch, each only when there is a link", () => {
    expect(
      arrivalText(sentence, {
        trailer: "https://www.youtube.com/watch?v=abcdefghijk",
        watch: [{ app: "Plex", url: "https://app.plex.tv/x" }],
      }),
    ).toBe(
      "New on The Den: Dune (2021), your request.\n\n🔴 Trailer on YouTube\nhttps://www.youtube.com/watch?v=abcdefghijk\n\n━━━━━━━━━━━━\n\n🟠 Watch on Plex\nhttps://app.plex.tv/x",
    );
    expect(
      arrivalText(sentence, { watch: [{ app: "Jellyfin", url: "https://jf.example/x" }] }),
    ).toBe(`${sentence}\n\n🟣 Watch on Jellyfin\nhttps://jf.example/x`);
    expect(arrivalText(sentence, {})).toBe(sentence);
  });
});

describe("the server's name when none was typed", () => {
  it("says in plain words where the name comes from", () => {
    expect(serverNameHint({ name: "Sample Plex", from: "plex" })).toBe(
      "Using your Plex server's name: Sample Plex. Type another name to use that instead.",
    );
    expect(serverNameHint({ name: "homeserver", from: "jellyfin" })).toContain(
      "Using your Jellyfin server's name: homeserver.",
    );
    expect(serverNameHint({ name: "Movies", from: "emby" })).toContain("your Emby server's name");
    expect(serverNameHint({ name: "Lakehouse", from: "hearth" })).toContain(
      "this Hearth's name is used: Lakehouse.",
    );
    expect(serverNameHint({ name: "Plex", from: "apps" })).toContain("so texts say Plex.");
    expect(serverNameHint({ name: "the library", from: "none" })).toContain(
      "No Plex, Jellyfin or Emby is connected yet",
    );
  });
  it("has words for the picture that can be rewritten like the texts", () => {
    expect(TEXT_REQUEST_PICTURE_WORDING).toEqual([
      "bannerTop",
      "bannerLabel",
      "haveTop",
      "haveLabel",
    ]);
    // Each text that goes with a picture, and that picture's two lines.
    expect(TEXT_REQUEST_PICTURES).toEqual({
      ready: { top: "bannerTop", label: "bannerLabel" },
      available: { top: "haveTop", label: "haveLabel" },
    });
    expect(
      fillWording(TEXT_REQUEST_WORDING.haveTop, {
        title: "Dune",
        name: "Mary",
        server: "Sample Plex",
      }),
    ).toBe("Already on Sample Plex");
    expect(TEXT_REQUEST_WORDING.haveLabel).toBe("Ready to watch");
    expect(TEXT_REQUEST_WORDING.available).toBe("Good news: {title} is already on {server}.");
    expect(
      fillWording(TEXT_REQUEST_WORDING.bannerTop, {
        title: "Dune",
        name: "Mary",
        server: "Sample Plex",
      }),
    ).toBe("New on Sample Plex");
    expect(TEXT_REQUEST_WORDING.bannerLabel).toBe("Your request");
  });
});

describe("a title as people read it", () => {
  it("un-shouts a title listed all in capitals, and nothing else", () => {
    expect(tidyTitle("THE FURTHER MIS-ADVENTURES OF CLIFF BOOTH")).toBe(
      "The Further Mis-Adventures of Cliff Booth",
    );
    expect(tidyTitle("STAR WARS: A NEW HOPE")).toBe("Star Wars: A New Hope");
    expect(tidyTitle("STAR WARS EPISODE IV: THE RETURN")).toBe("Star Wars Episode IV: The Return");
    expect(tidyTitle("THE LORD OF THE RINGS")).toBe("The Lord of the Rings");
    expect(tidyTitle("  LOVE   ON  THE (LONG) WAY HOME ")).toBe("Love on the (Long) Way Home");
    // Left exactly as the request app has them.
    for (const kept of [
      "M3GAN",
      "RRR",
      "WALL·E",
      "IT",
      "F1",
      "MIB II",
      "TRON: Ares",
      "The Adventures of Cliff Booth",
      "se7en and the city of lost things",
      "2001: A Space Odyssey",
    ])
      expect(tidyTitle(kept)).toBe(kept);
  });
});

describe("the Request line's defaults", () => {
  it("start off, and never let a text approve anything", () => {
    expect(REQUEST_LINE_DEFAULTS.enabled).toBe(false);
    expect(REQUEST_LINE_DEFAULTS.approveByText).toBe(false);
    expect(REQUEST_LINE_DEFAULTS.ownerPhone).toBe("");
  });
});

describe("what the phone saw", () => {
  const t = 1_800_000_000_000;

  it("reads the phone's short report, newest first, and leaves out what it cannot have meant", () => {
    const saw = readPhoneSaw(
      JSON.stringify({
        l: false,
        c: true,
        m: [
          { t, r: "passed", s: "Mary" },
          { t: t + 1, r: "other_app", a: "WhatsApp" },
          { t: t + 2, r: "sender", s: "  Mom\u202e\n\u2764 ", n: 3 },
          { t: t + 3, r: "deleted" },
          { r: "old" },
          "x",
        ],
      }),
    );
    expect(saw).toEqual({
      listening: false,
      contacts: true,
      messages: [
        { at: new Date(t + 2).toISOString(), reason: "sender", sender: "Mom ❤", count: 3 },
        { at: new Date(t + 1).toISOString(), reason: "other_app", app: "WhatsApp" },
        { at: new Date(t).toISOString(), reason: "passed", sender: "Mary" },
      ],
    });
    expect(readPhoneSaw("{nope")).toBeUndefined();
    expect(readPhoneSaw("[]")).toBeUndefined();
    expect(readPhoneSaw("x".repeat(5000))).toBeUndefined();
    expect(readPhoneSaw(JSON.stringify({ m: [] }))).toEqual({
      listening: false,
      contacts: false,
      messages: [],
    });
  });

  it("says why in plain words, with the fix when there is one", () => {
    const at = new Date(t).toISOString();
    const noContacts = phoneSawWords(
      { at, reason: "sender", sender: "Jon Spare" },
      { contacts: false },
    );
    expect(noContacts.ok).toBe(false);
    expect(noContacts.fix).toEqual({ kind: "contacts" });
    expect(noContacts.text).toContain('add "Jon Spare" to Who can ask');
    const withContacts = phoneSawWords(
      { at, reason: "sender", sender: "Jon Spare" },
      { contacts: true },
    );
    expect(withContacts.fix).toEqual({ kind: "add", name: "Jon Spare" });
    // A short code is a business, never someone to add to Who can ask.
    const code = phoneSawWords({ at, reason: "sender", sender: "36005" }, { contacts: true });
    expect(code.fix).toBeUndefined();
    expect(code.ok).toBe(true);
    expect(code.text).toContain("automated sender");
    expect(isShortCode("36005")).toBe(true);
    expect(isShortCode("(425) 866-3601")).toBe(false);
    expect(isShortCode("Mary")).toBe(false);
    expect(phoneSawWords({ at, reason: "passed", sender: "Mary" }, { contacts: true })).toEqual({
      ok: true,
      text: "From Mary: passed on to Hearth.",
    });
    for (const reason of PHONE_SAW_REASONS) {
      const w = phoneSawWords({ at, reason, sender: "Mary" }, { contacts: true });
      expect(w.text.length).toBeGreaterThan(10);
      expect(w.text).not.toMatch(/\u2014/);
    }
  });
});
