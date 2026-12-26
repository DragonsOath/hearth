import { describe, expect, it } from "vitest";
import { maskSecretText, secretEnvName, SecretMasker } from "./secret-mask";

// Made-up values in the real formats (none of them works anywhere). Put together from pieces,
// so a secret scanner reading this file finds nothing shaped like a key.
const GEEK = ["Zq7Lm2Xv", "9TbN4kRp", "8WcY3hJd", "6FsA1gUe"].join("");
const SCENE = ["4f9c2a7d", "1e8b3a6c", "5d0f9e2b", "7a4c1d8e"].join("");
const PROWLARR = ["b3f1c9e2", "7a5d4860", "912fe3c4", "7d8a6b05"].join("");
const PLEX = ["yQ7mN2pL", "x8Rt4VbK", "9sWd"].join("");
const JWT = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NSJ9", "c2lnbmF0dXJlMTIz"].join(".");
const DASHES = "-".repeat(5);

/** Prowlarr's history as its API answers it: the indexer addresses carry the keys. */
const PROWLARR_HISTORY = {
  page: 1,
  pageSize: 20,
  totalRecords: 2,
  records: [
    {
      id: 90211,
      indexerId: 7,
      date: "2026-12-25T15:02:11Z",
      successful: false,
      eventType: "indexerQuery",
      data: {
        source: "Radarr",
        host: "radarr",
        query: "Dune Part Two 2024",
        elapsedTime: "412",
        url: `https://api.nzbgeek.info/api?t=movie&cat=2000,2040&extended=1&apikey=${GEEK}&offset=0&limit=100&imdbid=15239678`,
      },
    },
    {
      id: 90212,
      indexerId: 12,
      date: "2026-12-25T15:02:14Z",
      successful: false,
      eventType: "releaseGrabbed",
      data: {
        source: "Sonarr",
        grabTitle: "Slow.Horses.S04E01.1080p.WEB.h264-ETHEL",
        url: `https://www.scenetime.com/download.php/1839201/Slow.Horses.S04E01.torrent?passkey=${SCENE}`,
        redirectUrl: `http://prowlarr:9696/12/download?apikey=${PROWLARR}&link=${encodeURIComponent(
          `https://www.scenetime.com/download.php/1839201/x.torrent?passkey=${SCENE}`,
        )}&file=Slow.Horses`,
      },
    },
  ],
};

const mask = (s: string) => maskSecretText(s).text;

describe("masking what is built like a secret", () => {
  it("hides the indexer keys in Prowlarr's history, as Hearth's tools hand it over", () => {
    const text = JSON.stringify(PROWLARR_HISTORY, null, 1);
    const out = maskSecretText(text);
    for (const key of [GEEK, SCENE, PROWLARR]) expect(out.text).not.toContain(key);
    expect(out.hidden).toBeGreaterThanOrEqual(4);
    // Still JSON, and everything Ember needs to diagnose is still there.
    const back = JSON.parse(out.text) as typeof PROWLARR_HISTORY;
    expect(back.records[0]!.data.url).toBe(
      "https://api.nzbgeek.info/api?t=movie&cat=2000,2040&extended=1&apikey=[hidden]&offset=0&limit=100&imdbid=15239678",
    );
    expect(back.records[1]!.data.grabTitle).toBe("Slow.Horses.S04E01.1080p.WEB.h264-ETHEL");
    expect(back.records[1]!.data.redirectUrl).toContain("/12/download?apikey=[hidden]&link=");
    expect(back.records[1]!.data.redirectUrl).toContain("passkey%3D[hidden]");
  });

  it("hides them in the same history printed by a command (.NET writes & as \\u0026)", () => {
    const raw = `{"records":[{"data":{"url":"https://api.nzbgeek.info/api?t=search\\u0026apikey=${GEEK}\\u0026q=dune"}}]}`;
    const out = mask(raw);
    expect(out).not.toContain(GEEK);
    expect(out).toContain("\\u0026apikey=[hidden]\\u0026q=dune");
    expect(() => JSON.parse(out) as unknown).not.toThrow();
  });

  it("hides Newznab and Torznab keys however the address names them", () => {
    expect(mask(`https://api.nzbgeek.info/api?t=get&id=abc123&apikey=${GEEK}`)).toBe(
      "https://api.nzbgeek.info/api?t=get&id=abc123&apikey=[hidden]",
    );
    expect(
      mask(`http://jackett:9117/api/v2.0/indexers/all/results/torznab?apikey=${GEEK}&t=tvsearch`),
    ).toBe("http://jackett:9117/api/v2.0/indexers/all/results/torznab?apikey=[hidden]&t=tvsearch");
    expect(mask(`https://nzb.example/rss?t=5000&dl=1&i=48213&r=${GEEK}`)).toBe(
      "https://nzb.example/rss?t=5000&dl=1&i=48213&r=[hidden]",
    );
    expect(mask(`https://example.org/api?api_key=${GEEK}&x=1`)).toContain("api_key=[hidden]&x=1");
    expect(mask(`https://example.org/api?apiKey=${GEEK}`)).toContain("apiKey=[hidden]");
    expect(mask(`https://example.org/feed?token=${GEEK}&page=2`)).toContain(
      "token=[hidden]&page=2",
    );
    expect(mask(`https://example.org/feed?access_token=${GEEK}`)).toContain(
      "access_token=[hidden]",
    );
    expect(mask(`https://example.org/get?key=${GEEK}`)).toContain("key=[hidden]");
    expect(mask(`https://example.org/get?auth=${GEEK}`)).toContain("auth=[hidden]");
    expect(mask(`https://tracker.example/t?uid=4471&pass=${SCENE}`)).toContain("pass=[hidden]");
    expect(mask(`http://sab:8080/api?mode=queue&output=json&apikey=${SCENE}`)).toContain(
      "apikey=[hidden]",
    );
    expect(mask(`a link &amp;apikey=${GEEK}&amp;t=search`)).toContain(
      "apikey=[hidden]&amp;t=search",
    );
  });

  it("hides a tracker's passkey in its announce address", () => {
    expect(mask(`https://tracker.scenetime.com/${SCENE}/announce`)).toBe(
      "https://tracker.scenetime.com/[hidden]/announce",
    );
    expect(mask(`https://t.example.org:2710/announce/${SCENE}`)).toBe(
      "https://t.example.org:2710/announce/[hidden]",
    );
    expect(mask(`http://tracker.example/announce.php?passkey=${SCENE}`)).toBe(
      "http://tracker.example/announce.php?passkey=[hidden]",
    );
    expect(mask(`https://tracker.example/announce?torrent_pass=${SCENE}&x=1`)).toContain(
      "torrent_pass=[hidden]&x=1",
    );
    // A public tracker has no passkey: its address stays whole.
    expect(mask("udp://tracker.opentrackr.org:1337/announce")).toBe(
      "udp://tracker.opentrackr.org:1337/announce",
    );
  });

  it("hides key headers, as a header line, a curl flag and JSON", () => {
    expect(mask(`X-Api-Key: ${PROWLARR}`)).toBe("X-Api-Key: [hidden]");
    expect(mask(`curl -H "X-Api-Key: ${PROWLARR}" http://sonarr:8989/api/v3/system/status`)).toBe(
      'curl -H "X-Api-Key: [hidden]" http://sonarr:8989/api/v3/system/status',
    );
    expect(mask(`{"X-Api-Key":"${PROWLARR}","Accept":"application/json"}`)).toBe(
      '{"X-Api-Key":"[hidden]","Accept":"application/json"}',
    );
    expect(mask(`X-Plex-Token: ${PLEX}`)).toBe("X-Plex-Token: [hidden]");
    expect(mask(`http://plex:32400/library/sections?X-Plex-Token=${PLEX}`)).toBe(
      "http://plex:32400/library/sections?X-Plex-Token=[hidden]",
    );
    expect(mask(`http://jellyfin:8096/Users?api_key=${SCENE}`)).toBe(
      "http://jellyfin:8096/Users?api_key=[hidden]",
    );
    expect(mask(`X-Emby-Token: ${SCENE}`)).toBe("X-Emby-Token: [hidden]");
    expect(
      mask(`Authorization: MediaBrowser Client="Hearth", Device="Hearth", Token="${SCENE}"`),
    ).toBe('Authorization: MediaBrowser Client="Hearth", Device="Hearth", Token="[hidden]"');
  });

  it("hides Authorization values, bearer and basic", () => {
    expect(mask(`Authorization: Bearer ${JWT}`)).toBe("Authorization: Bearer [hidden]");
    expect(mask(`{"Authorization": "Bearer abc123def456ghi789", "Accept": "*/*"}`)).toBe(
      '{"Authorization": "Bearer [hidden]", "Accept": "*/*"}',
    );
    const basic = Buffer.from("admin:hunter2-long").toString("base64");
    expect(mask(`Authorization: Basic ${basic}`)).toBe("Authorization: Basic [hidden]");
    expect(mask(`sent with Basic ${basic} to the app`)).toBe("sent with Basic [hidden] to the app");
    expect(mask(`a request with Bearer 9f8e7d6c5b4a39281706 in it`)).toBe(
      "a request with Bearer [hidden] in it",
    );
    expect(mask(`Cookie: SID=${SCENE}; lang=en`)).toBe("Cookie: [hidden]");
    expect(mask(`https://admin:s3cretPass9@nas.local:8443/path`)).toBe(
      "https://admin:[hidden]@nas.local:8443/path",
    );
  });

  it("hides the key in an *arr config.xml and leaves the rest readable", () => {
    const xml = [
      "<Config>",
      "  <BindAddress>*</BindAddress>",
      "  <Port>9696</Port>",
      `  <ApiKey>${PROWLARR}</ApiKey>`,
      "  <AuthenticationMethod>Forms</AuthenticationMethod>",
      "  <PostgresPassword>pg-Pass_2291</PostgresPassword>",
      "  <UrlBase></UrlBase>",
      "</Config>",
    ].join("\n");
    const out = mask(xml);
    expect(out).toContain("<ApiKey>[hidden]</ApiKey>");
    expect(out).toContain("<PostgresPassword>[hidden]</PostgresPassword>");
    expect(out).toContain("<Port>9696</Port>");
    expect(out).toContain("<AuthenticationMethod>Forms</AuthenticationMethod>");
    expect(out).not.toContain(PROWLARR);
  });

  it("hides .env style lines for keys, tokens, secrets and passwords only", () => {
    const env = [
      "TZ=America/Chicago",
      "PUID=1000",
      `SONARR__AUTH__APIKEY=${PROWLARR}`,
      "MYSQL_ROOT_PASSWORD=correct-horse-9",
      'JWT_SECRET="a1b2c3d4e5f6g7h8"',
      "export CF_API_TOKEN=cfTok_81hd72jdk29sk",
      "WEBUI_PASS=tr0ub4dor",
      "SSL_KEY_FILE=/config/ssl/key.pem",
      "TOKEN_EXPIRY=3600",
      "MAX_TOKENS=4096",
      "KEYBOARD=us",
      "API_KEY=${API_KEY}",
    ].join("\n");
    expect(mask(env).split("\n")).toEqual([
      "TZ=America/Chicago",
      "PUID=1000",
      "SONARR__AUTH__APIKEY=[hidden]",
      "MYSQL_ROOT_PASSWORD=[hidden]",
      'JWT_SECRET="[hidden]"',
      "export CF_API_TOKEN=[hidden]",
      "WEBUI_PASS=[hidden]",
      "SSL_KEY_FILE=/config/ssl/key.pem",
      "TOKEN_EXPIRY=3600",
      "MAX_TOKENS=4096",
      "KEYBOARD=us",
      "API_KEY=${API_KEY}",
    ]);
    // A container's settings, as docker inspect prints them.
    expect(mask(`"Env": ["RADARR__AUTH__APIKEY=${PROWLARR}", "PATH=/usr/bin"]`)).toBe(
      '"Env": ["RADARR__AUTH__APIKEY=[hidden]", "PATH=/usr/bin"]',
    );
    expect(mask(`environment:\n  - QBT_PASSWORD=p4ssw0rd!x\n  QBT_TOKEN: 81hd72jdk29s`)).toBe(
      "environment:\n  - QBT_PASSWORD=[hidden]\n  QBT_TOKEN: [hidden]",
    );
    expect(secretEnvName("KEYBOARD")).toBe(false);
    expect(secretEnvName("PGPASSWORD")).toBe(true);
  });

  it("hides JSON fields named like a secret, and the *arr field lists", () => {
    const indexer = JSON.stringify(
      {
        id: 7,
        name: "NZBgeek",
        fields: [
          { order: 0, name: "baseUrl", value: "https://api.nzbgeek.info" },
          { order: 1, name: "apiKey", label: "API Key", value: GEEK },
        ],
        apiKey: PROWLARR,
        password: "hunter2",
        priority: 25,
      },
      null,
      1,
    );
    const back = JSON.parse(mask(indexer)) as {
      fields: { value: string }[];
      apiKey: string;
      password: string;
      name: string;
      priority: number;
    };
    expect(back.fields[0]!.value).toBe("https://api.nzbgeek.info");
    expect(back.fields[1]!.value).toBe("[hidden]");
    expect(back.apiKey).toBe("[hidden]");
    expect(back.password).toBe("[hidden]");
    expect(back.name).toBe("NZBgeek");
    expect(back.priority).toBe(25);
    // JSON kept as text inside JSON (a log line, a stored answer).
    expect(mask(`{"body":"{\\"apiKey\\":\\"${GEEK}\\",\\"id\\":7}"}`)).toBe(
      '{"body":"{\\"apiKey\\":\\"[hidden]\\",\\"id\\":7}"}',
    );
  });

  it("hides sign-in tokens, known key formats, webhooks and private keys", () => {
    expect(mask(`token ${JWT} here`)).toBe("token [hidden] here");
    expect(mask(`key ${["sk", "ant", "api03", "AbCdEfGhIjKlMnOpQrStUvWx"].join("-")} found`)).toBe(
      "key [hidden] found",
    );
    expect(mask("ghp_".concat("AbCdEfGhIjKlMnOpQr", "StUvWxYz0123456789"))).toBe("[hidden]");
    expect(mask(["dca", "Qw8Er7Ty6Ui5Op4As3Df2Gh1Jk0L"].join("_"))).toBe("[hidden]");
    expect(mask("https://discord.com/api/webhooks/1234567890/AbCdEf-GhIjKl_MnOpQr")).toBe(
      "https://discord.com/api/webhooks/[hidden]",
    );
    expect(
      mask(
        "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk\n-----END OPENSSH PRIVATE KEY-----",
      ),
    ).toBe("[hidden private key]");
  });

  it("hides a private key block whole, also one that was cut short, and only those", () => {
    const begin = `${DASHES}BEGIN RSA PRIVATE KEY${DASHES}`;
    const end = `${DASHES}END RSA PRIVATE KEY${DASHES}`;
    expect(mask(`before\n${begin}\nMIIEow\nIBAAKC\n${end}\nafter ${begin}\nMIIB\n${end}.`)).toBe(
      "before\n[hidden private key]\nafter [hidden private key].",
    );
    // The output stopped before the END line: what follows BEGIN is still the key.
    expect(mask(`key file:\n${begin}\nMIIEowIBAAKCAQEA`)).toBe("key file:\n[hidden private key]");
    // A certificate or a public key is not a secret.
    const cert = `${DASHES}BEGIN CERTIFICATE${DASHES}\nMIID\n${DASHES}END CERTIFICATE${DASHES}`;
    expect(mask(cert)).toBe(cert);
    // A long run of dashes and BEGINs costs no more than its length.
    const noise = `${DASHES}BEGIN `.repeat(20_000);
    const started = Date.now();
    expect(mask(noise)).toBe(noise);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("leaves ordinary text, ids and hashes alone", () => {
    const plain = [
      "The password is stored in the Secure Vault, and the API key is read from config.xml.",
      "Torrent 3b1a7c0e9f2d4b6a8c0e1f3a5b7c9d1e3f5a7b9c is stalled at 41% with 0 seeds.",
      "Image sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08 is current.",
      "GET /api/v3/queue?page=1&pageSize=20&sortKey=timeleft&sortDirection=ascending",
      "Sort by key=title or token count; pass=3 of 5 checks.",
      "magnet:?xt=urn:btih:3b1a7c0e9f2d4b6a8c0e1f3a5b7c9d1e3f5a7b9c&dn=Some.Linux.iso&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce",
      "Authorization is needed before Hearth changes a protected system.",
      "Basic authentication is on; the bearer of the token signs in once.",
      "TOKEN: expired. PASS: all 12 checks. KEY: Value",
      "Radarr (tmdbId 693134, imdbId tt15239678) grabbed Dune.Part.Two.2024.2160p.UHD.BluRay.x265-GROUP.",
      "Open /settings#full-access, or ask with ?page=2&filter=missing.",
      "Use {apikey} in the address, like ?apikey=<your key> or apikey=$PROWLARR_KEY.",
      "Session id 5f2c9d8e1b7a4c3d and session_key=42 belong to the stream on the living room TV.",
    ].join("\n");
    const out = maskSecretText(plain);
    expect(out.text).toBe(plain);
    expect(out.hidden).toBe(0);
  });

  it("masking twice changes nothing more", () => {
    const text = JSON.stringify(PROWLARR_HISTORY);
    const once = mask(text);
    expect(mask(once)).toBe(once);
    expect(maskSecretText(once).hidden).toBe(0);
  });
});

describe("masking known values", () => {
  const known = [
    { value: PROWLARR, label: "Prowlarr key" },
    { value: "p@ss word/100%", label: "qBittorrent password", username: "admin" },
    { value: "summer", label: "NAS password" },
  ];

  it("replaces a vault value wherever it shows, and says whose it was", () => {
    const out = maskSecretText(`the id ${PROWLARR} came back in /download/${PROWLARR}/file`, known);
    expect(out.text).toBe(
      "the id [hidden: Prowlarr key] came back in /download/[hidden: Prowlarr key]/file",
    );
    expect(out.hidden).toBe(2);
  });

  it("replaces its URL-encoded, JSON and Basic forms", () => {
    expect(maskSecretText(`login?p=${encodeURIComponent("p@ss word/100%")}&x=1`, known).text).toBe(
      "login?p=[hidden: qBittorrent password]&x=1",
    );
    const basic = Buffer.from("admin:p@ss word/100%").toString("base64");
    expect(maskSecretText(`sent ${basic}`, known).text).toBe("sent [hidden: qBittorrent password]");
    expect(
      maskSecretText(JSON.stringify({ note: 'He said "x"', v: "p@ss word/100%" }), known).text,
    ).toBe('{"note":"He said \\"x\\"","v":"[hidden: qBittorrent password]"}');
  });

  it("only replaces a short value as a whole word, and never a very short one", () => {
    const out = maskSecretText("summer nights; the summertime list; it is summer.", [
      ...known,
      { value: "plex", label: "tiny" },
    ]);
    expect(out.text).toBe(
      "[hidden: NAS password] nights; the summertime list; it is [hidden: NAS password].",
    );
    expect(maskSecretText("plex is up", [{ value: "plex", label: "tiny" }]).text).toBe(
      "plex is up",
    );
  });

  it("keeps a label from breaking JSON", () => {
    const out = maskSecretText(JSON.stringify({ a: PROWLARR }), [
      { value: PROWLARR, label: 'My "odd" [label]\\' },
    ]);
    expect(JSON.parse(out.text)).toEqual({ a: "[hidden: My odd label]" });
  });
});

describe("Hearth's shared mask", () => {
  it("loads the vault's values, and reads them again when the vault changes", async () => {
    let list = [{ value: PROWLARR, label: "Prowlarr key" }];
    const m = new SecretMasker();
    m.configure(async () => list);
    await m.fresh();
    expect(m.text(`id ${PROWLARR}`)).toBe("id [hidden: Prowlarr key]");
    list = [...list, { value: "Tr4nsmission-Pass", label: "Transmission password" }];
    expect(m.text("it said Tr4nsmission-Pass")).toBe("it said Tr4nsmission-Pass");
    m.invalidate();
    await m.fresh();
    expect(m.text("it said Tr4nsmission-Pass")).toBe("it said [hidden: Transmission password]");
  });

  it("still masks shapes when the vault cannot be read", async () => {
    const m = new SecretMasker();
    m.configure(async () => {
      throw new Error("locked");
    });
    await m.fresh();
    expect(m.text(`?apikey=${GEEK}`)).toBe("?apikey=[hidden]");
  });

  it("remembers a value it hid by name, and hides it where nothing names it", () => {
    const m = new SecretMasker();
    expect(m.text(`the link was https://x.example/dl/${GEEK}/file.nzb`)).toContain(GEEK);
    expect(m.text(`https://api.nzbgeek.info/api?apikey=${GEEK}`)).not.toContain(GEEK);
    expect(m.text(`the link was https://x.example/dl/${GEEK}/file.nzb`)).toBe(
      "the link was https://x.example/dl/[hidden]/file.nzb",
    );
  });

  it("hides a value Hearth just saved or used, protected ones too", () => {
    const m = new SecretMasker();
    m.meet({ value: "Protected-Value-77", label: "Router password" });
    expect(m.text("saw Protected-Value-77")).toBe("saw [hidden: Router password]");
  });

  it("masks inside objects and keeps their shape (a shell command's output)", () => {
    const m = new SecretMasker();
    const count = { n: 0 };
    // A field an app named "__proto__" is copied as an ordinary field, nothing more.
    const odd = m.deep(JSON.parse('{"__proto__":{"polluted":"yes"},"a":1}') as object);
    expect(Object.keys(odd)).toEqual(["__proto__", "a"]);
    expect(({} as { polluted?: string }).polluted).toBeUndefined();
    expect((odd as { polluted?: string }).polluted).toBeUndefined();
    const out = m.deep(
      {
        stdout: `<ApiKey>${PROWLARR}</ApiKey>\n`,
        stderr: "",
        interrupted: false,
        nested: [{ apiKey: GEEK, name: "apiKey", value: SCENE, id: 3 }],
      },
      count,
    );
    expect(out).toEqual({
      stdout: "<ApiKey>[hidden]</ApiKey>\n",
      stderr: "",
      interrupted: false,
      nested: [{ apiKey: "[hidden]", name: "apiKey", value: "[hidden]", id: 3 }],
    });
    expect(count.n).toBe(3);
  });
});
