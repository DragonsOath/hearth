/**
 * Who speaks Ember's replies on this device. Hearth's voice, Ember's own voice made by the Hearth
 * computer (Standard or Advanced), is the default for everyone (12-23, the owner heard Microsoft
 * David instead of Ember: the browsers' built-in voices "sound horrible and robotic", "don't even
 * offer those other voices").
 *
 * Device voice (12-19): the browser or phone speaks with its own built-in voices. It is no longer
 * offered as a choice. It stays for two cases only: someone who picked it before 12-23 keeps it
 * (until they switch to Hearth's voice in Settings), and it is the last resort when Hearth's voice
 * cannot speak at all, so Ember is never mute (the chat says why when that happens).
 *
 * The choice is per device, kept in this browser's storage. A saved "device" is an explicit pick:
 * nothing ever saved one by default, so a device with no saved choice uses Hearth's voice.
 *
 * Privacy: a voice the browser marks as not local (localService false; usually named "Online" or
 * "Natural") is made on the browser maker's servers, so the words leave this device. Hearth
 * prefers on-device voices.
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
  // Only an explicit, saved pick of the device's voice keeps it; everyone else hears Hearth's.
  const source: VoiceSource = saved.source === "device" && canSpeakOnDevice() ? "device" : "hearth";
  return {
    source,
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
