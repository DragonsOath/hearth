import { inflateSync } from "node:zlib";

/**
 * The words in a PDF, read with nothing but Node (no PDF library): enough for the documents people
 * keep (letters, resumes, reports made by a word processor, a browser or a typesetting program).
 *
 * How a PDF holds text: the file is a set of numbered objects. A page points at content streams
 * (usually deflated), which are small programs: "use font F1, move here, show these bytes". The
 * bytes are codes in the font's own encoding, and the font carries a ToUnicode table that says
 * which letters the codes are. This reader finds the objects (also the ones packed into object
 * streams), walks the pages in order, runs the text operators and maps each code to its letters.
 *
 * What it cannot do is said honestly by the caller: a scan (a picture of a page) holds no text,
 * a locked PDF cannot be read, and a font with no ToUnicode table and an unusual encoding gives
 * nothing useful.
 */

/* ---------- PDF values ---------- */

interface PdfName {
  n: string;
}
interface PdfString {
  /** The string's bytes, one character per byte. */
  s: string;
}
interface PdfRef {
  r: number;
}
type PdfDict = Map<string, Pdf>;
type Pdf = number | boolean | null | PdfName | PdfString | PdfRef | Pdf[] | PdfDict;

const isName = (v: Pdf | undefined): v is PdfName =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Map) && "n" in v;
const isString = (v: Pdf | undefined): v is PdfString =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Map) && "s" in v;
const isRef = (v: Pdf | undefined): v is PdfRef =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Map) && "r" in v;
const isDict = (v: Pdf | undefined): v is PdfDict => v instanceof Map;

const WHITE = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set("()<>[]{}/%".split("").map((c) => c.charCodeAt(0)));

/** A bare word in a content stream: an operator such as Tj or BT. */
interface PdfOp {
  op: string;
}
const isOp = (v: Pdf | PdfOp | undefined): v is PdfOp =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Map) && "op" in v;

/** Reads PDF values out of text (the file, or one decoded stream), one character per byte. */
class Reader {
  pos = 0;
  constructor(readonly src: string) {}

  skipSpace() {
    const s = this.src;
    for (;;) {
      const c = s.charCodeAt(this.pos);
      if (WHITE.has(c)) this.pos++;
      else if (c === 37 /* % */) {
        while (this.pos < s.length && s[this.pos] !== "\n" && s[this.pos] !== "\r") this.pos++;
      } else return;
    }
  }

  get done() {
    this.skipSpace();
    return this.pos >= this.src.length;
  }

  /** The next value, or an operator word. Throws at the end or on something unreadable. */
  next(depth = 0): Pdf | PdfOp {
    if (depth > 60) throw new Error("too deep");
    this.skipSpace();
    const s = this.src;
    if (this.pos >= s.length) throw new Error("end");
    const c = s[this.pos]!;
    if (c === "/") {
      this.pos++;
      const from = this.pos;
      while (this.pos < s.length) {
        const k = s.charCodeAt(this.pos);
        if (WHITE.has(k) || DELIM.has(k)) break;
        this.pos++;
      }
      return {
        n: s
          .slice(from, this.pos)
          .replace(/#([0-9a-f]{2})/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16))),
      };
    }
    if (c === "(") return { s: this.literal() };
    if (c === "<") {
      if (s[this.pos + 1] === "<") {
        this.pos += 2;
        const dict: PdfDict = new Map();
        for (;;) {
          this.skipSpace();
          if (s.startsWith(">>", this.pos)) {
            this.pos += 2;
            return dict;
          }
          const key = this.next(depth + 1);
          if (!isName(key as Pdf)) throw new Error("dict key");
          const value = this.next(depth + 1);
          if (isOp(value)) throw new Error("dict value");
          dict.set((key as PdfName).n, value);
        }
      }
      this.pos++;
      const end = s.indexOf(">", this.pos);
      if (end < 0) throw new Error("hex string");
      const hex = s.slice(this.pos, end).replace(/[^0-9a-f]/gi, "");
      this.pos = end + 1;
      let out = "";
      for (let i = 0; i < hex.length; i += 2)
        out += String.fromCharCode(parseInt(hex.slice(i, i + 2).padEnd(2, "0"), 16));
      return { s: out };
    }
    if (c === "[") {
      this.pos++;
      const list: Pdf[] = [];
      for (;;) {
        this.skipSpace();
        if (this.pos >= s.length) throw new Error("array");
        if (s[this.pos] === "]") {
          this.pos++;
          return list;
        }
        const v = this.next(depth + 1);
        // An operator inside an array is not PDF; skip it rather than lose the rest.
        if (!isOp(v)) list.push(v);
      }
    }
    if (c === "]" || c === ">" || c === ")" || c === "{" || c === "}") {
      this.pos++;
      return { op: c };
    }
    // A number, a reference ("12 0 R"), or a word.
    const from = this.pos;
    while (this.pos < s.length) {
      const k = s.charCodeAt(this.pos);
      if (WHITE.has(k) || DELIM.has(k)) break;
      this.pos++;
    }
    const word = s.slice(from, this.pos);
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) {
      const n = Number(word);
      if (/^\d+$/.test(word)) {
        const m = /^[\0\t\n\f\r ]+(\d+)[\0\t\n\f\r ]+R(?![^\0\t\n\f\r ()<>[\]{}/%])/.exec(
          s.slice(this.pos, this.pos + 24),
        );
        if (m) {
          this.pos += m[0].length;
          return { r: n };
        }
      }
      return n;
    }
    if (word === "true") return true;
    if (word === "false") return false;
    if (word === "null") return null;
    if (!word) {
      this.pos++;
      throw new Error("unreadable");
    }
    return { op: word };
  }

  private literal(): string {
    const s = this.src;
    this.pos++;
    let depth = 1;
    let out = "";
    while (this.pos < s.length) {
      const c = s[this.pos++]!;
      if (c === "\\") {
        const e = s[this.pos++] ?? "";
        if (e === "n") out += "\n";
        else if (e === "r") out += "\r";
        else if (e === "t") out += "\t";
        else if (e === "b") out += "\b";
        else if (e === "f") out += "\f";
        else if (e >= "0" && e <= "7") {
          let oct = e;
          for (let i = 0; i < 2; i++) {
            const d = s[this.pos];
            if (d !== undefined && d >= "0" && d <= "7") {
              oct += d;
              this.pos++;
            } else break;
          }
          out += String.fromCharCode(parseInt(oct, 8) & 0xff);
        } else if (e === "\r") {
          if (s[this.pos] === "\n") this.pos++;
        } else if (e !== "\n") out += e;
      } else if (c === "(") {
        depth++;
        out += c;
      } else if (c === ")") {
        if (--depth === 0) return out;
        out += c;
      } else out += c;
    }
    throw new Error("string");
  }
}

/* ---------- The file's objects ---------- */

interface PdfObject {
  value: Pdf;
  /** Where its stream's bytes are in the file, when it has one. */
  stream?: { from: number; to: number };
}

/** The most one stream may unpack to: a page of text is small, and a bomb is not read. */
const STREAM_MAX = 40 * 1024 * 1024;

class PdfFile {
  readonly objects = new Map<number, PdfObject>();
  private readonly text: string;
  private readonly decoded = new Map<number, Buffer | null>();
  encrypted = false;

  constructor(private readonly data: Buffer) {
    this.text = data.toString("latin1");
    this.scan();
    this.unpackObjectStreams();
    if (/trailer\s*<<(?:(?!>>\s*startxref)[\s\S]){0,4000}?\/Encrypt\b/.test(this.text))
      this.encrypted = true;
  }

  /** Every "12 0 obj ... endobj" in the file. A later one of the same number replaces an earlier. */
  private scan() {
    const s = this.text;
    const head = /(\d{1,10})[\0\t\n\f\r ]+(\d{1,5})[\0\t\n\f\r ]+obj(?![a-zA-Z])/g;
    for (let m = head.exec(s); m; m = head.exec(s)) {
      const num = Number(m[1]);
      const reader = new Reader(s);
      reader.pos = head.lastIndex;
      let value: Pdf | PdfOp;
      try {
        value = reader.next();
      } catch {
        continue;
      }
      if (isOp(value)) continue;
      const obj: PdfObject = { value };
      reader.skipSpace();
      if (s.startsWith("stream", reader.pos) && isDict(value)) {
        let from = reader.pos + 6;
        if (s[from] === "\r") from++;
        if (s[from] === "\n") from++;
        const length = value.get("Length");
        let to = -1;
        if (typeof length === "number" && length >= 0) {
          const after = s.slice(from + length, from + length + 20);
          if (/^[\0\t\n\f\r ]*endstream/.test(after)) to = from + length;
        }
        if (to < 0) {
          const end = s.indexOf("endstream", from);
          if (end < 0) continue;
          to = end;
          // The line end before "endstream" is not part of the data.
          if (s[to - 1] === "\n") to--;
          if (s[to - 1] === "\r") to--;
        }
        obj.stream = { from, to };
        head.lastIndex = to;
        if (isName(value.get("Type")) && (value.get("Type") as PdfName).n === "XRef")
          if (value.has("Encrypt")) this.encrypted = true;
      } else head.lastIndex = reader.pos;
      this.objects.set(num, obj);
      this.decoded.delete(num);
    }
  }

  /** Objects packed together in one deflated stream (the usual way since PDF 1.5). */
  private unpackObjectStreams() {
    for (const [num, obj] of [...this.objects]) {
      if (!obj.stream || !isDict(obj.value)) continue;
      const type = obj.value.get("Type");
      if (!isName(type) || type.n !== "ObjStm") continue;
      const bytes = this.streamOf(num);
      const n = this.resolve(obj.value.get("N"));
      const first = this.resolve(obj.value.get("First"));
      if (!bytes || typeof n !== "number" || typeof first !== "number") continue;
      const body = bytes.toString("latin1");
      const pairs = body.slice(0, first).trim().split(/\s+/).map(Number);
      for (let i = 0; i < n; i++) {
        const id = pairs[i * 2];
        const at = pairs[i * 2 + 1];
        if (id === undefined || at === undefined || !Number.isFinite(id) || !Number.isFinite(at))
          break;
        const reader = new Reader(body);
        reader.pos = first + at;
        try {
          const value = reader.next();
          if (!isOp(value)) this.objects.set(id, { value });
        } catch {
          // One unreadable object does not spoil the rest.
        }
      }
    }
  }

  resolve(v: Pdf | undefined, hops = 0): Pdf | undefined {
    if (isRef(v))
      return hops > 20 ? undefined : this.resolve(this.objects.get(v.r)?.value, hops + 1);
    return v;
  }

  dict(v: Pdf | undefined): PdfDict | undefined {
    const d = this.resolve(v);
    return isDict(d) ? d : undefined;
  }

  /** A stream's bytes, unpacked. Null when it cannot be (a filter this reader does not know). */
  streamOf(v: Pdf | undefined): Buffer | null {
    const num = typeof v === "number" ? v : isRef(v) ? v.r : -1;
    if (num < 0) return null;
    const known = this.decoded.get(num);
    if (known !== undefined) return known;
    const out = this.decode(num);
    this.decoded.set(num, out);
    return out;
  }

  private decode(num: number): Buffer | null {
    const obj = this.objects.get(num);
    if (!obj?.stream || !isDict(obj.value)) return null;
    let bytes: Buffer = this.data.subarray(obj.stream.from, obj.stream.to);
    const filter = this.resolve(obj.value.get("Filter"));
    const filters = (Array.isArray(filter) ? filter : filter === undefined ? [] : [filter]).map(
      (f) => this.resolve(f),
    );
    const parms = this.resolve(obj.value.get("DecodeParms"));
    const parmList = Array.isArray(parms) ? parms : [parms];
    try {
      for (let i = 0; i < filters.length; i++) {
        const f = filters[i];
        if (!isName(f)) return null;
        if (f.n === "FlateDecode" || f.n === "Fl") {
          bytes = inflateSync(bytes, { maxOutputLength: STREAM_MAX });
          bytes = unpredict(bytes, this.dict(parmList[i]));
        } else if (f.n === "ASCIIHexDecode" || f.n === "AHx") {
          bytes = Buffer.from(
            bytes
              .toString("latin1")
              .replace(/>[\s\S]*$/, "")
              .replace(/[^0-9a-f]/gi, ""),
            "hex",
          );
        } else if (f.n === "ASCII85Decode" || f.n === "A85") bytes = ascii85(bytes);
        else return null;
      }
    } catch {
      return null;
    }
    return bytes;
  }
}

/** Undoes the PNG "predictor" some files apply before deflating (mostly their object streams). */
function unpredict(bytes: Buffer, parms: PdfDict | undefined): Buffer {
  const predictor = parms?.get("Predictor");
  if (typeof predictor !== "number" || predictor < 10) return bytes;
  const columns = parms?.get("Columns");
  const colors = parms?.get("Colors");
  const bits = parms?.get("BitsPerComponent");
  const bpp = Math.max(
    1,
    Math.ceil(
      ((typeof colors === "number" ? colors : 1) * (typeof bits === "number" ? bits : 8)) / 8,
    ),
  );
  const width = Math.ceil(
    ((typeof columns === "number" ? columns : 1) *
      (typeof colors === "number" ? colors : 1) *
      (typeof bits === "number" ? bits : 8)) /
      8,
  );
  const rows = Math.floor(bytes.length / (width + 1));
  const out = Buffer.alloc(rows * width);
  for (let r = 0; r < rows; r++) {
    const type = bytes[r * (width + 1)]!;
    const row = r * width;
    for (let x = 0; x < width; x++) {
      const raw = bytes[r * (width + 1) + 1 + x]!;
      const left = x >= bpp ? out[row + x - bpp]! : 0;
      const up = r > 0 ? out[row - width + x]! : 0;
      const upLeft = r > 0 && x >= bpp ? out[row - width + x - bpp]! : 0;
      let v = raw;
      if (type === 1) v = raw + left;
      else if (type === 2) v = raw + up;
      else if (type === 3) v = raw + ((left + up) >> 1);
      else if (type === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        v = raw + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft);
      }
      out[row + x] = v & 0xff;
    }
  }
  return out;
}

function ascii85(bytes: Buffer): Buffer {
  const text = bytes.toString("latin1").replace(/\s+/g, "");
  const end = text.indexOf("~>");
  const src = end >= 0 ? text.slice(0, end) : text;
  const out: number[] = [];
  for (let i = 0; i < src.length;) {
    if (src[i] === "z") {
      out.push(0, 0, 0, 0);
      i++;
      continue;
    }
    const chunk = src.slice(i, i + 5);
    i += 5;
    const padded = chunk.padEnd(5, "u");
    let n = 0;
    for (const ch of padded) n = n * 85 + (ch.charCodeAt(0) - 33);
    const four = [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
    out.push(...four.slice(0, chunk.length - 1));
  }
  return Buffer.from(out);
}

/* ---------- Fonts: which letters a code is ---------- */

interface Font {
  /** How many bytes one code takes. */
  bytes: 1 | 2;
  /** The font's own table, from its ToUnicode stream. */
  map?: Map<number, string>;
  /** For a one-byte font without a full table: the letter for each of its 256 codes. */
  simple?: string[];
  /** How wide each code's letter is, in thousandths of the font size, when the font says. */
  widths?: Map<number, number>;
  /** The width of a code the table leaves out (composite fonts). */
  defaultWidth?: number;
}

function decoderFor(label: string): (b: Buffer) => string {
  try {
    const d = new TextDecoder(label);
    return (b) => d.decode(b);
  } catch {
    return (b) => b.toString("latin1");
  }
}
const all256 = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
// The letters of the two usual one-byte encodings. Codes below 32 are not letters.
const table = (label: string) =>
  [...decoderFor(label)(all256)].map((ch, i) => (i < 32 || ch === "\ufffd" ? "" : ch));
const WIN_ANSI = table("windows-1252");
const MAC_ROMAN = table("macintosh");

const utf16be = (bytes: string): string => {
  let out = "";
  for (let i = 0; i + 1 < bytes.length; i += 2)
    out += String.fromCharCode((bytes.charCodeAt(i) << 8) | bytes.charCodeAt(i + 1));
  return out;
};
const codeOf = (bytes: string): number => {
  let n = 0;
  for (let i = 0; i < bytes.length; i++) n = n * 256 + bytes.charCodeAt(i);
  return n;
};
const hexBytes = (hex: string): string => {
  const clean = hex.replace(/[^0-9a-f]/gi, "");
  let out = "";
  for (let i = 0; i < clean.length; i += 2)
    out += String.fromCharCode(parseInt(clean.slice(i, i + 2).padEnd(2, "0"), 16));
  return out;
};

/* A ToUnicode table is read by hand, a character at a time. Patterns were used here once, and a
 * table made to be slow ("beginbfchar" a thousand times over and never an "endbfchar", or a "["
 * that is never closed) kept them busy for minutes: each one started its search again from every
 * place the last one gave up. Every helper below only ever moves forward. */

const isHexDigit = (c: number) =>
  (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
const isCMapSpace = (c: number) => c === 32 || (c >= 9 && c <= 13) || c === 160;

/** What lies between each `begin` word and the next `end` word after it, in order. */
function* blocksBetween(text: string, begin: string, end: string): Generator<string> {
  let at = 0;
  for (;;) {
    const from = text.indexOf(begin, at);
    if (from < 0) return;
    const to = text.indexOf(end, from + begin.length);
    // No end from here on, so none for any later start either.
    if (to < 0) return;
    yield text.slice(from + begin.length, to);
    at = to + end.length;
  }
}

interface HexString {
  /** What is between "<" and ">": hex digits, perhaps with spaces. */
  inner: string;
  start: number;
  /** Just past the ">". */
  end: number;
}

/** The hex string ("<00 41>") that starts exactly at `at`, or null when that is not one. */
function hexStringAt(text: string, at: number): HexString | null {
  if (text.charCodeAt(at) !== 60) return null;
  let i = at + 1;
  while (i < text.length && (isHexDigit(text.charCodeAt(i)) || isCMapSpace(text.charCodeAt(i))))
    i++;
  return text.charCodeAt(i) === 62 ? { inner: text.slice(at + 1, i), start: at, end: i + 1 } : null;
}

/** The first hex string at or after `from`. */
function nextHexString(text: string, from: number): HexString | null {
  for (let at = text.indexOf("<", from); at >= 0; at = text.indexOf("<", at + 1)) {
    const found = hexStringAt(text, at);
    if (found) return found;
  }
  return null;
}

/** Where the spaces that start at `at` end. */
function afterSpaces(text: string, at: number): number {
  while (at < text.length && isCMapSpace(text.charCodeAt(at))) at++;
  return at;
}

// A code is one or two bytes, so no table has a use for one above this.
const CMAP_CODE_MAX = 0xffff;
// The most entries one table may write, runs counted letter by letter. A real table has a few
// thousand; one made of endless overlapping runs stops here instead of running for minutes.
const CMAP_WORK_MAX = 0x10000 * 8;

/** A ToUnicode table: "code 0x0024 is the letter A", one by one (bfchar) or in runs (bfrange). */
export function parseCMap(text: string): { map: Map<number, string>; bytes: 1 | 2 } {
  const map = new Map<number, string>();
  let bytes: 1 | 2 = 1;
  let work = 0;
  const put = (code: number, letters: string) => {
    work++;
    if (code <= CMAP_CODE_MAX) map.set(code, letters);
  };
  const [space] = blocksBetween(text, "begincodespacerange", "endcodespacerange");
  if (space !== undefined) {
    // The first code of the first range says how many bytes a code has.
    let first = nextHexString(space, 0);
    while (first && !first.inner) first = nextHexString(space, first.end);
    if (first && first.inner.replace(/\s/g, "").length > 2) bytes = 2;
  }
  for (const block of blocksBetween(text, "beginbfchar", "endbfchar")) {
    // Pairs: a code, then its letters.
    for (let at = 0; work < CMAP_WORK_MAX;) {
      const from = nextHexString(block, at);
      if (!from) break;
      const to = from.inner ? hexStringAt(block, afterSpaces(block, from.end)) : null;
      at = to ? to.end : from.end;
      if (!to) continue;
      const src = hexBytes(from.inner);
      if (src.length > 1) bytes = 2;
      put(codeOf(src), utf16be(hexBytes(to.inner)));
    }
  }
  for (const block of blocksBetween(text, "beginbfrange", "endbfrange")) {
    // Threes: the first code, the last code, then the first one's letters or a list for each.
    // Whether a "]" is still to come; once there is none, an open "[" is not looked into again.
    let lists = true;
    for (let at = 0; work < CMAP_WORK_MAX;) {
      const first = nextHexString(block, at);
      if (!first) break;
      at = first.end;
      const last = first.inner ? hexStringAt(block, afterSpaces(block, first.end)) : null;
      if (!last?.inner) continue;
      const then = afterSpaces(block, last.end);
      const loBytes = hexBytes(first.inner);
      const lo = codeOf(loBytes);
      const hi = Math.min(codeOf(hexBytes(last.inner)), lo + 65535);
      if (block.charCodeAt(then) === 91 /* [ */) {
        const close = lists ? block.indexOf("]", then + 1) : -1;
        if (close < 0) {
          lists = false;
          continue;
        }
        at = close + 1;
        if (loBytes.length > 1) bytes = 2;
        const inList = block.slice(then + 1, close);
        const list: string[] = [];
        for (let x = nextHexString(inList, 0); x; x = nextHexString(inList, x.end))
          list.push(utf16be(hexBytes(x.inner)));
        for (let c = lo; c <= hi && c - lo < list.length && work < CMAP_WORK_MAX; c++)
          put(c, list[c - lo]!);
        continue;
      }
      const letters = hexStringAt(block, then);
      if (!letters) continue;
      at = letters.end;
      if (loBytes.length > 1) bytes = 2;
      const start = utf16be(hexBytes(letters.inner));
      if (!start) continue;
      const head = start.slice(0, -1);
      const tail = start.charCodeAt(start.length - 1);
      for (let c = lo; c <= hi && work < CMAP_WORK_MAX; c++)
        put(c, head + String.fromCharCode(tail + (c - lo)));
    }
  }
  return { map, bytes };
}

// Glyph names a font's /Differences may use, beyond single letters ("A") and "uni0041".
const GLYPHS: Record<string, string> = {
  space: " ",
  exclam: "!",
  quotedbl: '"',
  numbersign: "#",
  dollar: "$",
  percent: "%",
  ampersand: "&",
  quotesingle: "'",
  parenleft: "(",
  parenright: ")",
  asterisk: "*",
  plus: "+",
  comma: ",",
  hyphen: "-",
  minus: "-",
  period: ".",
  slash: "/",
  zero: "0",
  one: "1",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9",
  colon: ":",
  semicolon: ";",
  less: "<",
  equal: "=",
  greater: ">",
  question: "?",
  at: "@",
  bracketleft: "[",
  backslash: "\\",
  bracketright: "]",
  asciicircum: "^",
  underscore: "_",
  grave: "`",
  braceleft: "{",
  bar: "|",
  braceright: "}",
  asciitilde: "~",
  quoteleft: "\u2018",
  quoteright: "\u2019",
  quotedblleft: "\u201c",
  quotedblright: "\u201d",
  quotesinglbase: "\u201a",
  quotedblbase: "\u201e",
  endash: "\u2013",
  emdash: "\u2014",
  bullet: "\u2022",
  ellipsis: "\u2026",
  fi: "fi",
  fl: "fl",
  ff: "ff",
  ffi: "ffi",
  ffl: "ffl",
  germandbls: "\u00df",
  ae: "\u00e6",
  AE: "\u00c6",
  oe: "\u0153",
  OE: "\u0152",
  oslash: "\u00f8",
  Oslash: "\u00d8",
  nbspace: " ",
  copyright: "\u00a9",
  registered: "\u00ae",
  trademark: "\u2122",
  degree: "\u00b0",
  section: "\u00a7",
  paragraph: "\u00b6",
  sterling: "\u00a3",
  Euro: "\u20ac",
  yen: "\u00a5",
  cent: "\u00a2",
  multiply: "\u00d7",
  divide: "\u00f7",
  plusminus: "\u00b1",
  guillemotleft: "\u00ab",
  guillemotright: "\u00bb",
  exclamdown: "\u00a1",
  questiondown: "\u00bf",
  periodcentered: "\u00b7",
  dagger: "\u2020",
  daggerdbl: "\u2021",
  perthousand: "\u2030",
  onehalf: "\u00bd",
  onequarter: "\u00bc",
  threequarters: "\u00be",
};
const MARKS: Record<string, string> = {
  acute: "\u0301",
  grave: "\u0300",
  circumflex: "\u0302",
  dieresis: "\u0308",
  tilde: "\u0303",
  cedilla: "\u0327",
  ring: "\u030a",
  caron: "\u030c",
};

function glyphLetter(name: string): string {
  if (name.length === 1) return name;
  const known = GLYPHS[name];
  if (known !== undefined) return known;
  const uni = /^uni([0-9A-F]{4})$/.exec(name) ?? /^u([0-9A-F]{4,6})$/.exec(name);
  if (uni) return String.fromCodePoint(parseInt(uni[1]!, 16));
  // "eacute", "Udieresis": a letter and its mark.
  const marked = /^([A-Za-z])(acute|grave|circumflex|dieresis|tilde|cedilla|ring|caron)$/.exec(
    name,
  );
  if (marked) return (marked[1]! + MARKS[marked[2]!]!).normalize("NFC");
  return "";
}

/* ---------- The pages' text ---------- */

/** Stop once this much has been read: the caller cuts to its own cap anyway. */
const TEXT_MAX = 400_000;

/** A PDF matrix [a b c d e f]: scale and turn in the first four, a move in the last two. */
type Matrix = [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const mul = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[1] * n[2],
  m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2],
  m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4],
  m[4] * n[1] + m[5] * n[3] + n[5],
];
const numbers = (args: Pdf[], n: number): number[] | null => {
  const tail = args.slice(-n);
  return tail.length === n && tail.every((v) => typeof v === "number") ? (tail as number[]) : null;
};

class TextReader {
  private readonly fonts = new Map<PdfDict, Font>();
  private out: string[] = [];
  private size = 0;
  /** Where the last shown text ended on the page, and whether that end is measured or a guess. */
  private pen: { x: number; y: number; measured: boolean } | null = null;

  constructor(private readonly file: PdfFile) {}

  private fontOf(dict: PdfDict): Font {
    const known = this.fonts.get(dict);
    if (known) return known;
    const subtype = this.file.resolve(dict.get("Subtype"));
    const composite = isName(subtype) && subtype.n === "Type0";
    const font: Font = { bytes: composite ? 2 : 1 };
    const toUnicode = dict.get("ToUnicode");
    const cmap = isRef(toUnicode) ? this.file.streamOf(toUnicode) : null;
    if (cmap) {
      const parsed = parseCMap(cmap.toString("latin1"));
      if (parsed.map.size) {
        font.map = parsed.map;
        // A composite font always has two-byte codes; a simple one goes by its table.
        if (!composite) font.bytes = parsed.bytes;
      }
    }
    if (composite) {
      const kids = this.file.resolve(dict.get("DescendantFonts"));
      const child = this.file.dict(Array.isArray(kids) ? kids[0] : kids);
      const w = this.file.resolve(child?.get("W"));
      if (child && Array.isArray(w)) {
        const dw = this.file.resolve(child.get("DW"));
        font.defaultWidth = typeof dw === "number" ? dw : 1000;
        font.widths = new Map();
        // "3 [500 600]" gives codes 3 and 4 their widths; "10 20 500" gives 10 to 20 one width.
        for (let i = 0; i < w.length;) {
          const first = this.file.resolve(w[i]);
          const second = this.file.resolve(w[i + 1]);
          if (typeof first !== "number") break;
          if (Array.isArray(second)) {
            second.forEach((x, k) => typeof x === "number" && font.widths!.set(first + k, x));
            i += 2;
          } else {
            const third = this.file.resolve(w[i + 2]);
            if (typeof second !== "number" || typeof third !== "number") break;
            for (let c = first; c <= second && c - first < 70_000; c++) font.widths.set(c, third);
            i += 3;
          }
        }
      }
    } else {
      const encoding = this.file.resolve(dict.get("Encoding"));
      const base = isName(encoding)
        ? encoding
        : isDict(encoding)
          ? this.file.resolve(encoding.get("BaseEncoding"))
          : undefined;
      const simple = [...(isName(base) && base.n === "MacRomanEncoding" ? MAC_ROMAN : WIN_ANSI)];
      const differences = isDict(encoding)
        ? this.file.resolve(encoding.get("Differences"))
        : undefined;
      if (Array.isArray(differences)) {
        let code = 0;
        for (const d of differences) {
          if (typeof d === "number") code = d;
          else if (isName(d)) {
            if (code >= 0 && code < 256) simple[code] = glyphLetter(d.n);
            code++;
          }
        }
      }
      font.simple = simple;
      const first = this.file.resolve(dict.get("FirstChar"));
      const widths = this.file.resolve(dict.get("Widths"));
      if (typeof first === "number" && Array.isArray(widths)) {
        font.widths = new Map();
        widths.forEach((x, k) => {
          const n = this.file.resolve(x);
          if (typeof n === "number") font.widths!.set(first + k, n);
        });
      }
    }
    this.fonts.set(dict, font);
    return font;
  }

  /** The letters of a shown string, and how far it moves the pen (in thousandths of the font size). */
  private letters(
    font: Font | undefined,
    bytes: string,
  ): { text: string; advance: number; measured: boolean; count: number; spaces: number } {
    let text = "";
    let advance = 0;
    let measured = Boolean(font?.widths);
    let count = 0;
    let spaces = 0;
    const step = font?.bytes === 2 ? 2 : 1;
    for (let i = 0; i + step <= bytes.length; i += step) {
      const code =
        step === 2 ? (bytes.charCodeAt(i) << 8) | bytes.charCodeAt(i + 1) : bytes.charCodeAt(i);
      count++;
      if (step === 1 && code === 32) spaces++;
      const w = font?.widths?.get(code) ?? font?.defaultWidth;
      if (w === undefined) measured = false;
      else advance += w;
      text += font
        ? (font.map?.get(code) ?? (step === 1 ? (font.simple?.[code] ?? "") : ""))
        : (WIN_ANSI[code] ?? "");
    }
    return { text, advance, measured, count, spaces };
  }

  private put(text: string) {
    if (!text) return;
    this.out.push(text);
    this.size += text.length;
  }

  private ends(): string {
    const last = this.out[this.out.length - 1] ?? "\n";
    return last[last.length - 1] ?? "\n";
  }

  private line() {
    if (this.ends() !== "\n") this.put("\n");
  }

  private gap() {
    const e = this.ends();
    if (e !== "\n" && e !== " ") this.put(" ");
  }

  /** Runs one content stream's text operators. `ctm` places it on the page. */
  private run(content: string, resources: PdfDict | undefined, ctm: Matrix, depth: number) {
    const fontDict = this.file.dict(resources?.get("Font"));
    const xobjects = this.file.dict(resources?.get("XObject"));
    const reader = new Reader(content);
    const saved: Matrix[] = [];
    let stack: Pdf[] = [];
    let font: Font | undefined;
    let fontSize = 12;
    let tm: Matrix = IDENTITY;
    let tlm: Matrix = IDENTITY;
    let leading = 0;
    let charSpace = 0;
    let wordSpace = 0;
    let stretch = 1;
    // The text was placed somewhere new since the last shown string.
    let moved = true;

    const moveLine = (tx: number, ty: number) => {
      tlm = mul([1, 0, 0, 1, tx, ty], tlm);
      tm = tlm;
      moved = true;
    };
    const show = (bytes: string) => {
      const run = this.letters(font, bytes);
      const at = mul(tm, ctm);
      const size = Math.abs(fontSize) * Math.hypot(at[0], at[1]) || 1;
      if (run.text) {
        const pen = this.pen;
        if (pen) {
          // Another line when it sits higher or lower; another word when there is a gap before
          // it, or when it was placed again and nobody can say how wide the last run was.
          if (Math.abs(at[5] - pen.y) > size * 0.35) this.line();
          else if (pen.measured) {
            const dx = at[4] - pen.x;
            if (dx > size * 0.15 || dx < -size * 0.5) this.gap();
          } else if (moved) this.gap();
        }
        this.put(run.text);
      }
      const advance =
        ((run.advance / 1000) * fontSize + run.count * charSpace + run.spaces * wordSpace) *
        stretch;
      tm = mul([1, 0, 0, 1, advance, 0], tm);
      const end = mul(tm, ctm);
      if (run.text) this.pen = { x: end[4], y: end[5], measured: run.measured };
      moved = false;
    };

    while (this.size < TEXT_MAX) {
      let token: Pdf | PdfOp;
      try {
        if (reader.done) break;
        token = reader.next();
      } catch {
        if (reader.pos >= content.length) break;
        continue;
      }
      if (!isOp(token)) {
        stack.push(token);
        if (stack.length > 400) stack = stack.slice(-50);
        continue;
      }
      const args = stack;
      stack = [];
      switch (token.op) {
        case "q":
          saved.push(ctm);
          break;
        case "Q":
          ctm = saved.pop() ?? ctm;
          break;
        case "cm": {
          const m = numbers(args, 6);
          if (m) ctm = mul(m as Matrix, ctm);
          break;
        }
        case "BT":
          tm = tlm = IDENTITY;
          moved = true;
          break;
        case "Tf": {
          const name = args[args.length - 2];
          const size = args[args.length - 1];
          const dict = isName(name) ? this.file.dict(fontDict?.get(name.n)) : undefined;
          font = dict ? this.fontOf(dict) : undefined;
          if (typeof size === "number") fontSize = size;
          break;
        }
        case "TL": {
          const n = numbers(args, 1);
          if (n) leading = n[0]!;
          break;
        }
        case "Tc": {
          const n = numbers(args, 1);
          if (n) charSpace = n[0]!;
          break;
        }
        case "Tw": {
          const n = numbers(args, 1);
          if (n) wordSpace = n[0]!;
          break;
        }
        case "Tz": {
          const n = numbers(args, 1);
          if (n) stretch = n[0]! / 100;
          break;
        }
        case "Td":
        case "TD": {
          const n = numbers(args, 2);
          if (!n) break;
          if (token.op === "TD") leading = -n[1]!;
          moveLine(n[0]!, n[1]!);
          break;
        }
        case "Tm": {
          const m = numbers(args, 6);
          if (m) {
            tm = tlm = m as Matrix;
            moved = true;
          }
          break;
        }
        case "T*":
          moveLine(0, -leading);
          break;
        case "Tj": {
          const s = args[args.length - 1];
          if (isString(s)) show(s.s);
          break;
        }
        case "'":
        case '"': {
          if (token.op === '"') {
            const n = numbers(args.slice(0, -1), 2);
            if (n) [wordSpace, charSpace] = [n[0]!, n[1]!];
          }
          moveLine(0, -leading);
          const s = args[args.length - 1];
          if (isString(s)) show(s.s);
          break;
        }
        case "TJ": {
          const list = args[args.length - 1];
          if (!Array.isArray(list)) break;
          for (const part of list) {
            if (isString(part)) show(part.s);
            else if (typeof part === "number") {
              // A number pulls the next letters left (kerning) or pushes them right. A big push
              // to the right between two runs is the space between two words.
              tm = mul([1, 0, 0, 1, (-part / 1000) * fontSize * stretch, 0], tm);
              if (part < -180) this.gap();
            }
          }
          break;
        }
        case "Do": {
          const name = args[args.length - 1];
          if (depth >= 6 || !isName(name)) break;
          const ref = xobjects?.get(name.n);
          const form = this.file.dict(ref);
          const subtype = form?.get("Subtype");
          if (!form || !isName(subtype) || subtype.n !== "Form") break;
          const bytes = this.file.streamOf(ref);
          if (!bytes) break;
          const own = this.file.resolve(form.get("Matrix"));
          const m = Array.isArray(own) ? numbers(own, 6) : null;
          this.run(
            bytes.toString("latin1"),
            this.file.dict(form.get("Resources")) ?? resources,
            m ? mul(m as Matrix, ctm) : ctm,
            depth + 1,
          );
          break;
        }
        case "BI": {
          // A picture written straight into the page: skip its bytes.
          const end = /[\0\t\n\f\r ]EI(?=[\0\t\n\f\r ]|$)/g;
          end.lastIndex = reader.pos;
          const m = end.exec(content);
          reader.pos = m ? m.index + m[0].length : content.length;
          break;
        }
        default:
          break;
      }
    }
  }

  private page(page: PdfDict, inherited: PdfDict | undefined) {
    const resources = this.file.dict(page.get("Resources")) ?? inherited;
    const contents = this.file.resolve(page.get("Contents"));
    const refs = Array.isArray(contents) ? contents : [page.get("Contents")];
    // A page's streams are one program cut into pieces: they are read as one.
    const parts: string[] = [];
    for (const ref of refs) {
      const bytes = this.file.streamOf(ref);
      if (bytes) parts.push(bytes.toString("latin1"));
    }
    if (!parts.length) return;
    this.line();
    this.pen = null;
    this.run(parts.join("\n"), resources, IDENTITY, 0);
    this.line();
    this.put("\n");
  }

  private walk(node: PdfDict, inherited: PdfDict | undefined, seen: Set<PdfDict>) {
    if (seen.has(node) || this.size >= TEXT_MAX) return;
    seen.add(node);
    const resources = this.file.dict(node.get("Resources")) ?? inherited;
    const kids = this.file.resolve(node.get("Kids"));
    if (Array.isArray(kids)) {
      for (const kid of kids) {
        const d = this.file.dict(kid);
        if (d) this.walk(d, resources, seen);
      }
      return;
    }
    this.page(node, resources);
  }

  read(): string {
    const typed = (name: string) =>
      [...this.file.objects.values()]
        .map((o) => o.value)
        .filter((v): v is PdfDict => {
          if (!isDict(v)) return false;
          const t = v.get("Type");
          return isName(t) && t.n === name;
        });
    const seen = new Set<PdfDict>();
    // The catalog names the page tree, which gives the pages in reading order.
    for (const catalog of typed("Catalog")) {
      const pages = this.file.dict(catalog.get("Pages"));
      if (pages) this.walk(pages, undefined, seen);
    }
    // A damaged file may have lost its catalog: its pages are still there, in file order.
    if (!this.size) for (const page of typed("Page")) this.walk(page, undefined, seen);
    return this.out.join("");
  }
}

export type PdfText = { text: string } | { problem: "locked" | "no-text" | "damaged" };

/** The text of a PDF, or why there is none. */
export function pdfText(data: Buffer): PdfText {
  if (data.subarray(0, 1024).indexOf("%PDF-") < 0) return { problem: "damaged" };
  let file: PdfFile;
  try {
    file = new PdfFile(data);
  } catch {
    return { problem: "damaged" };
  }
  if (file.encrypted) return { problem: "locked" };
  if (!file.objects.size) return { problem: "damaged" };
  let raw: string;
  try {
    raw = new TextReader(file).read();
  } catch {
    return { problem: "damaged" };
  }
  const text = raw
    .normalize("NFKC")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd]/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  // A page of real writing is mostly letters and digits. A few stray marks are not text.
  const letters = text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
  if (letters < 3 || letters < text.replace(/\s/g, "").length * 0.3) return { problem: "no-text" };
  return { text };
}
