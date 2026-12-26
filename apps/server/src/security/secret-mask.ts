/**
 * The one mask every answer passes through before an AI sees it and before Hearth stores it
 * (12-25: Ember read Prowlarr's history and saw two indexer keys in its download links). Hearth
 * already keeps its vault, keys and backups away from Ember's shell; this covers what an app
 * itself says: an API answer, a log, a command's output, a settings file.
 *
 * Two layers. Known values: every secret Hearth can open on its own (the Secure Vault's
 * automation tier, plus values it met while saving or using one) is replaced wherever it shows,
 * also URL-encoded, with "[hidden: <service> key]". Shapes: text that is built like a secret
 * (an apikey= in an address, an X-Api-Key header, a tracker's passkey, a config.xml <ApiKey>,
 * a PASSWORD= line) is replaced with "[hidden]".
 *
 * It is tuned to leave ordinary text alone: torrent hashes, ids and image digests stay readable,
 * because Ember needs them to do its work. It cannot recognise a secret an app shows in a form
 * of its own (a key in the middle of an address path, a password in a sentence): the manual says
 * so, and that such a key should be changed.
 */

const HIDDEN = "[hidden]";

export interface KnownSecret {
  value: string;
  /** What it is, in the owner's words: "Prowlarr key". Shown as "[hidden: Prowlarr key]". */
  label: string;
  /** The account that goes with it, when there is one (its Basic sign-in form is masked too). */
  username?: string;
}

export interface Masked {
  text: string;
  /** How many values were hidden. */
  hidden: number;
}

/** A stand-in rather than a secret: "[hidden]", "{apikey}", "<key>", "$KEY", "****", "(removed)". */
const STAND_IN =
  /^(?:\[hidden|\{|<|\$|%[sd]$|\*{2,}|x{4,}$|\.{3}|\(removed\)|\(redacted\)|redacted$|removed$|null$|none$|undefined$|true$|false$|yes$|no$)/i;

/** Nothing to hide: empty, a stand-in, or already hidden by an earlier rule. */
const standIn = (v: string) => !v || STAND_IN.test(v) || v.includes("[hidden");

/** Names that only ever carry a secret, wherever they stand. */
const SURE =
  "x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|id[_-]?token|api[_-]?token|api[_-]?secret|client[_-]?secret|app[_-]?secret|secret[_-]?key|private[_-]?key|bot[_-]?token|session[_-]?token|pass[_-]?key|torrent[_-]?pass|rss[_-]?key|auth[_-]?key|x-plex-token|plex[_-]?token|jackett_apikey|password|passwd";

/** What comes before a name in an address or a form body, also inside JSON or another address. */
const QUERY_EDGE = "(?<=[?&]|\\\\u0026|%26|%3[Ff]|&amp;)";
const NAME_EDGE = "(?<=^|[^A-Za-z0-9_-]|\\\\u0026|%26|%3[Ff]|&amp;)";
/** A value in an address: up to the next field, a quote, a space, or a JSON escape. */
const VALUE = "(?:(?!%26|&amp;)[^\\s&\"'<>\\\\`])+";

/** Short names that mean a secret only inside an address's query: key=, token=, auth=, pass=. */
const QUERY_ONLY: [string, number][] = [
  ["key", 8],
  ["token", 8],
  ["auth", 8],
  ["secret", 8],
  ["sig", 16],
  ["signature", 16],
  ["pass", 6],
  ["pwd", 6],
  ["pk", 16],
  // Old Newznab RSS addresses: i=<user id>&r=<key>.
  ["r", 20],
];

/** JSON field names whose text is a secret. */
const JSON_NAMES = `${SURE}|token|secret|pass|cookie|authorization|credentials?`;

/** A field whose name says its text is a secret (an object's own field, not text). */
const SECRET_FIELD = new RegExp(`^(?:${JSON_NAMES}|x-plex-token|x-emby-token)$`, "i");

const HEADER_NAMES =
  "x-api-key|x-plex-token|x-emby-token|x-mediabrowser-token|x-auth-token|x-api-token";

/** Well-known key formats that are a secret wherever they appear. */
const PREFIXED = new RegExp(
  [
    "sk-ant-[A-Za-z0-9_-]{20,}",
    "sk-[A-Za-z0-9_-]{32,}",
    "gh[pousr]_[A-Za-z0-9]{30,}",
    "github_pat_[A-Za-z0-9_]{30,}",
    "xox[abprs]-[A-Za-z0-9-]{10,}",
    "glpat-[A-Za-z0-9_-]{20,}",
    "tskey-[A-Za-z0-9-]{16,}",
    "AKIA[0-9A-Z]{16}",
    // Hearth's own access keys and agent keys.
    "dca?_[A-Za-z0-9_-]{16,}",
  ]
    .map((p) => `\\b${p}`)
    .join("|"),
  "g",
);

/** An environment name that holds a secret: SONARR__AUTH__APIKEY, MYSQL_ROOT_PASSWORD, API_KEY. */
export function secretEnvName(name: string): boolean {
  const parts = name.split(/_+/).filter(Boolean);
  const last = parts[parts.length - 1] ?? "";
  // What describes a secret without being one: KEY_FILE, TOKEN_EXPIRY, PASSWORD_MIN_LENGTH.
  if (
    /^(FILE|PATH|DIR|LENGTH|LEN|EXPIRY|EXPIRES|EXPIRATION|TTL|LIFETIME|ID|NAME|TYPE|ENABLED?|HEADER|ALGORITHM|ALG|TIMEOUT|COUNT|LIMIT|SIZE|PREFIX|VERSION|USER|USERNAME|REQUIRED|MODE|LOCATION|HOST|PORT|URL|POLICY|ROTATION)$/.test(
      last,
    )
  )
    return false;
  return parts.some(
    (p) =>
      /^(KEY|TOKEN|SECRET|PASS|PWD|PASSKEY|PASSPHRASE)$/.test(p) ||
      /(APIKEY|PASSWORD|PASSWD|AUTHTOKEN|SECRET)$/.test(p),
  );
}

/** Looks made by a machine: long enough, no spaces, letters and digits together. */
const keyLike = (v: string) =>
  v.length >= 12 && v.length <= 512 && !/\s/.test(v) && /[A-Za-z]/.test(v) && /\d/.test(v);

/** A path or an address, which an environment line may hold instead of a secret. */
const pathLike = (v: string) => /^(?:\.{0,2}\/|~\/|[A-Za-z]:[\\/]|https?:\/\/[^@]*$)/.test(v);

interface Compiled {
  /** Every way the value may be written, longest first. */
  forms: string[];
  /** A short value, which is only replaced where it stands as a whole word. */
  word?: string;
  label: string;
}

/** A label with nothing in it that could break JSON or look like markup. */
const cleanLabel = (s: string) =>
  s
    .replace(/[\]["\\<>\r\n\t]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);

function compile(k: KnownSecret): Compiled | undefined {
  const value = k.value;
  // Under six characters is a word, not a secret Hearth can tell apart from ordinary text.
  if (!value || value.length < 6) return undefined;
  const label = cleanLabel(k.label);
  const forms = new Set<string>([value]);
  forms.add(encodeURIComponent(value));
  // As it is written inside JSON text.
  forms.add(JSON.stringify(value).slice(1, -1));
  if (k.username) forms.add(Buffer.from(`${k.username}:${value}`).toString("base64"));
  // On its own in a Basic header or a cookie, an app may send the value base64-encoded.
  if (value.length >= 12) forms.add(Buffer.from(value).toString("base64").replace(/=+$/, ""));
  const all = [...forms].filter((f) => f.length >= 6).sort((a, b) => b.length - a.length);
  return {
    forms: all,
    label: label ? `[hidden: ${label}]` : HIDDEN,
    ...(value.length < 8 ? { word: value } : {}),
  };
}

const wordChar = (c: string | undefined) => c !== undefined && /[A-Za-z0-9]/.test(c);

/**
 * Replaces a short value only where it stands as a whole word. A plain search: no pattern is
 * ever built from a secret's text.
 */
function replaceWord(text: string, value: string, label: string, count: { n: number }): string {
  let out = "";
  let from = 0;
  for (;;) {
    const at = text.indexOf(value, from);
    if (at < 0) break;
    const end = at + value.length;
    if (wordChar(text[at - 1]) || wordChar(text[end])) {
      // Inside a longer word ("summertime"): left as it is.
      out += text.slice(from, at + 1);
      from = at + 1;
      continue;
    }
    out += text.slice(from, at) + label;
    from = end;
    count.n++;
  }
  return out + text.slice(from);
}

/** Where a key block's BEGIN or END line stops, when the line names a private key. */
function keyBlockLine(text: string, at: number, lead: string): number | undefined {
  const start = at + lead.length;
  const close = text.indexOf("-----", start);
  // A real line is short: "-----BEGIN ENCRYPTED PRIVATE KEY-----".
  if (close < 0 || close - start > 60) return undefined;
  const kind = text.slice(start, close);
  return kind.endsWith("PRIVATE KEY") && /^[A-Z ]+$/.test(kind) ? close + 5 : undefined;
}

/**
 * Private key blocks, from their BEGIN line to their END line (or to the end of a text that was
 * cut short). Found by plain search, moving
 * forward only, so the work stays in step with the text's length whatever the text is.
 */
function maskKeyBlocks(text: string, count: { n: number }): string {
  if (!text.includes("PRIVATE KEY-----")) return text;
  let out = "";
  let from = 0;
  for (;;) {
    const begin = text.indexOf("-----BEGIN ", from);
    if (begin < 0) break;
    const body = keyBlockLine(text, begin, "-----BEGIN ");
    if (body === undefined) {
      out += text.slice(from, begin + 1);
      from = begin + 1;
      continue;
    }
    let end: number | undefined;
    for (let search = body; end === undefined;) {
      const at = text.indexOf("-----END ", search);
      if (at < 0) break;
      end = keyBlockLine(text, at, "-----END ");
      search = at + 1;
    }
    // No END line (the text was cut short): everything after BEGIN is the key, so all of it goes.
    out += `${text.slice(from, begin)}[hidden private key]`;
    from = end ?? text.length;
    count.n++;
    if (end === undefined) break;
  }
  return out + text.slice(from);
}

function maskKnown(text: string, known: Compiled[], count: { n: number }): string {
  let out = text;
  for (const k of known) {
    if (k.word) {
      out = replaceWord(out, k.word, k.label, count);
      continue;
    }
    for (const form of k.forms) {
      if (!out.includes(form)) continue;
      const parts = out.split(form);
      count.n += parts.length - 1;
      out = parts.join(k.label);
    }
  }
  return out;
}

/**
 * Hides what is built like a secret. `learn` is told each value hidden by its name, so the same
 * value is recognised later where nothing names it.
 */
function maskShapes(text: string, count: { n: number }, learn?: (value: string) => void): string {
  const hide = (value: string) => {
    count.n++;
    if (learn && keyLike(value)) learn(value);
    return HIDDEN;
  };
  let out = text;

  out = maskKeyBlocks(out, count);

  // A sign-in inside an address: scheme://user:password@host.
  out = out.replace(
    /(\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:"']+:)([^\s/@"']+)(@)/gi,
    (m, a: string, v: string, b: string) => (standIn(v) ? m : `${a}${hide(v)}${b}`),
  );

  // Addresses that are a key in themselves: whoever has one can post as the owner.
  out = out.replace(
    /(https?:\/\/(?:[\w-]+\.)?discord(?:app)?\.com\/api\/webhooks\/)([^\s"'<>\\]+)/gi,
    (m, a: string, v: string) => (standIn(v) ? m : `${a}${hide(v)}`),
  );
  out = out.replace(
    /(https?:\/\/hooks\.slack\.com\/services\/)([^\s"'<>\\]+)/gi,
    (m, a: string, v: string) => (standIn(v) ? m : `${a}${hide(v)}`),
  );
  out = out.replace(
    /(https?:\/\/api\.telegram\.org\/bot)(\d+:[A-Za-z0-9_-]{20,})/gi,
    (_m, a: string, v: string) => `${a}${hide(v)}`,
  );

  // A torrent tracker's passkey in its announce address: /<passkey>/announce or /announce/<passkey>.
  out = out.replace(
    /(\/)([A-Za-z0-9_-]{16,})(\/announce(?:\.php)?(?![A-Za-z0-9]))/g,
    (_m, a: string, v: string, b: string) => `${a}${hide(v)}${b}`,
  );
  out = out.replace(
    /(\/announce(?:\.php)?\/)([A-Za-z0-9_-]{16,})/g,
    (_m, a: string, v: string) => `${a}${hide(v)}`,
  );

  // name=value, for names that only ever carry a secret (also %3D inside another address).
  out = out.replace(
    new RegExp(`${NAME_EDGE}(${SURE})(=|%3[Dd])(${VALUE})`, "gi"),
    (m, name: string, eq: string, v: string) => (standIn(v) ? m : `${name}${eq}${hide(v)}`),
  );
  // key=, token=, auth=, pass=: only inside an address's query, and only a long enough value.
  for (const [name, min] of QUERY_ONLY) {
    out = out.replace(
      new RegExp(`${QUERY_EDGE}(${name})(=|%3[Dd])(${VALUE})`, "gi"),
      (m, n: string, eq: string, v: string) =>
        standIn(v) || v.length < min || (name === "r" && !/^[A-Za-z0-9]+$/.test(v))
          ? m
          : `${n}${eq}${hide(v)}`,
    );
  }

  // Headers: X-Api-Key, X-Plex-Token and the like, as a header line, a curl flag or JSON.
  out = out.replace(
    new RegExp(`\\b(${HEADER_NAMES})(\\\\?["']?\\s*[:=]\\s*\\\\?["']?)([^\\s"'\\\\,;&]+)`, "gi"),
    (m, name: string, sep: string, v: string) => (standIn(v) ? m : `${name}${sep}${hide(v)}`),
  );
  // Authorization: with a scheme, the rest of the value; without one, a single long value.
  out = out.replace(
    /\b((?:proxy-)?authorization\\?["']?\s*[:=]\s*\\?["']?)(bearer|basic|token|digest|apikey|negotiate)(\s+)([^\r\n"'\\]{4,})/gi,
    (m, lead: string, scheme: string, gap: string, v: string) =>
      standIn(v.trim()) ? m : `${lead}${scheme}${gap}${hide(v.trim())}`,
  );
  out = out.replace(
    /\b((?:proxy-)?authorization\\?["']?\s*[:=]\s*\\?["']?)([^\s"'\\,;[]{16,})/gi,
    (m, lead: string, v: string) => (standIn(v) ? m : `${lead}${hide(v)}`),
  );
  // Jellyfin and Emby: MediaBrowser ... Token="value".
  out = out.replace(
    /(\bMediaBrowser\b[^\r\n]{0,200}?\bToken=\\?"?)([^"\\,\s]+)/g,
    (m, lead: string, v: string) => (standIn(v) ? m : `${lead}${hide(v)}`),
  );
  // Bearer and Basic on their own.
  out = out.replace(/\b(Bearer\s+)([A-Za-z0-9._~+/=-]{16,})/g, (m, lead: string, v: string) =>
    /\d/.test(v) ? `${lead}${hide(v)}` : m,
  );
  out = out.replace(/\b(Basic\s+)([A-Za-z0-9+/]{12,}={0,2})/g, (m, lead: string, v: string) => {
    const plain = Buffer.from(v, "base64").toString("utf8");
    // Only what really is a name and a password, written the Basic way.
    return /^[\x20-\x7e]+:[\x20-\x7e]*$/.test(plain) ? `${lead}${hide(v)}` : m;
  });
  // Cookies carry the sign-in itself.
  out = out.replace(
    /\b((?:set-)?cookie\\?["']?\s*:\s*\\?["']?)([^\r\n"'\\]*=[^\r\n"'\\]*)/gi,
    (m, lead: string, v: string) => (standIn(v.trim()) ? m : `${lead}${hide(v.trim())}`),
  );

  // JSON text: "apiKey": "value", also written inside another JSON string.
  out = out.replace(
    new RegExp(`("(?:${JSON_NAMES})"\\s*:\\s*")((?:[^"\\\\]|\\\\.)+)(")`, "gi"),
    (m, a: string, v: string, b: string) => (standIn(v) ? m : `${a}${hide(v)}${b}`),
  );
  out = out.replace(
    new RegExp(`(\\\\"(?:${JSON_NAMES})\\\\"\\s*:\\s*\\\\")((?:(?!\\\\").)+)(\\\\")`, "gi"),
    (m, a: string, v: string, b: string) => (standIn(v) ? m : `${a}${hide(v)}${b}`),
  );
  // The same for names written the environment way: "SONARR_API_KEY": "value".
  out = out.replace(
    /("([A-Z][A-Z0-9_]{2,})"\s*:\s*")((?:[^"\\]|\\.)+)(")/g,
    (m, a: string, name: string, v: string, b: string) =>
      !secretEnvName(name) || standIn(v) || pathLike(v) ? m : `${a}${hide(v)}${b}`,
  );
  // The *arr apps' field lists: { "name": "apiKey", ..., "value": "..." }.
  out = out.replace(
    new RegExp(
      `("name"\\s*:\\s*"(?:${JSON_NAMES}|[A-Za-z]*(?:apikey|password|passkey|token|secret|cookie))"[^{}]*?"value"\\s*:\\s*")((?:[^"\\\\]|\\\\.)+)(")`,
      "gi",
    ),
    (m, a: string, v: string, b: string) => (standIn(v) ? m : `${a}${hide(v)}${b}`),
  );

  // XML settings files: Sonarr, Radarr and Prowlarr's config.xml <ApiKey>, and fields like it.
  out = out.replace(
    /(<((?:[A-Za-z]*(?:ApiKey|Password|Passkey|Token|Secret))|ApiKey)>)([^<]+)(<\/\2>)/gi,
    (m, a: string, _n: string, v: string, b: string) =>
      standIn(v.trim()) ? m : `${a}${hide(v.trim())}${b}`,
  );

  // Environment lines: SOMETHING_KEY=value, also in a container's settings and compose files.
  out = out.replace(
    /(?<![A-Za-z0-9_])([A-Z][A-Z0-9_]{2,})(\s*[=:]\s*)(["']?)([^\s"'\\]+)/g,
    (m, name: string, sep: string, q: string, v: string) => {
      if (!secretEnvName(name) || standIn(v) || pathLike(v) || /^\d{1,5}$/.test(v)) return m;
      if (v.length < 4) return m;
      // "TOKEN: expired" is a sentence; a colon needs a value that looks made up.
      const bare = v.replace(/[.,;:!?)]+$/, "");
      if (
        sep.includes(":") &&
        !(bare.length >= 8 && (/\d/.test(bare) || /[^A-Za-z0-9]/.test(bare)))
      )
        return m;
      return `${name}${sep}${q}${hide(v)}`;
    },
  );

  // Sign-in tokens in the JWT form, and key formats known by their prefix.
  out = out.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, (v) =>
    hide(v),
  );
  out = out.replace(PREFIXED, (v) => hide(v));
  return out;
}

/** Masks a text with the given known values and every shape rule. Pure: nothing is remembered. */
export function maskSecretText(text: string, known: KnownSecret[] = []): Masked {
  const count = { n: 0 };
  const compiled = known.map(compile).filter((k): k is Compiled => Boolean(k));
  compiled.sort((a, b) => (b.forms[0]?.length ?? 0) - (a.forms[0]?.length ?? 0));
  const out = maskShapes(maskKnown(text, compiled, count), count);
  return { text: out, hidden: count.n };
}

const MAX_LEARNED = 2000;
const STALE_MS = 5 * 60_000;

/**
 * Hearth's mask, shared by everything that hands text to an AI or stores what one saw. Known
 * values are loaded from the vault and kept only in memory; a value hidden by its name is
 * remembered (in memory, until Hearth restarts) so it is hidden where nothing names it.
 */
export class SecretMasker {
  private load?: () => Promise<KnownSecret[]>;
  private known: Compiled[] = [];
  /** Values met while a secret was saved or used: both tiers, until Hearth restarts. */
  private readonly met = new Map<string, Compiled>();
  private readonly learned = new Map<string, Compiled>();
  private loadedAt = 0;
  private loading?: Promise<void>;

  /** Where the known values come from (the vault). Without it, only shapes are masked. */
  configure(load: (() => Promise<KnownSecret[]>) | undefined): void {
    this.load = load;
    this.known = [];
    this.met.clear();
    this.learned.clear();
    this.loadedAt = 0;
  }

  /** The vault changed: read it again (in the background; the mask keeps working meanwhile). */
  invalidate(): void {
    this.loadedAt = 0;
    void this.fresh().catch(() => undefined);
  }

  /** Makes sure the known values are loaded and recent. Never throws: shapes still mask. */
  async fresh(): Promise<void> {
    if (!this.load || Date.now() - this.loadedAt < STALE_MS) return;
    this.loading ??= this.load()
      .then((list) => {
        const compiled = list.map(compile).filter((k): k is Compiled => Boolean(k));
        compiled.sort((a, b) => (b.forms[0]?.length ?? 0) - (a.forms[0]?.length ?? 0));
        this.known = compiled;
        this.loadedAt = Date.now();
      })
      .catch(() => undefined)
      .finally(() => {
        this.loading = undefined;
      });
    await this.loading;
  }

  /** A value Hearth just handled (saved, used, shown to the owner): hidden from now on. */
  meet(secret: KnownSecret): void {
    const c = compile(secret);
    if (c) this.met.set(secret.value, c);
  }

  private learn = (value: string) => {
    if (this.learned.has(value)) return;
    if (this.learned.size >= MAX_LEARNED) {
      const oldest = this.learned.keys().next().value;
      if (oldest !== undefined) this.learned.delete(oldest);
    }
    const c = compile({ value, label: "" });
    if (c) this.learned.set(value, c);
  };

  /** The text with secrets hidden, and how many were. */
  count(text: string): Masked {
    if (!text) return { text, hidden: 0 };
    const count = { n: 0 };
    let out = maskKnown(text, this.known, count);
    if (this.met.size) out = maskKnown(out, [...this.met.values()], count);
    out = maskShapes(out, count, this.learn);
    if (this.learned.size) out = maskKnown(out, [...this.learned.values()], count);
    return { text: out, hidden: count.n };
  }

  text(text: string): string {
    return this.count(text).text;
  }

  /**
   * Every text inside a value (an object, a list), masked; the shape stays as it was. A field
   * named like a secret is hidden whole, as is the value of an *arr field with such a name.
   */
  deep<T>(value: T, count?: { n: number }): T {
    if (typeof value === "string") {
      // A picture or a file as base64: nothing an app wrote, and too long to be a key.
      if (value.length > 4096 && /^[A-Za-z0-9+/=\r\n]+$/.test(value)) return value;
      const m = this.count(value);
      if (count) count.n += m.hidden;
      return m.text as unknown as T;
    }
    if (Array.isArray(value)) return value.map((v) => this.deep(v, count)) as unknown as T;
    if (value && typeof value === "object") {
      const fieldName = String((value as { name?: unknown }).name ?? "");
      // Built from pairs, never by assigning to a name an app chose: a field called
      // "__proto__" stays an ordinary field of the copy.
      return Object.fromEntries(
        Object.entries(value).map(([k, v]): [string, unknown] => {
          const named = SECRET_FIELD.test(k) || (k === "value" && SECRET_FIELD.test(fieldName));
          if (named && typeof v === "string" && !standIn(v)) {
            if (count) count.n++;
            if (keyLike(v)) this.learn(v);
            return [k, HIDDEN];
          }
          return [k, this.deep(v, count)];
        }),
      ) as T;
    }
    return value;
  }
}

export const secretMask = new SecretMasker();
