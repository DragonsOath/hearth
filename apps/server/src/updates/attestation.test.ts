import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkAttested,
  NotAttested,
  prepareRelease,
  RELEASE_IDENTITY,
  type AttestDeps,
} from "./attestation";

// Security checklist F24: an update runs only a release whose archive GitHub attests was built by
// Hearth's own release workflow. The signature check itself is sigstore's (stood in for here);
// what Hearth adds is checked: the right file, the right workflow, and nothing runs otherwise.

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
});

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const bundleFor = (
  digest: string,
  workflow = {
    repository: "https://github.com/DragonsOath/hearth",
    path: ".github/workflows/release.yml",
  },
) => ({
  mediaType: "application/vnd.dev.sigstore.bundle.v0.3+json",
  dsseEnvelope: {
    payloadType: "application/vnd.in-toto+json",
    payload: Buffer.from(
      JSON.stringify({
        predicateType: "https://slsa.dev/provenance/v1",
        subject: [{ name: "hearth-0.200.0-linux.tar.gz", digest: { sha256: digest } }],
        predicate: { buildDefinition: { externalParameters: { workflow } } },
      }),
    ).toString("base64"),
  },
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function fileWith(content: string) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "attest-"));
  dirs.push(dir);
  const file = path.join(dir, "hearth-0.200.0-linux.tar.gz");
  await fs.writeFile(file, content);
  return { dir, file, digest: sha(Buffer.from(content)) };
}

function deps(over: Partial<AttestDeps> & { bundles?: unknown[] }): AttestDeps & {
  verified: string[];
} {
  const verified: string[] = [];
  return {
    verified,
    fetch:
      over.fetch ??
      (async (url) =>
        url.includes("/attestations/")
          ? json({ attestations: (over.bundles ?? []).map((bundle) => ({ bundle })) })
          : json({}, 404)),
    verify:
      over.verify ??
      (async (_b, identity) => {
        verified.push(identity);
      }),
    extract: over.extract ?? (async (_a, inner, to) => path.join(to, inner)),
  };
}

describe("checking a release against GitHub's build attestation", () => {
  it("passes only the release workflow's attestation of exactly this file, signed as that workflow", async () => {
    const { file, digest } = await fileWith("the archive");
    const d = deps({ bundles: [bundleFor(digest)] });
    await expect(checkAttested(file, d)).resolves.toBeUndefined();
    expect(d.verified).toEqual([
      "https://github.com/DragonsOath/hearth/.github/workflows/release.yml@refs/heads/main",
    ]);
    expect(RELEASE_IDENTITY).toBe(d.verified[0]);
  });

  it("refuses: no attestation, another file's, another workflow's or repository's, or a bad signature", async () => {
    const { file, digest } = await fileWith("the archive");
    await expect(checkAttested(file, deps({ fetch: async () => json({}, 404) }))).rejects.toThrow(
      /no build attestation/,
    );
    await expect(checkAttested(file, deps({ bundles: [] }))).rejects.toThrow(
      /no build attestation/,
    );
    await expect(
      checkAttested(file, deps({ bundles: [bundleFor(sha(Buffer.from("something else")))] })),
    ).rejects.toThrow(/not for this file/);
    await expect(
      checkAttested(
        file,
        deps({
          bundles: [
            bundleFor(digest, {
              repository: "https://github.com/someone/hearth",
              path: ".github/workflows/release.yml",
            }),
          ],
        }),
      ),
    ).rejects.toThrow(NotAttested);
    await expect(
      checkAttested(
        file,
        deps({
          bundles: [
            bundleFor(digest, {
              repository: "https://github.com/DragonsOath/hearth",
              path: ".github/workflows/ci.yml",
            }),
          ],
        }),
      ),
    ).rejects.toThrow(/not from Hearth's release workflow/);
    await expect(
      checkAttested(
        file,
        deps({
          bundles: [bundleFor(digest)],
          verify: async () => {
            throw new Error("certificate identity mismatch");
          },
        }),
      ),
    ).rejects.toThrow(/signature did not check out \(certificate identity mismatch\)/);
    await expect(
      checkAttested(
        file,
        deps({
          fetch: async () => {
            throw new Error("offline");
          },
        }),
      ),
    ).rejects.toThrow(/could not be reached/);
  });

  it("prepares a release: the archive, its checksum and its attestation, then its own installer", async () => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), "attest-"));
    dirs.push(dir);
    const archive = Buffer.from("release archive bytes");
    const digest = sha(archive);
    const files: Record<string, Buffer | string> = {
      "https://dl/hearth-0.200.0-linux.tar.gz": archive,
      "https://dl/hearth-0.200.0-linux.tar.gz.sha256": `${digest}  hearth-0.200.0-linux.tar.gz\n`,
    };
    const fetchFake: AttestDeps["fetch"] = async (url) => {
      if (url.endsWith("/releases/tags/v0.200.0"))
        return json({
          assets: [
            {
              name: "hearth-0.200.0-linux.tar.gz",
              browser_download_url: "https://dl/hearth-0.200.0-linux.tar.gz",
            },
            {
              name: "hearth-0.200.0-linux.tar.gz.sha256",
              browser_download_url: "https://dl/hearth-0.200.0-linux.tar.gz.sha256",
            },
          ],
        });
      if (url.includes("/attestations/sha256:"))
        return json({ attestations: [{ bundle: bundleFor(digest) }] });
      const body = files[url];
      return body === undefined ? json({}, 404) : new Response(body);
    };
    const p = await prepareRelease("0.200.0", "linux", dir, deps({ fetch: fetchFake }));
    expect(p.archive).toBe(path.join(dir, "v0.200.0", "hearth-0.200.0-linux.tar.gz"));
    expect(p.installer).toBe(path.join(dir, "v0.200.0", "hearth-0.200.0-linux/deploy/get.sh"));
    // A checksum that doesn't match stops it before the attestation is even asked for.
    files["https://dl/hearth-0.200.0-linux.tar.gz.sha256"] = `${"0".repeat(64)}  x\n`;
    await expect(
      prepareRelease("0.200.0", "linux", dir, deps({ fetch: fetchFake })),
    ).rejects.toThrow(/did not match its checksum/);
    // A release without a checkable archive for this platform is not installed.
    await expect(
      prepareRelease("0.200.0", "win32", dir, deps({ fetch: fetchFake })),
    ).rejects.toThrow(/no source archive that can be checked/);
    await expect(prepareRelease("../1", "linux", dir, deps({}))).rejects.toThrow(/not valid/);
  });
});

describe("which builds count as Hearth's (12-21)", () => {
  it("the release workflow at exactly this version's tag, or at main; nothing else", async () => {
    const { file, digest } = await fileWith("the archive");
    // The real sigstore check accepts one identity: stand in for a bundle signed at a given ref.
    const signedAs = (ref: string) => async (_b: unknown, identity: string) => {
      if (identity !== `https://github.com/DragonsOath/hearth/.github/workflows/release.yml@${ref}`)
        throw new Error("certificate identity mismatch");
    };
    const at = (ref: string, version?: string) =>
      checkAttested(file, deps({ bundles: [bundleFor(digest)], verify: signedAs(ref) }), version);
    // How releases are cut: the tag. v0.117.0 was signed exactly like this.
    await expect(at("refs/tags/v0.117.0", "0.117.0")).resolves.toBeUndefined();
    // Run by hand from main.
    await expect(at("refs/heads/main", "0.117.0")).resolves.toBeUndefined();
    // Another version's tag, another branch, or a tag with no version to match: refused.
    await expect(at("refs/tags/v0.116.0", "0.117.0")).rejects.toThrow(/did not check out/);
    await expect(at("refs/heads/feature", "0.117.0")).rejects.toThrow(/did not check out/);
    await expect(at("refs/tags/v0.117.0")).rejects.toThrow(/did not check out/);
  });
});
