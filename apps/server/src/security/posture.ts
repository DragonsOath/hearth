/**
 * The Security page's settings (docs/design/SECURITY_PAGE.md): one value per row, three presets,
 * and whether the current values match one of them or are Custom. Pure: no storage, no I/O.
 */

export type Preset = "relaxed" | "balanced" | "strict";

export interface SecurityRows {
  /** easy: checked, update on tap. careful: offered N days after release, changes shown first. */
  updates: "easy" | "careful";
  updateWaitDays: number;
  /** What Ember does on its own, everywhere unless an area says otherwise. */
  emberAutonomy: "watch" | "diagnose" | "ask" | "fix-small";
  /** Which of Ember's shell commands wait for the owner (F20). */
  emberCommands: "risky" | "every-change";
  /** Whether Full access may be turned on, and when it turns itself off (0: not allowed). */
  fullAccessHours: number;
  passkey: "optional" | "required";
  lockout: "standard" | "strong";
  /** How long a remembered device stays signed in, extended while used (today 90). */
  sessionDays: number;
  /** Who can reach Hearth. "internet" is never set by a preset. */
  remote: "home" | "home-tailscale" | "internet";
  inviteHours: number;
  vaultUse: "keys-logins" | "keys" | "monitoring";
}

export const PRESETS: Record<Preset, SecurityRows> = {
  relaxed: {
    updates: "easy",
    updateWaitDays: 0,
    emberAutonomy: "fix-small",
    emberCommands: "risky",
    fullAccessHours: 8,
    passkey: "optional",
    lockout: "standard",
    sessionDays: 90,
    remote: "home-tailscale",
    inviteHours: 7 * 24,
    vaultUse: "keys-logins",
  },
  balanced: {
    updates: "easy",
    updateWaitDays: 0,
    emberAutonomy: "ask",
    emberCommands: "every-change",
    fullAccessHours: 1,
    passkey: "optional",
    lockout: "standard",
    sessionDays: 90,
    remote: "home-tailscale",
    inviteHours: 24,
    vaultUse: "keys",
  },
  strict: {
    updates: "careful",
    updateWaitDays: 3,
    emberAutonomy: "diagnose",
    emberCommands: "every-change",
    fullAccessHours: 0,
    passkey: "required",
    lockout: "strong",
    sessionDays: 7,
    remote: "home",
    inviteHours: 1,
    vaultUse: "monitoring",
  },
};

/** The preset the values match exactly, or "custom". */
export function presetOf(rows: SecurityRows): Preset | "custom" {
  for (const p of ["balanced", "relaxed", "strict"] as const)
    if ((Object.keys(PRESETS[p]) as (keyof SecurityRows)[]).every((k) => PRESETS[p][k] === rows[k]))
      return p;
  return "custom";
}

/** Stored values, completed with Balanced for anything missing (older Hearths, new rows). */
export function withDefaults(stored: Partial<SecurityRows> | undefined): SecurityRows {
  return { ...PRESETS.balanced, ...(stored ?? {}) };
}

const ALLOWED: { [K in keyof SecurityRows]: (v: unknown) => boolean } = {
  updates: (v) => v === "easy" || v === "careful",
  updateWaitDays: (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 30,
  emberAutonomy: (v) => v === "watch" || v === "diagnose" || v === "ask" || v === "fix-small",
  emberCommands: (v) => v === "risky" || v === "every-change",
  fullAccessHours: (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 24,
  passkey: (v) => v === "optional" || v === "required",
  lockout: (v) => v === "standard" || v === "strong",
  sessionDays: (v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 90,
  remote: (v) => v === "home" || v === "home-tailscale" || v === "internet",
  inviteHours: (v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 30 * 24,
  vaultUse: (v) => v === "keys-logins" || v === "keys" || v === "monitoring",
};

/** One row changed, checked; throws a plain reason for a value the row doesn't take. */
export function changeRow<K extends keyof SecurityRows>(
  rows: SecurityRows,
  key: K,
  value: unknown,
): SecurityRows {
  if (!(key in ALLOWED)) throw new Error("That isn't a security setting.");
  if (!ALLOWED[key](value)) throw new Error(`That isn't a value "${key}" takes.`);
  // Careful comes with its wait (3 days unless one was chosen); Easy has none.
  if (key === "updates")
    return {
      ...rows,
      updates: value as SecurityRows["updates"],
      updateWaitDays: value === "easy" ? 0 : rows.updateWaitDays || PRESETS.strict.updateWaitDays,
    };
  return { ...rows, [key]: value as SecurityRows[K] };
}

/** A preset applied. The internet stays on if the owner chose it: a preset never opens or closes it. */
export function applyPreset(rows: SecurityRows, preset: Preset): SecurityRows {
  return {
    ...PRESETS[preset],
    remote: rows.remote === "internet" ? "internet" : PRESETS[preset].remote,
  };
}

/** The protections that can't be lowered, with their reason (the page's Always on section). */
export const ALWAYS_ON: { name: string; why: string }[] = [
  {
    name: "Every update is checked before it runs",
    why: "Hearth installs only a release GitHub attests was built by Hearth's own release process.",
  },
  {
    name: "Administrator steps need your passkey",
    why: "Even an approved plan can't do anything as root without a tap on your device.",
  },
  {
    name: "Ember's commands are checked by Hearth",
    why: "Every command Ember types goes through Hearth first; the level is yours, the check is always there.",
  },
  {
    name: "Hearth's own files are off limits to Ember",
    why: "Its data, keys and backups are refused at every level, Full access included.",
  },
  {
    name: "The AI never sees secrets",
    why: "Vault values are used by Hearth itself and never reach any AI.",
  },
  {
    name: "Protected systems need your confirmation",
    why: "Systems you mark as protected are never changed without you.",
  },
  {
    name: "Approvals are never bypassed",
    why: "No setting, key or AI can approve on your behalf.",
  },
  {
    name: "Hearth never runs as root",
    why: "Only its small admin helper does, for a fixed list of steps.",
  },
  {
    name: "The audit trail stays on",
    why: "What happened, who did it and when is always written down, and can't be edited from Hearth.",
  },
];

/** Ember's autonomy row and the autonomy setting it is stored as (one place, never two). */
export const AUTONOMY_OF_ROW = {
  watch: "monitor",
  diagnose: "diagnose",
  ask: "ask",
  "fix-small": "auto",
} as const;
export function rowOfAutonomy(a: string): SecurityRows["emberAutonomy"] {
  return a === "monitor"
    ? "watch"
    : a === "diagnose"
      ? "diagnose"
      : a === "auto"
        ? "fix-small"
        : "ask";
}
/** Ember's commands row and the ask level it is stored as. */
export const ASK_OF_ROW = { risky: "moderate", "every-change": "strict" } as const;
