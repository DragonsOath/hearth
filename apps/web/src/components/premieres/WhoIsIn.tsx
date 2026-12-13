import { useEffect, useState } from "react";
import { Check, ScanFace } from "lucide-react";
import type { PremiereCredit, PremierePerson, PremiereProfileInfo } from "@dragon-control/core";
import { usePremiereActions, usePremiereScan } from "../../data/premieres";
import { Button, cx } from "../ui";
import { findPeople, namesInTitle, type FoundPerson } from "./faces";

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/**
 * "Who's in this video?" (12-08): Hearth finds the faces, groups them by person, and asks the
 * owner who each one is: a name (offered from People and the title) and their role in it (the
 * profile's roles, or Other and typed in). Someone already named is recognized and only needs a
 * yes. Each person named joins this video's cast and is recognized in the next video.
 */
export function WhoIsIn({
  videoId,
  title,
  profile,
  people,
  cast,
  onCast,
}: {
  videoId: string;
  title: string;
  profile: PremiereProfileInfo;
  people: PremierePerson[];
  cast: PremiereCredit[];
  onCast: (credit: PremiereCredit) => void;
}) {
  // The people known when the search started: who it can recognize.
  const [known, setKnown] = useState<PremierePerson[]>();
  const asked = known !== undefined;
  const scan = usePremiereScan(videoId, asked);
  const [found, setFound] = useState<FoundPerson[]>();
  const [progress, setProgress] = useState<{ done: number; of: number }>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!scan.data || !known) return;
    const signal = { cancelled: false };
    findPeople(videoId, scan.data, known, (done, of) => setProgress({ done, of }), signal)
      .then((r) => !signal.cancelled && setFound(r))
      .catch(
        (e: unknown) => !signal.cancelled && setError(e instanceof Error ? e.message : String(e)),
      );
    return () => {
      signal.cancelled = true;
    };
  }, [scan.data, videoId, known]);

  if (!asked)
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-raised/40 p-4">
        <ScanFace className="h-6 w-6 text-gold" aria-hidden />
        <p className="min-w-0 flex-1 text-[0.86rem] text-muted">
          Hearth can look through the video for the people in it, then ask you who each one is. It
          all happens on this computer.
        </p>
        <Button onClick={() => setKnown(people)} data-testid="premiere-find-people">
          Find the people in it
        </Button>
      </div>
    );
  const fail = error ?? (scan.error instanceof Error ? scan.error.message : undefined);
  if (fail)
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-[0.86rem] text-amber" role="alert">
          {fail}
        </p>
        <button
          type="button"
          onClick={() => {
            setError(undefined);
            setProgress(undefined);
            if (scan.error) void scan.refetch();
            setKnown([...people]); // a fresh start, recognizing whoever is known now
          }}
          className="min-h-9 rounded-lg border border-line px-3 text-[0.84rem] text-ink hover:border-line-strong"
        >
          Try again
        </button>
      </div>
    );
  if (!found)
    return (
      <p className="text-[0.86rem] text-muted" role="status" data-testid="premiere-finding">
        {!scan.data
          ? "Pulling stills from the video to look through. The first time takes a minute."
          : progress
            ? `Looking for faces… ${Math.round((progress.done / progress.of) * 100)}%`
            : "Getting ready to look for faces…"}
      </p>
    );
  if (!found.length)
    return (
      <p className="text-[0.86rem] text-muted" data-testid="premiere-found-nobody">
        Hearth didn&apos;t find anyone clearly enough to ask about. You can still name someone from
        a still.
      </p>
    );
  const suggestions = namesInTitle(title);
  return (
    <ul
      className="grid gap-3 @2xl:grid-cols-2"
      aria-label="People found in the video"
      data-testid="premiere-found"
    >
      {found.map((p, i) => (
        <FoundCard
          key={i}
          person={p}
          videoId={videoId}
          profile={profile}
          people={people}
          suggestions={suggestions}
          inCast={(id) => cast.some((c) => c.personId === id)}
          onCast={onCast}
        />
      ))}
    </ul>
  );
}

function FoundCard({
  person,
  videoId,
  profile,
  people,
  suggestions,
  inCast,
  onCast,
}: {
  person: FoundPerson;
  videoId: string;
  profile: PremiereProfileInfo;
  people: PremierePerson[];
  suggestions: string[];
  inCast: (id: string) => boolean;
  onCast: (credit: PremiereCredit) => void;
}) {
  const act = usePremiereActions();
  const [name, setName] = useState(person.known?.name ?? "");
  const [role, setRole] = useState<string>();
  const [other, setOther] = useState("");
  const [skipped, setSkipped] = useState(false);
  const [savedAs, setSavedAs] = useState<string>();
  const [missing, setMissing] = useState<"name" | "role">();
  const best = person.sightings[0]!;
  const times = [...new Set(person.sightings.map((s) => s.atSec))].sort((a, b) => a - b);
  const typedRole = role === "other" ? other.trim() : role;
  const id = `pm-found-${best.frame}-${Math.round(best.box.x * 1000)}`;

  const save = () => {
    const n = name.trim();
    if (!n) return setMissing("name");
    if (role === "other" && !typedRole) return setMissing("role");
    setMissing(undefined);
    const credit = (personId: string) => {
      if (!inCast(personId)) onCast({ personId, role: typedRole ?? "" });
      setSavedAs(`${n}${typedRole ? ` · ${typedRole}` : ""}`);
    };
    const existing =
      person.known ?? people.find((x) => x.name.trim().toLowerCase() === n.toLowerCase());
    const from = { videoId, frame: best.frame, box: best.box, scan: true };
    if (existing)
      act.updatePerson.mutate(
        {
          id: existing.id,
          ...(existing.face ? {} : { face: person.face }),
          ...(existing.photo ? {} : { from }),
        },
        { onSuccess: () => credit(existing.id) },
      );
    else
      act.addPerson.mutate(
        { name: n, from, face: person.face },
        { onSuccess: (p) => credit(p.id) },
      );
  };

  if (skipped) return null;
  const busy = act.addPerson.isPending || act.updatePerson.isPending;
  return (
    <li
      className={cx(
        "grid gap-3 rounded-xl border bg-raised/40 p-4",
        savedAs ? "border-ok/60" : "border-line",
      )}
      data-testid="premiere-found-person"
    >
      <div className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-3">
        <img src={best.img} alt="" className="aspect-square w-full rounded-lg object-cover" />
        <div className="min-w-0">
          <p className="font-semibold text-ink">
            {person.known ? `Is this ${person.known.name}?` : "Who is this?"}
          </p>
          <p className="mt-0.5 text-[0.78rem] text-faint">
            On screen in {times.length} {times.length === 1 ? "moment" : "moments"}, first at{" "}
            {clock(times[0]!)}
          </p>
          <div className="mt-2 flex gap-1.5">
            {person.sightings.slice(1, 5).map((s) => (
              <img
                key={`${s.frame}-${s.box.x}`}
                src={s.img}
                alt={`Also at ${clock(s.atSec)}`}
                title={clock(s.atSec)}
                className="h-10 w-10 rounded-md object-cover opacity-90"
              />
            ))}
          </div>
        </div>
      </div>
      {savedAs ? (
        <p
          className="inline-flex items-center gap-1.5 text-[0.86rem] font-semibold text-ok"
          role="status"
        >
          <Check className="h-4 w-4" aria-hidden /> {savedAs}. Hearth will know them in your other
          videos.
        </p>
      ) : (
        <>
          <div>
            <label htmlFor={`${id}-name`} className="text-[0.78rem] text-muted">
              Name
            </label>
            <input
              id={`${id}-name`}
              className="mt-1 h-10 w-full rounded-lg border border-line bg-bg px-3 text-[0.9rem] text-ink"
              value={name}
              placeholder="Their name"
              list="pm-people-names"
              aria-invalid={missing === "name"}
              onChange={(e) => setName(e.target.value)}
            />
            {!person.known && suggestions.length > 0 && (
              <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[0.78rem] text-faint">
                From the title:
                {suggestions.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setName(s)}
                    className="rounded-full border border-dashed border-gold/50 px-2.5 py-0.5 text-gold hover:bg-gold/10"
                  >
                    {s}
                  </button>
                ))}
              </p>
            )}
            {missing === "name" && (
              <p className="mt-1 text-[0.78rem] text-amber" role="alert">
                Add their name first.
              </p>
            )}
          </div>
          <div>
            <span className="text-[0.78rem] text-muted" id={`${id}-role`}>
              Role in this video
            </span>
            <div
              className="mt-1 flex flex-wrap gap-1.5"
              role="group"
              aria-labelledby={`${id}-role`}
            >
              {[...profile.roles, "other"].map((r) => (
                <button
                  key={r}
                  type="button"
                  aria-pressed={role === r}
                  onClick={() => setRole(role === r ? undefined : r)}
                  className={cx(
                    "min-h-8 rounded-full border px-3 text-[0.8rem]",
                    role === r
                      ? "border-gold bg-gold/15 font-semibold text-ink"
                      : "border-line text-muted hover:text-ink",
                  )}
                >
                  {r === "other" ? "Other…" : r}
                </button>
              ))}
            </div>
            {role === "other" && (
              <input
                autoFocus
                className="mt-2 h-10 w-full rounded-lg border border-line bg-bg px-3 text-[0.9rem] text-ink"
                value={other}
                placeholder="Type their role"
                aria-label="Their role"
                aria-invalid={missing === "role"}
                maxLength={80}
                onChange={(e) => setOther(e.target.value)}
              />
            )}
            {missing === "role" && (
              <p className="mt-1 text-[0.78rem] text-amber" role="alert">
                Type their role, or pick one above.
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button onClick={save} disabled={busy}>
              {person.known ? "Yes, add them" : "Save"}
            </Button>
            <button
              type="button"
              onClick={() => setSkipped(true)}
              className="min-h-9 rounded-lg border border-line px-3 text-[0.84rem] text-muted hover:text-ink"
            >
              Skip
            </button>
          </div>
          {(act.addPerson.error || act.updatePerson.error) && (
            <p className="text-[0.8rem] text-amber" role="alert">
              {(act.addPerson.error ?? act.updatePerson.error)?.message}
            </p>
          )}
        </>
      )}
    </li>
  );
}
