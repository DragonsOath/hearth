import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { ElevenLabsStatus, ElevenLabsVoice } from "@dragon-control/core";
import { ForbiddenAuthError } from "../auth/service";
import type { Database } from "../db/client";
import type { Vault } from "../auth/vault";
import { getSetting, setSetting, deleteSetting } from "../store/settings";

/**
 * ElevenLabs, as an optional trailer narrator (12-09, the owner: "even the free limit would be a
 * whole lot better"). The owner pastes their API key once; it goes into the vault (automation
 * tier, so a trailer can be made without unlocking) and only this file ever reads it, on the
 * server, for one call at a time. It never reaches the browser or Ember.
 *
 * The free plan works through the API with ElevenLabs' own default voices (not the community
 * Voice Library), 10,000 characters a month, on Multilingual v2: a trailer uses about 150.
 * Shapes follow the API reference (read 12-09): POST /v1/text-to-speech/{voice_id} (audio bytes
 * back), GET /v2/voices, GET /v1/user/subscription, auth header xi-api-key.
 */
const API = "https://api.elevenlabs.io";
export const ELEVEN_MODEL = "eleven_multilingual_v2";
const KEY_NAME = "ElevenLabs API key";

export class ElevenLabsError extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}

interface Subscription {
  tier?: string;
  character_count?: number;
  character_limit?: number;
  next_character_count_reset_unix?: number;
}

interface VoiceRow {
  voice_id: string;
  name?: string;
  category?: string;
  labels?: Record<string, string> | null;
  preview_url?: string | null;
}

/** What ElevenLabs said, as a sentence the owner can act on. */
async function why(res: Response): Promise<string> {
  const body = (await res.json().catch(() => undefined)) as
    { detail?: { status?: string; message?: string } | { msg?: string }[] | string } | undefined;
  const d = body?.detail;
  const status = d && typeof d === "object" && !Array.isArray(d) ? d.status : undefined;
  const text =
    typeof d === "string"
      ? d
      : Array.isArray(d)
        ? d.map((x) => x.msg).join("; ")
        : (d?.message ?? "");
  // The reason first: ElevenLabs answers 401 for a used-up month too, not only a bad key.
  if (status === "quota_exceeded" || /quota|credits?/i.test(text))
    return "Your ElevenLabs characters for this month are used up. They come back at the start of the next month, or pick a built-in narrator.";
  if (status === "missing_permissions" || /permission/i.test(text))
    return "That ElevenLabs key isn't allowed to do this. Give it Text to Speech, Voices (read) and User (read) access, or make an unrestricted key.";
  if (res.status === 401 || status === "invalid_api_key")
    return "ElevenLabs didn't accept the key. Check it was copied whole, or make a new one.";
  if (res.status === 429) return "ElevenLabs is busy right now. Try again in a minute.";
  return text
    ? `ElevenLabs said: ${text.slice(0, 200)}`
    : `ElevenLabs answered ${res.status}. Try again in a minute.`;
}

export class ElevenLabs {
  private readonly fetch: typeof fetch;

  constructor(
    private readonly d: {
      db: Database;
      vault: Pick<Vault, "add" | "use" | "removeInternal" | "exists">;
      fetch?: typeof fetch;
    },
  ) {
    this.fetch = d.fetch ?? fetch;
  }

  private async call(key: string, path: string, init: RequestInit = {}): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetch(`${API}${path}`, {
        ...init,
        headers: { "xi-api-key": key, ...(init.headers ?? {}) },
        signal: AbortSignal.timeout(60_000),
      });
    } catch {
      throw new ElevenLabsError(
        "ElevenLabs couldn't be reached. Check this computer's internet.",
        502,
      );
    }
    if (!res.ok) throw new ElevenLabsError(await why(res), res.status === 401 ? 400 : 409);
    return res;
  }

  private async key(purpose: string): Promise<string> {
    const s = await getSetting(this.d.db, "elevenlabs");
    if (!s || !(await this.d.vault.exists(s.secretId)))
      throw new ElevenLabsError("Connect ElevenLabs first, or pick a built-in narrator.");
    return this.d.vault.use(s.secretId, purpose, { actor: "dragon-control" });
  }

  private static usage(sub: Subscription): Omit<ElevenLabsStatus, "connected"> {
    const left =
      sub.character_limit !== undefined && sub.character_count !== undefined
        ? Math.max(0, sub.character_limit - sub.character_count)
        : undefined;
    return {
      ...(sub.tier ? { plan: sub.tier } : {}),
      ...(left !== undefined ? { charactersLeft: left } : {}),
      ...(sub.character_limit !== undefined ? { characterLimit: sub.character_limit } : {}),
      ...(sub.next_character_count_reset_unix
        ? { resetsAt: new Date(sub.next_character_count_reset_unix * 1000).toISOString() }
        : {}),
    };
  }

  async status(): Promise<ElevenLabsStatus> {
    const s = await getSetting(this.d.db, "elevenlabs");
    if (!s || !(await this.d.vault.exists(s.secretId))) return { connected: false };
    try {
      const key = await this.key("check ElevenLabs characters left");
      const sub = (await (await this.call(key, "/v1/user/subscription")).json()) as Subscription;
      return { connected: true, ...ElevenLabs.usage(sub) };
    } catch (e) {
      return { connected: true, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** Checks the key with ElevenLabs, then keeps it in the vault (replacing an older one). */
  async connect(key: string): Promise<ElevenLabsStatus> {
    const clean = key.trim();
    if (clean.length < 20 || /\s/.test(clean))
      throw new ElevenLabsError("That doesn't look like an ElevenLabs API key.", 400);
    const sub = (await (await this.call(clean, "/v1/user/subscription")).json()) as Subscription;
    const before = await getSetting(this.d.db, "elevenlabs");
    const saved = await this.d.vault.add({
      name: KEY_NAME,
      kind: "api-key",
      tier: "automation",
      value: clean,
      category: "Studio",
      notes: "Used by Studio to read trailer voiceovers with ElevenLabs voices.",
      source: "dragon-control",
      actor: "you",
    });
    await setSetting(this.d.db, "elevenlabs", {
      secretId: saved.id,
      connectedAt: new Date().toISOString(),
    });
    if (before) await this.d.vault.removeInternal(before.secretId).catch(() => undefined);
    return { connected: true, ...ElevenLabs.usage(sub) };
  }

  async disconnect(): Promise<ElevenLabsStatus> {
    const s = await getSetting(this.d.db, "elevenlabs");
    if (s) await this.d.vault.removeInternal(s.secretId).catch(() => undefined);
    await deleteSetting(this.d.db, "elevenlabs");
    return { connected: false };
  }

  /** The voices this account can use through the API: its own, and ElevenLabs' default ones. */
  async voices(): Promise<ElevenLabsVoice[]> {
    const key = await this.key("list ElevenLabs voices for a trailer");
    const out: ElevenLabsVoice[] = [];
    let token: string | undefined;
    for (let page = 0; page < 5; page++) {
      const q = new URLSearchParams({
        page_size: "100",
        ...(token ? { next_page_token: token } : {}),
      });
      const r = (await (await this.call(key, `/v2/voices?${q}`)).json()) as {
        voices?: VoiceRow[];
        has_more?: boolean;
        next_page_token?: string | null;
      };
      for (const v of r.voices ?? []) {
        if (!v.voice_id || v.category === "famous") continue;
        const l = v.labels ?? {};
        const hint = [l.description ?? l.descriptive, l.gender, l.accent, l.age, l.use_case]
          .filter((x): x is string => !!x)
          .map((x) => x.replace(/[_-]/g, " "))
          .join(", ");
        out.push({
          id: v.voice_id,
          name: (v.name ?? "Voice").slice(0, 60),
          ...(hint ? { hint: hint.slice(0, 120) } : {}),
          ...(v.preview_url ? { previewUrl: v.preview_url } : {}),
          mine: v.category !== "premade",
        });
      }
      if (!r.has_more || !r.next_page_token) break;
      token = r.next_page_token;
    }
    return out;
  }

  /** One line read aloud, as MP3 bytes (the free plan's format). */
  async speak(text: string, voiceId: string, speed = 0.95): Promise<Buffer> {
    if (!/^[A-Za-z0-9]{8,40}$/.test(voiceId))
      throw new ElevenLabsError("That ElevenLabs voice isn't one Hearth knows.", 400);
    const key = await this.key("read a trailer voiceover line");
    const res = await this.call(key, `/v1/text-to-speech/${voiceId}?output_format=mp3_44100_128`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "audio/mpeg" },
      body: JSON.stringify({
        text: text.slice(0, 1000),
        model_id: ELEVEN_MODEL,
        // A narrator: some life in it (lower stability, a little style), clear and close.
        voice_settings: {
          stability: 0.4,
          similarity_boost: 0.75,
          style: 0.35,
          use_speaker_boost: true,
          speed: Math.min(1.2, Math.max(0.7, speed)),
        },
      }),
    });
    const audio = Buffer.from(await res.arrayBuffer());
    if (audio.length < 100) throw new ElevenLabsError("ElevenLabs sent back no sound. Try again.");
    return audio;
  }
}

/** Connecting ElevenLabs from Studio: the key goes in once and is never sent back. */
export function registerElevenLabsRoutes(app: FastifyInstance, eleven: ElevenLabs) {
  const owner = (request: { session?: unknown }) => {
    if (!request.session) throw new ForbiddenAuthError("Sign in to do this.");
  };
  const failing = (e: unknown, reply: FastifyReply) => {
    if (e instanceof ElevenLabsError) return reply.code(e.status).send({ message: e.message });
    throw e;
  };
  app.get("/api/premieres/elevenlabs", async (request) => {
    owner(request);
    return eleven.status();
  });
  app.put("/api/premieres/elevenlabs", async (request, reply) => {
    owner(request);
    const b = z
      .object({ key: z.string().min(1).max(400) })
      .strict()
      .parse(request.body);
    try {
      return await eleven.connect(b.key);
    } catch (e) {
      return failing(e, reply);
    }
  });
  app.delete("/api/premieres/elevenlabs", async (request) => {
    owner(request);
    return eleven.disconnect();
  });
  app.get("/api/premieres/elevenlabs/voices", async (request, reply) => {
    owner(request);
    try {
      return { voices: await eleven.voices() };
    } catch (e) {
      return failing(e, reply);
    }
  });
}
