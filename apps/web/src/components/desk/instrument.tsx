import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { Maximize2, Minimize2 } from "lucide-react";
import type { Service, ServiceCategory, Workspace } from "@dragon-control/core";
import { cx, Monogram } from "../ui";
import { useCave } from "../shell/cave-context";
import { ToolImage } from "../panels/ToolImage";
import { deskSearch, keyOf, TOOL_PANELS, type Panel } from "./layout";
import "./instrument.css";

/**
 * The Instrument (UI lab): the Lair as a watch dial. Each bezel segment is a group of systems;
 * picking one shows its systems on the dial's face, and picking a system shows its own Hearth
 * panel on the right, the same panel every other look shows (every tab and action as is).
 * Expand gives that panel the screen and moves the dial to the corner.
 */

interface Item {
  panel: Panel;
  name: string;
  image?: string;
  /** Needs you (amber) or down (red). */
  tone?: "warn" | "bad";
}
interface Group {
  name: string;
  items: Item[];
}

const ORDER: { cat: ServiceCategory; name: string }[] = [
  { cat: "Media", name: "Watch" },
  { cat: "Automation", name: "Find" },
  { cat: "Downloads", name: "Download" },
  { cat: "Files & Photos", name: "Keep" },
  { cat: "Home", name: "Home" },
  { cat: "Network", name: "Guard" },
  { cat: "System", name: "System" },
];

function toneOf(s: Service): Item["tone"] {
  if (s.lifecycle || s.stopped) return undefined;
  if (s.health === "offline") return "bad";
  if (s.health === "attention") return "warn";
  return undefined;
}

function groupsOf(ws: Workspace): Group[] {
  const out: Group[] = ORDER.map(({ cat, name }) => ({
    name,
    items: ws.services
      .filter((s) => s.category === cat)
      .map((s) => ({
        panel: { kind: "service" as const, id: s.id },
        name: s.name,
        image: s.image,
        tone: toneOf(s),
      })),
  })).filter((g) => g.items.length > 0);
  out.push({
    name: "Hearth",
    items: (Object.keys(TOOL_PANELS) as (keyof typeof TOOL_PANELS)[]).map((id) => ({
      panel: { kind: "tool" as const, id },
      name: TOOL_PANELS[id],
    })),
  });
  return out;
}

function Logo({ item, className }: { item: Item; className?: string }) {
  if (item.panel.kind === "tool")
    return (
      <ToolImage
        id={item.panel.id as Parameters<typeof ToolImage>[0]["id"]}
        className={className ?? "h-full w-full"}
      />
    );
  return <Monogram name={item.name} image={item.image} className={className ?? "h-full w-full"} />;
}

const C = 360;
const R = 316;
const pt = (a: number, r: number): [number, number] => [
  C + r * Math.sin((a * Math.PI) / 180),
  C - r * Math.cos((a * Math.PI) / 180),
];

function Dial({
  groups,
  group,
  selected,
  onGroup,
  onItem,
}: {
  groups: Group[];
  group: number;
  selected?: string;
  onGroup: (i: number) => void;
  onItem: (it: Item) => void;
}) {
  const n = groups.length;
  const ticks = useMemo(
    () =>
      Array.from({ length: 120 }, (_, i) => {
        const a = i * 3;
        const long = i % 10 === 0;
        const [x1, y1] = pt(a, R + 32);
        const [x2, y2] = pt(a, R + (long ? 46 : 38));
        return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} className={long ? "tk l" : "tk"} />;
      }),
    [],
  );
  // The hand turns the short way round to the chosen segment.
  const [turn, setTurn] = useState(() => ({ group, angle: ((group + 0.5) * 360) / n }));
  if (turn.group !== group) {
    const target = ((group + 0.5) * 360) / n;
    setTurn({ group, angle: turn.angle + ((((target - turn.angle) % 360) + 540) % 360) - 180 });
  }
  const angle = turn.angle;
  const g = groups[group];
  return (
    <div className="ins-dial-inner">
      <svg viewBox="0 0 720 720" className="ins-bezel" role="tablist" aria-label="Groups">
        {ticks}
        {groups.map((gr, i) => {
          const gap = 2.2;
          const a0 = (i * 360) / n + gap;
          const a1 = ((i + 1) * 360) / n - gap;
          const arc = (r: number) => {
            const [x0, y0] = pt(a0, r);
            const [x1, y1] = pt(a1, r);
            return `M${x0} ${y0} A${r} ${r} 0 0 1 ${x1} ${y1}`;
          };
          const [tx, ty] = pt((a0 + a1) / 2, R - 60);
          const shown = gr.items.slice(0, Math.max(1, Math.floor((a1 - a0 - 4) / 7.4)));
          const step = Math.min(7.4, (a1 - a0 - 4) / Math.max(1, shown.length));
          const start = (a0 + a1) / 2 - (step * (shown.length - 1)) / 2;
          const warn = gr.items.some((it) => it.tone);
          return (
            <g
              key={gr.name}
              className={cx("seg", i === group && "on", warn && "warn")}
              role="tab"
              aria-selected={i === group}
              tabIndex={0}
              onClick={() => onGroup(i)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onGroup(i);
                }
              }}
            >
              <title>{gr.name}</title>
              <path className="hit" d={arc(R)} />
              <path className="arc" d={arc(R)} />
              <path className="edge" d={arc(R - 20)} />
              <path className="edge" d={arc(R + 20)} />
              {shown.map((it, k) => {
                const [jx, jy] = pt(start + k * step, R);
                return (
                  <g key={keyOf(it.panel)} className={cx("jewel", it.tone)}>
                    <circle cx={jx} cy={jy} r={16.5} />
                    <foreignObject x={jx - 10.5} y={jy - 10.5} width={21} height={21}>
                      <Logo item={it} className="h-[21px] w-[21px]" />
                    </foreignObject>
                  </g>
                );
              })}
              <text x={tx} y={ty + 4} textAnchor="middle">
                {gr.name.toUpperCase()}
              </text>
            </g>
          );
        })}
      </svg>
      <svg viewBox="0 0 720 720" className="ins-over" aria-hidden>
        <g className="ins-hand" style={{ transform: `rotate(${angle}deg)` }}>
          <path d={`M354 ${C - 196} L360 ${C - 210} L366 ${C - 196} Z`} />
        </g>
      </svg>
      <div className="ins-face">
        <div className="ins-center" key={g?.name}>
          <p className="ins-zone">The Lair</p>
          <p className="ins-title">{g?.name}</p>
          <p className="ins-sub">
            {g
              ? g.items.some((it) => it.tone === "bad")
                ? "Something is down"
                : g.items.some((it) => it.tone)
                  ? "Needs you"
                  : `${g.items.length} ${g.items.length === 1 ? "system" : "systems"}`
              : ""}
          </p>
          <div className={cx("ins-apps", (g?.items.length ?? 0) > 6 && "many")}>
            {g?.items.map((it) => (
              <button
                key={keyOf(it.panel)}
                type="button"
                className={cx("ins-app", selected === keyOf(it.panel) && "sel")}
                onClick={() => onItem(it)}
                title={it.name}
              >
                <span className="ic">
                  <Logo item={it} className="h-[23px] w-[23px]" />
                  {it.panel.kind === "service" && <i className={it.tone} />}
                </span>
                <b>{it.name}</b>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function InstrumentDesk({
  ws,
  panels,
  focus,
  aiName,
  working,
  chat,
  renderBody,
}: {
  ws: Workspace;
  panels: Panel[];
  focus?: string;
  aiName: string;
  working: boolean;
  chat: ReactNode;
  renderBody: (
    p: Panel,
    o: { controls?: ReactNode; covered?: boolean; compact?: boolean },
  ) => ReactNode;
}) {
  const groups = useMemo(() => groupsOf(ws), [ws]);
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const cave = useCave();
  const current = panels.find((p) => keyOf(p) === focus) ?? panels[0];
  const currentKey = current ? keyOf(current) : undefined;
  const groupOfCurrent = currentKey
    ? groups.findIndex((g) => g.items.some((it) => keyOf(it.panel) === currentKey))
    : -1;
  const [group, setGroup] = useState(() =>
    groupOfCurrent >= 0
      ? groupOfCurrent
      : Math.max(
          0,
          groups.findIndex((g) => g.items.some((i) => i.tone)),
        ),
  );
  // Whatever opens a panel (here, search, Ember) turns the dial to its group.
  const [seen, setSeen] = useState(groupOfCurrent);
  if (seen !== groupOfCurrent) {
    setSeen(groupOfCurrent);
    if (groupOfCurrent >= 0) setGroup(groupOfCurrent);
  }
  const [full, setFull] = useState(false);
  const [ask, setAsk] = useState("");
  // The dial is drawn at 720 and scaled to whatever room its cell has.
  const dialRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.8);
  useEffect(() => {
    const el = dialRef.current;
    if (!el) return;
    const fit = () => setScale(Math.min(el.clientWidth, el.clientHeight, 760) / 760);
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const open = (p: Panel) => navigate({ search: deskSearch(params, [p], keyOf(p)) });
  const pickGroup = (i: number) => {
    setGroup(i);
    const g = groups[i];
    if (!g) return;
    const next = g.items.find((it) => it.tone) ?? g.items[0];
    if (next && !g.items.some((it) => keyOf(it.panel) === currentKey)) open(next.panel);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (cave.expanded) cave.setExpanded(false);
      else if (full) setFull(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full, cave]);

  const g = groups[group];
  return (
    <div className={cx("ins", full && "full")} data-testid="desk" data-look="instrument">
      <div
        className="ins-dial"
        ref={dialRef}
        style={{ ["--ins-s" as string]: scale } as CSSProperties}
      >
        <Dial
          groups={groups}
          group={Math.min(group, groups.length - 1)}
          selected={currentKey}
          onGroup={pickGroup}
          onItem={(it) => open(it.panel)}
        />
      </div>

      <section className="ins-ember" aria-label={aiName}>
        <div className="ins-ember-head">
          <img src="/avatars/ember.webp" alt="" className={cx(working && "working")} />
          <div>
            <b>{aiName}</b>
            <small>
              <i />
              {working ? "Working on it" : `Watching over ${ws.services.length} systems`}
            </small>
          </div>
        </div>
        <form
          className="ins-ask"
          onSubmit={(e) => {
            e.preventDefault();
            const text = ask.trim();
            if (!text) return cave.setExpanded(true);
            cave.ask(text, { typed: true });
            setAsk("");
          }}
        >
          <input
            value={ask}
            onChange={(e) => setAsk(e.target.value)}
            placeholder={`Ask ${aiName} anything…`}
            aria-label={`Ask ${aiName}`}
          />
          <button type="submit" aria-label="Send">
            ↑
          </button>
        </form>
        <button type="button" className="ins-convo" onClick={() => cave.setExpanded(true)}>
          Open the conversation
        </button>
      </section>

      <section className="ins-side">
        {full && g && (
          <div className="ins-apptabs" role="tablist">
            <h1>{g.name}</h1>
            {g.items.map((it) => (
              <button
                key={keyOf(it.panel)}
                role="tab"
                aria-selected={keyOf(it.panel) === currentKey}
                onClick={() => open(it.panel)}
              >
                <span className="lg">
                  <Logo item={it} className="h-[17px] w-[17px]" />
                </span>
                {it.name}
                {it.panel.kind === "service" && <i className={it.tone} />}
              </button>
            ))}
          </div>
        )}
        {current ? (
          <div className="ins-panel" key={currentKey}>
            {renderBody(current, {
              compact: !full,
              controls: (
                <button
                  type="button"
                  className="ins-expand"
                  onClick={() => setFull((f) => !f)}
                  aria-label={full ? "Shrink" : "Expand"}
                  title={full ? "Shrink (Esc)" : "Expand"}
                >
                  {full ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
                </button>
              ),
            })}
          </div>
        ) : (
          <div className="ins-empty">
            <p>Pick a system on the dial.</p>
          </div>
        )}
      </section>

      {cave.expanded && (
        <div className="ins-drawer" role="dialog" aria-label={`${aiName}, the conversation`}>
          <button
            type="button"
            className="ins-drawer-close"
            onClick={() => cave.setExpanded(false)}
          >
            Close · Esc
          </button>
          {chat}
        </div>
      )}
    </div>
  );
}
