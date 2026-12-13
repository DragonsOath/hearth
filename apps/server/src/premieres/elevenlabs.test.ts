import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SERVER_ROOT } from "../config";
import { openDatabase, runMigrations, type DbHandle } from "../db/client";
import { getSetting } from "../store/settings";
import { ElevenLabs, ELEVEN_MODEL } from "./elevenlabs";

/**
 * A stand-in for ElevenLabs, answering in the shapes of its API reference (read 12-09):
 * GET /v1/user/subscription, GET /v2/voices, POST /v1/text-to-speech/{voice_id} (audio bytes).
 */
function fakeEleven(opts: { key?: string; quota?: boolean } = {}) {
  const good = opts.key ?? "sk_good_key_0123456789abcdef";
  const calls: { url: string; init?: RequestInit }[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const key = (init?.headers as Record<string, string> | undefined)?.["xi-api-key"];
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    if (key !== good)
      return json({ detail: { status: "invalid_api_key", message: "Invalid API key" } }, 401);
    if (url.endsWith("/v1/user/subscription"))
      return json({
        tier: "free",
        character_count: 1200,
        character_limit: 10000,
        status: "free",
        next_character_count_reset_unix: 1767225600,
      });
    if (url.includes("/v2/voices"))
      return json({
        voices: [
          {
            voice_id: "JBFqnCBsd6RMkjVDRZzb",
            name: "George",
            category: "premade",
            labels: { accent: "british", description: "warm", age: "middle_aged", gender: "male" },
            preview_url: "https://example.invalid/george.mp3",
          },
          { voice_id: "famousVoice0001", name: "Someone", category: "famous", labels: {} },
          { voice_id: "myClonedVoice01", name: "My voice", category: "cloned", labels: null },
        ],
        has_more: false,
        total_count: 3,
        next_page_token: null,
      });
    if (url.includes("/v1/text-to-speech/")) {
      if (opts.quota)
        return json(
          { detail: { status: "quota_exceeded", message: "This request exceeds your quota." } },
          401,
        );
      return new Response(Buffer.alloc(4000, 1), { headers: { "content-type": "audio/mpeg" } });
    }
    return json({ detail: "Not found" }, 404);
  }) as typeof fetch;
  return { f, calls, good };
}

/** The vault, as far as ElevenLabs uses it. */
function fakeVault() {
  const kept = new Map<string, string>();
  let n = 0;
  return {
    kept,
    vault: {
      add: async (i: { value: string }) => {
        const id = `s${++n}`;
        kept.set(id, i.value);
        return { id } as never;
      },
      use: async (id: string) => kept.get(id)!,
      exists: async (id: string) => kept.has(id),
      removeInternal: async (id: string) => void kept.delete(id),
    },
  };
}

const handles: DbHandle[] = [];
afterEach(() => {
  for (const h of handles.splice(0)) h.sqlite.close();
});
async function setup(opts: Parameters<typeof fakeEleven>[0] = {}) {
  const handle = openDatabase(":memory:");
  await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
  handles.push(handle);
  const api = fakeEleven(opts);
  const v = fakeVault();
  const eleven = new ElevenLabs({ db: handle.db, vault: v.vault, fetch: api.f });
  return { eleven, api, v, db: handle.db };
}

describe("ElevenLabs narrators", () => {
  it("checks a key with ElevenLabs before keeping it, and keeps it only in the vault", async () => {
    const { eleven, api, v, db } = await setup();
    await expect(eleven.connect("sk_wrong_key_0123456789abcdef")).rejects.toThrow(
      /didn't accept the key/,
    );
    expect(v.kept.size).toBe(0);
    const s = await eleven.connect(`  ${api.good}  `);
    expect(s).toMatchObject({ connected: true, plan: "free", charactersLeft: 8800 });
    expect([...v.kept.values()]).toEqual([api.good]);
    const setting = await getSetting(db, "elevenlabs");
    expect(JSON.stringify(setting)).not.toContain(api.good);
  });

  it("replacing the key removes the old one; disconnecting removes it all", async () => {
    const { eleven, api, v } = await setup();
    await eleven.connect(api.good);
    await eleven.connect(api.good);
    expect(v.kept.size).toBe(1);
    expect(await eleven.disconnect()).toEqual({ connected: false });
    expect(v.kept.size).toBe(0);
    expect(await eleven.status()).toEqual({ connected: false });
  });

  it("lists the usable voices, not famous ones, with a readable hint", async () => {
    const { eleven, api } = await setup();
    await eleven.connect(api.good);
    const voices = await eleven.voices();
    expect(voices.map((x) => x.name)).toEqual(["George", "My voice"]);
    expect(voices[0]).toMatchObject({ mine: false, hint: "warm, male, british, middle aged" });
    expect(voices[1]!.mine).toBe(true);
  });

  it("reads a line with Multilingual v2 as MP3, a narrator's settings", async () => {
    const { eleven, api } = await setup();
    await eleven.connect(api.good);
    const audio = await eleven.speak(
      "Andy Anderson... a short skate film.",
      "JBFqnCBsd6RMkjVDRZzb",
    );
    expect(audio.length).toBe(4000);
    const call = api.calls.at(-1)!;
    expect(call.url).toBe(
      "https://api.elevenlabs.io/v1/text-to-speech/JBFqnCBsd6RMkjVDRZzb?output_format=mp3_44100_128",
    );
    const body = JSON.parse(String(call.init!.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      model_id: ELEVEN_MODEL,
      text: "Andy Anderson... a short skate film.",
    });
    await expect(eleven.speak("x", "../../v1/user")).rejects.toThrow(/isn't one Hearth knows/);
  });

  it("says plainly when the month's characters are used up", async () => {
    const { eleven, api } = await setup({ quota: true });
    await eleven.connect(api.good);
    await expect(eleven.speak("Hello there.", "JBFqnCBsd6RMkjVDRZzb")).rejects.toThrow(
      /characters for this month are used up/,
    );
  });

  it("can't speak before it's connected", async () => {
    const { eleven } = await setup();
    await expect(eleven.speak("Hello.", "JBFqnCBsd6RMkjVDRZzb")).rejects.toThrow(
      /Connect ElevenLabs/,
    );
  });
});
