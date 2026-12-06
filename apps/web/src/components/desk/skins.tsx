import { useEffect, useRef, useState } from "react";
import { cx } from "../ui";
import "./skins.css";
import { useLabLook } from "./labLooks";

/** UI lab only: whole-app looks with live backdrops, over Hearth's real screens and panels. */
export type Skin = "none" | "inferno" | "orbit" | "glass";
const KEY = "lab-skin";
const EVENT = "lab-skin-change";
const SKINS: { id: Skin; name: string }[] = [
  { id: "inferno", name: "Inferno" },
  { id: "orbit", name: "Orbit" },
  { id: "glass", name: "Glass" },
  { id: "none", name: "Today" },
];

function readSkin(): Skin {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "inferno" || v === "orbit" || v === "glass" || v === "none") return v;
  } catch {
    /* default */
  }
  return "inferno";
}

function useSkin(): Skin {
  const [s, set] = useState<Skin>(readSkin);
  useEffect(() => {
    const on = () => set(readSkin());
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  return s;
}

function pick(s: Skin) {
  try {
    localStorage.setItem(KEY, s);
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new Event(EVENT));
}

const reduce = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

type Draw = (
  c: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  px: number,
  py: number,
) => void;

function makeInferno(): Draw {
  type P = { x: number; y: number; vx: number; vy: number; r: number; l: number };
  const ps: P[] = [];
  return (c, w, h, _t, px, py) => {
    c.globalCompositeOperation = "source-over";
    c.fillStyle = "rgba(7,4,3,0.28)";
    c.fillRect(0, 0, w, h);
    const glow = c.createRadialGradient(w * 0.5, h * 1.1, 0, w * 0.5, h * 1.1, h * 0.95);
    glow.addColorStop(0, "rgba(255,110,20,0.20)");
    glow.addColorStop(1, "rgba(255,60,0,0)");
    c.fillStyle = glow;
    c.fillRect(0, 0, w, h);
    const spawn = Math.min(14, Math.round(w / 110));
    for (let i = 0; i < spawn; i++) {
      // the fire leans up toward the pointer: more fuel near it
      const near = px >= 0 && Math.random() < 0.45;
      const x = near ? px + (Math.random() - 0.5) * 260 : Math.random() * w;
      ps.push({
        x,
        y: h + 20,
        vx: (Math.random() - 0.5) * 0.6,
        vy: -(1.6 + Math.random() * 2.6),
        r: 26 + Math.random() * 40,
        l: 1,
      });
    }
    c.globalCompositeOperation = "lighter";
    for (let i = ps.length - 1; i >= 0; i--) {
      const p = ps[i]!;
      const pull = px >= 0 ? (px - p.x) * 0.0006 : 0;
      p.vx += pull + Math.sin((p.y + p.x) * 0.01) * 0.04;
      p.x += p.vx;
      p.y += p.vy;
      p.l -= 0.011 + (py >= 0 && py < h * 0.5 ? 0 : 0.002);
      p.r *= 0.991;
      if (p.l <= 0) {
        ps.splice(i, 1);
        continue;
      }
      const g = c.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r);
      const hot = p.l;
      g.addColorStop(0, `rgba(255,${(120 + hot * 120) | 0},${(30 + hot * 90) | 0},${0.1 * hot})`);
      g.addColorStop(1, "rgba(255,40,0,0)");
      c.fillStyle = g;
      c.beginPath();
      c.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      c.fill();
      if (Math.random() < 0.012) {
        c.fillStyle = `rgba(255,220,140,${hot})`;
        c.fillRect(p.x + (Math.random() - 0.5) * p.r, p.y - p.r * 0.5, 2, 2);
      }
    }
    if (ps.length > 700) ps.splice(0, ps.length - 700);
  };
}

function makeOrbit(): Draw {
  const stars = Array.from({ length: 520 }, () => ({
    x: Math.random(),
    y: Math.random(),
    z: 0.2 + Math.random() * 0.8,
    tw: Math.random() * 6,
  }));
  let shoot = { x: 0, y: 0, l: 0 };
  return (c, w, h, t, px, py) => {
    c.globalCompositeOperation = "source-over";
    const sky = c.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, "#04050c");
    sky.addColorStop(1, "#0b0a1c");
    c.fillStyle = sky;
    c.fillRect(0, 0, w, h);
    const ox = px >= 0 ? (px / w - 0.5) * 40 : 0;
    const oy = py >= 0 ? (py / h - 0.5) * 30 : 0;
    for (const s of stars) {
      const x = (((s.x * w + t * 0.004 * s.z - ox * s.z) % w) + w) % w;
      const y = s.y * h - oy * s.z;
      const a = 0.35 + 0.65 * Math.abs(Math.sin(t * 0.001 + s.tw)) * s.z;
      c.fillStyle = `rgba(220,228,255,${a})`;
      c.fillRect(x, y, s.z * 1.8, s.z * 1.8);
    }
    // an ember planet low on the right, the home Ember keeps
    const cx = w * 0.86 - ox * 1.6;
    const cy = h * 1.02 - oy * 1.6;
    const R = Math.min(w, h) * 0.42;
    const halo = c.createRadialGradient(cx, cy, R * 0.9, cx, cy, R * 1.5);
    halo.addColorStop(0, "rgba(255,120,30,0.35)");
    halo.addColorStop(1, "rgba(255,90,20,0)");
    c.fillStyle = halo;
    c.fillRect(0, 0, w, h);
    const body = c.createRadialGradient(cx - R * 0.35, cy - R * 0.45, R * 0.1, cx, cy, R);
    body.addColorStop(0, "#ffb15c");
    body.addColorStop(0.35, "#c2410c");
    body.addColorStop(1, "#1a0702");
    c.fillStyle = body;
    c.beginPath();
    c.arc(cx, cy, R, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = "rgba(255,190,120,0.35)";
    c.lineWidth = 1.5;
    c.beginPath();
    c.ellipse(cx, cy, R * 1.55, R * 0.3, -0.25, Math.PI * 1.05, Math.PI * 1.95);
    c.stroke();
    if (shoot.l <= 0 && Math.random() < 0.004)
      shoot = { x: Math.random() * w * 0.7, y: Math.random() * h * 0.35, l: 1 };
    if (shoot.l > 0) {
      const g = c.createLinearGradient(shoot.x, shoot.y, shoot.x - 160, shoot.y - 60);
      g.addColorStop(0, `rgba(255,255,255,${shoot.l})`);
      g.addColorStop(1, "rgba(255,255,255,0)");
      c.strokeStyle = g;
      c.lineWidth = 2;
      c.beginPath();
      c.moveTo(shoot.x, shoot.y);
      c.lineTo(shoot.x - 160, shoot.y - 60);
      c.stroke();
      shoot.x += 14;
      shoot.y += 5;
      shoot.l -= 0.03;
    }
  };
}

function makeGlass(): Draw {
  const blobs = [
    { c: "255,122,26", a: 0.55, sx: 0.00021, sy: 0.00017, p: 0 },
    { c: "255,70,40", a: 0.35, sx: 0.00013, sy: 0.00023, p: 2 },
    { c: "90,110,170", a: 0.4, sx: 0.00018, sy: 0.00011, p: 4 },
    { c: "255,170,80", a: 0.3, sx: 0.00009, sy: 0.00019, p: 1 },
  ];
  return (c, w, h, t, px, py) => {
    c.globalCompositeOperation = "source-over";
    c.fillStyle = "#0a0c10";
    c.fillRect(0, 0, w, h);
    blobs.forEach((b, i) => {
      let x = w * (0.5 + 0.38 * Math.sin(t * b.sx + b.p));
      let y = h * (0.5 + 0.38 * Math.cos(t * b.sy + b.p * 1.3));
      if (i === 0 && px >= 0) {
        x = x * 0.6 + px * 0.4;
        y = y * 0.6 + py * 0.4;
      }
      const r = Math.max(w, h) * 0.38;
      const g = c.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, `rgba(${b.c},${b.a})`);
      g.addColorStop(1, `rgba(${b.c},0)`);
      c.fillStyle = g;
      c.fillRect(0, 0, w, h);
    });
  };
}

function Backdrop({ skin }: { skin: Exclude<Skin, "none"> }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const c = cv.getContext("2d");
    if (!c) return;
    // glass is blurred by CSS, so it renders at a quarter of the size
    const scale = skin === "glass" ? 0.25 : 1;
    const size = () => {
      cv.width = Math.round(window.innerWidth * scale);
      cv.height = Math.round(window.innerHeight * scale);
    };
    size();
    window.addEventListener("resize", size);
    let px = -1;
    let py = -1;
    const move = (e: PointerEvent) => {
      px = e.clientX * scale;
      py = e.clientY * scale;
    };
    window.addEventListener("pointermove", move, { passive: true });
    const draw = skin === "inferno" ? makeInferno() : skin === "orbit" ? makeOrbit() : makeGlass();
    let raf = 0;
    const still = reduce();
    const loop = (t: number) => {
      draw(c, cv.width, cv.height, t, px, py);
      if (!still) raf = requestAnimationFrame(loop);
    };
    if (still) for (let i = 0; i < 60; i++) draw(c, cv.width, cv.height, i * 16, -1, -1);
    else raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", size);
      window.removeEventListener("pointermove", move);
    };
  }, [skin]);
  return (
    <div className={cx("skin-backdrop", skin === "glass" && "skin-backdrop-glass")} aria-hidden>
      <canvas ref={ref} />
      {skin === "glass" && <div className="skin-sweep" />}
    </div>
  );
}

/** Light that follows the pointer onto whichever panel it is over, and the Orbit tilt. */
function usePointerLight(skin: Skin) {
  useEffect(() => {
    if (skin === "none" || reduce()) return;
    let raf = 0;
    let tx = 0;
    let ty = 0;
    let cx = 0;
    let cy = 0;
    const move = (e: PointerEvent) => {
      const el = (e.target as Element | null)?.closest?.(
        "[data-testid=desk-panel],[data-testid=desk-dock]",
      ) as HTMLElement | null;
      if (el) {
        const r = el.getBoundingClientRect();
        el.style.setProperty("--mx", `${e.clientX - r.left}px`);
        el.style.setProperty("--my", `${e.clientY - r.top}px`);
      }
      tx = (e.clientY / window.innerHeight - 0.5) * -4;
      ty = (e.clientX / window.innerWidth - 0.5) * 6;
    };
    const tick = () => {
      cx += (tx - cx) * 0.08;
      cy += (ty - cy) * 0.08;
      const desk = document.querySelector<HTMLElement>("[data-testid=desk]");
      if (desk)
        desk.style.transform =
          skin === "orbit"
            ? `perspective(1800px) rotateX(${cx.toFixed(2)}deg) rotateY(${cy.toFixed(2)}deg)`
            : "";
      raf = requestAnimationFrame(tick);
    };
    window.addEventListener("pointermove", move, { passive: true });
    raf = requestAnimationFrame(tick);
    return () => {
      window.removeEventListener("pointermove", move);
      cancelAnimationFrame(raf);
      const desk = document.querySelector<HTMLElement>("[data-testid=desk]");
      if (desk) desk.style.transform = "";
    };
  }, [skin]);
}

export function SkinLayer() {
  const chosen = useSkin();
  // The Instrument is its own look: no skin under it, and no skin switcher.
  const instrument = useLabLook() === "instrument";
  const skin = instrument ? "none" : chosen;
  useEffect(() => {
    const root = document.documentElement;
    if (skin === "none") delete root.dataset.skin;
    else root.dataset.skin = skin;
    if (!document.getElementById("lab-skin-fonts")) {
      const l = document.createElement("link");
      l.id = "lab-skin-fonts";
      l.rel = "stylesheet";
      l.href =
        "https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&family=Unbounded:wght@400;600;800&family=Instrument+Serif:ital@0;1&display=swap";
      document.head.appendChild(l);
    }
  }, [skin]);
  usePointerLight(skin);
  return (
    <>
      {skin !== "none" && <Backdrop skin={skin} />}
      {!instrument && (
        <div
          className="fixed bottom-16 left-4 z-[95] flex items-center gap-1 rounded-full border border-white/10 bg-black/60 p-1 shadow-2xl backdrop-blur-xl"
          role="group"
          aria-label="UI lab: look"
        >
          <span className="px-2 text-[0.66rem] font-semibold tracking-[0.16em] text-gold uppercase">
            Look
          </span>
          {SKINS.map((s) => (
            <button
              key={s.id}
              type="button"
              aria-pressed={skin === s.id}
              onClick={() => pick(s.id)}
              className={cx(
                "min-h-8 rounded-full px-3 text-[0.78rem] transition-colors active:scale-[0.97]",
                skin === s.id ? "bg-gold text-bg" : "text-muted hover:text-ink",
              )}
            >
              {s.name}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
