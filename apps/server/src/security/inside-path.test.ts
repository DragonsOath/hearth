import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { OutsideFolderError, insidePath, insideRealPath } from "./inside-path";

// The one place a path made from outside words is built: what it lets through, and every way of
// writing "somewhere else" that it refuses. All names here are made up.

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true, maxRetries: 3 });
});
function setup() {
  const home = mkdtempSync(path.join(tmpdir(), "hearth-inside-"));
  dirs.push(home);
  const root = path.join(home, "room");
  mkdirSync(root);
  writeFileSync(path.join(home, "secret.txt"), "keep out");
  return { home, root };
}
/** A link to a folder. False when this computer does not let a test make one. */
function link(target: string, at: string): boolean {
  try {
    symlinkSync(target, at, "junction");
    return true;
  } catch {
    return false;
  }
}

describe("insidePath", () => {
  it("gives the full path of what is inside the folder", () => {
    const { root } = setup();
    expect(insidePath(root, "a.txt")).toBe(path.join(root, "a.txt"));
    expect(insidePath(root, "letters", "2026", "cover.docx")).toBe(
      path.join(root, "letters", "2026", "cover.docx"),
    );
    // Going down and back up is fine while it never leaves.
    expect(insidePath(root, "a", "..", "b.txt")).toBe(path.join(root, "b.txt"));
    expect(insidePath(root, "a/b.txt")).toBe(path.join(root, "a", "b.txt"));
    // A full path that is already inside is given back as it is.
    expect(insidePath(root, path.join(root, "a.txt"))).toBe(path.join(root, "a.txt"));
    // Names that only look odd are names.
    expect(insidePath(root, "..a")).toBe(path.join(root, "..a"));
    expect(insidePath(root, "a..")).toBe(path.join(root, "a.."));
    expect(insidePath(root, "%2e%2e%2fsecret.txt")).toBe(path.join(root, "%2e%2e%2fsecret.txt"));
  });

  it("refuses every way out of the folder, and the folder itself", () => {
    const { home, root } = setup();
    const out: string[][] = [
      [".."],
      ["../secret.txt"],
      ["..", "secret.txt"],
      ["a", "..", "..", "secret.txt"],
      ["a/../../secret.txt"],
      ["a/b/../../../secret.txt"],
      // An absolute path, here and on the other kind of computer.
      [path.join(home, "secret.txt")],
      ["/etc/passwd"],
      [path.resolve("/")],
      // The folder next door whose name starts the same way.
      ["../room-two/a.txt"],
      [`${root}-two`],
      // The folder itself is not inside itself.
      [],
      [""],
      ["."],
      ["a", ".."],
      [root],
      // A zero byte ends a name early for some of what reads it.
      ["a.txt\0.png"],
      ["\0"],
    ];
    for (const parts of out)
      expect(() => insidePath(root, ...parts), JSON.stringify(parts)).toThrow(OutsideFolderError);
    expect(readFileSync(path.join(home, "secret.txt"), "utf8")).toBe("keep out");
  });

  it("refuses Windows ways out: backslashes, another drive, a share", () => {
    const { root } = setup();
    // Whatever computer the test runs on, the rule is checked the way Windows reads paths.
    const win = path.win32;
    const base = "C:\\Hearth\\room";
    const check = (...parts: string[]) => {
      const full = win.resolve(base, ...parts);
      return full.startsWith(base + win.sep);
    };
    for (const bad of [
      "..\\secret.txt",
      "a\\..\\..\\secret.txt",
      "C:\\Windows\\win.ini",
      "D:\\x.txt",
      "D:x.txt",
      "\\\\server\\share\\x.txt",
      "\\Windows\\win.ini",
      "..",
      "C:\\Hearth\\room-two\\a.txt",
    ])
      expect(check(bad), bad).toBe(false);
    expect(check("a\\b.txt")).toBe(true);
    // On this computer, the real thing: the ones that are ways out here are refused.
    if (path.sep === "\\") {
      for (const bad of [
        "..\\secret.txt",
        "a\\..\\..\\secret.txt",
        "C:\\Windows\\win.ini",
        "D:\\x.txt",
        "D:x.txt",
        "\\\\server\\share\\x.txt",
        "\\Windows\\win.ini",
      ])
        expect(() => insidePath(root, bad), bad).toThrow(OutsideFolderError);
      // The same drive written without a slash is still this folder.
      expect(insidePath(root, `${root.slice(0, 2)}a.txt`)).toBe(path.join(root, "a.txt"));
    } else {
      // Elsewhere a backslash is a letter in a name, and the name stays inside.
      expect(insidePath(root, "..\\secret.txt")).toBe(path.join(root, "..\\secret.txt"));
    }
  });

  it("does not read a path a second time: encoded dots and slashes are just letters", () => {
    const { home, root } = setup();
    for (const name of [
      "%2e%2e%2fsecret.txt",
      "%2e%2e/secret.txt",
      "..%2fsecret.txt",
      "%252e%252e",
    ])
      expect(insidePath(root, name).startsWith(root + path.sep), name).toBe(true);
    // Decoded first (as a request's header is), the same words are a way out, and are refused.
    expect(() => insidePath(root, decodeURIComponent("%2e%2e%2fsecret.txt"))).toThrow(
      OutsideFolderError,
    );
    expect(() => insidePath(root, decodeURIComponent("..%2F..%2Fsecret.txt"))).toThrow(
      OutsideFolderError,
    );
    expect(readFileSync(path.join(home, "secret.txt"), "utf8")).toBe("keep out");
  });

  it("works for a folder given with a trailing slash, with dots, or not yet made", () => {
    const { home, root } = setup();
    expect(insidePath(root + path.sep, "a.txt")).toBe(path.join(root, "a.txt"));
    expect(insidePath(path.join(root, "x", ".."), "a.txt")).toBe(path.join(root, "a.txt"));
    expect(insidePath(path.join(home, "not-made"), "a.txt")).toBe(
      path.join(home, "not-made", "a.txt"),
    );
    expect(() => insidePath(path.join(root, "x", ".."), "..", "secret.txt")).toThrow(
      OutsideFolderError,
    );
  });
});

describe("insideRealPath", () => {
  it("lets through what is really inside, made or not yet made", () => {
    const { home, root } = setup();
    mkdirSync(path.join(root, "letters"));
    writeFileSync(path.join(root, "letters", "a.txt"), "x");
    expect(insideRealPath(root, "letters", "a.txt")).toBe(path.join(root, "letters", "a.txt"));
    expect(insideRealPath(root, "letters", "new.txt")).toBe(path.join(root, "letters", "new.txt"));
    expect(insideRealPath(root, "new", "deep", "b.txt")).toBe(
      path.join(root, "new", "deep", "b.txt"),
    );
    expect(insideRealPath(root, path.join(root, "letters", "a.txt"))).toBe(
      path.join(root, "letters", "a.txt"),
    );
    // A folder that is not there yet has nothing in it to follow.
    expect(insideRealPath(path.join(home, "not-made"), "a.txt")).toBe(
      path.join(home, "not-made", "a.txt"),
    );
    expect(() => insideRealPath(root, "..", "secret.txt")).toThrow(OutsideFolderError);
    expect(() => insideRealPath(root)).toThrow(OutsideFolderError);
  });

  it("refuses a path that a link takes out of the folder", () => {
    const { home, root } = setup();
    const elsewhere = path.join(home, "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(path.join(elsewhere, "theirs.txt"), "not Hearth's");
    if (!link(elsewhere, path.join(root, "sub"))) return;
    // The words of the path are inside the folder; the place is not.
    expect(insidePath(root, "sub", "theirs.txt")).toBe(path.join(root, "sub", "theirs.txt"));
    expect(() => insideRealPath(root, "sub", "theirs.txt")).toThrow(OutsideFolderError);
    expect(() => insideRealPath(root, "sub", "new.txt")).toThrow(OutsideFolderError);
    expect(() => insideRealPath(root, "sub", "deeper", "new.txt")).toThrow(OutsideFolderError);
    expect(() => insideRealPath(root, "sub")).toThrow(OutsideFolderError);
    expect(existsSync(path.join(elsewhere, "new.txt"))).toBe(false);
  });

  it("refuses a link that points at nothing yet, and allows one that stays inside", () => {
    const { home, root } = setup();
    mkdirSync(path.join(root, "real"));
    if (!link(path.join(home, "not-there-yet"), path.join(root, "hole"))) return;
    expect(() => insideRealPath(root, "hole")).toThrow(OutsideFolderError);
    expect(() => insideRealPath(root, "hole", "a.txt")).toThrow(OutsideFolderError);
    expect(link(path.join(root, "real"), path.join(root, "alias"))).toBe(true);
    expect(insideRealPath(root, "alias", "a.txt")).toBe(path.join(root, "alias", "a.txt"));
  });

  it("goes by where the folder really is when the folder itself is reached through a link", () => {
    const { home } = setup();
    const real = path.join(home, "real-data");
    mkdirSync(path.join(real, "docs"), { recursive: true });
    if (!link(real, path.join(home, "data"))) return;
    const root = path.join(home, "data");
    expect(insideRealPath(root, "docs", "a.txt")).toBe(path.join(root, "docs", "a.txt"));
    expect(() => insideRealPath(root, "..", "secret.txt")).toThrow(OutsideFolderError);
  });
});
