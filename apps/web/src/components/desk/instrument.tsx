import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router";
import {
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Minimize2,
  Palette,
  Settings2,
  X,
} from "lucide-react";
import { openAppearance } from "../settings/AppearanceDrawer";
import type { Service, ServiceCategory, Workspace } from "@dragon-control/core";
import { cx, Monogram } from "../ui";
import { useCave } from "../shell/cave-context";
import { ToolImage } from "../panels/ToolImage";
import { deskSearch, keyOf, TOOL_PANELS, type Panel } from "./layout";
import { SettingsPage } from "../../pages/Settings";
import { useTouring } from "../../data/show";
import "./instrument.css";

/**
 * The Instrument: the Lair as a watch dial. Each bezel segment is a group of systems;
 * picking one shows its systems on the dial's face, and picking a system shows its own Hearth
 * panel on the right, the same panel every other look shows (every tab and action as is).
 * Expand gives that panel the screen and moves the dial to the corner. The inner bezel holds
 * Ember's own panels (the Crucible, Curator, Storage, To-do and the rest) and Settings.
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
  return out;
}

/** The inner bezel: Ember's panels, then Settings (which is the Settings page, in the panel). */
const SETTINGS = "settings";
/** Themes and layout: opens the Appearance panel over the Bezel (12-06, the owner). */
const APPEARANCE = "appearance";
const EMBER_ITEMS: Item[] = (Object.keys(TOOL_PANELS) as (keyof typeof TOOL_PANELS)[]).map(
  (id) => ({ panel: { kind: "tool" as const, id }, name: TOOL_PANELS[id] }),
);
const INNER: { key: string; name: string; item?: Item }[] = [
  ...EMBER_ITEMS.map((it) => ({ key: keyOf(it.panel), name: it.name, item: it })),
  { key: APPEARANCE, name: "Themes and layout" },
  { key: SETTINGS, name: "Settings" },
];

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
/** The inner bezel's radius, and where the outer segments' names are engraved. */
const IR = 236;
const LR = 276;
const pt = (a: number, r: number): [number, number] => [
  C + r * Math.sin((a * Math.PI) / 180),
  C - r * Math.cos((a * Math.PI) / 180),
];

function Dial({
  groups,
  group,
  selected,
  inner,
  openKeys,
  onGroup,
  onItem,
  onInner,
}: {
  groups: Group[];
  group: number;
  selected?: string;
  /** Every panel open in the side panel's tabs: ringed on the bezel. */
  openKeys: Set<string>;
  /** The chosen inner-bezel entry (a tool panel's key, or "settings"). */
  inner?: string;
  onGroup: (i: number) => void;
  onItem: (it: Item) => void;
  onInner: (key: string) => void;
}) {
  const n = groups.length;
  const ticks = useMemo(
    () =>
      Array.from({ length: 120 }, (_, i) => {
        const a = i * 3;
        const long = i % 10 === 0;
        const [x1, y1] = pt(a, R + 36);
        const [x2, y2] = pt(a, R + (long ? 50 : 42));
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
          // The name is engraved along the ring, upright on the lower half too.
          const mid = (a0 + a1) / 2;
          const flip = mid > 90 && mid < 270;
          const [lx0, ly0] = pt(flip ? a1 : a0, LR);
          const [lx1, ly1] = pt(flip ? a0 : a1, LR);
          const label = `M${lx0} ${ly0} A${LR} ${LR} 0 0 ${flip ? 0 : 1} ${lx1} ${ly1}`;
          const labelId = `ins-l-${i}`;
          // Larger jewels (12-06, the owner): about 9.6 degrees apart on the ring.
          const shown = gr.items.slice(0, Math.max(1, Math.floor((a1 - a0 - 4) / 9.6)));
          const step = Math.min(9.6, (a1 - a0 - 4) / Math.max(1, shown.length));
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
              <path className="edge" d={arc(R - 28)} />
              <path className="edge" d={arc(R + 28)} />
              {shown.map((it, k) => {
                const [jx, jy] = pt(start + k * step, R);
                return (
                  <g
                    key={keyOf(it.panel)}
                    className={cx("jewel", it.tone, openKeys.has(keyOf(it.panel)) && "open")}
                    // Each jewel is its app: its name on hover, and a click opens it.
                    onClick={(ev) => {
                      ev.stopPropagation();
                      onItem(it);
                    }}
                  >
                    <title>{it.name}</title>
                    <circle cx={jx} cy={jy} r={23} />
                    <foreignObject x={jx - 15} y={jy - 15} width={30} height={30}>
                      <Logo item={it} className="h-[30px] w-[30px]" />
                    </foreignObject>
                  </g>
                );
              })}
              <path id={labelId} d={label} fill="none" />
              <text dominantBaseline="middle">
                <textPath href={`#${labelId}`} startOffset="50%" textAnchor="middle">
                  {gr.name.toUpperCase()}
                </textPath>
              </text>
            </g>
          );
        })}
        <g className="inner" role="tablist" aria-label="Ember and Settings">
          <circle className="iring" cx={C} cy={C} r={IR} />
          <circle className="iedge" cx={C} cy={C} r={IR - 17} />
          <circle className="iedge" cx={C} cy={C} r={IR + 17} />
          <text className="iname" x={C} y={C - IR} dominantBaseline="middle" textAnchor="middle">
            EMBER
          </text>
          {INNER.map((e, k) => {
            const [jx, jy] = pt(((k + 1) * 360) / (INNER.length + 1), IR);
            const on = inner === e.key;
            return (
              <g
                key={e.key}
                className={cx(
                  "ijewel",
                  on && "on",
                  (e.key === SETTINGS || e.key === APPEARANCE) && "gear",
                  e.item && openKeys.has(keyOf(e.item.panel)) && "open",
                )}
                role="tab"
                aria-selected={on}
                aria-label={e.name}
                tabIndex={0}
                onClick={() => onInner(e.key)}
                onKeyDown={(ev) => {
                  if (ev.key === "Enter" || ev.key === " ") {
                    ev.preventDefault();
                    onInner(e.key);
                  }
                }}
              >
                <title>{e.name}</title>
                <circle cx={jx} cy={jy} r={18} />
                <foreignObject x={jx - 13} y={jy - 13} width={26} height={26}>
                  {e.item ? (
                    <Logo item={e.item} className="h-[26px] w-[26px] rounded-full" />
                  ) : e.key === APPEARANCE ? (
                    <Palette className="h-[26px] w-[26px] p-0.5 text-gold" strokeWidth={1.4} />
                  ) : (
                    <Settings2 className="h-[26px] w-[26px] p-0.5 text-gold" strokeWidth={1.4} />
                  )}
                </foreignObject>
              </g>
            );
          })}
        </g>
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
                className={cx(
                  "ins-app",
                  selected === keyOf(it.panel) && "sel",
                  openKeys.has(keyOf(it.panel)) && "open",
                )}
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
  // Settings is shown in the panel's place (it is a page, not a desk panel).
  const [settings, setSettings] = useState(false);
  // The dial is drawn at 720 and scaled to whatever room its cell has.
  const dialRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.8);
  useEffect(() => {
    const el = dialRef.current;
    if (!el) return;
    const fit = () => setScale(Math.min(el.clientWidth, el.clientHeight, 1040) / 760);
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Ember in the side panel (its tab), instead of an app.
  const [emberTab, setEmberTab] = useState(panels.length === 0);
  const openKeys = useMemo(() => new Set(panels.map(keyOf)), [panels]);
  // When something else brings a panel forward (Ember's "Open beside this", Show & Tell, search),
  // its tab is shown, so you see what was opened.
  const touring = useTouring();
  // The panel a walkthrough brought forward (only that one takes the dial's place).
  const [tourKey, setTourKey] = useState<string>();
  const [lastFocus, setLastFocus] = useState(focus);
  if (lastFocus !== focus) {
    setLastFocus(focus);
    if (touring && focus) setTourKey(focus);
    if (focus) {
      setEmberTab(false);
      setSettings(false);
    }
  }
  // Anything that opens Ember's conversation (sending a message here, the search box, Ember's
  // own buttons) shows the Ember tab instead of a second chat over the page (12-06, the owner).
  const [lastExpanded, setLastExpanded] = useState(cave.expanded);
  if (lastExpanded !== cave.expanded) {
    setLastExpanded(cave.expanded);
    if (cave.expanded) {
      setSettings(false);
      setEmberTab(true);
    }
  }
  const { expanded: caveExpanded, setExpanded: setCaveExpanded } = cave;
  useEffect(() => {
    if (caveExpanded) setCaveExpanded(false);
  }, [caveExpanded, setCaveExpanded]);
  /** Opens a panel beside the others (each gets a tab), or brings an open one forward. */
  const open = (p: Panel) => {
    setSettings(false);
    setEmberTab(false);
    const key = keyOf(p);
    const next = panels.some((x) => keyOf(x) === key) ? panels : [...panels, p];
    navigate({ search: deskSearch(params, next, key) });
  };
  const closePanel = (key: string) => {
    const i = panels.findIndex((x) => keyOf(x) === key);
    const rest = panels.filter((x) => keyOf(x) !== key);
    const showing = !settings && !emberTab && key === currentKey;
    const nextFocus = showing ? (rest[Math.min(i, rest.length - 1)] ?? undefined) : current;
    if (!nextFocus) setEmberTab(true);
    navigate({ search: deskSearch(params, rest, nextFocus ? keyOf(nextFocus) : undefined) });
  };
  // Show & Tell (12-07, the owner: "for bezel it needs to work differently"): while Ember walks
  // you through something, what she shows takes the dial's place and her chat stays on the right,
  // so you see both. When the walkthrough ends the dial comes back and her answer stays in view.
  const staged =
    touring && !settings && tourKey ? panels.find((p) => keyOf(p) === tourKey) : undefined;
  const [wasTouring, setWasTouring] = useState(touring);
  if (wasTouring !== touring) {
    setWasTouring(touring);
    if (!touring) {
      setTourKey(undefined);
      setEmberTab(true);
    }
  }
  // The tabs above the side panel: Ember, every open panel, and Settings while it is open.
  const tabs = ["ember", ...panels.map(keyOf), ...(settings ? [SETTINGS] : [])];
  const activeTab = settings ? SETTINGS : staged || emberTab || !current ? "ember" : currentKey!;
  const showTab = (key: string) => {
    if (key === "ember") {
      setSettings(false);
      setEmberTab(true);
    } else if (key === SETTINGS) {
      setSettings(true);
    } else {
      const p = panels.find((x) => keyOf(x) === key);
      if (p) open(p);
    }
  };
  /** The arrows go round the tabs, like a phone's panels. */
  const step = (d: number) => {
    const i = tabs.indexOf(activeTab);
    showTab(tabs[(i + d + tabs.length) % tabs.length]!);
  };
  const pickInner = (key: string) => {
    if (key === APPEARANCE) return openAppearance();
    if (key === SETTINGS) return setSettings(true);
    const e = INNER.find((x) => x.key === key);
    if (e?.item) open(e.item.panel);
  };
  const innerKey = settings ? SETTINGS : current?.kind === "tool" ? currentKey : undefined;
  const nameOf = (key: string) => {
    if (key === "ember") return aiName;
    if (key === SETTINGS) return "Settings";
    for (const gr of groups) {
      const it = gr.items.find((x) => keyOf(x.panel) === key);
      if (it) return it.name;
    }
    return INNER.find((x) => x.key === key)?.name ?? key;
  };
  const itemOf = (key: string): Item | undefined => {
    for (const gr of groups) {
      const it = gr.items.find((x) => keyOf(x.panel) === key);
      if (it) return it;
    }
    return INNER.find((x) => x.key === key)?.item;
  };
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
          selected={settings || emberTab ? undefined : currentKey}
          inner={emberTab ? undefined : innerKey}
          openKeys={openKeys}
          onGroup={pickGroup}
          onItem={(it) => open(it.panel)}
          onInner={pickInner}
        />
      </div>

      {staged && (
        <div
          className="ins-stage"
          key={keyOf(staged)}
          data-testid="desk-panel"
          data-panel={keyOf(staged)}
          aria-label={nameOf(keyOf(staged))}
        >
          {renderBody(staged, {})}
        </div>
      )}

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
            if (!text) return showTab("ember");
            showTab("ember");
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
        <button type="button" className="ins-convo" onClick={() => showTab("ember")}>
          Open the conversation
        </button>
      </section>

      <section className="ins-side">
        <div className="ins-tabs" role="tablist" aria-label="Open panels">
          <button
            type="button"
            className="ins-tabstep"
            onClick={() => step(-1)}
            aria-label="Previous panel"
            disabled={tabs.length < 2}
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <div className="ins-tabrow">
            {tabs.map((key) => {
              const it = itemOf(key);
              return (
                <div
                  key={key}
                  className={cx("ins-tab", key === activeTab && "on")}
                  role="tab"
                  aria-selected={key === activeTab}
                >
                  <button type="button" onClick={() => showTab(key)} title={nameOf(key)}>
                    <span className="lg">
                      {key === "ember" ? (
                        <img src="/avatars/ember.webp" alt="" />
                      ) : key === SETTINGS ? (
                        <Settings2 className="h-[15px] w-[15px]" strokeWidth={1.5} />
                      ) : it ? (
                        <Logo item={it} className="h-[16px] w-[16px] rounded-full" />
                      ) : null}
                    </span>
                    <span className="nm">{nameOf(key)}</span>
                  </button>
                  {key !== "ember" && (
                    <button
                      type="button"
                      className="x"
                      onClick={() => (key === SETTINGS ? setSettings(false) : closePanel(key))}
                      aria-label={`Close ${nameOf(key)}`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          <button
            type="button"
            className="ins-tabstep"
            onClick={() => step(1)}
            aria-label="Next panel"
            disabled={tabs.length < 2}
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
        {full && innerKey && (
          <div className="ins-apptabs" role="tablist">
            <h1>Ember</h1>
            {INNER.map((e) => (
              <button
                key={e.key}
                role="tab"
                aria-selected={e.key === innerKey}
                onClick={() => pickInner(e.key)}
              >
                <span className="lg">
                  {e.item ? (
                    <Logo item={e.item} className="h-[17px] w-[17px] rounded-full" />
                  ) : (
                    <Settings2 className="h-[17px] w-[17px]" strokeWidth={1.4} />
                  )}
                </span>
                {e.name}
              </button>
            ))}
          </div>
        )}
        {full && !innerKey && g && (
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
        {activeTab === "ember" && !settings ? (
          <div className="ins-panel ins-chat" key="ember">
            {chat}
          </div>
        ) : settings ? (
          <div className="ins-panel ins-settings" key="settings">
            <div className="ins-settings-bar">
              <button
                type="button"
                className="ins-expand"
                onClick={() => setFull((f) => !f)}
                aria-label={full ? "Shrink" : "Expand"}
                title={full ? "Shrink (Esc)" : "Expand"}
              >
                {full ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
              </button>
              <button
                type="button"
                className="ins-expand"
                onClick={() => setSettings(false)}
                aria-label="Close Settings"
                title="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="ins-settings-body">
              <SettingsPage />
            </div>
          </div>
        ) : current ? (
          // Named like every layout's panels, so Show & Tell finds it on screen (12-07: in Bezel
          // the tour opened a panel and then reported it was not showing).
          <div
            className="ins-panel"
            key={currentKey}
            data-testid="desk-panel"
            data-panel={currentKey}
          >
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
    </div>
  );
}
