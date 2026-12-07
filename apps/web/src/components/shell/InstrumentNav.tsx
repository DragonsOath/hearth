import { useEffect, useRef, useState } from "react";
import { Link, NavLink, useLocation } from "react-router";
import { ChevronDown } from "lucide-react";
import { cx } from "../ui";
import { moreNav } from "../nav";
import { OwnerAvatar } from "./OwnerAvatar";
import { LayoutChoices } from "../desk/labLooks";
import { openAppearance } from "../settings/AppearanceDrawer";

/**
 * The Instrument look's navigation (UI lab): the sidebar's places as one line across the top,
 * the rest behind More. Every page the sidebar reaches is here.
 */
const PRIMARY = [
  { to: "/projects", label: "Projects" },
  { to: "/todo", label: "To-do" },
  { to: "/releases", label: "Releases" },
  { to: "/services", label: "Systems" },
];
const PRIMARY_TO = new Set(PRIMARY.map((p) => p.to));
const MORE = moreNav.filter((n) => !PRIMARY_TO.has(n.to));

export function InstrumentNav() {
  const [open, setOpen] = useState(false);
  const [layouts, setLayouts] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const { pathname } = useLocation();
  const [at, setAt] = useState(pathname);
  if (at !== pathname) {
    setAt(pathname);
    setOpen(false);
  }
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("mousedown", away);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);
  const inMore = MORE.some((n) => pathname.startsWith(n.to));
  return (
    <nav className="ins-nav" aria-label="Hearth">
      <Link to="/" className="ins-mark">
        HEARTH
      </Link>
      {PRIMARY.map((p) => (
        <NavLink key={p.to} to={p.to} className="ins-navlink">
          {p.label}
        </NavLink>
      ))}
      <div className="relative" ref={ref}>
        <button
          type="button"
          className={cx("ins-navlink", inMore && "active")}
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          More <ChevronDown className="ml-1 inline h-3 w-3" />
        </button>
        {open && (
          <div className="ins-more" role="menu">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                openAppearance();
              }}
              className="ins-moreitem w-full"
            >
              Themes and layout
            </button>
            <button
              type="button"
              aria-expanded={layouts}
              onClick={() => setLayouts((v) => !v)}
              className="ins-moreitem w-full"
            >
              Layout
              <ChevronDown
                className={cx("ml-auto h-3.5 w-3.5 transition-transform", layouts && "rotate-180")}
              />
            </button>
            {layouts && <LayoutChoices className="pl-4" />}
            {MORE.map((n) => (
              <NavLink key={n.to} to={n.to} role="menuitem" className="ins-moreitem">
                <n.icon strokeWidth={1.4} className="h-4 w-4" />
                {n.label}
              </NavLink>
            ))}
            <Link to="/settings#security" role="menuitem" className="ins-moreitem">
              <OwnerAvatar className="h-4 w-4 text-[0.5rem]" />
              Your account
            </Link>
          </div>
        )}
      </div>
    </nav>
  );
}
