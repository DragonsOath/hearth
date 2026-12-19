/**
 * Device voice (12-19, the owner: "Hearth must stay usable on a weak laptop"): the browser or
 * phone the owner is listening on speaks Ember's replies with its own built-in voices, so the
 * Hearth machine makes no audio at all and nothing is paid for. The default for voice chat in the
 * browser and the phone app. Hearth's own voice (Kokoro) stays for speakers, Home Assistant,
 * devices without voices, and anyone who wants Ember's one consistent voice.
 *
 * The choice is per device (each has its own voices), kept in this browser's storage.
 *
 * Privacy: a voice the browser marks as not local (localService false; usually named "Online" or
 * "Natural") is made on the browser maker's servers, so the words leave this device. Hearth
 * prefers on-device voices and labels the others.
 */

export type VoiceSource = "device" | "hearth";

export interface DeviceVoiceSetting {
  source: VoiceSource;
  /** The chosen voice (its voiceURI), or none for the best on-device English voice. */
  voice?: string;
  /** Speaking speed, 0.8 to 1.4. */
  rate?: number;
}

const KEY = "hearth.deviceVoice";

export function canSpeakOnDevice(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

export function deviceVoiceSetting(): DeviceVoiceSetting {
  let saved: Partial<DeviceVoiceSetting> = {};
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<DeviceVoiceSetting>;
  } catch {
    /* private window or blocked storage: the default */
  }
  const source: VoiceSource =
    saved.source === "hearth" || saved.source === "device"
      ? saved.source
      : canSpeakOnDevice()
        ? "device"
        : "hearth";
  return {
    source: source === "device" && !canSpeakOnDevice() ? "hearth" : source,
    ...(saved.voice ? { voice: saved.voice } : {}),
    ...(saved.rate ? { rate: saved.rate } : {}),
  };
}

export function saveDeviceVoice(next: DeviceVoiceSetting) {
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* not kept, still used for this visit */
  }
  window.dispatchEvent(new Event("hearth-device-voice"));
}

/** This device's voices, once the browser has listed them (some list them a moment later). */
export function deviceVoices(): Promise<SpeechSynthesisVoice[]> {
  if (!canSpeakOnDevice()) return Promise.resolve([]);
  const now = speechSynthesis.getVoices();
  if (now.length) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = () => resolve(speechSynthesis.getVoices());
    speechSynthesis.addEventListener("voiceschanged", done, { once: true });
    window.setTimeout(done, 1500);
  });
}

/** Made on this device, or by the browser maker's servers (the words leave the device). */
export function isOnlineVoice(v: SpeechSynthesisVoice): boolean {
  return !v.localService || /\b(online|natural)\b/i.test(v.name);
}

/** The voice to use: the chosen one, else the best on-device voice in the page's language. */
export function pickVoice(
  voices: SpeechSynthesisVoice[],
  chosen?: string,
  lang = typeof navigator !== "undefined" ? navigator.language : "en-US",
): SpeechSynthesisVoice | null {
  const mine = chosen ? voices.find((v) => v.voiceURI === chosen) : undefined;
  if (mine) return mine;
  const base = lang.split("-")[0]!.toLowerCase();
  const same = voices.filter((v) => v.lang.toLowerCase().startsWith(base));
  const local = same.filter((v) => !isOnlineVoice(v));
  return local.find((v) => v.default) ?? local[0] ?? same[0] ?? voices[0] ?? null;
}

/** Says one sentence with this device's voice; resolves when it has been said (or failed). */
export async function speakOnDevice(text: string, setting = deviceVoiceSetting()): Promise<void> {
  if (!canSpeakOnDevice() || !text.trim()) return;
  const voice = pickVoice(await deviceVoices(), setting.voice);
  return new Promise<void>((resolve) => {
    try {
      const u = new SpeechSynthesisUtterance(text);
      if (voice) {
        u.voice = voice;
        u.lang = voice.lang;
      }
      u.rate = setting.rate ?? 1.05;
      // Some browsers never fire onend for a long line: give up after a generous while.
      const t = window.setTimeout(resolve, 4000 + text.length * 120);
      u.onend = u.onerror = () => {
        window.clearTimeout(t);
        resolve();
      };
      speechSynthesis.speak(u);
    } catch {
      resolve();
    }
  });
}

export function stopDeviceVoice() {
  try {
    if (canSpeakOnDevice()) speechSynthesis.cancel();
  } catch {
    /* nothing playing */
  }
}
