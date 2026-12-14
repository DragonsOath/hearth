import { Film } from "lucide-react";
import {
  premiereProfile,
  type PremiereDetails,
  type PremierePerson,
  type PremiereProfile,
} from "@dragon-control/core";
import { cx } from "../ui";

/**
 * The poster, drawn live as the details change. The still is the picture, untouched (faces are
 * never made up); around it go the title, the date, a tagline and the credits block a real poster
 * carries. Each profile has its own light: warm gold for a wedding, floodlit red for a game.
 * Sizes are in container units, so the same poster reads at a thumbnail and full size.
 */

const MOOD: Record<PremiereProfile, { tint: string; glow: string }> = {
  family: { tint: "rgba(255,170,90,0.20)", glow: "rgba(255,150,60,0.55)" },
  wedding: { tint: "rgba(255,214,150,0.22)", glow: "rgba(255,205,130,0.55)" },
  sports: { tint: "rgba(220,40,30,0.24)", glow: "rgba(255,70,40,0.55)" },
  event: { tint: "rgba(150,90,255,0.20)", glow: "rgba(170,110,255,0.5)" },
  business: { tint: "rgba(110,150,200,0.22)", glow: "rgba(140,180,230,0.45)" },
  creator: { tint: "rgba(40,200,190,0.20)", glow: "rgba(60,220,200,0.45)" },
  // A screen's glow for a game; late-day sun for a ride or a trail.
  gameplay: { tint: "rgba(120,60,255,0.22)", glow: "rgba(60,255,170,0.45)" },
  adventure: { tint: "rgba(120,170,90,0.20)", glow: "rgba(255,180,90,0.5)" },
};

export function longDate(iso?: string): string | undefined {
  if (!iso) return undefined;
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return undefined;
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function Poster({
  details,
  people,
  src,
  className,
}: {
  details: PremiereDetails;
  people: PremierePerson[];
  /** The still the poster is built from. */
  src?: string;
  className?: string;
}) {
  const profile = premiereProfile(details.profile);
  const mood = MOOD[details.profile];
  const named = details.cast
    .map((c) => people.find((p) => p.id === c.personId)?.name)
    .filter((n): n is string => Boolean(n));
  const top = named.slice(0, 2);
  const date = longDate(details.date);
  return (
    <figure
      className={cx(
        "relative isolate aspect-[2/3] w-full overflow-hidden rounded-xl bg-[#0b0806] shadow-[0_18px_40px_-18px_rgba(0,0,0,0.85)] [container-type:inline-size]",
        className,
      )}
      aria-label={`Poster: ${details.title}`}
      data-testid="premiere-poster"
    >
      {src ? (
        <img src={src} alt="" className="absolute inset-0 -z-10 h-full w-full object-cover" />
      ) : (
        <div className="absolute inset-0 -z-10 grid place-items-center text-faint">
          <Film strokeWidth={1} className="h-[22cqw] w-[22cqw] opacity-40" aria-hidden />
        </div>
      )}
      {/* The profile's light over the still, then the dark the words sit on. */}
      <div
        className="absolute inset-0 -z-10 mix-blend-soft-light"
        style={{ background: `linear-gradient(160deg, ${mood.tint}, transparent 55%)` }}
      />
      <div className="absolute inset-0 -z-10 bg-[linear-gradient(180deg,rgba(0,0,0,0.55)_0%,rgba(0,0,0,0)_22%,rgba(0,0,0,0)_45%,rgba(0,0,0,0.88)_78%,rgba(0,0,0,0.96)_100%)]" />
      {top.length > 0 && (
        <p className="absolute inset-x-0 top-[5cqw] text-center text-[3.4cqw] font-semibold tracking-[0.32em] text-white/90 uppercase">
          {top.join("   ")}
        </p>
      )}
      <div className="absolute inset-x-[6cqw] bottom-[6cqw] text-center">
        {details.tagline && (
          <p className="mb-[2.5cqw] text-[3.6cqw] leading-snug text-white/85 italic">
            {details.tagline}
          </p>
        )}
        <h3
          className="font-display text-[10.5cqw] leading-[0.95] font-bold tracking-[-0.01em] text-balance text-white"
          style={{ textShadow: `0 0 6cqw ${mood.glow}` }}
        >
          {details.title || "Untitled"}
        </h3>
        {date && (
          <p className="mt-[2.6cqw] text-[3.2cqw] font-semibold tracking-[0.28em] text-white/85 uppercase">
            {date}
          </p>
        )}
        {(named.length > 0 || details.maker) && (
          <p
            className="mt-[3.5cqw] text-[2.15cqw] leading-[1.35] tracking-[0.06em] text-white/65 uppercase"
            data-testid="premiere-poster-credits"
          >
            {named.length > 0 && (
              <>
                {profile.cast} <span className="text-white/85">{named.join("  ·  ")}</span>
              </>
            )}
            {named.length > 0 && details.maker && <br />}
            {details.maker && (
              <>
                {profile.maker} <span className="text-white/85">{details.maker}</span>
              </>
            )}
          </p>
        )}
      </div>
    </figure>
  );
}
