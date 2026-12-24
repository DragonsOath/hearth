import { useState } from "react";
import {
  canSpeakOnDevice,
  deviceVoiceSetting,
  saveDeviceVoice,
  stopDeviceVoice,
  type DeviceVoiceSetting,
} from "../../lib/device-voice";
import { Button } from "../ui";

/**
 * Settings, Ember, Voice: who speaks Ember's replies on this device. Hearth's voice, Ember's own,
 * for everyone (12-23, the owner: the browsers' built-in voices "sound horrible and robotic",
 * "don't even offer those other voices"), so there is no choice to show. One line only when this
 * device isn't hearing Hearth's voice:
 * - it picked this device's voice before 12-23: it keeps it, with one button back to Hearth's;
 * - Hearth's voice isn't ready: this device's voice fills in until it is, so Ember isn't mute.
 */
export function DeviceVoiceNotice({
  aiName = "Ember",
  hearthReady,
}: {
  aiName?: string;
  /** Whether the Hearth computer can speak (a voice is set up there). */
  hearthReady: boolean;
}) {
  const [setting, setSetting] = useState<DeviceVoiceSetting>(() => deviceVoiceSetting());
  const own = `${aiName}'s own voice`;
  if (setting.source === "device")
    return (
      <div
        className="mb-6 flex flex-wrap items-center gap-3 rounded-xl border border-line-strong p-4"
        data-testid="device-voice"
      >
        <p className="min-w-0 flex-1 text-[0.85rem] leading-relaxed text-muted">
          This device reads {aiName}&apos;s replies with its own built-in voice, chosen earlier.{" "}
          {own}, made by your Hearth computer, sounds the same everywhere.
        </p>
        <Button
          tone="quiet"
          onClick={() => {
            stopDeviceVoice();
            const next: DeviceVoiceSetting = { source: "hearth" };
            saveDeviceVoice(next);
            setSetting(next);
          }}
          data-testid="device-voice-hearth"
        >
          Use {own}
        </Button>
      </div>
    );
  if (!hearthReady && canSpeakOnDevice())
    return (
      <p className="mb-6 text-[0.82rem] leading-relaxed text-faint" data-testid="device-voice">
        Your Hearth computer can&apos;t speak yet, so this device&apos;s built-in voice stands in
        for {aiName} until it can.
      </p>
    );
  return null;
}
