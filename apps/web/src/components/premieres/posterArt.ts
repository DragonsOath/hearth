import "@fontsource/anton";
import "@fontsource/archivo-black";
import "@fontsource/bebas-neue";
import "@fontsource/oswald/300.css";
import "@fontsource/oswald/600.css";
import "@fontsource/permanent-marker";
import "@fontsource/playfair-display/500-italic.css";
import type { EmberPoster, PosterStyle, PremiereProfileInfo } from "@dragon-control/core";

/**
 * Poster designs drawn on a canvas from a real still (12-08, the owner: a poster is title art, a
 * tagline, a credits block and a designed background, not just the picture). Every word on a
 * poster comes from what the owner set: title, tagline, date, the people named in it and the
 * maker; nothing is made up. The person is lifted out of the still when a cutout is available
 * (see cutout.ts); without one each design still works, using the still as it is.
 */

export const POSTER_W = 1000;
export const POSTER_H = 1500;
const W = POSTER_W;
const H = POSTER_H;

export interface PosterText {
  title: string;
  tagline?: string;
  /** Long form, "December 8, 2026". */
  date?: string;
  /** People named in it, in billing order. */
  cast: string[];
  maker?: string;
  profile: PremiereProfileInfo;
  durationSec?: number;
}

export interface PosterInput {
  /** The still the owner picked. */
  still: HTMLImageElement | HTMLCanvasElement;
  /** A second still for designs that use two (Split). */
  second?: HTMLImageElement | HTMLCanvasElement;
  /** The person lifted out of the still, cropped to them, transparent around. */
  person?: HTMLCanvasElement;
  text: PosterText;
  /** Ember's design for this video (her still is passed as `still`), when she made one. */
  plan?: EmberPoster;
}

const FONTS = [
  "300px Anton",
  "190px 'Bebas Neue'",
  "300 22px Oswald",
  "600 34px Oswald",
  "italic 500 92px 'Playfair Display'",
  "120px 'Permanent Marker'",
  "34px 'Archivo Black'",
];

/** Waits for the poster faces so the first drawing isn't in a fallback font. */
export async function posterFonts(): Promise<void> {
  await Promise.all(FONTS.map((f) => document.fonts.load(f).catch(() => undefined)));
}

const canvas = (w = W, h = H) => {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
};

type Img = HTMLImageElement | HTMLCanvasElement;
const size = (i: Img) =>
  i instanceof HTMLImageElement
    ? { w: i.naturalWidth, h: i.naturalHeight }
    : { w: i.width, h: i.height };

function cover(
  x: CanvasRenderingContext2D,
  img: Img,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  fx = 0.5,
  fy = 0.5,
) {
  const { w, h } = size(img);
  const s = Math.max(dw / w, dh / h);
  const sw = dw / s;
  const sh = dh / s;
  x.drawImage(img, (w - sw) * fx, (h - sh) * fy, sw, sh, dx, dy, dw, dh);
}

/** The size a picture is drawn at to fit within a box, keeping its shape. */
function fitBox(img: Img, maxW: number, maxH: number) {
  const { w, h } = size(img);
  const s = Math.min(maxW / w, maxH / h);
  return { w: w * s, h: h * s };
}

function grain(x: CanvasRenderingContext2D, amount: number) {
  const g = canvas(W / 2, H / 2);
  const gx = g.getContext("2d")!;
  const d = gx.createImageData(g.width, g.height);
  for (let i = 0; i < d.data.length; i += 4) {
    const v = 128 + (Math.random() - 0.5) * amount * 2;
    d.data[i] = d.data[i + 1] = d.data[i + 2] = v;
    d.data[i + 3] = 255;
  }
  gx.putImageData(d, 0, 0);
  x.save();
  x.globalCompositeOperation = "overlay";
  x.globalAlpha = 0.3;
  x.drawImage(g, 0, 0, W, H);
  x.restore();
}

/** Centered text with letter spacing. */
function spaced(x: CanvasRenderingContext2D, text: string, cx: number, y: number, spacing: number) {
  const chars = [...text];
  const widths = chars.map((c) => x.measureText(c).width);
  let left = cx - (widths.reduce((a, b) => a + b, 0) + spacing * (chars.length - 1)) / 2;
  const align = x.textAlign;
  x.textAlign = "left";
  chars.forEach((c, i) => {
    x.fillText(c, left, y);
    left += widths[i]! + spacing;
  });
  x.textAlign = align;
}

/** The largest size (down from max) at which the text fits the width. */
function fit(
  x: CanvasRenderingContext2D,
  text: string,
  font: (px: number) => string,
  maxW: number,
  max: number,
  spacing = 0,
) {
  let s = max;
  for (; s > 12; s -= 2) {
    x.font = font(s);
    if (x.measureText(text).width + spacing * [...text].length <= maxW) break;
  }
  x.font = font(s);
  return s;
}

function wrap(x: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (x.measureText(next).width > maxW && line) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

const runtime = (sec?: number) => {
  if (!sec) return undefined;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return m ? `RUNNING TIME ${m} MIN${s ? ` ${s} SEC` : ""}` : `RUNNING TIME ${s} SEC`;
};

/** The credits block: tall, narrow, all the real names, the way a film poster bills them. */
function billing(x: CanvasRenderingContext2D, t: PosterText, bottom: number, color: string) {
  const fine = [
    t.cast.length ? `${t.profile.cast.toUpperCase()}  ${t.cast.join("   ").toUpperCase()}` : "",
    t.maker ? `${t.profile.maker.toUpperCase()}  ${t.maker.toUpperCase()}` : "",
    [t.date?.toUpperCase(), runtime(t.durationSec)].filter(Boolean).join("     "),
  ].filter(Boolean);
  x.save();
  x.fillStyle = color;
  x.textAlign = "center";
  let y = bottom - fine.length * 26;
  if (t.cast[0]) {
    x.font = "600 34px Oswald";
    spaced(x, t.cast[0].toUpperCase(), W / 2, y - 18, 6);
  }
  x.font = "300 20px Oswald";
  for (const line of fine) {
    x.save();
    x.translate(W / 2, y + 10);
    x.scale(0.7, 1.3);
    fit(x, line, (px) => `300 ${px}px Oswald`, (W - 120) / 0.7, 20);
    x.fillText(line, 0, 0);
    x.restore();
    y += 26;
  }
  x.restore();
}

/** Headliner: blurred, graded backdrop; the title huge behind the star; the rest in front. */
function legend({ still, person, text: t }: PosterInput) {
  const c = canvas();
  const x = c.getContext("2d")!;
  x.filter = "blur(22px) saturate(0.6) brightness(0.55)";
  cover(x, still, -60, -60, W + 120, H + 120);
  x.filter = "none";
  let g = x.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, "rgba(10,40,60,0.55)");
  g.addColorStop(0.6, "rgba(200,90,30,0.25)");
  g.addColorStop(1, "rgba(5,5,8,0.95)");
  x.fillStyle = g;
  x.fillRect(0, 0, W, H);
  const words = t.title.toUpperCase().split(/\s+/);
  const top = words.length > 1 ? words[0]! : t.title.toUpperCase();
  const rest = words.length > 1 ? words.slice(1).join(" ") : "";
  x.textAlign = "center";
  const tg = x.createLinearGradient(0, 250, 0, 610);
  tg.addColorStop(0, "#fff4e0");
  tg.addColorStop(1, "#f0a050");
  x.fillStyle = tg;
  fit(x, top, (px) => `${px}px Anton`, W - 80, 330, 24);
  spaced(x, top, W / 2, 610, 24);
  if (person) {
    // A standing person fits by height (so the poster shows them, not just their feet).
    const { w: pw, h: ph } = fitBox(person, W * 1.3, H * 0.72);
    const py = H - 170 - ph;
    x.save();
    x.shadowColor = "rgba(255,150,60,0.9)";
    x.shadowBlur = 40;
    x.drawImage(person, (W - pw) / 2, py, pw, ph);
    x.restore();
    x.drawImage(person, (W - pw) / 2, py, pw, ph);
  } else {
    x.save();
    x.globalAlpha = 0.9;
    cover(x, still, 0, 640, W, 700);
    x.restore();
  }
  g = x.createLinearGradient(0, H - 520, 0, H);
  g.addColorStop(0, "rgba(5,5,8,0)");
  g.addColorStop(0.55, "rgba(5,5,8,0.92)");
  g.addColorStop(1, "#050508");
  x.fillStyle = g;
  x.fillRect(0, H - 520, W, 520);
  if (rest) {
    x.fillStyle = "#fff4e0";
    x.shadowColor = "rgba(0,0,0,0.6)";
    x.shadowBlur = 30;
    fit(x, rest, (px) => `${px}px Anton`, W - 100, 150, 10);
    spaced(x, rest, W / 2, H - 250, 10);
    x.shadowBlur = 0;
  }
  if (t.tagline) {
    x.fillStyle = "rgba(255,255,255,0.8)";
    fit(x, t.tagline.toUpperCase(), (px) => `300 ${px}px Oswald`, W - 140, 26, 10);
    spaced(x, t.tagline.toUpperCase(), W / 2, 90, 10);
  }
  billing(x, t, H - 40, "rgba(235,230,220,0.85)");
  const v = x.createRadialGradient(W / 2, H * 0.45, H * 0.25, W / 2, H * 0.5, H * 0.85);
  v.addColorStop(0, "rgba(0,0,0,0)");
  v.addColorStop(1, "rgba(0,0,0,0.5)");
  x.fillStyle = v;
  x.fillRect(0, 0, W, H);
  grain(x, 20);
  return c;
}

/** Split: the star in black and white on a bold field, a second still below, title on the seam. */
function split({ still, second, person, text: t }: PosterInput) {
  const c = canvas();
  const x = c.getContext("2d")!;
  x.fillStyle = "#e8542a";
  x.fillRect(0, 0, W, H);
  x.fillStyle = "rgba(0,0,0,0.12)";
  for (let yy = 0; yy < 900; yy += 16)
    for (let xx = (yy / 16) % 2 ? 8 : 0; xx < W; xx += 16) {
      x.beginPath();
      x.arc(xx, yy, 1 + 4 * (yy / 900), 0, 7);
      x.fill();
    }
  x.save();
  x.beginPath();
  x.moveTo(0, 860);
  x.lineTo(W, 760);
  x.lineTo(W, H);
  x.lineTo(0, H);
  x.closePath();
  x.clip();
  x.filter = "contrast(1.15) saturate(1.1)";
  cover(x, second ?? still, 0, 760, W, H - 760, 0.5, 0.6);
  x.filter = "none";
  const g = x.createLinearGradient(0, 760, 0, H);
  g.addColorStop(0, "rgba(0,0,0,0)");
  g.addColorStop(1, "rgba(0,0,0,0.85)");
  x.fillStyle = g;
  x.fillRect(0, 760, W, H - 760);
  x.restore();
  const hero = person ?? still;
  const { w: hw, h: hh } = size(hero);
  const ph = 900;
  const pw = hw * (ph / hh);
  const bw = canvas(hw, hh);
  const bx = bw.getContext("2d")!;
  bx.filter = "grayscale(1) contrast(1.35) brightness(1.05)";
  bx.drawImage(hero, 0, 0);
  x.save();
  if (!person) {
    x.beginPath();
    x.rect(0, 0, W, 860);
    x.clip();
  }
  x.shadowColor = "rgba(0,0,0,0.5)";
  x.shadowOffsetX = 14;
  x.shadowOffsetY = 14;
  x.drawImage(bw, (W - pw) / 2 + (person ? 60 : 0), person ? 30 : 0, pw, ph);
  x.restore();
  x.save();
  x.translate(W / 2, 880);
  x.rotate(-0.1);
  x.textAlign = "center";
  const title = t.title.toUpperCase();
  fit(x, title, (px) => `${px}px 'Bebas Neue'`, W - 60, 190);
  x.lineWidth = 10;
  x.strokeStyle = "#111";
  x.strokeText(title, 0, 0);
  x.fillStyle = "#fff";
  x.fillText(title, 0, 0);
  x.restore();
  if (t.tagline) {
    x.fillStyle = "#fff";
    x.textAlign = "left";
    x.font = "34px 'Archivo Black'";
    wrap(x, t.tagline.toUpperCase(), W - 140)
      .slice(0, 3)
      .forEach((l, i) => x.fillText(l, 50, 1110 + i * 42));
  }
  billing(x, t, H - 40, "rgba(255,255,255,0.9)");
  grain(x, 14);
  return c;
}

/** Festival: one quiet frame in a cool duotone, a small serif title. */
function indie({ still, text: t }: PosterInput) {
  const c = canvas();
  const x = c.getContext("2d")!;
  x.filter = "grayscale(1) contrast(1.1)";
  cover(x, still, 0, 0, W, H, 0.42);
  x.filter = "none";
  x.globalCompositeOperation = "multiply";
  x.fillStyle = "#6f8fa8";
  x.fillRect(0, 0, W, H);
  x.globalCompositeOperation = "screen";
  x.fillStyle = "#2a1a10";
  x.fillRect(0, 0, W, H);
  x.globalCompositeOperation = "source-over";
  let g = x.createLinearGradient(0, 0, 0, 500);
  g.addColorStop(0, "rgba(10,14,20,0.75)");
  g.addColorStop(1, "rgba(10,14,20,0)");
  x.fillStyle = g;
  x.fillRect(0, 0, W, 500);
  x.textAlign = "center";
  x.fillStyle = "#f3eee6";
  fit(x, t.title, (px) => `italic 500 ${px}px 'Playfair Display'`, W - 120, 92);
  x.fillText(t.title, W / 2, 230);
  x.font = "300 24px Oswald";
  spaced(x, t.profile.name.toUpperCase(), W / 2, 285, 12);
  g = x.createLinearGradient(0, H - 420, 0, H);
  g.addColorStop(0, "rgba(8,10,14,0)");
  g.addColorStop(1, "rgba(8,10,14,0.95)");
  x.fillStyle = g;
  x.fillRect(0, H - 420, W, 420);
  if (t.tagline) {
    x.fillStyle = "#f3eee6";
    fit(x, t.tagline, (px) => `italic 500 ${px}px 'Playfair Display'`, W - 120, 38);
    x.fillText(t.tagline, W / 2, H - 260);
  }
  billing(x, t, H - 40, "rgba(243,238,230,0.75)");
  grain(x, 22);
  return c;
}

/** Print: halftone on yellow paper, a marker title on a red band, a runtime sticker. */
function zine({ still, person, text: t }: PosterInput) {
  const c = canvas();
  const x = c.getContext("2d")!;
  x.fillStyle = "#f2d43c";
  x.fillRect(0, 0, W, H);
  const hero = person ?? still;
  // Fits by height too, below the title and tagline, so a standing person is seen whole.
  const { w: pw, h: ph } = fitBox(hero, W * (person ? 1.2 : 1), H - 180 - 440);
  const px = (W - pw) / 2;
  const py = H - 180 - ph;
  const s = canvas(Math.round(pw), Math.round(ph));
  const sx = s.getContext("2d", { willReadFrequently: true })!;
  sx.drawImage(hero, 0, 0, pw, ph);
  const d = sx.getImageData(0, 0, s.width, s.height).data;
  const step = 9;
  x.save();
  x.beginPath();
  x.rect(0, 0, W, H - 180);
  x.clip();
  x.fillStyle = "#151515";
  for (let yy = 0; yy < s.height; yy += step)
    for (let xx = 0; xx < s.width; xx += step) {
      const i = (yy * s.width + xx) * 4;
      if (d[i + 3]! < 128) continue;
      const lum = (0.3 * d[i]! + 0.59 * d[i + 1]! + 0.11 * d[i + 2]!) / 255;
      const r = (1 - lum) * step * 0.72;
      if (r > 0.4) {
        x.beginPath();
        x.arc(px + xx, py + yy, r, 0, 7);
        x.fill();
      }
    }
  x.restore();
  x.save();
  x.translate(W / 2, 200);
  x.rotate(-0.06);
  x.fillStyle = "#d8262b";
  x.fillRect(-W, -110, W * 2, 170);
  x.fillStyle = "#fff";
  x.textAlign = "center";
  fit(x, t.title, (px) => `${px}px 'Permanent Marker'`, W - 80, 120);
  x.fillText(t.title, 0, 20);
  x.restore();
  if (t.tagline) {
    x.fillStyle = "#151515";
    x.textAlign = "left";
    x.font = "30px 'Archivo Black'";
    wrap(x, t.tagline.toUpperCase(), W - 100)
      .slice(0, 2)
      .forEach((l, i) => x.fillText(l, 50, 380 + i * 38));
  }
  const rt = t.durationSec
    ? `${Math.floor(t.durationSec / 60)}:${String(Math.round(t.durationSec % 60)).padStart(2, "0")}`
    : undefined;
  if (rt) {
    x.save();
    x.translate(810, 1210);
    x.rotate(0.18);
    x.fillStyle = "#fff";
    x.beginPath();
    x.arc(0, 0, 110, 0, 7);
    x.fill();
    x.fillStyle = "#d8262b";
    x.textAlign = "center";
    x.font = "54px 'Archivo Black'";
    x.fillText(rt, 0, 20);
    x.font = "20px 'Archivo Black'";
    x.fillText("RUNTIME", 0, -36);
    x.restore();
  }
  billing(x, t, H - 40, "#151515");
  grain(x, 26);
  return c;
}

const rgba = (hex: string, a: number) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};

const GRADE: Record<EmberPoster["grade"], string> = {
  natural: "none",
  warm: "sepia(0.22) saturate(1.2) brightness(1.03)",
  cool: "saturate(0.85) hue-rotate(-10deg) brightness(0.97)",
  mono: "grayscale(1) contrast(1.18)",
  vivid: "saturate(1.5) contrast(1.12)",
  faded: "saturate(0.65) contrast(0.86) brightness(1.08)",
  duotone: "grayscale(1) contrast(1.1)",
};

/** Ember's font choice as canvas fonts; Playfair is the italic Studio loads. */
const TITLE_FONT: Record<EmberPoster["font"], { font: (px: number) => string; upper: boolean }> = {
  Anton: { font: (px) => `${px}px Anton`, upper: true },
  "Bebas Neue": { font: (px) => `${px}px 'Bebas Neue'`, upper: true },
  "Playfair Display": { font: (px) => `italic 500 ${px}px 'Playfair Display'`, upper: false },
  "Permanent Marker": { font: (px) => `${px}px 'Permanent Marker'`, upper: false },
  "Archivo Black": { font: (px) => `${px}px 'Archivo Black'`, upper: true },
  Oswald: { font: (px) => `600 ${px}px Oswald`, upper: true },
};

/** The still drawn into a box with Ember's grade, cropped around her focus point. */
function graded(
  x: CanvasRenderingContext2D,
  img: Img,
  p: EmberPoster,
  box: [number, number, number, number],
  extra = "",
) {
  x.save();
  x.beginPath();
  x.rect(...box);
  x.clip();
  x.filter = [extra, p.grade === "natural" ? "" : GRADE[p.grade]].join(" ").trim() || "none";
  cover(x, img, ...box, p.focus.x, p.focus.y);
  x.filter = "none";
  if (p.grade === "duotone") {
    x.globalCompositeOperation = "multiply";
    x.fillStyle = p.colors.accent;
    x.fillRect(...box);
    x.globalCompositeOperation = "screen";
    x.fillStyle = rgba(p.colors.bg, 0.6);
    x.fillRect(...box);
  }
  x.restore();
}

/** A soft band of the background color behind where the words go, so they always read. */
function band(
  x: CanvasRenderingContext2D,
  color: string,
  y0: number,
  y1: number,
  fromTop: boolean,
) {
  const g = x.createLinearGradient(0, y0, 0, y1);
  g.addColorStop(fromTop ? 0 : 1, rgba(color, 0.92));
  g.addColorStop(fromTop ? 1 : 0, rgba(color, 0));
  x.fillStyle = g;
  x.fillRect(0, y0, W, y1 - y0);
}

/**
 * Ember's design (12-10): drawn from the art direction she chose after watching the video (its
 * still, crop, layout, colors, type and finish), so each video gets a poster of its own. Undefined
 * until she has watched it.
 */
function ember({ still, person, text: t, plan: p }: PosterInput): HTMLCanvasElement | undefined {
  if (!p) return undefined;
  const c = canvas();
  const x = c.getContext("2d")!;
  x.fillStyle = p.colors.bg;
  x.fillRect(0, 0, W, H);
  const layout = p.layout === "hero" && !person ? "full" : p.layout;
  // Where the title goes: the "type" layout gives it the top half whatever she picked.
  const at = layout === "type" ? "top" : p.titleAt;

  // The title is measured first (up to two lines, as large as fits, in her font), so the picture
  // is placed around it and nothing overlaps.
  const tf = TITLE_FONT[p.font];
  const title = tf.upper ? t.title.toUpperCase() : t.title;
  const maxPx = layout === "type" ? 300 : 210;
  x.font = tf.font(maxPx);
  const lines = wrap(x, title, W - 100);
  const set = lines.length > 2 ? [lines.slice(0, -1).join(" "), lines[lines.length - 1]!] : lines;
  let px = maxPx;
  for (const l of set) px = Math.min(px, fit(x, l, tf.font, W - 100, maxPx));
  const lineH = px * 1.02;
  const cap = px * 0.9;
  const span = (set.length - 1) * lineH;
  // Baselines of the first and last title lines, and where the tagline goes.
  let firstY: number, tagY: number;
  if (at === "top") {
    tagY = 100;
    firstY = (t.tagline ? 150 : 100) + cap;
  } else if (at === "middle") {
    firstY = H * 0.48 - (span + cap) / 2 + cap;
    tagY = firstY + span + 90;
  } else {
    firstY = H - 300 - span;
    tagY = H - 210;
  }
  const lastY = firstY + span;
  const blockTop = (at === "top" && t.tagline ? tagY - 40 : firstY - cap) - 30;
  const blockBottom = (at !== "top" && t.tagline ? tagY + 20 : lastY + 50) + 10;

  if (layout === "full") {
    graded(x, still, p, [0, 0, W, H]);
  } else if (layout === "hero") {
    graded(x, still, p, [-50, -50, W + 100, H + 100], "blur(18px)");
    x.fillStyle = rgba(p.colors.bg, 0.45);
    x.fillRect(0, 0, W, H);
    // Standing below a top title, above a bottom one, or full height behind a middle one.
    const room =
      at === "top" ? H - 190 - (blockBottom - 80) : at === "bottom" ? blockTop - 60 : H * 0.75;
    const { w: pw, h: ph } = fitBox(person!, W * 1.1, room);
    const py = at === "bottom" ? blockTop - 20 - ph : H - 190 - ph;
    x.save();
    x.shadowColor = rgba(p.colors.accent, 0.85);
    x.shadowBlur = 50;
    x.filter = GRADE[p.grade];
    x.drawImage(person!, (W - pw) / 2, py, pw, ph);
    x.restore();
  } else if (layout === "framed") {
    const m = 70;
    const frames: [number, number][] =
      at === "top"
        ? [[blockBottom + 40, H - 260]]
        : at === "bottom"
          ? [[90, blockTop - 40]]
          : [
              [90, blockTop - 30],
              [blockBottom + 30, H - 260],
            ];
    x.strokeStyle = p.colors.accent;
    x.lineWidth = 3;
    for (const [top, bottom] of frames) {
      if (bottom - top < 140) continue;
      graded(x, still, p, [m, top, W - m * 2, bottom - top]);
      x.strokeRect(m - 14, top - 14, W - m * 2 + 28, bottom - top + 28);
    }
  } else {
    const from = Math.max(H * 0.5, blockBottom + 40);
    graded(x, still, p, [0, from, W, H - from]);
    band(x, p.colors.bg, from, from + 120, true);
  }

  // Keep the words legible where they sit over the picture.
  if (layout === "full" || layout === "hero") {
    if (at === "top") band(x, p.colors.bg, 0, blockBottom + 140, true);
    else if (at === "middle") {
      x.fillStyle = rgba(p.colors.bg, 0.55);
      x.fillRect(0, blockTop - 20, W, blockBottom - blockTop + 40);
    } else band(x, p.colors.bg, blockTop - 220, H, false);
    if (at !== "bottom") band(x, p.colors.bg, H - 330, H, false);
  }

  x.textAlign = "center";
  x.font = tf.font(px);
  x.fillStyle = p.colors.text;
  x.shadowColor = rgba(p.colors.bg, 0.7);
  x.shadowBlur = layout === "full" || layout === "hero" ? 24 : 0;
  set.forEach((l, i) => x.fillText(l, W / 2, firstY + i * lineH));
  x.shadowBlur = 0;
  // An accent rule under the title, and the tagline beside it.
  x.fillStyle = p.colors.accent;
  x.fillRect(W / 2 - 70, lastY + 30, 140, 6);
  if (t.tagline) {
    x.fillStyle = rgba(p.colors.text, 0.9);
    const tag = t.tagline.toUpperCase();
    fit(x, tag, (s) => `300 ${s}px Oswald`, W - 140, 30, 8);
    spaced(x, tag, W / 2, tagY, 8);
  }
  if (p.texture === "grain") grain(x, 20);
  if (p.texture === "halftone") {
    x.fillStyle = rgba(p.colors.bg, 0.16);
    for (let yy = 0; yy < H; yy += 10)
      for (let xx = (yy / 10) % 2 ? 5 : 0; xx < W; xx += 10) {
        x.beginPath();
        x.arc(xx, yy, 1.6, 0, 7);
        x.fill();
      }
  }
  billing(x, t, H - 40, rgba(p.colors.text, 0.85));
  return c;
}

export const DRAW: Record<PosterStyle, (input: PosterInput) => HTMLCanvasElement | undefined> = {
  ember,
  legend,
  split,
  indie,
  zine,
};
