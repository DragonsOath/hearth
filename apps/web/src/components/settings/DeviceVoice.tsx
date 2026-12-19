import { useEffect, useState } from "react";
import {
  canSpeakOnDevice,
  deviceVoices,
  deviceVoiceSetting,
  isOnlineVoice,
  pickVoice,
  saveDeviceVoice,
  speakOnDevice,
  stopDeviceVoice,
  type DeviceVoiceSetting,
} from "../../lib/device-voice";
import { Button, Tag } from "../ui";

/**
 * Settings, Ember, Voice: who speaks Ember's replies on this device (12-19). Device voice is the
 * default: this browser or phone speaks with its own voices, so the Hearth machine does no work
 * and nothing is paid for. Hearth's voice is Ember's one consistent voice, made on Hearth.
 */
export function DeviceVoiceSetting({ aiName = "Ember" }: { aiName?: string }) {
  const [setting, setSetting] = useState<DeviceVoiceSetting>(() => deviceVoiceSetting());
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [playing, setPlaying] = useState(false);
  const can = canSpeakOnDevice();
  useEffect(() => {
    let on = true;
    void deviceVoices().then((v) => on && setVoices(v));
    return () => {
      on = false;
      stopDeviceVoice();
    };
  }, []);
  const update = (next: DeviceVoiceSetting) => {
    setSetting(next);
    saveDeviceVoice(next);
  };
  const lang = (navigator.language || "en").split("-")[0]!.toLowerCase();
  const listed = voices
    .filter((v) => v.lang.toLowerCase().startsWith(lang))
    .sort(
      (a, b) => Number(isOnlineVoice(a)) - Number(isOnlineVoice(b)) || a.name.localeCompare(b.name),
    );
  const current = pickVoice(voices, setting.voice);
  const sample = async () => {
    if (playing) {
      stopDeviceVoice();
      setPlaying(false);
      return;
    }
    setPlaying(true);
    await speakOnDevice(`Hi, I'm ${aiName}. This is how I'll sound on this device.`, {
      ...setting,
      source: "device",
    });
    setPlaying(false);
  };
  const device = setting.source === "device";
  return (
    <fieldset className="mb-6" data-testid="device-voice">
      <legend className="mb-2 text-[0.85rem] text-ink">Who speaks on this device</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        <label
          className={
            "flex min-h-11 cursor-pointer gap-3 rounded-xl border p-4 " +
            (device ? "border-gold bg-gold/10" : "border-line-strong hover:border-gold/60") +
            (can ? "" : " opacity-60")
          }
        >
          <input
            type="radio"
            name="device-voice-source"
            checked={device}
            disabled={!can}
            onChange={() => update({ ...setting, source: "device" })}
            className="mt-1 h-4 w-4 accent-[var(--color-gold)]"
            data-testid="device-voice-device"
          />
          <span>
            <span className="flex flex-wrap items-center gap-2 text-[0.95rem] text-ink">
              This device&apos;s voice <Tag>Default</Tag>
            </span>
            <span className="block text-[0.82rem] leading-relaxed text-muted">
              This browser or phone speaks {aiName}&apos;s replies with its own voices. Fastest, no
              work for your Hearth computer, free.
              {!can && " This browser has no voices of its own."}
            </span>
          </span>
        </label>
        <label
          className={
            "flex min-h-11 cursor-pointer gap-3 rounded-xl border p-4 " +
            (!device ? "border-gold bg-gold/10" : "border-line-strong hover:border-gold/60")
          }
        >
          <input
            type="radio"
            name="device-voice-source"
            checked={!device}
            onChange={() => update({ ...setting, source: "hearth" })}
            className="mt-1 h-4 w-4 accent-[var(--color-gold)]"
            data-testid="device-voice-hearth"
          />
          <span>
            <span className="text-[0.95rem] text-ink">Hearth&apos;s voice</span>
            <span className="block text-[0.82rem] leading-relaxed text-muted">
              {aiName}&apos;s own voice, the same everywhere, made by your Hearth computer (set
              below). Slower on a basic computer. Speakers and Home Assistant always use it.
            </span>
          </span>
        </label>
      </div>
      {device && can && (
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="device-voice-pick" className="mb-1 block text-[0.78rem] text-muted">
              Voice
            </label>
            <select
              id="device-voice-pick"
              value={current?.voiceURI ?? ""}
              onChange={(e) => update({ ...setting, voice: e.target.value || undefined })}
              className="min-h-11 rounded-lg border border-line-strong bg-panel px-3 text-[0.88rem] text-ink"
              data-testid="device-voice-pick"
            >
              {listed.length === 0 && <option value="">This device&apos;s default</option>}
              {listed.map((v) => (
                <option key={v.voiceURI} value={v.voiceURI}>
                  {v.name}
                  {isOnlineVoice(v) ? " (online)" : ""}
                </option>
              ))}
            </select>
          </div>
          <Button tone="quiet" onClick={() => void sample()} data-testid="device-voice-sample">
            {playing ? "Stop" : "Hear a sample"}
          </Button>
        </div>
      )}
      {device && can && (
        <p className="mt-2 text-[0.78rem] leading-relaxed text-faint">
          Voices marked online (often named &quot;Online&quot; or &quot;Natural&quot;) are made by
          your browser maker&apos;s servers, so the words of {aiName}&apos;s replies leave this
          device. The others are made on this device and nothing leaves it.
          {current && isOnlineVoice(current) && " The voice chosen now is an online one."}
        </p>
      )}
    </fieldset>
  );
}
