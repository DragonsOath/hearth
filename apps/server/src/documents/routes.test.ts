import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  DOCUMENT_PROBLEMS,
  ROOM_DOCUMENT_LIMITS,
  type RoomDocumentList,
} from "@dragon-control/core";
import { registerDocumentRoutes, type DocumentRooms } from "./routes";
import { RoomDocuments } from "./store";

// The Documents section's routes: adding (raw bytes, the name in a header), listing, removing,
// and what they refuse. All samples are made up.

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});

const COUNCIL = "3f2b6c1e-9a4d-4e0f-8b7a-1c2d3e4f5a6b";

async function setup(opts: { allow?: boolean; broken?: boolean } = {}) {
  const home = mkdtempSync(path.join(tmpdir(), "hearth-doc-routes-"));
  cleanup.push(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }));
  writeFileSync(path.join(home, "secret.txt"), "keep out");
  const docs = new RoomDocuments({ root: path.join(home, "room-documents") });
  const changed: string[] = [];
  const rooms: DocumentRooms = {
    council: {
      guard: (_r, reply) => {
        if (opts.allow !== false) return true;
        void reply.code(403).send({ error: "owner-only", message: "Only you can open a Council." });
        return false;
      },
      exists: (id) => id === COUNCIL,
      changed: (id) => {
        if (opts.broken) throw new Error("the copy could not be made");
        changed.push(`council:${id}`);
      },
    },
    "war-room": {
      guard: () => true,
      exists: (id) => id === "bakery-site",
      // No `changed`: a room need not listen.
    },
  };
  const app: FastifyInstance = Fastify();
  // The rest of Hearth answers errors as JSON with a message; a stand-in for that here.
  app.setErrorHandler((err: { statusCode?: number; message: string }, _r, reply) =>
    reply.code(err.statusCode ?? 500).send({ error: "server", message: err.message }),
  );
  registerDocumentRoutes(app, docs, rooms);
  await app.ready();
  cleanup.push(() => app.close());
  const url = `/api/documents/council/${COUNCIL}`;
  const send = (name: string, body: Buffer | string, to = url) =>
    app.inject({
      method: "POST",
      url: to,
      headers: { "content-type": "application/octet-stream", "x-filename": name },
      payload: Buffer.isBuffer(body) ? body : Buffer.from(body),
    });
  return { home, docs, app, url, send, changed };
}

describe("the Documents routes", () => {
  it("adds a document from raw bytes, lists it, and removes it", async () => {
    const { app, url, send, changed, docs } = await setup();
    const empty = await app.inject({ method: "GET", url });
    expect(empty.statusCode).toBe(200);
    expect(empty.json<RoomDocumentList>()).toEqual({
      documents: [],
      totalBytes: 0,
      limits: ROOM_DOCUMENT_LIMITS,
    });

    const added = await send(
      encodeURIComponent("Letters/Zoë's cover letter.txt"),
      "Dear Riverbend Bakery",
    );
    expect(added.statusCode).toBe(200);
    expect(added.json().document).toMatchObject({
      path: "Letters/Zoë's cover letter.txt",
      name: "Zoë's cover letter.txt",
      size: 21,
      chatReadable: true,
    });
    expect(added.json().documents).toHaveLength(1);
    await send("photo.png", Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const list = (await app.inject({ method: "GET", url })).json<RoomDocumentList>();
    expect(list.documents.map((d) => d.path)).toEqual([
      "Letters/Zoë's cover letter.txt",
      "photo.png",
    ]);
    expect(list.totalBytes).toBe(25);
    expect(list.documents[1]).toMatchObject({
      chatReadable: false,
      chatNote: "An agent that only talks cannot see pictures.",
    });

    const removed = await app.inject({
      method: "DELETE",
      url: `${url}?path=${encodeURIComponent("Letters/Zoë's cover letter.txt")}`,
    });
    expect(removed.statusCode).toBe(200);
    expect(removed.json<RoomDocumentList>().documents.map((d) => d.path)).toEqual(["photo.png"]);
    expect(docs.list({ kind: "council", id: COUNCIL }).map((d) => d.path)).toEqual(["photo.png"]);
    // The room was told each time something changed (so copies and pages can follow).
    expect(changed).toEqual([`council:${COUNCIL}`, `council:${COUNCIL}`, `council:${COUNCIL}`]);
  });

  it("replaces a document sent again under the same name", async () => {
    const { app, url, send } = await setup();
    await send("notes.txt", "first");
    const again = await send("notes.txt", "second, longer");
    expect(again.statusCode).toBe(200);
    const list = (await app.inject({ method: "GET", url })).json<RoomDocumentList>();
    expect(list.documents).toHaveLength(1);
    expect(list.documents[0]).toMatchObject({ path: "notes.txt", size: 14 });
  });

  it("refuses names that could leave the room, and writes nothing anywhere", async () => {
    const { home, send } = await setup();
    for (const bad of [
      "..%2F..%2Fsecret",
      "..%2F..%2Fsecret.txt",
      "..%5C..%5Csecret.txt",
      "a%2F..%2F..%2F..%2Fsecret.txt",
      "%2Fetc%2Fpasswd",
      "C%3A%5CWindows%5Cwin.ini",
      "%5C%5Cserver%5Cshare%5Cx.txt",
      ".git%2Fconfig",
      "nul.txt",
      "%E0%A4%A", // Not valid URL encoding at all.
      "",
    ]) {
      const res = await send(bad, "x");
      expect(res.statusCode, bad).toBe(400);
      expect(res.json(), bad).toEqual({ error: "documents", message: DOCUMENT_PROBLEMS.name });
    }
    expect(readFileSync(path.join(home, "secret.txt"), "utf8")).toBe("keep out");
    expect(readdirSync(home).sort()).toEqual(["secret.txt"]);
  });

  it("decodes a name once: dots and slashes encoded twice are letters, kept inside the room", async () => {
    const { home, docs, send } = await setup();
    // Encoded once, every one of these is a way out, and is refused.
    for (const bad of [
      "%2e%2e%2fsecret.txt",
      "%2E%2E%2F%2E%2E%2Fsecret.txt",
      "%2e%2e%5csecret.txt",
    ]) {
      const res = await send(bad, "x");
      expect(res.statusCode, bad).toBe(400);
      expect(res.json(), bad).toEqual({ error: "documents", message: DOCUMENT_PROBLEMS.name });
    }
    // Encoded twice, what arrives is a name with percent signs in it. It is not decoded again.
    const twice = await send("%252e%252e%252fsecret.txt", "x");
    expect(twice.statusCode).toBe(200);
    expect(twice.json().document.path).toBe("%2e%2e%2fsecret.txt");
    const room = path.join(home, "room-documents", "council", COUNCIL, "files");
    expect(readdirSync(room)).toEqual(["%2e%2e%2fsecret.txt"]);
    expect(docs.list({ kind: "council", id: COUNCIL }).map((d) => d.path)).toEqual([
      "%2e%2e%2fsecret.txt",
    ]);
    expect(readFileSync(path.join(home, "secret.txt"), "utf8")).toBe("keep out");
    expect(readdirSync(home).sort()).toEqual(["room-documents", "secret.txt"]);
  });

  it("refuses a room id that is a way out, before anything is looked at", async () => {
    const { home, app } = await setup();
    for (const id of ["..", "%2e%2e", "..%2f..%2fsecret", "a%2fb", "%2e%2e%5c%2e%2e"]) {
      for (const method of ["GET", "DELETE", "POST"] as const) {
        const res = await app.inject({
          method,
          url: `/api/documents/council/${id}${method === "DELETE" ? "?path=secret.txt" : ""}`,
          ...(method === "POST"
            ? {
                headers: { "content-type": "application/octet-stream", "x-filename": "a.txt" },
                payload: Buffer.from("x"),
              }
            : {}),
        });
        expect(res.statusCode, `${method} ${id}`).toBe(404);
      }
    }
    expect(readFileSync(path.join(home, "secret.txt"), "utf8")).toBe("keep out");
    expect(readdirSync(home).sort()).toEqual(["secret.txt"]);
  });

  it("refuses a document with no name header, and an empty one", async () => {
    const { app, url, send } = await setup();
    const unnamed = await app.inject({
      method: "POST",
      url,
      headers: { "content-type": "application/octet-stream" },
      payload: Buffer.from("x"),
    });
    expect(unnamed.statusCode).toBe(400);
    expect(unnamed.json().message).toBe(DOCUMENT_PROBLEMS.name);
    const empty = await send("empty.txt", Buffer.alloc(0));
    expect(empty.statusCode).toBe(400);
    expect(empty.json().message).toBe(DOCUMENT_PROBLEMS.empty("empty.txt"));
    const noBody = await app.inject({ method: "POST", url, headers: { "x-filename": "a.txt" } });
    expect(noBody.statusCode).toBe(400);
    expect(noBody.json().message).toBe(DOCUMENT_PROBLEMS.empty("a.txt"));
  });

  it("answers a file that is too large with plain words, by name", async () => {
    const { app, url, send } = await setup();
    // Just past the limit: the route itself refuses it.
    const over = await send("big video.mp4", Buffer.alloc(ROOM_DOCUMENT_LIMITS.fileBytes + 1));
    expect(over.statusCode).toBe(413);
    expect(over.json()).toEqual({
      error: "documents",
      message: DOCUMENT_PROBLEMS.tooBig("big video.mp4"),
    });
    expect(over.json().message).toBe(
      '"big video.mp4" is larger than 25 MB, the most one document can be.',
    );
    // Far past it: refused before the route, in the same words.
    const far = await send(
      encodeURIComponent("films/huge.mkv"),
      Buffer.alloc(ROOM_DOCUMENT_LIMITS.fileBytes + 200 * 1024),
    );
    expect(far.statusCode).toBe(413);
    expect(far.json()).toEqual({
      error: "documents",
      message: DOCUMENT_PROBLEMS.tooBig("huge.mkv"),
    });
    expect((await app.inject({ method: "GET", url })).json().documents).toEqual([]);
  });

  it("refuses to remove what is not a document of this room, and never deletes outside it", async () => {
    const { home, app, url, send } = await setup();
    await send("a.txt", "mine");
    await send("b.txt", "the project's", "/api/documents/war-room/bakery-site");
    for (const bad of [
      "../../../secret.txt",
      "..\\..\\..\\secret.txt",
      "../../war-room/bakery-site/files/b.txt",
      path.join(home, "secret.txt"),
      "missing.txt",
      "",
    ]) {
      const res = await app.inject({
        method: "DELETE",
        url: `${url}?path=${encodeURIComponent(bad)}`,
      });
      expect(res.statusCode, bad).toBe(400);
      expect(res.json().message, bad).toBe(DOCUMENT_PROBLEMS.missing);
    }
    const noPath = await app.inject({ method: "DELETE", url });
    expect(noPath.statusCode).toBe(400);
    expect(readFileSync(path.join(home, "secret.txt"), "utf8")).toBe("keep out");
    expect(
      existsSync(path.join(home, "room-documents", "war-room", "bakery-site", "files", "b.txt")),
    ).toBe(true);
    expect((await app.inject({ method: "GET", url })).json().documents).toHaveLength(1);
  });

  it("answers 404 for a room that is not there, or is not a room at all", async () => {
    const { app, send } = await setup();
    for (const url of [
      "/api/documents/council/no-such-council",
      "/api/documents/lair/anything",
      "/api/documents/council/..%2F..%2Fsecret",
      "/api/documents/council/a.b",
    ]) {
      const got = await app.inject({ method: "GET", url });
      expect(got.statusCode, url).toBe(404);
      expect(got.json(), url).toEqual({ error: "documents", message: DOCUMENT_PROBLEMS.room });
      expect((await send("a.txt", "x", url)).statusCode, url).toBe(404);
      expect(
        (await app.inject({ method: "DELETE", url: `${url}?path=a.txt` })).statusCode,
        url,
      ).toBe(404);
    }
  });

  it("hands any other failure to Hearth's own error answer", async () => {
    const { send } = await setup({ broken: true });
    const res = await send("a.txt", "x");
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: "server", message: "the copy could not be made" });
  });

  it("leaves who may come in to the room's own rule", async () => {
    const { app, url, send, docs } = await setup({ allow: false });
    const got = await app.inject({ method: "GET", url });
    expect(got.statusCode).toBe(403);
    expect(got.json().message).toBe("Only you can open a Council.");
    expect((await send("a.txt", "x")).statusCode).toBe(403);
    expect((await app.inject({ method: "DELETE", url: `${url}?path=a.txt` })).statusCode).toBe(403);
    expect(docs.list({ kind: "council", id: COUNCIL })).toEqual([]);
    // The other kind of room has its own rule.
    expect(
      (await app.inject({ method: "GET", url: "/api/documents/war-room/bakery-site" })).statusCode,
    ).toBe(200);
  });
});
