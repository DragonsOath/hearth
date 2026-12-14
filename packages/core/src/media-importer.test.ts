import { describe, expect, it } from "vitest";
import {
  importUrlProblem,
  layoutProblem,
  nameSimilarity,
  parseVideoTitle,
  safeName,
  scoreCandidate,
  splitLinks,
  trackPath,
  versionFlags,
} from "./media-importer";

describe("parseVideoTitle", () => {
  it("splits artist and title and drops video dressing", () => {
    expect(parseVideoTitle("Queen - Bohemian Rhapsody (Official Video Remastered)")).toMatchObject({
      artist: "Queen",
      title: "Bohemian Rhapsody",
    });
    expect(parseVideoTitle("Daft Punk – Get Lucky [Official Audio] ft. Pharrell Williams")).toEqual(
      {
        artist: "Daft Punk",
        title: "Get Lucky",
        featuring: "Pharrell Williams",
        flags: [],
      },
    );
  });

  it("takes the artist from the channel when the title has none", () => {
    expect(parseVideoTitle("Bohemian Rhapsody", "Queen - Topic").artist).toBe("Queen");
    expect(parseVideoTitle("Hello (Official Music Video)", "AdeleVEVO")).toMatchObject({
      artist: "Adele",
      title: "Hello",
    });
  });

  it("keeps version words as flags", () => {
    expect(parseVideoTitle("Nirvana - About A Girl (Live On MTV Unplugged)").flags).toEqual(
      expect.arrayContaining(["live", "unplugged"]),
    );
    expect(parseVideoTitle("Song - Name (Acoustic Cover)").flags).toEqual(
      expect.arrayContaining(["cover", "acoustic"]),
    );
  });

  it("doesn't call a song's own name live", () => {
    expect(versionFlags("Oasis - Live Forever")).toEqual([]);
    expect(versionFlags("Wings - Live and Let Die")).toEqual([]);
    expect(versionFlags("Oasis - Live Forever (Live at Knebworth)")).toContain("live");
  });
});

describe("scoreCandidate", () => {
  const studio = {
    recordingId: "r1",
    artist: "Queen",
    title: "Bohemian Rhapsody",
    album: "A Night at the Opera",
    length: 355,
  };

  it("is sure of the same song, artist and length", () => {
    const s = scoreCandidate(
      { artist: "Queen", title: "Bohemian Rhapsody", flags: [], duration: 356 },
      studio,
    );
    expect(s.confidence).toBeGreaterThanOrEqual(90);
  });

  it("never files a live video as the studio recording, or the other way round", () => {
    const live = scoreCandidate(
      { artist: "Queen", title: "Bohemian Rhapsody", flags: ["live"], duration: 356 },
      studio,
    );
    expect(live.confidence).toBeLessThanOrEqual(60);
    expect(live.reasons.join(" ")).toMatch(/live/);
    const studioVideo = scoreCandidate(
      { artist: "Queen", title: "Bohemian Rhapsody", flags: [], duration: 356 },
      { ...studio, album: "Live Killers", releaseKind: "Album + Live" },
    );
    expect(studioVideo.confidence).toBeLessThanOrEqual(60);
  });

  it("marks a long way off length down", () => {
    const s = scoreCandidate(
      { artist: "Queen", title: "Bohemian Rhapsody", flags: [], duration: 500 },
      studio,
    );
    expect(s.confidence).toBeLessThan(85);
  });

  it("compares names loosely", () => {
    expect(nameSimilarity("Simon & Garfunkel", "Simon and Garfunkel")).toBe(1);
    expect(nameSimilarity("The Beatles", "Beatles")).toBe(1);
    expect(nameSimilarity("Beyoncé", "Beyonce")).toBe(1);
  });
});

describe("names and layout", () => {
  it("makes names safe on every system", () => {
    expect(safeName('AC/DC: "Back" in <Black>?')).toBe("AC_DC_ _Back_ in _Black__");
    expect(safeName("..")).toBe("Unknown");
    expect(safeName("CON")).toBe("_CON");
    expect(safeName("name. ")).toBe("name");
  });

  it("files a song as Artist/Album/01 - Title", () => {
    expect(
      trackPath(
        "{albumartist}/{album}/{track} - {title}",
        {
          artist: "Queen",
          albumArtist: "Queen",
          album: "A Night at the Opera",
          title: "Bohemian Rhapsody",
          track: 11,
        },
        "opus",
      ),
    ).toBe("Queen/A Night at the Opera/11 - Bohemian Rhapsody.opus");
  });

  it("files a song without an album or number tidily", () => {
    expect(
      trackPath(
        "{albumartist}/{album}/{track} - {title}",
        { artist: "X", albumArtist: "", album: "", title: "Y" },
        "m4a",
      ),
    ).toBe("X/Singles/Y.m4a");
  });

  it("can't be made to step out of the library", () => {
    const p = trackPath(
      "{artist}/{title}",
      { artist: "..", albumArtist: "", album: "", title: "../../etc/passwd" },
      "mp3",
    );
    expect(p.split("/")).toHaveLength(2);
    expect(p.split("/").every((part) => part !== ".." && !part.includes("/"))).toBe(true);
    expect(layoutProblem("{artist}/../{title}")).toBeDefined();
    expect(layoutProblem("{artist}/{album}")).toMatch(/title/);
    expect(layoutProblem("{artist}/{bogus}/{title}")).toMatch(/bogus/);
    expect(layoutProblem("{albumartist}/{album}/{track} - {title}")).toBeUndefined();
  });
});

describe("links", () => {
  it("accepts public web links only", () => {
    expect(importUrlProblem("https://www.youtube.com/playlist?list=PL123")).toBeUndefined();
    expect(importUrlProblem("ftp://example.com/x")).toBeDefined();
    expect(importUrlProblem("http://localhost:8080/x")).toBeDefined();
    expect(importUrlProblem("http://192.168.1.5/x")).toBeDefined();
    expect(importUrlProblem("http://[::1]/x")).toBeDefined();
    expect(importUrlProblem("http://nas.local/x")).toBeDefined();
    expect(importUrlProblem("https://user:pw@example.com/x")).toBeDefined();
    expect(importUrlProblem("https://example.com:8443/x")).toBeDefined();
    expect(importUrlProblem("not a link")).toBeDefined();
  });

  it("splits pasted links and drops repeats", () => {
    expect(
      splitLinks("https://a.com/1\nhttps://b.com/2, https://a.com/1  https://c.com/3"),
    ).toEqual(["https://a.com/1", "https://b.com/2", "https://c.com/3"]);
  });
});
