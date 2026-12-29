import { readSections } from "./emby-home";
import type { JellyfinCallFn } from "./jellyfin-manage";

/**
 * The New seasons row on Jellyfin and Emby (season following, part 2), built from what Home rows
 * already uses there:
 *
 * - A collection Hearth makes and keeps (POST /Collections, then /Collections/<id>/Items to add
 *   and remove titles), found again by its id, never by its name.
 * - Emby 4.8 and later: a home row of that collection ("A collection" in Emby's own words) on
 *   every person's home screen, added once to anyone who does not have it.
 * - Jellyfin, and Emby before 4.8, have no home rows of collections of their own (Jellyfin needs
 *   the Home Screen Sections plugin for that), so there it is the collection alone, in
 *   Collections for everyone.
 *
 * With no titles left the collection is deleted (the titles stay in the library) and Emby's rows
 * of it are taken off.
 */

/** One call to the server with its key; throws when the server refuses. */
export type RowCall = <R>(
  method: "GET" | "POST" | "DELETE",
  path: string,
  body?: unknown,
) => Promise<R>;

export interface CollectionRowPlaced {
  collectionId?: string;
  /** Emby: person id to their home row of the collection. */
  sections?: Record<string, string>;
}

const enc = encodeURIComponent;
type Items = { Items?: { Id?: string }[] };

/** The same call in the shape Home rows' own Emby code reads sections with. */
const asCallFn =
  (call: RowCall): JellyfinCallFn =>
  async <T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown) => {
    try {
      return { ok: true, status: 200, data: await call<T>(method, path, body) };
    } catch {
      return { ok: false, status: 0, data: undefined as T };
    }
  };

async function exists(call: RowCall, id: string) {
  const r = await call<Items>("GET", `/Items?Ids=${enc(id)}`).catch(() => undefined);
  return Boolean(r?.Items?.some((x) => x.Id === id));
}

async function members(call: RowCall, id: string) {
  const r = await call<Items>("GET", `/Items?ParentId=${enc(id)}`);
  return (r?.Items ?? []).map((x) => String(x.Id));
}

async function people(call: RowCall) {
  const r = await call<{ Id: string; Name?: string; Policy?: { IsDisabled?: boolean } }[]>(
    "GET",
    "/Users",
  );
  return (Array.isArray(r) ? r : []).filter((u) => u.Id && !u.Policy?.IsDisabled);
}

/**
 * Makes the server hold exactly these titles under `name`, and (Emby) shows the row to everyone.
 * Returns what is there now, what did not work, and whether this server shows it as a home row.
 */
export async function publishCollectionRow(
  call: RowCall,
  opts: { name: string; titles: string[]; placed?: CollectionRowPlaced; emby: boolean },
): Promise<{ placed: CollectionRowPlaced; problems: string[]; rows: boolean }> {
  const problems: string[] = [];
  let id = opts.placed?.collectionId;
  if (id && !(await exists(call, id))) id = undefined;
  const fn = asCallFn(call);

  if (!opts.titles.length) {
    // Nothing new: the row goes, the collection goes, the titles stay.
    for (const [user, section] of Object.entries(opts.placed?.sections ?? {}))
      await call("POST", `/Users/${enc(user)}/HomeSections/Delete`, { Ids: [section] }).catch(() =>
        problems.push("A person's New seasons row could not be taken off."),
      );
    if (id)
      await call("DELETE", `/Items/${enc(id)}`).catch(() =>
        problems.push("The empty collection could not be removed."),
      );
    return { placed: {}, problems, rows: false };
  }

  if (!id) {
    const made = await call<{ Id?: string }>(
      "POST",
      `/Collections?Name=${enc(opts.name)}&Ids=${opts.titles.map(enc).join(",")}`,
    );
    if (!made?.Id) throw new Error("The server made the collection but did not say which it is.");
    id = made.Id;
  } else {
    const have = await members(call, id);
    const add = opts.titles.filter((t) => !have.includes(t));
    const drop = have.filter((t) => !opts.titles.includes(t));
    if (add.length)
      await call("POST", `/Collections/${enc(id)}/Items?Ids=${add.map(enc).join(",")}`);
    if (drop.length)
      await call("DELETE", `/Collections/${enc(id)}/Items?Ids=${drop.map(enc).join(",")}`);
  }
  const got = await members(call, id);
  if (got.length !== opts.titles.length || opts.titles.some((t) => !got.includes(t)))
    problems.push("The collection's titles did not read back as asked.");

  // Emby 4.8 and later: a row of the collection on each person's home screen.
  const sections: Record<string, string> = {};
  let rows = false;
  if (opts.emby) {
    const users = await people(call).catch(() => []);
    for (const u of users) {
      const now = await readSections(fn, u.Id);
      if (!now) break; // An older Emby: no home rows of its own.
      rows = true;
      const mine = now.find((s) => s.SectionType === "boxset" && s.ParentId === id);
      if (mine) {
        sections[u.Id] = mine.Id;
        continue;
      }
      try {
        await call("POST", `/Users/${enc(u.Id)}/HomeSections`, {
          SectionType: "boxset",
          ParentId: id,
          CustomName: opts.name,
        });
        const added = ((await readSections(fn, u.Id)) ?? []).find(
          (s) => s.SectionType === "boxset" && s.ParentId === id,
        );
        if (!added) throw new Error("not found again");
        sections[u.Id] = added.Id;
      } catch {
        problems.push(`${u.Name ?? "Someone"}'s home screen did not take the row.`);
      }
    }
  }
  return {
    placed: { collectionId: id, ...(Object.keys(sections).length ? { sections } : {}) },
    problems,
    rows,
  };
}
