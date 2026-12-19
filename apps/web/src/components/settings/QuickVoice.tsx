import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../data/api";
import { Button, Tag } from "../ui";

interface QuickVoice {
  on: boolean;
  ollamaModel?: string;
  suggestedOllama: { model: string; why: string };
}

/**
 * Settings, Ember, Voice: quick answers for spoken questions (12-19). On (the default), a spoken
 * question goes to the chosen AI's fastest model with read-only lookups, and anything that needs
 * real work is handed to the main model. Off: every spoken question uses the main model.
 */
export function QuickVoiceSetting({ aiName = "Ember" }: { aiName?: string }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["voice-quick"],
    queryFn: () => api<QuickVoice>("GET", "/api/voice/quick"),
  });
  const save = useMutation({
    mutationFn: (body: { on: boolean; ollamaModel?: string }) =>
      api<QuickVoice>("PUT", "/api/voice/quick", body),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["voice-quick"] }),
  });
  // What is typed, until saved; the saved model otherwise.
  const [draft, setDraft] = useState<string | null>(null);
  if (!q.data) return null;
  const s = q.data;
  const model = draft ?? s.ollamaModel ?? "";
  return (
    <fieldset className="mb-6" data-testid="voice-quick">
      <legend className="mb-2 text-[0.85rem] text-ink">Quick answers when you talk</legend>
      <label className="flex min-h-11 cursor-pointer items-start gap-3">
        <input
          type="checkbox"
          checked={s.on}
          disabled={save.isPending}
          onChange={(e) => save.mutate({ on: e.target.checked, ollamaModel: s.ollamaModel })}
          className="mt-1 h-4 w-4 accent-[var(--color-gold)]"
          data-testid="voice-quick-on"
        />
        <span className="text-[0.85rem] leading-relaxed text-muted">
          <span className="text-ink">Answer spoken questions with the fastest model</span>{" "}
          <Tag>On by default</Tag>
          <span className="block">
            {aiName} answers what you ask out loud with your AI&apos;s quickest model (Haiku for
            Claude Code, less thinking for Codex, a small model for Ollama), looking things up
            read-only. Anything that needs a plan or a change goes to your main model at once, and
            changes still wait for your OK. Off: every spoken question uses your main model.
          </span>
        </span>
      </label>
      {s.on && (
        <div className="mt-3 pl-7">
          <label htmlFor="voice-quick-ollama" className="mb-1 block text-[0.78rem] text-muted">
            Small Ollama model for voice (only if you use Ollama)
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              id="voice-quick-ollama"
              value={model}
              maxLength={120}
              placeholder={s.suggestedOllama.model}
              onChange={(e) => setDraft(e.target.value)}
              className="min-h-11 rounded-lg border border-line-strong bg-panel px-3 text-[0.88rem] text-ink"
            />
            <Button
              tone="quiet"
              disabled={save.isPending || model === (s.ollamaModel ?? "")}
              onClick={() =>
                save.mutate(
                  { on: true, ollamaModel: model.trim() },
                  { onSuccess: () => setDraft(null) },
                )
              }
            >
              Save
            </Button>
          </div>
          <p className="mt-1 text-[0.78rem] text-faint">
            Suggested: {s.suggestedOllama.model} ({s.suggestedOllama.why}). Your big model stays for
            real work. Get it in Settings, Ember, Ollama first. Empty: voice uses your main Ollama
            model.
          </p>
        </div>
      )}
      {save.error && (
        <p role="alert" className="mt-2 text-[0.78rem] text-bad">
          {(save.error as Error).message}
        </p>
      )}
    </fieldset>
  );
}
