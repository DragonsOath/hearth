import type { RaidArray, RaidHealth, RaidMember, RaidSync } from "@dragon-control/core";
import { Refuse, type RaidDriver } from "./driver";
import type { RaidIO } from "./io";

/**
 * Unraid's own array: parity drives plus independent data drives, run by Unraid's md driver. Its
 * state is in the files Unraid's web interface keeps under /var/local/emhttp (disks.ini, one
 * section per drive slot; var.ini, the array and its parity check). Read only: the array is
 * started, checked and changed from Unraid's Main tab. ZFS and Btrfs pools on Unraid are read by
 * their own drivers. In the Docker image the folder is mounted read-only (the Unraid template).
 *
 * Not verified on a real Unraid yet: the field names follow Unraid's own web pages, and anything
 * unexpected is shown as "unknown" rather than guessed.
 */

export const EMHTTP = "/var/local/emhttp";

/** parse_ini_file's format, as Unraid writes it: ["section"] then key="value" lines. */
export function parseIni(text: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  let cur: Record<string, string> | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(";") || line.startsWith("#")) continue;
    const sec = /^\[\s*"?([^"\]]*)"?\s*\]$/.exec(line);
    if (sec) {
      cur = out[sec[1]!] = {};
      continue;
    }
    const kv = /^([A-Za-z0-9_.]+)\s*=\s*(.*)$/.exec(line);
    if (!kv) continue;
    let v = kv[2]!.trim();
    if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
    (cur ??= out[""] = {})[kv[1]!] = v;
  }
  return out;
}

/** var.ini has no sections: its keys at the top. */
export function parseVars(text: string): Record<string, string> {
  return parseIni(text)[""] ?? {};
}

const num = (v: string | undefined) => {
  if (v === undefined || v === "" || !/^-?\d+(\.\d+)?$/.test(v)) return undefined;
  return Number(v);
};

/** Unraid's drive status words, in plain ones. */
const STATUS_TEXT: Record<string, string> = {
  DISK_OK: "Working",
  DISK_NP: "No drive assigned",
  DISK_NP_DSBL: "Missing, and disabled: its contents are emulated from parity",
  DISK_DSBL: "Disabled: its contents are emulated from parity",
  DISK_DSBL_NEW: "A new drive in a disabled slot: it is rebuilt when the array starts",
  DISK_INVALID: "Contents not valid (parity is being rebuilt or the drive is being rebuilt)",
  DISK_WRONG: "The wrong drive is in this slot",
  DISK_NEW: "A new drive, not yet part of the array",
  DISK_NP_MISSING: "Missing",
};

/** The array's slots: parity and data drives (not cache pools, which ZFS/Btrfs read, or the flash). */
function arraySlots(disks: Record<string, Record<string, string>>) {
  return Object.entries(disks)
    .map(([section, d]) => ({ section, d, type: (d.type ?? "").toLowerCase() }))
    .filter(
      ({ section, type }) =>
        type === "parity" || type === "data" || (!type && /^(parity\d*|disk\d+)$/.test(section)),
    );
}

function member(section: string, d: Record<string, string>): RaidMember | undefined {
  const status = d.status ?? "";
  const parity = (d.type ?? "").toLowerCase() === "parity" || /^parity/.test(section);
  const empty = status === "DISK_NP" && !d.device;
  // An unassigned slot (most data slots on a small server) is not a member.
  if (empty) return undefined;
  const missing = /NP/.test(status);
  const disabled = /DSBL/.test(status);
  const invalid = status === "DISK_INVALID";
  const temp = num(d.temp);
  const sizeKiB = num(d.size);
  const fsSize = num(d.fsSize);
  const fsFree = num(d.fsFree);
  const errors = num(d.numErrors);
  const idx = num(d.idx);
  const id = d.id && d.id !== "" ? d.id : undefined;
  return {
    ...(d.device ? { device: `/dev/${d.device}`, disk: `/dev/${d.device}` } : {}),
    ...(id
      ? { model: id.replace(/_[^_]+$/, "").replace(/_/g, " "), serial: id.split("_").pop() }
      : {}),
    ...(sizeKiB !== undefined ? { sizeBytes: sizeKiB * 1024 } : {}),
    ...(d.rotational !== undefined ? { rotational: d.rotational === "1" } : {}),
    ...(idx !== undefined ? { slot: idx } : {}),
    name: d.name ?? section,
    group: parity ? "Parity" : "Data",
    role: missing
      ? "missing"
      : disabled
        ? "faulty"
        : invalid
          ? "rebuilding"
          : parity
            ? "parity"
            : "data",
    states: [status || "unknown"],
    ...(errors !== undefined ? { errors } : {}),
    ...(d.fsType ? { path: `/mnt/${d.name ?? section}` } : {}),
    ...(fsSize !== undefined && fsFree !== undefined
      ? { usedBytes: (fsSize - fsFree) * 1024, freeBytes: fsFree * 1024 }
      : {}),
    stateText: [
      STATUS_TEXT[status] ?? (status || "Unknown"),
      temp !== undefined ? `${temp} °C` : d.temp === "*" ? "spun down" : undefined,
    ]
      .filter(Boolean)
      .join(", "),
  };
}

/** The parity check, rebuild or parity sync running now, from var.ini. */
function syncOf(v: Record<string, string>): RaidSync | undefined {
  const total = num(v.mdResync);
  if (!total) return undefined;
  const pos = num(v.mdResyncPos) ?? 0;
  const what = (v.mdResyncAction ?? "").toLowerCase();
  const db = num(v.mdResyncDb);
  const dt = num(v.mdResyncDt);
  // mdResyncDb blocks (KiB) done in the last mdResyncDt seconds.
  const speed = db !== undefined && dt ? db / dt : undefined;
  return {
    action: what.startsWith("recon") ? "recover" : what.startsWith("clear") ? "resync" : "check",
    progressPct: Math.min(100, Math.round((pos / total) * 1000) / 10),
    ...(speed
      ? { speedKiBs: Math.round(speed), etaMinutes: Math.round((total - pos) / speed / 60) }
      : {}),
  };
}

export function unraidToArray(disksIni: string, varIni: string | undefined): RaidArray | undefined {
  const disks = parseIni(disksIni);
  const v = varIni ? parseVars(varIni) : {};
  const slots = arraySlots(disks);
  if (!slots.length) return undefined;
  const members = slots
    .map(({ section, d }) => member(section, d))
    .filter((m): m is RaidMember => Boolean(m));
  const parity = members.filter((m) => m.group === "Parity").length;
  const failed = members.filter((m) => m.role === "faulty").length;
  const missing = members.filter((m) => m.role === "missing").length;
  const rebuilding = members.some((m) => m.role === "rebuilding");
  const state = (v.mdState ?? "").toUpperCase();
  const sync = state === "STARTED" ? syncOf(v) : undefined;
  const lost = failed + missing;

  let health: RaidHealth = "unknown";
  let healthText = "Hearth could not tell the array's state.";
  if (state && state !== "STARTED") {
    health = "inactive";
    healthText = `The array is stopped (${state.toLowerCase()}): start it from Unraid's Main tab.`;
  } else if (lost > parity) {
    health = "failed";
    healthText = `${lost} drives are out and there ${parity === 1 ? "is 1 parity drive" : `are ${parity} parity drives`}: data on the lost drives can't be rebuilt from parity.`;
  } else if (sync?.action === "recover" || rebuilding) {
    health = "rebuilding";
    healthText = "A drive is being rebuilt from parity. Data is readable meanwhile.";
  } else if (lost) {
    health = "degraded";
    healthText = `${lost === 1 ? "A drive is" : `${lost} drives are`} out: ${lost === 1 ? "its" : "their"} contents are emulated from parity, and one more failure could lose data.`;
  } else if (sync) {
    health = "checking";
    healthText = "A parity check is running.";
  } else if (state === "STARTED") {
    health = "healthy";
    healthText = parity
      ? `All drives working, protected by ${parity === 1 ? "1 parity drive" : `${parity} parity drives`}.`
      : "All drives working, but there is no parity drive: a failed drive's data would be lost.";
  }

  const dataBytes = members
    .filter((m) => m.group === "Data")
    .reduce((n, m) => n + (m.sizeBytes ?? 0), 0);
  const used = members
    .filter((m) => m.group === "Data")
    .reduce((n, m) => n + (m.usedBytes ?? 0), 0);
  const lastAt = num(v.sbSynced2) ?? num(v.sbSynced);
  const errs = num(v.sbSyncErrs);
  return {
    id: "unraid:array",
    tech: "unraid",
    name: "Array",
    levelText: parity
      ? `${parity} parity drive${parity === 1 ? "" : "s"}, ${members.length - parity} data drive${members.length - parity === 1 ? "" : "s"}`
      : `${members.length} data drives, no parity`,
    health,
    healthText,
    ...(dataBytes ? { sizeBytes: dataBytes } : {}),
    ...(used ? { usedBytes: used } : {}),
    rawBytes: members.reduce((n, m) => n + (m.sizeBytes ?? 0), 0),
    raidDevices: members.length,
    counts: {
      active: members.length - failed - missing,
      failed,
      missing,
      spare: 0,
    },
    canLose: Math.max(0, parity - lost),
    members,
    mount: "/mnt/user",
    managedElsewhere: { text: "Started, stopped and checked from Unraid's Main tab." },
    warnings: [
      ...(!parity ? ["No parity drive: a failed drive's data would be lost."] : []),
      ...members
        .filter((m) => (m.errors ?? 0) > 0)
        .map(
          (m) =>
            `${m.name} has had ${m.errors} read or write errors: check its SMART report in Unraid.`,
        ),
      ...(num(v.sbSyncErrs) ? [`The last parity check found ${v.sbSyncErrs} errors.`] : []),
    ],
    actions: [],
    ...(sync ? { sync } : {}),
    ...(lastAt
      ? {
          lastCheck: {
            at: new Date(lastAt * 1000).toISOString(),
            text:
              errs === undefined
                ? "Last parity check"
                : errs === 0
                  ? "Last parity check found no errors"
                  : `Last parity check found ${errs} error${errs === 1 ? "" : "s"}`,
            ...(errs !== undefined ? { errors: errs } : {}),
          },
        }
      : {}),
  };
}

async function readState(io: RaidIO) {
  const disks = await io.read(`${EMHTTP}/disks.ini`);
  return disks ? { disks, vars: await io.read(`${EMHTTP}/var.ini`) } : undefined;
}

export const unraidDriver: RaidDriver = {
  tech: "unraid",
  platforms: ["linux"],
  operations: [],
  async present({ io }) {
    return io.exists(`${EMHTTP}/disks.ini`);
  },
  async support({ io, sample }) {
    const here = await io.exists(`${EMHTTP}/disks.ini`);
    return {
      tech: "unraid",
      seen: here
        ? `Unraid's array state in ${EMHTTP}: shown here; started, checked and changed from Unraid's Main tab`
        : "Not Unraid (or, in a container, /var/local/emhttp is not mounted)",
      support: here ? "read" : "none",
      verified: sample ? "fixtures" : "none",
    };
  },
  async arrays({ io }) {
    const s = await readState(io);
    if (!s) return [];
    const a = unraidToArray(s.disks, s.vars);
    return a ? [a] : [];
  },
  actions() {
    return [];
  },
  async plan() {
    throw new Refuse("Unraid's array is managed from Unraid's Main tab.");
  },
  async run() {
    throw new Refuse("Unraid's array is managed from Unraid's Main tab.");
  },
};
