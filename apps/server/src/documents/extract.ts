import { inflateRawSync } from "node:zlib";
import {
  UNKNOWN_DOCUMENT_NOTE,
  documentExtension,
  documentReadability,
  isPlainTextDocument,
} from "@dragon-control/core";
import { pdfText } from "./pdf-text";

/**
 * The words in a document, for the agents that only talk: they have no tools, so a document
 * reaches them as text in their turn. Plain text is read as it is; a Word or OpenDocument file is
 * a zip with its text in one XML file; a PDF is read by pdf-text.ts. Anything else (a picture, a
 * spreadsheet, a scan) is said to be unreadable, in the owner's words, and the agents that work
 * with files still get the file itself.
 *
 * Nothing here runs a program or reaches outside: it only reads the bytes it was handed.
 */

export type Extracted = { text: string } | { unreadable: string };

/** The most text kept from one document. Past this it is cut, and the cut is said. */
export const DOCUMENT_TEXT_MAX = 200_000;

const NOTES = {
  empty: "This file holds no text.",
  pdfNoText: "This PDF holds no text an agent that only talks can read (it may be a scan).",
  pdfLocked: "This PDF is locked with a password, so its text cannot be read.",
  pdfDamaged: "This PDF could not be opened, so an agent that only talks cannot read it.",
  damaged: "This document could not be opened, so an agent that only talks cannot read it.",
  binary: "This file does not hold plain text, so an agent that only talks cannot read it.",
} as const;

export const EXTRACT_NOTES = NOTES;

/* ---------- Plain text ---------- */

/** Bytes as text: UTF-8 unless the file starts by saying it is UTF-16. */
export function decodeText(data: Buffer): string {
  if (data.length >= 2 && data[0] === 0xff && data[1] === 0xfe)
    return new TextDecoder("utf-16le").decode(data.subarray(2));
  if (data.length >= 2 && data[0] === 0xfe && data[1] === 0xff)
    return new TextDecoder("utf-16be").decode(data.subarray(2));
  const body =
    data.length >= 3 && data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf
      ? data.subarray(3)
      : data;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    // Not UTF-8: an older Windows file. Its letters are read as Western European.
    return new TextDecoder("windows-1252").decode(body);
  }
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "\u2013",
  mdash: "\u2014",
  hellip: "\u2026",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201c",
  rdquo: "\u201d",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
  euro: "\u20ac",
  pound: "\u00a3",
  deg: "\u00b0",
  bull: "\u2022",
  middot: "\u00b7",
  eacute: "\u00e9",
  egrave: "\u00e8",
  agrave: "\u00e0",
  uuml: "\u00fc",
  ouml: "\u00f6",
  auml: "\u00e4",
  ntilde: "\u00f1",
  ccedil: "\u00e7",
};

const codePoint = (n: number): string => {
  try {
    return n > 0 && n !== 0xfffe && n !== 0xffff ? String.fromCodePoint(n) : "";
  } catch {
    return "";
  }
};

export const decodeEntities = (text: string): string =>
  text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{1,10});/gi, (whole, name: string) => {
    if (name[0] === "#")
      return codePoint(
        name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : Number(name.slice(1)),
      );
    return ENTITIES[name] ?? ENTITIES[name.toLowerCase()] ?? whole;
  });

/**
 * The text with these characters taken off the end of every line but the last. Done by hand, one
 * pass: a pattern like /[ \t]+\n/ starts again at every space of a long run that no line break
 * follows, which takes minutes on a file made to be slow.
 */
function trimLineEnds(text: string, drop: string): string {
  let out = "";
  let from = 0;
  for (let at = text.indexOf("\n", from); at >= 0; at = text.indexOf("\n", from)) {
    let end = at;
    while (end > from && drop.includes(text[end - 1]!)) end--;
    out += `${text.slice(from, end)}\n`;
    from = at + 1;
  }
  return out + text.slice(from);
}

/** Lines without trailing spaces, and never more than one empty line in a row. */
const tidy = (text: string): string =>
  trimLineEnds(
    text
      .replace(/\r\n?/g, "\n")
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ""),
    " \t",
  )
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/* ---------- Markup (web pages, and the XML inside Word and OpenDocument files) ---------- */

const isNameStart = (code: number) =>
  (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 47; /* / */
const isNameEnd = (code: number) => code === 47 /* / */ || code === 32 || (code >= 9 && code <= 13);

/**
 * Reads markup once, from left to right, and hands over each run of text and each tag in turn.
 * Every character is read once and belongs to exactly one of them. Taking tags out with a chain
 * of replace() calls does not have that: each call reads what the one before left, so the pieces
 * around a tag that was taken out can be read as a tag of their own, and what is hidden depends on
 * the order of the calls. Here what is left out is what a browser would not show as words either.
 * It also means the time taken grows with the length of the file and no faster, whatever the file
 * holds.
 *
 * What comes out is text, never markup to put in a page: a page may well show the words "<b>",
 * and then so does its text.
 *
 * A comment is skipped whole; one that is never closed hides the rest, as it does in a browser.
 * A tag runs from "<" to the next ">". A "<" that does not start a tag ("a < b") is text.
 * `tag` gets the name as written, whether it is a closing tag, everything between "<" and ">",
 * and where the tag ends; it may return a later place to go on from (to skip what an element
 * holds).
 */
function scanMarkup(
  source: string,
  text: (chunk: string) => void,
  tag: (name: string, closing: boolean, inner: string, after: number) => number | void,
): void {
  let at = 0;
  while (at < source.length) {
    const open = source.indexOf("<", at);
    if (open < 0) break;
    if (open > at) text(source.slice(at, open));
    at = open;
    if (source.startsWith("<!--", open)) {
      // "<!-->" and "<!--->" are whole (empty) comments.
      if (source.startsWith(">", open + 4)) at = open + 5;
      else if (source.startsWith("->", open + 4)) at = open + 6;
      else {
        const close = source.indexOf("-->", open + 4);
        at = close < 0 ? source.length : close + 3;
      }
      continue;
    }
    const next = source.charCodeAt(open + 1);
    if (!isNameStart(next) && next !== 33 /* ! */ && next !== 63 /* ? */) {
      text("<");
      at = open + 1;
      continue;
    }
    const close = source.indexOf(">", open + 1);
    // No tag ends after this point, so the rest is text.
    if (close < 0) break;
    const inner = source.slice(open + 1, close);
    const closing = next === 47;
    let end = closing ? 1 : 0;
    while (end < inner.length && !isNameEnd(inner.charCodeAt(end))) end++;
    const jump = tag(inner.slice(closing ? 1 : 0, end), closing, inner, close + 1);
    at = typeof jump === "number" && jump > close ? jump : close + 1;
  }
  if (at < source.length) text(source.slice(at));
}

// Parts of a web page that are not its words. Each is left out up to its closing tag.
const HTML_LEFT_OUT = ["script", "style", "head", "noscript", "template"];
const HTML_LINE_END = new Set(
  "p div li tr h1 h2 h3 h4 h5 h6 section article blockquote pre table ul ol dd dt".split(" "),
);

/** A web page's words: its scripts and styles left out, its blocks as lines. */
export function htmlToText(html: string): string {
  let out = "";
  // Where each one's closing tag starts: "</script" in any letters, then the end of the name.
  // Whatever follows up to ">" is still that tag ("</script >", "</script x>"), as in a browser.
  // Made here, not shared: each keeps its own place in this page.
  const closers = new Map(HTML_LEFT_OUT.map((n) => [n, new RegExp(`</${n}(?=[\\s/>])`, "gi")]));
  scanMarkup(
    html,
    (chunk) => {
      out += chunk;
    },
    (written, closing, _inner, after) => {
      const name = written.toLowerCase();
      if (closing) {
        if (HTML_LINE_END.has(name)) out += "\n";
        else if (name === "td" || name === "th") out += "\t";
        return;
      }
      if (name === "br") out += "\n";
      const closer = closers.get(name);
      if (!closer) return;
      closer.lastIndex = after;
      const end = closer.exec(html);
      const close = end ? html.indexOf(">", end.index) : -1;
      if (close >= 0) return close + 1;
      // Never closed. It is not looked for again (there is none further on either). A script or
      // a style then runs to the end of the page, as in a browser; the others often have no
      // closing tag at all (<head>), so the page's words go on after them.
      closers.delete(name);
      if (name === "script" || name === "style") return html.length;
    },
  );
  return decodeEntities(out.replace(/[ \t\f\v]+/g, " ").replace(/ ?\n ?/g, "\n"));
}

// Parts of an RTF file that are settings, not writing.
const RTF_SKIP = new Set(
  (
    "fonttbl colortbl stylesheet info pict object header footer headerl headerr footerl footerr " +
    "footnote themedata colorschememapping datastore latentstyles listtable listoverridetable " +
    "rsidtbl generator xmlnstbl mmathPr pgdsctbl revtbl filetbl"
  ).split(" "),
);

/** A Rich Text file's words, without its control words. */
export function rtfToText(rtf: string): string {
  const cp1252 = new TextDecoder("windows-1252");
  let out = "";
  // Whether each open group is being skipped.
  const skipping: boolean[] = [];
  let skip = false;
  // How many fallback characters follow a \u escape (they repeat it for old readers).
  let fallback = 1;
  let ignore = 0;
  for (let i = 0; i < rtf.length; i++) {
    const c = rtf[i]!;
    if (c === "{") {
      skipping.push(skip);
      // "{\*\name ...}" is a part a reader may ignore.
      if (rtf.startsWith("\\*", i + 1)) skip = true;
      continue;
    }
    if (c === "}") {
      skip = skipping.pop() ?? false;
      continue;
    }
    if (c === "\\") {
      const next = rtf[i + 1] ?? "";
      if (next === "\\" || next === "{" || next === "}") {
        if (ignore > 0) ignore--;
        else if (!skip) out += next;
        i++;
        continue;
      }
      if (next === "'") {
        const byte = parseInt(rtf.slice(i + 2, i + 4), 16);
        i += 3;
        if (ignore > 0) ignore--;
        else if (!skip && Number.isFinite(byte)) out += cp1252.decode(Buffer.from([byte]));
        continue;
      }
      if (next === "~") {
        if (!skip) out += " ";
        i++;
        continue;
      }
      if (next === "\n" || next === "\r") {
        if (!skip) out += "\n";
        i++;
        continue;
      }
      const m = /^([a-zA-Z]+)(-?\d+)?[ ]?/.exec(rtf.slice(i + 1, i + 40));
      if (!m) {
        i++;
        continue;
      }
      i += m[0].length;
      const word = m[1]!;
      const arg = m[2] === undefined ? undefined : Number(m[2]);
      if (RTF_SKIP.has(word)) skip = true;
      if (skip) continue;
      if (word === "par" || word === "line" || word === "sect" || word === "page" || word === "row")
        out += "\n";
      else if (word === "tab" || word === "cell") out += "\t";
      else if (word === "uc" && arg !== undefined) fallback = arg;
      else if (word === "u" && arg !== undefined) {
        out += codePoint(arg < 0 ? arg + 65536 : arg);
        ignore = fallback;
      } else if (word === "emdash") out += "\u2014";
      else if (word === "endash") out += "\u2013";
      else if (word === "lquote") out += "\u2018";
      else if (word === "rquote") out += "\u2019";
      else if (word === "ldblquote") out += "\u201c";
      else if (word === "rdblquote") out += "\u201d";
      else if (word === "bullet") out += "\u2022";
      continue;
    }
    if (c === "\n" || c === "\r") continue;
    if (skip) continue;
    if (ignore > 0) {
      ignore--;
      continue;
    }
    out += c;
  }
  return out;
}

/* ---------- Zip (Word and OpenDocument files) ---------- */

/** The most one file inside a zip may unpack to. */
const ZIP_ENTRY_MAX = 60 * 1024 * 1024;

/**
 * One file out of a zip, by its exact name, or null when it is not there. Reads the list at the
 * end of the zip (the central directory), then that one entry: nothing else is unpacked, and
 * nothing is written anywhere.
 */
export function zipEntry(zip: Buffer, name: string): Buffer | null {
  // The end record is the last thing in the file, before an optional comment.
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65_535); i--)
    if (zip.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  if (end < 0) return null;
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  for (let n = 0; n < count; n++) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== 0x02014b50) return null;
    const method = zip.readUInt16LE(at + 10);
    const packed = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const entry = zip.toString("utf8", at + 46, at + 46 + nameLength);
    at += 46 + nameLength + extraLength + commentLength;
    if (entry !== name) continue;
    if (size > ZIP_ENTRY_MAX) return null;
    if (local + 30 > zip.length || zip.readUInt32LE(local) !== 0x04034b50) return null;
    const from = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    if (from + packed > zip.length) return null;
    const bytes = zip.subarray(from, from + packed);
    if (method === 0) return bytes;
    if (method !== 8) return null;
    try {
      return inflateRawSync(bytes, { maxOutputLength: ZIP_ENTRY_MAX });
    } catch {
      return null;
    }
  }
  return null;
}

/** The text of a Word file's word/document.xml: each paragraph a line. */
export function docxToText(xml: string): string {
  let out = "";
  // The text since a <w:t> opened. It is the document's words only if </w:t> comes next.
  let run: string | null = null;
  scanMarkup(
    xml,
    (chunk) => {
      if (run !== null) run += chunk;
    },
    (name, closing, inner) => {
      const words = run;
      run = null;
      if (closing) {
        if (name === "w:t" && words !== null) out += decodeEntities(words);
        else if (name === "w:p" || name === "w:tr") out += "\n";
        else if (name === "w:tc") out += "\t";
        return;
      }
      const empty = inner.endsWith("/");
      if (name === "w:t" && !empty) run = "";
      else if (!empty) return;
      else if (name === "w:tab") out += "\t";
      else if (name === "w:br" || name === "w:cr") out += "\n";
      else if (name === "w:noBreakHyphen") out += "-";
    },
  );
  // A table cell ends its last paragraph and then itself: the line break stays, the tab goes.
  return trimLineEnds(out.replace(/\n\t/g, "\t"), "\t");
}

/** The most spaces one text:s run gives: a longer run is cut to this. */
const SPACE_RUN = " ".repeat(80);

/** The text of an OpenDocument file's content.xml: each paragraph and heading a line. */
export function odtToText(xml: string): string {
  const body = xml.slice(Math.max(0, xml.indexOf("<office:body")));
  let out = "";
  scanMarkup(
    body,
    (chunk) => {
      out += chunk;
    },
    (name, closing, inner) => {
      if (closing) {
        if (name === "text:p" || name === "text:h") out += "\n";
        else if (name === "table:table-cell") out += "\t";
        return;
      }
      if (!inner.endsWith("/")) return;
      if (name === "text:s") {
        // A run of spaces, written as a count.
        const count = /\stext:c="(\d{1,9})"/.exec(inner);
        out += SPACE_RUN.slice(0, count ? Number(count[1]) : 1);
      } else if (name === "text:tab") out += "\t";
      else if (name === "text:line-break") out += "\n";
    },
  );
  return decodeEntities(out).replace(/\n\t/g, "\t");
}

/* ---------- Any document ---------- */

const result = (text: string): Extracted => {
  const clean = tidy(text);
  if (!clean) return { unreadable: NOTES.empty };
  return {
    text:
      clean.length > DOCUMENT_TEXT_MAX
        ? `${clean.slice(0, DOCUMENT_TEXT_MAX)}\n[cut: ${(clean.length - DOCUMENT_TEXT_MAX).toLocaleString("en-US")} more characters]`
        : clean,
  };
};

/**
 * A document's text, or why an agent that only talks cannot read it. Never throws: a file that
 * cannot be read is an answer, not an error.
 */
export function extractText(name: string, data: Buffer): Extracted {
  const ext = documentExtension(name);
  try {
    if (ext === ".pdf") {
      const pdf = pdfText(data);
      if ("text" in pdf) return result(pdf.text);
      return {
        unreadable:
          pdf.problem === "locked"
            ? NOTES.pdfLocked
            : pdf.problem === "damaged"
              ? NOTES.pdfDamaged
              : NOTES.pdfNoText,
      };
    }
    if (ext === ".docx" || ext === ".odt") {
      const xml = zipEntry(data, ext === ".docx" ? "word/document.xml" : "content.xml");
      if (!xml) return { unreadable: NOTES.damaged };
      const text = xml.toString("utf8");
      return result(ext === ".docx" ? docxToText(text) : odtToText(text));
    }
    if (isPlainTextDocument(name)) {
      // A file that calls itself text but is full of zero bytes is something else.
      const sample = data.subarray(0, 4096);
      const utf16 =
        (sample[0] === 0xff && sample[1] === 0xfe) || (sample[0] === 0xfe && sample[1] === 0xff);
      if (!utf16 && sample.includes(0)) return { unreadable: NOTES.binary };
      const text = decodeText(data);
      if (ext === ".html" || ext === ".htm") return result(htmlToText(text));
      if (ext === ".rtf") return result(rtfToText(text));
      return result(text);
    }
  } catch {
    return { unreadable: ext === ".pdf" ? NOTES.pdfDamaged : NOTES.damaged };
  }
  return { unreadable: documentReadability(name).chatNote ?? UNKNOWN_DOCUMENT_NOTE };
}
