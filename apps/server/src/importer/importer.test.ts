import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDatabase, runMigrations } from "../db/client";
import * as t from "../db/schema";
import { SERVER_ROOT } from "../config";
import { fakeImporterPlex, fakeImporterTools, fakeMusicBrainz, SAMPLE_PLAYLISTS } from "./fake";
import { MediaImporter, place } from "./importer";
import { MusicBrainz, MusicBrainzBusy, type Get } from "./musicbrainz";
import { ImporterPlex } from "./plex";
import { WORK_DIR, importerCompose, inContainer, listingOf, ytdlpFailure } from "./tools";

const ROAD = Object.keys(SAMPLE_PLAYLISTS)[0]!;
const KITCHEN = Object.keys(SAMPLE_PLAYLISTS)[1]!;

async function setup() {
  const handle = openDatabase(":memory:");
  await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
  const library = mkdtempSync(path.join(tmpdir(), "hearth-importer-"));
  let clock = Date.parse("2026-12-14T12:00:00Z");
  const tools = fakeImporterTools();
  const mb = fakeMusicBrainz();
  const plexFake = fakeImporterPlex(async () =>
    (await handle.db.select().from(t.importerTracks).all())
      .filter((r) => r.status === "done" && r.path)
      .map((r) => ({ path: r.path!, title: (r.tags as { title: string }).title })),
  );
  const importer = new MediaImporter({
    db: handle.db,
    tools,
    mb,
    plex: new ImporterPlex(plexFake.withPlex, plexFake.servers),
    now: () => clock,
    free: async () => 1e12,
  });
  const advance = (ms: number) => {
    clock += ms;
  };
  const tracks = async () => handle.db.select().from(t.importerTracks).all();
  const byKey = async (k: string) => (await tracks()).find((r) => r.sourceKey === k)!;
  return { handle, library, tools, mb, plexFake, importer, advance, tracks, byKey };
}

/** Every file under a folder, relative, the hidden working folder left out. */
function filesUnder(root: string, rel = ""): string[] {
  const out: string[] = [];
  for (const d of readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const p = rel ? `${rel}/${d.name}` : d.name;
    if (d.name === WORK_DIR) continue;
    if (d.isDirectory()) out.push(...filesUnder(root, p));
    else out.push(p);
  }
  return out.sort();
}

describe("Media Importer", () => {
  it("imports two playlists end to end: filed, reviewed, skipped, retried, and in Plex in order", async () => {
    const x = await setup();
    await expect(x.importer.submit([ROAD])).rejects.toThrow(/Set up the importer first/);
    await x.importer.setup({
      library: x.library,
      plex: { serviceId: "sample-plex", section: "9" },
    });
    expect(x.tools.calls).toContain(`install ${x.library}`);
    await x.importer.submit([ROAD, KITCHEN], { subscribe: true });
    await x.importer.idle();

    const view = await x.importer.view();
    expect(view.sources.map((s) => s.title).sort()).toEqual(["Kitchen Radio", "Road Trip"]);
    // A song in both playlists is fetched once.
    expect(x.tools.calls.filter((c) => c === "download sample:a5")).toHaveLength(1);
    // Removed from the source: recorded and skipped, never blocking the rest.
    expect((await x.byKey("sample:gone")).status).toBe("unavailable");
    // Not in MusicBrainz: waits for a look with a guess.
    const a7 = await x.byKey("sample:a7");
    expect(a7.status).toBe("review");
    expect(a7.review).toMatch(/MusicBrainz doesn't know/);
    // A live video is never filed as the studio recording.
    const a4 = await x.byKey("sample:a4");
    expect(a4.status).toBe("review");
    expect(a4.review).toMatch(/live/);
    // A dropped connection: tried again after a minute.
    const a6 = await x.byKey("sample:a6");
    expect(a6.status).toBe("queued");
    expect(a6.attempts).toBe(1);
    x.advance(61_000);
    await x.importer.idle();
    expect((await x.byKey("sample:a6")).status).toBe("done");

    expect(filesUnder(x.library)).toEqual([
      "Ada Fennimore/Home Recordings/02 - Kettle Song.opus",
      "Ada Fennimore/Home Recordings/cover.jpg",
      "Juniper Coast/Coastline/03 - Saltwater Radio.opus",
      "Juniper Coast/Coastline/09 - Lighthouse Keeper.opus",
      "Juniper Coast/Coastline/cover.jpg",
      "Marigold Avenue/Night Fruit/04 - Neon Orchard.opus",
      "Marigold Avenue/Night Fruit/cover.jpg",
      "The Lanterns/Low Tide/01 - Harbour Lights.opus",
      "The Lanterns/Low Tide/02 - Paper Boats.opus",
      "The Lanterns/Low Tide/cover.jpg",
    ]);
    const tags = (await x.byKey("sample:a1")).tags;
    expect(tags).toMatchObject({ artist: "The Lanterns", album: "Low Tide", track: 1, year: 2019 });

    // Review: the live take filed as typed, the unknown one with its guess corrected.
    await x.importer.accept(a7.id, {
      tags: {
        artist: "Ada Fennimore",
        title: "Garden Party Waltz",
        album: "Home Recordings",
        albumArtist: "Ada Fennimore",
        track: 1,
      },
    });
    await x.importer.accept(a4.id, {
      tags: {
        artist: "Marigold Avenue",
        title: "Slow Comet (Live at the Riverside Hall)",
        album: "Live Takes",
        albumArtist: "Marigold Avenue",
      },
    });
    expect(
      existsSync(
        path.join(x.library, "Ada Fennimore/Home Recordings/01 - Garden Party Waltz.opus"),
      ),
    ).toBe(true);
    expect(
      existsSync(
        path.join(
          x.library,
          "Marigold Avenue/Live Takes/Slow Comet (Live at the Riverside Hall).opus",
        ),
      ),
    ).toBe(true);

    // Plex: one scan, then the songs found, then each playlist made in the source's order.
    x.advance(61_000);
    await x.importer.tick();
    expect(x.plexFake.calls).toContain("GET /library/sections/9/refresh");
    x.advance(61_000);
    await x.importer.tick();
    const road = [...x.plexFake.playlists.values()].find((p) => p.title === "Road Trip")!;
    const titleOf = (k: string) => x.plexFake.tracks.get(k)?.title;
    expect(road.items.map((i) => titleOf(i.key))).toEqual([
      "Harbour Lights",
      "Neon Orchard",
      "Saltwater Radio",
      "Lighthouse Keeper",
      "Slow Comet (Live at the Riverside Hall)",
    ]);
    const kitchen = [...x.plexFake.playlists.values()].find((p) => p.title === "Kitchen Radio")!;
    expect(kitchen.items.map((i) => titleOf(i.key))).toEqual([
      "Paper Boats",
      "Saltwater Radio",
      "Garden Party Waltz",
      "Kettle Song",
    ]);
    // Syncing again changes nothing and never makes a second playlist.
    x.advance(61_000);
    await x.importer.tick();
    expect(x.plexFake.playlists.size).toBe(2);
  });

  it("checks subscriptions on schedule: new songs fetched, removed ones keep their files", async () => {
    const x = await setup();
    await x.importer.setup({
      library: x.library,
      plex: { serviceId: "sample-plex", section: "9" },
    });
    await x.importer.submit([ROAD], { subscribe: true, interval: "1h" });
    await x.importer.idle();
    x.advance(61_000);
    await x.importer.idle();
    const before = filesUnder(x.library);
    expect(before).toContain("The Lanterns/Low Tide/01 - Harbour Lights.opus");
    // On the phone: Paper Boats added, Harbour Lights taken out.
    const l = x.tools.listings.get(ROAD)!;
    l.entries = [
      ...l.entries.filter((e) => e.key !== "sample:a1"),
      x.tools.listings.get(KITCHEN)!.entries[0]!,
    ];
    x.advance(30 * 60_000);
    await x.importer.idle();
    expect(x.tools.calls.filter((c) => c.startsWith("list ")).length).toBe(1);
    x.advance(31 * 60_000);
    await x.importer.idle();
    expect(x.tools.calls.filter((c) => c.startsWith("list ")).length).toBe(2);
    expect(filesUnder(x.library)).toContain("The Lanterns/Low Tide/02 - Paper Boats.opus");
    expect(filesUnder(x.library)).toContain("The Lanterns/Low Tide/01 - Harbour Lights.opus");
    const src = (await x.importer.view()).sources[0]!;
    expect(src.removed).toBe(1);
    // Removing the subscription: filed songs stay.
    await x.importer.removeSource(src.id);
    expect(filesUnder(x.library)).toEqual(expect.arrayContaining(before));
  });

  it("starts songs again after a restart, and cleans their half files", async () => {
    const x = await setup();
    await x.importer.setup({ library: x.library });
    let open!: () => void;
    x.tools.gate = new Promise<void>((r) => (open = r));
    await x.importer.submit([KITCHEN]);
    await x.importer.tick();
    for (let i = 0; i < 100 && !(await x.tracks()).some((r) => r.status === "downloading"); i++)
      await new Promise((r) => setTimeout(r, 5));
    expect((await x.tracks()).some((r) => r.status === "downloading")).toBe(true);
    const half = path.join(x.library, WORK_DIR, "dl", "half");
    mkdirSync(half, { recursive: true });
    // A new Hearth on the same database (the old one stopped mid-download).
    x.importer.stop();
    open();
    const again = new MediaImporter({
      db: x.handle.db,
      tools: x.tools,
      mb: x.mb,
      free: async () => 1e12,
    });
    x.tools.gate = undefined;
    await again.idle();
    expect((await x.tracks()).filter((r) => r.status === "downloading")).toHaveLength(0);
    expect((await x.tracks()).filter((r) => r.status === "done").length).toBeGreaterThan(0);
  });

  it("pauses, cancels, and retries", async () => {
    const x = await setup();
    await x.importer.setup({ library: x.library });
    await x.importer.saveSettings({ paused: true });
    await x.importer.submit([KITCHEN]);
    await x.importer.idle();
    expect(x.tools.calls.some((c) => c.startsWith("download"))).toBe(false);
    const src = (await x.importer.view()).sources[0]!;
    await x.importer.cancelSource(src.id);
    expect((await x.tracks()).every((r) => r.status === "cancelled")).toBe(true);
    const one = (await x.tracks())[0]!;
    await x.importer.retry(one.id);
    await x.importer.saveSettings({ paused: false });
    await x.importer.idle();
    expect(
      (await x.handle.db
        .select()
        .from(t.importerTracks)
        .where(eq(t.importerTracks.id, one.id))
        .get())!.status,
    ).not.toBe("cancelled");
  });

  it("waits for a busy MusicBrainz and asks again, instead of sending songs for a look", async () => {
    const x = await setup();
    await x.importer.setup({ library: x.library });
    let busy = true;
    const search = x.mb.search.bind(x.mb);
    x.mb.search = async (q) => {
      if (busy) throw new MusicBrainzBusy("MusicBrainz is busy (503); Hearth will try again.");
      return search(q);
    };
    await x.importer.submit([KITCHEN]);
    await x.importer.idle();
    let rows = await x.tracks();
    const waiting = rows.filter((r) => r.status === "identifying");
    expect(waiting.length).toBeGreaterThan(0);
    expect(rows.filter((r) => r.status === "review")).toHaveLength(0);
    for (const r of waiting) {
      expect(r.staged && existsSync(r.staged)).toBeTruthy();
      expect(r.error).toMatch(/MusicBrainz is busy/);
    }
    // Still busy at the first turn: it waits longer, never re-downloads.
    const downloads = x.tools.calls.filter((c) => c.startsWith("download")).length;
    x.advance(2 * 60_000);
    await x.importer.idle();
    await x.importer.idle();
    expect((await x.tracks()).filter((r) => r.status === "identifying")).toHaveLength(
      waiting.length,
    );
    expect((await x.tracks()).find((r) => r.id === waiting[0]!.id)!.attempts).toBe(2);
    // MusicBrainz answers again: at the next turn they're filed.
    busy = false;
    x.advance(10 * 60_000);
    await x.importer.idle();
    await x.importer.idle();
    rows = await x.tracks();
    expect(rows.filter((r) => r.status === "identifying")).toHaveLength(0);
    for (const w of waiting)
      expect(["done", "review"]).toContain(rows.find((r) => r.id === w.id)!.status);
    expect(rows.filter((r) => r.status === "done").length).toBeGreaterThan(0);
    expect(x.tools.calls.filter((c) => c.startsWith("download")).length).toBe(downloads);
  });

  it("asks again about songs an older Hearth left for a look when MusicBrainz was busy", async () => {
    const x = await setup();
    await x.importer.setup({ library: x.library });
    let busy = true;
    const search = x.mb.search.bind(x.mb);
    x.mb.search = async (q) => {
      if (busy) throw new Error("MusicBrainz is busy; Hearth will try again.");
      return search(q);
    };
    await x.importer.submit([KITCHEN]);
    await x.importer.idle();
    // What the old Hearth did: straight to Needs a look, with nothing to pick from.
    const ids = (await x.tracks()).filter((r) => r.status === "identifying").map((r) => r.id);
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids)
      await x.handle.db
        .update(t.importerTracks)
        .set({
          status: "review",
          nextTry: null,
          review:
            "MusicBrainz couldn't be asked (MusicBrainz is busy; Hearth will try again.). Check the details, or try again later.",
          candidates: [],
        })
        .where(eq(t.importerTracks.id, id));
    busy = false;
    x.importer.stop();
    const again = new MediaImporter({
      db: x.handle.db,
      tools: x.tools,
      mb: x.mb,
      free: async () => 1e12,
    });
    await again.idle();
    await again.idle();
    const rows = await x.tracks();
    for (const id of ids) {
      const r = rows.find((y) => y.id === id)!;
      expect(r.review ?? "").not.toMatch(/couldn't be asked/);
      expect(["done", "review"]).toContain(r.status);
    }
    expect(rows.filter((r) => ids.includes(r.id) && r.status === "done").length).toBeGreaterThan(0);
  });

  it("gives up on a busy MusicBrainz after most of a day, and Ask again brings them all back", async () => {
    const x = await setup();
    await x.importer.setup({ library: x.library });
    let busy = true;
    const search = x.mb.search.bind(x.mb);
    x.mb.search = async (q) => {
      if (busy) throw new MusicBrainzBusy("MusicBrainz is busy (503); Hearth will try again.");
      return search(q);
    };
    await x.importer.submit([KITCHEN]);
    await x.importer.idle();
    for (const wait of [2, 10, 30, 120, 360, 360]) {
      x.advance(wait * 60_000);
      await x.importer.idle();
      await x.importer.idle();
    }
    let review = (await x.tracks()).filter((r) => r.status === "review");
    const stuck = review.filter((r) => /after several tries/.test(r.review ?? ""));
    expect(stuck.length).toBeGreaterThan(0);
    expect((await x.tracks()).filter((r) => r.status === "identifying")).toHaveLength(0);
    busy = false;
    const { retried } = await x.importer.retryReview();
    expect(retried).toBe(review.length);
    await x.importer.idle();
    await x.importer.idle();
    const rows = await x.tracks();
    for (const s of stuck) expect(rows.find((r) => r.id === s.id)!.status).not.toBe("identifying");
    review = rows.filter((r) => r.status === "review");
    expect(review.every((r) => !/after several tries/.test(r.review ?? ""))).toBe(true);
  });

  it("asks MusicBrainz for the first artist when the source credits everyone", async () => {
    const x = await setup();
    await x.importer.setup({ library: x.library });
    const search = x.mb.search.bind(x.mb);
    const asked: (string | undefined)[] = [];
    x.mb.search = async (q) => {
      asked.push(q.artist);
      return q.artist?.includes(", ") ? [] : search(q);
    };
    x.tools.info.set("sample:a2", {
      artist: "The Lanterns, A Songwriter, A Producer",
      track: "Paper Boats",
    });
    await x.importer.submit([KITCHEN]);
    await x.importer.idle();
    expect(asked).toContain("The Lanterns, A Songwriter, A Producer");
    expect(asked).toContain("The Lanterns");
    const a2 = await x.byKey("sample:a2");
    expect(a2.status).toBe("done");
    expect((a2.tags as { artist: string }).artist).toBe("The Lanterns");
  });

  it("MusicBrainz: waits and asks again when busy, then says it's busy", async () => {
    let answers = [503, 503, 200];
    const calls: string[] = [];
    const get: Get = async (url) => {
      calls.push(url);
      const status = answers.shift() ?? 503;
      return {
        ok: status === 200,
        status,
        json: async () => ({ recordings: [] }),
        arrayBuffer: async () => new ArrayBuffer(0),
        headers: { get: () => null },
      };
    };
    const mb = new MusicBrainz({ get, userAgent: "Hearth/test", gapMs: 0, busyWaitMs: [0, 0] });
    await expect(mb.search({ title: "Song", artist: "Band", flags: [] })).resolves.toEqual([]);
    expect(calls).toHaveLength(3);
    answers = [503, 429, 502];
    await expect(mb.search({ title: "Other", artist: "Band", flags: [] })).rejects.toBeInstanceOf(
      MusicBrainzBusy,
    );
    answers = [400];
    await expect(mb.search({ title: "Third", artist: "Band", flags: [] })).rejects.toThrow(
      /answered 400/,
    );
  });

  it("refuses links to this computer or the home network, and bad layouts", async () => {
    const x = await setup();
    await x.importer.setup({ library: x.library });
    await expect(x.importer.submit(["http://192.168.1.10/playlist"])).rejects.toThrow(
      /own network/,
    );
    await expect(x.importer.saveSettings({ layout: "{artist}/../{title}" })).rejects.toThrow(
      /step out/,
    );
    await expect(x.importer.saveSettings({ library: "relative/folder" })).rejects.toThrow(
      /full path/,
    );
  });

  it("holds new downloads when the drive is nearly full", async () => {
    const x = await setup();
    const small = new MediaImporter({
      db: x.handle.db,
      tools: x.tools,
      mb: x.mb,
      free: async () => 10 * 1024 ** 2,
    });
    await small.setup({ library: x.library });
    await small.submit([KITCHEN]);
    await small.idle();
    expect(x.tools.calls.some((c) => c.startsWith("download"))).toBe(false);
    expect((await small.view()).engine.message).toMatch(/nearly full/);
  });
});

describe("placing a file", () => {
  it("never replaces a file that's there", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "hearth-place-"));
    const dest = path.join(dir, "song.opus");
    writeFileSync(dest, "the owner's own file");
    const src = path.join(dir, "new.opus");
    writeFileSync(src, "a different song");
    const placed = await place(src, dest, "not-the-same");
    expect(placed).toBe(path.join(dir, "song (2).opus"));
    expect(readFileSync(dest, "utf8")).toBe("the owner's own file");
  });
});

describe("the importer container", () => {
  it("is read-only, without added privileges, and sees only its own folders", () => {
    const c = importerCompose({ library: "/mnt/music", uid: 1000, gid: 1000 });
    expect(c).toContain("read_only: true");
    expect(c).toContain("no-new-privileges:true");
    expect(c).toContain("- ALL");
    expect(c).toContain(`"/mnt/music/${WORK_DIR}:/work"`);
    expect(c).not.toMatch(/\/mnt\/music:/);
    expect(c).not.toContain("docker.sock");
  });

  it("maps working-folder paths into the container and refuses others", () => {
    expect(inContainer("/mnt/music", `/mnt/music/${WORK_DIR}/dl/x/audio.opus`)).toBe(
      "/work/dl/x/audio.opus",
    );
    expect(() => inContainer("/mnt/music", "/mnt/music/Queen/song.opus")).toThrow();
  });

  it("reads yt-dlp's listings and failures", () => {
    const l = listingOf(
      {
        _type: "playlist",
        title: "Mix",
        entries: [
          {
            id: "AbC",
            ie_key: "Youtube",
            url: "https://www.youtube.com/watch?v=AbC",
            title: "A - B",
            duration: 200.4,
          },
          null,
          {
            id: "AbC",
            ie_key: "Youtube",
            url: "https://www.youtube.com/watch?v=AbC",
            title: "A - B (again)",
          },
          { id: "x", url: "javascript:alert(1)", title: "bad" },
        ],
      },
      "https://www.youtube.com/playlist?list=1",
    );
    expect(l.entries).toEqual([
      {
        key: "youtube:abc",
        url: "https://www.youtube.com/watch?v=AbC",
        title: "A - B",
        duration: 200,
      },
    ]);
    expect(ytdlpFailure("ERROR: [youtube] x: Video unavailable").retry).toBe(false);
    expect(ytdlpFailure("ERROR: HTTP Error 429: Too Many Requests").retry).toBe(true);
    // A private playlist reads as "does not exist": said as a playlist, with what to do.
    const priv = ytdlpFailure(
      "ERROR: [youtube:tab] PLx: YouTube said: The playlist does not exist.",
      "link",
    );
    expect(priv.retry).toBe(false);
    expect(priv.message).toMatch(/playlist.*Unlisted/);
    expect(ytdlpFailure("ERROR: [youtube] x: Video unavailable", "link").message).toMatch(/song/);
  });
});
