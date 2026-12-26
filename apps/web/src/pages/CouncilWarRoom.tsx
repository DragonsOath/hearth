import { useEffect, type ReactNode } from "react";
import { Navigate, useNavigate, useParams } from "react-router";
import { House, Swords, UsersRound } from "lucide-react";
import { useSavedTheme } from "../components/AppShell";
import { councilHref } from "../components/council/links";
import { cx } from "../components/ui";
import { usePhone } from "../lib/media";
import { CouncilPage, CouncilRoomPage } from "./Council";
import "@fontsource/rajdhani/500.css";
import "@fontsource/rajdhani/600.css";
import "@fontsource/rajdhani/700.css";
import "../components/ember/ember-room.css";
import "../components/ember/ember-room.extra.css";

/**
 * The Council inside the War Room (12-24, the owner expected it there, with the War Room's look).
 * On a tablet or computer, /war-room/council and /war-room/council/:id show the Council in the War
 * Room's frame: its dark room, its top bar (Home, back to the War Room, the EMBER mark), and the
 * room across the page, one round at a time. A Council is not a view of one War Room project, so it is not one
 * of the War Room's project tabs; the War Room's Open menu lists Councils and opens them here.
 *
 * On a phone the War Room's page is for a tablet or computer, so these addresses go to the app's
 * own Council pages (/council), which are made for a phone. And the other way round: /council on a
 * tablet or computer comes here (main.tsx), so old links keep working.
 */
export function CouncilWarRoomPage({ room = false }: { room?: boolean }) {
  useSavedTheme();
  const phone = usePhone();
  const { id = "" } = useParams();
  const navigate = useNavigate();
  useEffect(() => {
    if (!room) document.title = "Council · War Room · Hearth";
  }, [room]);
  if (phone) return <Navigate to={councilHref(room ? id : undefined, true)} replace />;
  return (
    <WarRoomFrame room={room} onHome={() => navigate("/")} onWarRoom={() => navigate("/war-room")}>
      {room ? <CouncilRoomPage /> : <CouncilPage />}
    </WarRoomFrame>
  );
}

function WarRoomFrame({
  children,
  room,
  onHome,
  onWarRoom,
}: {
  children: ReactNode;
  /** A Council's room: wide enough for four agents' cards side by side. The list stays narrow. */
  room: boolean;
  onHome: () => void;
  onWarRoom: () => void;
}) {
  return (
    <div className="ember-shell council-war" data-testid="council-war-room">
      <div className="er flex min-h-0 flex-1 flex-col">
        <header className="top">
          <div className="top-left">
            <div className="hearth-nav">
              <button
                type="button"
                className="btn small nav-btn tb tb-home"
                aria-label="Back to Hearth"
                title="Home"
                onClick={onHome}
              >
                <House strokeWidth={1.8} aria-hidden />
                <span>Home</span>
              </button>
              <button
                type="button"
                className="btn small nav-btn tb"
                aria-label="Back to the War Room"
                title="The War Room: your projects"
                onClick={onWarRoom}
                data-testid="council-to-war-room"
              >
                <Swords strokeWidth={1.8} aria-hidden />
                <span>War Room</span>
              </button>
            </div>
            <div className="brand">
              EMBER
              <span className="sub">
                <UsersRound aria-hidden strokeWidth={1.8} className="council-war-icon" /> war room ·
                council
              </span>
            </div>
          </div>
        </header>
        {/* The room's own words stay in Hearth's reading type; the frame is the War Room's. */}
        <main id="council-main" className="council-war-main min-h-0 flex-1 overflow-y-auto">
          <div
            className={cx(
              "mx-auto w-full px-4 pt-4 pb-6 font-sans text-[16px] sm:px-6",
              room ? "max-w-[88rem]" : "max-w-5xl",
            )}
          >
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}

/** /council and /council/:id inside the app: the phone's Council, or the War Room's elsewhere. */
export function CouncilAppRoute({ room = false }: { room?: boolean }) {
  const phone = usePhone();
  const { id = "" } = useParams();
  if (!phone) return <Navigate to={councilHref(room ? id : undefined, false)} replace />;
  return room ? <CouncilRoomPage /> : <CouncilPage />;
}
