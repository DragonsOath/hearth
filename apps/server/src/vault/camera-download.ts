import { compareVersions } from "../updates/service";

/**
 * Where the invite page sends a person for Hearth Camera. Never ".../releases/latest/...": that is
 * the newest stable release, which can be older than this Hearth (12-21: an owner on the fast
 * channel ran 0.118.0, stable was 0.117.1 and had no camera app yet, so the link answered 404).
 * The camera that matches this Hearth is the one in its own release; if that release doesn't carry
 * it, the newest release that does.
 */
const REPO = "DragonsOath/hearth";
const ASSET = "hearth-camera.apk";
const SAFE_VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

/** The camera app in this version's own release. */
export const cameraLinkFor = (version: string) =>
  `https://github.com/${REPO}/releases/download/v${version}/${ASSET}`;

interface ApiRelease {
  tag_name: string;
  draft: boolean;
  assets?: { name: string; browser_download_url?: string }[];
}

export function cameraDownload(opts: {
  version: () => string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}): () => Promise<string | undefined> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  let cached: { link: string | undefined; until: number } | undefined;
  return async () => {
    if (cached && cached.until > now()) return cached.link;
    const version = opts.version();
    const own = SAFE_VERSION.test(version) ? cameraLinkFor(version) : undefined;
    try {
      const r = await fetchImpl(`https://api.github.com/repos/${REPO}/releases?per_page=100`, {
        headers: { Accept: "application/vnd.github+json", "User-Agent": "Hearth Shared Vault" },
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
      const has = ((await r.json()) as ApiRelease[]).filter(
        (x) => !x.draft && x.assets?.some((a) => a.name === ASSET),
      );
      const link = has.some((x) => x.tag_name === `v${version}`)
        ? own
        : has
            .sort((a, b) => compareVersions(b.tag_name, a.tag_name))
            .map((x) => cameraLinkFor(x.tag_name.replace(/^v/, "")))[0];
      cached = { link: link ?? own, until: now() + 60 * 60_000 };
    } catch {
      // GitHub can't be asked just now: this version's own release is the best guess, and it is
      // asked again in a few minutes.
      cached = { link: own, until: now() + 5 * 60_000 };
    }
    return cached.link;
  };
}
