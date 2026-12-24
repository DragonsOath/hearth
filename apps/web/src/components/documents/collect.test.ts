import { describe, expect, it } from "vitest";
import { DOCUMENT_PROBLEMS, ROOM_DOCUMENT_LIMITS } from "@dragon-control/core";
import {
  carriesFiles,
  countLine,
  fromDrop,
  fromPicker,
  refusalLines,
  sortPicked,
  type DropItemLike,
  type EntryLike,
  type FileLike,
  type Gathered,
} from "./collect";

// Gathering what the owner picked or dropped into a room's Documents section: files and whole
// folders, what is left out, and what is refused before anything is sent. All samples are made up.

const file = (name: string, size = 10, webkitRelativePath = ""): FileLike =>
  Object.assign(new Blob(["x".repeat(size)]), { name, webkitRelativePath });

/** A file as a dropped folder holds it. */
const fileEntry = (name: string, size = 10): EntryLike => ({
  isFile: true,
  isDirectory: false,
  name,
  file: (ok) => ok(file(name, size)),
});

/** A folder as the browser hands it over: its children come in batches, then an empty one. */
const dirEntry = (name: string, children: EntryLike[], batch = 2): EntryLike => ({
  isFile: false,
  isDirectory: true,
  name,
  createReader: () => {
    let at = 0;
    return {
      readEntries: (ok) => {
        const next = children.slice(at, at + batch);
        at += batch;
        ok(next);
      },
    };
  },
});

const item = (entry: EntryLike | null, plain?: FileLike): DropItemLike => ({
  kind: "file",
  webkitGetAsEntry: () => entry,
  getAsFile: () => plain ?? null,
});

const paths = (g: Gathered) => g.picked.map((p) => p.path);

describe("files from a picker", () => {
  it("takes plain files by name, and a folder's files with their place in it", () => {
    expect(paths(fromPicker([file("notes.txt"), file("resume.pdf")]))).toEqual([
      "notes.txt",
      "resume.pdf",
    ]);
    const folder = fromPicker([
      file("spring.pdf", 10, "Riverbend Bakery/menus/spring.pdf"),
      file("brief.md", 10, "Riverbend Bakery/brief.md"),
      file(".DS_Store", 10, "Riverbend Bakery/.DS_Store"),
      file("config", 10, "Riverbend Bakery/.git/config"),
      file("Thumbs.db", 10, "Riverbend Bakery/photos/Thumbs.db"),
    ]);
    expect(paths(folder)).toEqual([
      "Riverbend Bakery/menus/spring.pdf",
      "Riverbend Bakery/brief.md",
    ]);
    expect(folder.hidden).toBe(3);
    expect(fromPicker(null)).toEqual({ picked: [], hidden: 0, tooMany: false });
  });

  it("stops reading a folder that holds far more than a room can", () => {
    const many = Array.from({ length: ROOM_DOCUMENT_LIMITS.files * 2 + 5 }, (_, i) =>
      file(`n${i}.txt`, 1, `big/n${i}.txt`),
    );
    const got = fromPicker(many);
    expect(got.tooMany).toBe(true);
    expect(got.picked).toHaveLength(ROOM_DOCUMENT_LIMITS.files * 2);
  });
});

describe("what was dropped", () => {
  it("walks whole folders to the bottom, reading every batch of a folder", async () => {
    const dropped = dirEntry("Riverbend Bakery", [
      fileEntry("brief.md"),
      dirEntry("menus", [
        fileEntry("spring.pdf"),
        fileEntry("autumn.pdf"),
        fileEntry("winter.pdf"),
      ]),
      dirEntry("letters", [dirEntry("2026", [fileEntry("cover.docx")])]),
      dirEntry(".git", [fileEntry("config"), fileEntry("HEAD")]),
      fileEntry(".DS_Store"),
      dirEntry("empty", []),
    ]);
    const got = await fromDrop({ items: [item(dropped), item(fileEntry("loose.txt"))] });
    expect(paths(got)).toEqual([
      "Riverbend Bakery/brief.md",
      "Riverbend Bakery/letters/2026/cover.docx",
      "Riverbend Bakery/menus/autumn.pdf",
      "Riverbend Bakery/menus/spring.pdf",
      "Riverbend Bakery/menus/winter.pdf",
      "loose.txt",
    ]);
    // The hidden folder counts once, the hidden file once.
    expect(got.hidden).toBe(2);
    expect(got.tooMany).toBe(false);
    expect(got.picked.every((p) => p.file.size === 10)).toBe(true);
  });

  it("asks every item for its entry at once, before waiting for anything", async () => {
    const asked: string[] = [];
    let handled = true;
    const lazy = (name: string): DropItemLike => ({
      kind: "file",
      webkitGetAsEntry: () => {
        // A browser answers only while the drop is being handled.
        asked.push(handled ? name : `${name} (too late)`);
        return handled ? fileEntry(name) : null;
      },
    });
    const pending = fromDrop({ items: [lazy("a.txt"), lazy("b.txt"), lazy("c.txt")] });
    handled = false;
    expect(asked).toEqual(["a.txt", "b.txt", "c.txt"]);
    expect(paths(await pending)).toEqual(["a.txt", "b.txt", "c.txt"]);
  });

  it("still takes plain files where folders cannot be read, and ignores what is not a file", async () => {
    const got = await fromDrop({
      items: [
        { kind: "string" },
        { kind: "file", getAsFile: () => file("plain.txt") },
        item(null, file("other.txt")),
      ],
    });
    expect(paths(got)).toEqual(["plain.txt", "other.txt"]);
    // An older browser: no items at all, only files.
    expect(paths(await fromDrop({ files: [file("old.txt")] }))).toEqual(["old.txt"]);
    expect(paths(await fromDrop(null))).toEqual([]);
  });

  it("gives up on a folder with far more files than a room can hold", async () => {
    const many = Array.from({ length: ROOM_DOCUMENT_LIMITS.files * 2 + 20 }, (_, i) =>
      fileEntry(`n${String(i).padStart(4, "0")}.txt`, 1),
    );
    const got = await fromDrop({ items: [item(dirEntry("big", many, 100))] });
    expect(got.tooMany).toBe(true);
    expect(got.picked).toHaveLength(ROOM_DOCUMENT_LIMITS.files * 2);
  });

  it("knows a drag of files from a drag of text", () => {
    expect(carriesFiles(["Files"])).toBe(true);
    expect(carriesFiles(["text/plain", "Files"])).toBe(true);
    expect(carriesFiles(["text/plain"])).toBe(false);
    expect(carriesFiles(null)).toBe(false);
  });
});

describe("what goes in, and what is refused first", () => {
  const gathered = (...files: [string, number][]): Gathered => ({
    picked: files.map(([path, size]) => ({ path, file: new Blob(["x".repeat(size)]) })),
    hidden: 0,
    tooMany: false,
  });

  it("cleans each path the way the server will", () => {
    const { ready, refused } = sortPicked(
      gathered(["Riverbend\\menus\\spring.pdf", 5], ["./notes.txt", 5]),
      [],
    );
    expect(ready.map((d) => d.path)).toEqual(["Riverbend/menus/spring.pdf", "notes.txt"]);
    expect(refused).toEqual([]);
  });

  it("refuses names that cannot be used, by the file's name", () => {
    const { ready, refused } = sortPicked(
      gathered(["../secret.txt", 5], [".env", 5], ["C:\\Users\\sample\\x.txt", 5], ["ok.txt", 5]),
      [],
    );
    expect(ready.map((d) => d.path)).toEqual(["ok.txt"]);
    expect(refused).toEqual([
      { name: "secret.txt", why: DOCUMENT_PROBLEMS.name },
      { name: ".env", why: DOCUMENT_PROBLEMS.name },
      { name: "x.txt", why: DOCUMENT_PROBLEMS.name },
    ]);
  });

  it("refuses an empty file and one that is too large", () => {
    const big = { path: "film.mp4", file: { size: ROOM_DOCUMENT_LIMITS.fileBytes + 1 } as Blob };
    const { ready, refused } = sortPicked(
      { picked: [{ path: "empty.txt", file: new Blob([]) }, big], hidden: 0, tooMany: false },
      [],
    );
    expect(ready).toEqual([]);
    expect(refused).toEqual([
      { name: "empty.txt", why: DOCUMENT_PROBLEMS.empty("empty.txt") },
      { name: "film.mp4", why: DOCUMENT_PROBLEMS.tooBig("film.mp4") },
    ]);
  });

  it("counts what is already in the room, and lets a document be replaced", () => {
    const room = Array.from({ length: ROOM_DOCUMENT_LIMITS.files }, (_, i) => ({
      path: `n${i}.txt`,
      size: 10,
    }));
    const { ready, refused } = sortPicked(gathered(["N0.TXT", 20], ["new.txt", 5]), room);
    expect(ready.map((d) => d.path)).toEqual(["N0.TXT"]);
    expect(refused).toEqual([{ name: "new.txt", why: DOCUMENT_PROBLEMS.tooMany }]);
  });

  it("stops at the room's size, counting each file it lets in", () => {
    const third = Math.floor(ROOM_DOCUMENT_LIMITS.totalBytes / 3);
    const sized = (path: string) => ({ path, file: { size: third + 10 } as Blob });
    const room = [{ path: "there.bin", size: third }];
    // (Each is under the one-file limit only if the limits allow; the room's size is what stops it.)
    const fits = third + 10 <= ROOM_DOCUMENT_LIMITS.fileBytes;
    const { ready, refused } = sortPicked(
      { picked: [sized("a.bin"), sized("b.bin")], hidden: 0, tooMany: false },
      room,
    );
    if (fits) {
      expect(ready.map((d) => d.path)).toEqual(["a.bin"]);
      expect(refused).toEqual([{ name: "b.bin", why: DOCUMENT_PROBLEMS.roomFull }]);
    } else {
      expect(ready).toEqual([]);
      expect(refused.map((r) => r.why)).toEqual([
        DOCUMENT_PROBLEMS.tooBig("a.bin"),
        DOCUMENT_PROBLEMS.tooBig("b.bin"),
      ]);
    }
  });

  it("takes a file picked twice once, the later one", () => {
    const { ready } = sortPicked(gathered(["notes.txt", 5], ["Notes.txt", 9]), []);
    expect(ready).toHaveLength(1);
    expect(ready[0]).toMatchObject({ path: "Notes.txt" });
    expect(ready[0]!.file.size).toBe(9);
  });

  it("says when hidden files were left out, and when a folder was too big to read", () => {
    const some = sortPicked({ picked: [], hidden: 1, tooMany: false }, []);
    expect(some.notes).toEqual(["1 hidden or system file was left out."]);
    expect(some.warnings).toEqual([]);
    const more = sortPicked({ picked: [], hidden: 4, tooMany: true }, []);
    expect(more.notes).toEqual(["4 hidden or system files were left out."]);
    expect(more.warnings[0]).toMatch(/more files than a room can take \(300 at most\)/);
  });
});

describe("the lines the owner reads", () => {
  it("says one reason once, with the files it goes for", () => {
    expect(
      refusalLines([
        { name: ".env", why: DOCUMENT_PROBLEMS.name },
        { name: "con.txt", why: DOCUMENT_PROBLEMS.name },
        { name: "film.mp4", why: DOCUMENT_PROBLEMS.tooBig("film.mp4") },
      ]),
    ).toEqual([
      `".env", "con.txt": ${DOCUMENT_PROBLEMS.name}`,
      DOCUMENT_PROBLEMS.tooBig("film.mp4"),
    ]);
    const many = Array.from({ length: 8 }, (_, i) => ({
      name: `f${i}.txt`,
      why: DOCUMENT_PROBLEMS.tooMany,
    }));
    expect(refusalLines(many)).toEqual([
      `"f0.txt", "f1.txt", "f2.txt", "f3.txt", "f4.txt" and 3 more: ${DOCUMENT_PROBLEMS.tooMany}`,
    ]);
    expect(refusalLines([])).toEqual([]);
  });

  it("counts the documents for the heading", () => {
    expect(countLine([])).toBe("None yet");
    expect(countLine([{ size: 1 }])).toBe("1 document");
    expect(countLine([{ size: 1 }, { size: 2 }])).toBe("2 documents");
  });
});
