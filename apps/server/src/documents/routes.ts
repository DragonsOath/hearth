import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  DOCUMENT_PROBLEMS,
  ROOM_DOCUMENT_LIMITS,
  cleanDocumentPath,
  documentName,
  isRoomId,
  isRoomKind,
  type RoomDocumentList,
  type RoomKind,
  type RoomRef,
} from "@dragon-control/core";
import { DocumentError, type RoomDocuments } from "./store";

/**
 * The Documents section's routes, for the Council and the War Room alike:
 *
 *   GET    /api/documents/:kind/:id            the room's documents, and the limits
 *   POST   /api/documents/:kind/:id            one document, as raw bytes; its place in the room
 *                                              is the `x-filename` header (URL-encoded, folders
 *                                              included: "letters%2Fcover.docx")
 *   DELETE /api/documents/:kind/:id?path=...   removes Hearth's copy of one
 *
 * Who may use them is each room's own rule (`guard`): a Council's documents are as private as the
 * Council, a project's as the War Room. Like every /api route they need a signed-in session first.
 */

export interface DocumentRoom {
  /** Whether this request may see the room's documents. Sends its own refusal when not. */
  guard(request: FastifyRequest, reply: FastifyReply): boolean;
  /** Whether there is such a room. */
  exists(id: string): boolean;
  /** Called after a document was added or removed (to copy it where agents read, and tell pages). */
  changed?(id: string): void;
}

export type DocumentRooms = Record<RoomKind, DocumentRoom>;

type Where = { Params: { kind: string; id: string } };

export function registerDocumentRoutes(
  app: FastifyInstance,
  docs: RoomDocuments,
  rooms: DocumentRooms,
) {
  /** The room a request names, or null once a refusal has been sent. */
  const roomOf = (r: FastifyRequest<Where>, reply: FastifyReply): RoomRef | null => {
    const { kind, id } = r.params;
    if (!isRoomKind(kind) || !isRoomId(id)) {
      void reply.code(404).send({ error: "documents", message: DOCUMENT_PROBLEMS.room });
      return null;
    }
    if (!rooms[kind].guard(r, reply)) return null;
    if (!rooms[kind].exists(id)) {
      void reply.code(404).send({ error: "documents", message: DOCUMENT_PROBLEMS.room });
      return null;
    }
    return { kind, id };
  };
  const fail = (reply: FastifyReply, e: unknown) => {
    if (e instanceof DocumentError)
      return reply.code(400).send({ error: "documents", message: e.message });
    throw e;
  };
  const listOf = (room: RoomRef): RoomDocumentList => {
    const documents = docs.list(room);
    return {
      documents,
      totalBytes: documents.reduce((n, d) => n + d.size, 0),
      limits: ROOM_DOCUMENT_LIMITS,
    };
  };
  /** The document's place in the room, as the browser named it (not yet trusted). */
  const nameOf = (r: FastifyRequest): string | null => {
    const header = r.headers["x-filename"];
    if (typeof header !== "string" || !header) return null;
    try {
      return decodeURIComponent(header);
    } catch {
      return null;
    }
  };

  app.get<Where>("/api/documents/:kind/:id", async (r, reply) => {
    const room = roomOf(r, reply);
    if (!room) return reply;
    try {
      return listOf(room);
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.delete<Where & { Querystring: { path?: string } }>(
    "/api/documents/:kind/:id",
    async (r, reply) => {
      const room = roomOf(r, reply);
      if (!room) return reply;
      try {
        docs.remove(room, r.query.path);
        rooms[room.kind].changed?.(room.id);
        return listOf(room);
      } catch (e) {
        return fail(reply, e);
      }
    },
  );

  // Raw bytes in: their own scope, so Hearth's JSON parser is not involved (the same way the War
  // Room takes a project upload).
  void app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser(
      "*",
      // A little over the limit, so a file just past it is refused by name, below.
      { parseAs: "buffer", bodyLimit: ROOM_DOCUMENT_LIMITS.fileBytes + 64 * 1024 },
      (_r, b, done) => done(null, b),
    );
    // A body far past the limit never reaches the route: Fastify refuses it, and the owner still
    // gets the same plain words.
    scope.setErrorHandler((err: { code?: string; statusCode?: number }, r, reply) => {
      if (err.code === "FST_ERR_CTP_BODY_TOO_LARGE" || err.statusCode === 413) {
        const clean = cleanDocumentPath(nameOf(r));
        return reply.code(413).send({
          error: "documents",
          message: DOCUMENT_PROBLEMS.tooBig(clean ? documentName(clean) : "That file"),
        });
      }
      throw err;
    });
    scope.post<Where>("/api/documents/:kind/:id", async (r, reply) => {
      const room = roomOf(r, reply);
      if (!room) return reply;
      const name = nameOf(r);
      const body = Buffer.isBuffer(r.body) ? r.body : Buffer.alloc(0);
      try {
        const document = docs.add(room, name, body);
        rooms[room.kind].changed?.(room.id);
        return { document, ...listOf(room) };
      } catch (e) {
        // Too large is its own answer (413), like a body Fastify itself refused.
        if (e instanceof DocumentError && body.length > ROOM_DOCUMENT_LIMITS.fileBytes) {
          const clean = cleanDocumentPath(name);
          if (clean && e.message === DOCUMENT_PROBLEMS.tooBig(documentName(clean)))
            return reply.code(413).send({ error: "documents", message: e.message });
        }
        return fail(reply, e);
      }
    });
  });
}
