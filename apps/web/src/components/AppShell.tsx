import { NEEDS_YOU_HREF } from "../lib/attention";
import { PhoneDock } from "./desk/PhoneDock";
import { TouchPicker } from "./shell/TouchPicker";
import { useEffect, useRef } from "react";
import { loadAddons } from "../lib/addons";
import { Link, Navigate, NavLink, Outlet, useLocation, useSearchParams } from "react-router";
import { Ellipsis, X } from "lucide-react";
import { useWorkspace } from "../data/api";
import { applyTheme, DEFAULT_THEME } from "../lib/theme";
import { isPhoneDevice } from "../lib/media";
import { cx, StatusDot, BrandMark } from "./ui";
import { mobilePrimaryNav, moreNav } from "./nav";
import { Sidebar } from "./shell/Sidebar";
import { TopBar, useOverall } from "./shell/TopBar";
import { ConnectionNotice } from "./ConnectionNotice";
import { CommandApprovalPrompt } from "./CommandApprovalPrompt";
import { RootApprovalPrompt } from "./RootApprovalPrompt";
import { AdminRightsStepPrompt } from "./admin/AdminRightsAsk";
import { PageHelp } from "./help/FeatureHelp";
import { CaveProvider, useCave } from "./shell/cave-context";
import { AddonSlot } from "./AddonSlot";
import "./show/cursor.css";
import { CaveOverlay } from "./cave/CavePanel";
import { PhoneLairButton, useOpenEmberChat } from "./shell/LairButton";
import { ApprovalDock } from "./jobs/ApprovalDock";
import { PlanNotices } from "./shell/PlanNotices";
import { MiniPlayer } from "./home/MiniPlayer";
import { UpdateNotice } from "./shell/UpdateNotice";
import { PhoneAppUpdate } from "./shell/PhoneAppUpdate";
import { PhoneDecision } from "./shell/PhoneDecision";
import { OpenInApp } from "./shell/OpenInApp";
import { PremiumSetup } from "./shell/PremiumSetup";
import { BuildFinished } from "./plan/BuildFinished";
import { useLabLook } from "./desk/labLooks";
import { AppearanceDrawer } from "./settings/AppearanceDrawer";
import { InstrumentNav } from "./shell/InstrumentNav";
import { useViewingPcName } from "../lib/viewingPc";
import { useLayoutKeeper } from "../lib/layoutKeeper";
import { SCREEN_ID, ScreenCapture } from "./shell/ScreenCapture";

function MobileTopBar() {
  const overall = useOverall();
  return (
    // While a phone's chat fills the screen it steps aside (11-18, the owner: "the chat doesn't
    // need all that header"); what needs you and the Lair are in the chat's menu then.
    <header
      className="sticky top-0 z-20 border-b border-gold/15 bg-bg/90 backdrop-blur-md md:hidden"
      data-phone-collapse=""
      data-testid="phone-header"
    >
      {/* A named container: on a narrow header (small phone, or the phone's large text setting)
          the word "hearth" and then the Lair's word step aside, so nothing is cut off at the edge
          (owner 12-31: "the lair button is cut off"). */}
      <div className="@container/phonebar flex h-16 items-center justify-between gap-2 px-4">
        <Link to="/" className="flex shrink-0 items-center gap-2.5" aria-label="Hearth home">
          <BrandMark className="h-9 w-9" />
          <span className="hidden text-[1.3rem] font-semibold tracking-[-0.01em] text-ink lowercase @[25rem]/phonebar:inline">
            hearth
          </span>
        </Link>
        <div className="flex min-w-0 items-center gap-1.5">
          <ScreenCapture />
          <PageHelp compact />
          {overall && (
            <Link
              to={overall.needYou ? NEEDS_YOU_HREF : "/incidents"}
              // One short word or a number, never a sentence: a phone header has no room for one
              // (owner 12-27: "2 things need you" wrapped onto three lines over the buttons).
              aria-label={overall.tone === "ok" ? "All systems online" : overall.label}
              title={overall.tone === "ok" ? "All systems online" : overall.label}
              className="flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-2 text-[0.8rem] text-faint"
              data-testid="overall-status-phone"
            >
              <StatusDot health={overall.tone === "ok" ? "healthy" : "attention"} />
              {overall.tone === "ok"
                ? "Online"
                : overall.down
                  ? `${overall.down} down`
                  : overall.needYou
                    ? String(overall.needYou)
                    : "Busy"}
            </Link>
          )}
          <PhoneLairButton squeeze />
        </div>
      </div>
      <PhoneAppUpdate />
      {overall?.sample && (
        <Link
          to="/settings"
          className="flex min-h-9 items-center justify-center gap-2 border-t border-line text-[0.72rem] tracking-[0.14em] text-gold uppercase"
        >
          Sample data{" "}
          <span className="text-faint normal-case tracking-normal">· not your systems</span>
        </Link>
      )}
    </header>
  );
}

/** One tab of the phone's bar: six fit a small phone (360 wide) with their words on one line, even with the phone's large text setting (the words stop growing at 11px, 12-31). */
const TAB =
  "relative flex min-h-16 min-w-0 flex-1 flex-col items-center justify-center gap-1 px-0.5 text-[clamp(9px,0.66rem,11px)] leading-none tracking-wide whitespace-nowrap";

function MobileTabBar() {
  const overall = useOverall();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const location = useLocation();
  const moreActive = moreNav.some((n) => location.pathname.startsWith(n.to));
  const openChat = useOpenEmberChat();
  // Ask is Ember's chat in the Lair (11-18); Home is everything else at the root.
  const here = new URLSearchParams(location.search);
  const asking =
    (location.pathname === "/" && here.get("view") === "chat") ||
    location.pathname === "/ask" ||
    location.pathname.startsWith("/ask/");
  const approving = location.pathname === "/" && location.hash === "#needs-you";
  const waiting = overall?.needYou ?? 0;

  useEffect(() => {
    dialogRef.current?.close();
  }, [location.pathname, location.search]);

  return (
    <>
      <nav
        aria-label="Primary"
        data-testid="tab-bar"
        className="safe-bottom fixed inset-x-0 bottom-0 z-30 border-t border-gold/15 bg-bg/95 backdrop-blur-md md:hidden"
      >
        <div className="mx-auto flex max-w-lg">
          {mobilePrimaryNav.map((item) => {
            const Icon = item.icon;
            if (item.to === NEEDS_YOU_HREF)
              return (
                <Link
                  key={item.to}
                  to={NEEDS_YOU_HREF}
                  aria-current={approving ? "page" : undefined}
                  aria-label={waiting ? `Approvals, ${waiting} waiting for you` : "Approvals"}
                  data-testid="tab-approvals"
                  className={cx(TAB, approving ? "text-gold" : "text-faint")}
                >
                  <span className="relative">
                    <Icon strokeWidth={1.25} className="h-[22px] w-[22px]" />
                    {waiting > 0 && (
                      <span
                        // The number pops when it changes, so a new one is noticed.
                        key={waiting}
                        className="ar-pop absolute -top-1.5 -right-2.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-amber px-1 text-[0.64rem] font-semibold text-bg tabular-nums"
                        aria-hidden
                        data-testid="tab-approvals-count"
                      >
                        {waiting > 99 ? "99+" : waiting}
                      </span>
                    )}
                  </span>
                  {item.label}
                </Link>
              );
            if (item.to === "/ask")
              return (
                <button
                  key={item.to}
                  type="button"
                  onClick={openChat}
                  aria-current={asking ? "page" : undefined}
                  data-testid="tab-ask"
                  className={cx(TAB, asking ? "text-gold" : "text-faint")}
                >
                  <Icon strokeWidth={1.25} className="h-[22px] w-[22px]" />
                  {item.label}
                </button>
              );
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === "/"}
                className={({ isActive }) =>
                  cx(
                    TAB,
                    isActive && !(item.to === "/" && (asking || approving))
                      ? "text-gold"
                      : "text-faint",
                  )
                }
              >
                <Icon strokeWidth={1.25} className="h-[22px] w-[22px]" />
                {item.label}
              </NavLink>
            );
          })}
          <button
            type="button"
            onClick={() => dialogRef.current?.showModal()}
            className={cx(TAB, moreActive ? "text-gold" : "text-faint")}
          >
            <Ellipsis strokeWidth={1.25} className="h-[22px] w-[22px]" />
            More
          </button>
        </div>
      </nav>

      <dialog
        ref={dialogRef}
        aria-label="More"
        className="safe-bottom fixed inset-x-0 top-auto bottom-0 m-0 max-h-[80dvh] w-full max-w-none rounded-t-2xl border-t border-gold/30 bg-panel p-0 text-ink backdrop:bg-black/70 md:hidden"
        onClick={(e) => {
          if (e.target === dialogRef.current) dialogRef.current.close();
        }}
      >
        <div className="flex items-center justify-between px-6 pt-5 pb-2">
          <p className="eyebrow">More</p>
          <button
            type="button"
            aria-label="Close"
            onClick={() => dialogRef.current?.close()}
            className="flex h-11 w-11 items-center justify-center text-muted"
          >
            <X strokeWidth={1.25} className="h-5 w-5" />
          </button>
        </div>
        <ul className="grid grid-cols-2 px-3 pb-6">
          {moreNav.map((item) => {
            const Icon = item.icon;
            return (
              <li key={item.to}>
                <NavLink
                  to={item.to}
                  // Every tap closes the sheet. The sheet otherwise closed only when the address
                  // changed, so tapping the page you were already on (it shows gold) did nothing
                  // and the sheet stayed open (owner 12-31). On that page, back to its top.
                  onClick={() => {
                    dialogRef.current?.close();
                    if (location.pathname === item.to && !location.search) window.scrollTo(0, 0);
                  }}
                  className={({ isActive }) =>
                    cx(
                      "flex min-h-14 items-center gap-3 rounded-lg px-3 text-[0.92rem]",
                      isActive ? "text-gold" : "text-ink",
                    )
                  }
                >
                  <Icon strokeWidth={1.25} className="h-5 w-5 text-gold/80" />
                  {item.label}
                </NavLink>
              </li>
            );
          })}
        </ul>
      </dialog>
    </>
  );
}

function Shell() {
  const { pathname, hash } = useLocation();
  const [params] = useSearchParams();
  const cave = useCave();
  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (hash) return;
    // Desktop scrolls inside the content area; phones scroll the page.
    window.scrollTo(0, 0);
    mainRef.current?.scrollTo(0, 0);
  }, [pathname, hash]);

  const hubName = useWorkspace().data?.instanceName;
  // A linked PC's window names that PC; your main PC's window names your Hearth.
  const instanceName = useViewingPcName() ?? hubName;
  useEffect(() => {
    document.title =
      instanceName && instanceName !== "Home" ? `${instanceName} · Hearth` : "Hearth";
  }, [instanceName]);

  // The command center uses the full width; other pages keep a readable column.
  const commandCenter = pathname === "/";
  const askPage = pathname === "/ask" || pathname.startsWith("/ask/");
  const split =
    commandCenter && (params.has("project") || params.has("service") || params.has("panels"));
  // The Bezel look puts the sidebar's places in the top band instead.
  const instrument = useLabLook() === "instrument";

  return (
    // Desktop: the app fits the window (sidebar and top bar stay, the content area scrolls,
    // the desk fills exactly what is left). Phones keep natural page scrolling.
    <div
      id={SCREEN_ID}
      className="cc-backdrop flex min-h-screen md:h-dvh md:min-h-0 md:overflow-hidden"
    >
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:bg-panel focus:px-4 focus:py-2"
      >
        Skip to content
      </a>
      {!instrument && <Sidebar />}
      <div className="flex min-w-0 flex-1 flex-col md:min-h-0">
        <ConnectionNotice />
        <RootApprovalPrompt />
        <AdminRightsStepPrompt />
        <CommandApprovalPrompt />
        <TopBar lead={instrument ? <InstrumentNav /> : undefined} />
        <MobileTopBar />
        <PhoneDock />
        <main
          id="main"
          ref={mainRef}
          className={cx(
            "w-full flex-1 md:min-h-0 md:overflow-y-auto",
            // Full Ember (12-06, the owner): only the conversation scrolls, never the page.
            (split || askPage) && "md:overflow-hidden",
          )}
        >
          <div
            key={commandCenter ? "/" : pathname}
            className={cx(
              commandCenter ? "fade-in-flat" : "fade-in",
              commandCenter
                ? "h-full px-4 pt-5 pb-28 sm:px-6 md:pb-5 lg:px-7 lg:pt-6"
                : askPage
                  ? "mx-auto w-full max-w-[1080px] px-5 pt-10 pb-32 sm:px-10 md:h-full md:pt-6 md:pb-4 lg:px-14"
                  : "mx-auto w-full max-w-[1080px] px-5 pt-10 pb-32 sm:px-10 md:pb-20 lg:px-14 lg:pt-12",
            )}
          >
            <Outlet />
          </div>
        </main>
      </div>
      <MobileTabBar />
      {/* Drop-downs on a touch screen open Hearth's own picker, not the phone's (11-15). */}
      <TouchPicker />
      {/* Show & Tell (Premium package): points at what Ember is looking at, when on. */}
      <AddonSlot name="app.presenter" fallback={null} />
      {/* Beside a workspace the chat is docked, so it is not also floated over it. */}
      {cave.expanded && !split && pathname !== "/ask" && !pathname.startsWith("/ask/") && (
        <CaveOverlay />
      )}
      <AppearanceDrawer />
    </div>
  );
}

/**
 * Your theme (Settings > Themes), the same on every device you sign in from; a phone uses the
 * phones' own look when you set one (11-16).
 */
export function useSavedTheme() {
  const ws = useWorkspace();
  const theme = ws.data
    ? ((isPhoneDevice() ? ws.data.phoneTheme : undefined) ?? ws.data.theme ?? DEFAULT_THEME)
    : undefined;
  useEffect(() => {
    if (theme) applyTheme(theme);
  }, [theme]);
}

export function AppShell() {
  useSavedTheme();
  const ws = useWorkspace();
  // This browser's layout, kept on this Hearth so another Hearth can copy it.
  useLayoutKeeper(Boolean(ws.data) && !ws.data?.onboardingNeeded);
  // Add-ons' screens (the Premium package), once signed in; none installed is normal.
  useEffect(() => {
    if (ws.data) void loadAddons();
  }, [ws.data]);
  // A newly claimed installation starts with the welcome; it never appears for an owner who has
  // finished or skipped it, or who had already set things up (the server decides).
  if (ws.data?.onboardingNeeded) return <Navigate to="/welcome" replace />;
  return (
    <CaveProvider>
      <Shell />
      <PlanNotices />
      <MiniPlayer />
      <ApprovalDock />
      <UpdateNotice />
      <PhoneDecision />
      <OpenInApp />
      <BuildFinished />
      <PremiumSetup />
    </CaveProvider>
  );
}
