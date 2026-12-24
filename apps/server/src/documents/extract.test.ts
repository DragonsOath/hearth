import { existsSync } from "node:fs";
import path from "node:path";
import { deflateRawSync, deflateSync } from "node:zlib";
import PDFDocument from "pdfkit";
import { describe, expect, it } from "vitest";
import {
  DOCUMENT_TEXT_MAX,
  EXTRACT_NOTES,
  decodeText,
  docxToText,
  extractText,
  htmlToText,
  odtToText,
  rtfToText,
  zipEntry,
} from "./extract";
import { parseCMap, pdfText } from "./pdf-text";

// What an agent that only talks is given from a document: its words, or the reason it has none.
// Every sample here is made up (a sample person applying to a bakery that does not exist).

/* ---------- helpers: sample files built in the test ---------- */

/** A zip with these files in it (deflated, or stored as they are). */
function zipOf(files: Record<string, string>, opts: { store?: boolean } = {}): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, "utf8");
    const packed = opts.store ? data : deflateRawSync(data);
    const nameBytes = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(opts.store ? 0 : 8, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(20, 6);
    head.writeUInt16LE(opts.store ? 0 : 8, 10);
    head.writeUInt32LE(packed.length, 20);
    head.writeUInt32LE(data.length, 24);
    head.writeUInt16LE(nameBytes.length, 28);
    head.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, packed);
    central.push(head, nameBytes);
    offset += local.length + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const para = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const DOCX_XML = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
${para("Sample Person")}
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Baker &amp; shift lead</w:t></w:r><w:r><w:tab/><w:t>2019 to 2024</w:t></w:r></w:p>
<w:p><w:r><w:t>Riverbend Bakery</w:t><w:br/><w:t>Trained four new bakers.</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc>${para("Skill")}</w:tc><w:tc>${para("Years")}</w:tc></w:tr><w:tr><w:tc>${para("Sourdough")}</w:tc><w:tc>${para("5")}</w:tc></w:tr></w:tbl>
</w:body></w:document>`;

const pdfOf = (
  build: (doc: InstanceType<typeof PDFDocument>) => void,
  opts: Record<string, unknown> = {},
) =>
  new Promise<Buffer>((resolve) => {
    const doc = new PDFDocument(opts);
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    build(doc);
    doc.end();
  });

/** A PDF written by hand: numbered objects, then a trailer. The reader needs no more. */
const handPdf = (objects: (string | Buffer)[], trailer = "<< /Root 1 0 R >>") =>
  Buffer.concat([
    Buffer.from("%PDF-1.5\n", "latin1"),
    ...objects.map((o) => (typeof o === "string" ? Buffer.from(`${o}\n`, "latin1") : o)),
    Buffer.from(`trailer\n${trailer}\nstartxref\n0\n%%EOF\n`, "latin1"),
  ]);
const streamObj = (num: number, dict: string, body: string | Buffer, deflate = false) => {
  const raw = typeof body === "string" ? Buffer.from(body, "latin1") : body;
  const data = deflate ? deflateSync(raw) : raw;
  return Buffer.concat([
    Buffer.from(
      `${num} 0 obj\n<< ${dict}${deflate ? " /Filter /FlateDecode" : ""} /Length ${data.length} >>\nstream\n`,
      "latin1",
    ),
    data,
    Buffer.from("\nendstream\nendobj\n", "latin1"),
  ]);
};

// A font with letters beyond plain English, to put a real ToUnicode table in a PDF. The web app
// ships this one; a computer's own font is used when it is not installed.
const FONT = [
  path.resolve(
    import.meta.dirname,
    "../../../web/node_modules/@fontsource/oswald/files/oswald-latin-400-normal.woff",
  ),
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
  "C:/Windows/Fonts/arial.ttf",
  "/System/Library/Fonts/Supplemental/Arial.ttf",
].find((f) => existsSync(f));

/* ---------- plain text ---------- */

describe("plain text", () => {
  it("is given as it is, whatever it starts with", () => {
    expect(extractText("notes.txt", Buffer.from("Bring flour.\r\nCall the mill.\r\n"))).toEqual({
      text: "Bring flour.\nCall the mill.",
    });
    expect(decodeText(Buffer.from([0xef, 0xbb, 0xbf, 0x68, 0x69]))).toBe("hi");
    expect(decodeText(Buffer.from("\ufeffcafé", "utf16le"))).toBe("café");
    const be = Buffer.from("\ufeffhi", "utf16le").swap16();
    expect(decodeText(be)).toBe("hi");
    // An older Windows file: not UTF-8.
    expect(decodeText(Buffer.from([0x63, 0x61, 0x66, 0xe9]))).toBe("café");
    expect(extractText("list.md", Buffer.from("\ufeff# Zoë's list", "utf16le"))).toEqual({
      text: "# Zoë's list",
    });
  });

  it("reads data files and code as text", () => {
    expect(extractText("prices.csv", Buffer.from("loaf,price\nrye,4.50\n"))).toEqual({
      text: "loaf,price\nrye,4.50",
    });
    expect(extractText("a.json", Buffer.from('{"oven": 2}'))).toEqual({ text: '{"oven": 2}' });
    expect(extractText("run.py", Buffer.from("print('proof')\n"))).toEqual({
      text: "print('proof')",
    });
  });

  it("says so when a file has no words, or is not text at all", () => {
    expect(extractText("empty.txt", Buffer.from("  \n\n"))).toEqual({
      unreadable: EXTRACT_NOTES.empty,
    });
    expect(extractText("fake.txt", Buffer.from([0x50, 0x4b, 0, 0, 1, 2, 0, 0]))).toEqual({
      unreadable: EXTRACT_NOTES.binary,
    });
  });

  it("cuts a very long document and says how much is missing", () => {
    const out = extractText("long.txt", Buffer.from("word ".repeat(60_000)));
    expect("text" in out && out.text.length).toBeLessThan(DOCUMENT_TEXT_MAX + 80);
    expect("text" in out && out.text).toMatch(/\[cut: [\d,]+ more characters\]$/);
  });

  it("takes the words out of a web page", () => {
    const html = `<html><head><title>x</title><style>p{color:red}</style></head><body>
      <h1>Riverbend&nbsp;Bakery</h1><script>alert("no")</script>
      <p>Open <b>Tuesday</b> to Sunday.</p><ul><li>Rye</li><li>Sourdough &amp; seeds</li></ul>
      <!-- a note --></body></html>`;
    const text = htmlToText(html);
    expect(text).toContain("Riverbend Bakery");
    expect(text).toContain("Open Tuesday to Sunday.");
    expect(text).toContain("Sourdough & seeds");
    expect(text).not.toMatch(/alert|color:red|a note|<|>/);
    expect(extractText("page.html", Buffer.from(html))).toMatchObject({
      text: expect.stringContaining("Rye\nSourdough & seeds"),
    });
  });

  it("takes the words out of a Rich Text file", () => {
    const rtf =
      "{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Helvetica;}}{\\colortbl;\\red0\\green0\\blue0;}" +
      "{\\*\\generator Sample 1.0;}\\f0\\fs24 Dear Riverbend Bakery,\\par " +
      "I would like to apply. Caf\\'e9 \\u233? na\\u239?ve \\{really\\}.\\par\\tab Sample Person}";
    expect(rtfToText(rtf)).toBe(
      "Dear Riverbend Bakery,\nI would like to apply. Café é naïve {really}.\n\tSample Person",
    );
    expect(extractText("letter.rtf", Buffer.from(rtf))).toMatchObject({
      text: expect.stringContaining("Café é naïve {really}."),
    });
  });
});

/* ---------- Word and OpenDocument ---------- */

describe("Word and OpenDocument files", () => {
  it("reads one file out of a zip, deflated or stored, and nothing else", () => {
    const zip = zipOf({ "a.txt": "first", "word/document.xml": "<x/>", "b.txt": "last" });
    expect(zipEntry(zip, "word/document.xml")?.toString()).toBe("<x/>");
    expect(zipEntry(zip, "b.txt")?.toString()).toBe("last");
    expect(zipEntry(zip, "missing.txt")).toBeNull();
    expect(zipEntry(zipOf({ "a.txt": "plain" }, { store: true }), "a.txt")?.toString()).toBe(
      "plain",
    );
    expect(zipEntry(Buffer.from("not a zip at all, just some words"), "a.txt")).toBeNull();
    expect(zipEntry(Buffer.alloc(4), "a.txt")).toBeNull();
  });

  it("gives a Word file's paragraphs as lines, with tabs, breaks and table cells", () => {
    const text = docxToText(DOCX_XML);
    expect(text).toContain("Sample Person\n");
    expect(text).toContain("Baker & shift lead\t2019 to 2024\n");
    expect(text).toContain("Riverbend Bakery\nTrained four new bakers.\n");
    expect(text).toContain("Skill\tYears\n");
    expect(text).toContain("Sourdough\t5\n");
    const out = extractText(
      "Resume.DOCX",
      zipOf({ "[Content_Types].xml": "<Types/>", "word/document.xml": DOCX_XML }),
    );
    expect(out).toMatchObject({
      text: expect.stringContaining("Baker & shift lead\t2019 to 2024"),
    });
  });

  it("gives an OpenDocument file's paragraphs as lines", () => {
    const xml = `<office:document-content><office:automatic-styles><style:style style:name="P1"/></office:automatic-styles>
<office:body><office:text><text:h text:outline-level="1">Sample Person</text:h>
<text:p text:style-name="P1">Baker<text:s text:c="2"/>and<text:tab/>shift lead<text:line-break/>Riverbend Bakery</text:p>
<text:p>Caf&#233; &lt;open&gt;</text:p></office:text></office:body></office:document-content>`;
    expect(odtToText(xml)).toContain("Sample Person\n");
    expect(odtToText(xml)).toContain("Baker  and\tshift lead\nRiverbend Bakery\n");
    expect(odtToText(xml)).toContain("Café <open>");
    expect(extractText("letter.odt", zipOf({ "content.xml": xml }))).toMatchObject({
      text: expect.stringContaining("Riverbend Bakery"),
    });
  });

  it("says so when the file cannot be opened", () => {
    expect(extractText("broken.docx", Buffer.from("these are not the bytes of a zip"))).toEqual({
      unreadable: EXTRACT_NOTES.damaged,
    });
    expect(extractText("other.docx", zipOf({ "readme.txt": "no document inside" }))).toEqual({
      unreadable: EXTRACT_NOTES.damaged,
    });
  });
});

/* ---------- PDF ---------- */

describe("PDF", () => {
  it("reads a PDF made by a program: lines, paragraphs and pages in order", async () => {
    const pdf = await pdfOf((d) => {
      d.fontSize(18).text("Sample Person");
      d.fontSize(11).text(
        "Baker at Riverbend Bakery, 2019 to 2024. Ran the morning shift and trained four new bakers.",
      );
      d.moveDown().text("Skills: sourdough, laminated dough, stock ordering.");
      d.addPage().text("Page two: references on request.");
    });
    expect(extractText("resume.pdf", pdf)).toEqual({
      text: [
        "Sample Person",
        "Baker at Riverbend Bakery, 2019 to 2024. Ran the morning shift and trained four new bakers.",
        "Skills: sourdough, laminated dough, stock ordering.",
        "",
        "Page two: references on request.",
      ].join("\n"),
    });
  });

  it("reads one that is not compressed, and long text that wraps", async () => {
    const pdf = await pdfOf(
      (d) => d.text(`${"The oven is on at four. ".repeat(12)}(Bring your own apron.)`),
      { compress: false },
    );
    const out = pdfText(pdf);
    expect("text" in out && out.text.replace(/\s+/g, " ")).toBe(
      `${"The oven is on at four. ".repeat(12)}(Bring your own apron.)`,
    );
  });

  it.skipIf(!FONT)("reads letters through an embedded font's own table", async () => {
    const pdf = await pdfOf((d) => {
      d.font(FONT!).fontSize(12).text("Zoë Example's café résumé: naïve, coöperate.");
      d.text("Second line: 12 loaves at 4.50 each.");
    });
    expect(extractText("letter.pdf", pdf)).toEqual({
      text: "Zoë Example's café résumé: naïve, coöperate.\nSecond line: 12 loaves at 4.50 each.",
    });
  });

  it("runs the text operators of a page written by hand", () => {
    const content =
      "BT /F1 12 Tf 14 TL 72 720 Td (Dear Riverbend Bakery,) Tj T* " +
      "(I would like \\(very much\\) to apply\\056) Tj (Yours,) ' T* " +
      "[(Sam) 20 (ple) -300 (Person)] TJ 0 -14 Td <42616b6572> Tj ET\n" +
      "BI /W 1 /H 1 /BPC 8 /CS /G ID (x) EI\n" +
      "BT /F1 12 Tf 72 600 Td (After the picture.) Tj ET";
    const pdf = handPdf([
      "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
      "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font << /F1 5 0 R >> >> >> endobj",
      "3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj",
      streamObj(4, "", content),
      "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj",
    ]);
    expect(pdfText(pdf)).toEqual({
      text: [
        "Dear Riverbend Bakery,",
        "I would like (very much) to apply.",
        "Yours,",
        "Sample Person",
        "Baker",
        "After the picture.",
      ].join("\n"),
    });
  });

  it("finds objects packed in an object stream, and maps two-byte codes to letters", () => {
    const cmap = [
      "/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
      "1 begincodespacerange <0000> <FFFF> endcodespacerange",
      "1 beginbfrange <0001> <0003> <0041> endbfrange",
      "2 beginbfchar <0004> <00660069> <0005> <0020> endbfchar",
      "1 beginbfrange <0006> <0007> [<0072> <0065>] endbfrange",
      "endcmap end end",
    ].join("\n");
    const packed = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
      "<< /Type /Font /Subtype /Type0 /BaseFont /Sample /Encoding /Identity-H /ToUnicode 6 0 R >>",
    ];
    const ids = [1, 2, 3, 5];
    let at = 0;
    const index = packed
      .map((body, i) => {
        const line = `${ids[i]} ${at}`;
        at += body.length + 1;
        return line;
      })
      .join(" ");
    const head = `${index}\n`;
    const pdf = handPdf(
      [
        streamObj(
          10,
          `/Type /ObjStm /N 4 /First ${head.length}`,
          head + packed.join("\n") + "\n",
          true,
        ),
        // "CAB", a space, the "fi" pair as one code, then "re".
        streamObj(4, "", "BT /F1 12 Tf 72 700 Td <000300010002000500040006 0007> Tj ET", true),
        streamObj(6, "", cmap, true),
      ],
      "<< /Size 11 >>",
    );
    expect(pdfText(pdf)).toEqual({ text: "CAB fire" });
  });

  it("reads a ToUnicode table: single codes, runs, and lists", () => {
    const { map, bytes } = parseCMap(
      "1 begincodespacerange <00> <FF> endcodespacerange\n" +
        "2 beginbfchar <01> <0041> <02> <D83DDE00> endbfchar\n" +
        "1 beginbfrange <10> <12> <0061> endbfrange\n" +
        "1 beginbfrange <20> <21> [<0058> <00590059>] endbfrange",
    );
    expect(bytes).toBe(1);
    expect(map.get(1)).toBe("A");
    expect(map.get(2)).toBe("\u{1f600}");
    expect([map.get(0x10), map.get(0x11), map.get(0x12)]).toEqual(["a", "b", "c"]);
    expect([map.get(0x20), map.get(0x21)]).toEqual(["X", "YY"]);
  });

  it("uses a font's own names for its codes when it has no table", () => {
    const pdf = handPdf([
      "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
      "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
      "3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj",
      streamObj(4, "", "BT /F1 10 Tf 10 10 Td <0102030405060703> Tj ET"),
      "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Sample /Encoding << /Type /Encoding /Differences [1 /C /a /f /eacute /space /fi /n] >> >> endobj",
    ]);
    expect(pdfText(pdf)).toEqual({ text: "Café finf" });
  });

  it("says a scan holds no text, a locked PDF is locked, and a broken one could not be opened", () => {
    const scan = handPdf([
      "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
      "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
      "3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj",
      streamObj(4, "", "q 612 0 0 792 0 0 cm /Im1 Do Q"),
    ]);
    expect(extractText("scan.pdf", scan)).toEqual({ unreadable: EXTRACT_NOTES.pdfNoText });
    expect(EXTRACT_NOTES.pdfNoText).toBe(
      "This PDF holds no text an agent that only talks can read (it may be a scan).",
    );
    const locked = handPdf(
      [
        "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
        "9 0 obj << /Filter /Standard /V 2 /R 3 >> endobj",
      ],
      "<< /Root 1 0 R /Encrypt 9 0 R >>",
    );
    expect(extractText("locked.pdf", locked)).toEqual({ unreadable: EXTRACT_NOTES.pdfLocked });
    expect(extractText("broken.pdf", Buffer.from("these are not the bytes of a PDF"))).toEqual({
      unreadable: EXTRACT_NOTES.pdfDamaged,
    });
    expect(extractText("cut.pdf", Buffer.from("%PDF-1.7\n1 0 obj << /Type"))).toMatchObject({
      unreadable: expect.any(String),
    });
  });

  it("never throws on rubbish, and gives up on a stream that unpacks without end", () => {
    const noise = Buffer.from(Array.from({ length: 4000 }, (_, i) => (i * 7919 + 13) % 256));
    expect(() =>
      extractText("noise.pdf", Buffer.concat([Buffer.from("%PDF-1.4\n"), noise])),
    ).not.toThrow();
    expect(() => extractText("noise.docx", noise)).not.toThrow();
    const nested = `${"[".repeat(5000)}`;
    const pdf = handPdf([
      "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
      "2 0 obj << /Type /Pages /Kids [3 0 R 2 0 R] /Count 1 >> endobj",
      "3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj",
      streamObj(4, "", `${nested} BT (still here) Tj ET`),
    ]);
    expect(() => pdfText(pdf)).not.toThrow();
  });
});

/* ---------- everything else ---------- */

describe("files an agent that only talks cannot read", () => {
  it("are named with the reason, by their kind", () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(extractText("photo.png", png)).toEqual({
      unreadable: "An agent that only talks cannot see pictures.",
    });
    expect(extractText("budget.xlsx", zipOf({ "xl/workbook.xml": "<x/>" }))).toMatchObject({
      unreadable: expect.stringContaining("spreadsheet"),
    });
    expect(extractText("mystery.bin", Buffer.from([1, 2, 3]))).toEqual({
      unreadable: "An agent that only talks cannot read this kind of file.",
    });
  });
});

/* ---------- files written to trip the reader up ---------- */

/** How long a call takes, in milliseconds. */
function took(run: () => unknown): number {
  const from = performance.now();
  run();
  return performance.now() - from;
}
// Each of these took minutes before (the time grew with the square of the length). Read in one
// pass they take a few thousandths of a second; the limit leaves room for a slow test computer.
const QUICK = 3000;

describe("a web page written to hide or reveal things", () => {
  it("leaves out what a browser would not show, however the tags are written", () => {
    // A closing tag is one in any letters, with spaces, or with words after its name.
    expect(htmlToText("a<script>hidden()</script >b")).toBe("ab");
    expect(htmlToText("a<SCRIPT type='x'>hidden()</ScRiPt\n>b")).toBe("ab");
    expect(htmlToText("a<script>hidden()</script x='1'>b")).toBe("ab");
    expect(htmlToText("a<style>p{color:red}</style/>b")).toBe("ab");
    // What looks like a closing tag but has a longer name is not one.
    expect(htmlToText("a<script>x</scripts>hidden()</script>b")).toBe("ab");
    // A comment hides tags inside it, and a script hides a comment mark inside it.
    expect(htmlToText("a<!-- <script>x</script> <p>hidden</p> -->b")).toBe("ab");
    expect(htmlToText('a<script>var s = "<!--";</script>b<!-- c -->d')).toBe("abd");
    expect(htmlToText("a<!---->b<!-->c<!--->d")).toBe("abcd");
    // Never closed: the rest is hidden, as it is in a browser.
    expect(htmlToText("shown<!-- hidden <p>still hidden</p>")).toBe("shown");
    expect(htmlToText('shown<script>var s = "<p>hidden</p>";')).toBe("shown");
    expect(htmlToText("shown<style>p{}")).toBe("shown");
    // A <head> with no closing tag is common, and the page's words come after it.
    expect(htmlToText("<head><title>T</title><body><p>Hello</p>")).toBe("THello\n");
  });

  it("reads each piece once: a tag taken out does not make a new tag of what is around it", () => {
    // Taken out in passes, the pieces around the inner tag were joined and read again as a tag.
    // Read once, they are what a browser makes of them: one odd tag, then text.
    expect(htmlToText("<scr<script></script>ipt>shown")).toBe("ipt>shown");
    expect(htmlToText("<<b>script>shown")).toBe("<script>shown");
    expect(htmlToText("<!-<!-- x -->- shown")).toBe("- shown");
    expect(htmlToText("a<b<i>c>d")).toBe("ac>d");
    // What is inside a script, a style or a comment ends where it ends, whatever it holds.
    for (const page of [
      "<script><script>hidden()</script>shown",
      "<script>a<!--</script>shown<!-- hidden() -->",
      "<!--<script>-->shown<!--</script> hidden() -->",
      "<style><!--</style>shown<style>hidden()</style>",
    ])
      expect(htmlToText(page), page).toBe("shown");
  });

  it("gives a page's own words as text, angle brackets included", () => {
    // The result is text for an agent to read. It is not markup, and is never put in a page.
    expect(htmlToText("<p>Use &lt;script&gt; with care</p>")).toBe("Use <script> with care\n");
    expect(htmlToText("<p>1 < 2 and 3 > 2</p>")).toBe("1 < 2 and 3 > 2\n");
    expect(htmlToText("a <- b, c -> d, e <= f")).toBe("a <- b, c -> d, e <= f");
    expect(htmlToText("ends with <b")).toBe("ends with <b");
    expect(htmlToText("line one<br clear='all'>line two<BR/>three")).toBe(
      "line one\nline two\nthree",
    );
    expect(htmlToText("<table><tr><td>a</td><th>b</th ></tr></table>")).toBe("a b\n\n");
  });

  it("reads a page made to be slow in the time its length takes", () => {
    const n = 300_000;
    for (const [what, page] of [
      ["comments opened and never closed", "<!--".repeat(n)],
      ["comment marks without an end", "<!-- -".repeat(n)],
      ["scripts opened and never closed", "<script>".repeat(n)],
      ["templates opened and never closed", "<template>".repeat(n)],
      ["heads opened and never closed", "<head>x".repeat(n)],
      ["tags never closed", "<a".repeat(n)],
      ["angle brackets", "<".repeat(n * 4)],
      ["closing tags that are not", "<script></scriptx".repeat(n / 10)],
      ["spaces", `<p>${" ".repeat(n * 4)}</p>`],
    ] as const)
      expect(
        took(() => htmlToText(page)),
        what,
      ).toBeLessThan(QUICK);
  });
});

describe("plain text, Word and OpenDocument files written to be slow", () => {
  it("tidies lines the same as ever", () => {
    expect(extractText("a.txt", Buffer.from("one  \t\ntwo\t \r\n\n\n\nthree   "))).toEqual({
      text: "one\ntwo\n\nthree",
    });
    expect(extractText("a.txt", Buffer.from("  keeps its start\n\tand its tabs\tinside"))).toEqual({
      text: "keeps its start\n\tand its tabs\tinside",
    });
  });

  it("reads long runs of spaces and tabs in the time their length takes", () => {
    const n = 2_000_000;
    expect(took(() => extractText("a.txt", Buffer.from(`a${" ".repeat(n)}b`)))).toBeLessThan(QUICK);
    expect(took(() => extractText("a.txt", Buffer.from(`a${"\t ".repeat(n / 2)}`)))).toBeLessThan(
      QUICK,
    );
    expect(
      extractText("a.txt", Buffer.from(`a${" ".repeat(1000)}b\nc${" ".repeat(1000)}\nd`)),
    ).toEqual({
      text: `a${" ".repeat(1000)}b\nc\nd`,
    });
  });

  it("reads a Word file's text only from its text runs, in one pass", () => {
    expect(
      docxToText("<w:p><w:r><w:t>a</w:t><w:tab/><w:t xml:space='preserve'> b</w:t></w:r></w:p>"),
    ).toBe("a\t b\n");
    // Words outside a text run (a field's code, a tag's own letters) are not the document's.
    expect(docxToText("<w:p><w:instrText>PAGE</w:instrText><w:t>1</w:t></w:p>")).toBe("1\n");
    expect(docxToText("<w:p><w:t>kept</w:t><w:t>lost<w:x/>here</w:t><w:t/>tail</w:p>")).toBe(
      "kept\n",
    );
    expect(
      docxToText("<w:tabs><w:tab w:val='left'/></w:tabs><w:tc><w:p><w:t>cell</w:t></w:p></w:tc>"),
    ).toBe("\tcell\t");
    expect(docxToText("<w:p><w:t>a &lt;b&gt; &amp; c</w:t></w:p>")).toBe("a <b> & c\n");
    const n = 300_000;
    for (const xml of [
      "<w:t\t".repeat(n),
      "<w:t>".repeat(n),
      "<w:tab/>".repeat(n),
      `<w:p>${"<w:tab/>".repeat(n)}x</w:p>`,
      "<w:t>a".repeat(n),
    ])
      expect(
        took(() => docxToText(xml)),
        xml.slice(0, 12),
      ).toBeLessThan(QUICK);
  });

  it("reads an OpenDocument file in one pass", () => {
    const body = (inside: string) =>
      `<office:body><office:text>${inside}</office:text></office:body>`;
    expect(
      odtToText(body('<text:p>a<text:s/>b<text:s text:c="3"/>c<text:s text:c="5000"/>d</text:p>')),
    ).toBe(`a b   c${" ".repeat(80)}d\n`);
    expect(odtToText(body("<text:p>a<x<y>b>c</text:p>"))).toBe("ab>c\n");
    expect(odtToText(body("<text:p>1 &lt; 2</text:p><!-- note --><text:h>3 > 2</text:h>"))).toBe(
      "1 < 2\n3 > 2\n",
    );
    // Styles before the body are not the document's words.
    expect(odtToText(`<style:style>not words</style:style>${body("<text:p>words</text:p>")}`)).toBe(
      "words\n",
    );
    const n = 300_000;
    for (const xml of [
      body(`<text:s ${'text:c="0"'.repeat(n)}`),
      body(`<text:s ${'text:c="0" '.repeat(n)}/>`),
      body("<text:s".repeat(n)),
      body("<text:p>".repeat(n)),
    ])
      expect(
        took(() => odtToText(xml)),
        xml.slice(0, 40),
      ).toBeLessThan(QUICK);
  });
});

describe("a PDF's letter table written to be slow or huge", () => {
  it("reads the same tables as ever, and skips what is not a pair or a run", () => {
    const { map, bytes } = parseCMap(
      "1 begincodespacerange <0000> <FFFF> endcodespacerange\n" +
        "3 beginbfchar <0001> junk <0002> <0041>\n<0003>\n\t<0042> <0004> endbfchar\n" +
        "2 beginbfrange <0010> <0011> <0061> <0020> <> <0030> <0031> [<0058> oops <0059>] endbfrange",
    );
    expect(bytes).toBe(2);
    expect([...map]).toEqual([
      [2, "A"],
      [3, "B"],
      [0x10, "a"],
      [0x11, "b"],
      [0x30, "X"],
      [0x31, "Y"],
    ]);
    // Only the first code space says how many bytes a code has; an empty one says nothing.
    expect(parseCMap("begincodespacerange <> <00> <FF> endcodespacerange").bytes).toBe(1);
    expect(parseCMap("begincodespacerange endcodespacerange").bytes).toBe(1);
    // A table with no end is no table.
    expect(parseCMap("beginbfchar <01> <0041>").map.size).toBe(0);
    expect(parseCMap("beginbfrange <01> <02> [<0041> endbfrange").map.size).toBe(0);
  });

  it("keeps only codes a font can use, and stops a table of endless runs", () => {
    // A code is one or two bytes: nothing above FFFF is ever looked up.
    const wide = parseCMap("beginbfchar <00010000> <0041> <FFFF> <0042> endbfchar");
    expect([...wide.map]).toEqual([[0xffff, "B"]]);
    const run = parseCMap("beginbfrange <FFF0> <FFFFFF> <0041> endbfrange");
    expect(run.map.size).toBe(16);
    // Thousands of runs that each cover every code: once a small PDF could keep Hearth busy
    // for minutes with this, and fill its memory.
    const endless = `beginbfrange ${"<0000> <FFFF> <0041>\n".repeat(20_000)} endbfrange`;
    let table = { map: new Map<number, string>() };
    expect(took(() => (table = parseCMap(endless)))).toBeLessThan(QUICK);
    expect(table.map.size).toBe(0x10000);
    expect(table.map.get(1)).toBe("B");
  });

  it("reads a table made to be slow in the time its length takes", () => {
    const n = 300_000;
    for (const text of [
      "beginbfchar".repeat(n),
      "begincodespacerange".repeat(n),
      "beginbfrange".repeat(n),
      `beginbfrange ${"<00><01>[".repeat(n)} endbfrange`,
      `beginbfrange ${"<00><01>[\\".repeat(n)} endbfrange`,
      `beginbfchar ${"<00>".repeat(n)}< endbfchar`,
      `beginbfchar ${"<0".repeat(n)} endbfchar`,
      `beginbfchar ${"<00> ".repeat(n)} endbfchar`,
      `begincodespacerange ${"<>".repeat(n)} endcodespacerange`,
    ])
      expect(
        took(() => parseCMap(text)),
        text.slice(0, 30),
      ).toBeLessThan(QUICK);
  });
});
