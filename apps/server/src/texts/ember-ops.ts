import { z } from "zod";
import {
  REQUEST_LINE_PHONE_STEPS,
  REQUEST_LINE_SETTING_NAMES,
  TEXT_REQUEST_WORDING,
  TEXT_REQUEST_WORDING_NAMES,
  isPersonNumber,
  normalizePhone,
  readingWords,
  samePhone,
  showPhone,
  type JobStepInput,
  type RequestLineSettings,
  type RequestLineSetup,
  type SettingChange,
  type TextRequestWording,
} from "@dragon-control/core";
import type { PlannedStep, StepOutcome, StepRun } from "../jobs/operations";
import type { TextRequests } from "./service";

/**
 * Ember setting up and changing the Request line (the owner, 12-25: "Can Ember set this up?
 * Because if she can't, she should be able to"). Hearth's rule is approval, not incapability: what
 * the owner can do on Settings, Request line, Ember does through a plan they approve.
 *
 * - `setup()` is what Ember may read (GET /api/request-line): what is ready, what is missing, who
 *   can ask and how it is set. Never a text's words, a request, or the phone's key. A text is
 *   something a stranger may have written, so it is never shown to an AI that can act.
 * - The `request-line` plan step makes one change: add or remove a person, or set switches, the
 *   server's name and the words. It always waits for the owner, whatever Autonomy says.
 * - Never through this door, said in words when asked: approving or declining a text request
 *   (the owner's alone), the phone's key and pairing (done on the phone itself), and linking the
 *   owner's Discord account (they press the button in Discord).
 */

const WORDING_KEYS = Object.keys(TEXT_REQUEST_WORDING) as (keyof TextRequestWording)[];

/** The settings a plan may set: every switch and word on the page, and nothing else. */
const SETTINGS = z
  .object({
    enabled: z.boolean().optional(),
    mode: z.enum(["line", "own"]).optional(),
    askQuestions: z.boolean().optional(),
    confirmTitle: z.boolean().optional(),
    answerHave: z.boolean().optional(),
    declineReply: z.boolean().optional(),
    tellWhenReady: z.boolean().optional(),
    readyPicture: z.boolean().optional(),
    serverName: z.string().max(60).optional(),
    ownerPhone: z.string().max(30).optional(),
    approveByText: z.boolean().optional(),
    wording: z
      .object(
        Object.fromEntries(WORDING_KEYS.map((k) => [k, z.string().max(400).optional()])) as Record<
          keyof TextRequestWording,
          z.ZodOptional<z.ZodString>
        >,
      )
      .strict()
      .optional(),
  })
  .strict();
type SettingsPatch = z.infer<typeof SETTINGS>;

const YOURS_ALONE: [RegExp, string][] = [
  [
    /approv|declin|decid|allow|block|retry|dismiss/,
    "Answering a text request (approve, decline, allow or block a number) is the owner's alone: they use the card on Home or in Settings, Request line.",
  ],
  [
    /phone|key|pair|connect|relay/,
    "The phone is connected on the phone itself (Use this phone, in the Hearth app), and its key is never given to an AI. Tell the owner the steps instead.",
  ],
  [
    /discord|link/,
    "Linking the owner's Discord account is theirs to do: they press Send the button in Settings, Request line, then This is me in Discord.",
  ],
  [/test|simulat|send|text/, "Sending a text, or a test text, is the owner's to do on the page."],
];

const clean = (v: unknown, max: number) =>
  String(v ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
const onOff = (v: boolean) => (v ? "on" : "off");
const MODE_WORDS = { line: "A phone just for requests", own: "My own phone" } as const;

export interface RequestLineOpsDeps {
  texts: TextRequests;
  /** Hearth's quiet hours setting (it holds the owner's notices until morning). */
  quietHours?: () => Promise<boolean>;
}

export class RequestLineOperations {
  constructor(private readonly deps: RequestLineOpsDeps) {}

  private get texts() {
    return this.deps.texts;
  }

  /** The Request line as Ember may see it. Built from the owner's page, minus every text. */
  async setup(): Promise<RequestLineSetup> {
    const [view, waiting] = await Promise.all([this.texts.view(), this.texts.waiting()]);
    const { enabled, mode, wording, ...settings } = view.settings;
    const allowed = view.people.filter((p) => p.status === "allowed");
    const ready: string[] = [];
    const missing: string[] = [];
    (view.requestApp ? ready : missing).push(
      view.requestApp
        ? `Requests go through ${view.requestApp.name}.`
        : "No request app is connected yet. Connect Seerr, Overseerr or Jellyseerr first.",
    );
    (view.phone?.online ? ready : missing).push(
      view.phone
        ? view.phone.online
          ? `${view.phone.name} is connected.`
          : `${view.phone.name} is connected but not answering right now.`
        : "No phone is connected yet. Only the owner can do that, on the phone (see phone.steps).",
    );
    // Plain texts only is most of the way to nothing: most messages today are chat messages.
    if (view.phone && !readingWords(view.phone.paths).all)
      missing.push(`${readingWords(view.phone.paths).text} Only the owner can, on the phone.`);
    (allowed.length ? ready : missing).push(
      allowed.length
        ? `${allowed.length} ${allowed.length === 1 ? "person" : "people"} can ask.`
        : "Nobody is on the list yet.",
    );
    (enabled ? ready : missing).push(
      enabled ? "The Request line is on." : "The Request line is off: no text is read or sent.",
    );
    // Not a blocker either way: without an AI the plain rules still catch plain asks.
    ready.push(
      view.ai
        ? "Ember's AI reads the texts the plain rules cannot."
        : "No AI is connected, so only plain asks like 'can you get Dune' are caught. That still works.",
    );
    return {
      on: enabled,
      mode,
      ready,
      missing,
      phone: {
        connected: Boolean(view.phone),
        ...(view.phone
          ? {
              name: view.phone.name,
              online: view.phone.online,
              reading: readingWords(view.phone.paths).text,
            }
          : {}),
        steps: REQUEST_LINE_PHONE_STEPS,
      },
      people: allowed.map((p) => ({ name: p.name, phone: showPhone(p.phone) })),
      blocked: view.people.length - allowed.length,
      // Not the ones already on the list under the same name.
      couldAdd: view.suggestions
        .map((s) => s.name)
        .filter((n) => !allowed.some((p) => p.name.toLowerCase() === n.toLowerCase())),
      waiting: waiting.length,
      settings: {
        ...settings,
        ownerPhone: settings.ownerPhone ? showPhone(settings.ownerPhone) : "",
      },
      wording,
      server: { name: view.serverName, detected: view.serverDetected },
      approveFromAMessage: {
        discordBot: view.discord.available,
        discordLinked: Boolean(view.discord.approver),
        byText: settings.approveByText,
      },
      quietHours: (await this.deps.quietHours?.().catch(() => true)) ?? true,
      rules: [
        'Change it with propose_job: one request-line step per change (serviceId "hearth"), all in ONE plan the owner approves. params.what: add-person (name, phone), remove-person (name or phone), or set (settings: JSON of any of enabled, mode line|own, askQuestions, confirmTitle, answerHave, declineReply, tellWhenReady, readyPicture, serverName, ownerPhone, approveByText, wording {approved, declined, available, requested, ready, bannerTop, bannerLabel, haveTop, haveLabel}).',
        "Quiet hours are a Hearth setting: a hearth-api-call step, PATCH /api/settings {quietHours}.",
        "The owner's alone, never yours: approving or declining a text request, allowing or blocking an unknown number, connecting the phone (give them phone.steps), linking their Discord account, and reading what people texted.",
        "Ask the owner for a person's mobile number; never guess one.",
      ],
    };
  }

  private refused(label: string, why: string): PlannedStep {
    return {
      label,
      serviceName: "Request line",
      changes: true,
      policy: "refuse",
      policyReason: why,
    };
  }

  private planned(label: string, params: PlannedStep["params"], settings: SettingChange[]) {
    return {
      label,
      serviceName: "Request line",
      changes: true,
      policy: "approve-first" as const,
      policyReason: "The Request line is changed only with your approval.",
      params,
      change: { summary: label, settings },
    } satisfies PlannedStep;
  }

  /** The settings a step asks for, read from its JSON; a string when they cannot be used. */
  private patch(raw: unknown): SettingsPatch | string {
    let json: unknown;
    try {
      json = typeof raw === "string" ? JSON.parse(raw) : raw;
    } catch {
      return 'params.settings must be JSON, such as {"enabled": true}.';
    }
    const parsed = SETTINGS.safeParse(json);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const key =
        issue?.code === "unrecognized_keys" ? issue.keys.join(", ") : issue?.path.join(".");
      return `Not a Request line setting: ${key || "unreadable"}. The settings are ${Object.keys(SETTINGS.shape).join(", ")}; wording has ${WORDING_KEYS.join(", ")}.`;
    }
    return parsed.data;
  }

  /** What a settings change would do, against what is saved now. Unchanged values are dropped. */
  private async settingsChange(patch: SettingsPatch): Promise<
    | { refuse: string }
    | {
        apply: Partial<RequestLineSettings>;
        settings: SettingChange[];
        label: string;
      }
  > {
    const view = await this.texts.view();
    const now = view.settings;
    const apply: Partial<RequestLineSettings> = {};
    const settings: SettingChange[] = [];
    const flags = [
      "enabled",
      "askQuestions",
      "confirmTitle",
      "answerHave",
      "declineReply",
      "tellWhenReady",
      "readyPicture",
      "approveByText",
    ] as const;
    let ownerPhone = now.ownerPhone;
    if (patch.ownerPhone !== undefined) {
      const next = normalizePhone(patch.ownerPhone);
      if (next && !isPersonNumber(next))
        return { refuse: "The owner's own number doesn't look like a mobile number." };
      if (next !== now.ownerPhone) {
        apply.ownerPhone = next;
        ownerPhone = next;
        settings.push({
          name: REQUEST_LINE_SETTING_NAMES.ownerPhone,
          before: now.ownerPhone ? showPhone(now.ownerPhone) : "none",
          after: next ? showPhone(next) : "none",
        });
      }
    }
    const mode = patch.mode ?? now.mode;
    if (patch.mode !== undefined && patch.mode !== now.mode) {
      apply.mode = patch.mode;
      settings.push({
        name: REQUEST_LINE_SETTING_NAMES.mode,
        before: MODE_WORDS[now.mode],
        after: MODE_WORDS[patch.mode],
      });
    }
    for (const k of flags) {
      const v = patch[k];
      if (v === undefined || v === now[k]) continue;
      apply[k] = v;
      settings.push({
        name: REQUEST_LINE_SETTING_NAMES[k],
        before: onOff(now[k]),
        after: onOff(v),
      });
    }
    if (apply.mode === "own" && now.approveByText && patch.approveByText !== true) {
      // The page does the same: on the owner's own phone, a YES would be a text to themselves.
      settings.push({
        name: REQUEST_LINE_SETTING_NAMES.approveByText,
        before: "on",
        after: "off (it works only with a phone just for requests)",
      });
    }
    if (apply.approveByText) {
      // The same rule the page keeps: a number to trust, and a line that is not the owner's own.
      if (!ownerPhone)
        return {
          refuse:
            "Approving by text needs the owner's own mobile number first (settings.ownerPhone). Ask them for it.",
        };
      if (mode === "own")
        return {
          refuse:
            "Approving by text works only with a phone just for requests: on the owner's own phone, their YES would be a text to themselves.",
        };
      settings.push({
        name: "Note",
        before: "",
        after:
          "YES or NO from that number answers the newest request. A text's sender can be faked by someone determined, so this is off unless you turn it on.",
      });
    }
    if (patch.serverName !== undefined) {
      const next = clean(patch.serverName, 40);
      if (next !== now.serverName) {
        apply.serverName = next;
        settings.push({
          name: REQUEST_LINE_SETTING_NAMES.serverName,
          before: now.serverName || `${view.serverDetected.name} (the server's own name)`,
          after: next || `${view.serverDetected.name} (the server's own name)`,
        });
      }
    }
    const wording: Partial<TextRequestWording> = {};
    for (const k of WORDING_KEYS) {
      const v = patch.wording?.[k];
      if (v === undefined) continue;
      // Emptied: Hearth's own words come back, as on the page.
      const next = clean(v, 240) || TEXT_REQUEST_WORDING[k];
      if (next === now.wording[k]) continue;
      wording[k] = next;
      settings.push({
        name: `Words: ${TEXT_REQUEST_WORDING_NAMES[k]}`,
        before: now.wording[k],
        after: next,
      });
    }
    if (Object.keys(wording).length) apply.wording = wording as TextRequestWording;
    if (!Object.keys(apply).length) return { refuse: "The Request line is already set that way." };
    if (apply.enabled === true) {
      const lacks = [
        ...(view.phone ? [] : ["no phone is connected yet (you do that on the phone)"]),
        ...(view.requestApp ? [] : ["no request app is connected"]),
      ];
      if (lacks.length)
        settings.push({
          name: "Note",
          before: "",
          after: `It can be on now, but texts become requests only once this is done: ${lacks.join("; ")}.`,
        });
    }
    const real = settings.filter((x) => x.name !== "Note");
    const label =
      real.length === 1 && apply.enabled !== undefined
        ? `Request line: turn it ${onOff(apply.enabled)}`
        : real.length === 1
          ? `Request line: change "${real[0]!.name.replace(/^Words: /, "the words, ")}"`
          : `Request line: change ${real.length} settings`;
    return { apply, settings, label };
  }

  private async person(p: NonNullable<JobStepInput["params"]>) {
    const view = await this.texts.view();
    const allowed = view.people.filter((x) => x.status === "allowed");
    const id = clean(p.id, 80);
    const phone = normalizePhone(clean(p.phone, 40));
    const name = clean(p.name, 60).toLowerCase();
    const hits = id
      ? allowed.filter((x) => x.id === id)
      : phone
        ? allowed.filter((x) => samePhone(x.phone, phone))
        : name
          ? allowed.filter((x) => x.name.toLowerCase() === name)
          : [];
    return { view, hits };
  }

  async plan(step: JobStepInput): Promise<PlannedStep> {
    const p = step.params ?? {};
    const what = clean(p.what, 40).toLowerCase();
    if (what === "add-person") {
      const name = clean(p.name, 60);
      const phone = normalizePhone(clean(p.phone, 40));
      const label = `Request line: let ${name || "someone"} ask by text`;
      if (!name) return this.refused(label, "Give the person a name (params.name).");
      if (!isPersonNumber(phone))
        return this.refused(
          label,
          "That doesn't look like a mobile number. Ask the owner for the full number, like 555 010 2233 (params.phone).",
        );
      const view = await this.texts.view();
      const same = view.people.find((x) => samePhone(x.phone, phone));
      if (same?.status === "allowed")
        return this.refused(label, `${same.name} already has that number.`);
      // A Shared Vault person by that name is the same person: linked, as one tap on the page does.
      const vault = view.suggestions.find((s) => s.name.toLowerCase() === name.toLowerCase());
      return this.planned(
        label,
        {
          what,
          name,
          phone,
          ...(vault ? { vaultPersonId: vault.vaultPersonId } : {}),
        },
        [
          {
            name: "Who can ask",
            before: same ? `${showPhone(phone)} is blocked` : "not on the list",
            after: `${name}, ${showPhone(phone)}${vault ? " (your Shared Vault person)" : ""}`,
          },
          {
            name: "Note",
            before: "",
            after: `Texts from ${showPhone(phone)} that ask for a movie or show become requests for you to approve. Nothing is requested without you.`,
          },
        ],
      );
    }
    if (what === "remove-person") {
      const { hits } = await this.person(p);
      const said = clean(p.name, 60) || showPhone(normalizePhone(clean(p.phone, 40))) || "someone";
      const label = `Request line: take ${hits[0]?.name ?? said} off the list`;
      if (!hits.length) return this.refused(label, `${said} is not on the list.`);
      if (hits.length > 1)
        return this.refused(
          label,
          `${hits.length} people are called ${hits[0]!.name}: say which number (params.phone).`,
        );
      const who = hits[0]!;
      return this.planned(label, { what, id: who.id, name: who.name, phone: who.phone }, [
        {
          name: "Who can ask",
          before: `${who.name}, ${showPhone(who.phone)}`,
          after: "not on the list: their texts get no reply",
        },
      ]);
    }
    if (what === "set") {
      const patch = this.patch(p.settings);
      if (typeof patch === "string") return this.refused("Request line: change settings", patch);
      const change = await this.settingsChange(patch);
      if ("refuse" in change) return this.refused("Request line: change settings", change.refuse);
      return this.planned(
        change.label,
        { what, settings: JSON.stringify(change.apply) },
        change.settings,
      );
    }
    const label = "Request line";
    const yours = YOURS_ALONE.find(([re]) => re.test(what));
    return this.refused(
      label,
      yours?.[1] ?? "params.what must be add-person, remove-person or set (GET /api/request-line).",
    );
  }

  async run(step: StepRun): Promise<StepOutcome> {
    // Checked again as it is now: the list and the settings may have changed since the approval.
    const planned = await this.plan(step);
    const p = step.params ?? {};
    const what = clean(p.what, 40).toLowerCase();
    try {
      if (what === "add-person") {
        const phone = normalizePhone(clean(p.phone, 40));
        const name = clean(p.name, 60);
        const before = (await this.texts.view()).people.find((x) => samePhone(x.phone, phone));
        if (before?.status === "allowed")
          return {
            ok: before.name === name,
            stale: before.name !== name,
            verified: before.name === name,
            result:
              before.name === name
                ? `${name} is already on the list with ${showPhone(phone)}.`
                : `Nothing was changed: ${showPhone(phone)} now belongs to ${before.name}.`,
          };
        if (planned.policy === "refuse") return { ok: false, result: planned.policyReason };
        const vaultPersonId = clean(p.vaultPersonId, 80);
        await this.texts.addPerson({ name, phone, ...(vaultPersonId ? { vaultPersonId } : {}) });
        const after = (await this.texts.view()).people.find((x) => samePhone(x.phone, phone));
        const ok = after?.status === "allowed" && after.name === name;
        return {
          ok,
          verified: ok,
          result: ok
            ? `${name} can ask by text from ${showPhone(phone)} (read back from the list).`
            : `${name} was not found on the list afterwards.`,
        };
      }
      if (what === "remove-person") {
        const id = clean(p.id, 80);
        const who = (await this.texts.view()).people.find((x) => x.id === id);
        if (!who || who.status !== "allowed")
          return {
            ok: false,
            stale: true,
            result: `Nothing was changed: ${clean(p.name, 60) || "that person"} is no longer on the list.`,
          };
        await this.texts.removePerson(id);
        const gone = !(await this.texts.view()).people.some((x) => x.id === id);
        return {
          ok: gone,
          verified: gone,
          result: gone
            ? `${who.name} is off the list (read back): their texts get no reply now.`
            : `${who.name} is still on the list.`,
        };
      }
      if (what === "set") {
        const patch = this.patch(p.settings);
        if (typeof patch === "string") return { ok: false, result: patch };
        const change = await this.settingsChange(patch);
        if ("refuse" in change)
          return change.refuse.startsWith("The Request line is already set")
            ? { ok: true, verified: true, result: change.refuse }
            : { ok: false, result: change.refuse };
        const saved = await this.texts.saveSettings(change.apply);
        const { wording, ...flat } = change.apply;
        const kept =
          (Object.keys(flat) as (keyof typeof flat)[]).every((k) => saved[k] === flat[k]) &&
          (Object.keys(wording ?? {}) as (keyof TextRequestWording)[]).every(
            (k) => saved.wording[k] === wording![k],
          );
        const names = change.settings.filter((x) => x.name !== "Note").map((x) => x.name);
        return {
          ok: kept,
          verified: kept,
          result: kept
            ? `Changed and read back: ${names.join("; ")}.`
            : "The Request line did not keep every setting as approved. Look at Settings, Request line.",
        };
      }
      return { ok: false, result: planned.policyReason };
    } catch (error) {
      return { ok: false, result: error instanceof Error ? error.message : String(error) };
    }
  }
}
