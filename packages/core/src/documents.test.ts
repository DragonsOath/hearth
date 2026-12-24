import { describe, expect, it } from "vitest";
import {
  DOCUMENT_PROBLEMS,
  ROOM_DOCUMENT_LIMITS,
  cleanDocumentPath,
  documentExtension,
  documentFolder,
  documentName,
  documentProblem,
  documentReadability,
  documentSize,
  isPlainTextDocument,
  isRoomId,
  isRoomKind,
} from "./documents";

// Documents in a room (the Council and the War Room): the one rule for where a document may sit,
// what an agent that only talks can read, and when a room is full.

describe("a document's place in a room", () => {
  it("keeps an ordinary name and its folders, with forward slashes", () => {
    expect(cleanDocumentPath("notes.txt")).toBe("notes.txt");
    expect(cleanDocumentPath("Letters/Cover Letter (final).docx")).toBe(
      "Letters/Cover Letter (final).docx",
    );
    expect(cleanDocumentPath("Riverbend Bakery\\menus\\spring.pdf")).toBe(
      "Riverbend Bakery/menus/spring.pdf",
    );
    expect(cleanDocumentPath("a//b/./c.md")).toBe("a/b/c.md");
    expect(cleanDocumentPath("résumé/Zoë's plan.md")).toBe("résumé/Zoë's plan.md");
  });

  it("refuses every way of climbing out of the room", () => {
    for (const bad of [
      "../secret.txt",
      "..\\secret.txt",
      "a/../../secret.txt",
      "a/b/../../../etc/passwd",
      "..",
      "../",
      "a/..",
      "....//secret.txt",
      "a/.../b.txt",
      ". ./b.txt",
      "..%2F..%2Fsecret",
    ])
      expect(cleanDocumentPath(bad), bad).toBeNull();
  });

  it("refuses a path that starts at a root or names a drive", () => {
    for (const bad of [
      "/etc/passwd",
      "\\Windows\\system32\\config",
      "\\\\server\\share\\file.txt",
      "//server/share/file.txt",
      "C:\\Users\\sample\\file.txt",
      "C:/Users/sample/file.txt",
      "c:file.txt",
      "notes/D:/file.txt",
    ])
      expect(cleanDocumentPath(bad), bad).toBeNull();
  });

  it("refuses hidden names, so a room never gains a .git or a .env", () => {
    for (const bad of [".git/config", "docs/.git/hooks/pre-commit", ".env", "a/.hidden.txt"])
      expect(cleanDocumentPath(bad), bad).toBeNull();
  });

  it("refuses names Windows cannot hold", () => {
    for (const bad of [
      "CON",
      "nul.txt",
      "docs/COM1.log",
      "lpt9",
      "what?.txt",
      "a<b>.txt",
      'say "hi".txt',
      "pipe|name.txt",
      "star*.txt",
      "trailing.",
      "trailing ",
      " leading.txt",
      "tab\tname.txt",
      "nul\u0000byte.txt",
      "line\nbreak.txt",
    ])
      expect(cleanDocumentPath(bad), JSON.stringify(bad)).toBeNull();
  });

  it("refuses nothing at all, a path too deep and a name too long", () => {
    expect(cleanDocumentPath("")).toBeNull();
    expect(cleanDocumentPath("///")).toBeNull();
    expect(cleanDocumentPath(undefined)).toBeNull();
    expect(cleanDocumentPath(42)).toBeNull();
    const deep = Array.from({ length: ROOM_DOCUMENT_LIMITS.depth + 1 }, (_, i) => `f${i}`);
    expect(cleanDocumentPath(deep.join("/"))).toBeNull();
    expect(cleanDocumentPath(deep.slice(1).join("/"))).toBe(deep.slice(1).join("/"));
    expect(cleanDocumentPath(`${"n".repeat(ROOM_DOCUMENT_LIMITS.nameLength + 1)}.txt`)).toBeNull();
    expect(cleanDocumentPath("x".repeat(5000))).toBeNull();
  });

  it("never returns a path with a part that is empty, a dot, or two dots", () => {
    for (const raw of ["a/b.txt", "a\\b\\c.txt", "./a/./b.txt", "a//b.txt", "x/y/z/notes.md"]) {
      const clean = cleanDocumentPath(raw)!;
      expect(clean).not.toBeNull();
      for (const part of clean.split("/")) expect(["", ".", ".."]).not.toContain(part);
      expect(clean.startsWith("/")).toBe(false);
      expect(clean).not.toContain("\\");
    }
  });
});

describe("names and sizes", () => {
  it("splits a path into its folder and its name", () => {
    expect(documentName("letters/cover.docx")).toBe("cover.docx");
    expect(documentFolder("letters/cover.docx")).toBe("letters/");
    expect(documentName("cover.docx")).toBe("cover.docx");
    expect(documentFolder("cover.docx")).toBe("");
    expect(documentExtension("Cover Letter.DOCX")).toBe(".docx");
    expect(documentExtension("a.b/README")).toBe("");
  });

  it("says a size the way a person would", () => {
    expect(documentSize(840)).toBe("840 bytes");
    expect(documentSize(12 * 1024)).toBe("12 KB");
    expect(documentSize(3.4 * 1024 * 1024)).toBe("3.4 MB");
    expect(documentSize(25 * 1024 * 1024)).toBe("25 MB");
    expect(documentSize(-1)).toBe("0 bytes");
  });

  it("knows a room's id from anything that could name another folder", () => {
    expect(isRoomId("3f2b6c1e-9a4d-4e0f-8b7a-1c2d3e4f5a6b")).toBe(true);
    expect(isRoomId("garden-plan-2")).toBe(true);
    for (const bad of ["", "..", "a/b", "a\\b", "-x", "a.b", "a b", "x".repeat(65), 7, null])
      expect(isRoomId(bad), String(bad)).toBe(false);
    expect(isRoomKind("council")).toBe(true);
    expect(isRoomKind("war-room")).toBe(true);
    expect(isRoomKind("lair")).toBe(false);
  });
});

describe("what an agent that only talks can read", () => {
  it("reads text, and the documents Hearth can take the words out of", () => {
    for (const name of ["notes.txt", "plan.MD", "prices.csv", "data.json", "page.html"])
      expect(documentReadability(name), name).toEqual({ chatReadable: true });
    for (const name of ["resume.pdf", "letter.docx", "letter.odt"])
      expect(documentReadability(name).chatReadable, name).toBe(true);
    expect(isPlainTextDocument("notes.txt")).toBe(true);
    expect(isPlainTextDocument("letter.docx")).toBe(false);
  });

  it("says in plain words why it cannot read the rest", () => {
    expect(documentReadability("photo.JPG")).toEqual({
      chatReadable: false,
      chatNote: "An agent that only talks cannot see pictures.",
    });
    expect(documentReadability("budget.xlsx").chatNote).toMatch(/spreadsheet.*CSV/);
    expect(documentReadability("talk.pptx").chatNote).toMatch(/slides/);
    expect(documentReadability("bundle.zip").chatNote).toMatch(/archive/);
    expect(documentReadability("voice.mp3").chatNote).toMatch(/sound/);
    expect(documentReadability("clip.mp4").chatNote).toMatch(/video/);
    expect(documentReadability("old.doc").chatNote).toMatch(/\.docx or PDF/);
    expect(documentReadability("thing.xyz").chatNote).toMatch(/this kind of file/);
    expect(documentReadability("README").chatReadable).toBe(false);
  });
});

describe("when a room is full", () => {
  const empty = { files: 0, totalBytes: 0 };
  it("takes a file that fits", () => {
    expect(documentProblem({ path: "a.txt", size: 10 }, empty)).toBeNull();
  });
  it("refuses an empty file and one that is too large, by name", () => {
    expect(documentProblem({ path: "x/a.txt", size: 0 }, empty)).toBe(
      DOCUMENT_PROBLEMS.empty("a.txt"),
    );
    expect(
      documentProblem({ path: "x/big.pdf", size: ROOM_DOCUMENT_LIMITS.fileBytes + 1 }, empty),
    ).toBe(DOCUMENT_PROBLEMS.tooBig("big.pdf"));
    expect(DOCUMENT_PROBLEMS.tooBig("big.pdf")).toContain("25 MB");
  });
  it("refuses one file too many, but lets a file be replaced", () => {
    const full = { files: ROOM_DOCUMENT_LIMITS.files, totalBytes: 1000 };
    expect(documentProblem({ path: "a.txt", size: 10 }, full)).toBe(DOCUMENT_PROBLEMS.tooMany);
    expect(documentProblem({ path: "a.txt", size: 10 }, { ...full, replaces: 10 })).toBeNull();
  });
  it("refuses what would pass the room's size, counting what a replacement frees", () => {
    const nearly = { files: 3, totalBytes: ROOM_DOCUMENT_LIMITS.totalBytes - 5 };
    expect(documentProblem({ path: "a.txt", size: 10 }, nearly)).toBe(DOCUMENT_PROBLEMS.roomFull);
    expect(documentProblem({ path: "a.txt", size: 10 }, { ...nearly, replaces: 8 })).toBeNull();
  });
});
