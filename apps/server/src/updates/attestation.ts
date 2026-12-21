import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { verify as sigstoreVerify } from "sigstore";

/**
 * Security checklist F24: before Hearth updates itself, the release it is about to install is
 * checked against GitHub's build attestation, always. The archive must have been built by
 * Hearth's own release workflow (release.yml, run from main) in Hearth's own repository; the
 * attestation is a Sigstore bundle signed through GitHub Actions' identity, checked with the
 * sigstore library. The installer that runs is the one inside the checked archive, never the
 * main branch's. A release that can't be checked is not installed.
 */

export const REPO = "DragonsOath/hearth";
const API = "https://api.github.com";
const ISSUER = "https://token.actions.githubusercontent.com";
/** Hearth's release workflow: the only one whose builds Hearth installs. */
const WORKFLOW = `https://github.com/${REPO}/.github/workflows/release.yml`;
/**
 * Who may have built a release: the release workflow run from exactly that version's tag (how
 * releases are cut: pushing the tag), or from main (the same workflow run by hand from the Actions
 * tab). 12-21: v0.117.0's attestation is signed as release.yml@refs/tags/v0.117.0; checking only
 * main would have refused every later update.
 */
export function releaseIdentities(version?: string): string[] {
  return [
    ...(version ? [`${WORKFLOW}@refs/tags/v${version.replace(/^v/, "")}`] : []),
    `${WORKFLOW}@refs/heads/main`,
  ];
}
/** Kept for callers that check without a version: a hand-run release from main. */
export const RELEASE_IDENTITY = `${WORKFLOW}@refs/heads/main`;
const PROVENANCE = "https://slsa.dev/provenance/v1";

export interface AttestDeps {
  fetch: (url: string, init?: { headers?: Record<string, string> }) => Promise<Response>;
  /** sigstore's verify: throws unless the bundle is genuine and signed as `identity`. */
  verify: (bundle: unknown, identity: string) => Promise<unknown>;
  /** Pulls one file out of the archive into `to`; returns its path. */
  extract: (archive: string, inner: string, to: string) => Promise<string>;
}

export class NotAttested extends Error {}

const HEADERS = { "User-Agent": "hearth-updater", Accept: "application/vnd.github+json" };

export async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

interface Statement {
  predicateType?: string;
  subject?: { name?: string; digest?: { sha256?: string } }[];
  predicate?: {
    buildDefinition?: {
      externalParameters?: { workflow?: { repository?: string; path?: string; ref?: string } };
    };
  };
}

/** The statement inside a bundle's DSSE envelope, or undefined when it has none. */
function statementOf(bundle: unknown): Statement | undefined {
  const payload = (bundle as { dsseEnvelope?: { payload?: string } })?.dsseEnvelope?.payload;
  if (typeof payload !== "string") return undefined;
  try {
    return JSON.parse(Buffer.from(payload, "base64").toString("utf8")) as Statement;
  } catch {
    return undefined;
  }
}

/**
 * Whether GitHub holds a genuine build attestation for exactly this file, made by Hearth's own
 * release workflow. Throws NotAttested with the reason in plain words when not.
 */
export async function checkAttested(
  file: string,
  deps: AttestDeps,
  /** The version being installed: its own tag's build is accepted. */
  version?: string,
): Promise<void> {
  const digest = await sha256File(file);
  const res = await deps
    .fetch(`${API}/repos/${REPO}/attestations/sha256:${digest}`, { headers: HEADERS })
    .catch((e: unknown) => {
      throw new NotAttested(`GitHub could not be reached to check it (${(e as Error).message}).`);
    });
  if (res.status === 404) throw new NotAttested("GitHub has no build attestation for it.");
  if (!res.ok)
    throw new NotAttested(`GitHub answered ${res.status} when asked for its attestation.`);
  const body = (await res.json().catch(() => ({}))) as { attestations?: { bundle?: unknown }[] };
  const bundles = (body.attestations ?? []).map((a) => a.bundle).filter(Boolean);
  if (!bundles.length) throw new NotAttested("GitHub has no build attestation for it.");
  let last = "no attestation was made by Hearth's release workflow";
  for (const bundle of bundles) {
    const st = statementOf(bundle);
    const workflow = st?.predicate?.buildDefinition?.externalParameters?.workflow;
    if (
      st?.predicateType !== PROVENANCE ||
      !st.subject?.some((s) => s.digest?.sha256 === digest) ||
      workflow?.repository !== `https://github.com/${REPO}` ||
      workflow?.path !== ".github/workflows/release.yml"
    ) {
      last = "its attestation is not for this file, or not from Hearth's release workflow";
      continue;
    }
    for (const identity of releaseIdentities(version)) {
      try {
        await deps.verify(bundle, identity);
        return;
      } catch (e) {
        last = `its attestation's signature did not check out (${(e as Error).message})`;
      }
    }
  }
  throw new NotAttested(`${last.charAt(0).toUpperCase()}${last.slice(1)}.`);
}

export interface Prepared {
  /** The checked archive (Linux: the release archive; Windows: the release's source). */
  archive: string;
  /** The installer from inside that archive. */
  installer: string;
}

/**
 * Downloads a release's archive for this platform into `dir`, checks its checksum and its build
 * attestation, and takes the installer out of it. Throws NotAttested when anything doesn't hold.
 */
export async function prepareRelease(
  version: string,
  platform: NodeJS.Platform,
  dir: string,
  deps: AttestDeps,
): Promise<Prepared> {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new NotAttested("That version is not valid.");
  const windows = platform === "win32";
  const name = windows ? `hearth-${version}-source.zip` : `hearth-${version}-linux.tar.gz`;
  const rel = await deps.fetch(`${API}/repos/${REPO}/releases/tags/v${version}`, {
    headers: HEADERS,
  });
  if (!rel.ok) throw new NotAttested(`GitHub has no release ${version}.`);
  const assets = (
    (await rel.json()) as { assets?: { name: string; browser_download_url: string }[] }
  ).assets;
  const asset = assets?.find((a) => a.name === name);
  const sum = assets?.find((a) => a.name === `${name}.sha256`);
  if (!asset || !sum)
    throw new NotAttested(
      `Release ${version} has no ${windows ? "source archive" : "Linux archive"} that can be checked.`,
    );
  const to = path.join(dir, `v${version}`);
  await fs.rm(to, { recursive: true, force: true });
  await fs.mkdir(to, { recursive: true });
  const archive = path.join(to, name);
  for (const [url, file] of [
    [asset.browser_download_url, archive],
    [sum.browser_download_url, `${archive}.sha256`],
  ] as const) {
    const r = await deps.fetch(url, { headers: { "User-Agent": "hearth-updater" } });
    if (!r.ok) throw new NotAttested(`The download failed (${r.status}).`);
    await fs.writeFile(file, Buffer.from(await r.arrayBuffer()));
  }
  const want = (await fs.readFile(`${archive}.sha256`, "utf8")).trim().split(/\s+/)[0];
  if (want !== (await sha256File(archive)))
    throw new NotAttested("The download did not match its checksum.");
  await checkAttested(archive, deps, version);
  const inner = windows
    ? `hearth-${version}-source/deploy/get.ps1`
    : `hearth-${version}-linux/deploy/get.sh`;
  const installer = await deps.extract(archive, inner, to);
  return { archive, installer };
}

const run = (cmd: string, args: string[]) =>
  new Promise<void>((resolve, reject) =>
    execFile(cmd, args, { timeout: 120_000, windowsHide: true }, (error, _out, stderr) =>
      error ? reject(new Error(String(stderr || error.message).slice(0, 300))) : resolve(),
    ),
  );

/** The real downloads, sigstore and archive tools. */
export const realAttestDeps: AttestDeps = {
  fetch: (url, init) => fetch(url, init),
  verify: (bundle, identity) =>
    sigstoreVerify(bundle as never, {
      certificateIssuer: ISSUER,
      certificateIdentityURI: identity,
    }),
  extract: async (archive, inner, to) => {
    if (archive.endsWith(".zip")) {
      // Windows: PowerShell's own unzip (the source is needed whole for the build anyway).
      const out = path.join(to, "src");
      // Both paths are Hearth's own update folder; quoted as PowerShell literals all the same.
      const lit = (p: string) => `'${p.replace(/'/g, "''")}'`;
      await run("powershell", [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `Expand-Archive -LiteralPath ${lit(archive)} -DestinationPath ${lit(out)} -Force`,
      ]);
      return path.join(out, ...inner.split("/"));
    }
    await run("tar", ["-xzf", archive, "-C", to, inner]);
    return path.join(to, ...inner.split("/"));
  },
};
