import {
  AckEncryptedBody,
  CommitEncryptedBody,
  Conversation,
  EncryptedGroupState,
  EncryptedInbox,
  EncryptedSent,
  InitEncryptedGroupBody,
  OpenEncryptedDmBody,
  ReportEncryptedBody,
  SendEncryptedBody,
  SetChatEncryptionBody,
  Snowflake,
} from "@realm/contracts";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { notFound } from "../../lib/errors";
import { authOf, requireAuth } from "../../plugins/context";
import type { E2eeChatService } from "./chat-service";

const ByChannel = z.object({ channelId: Snowflake });

/**
 * Refuses apps older than `least` (major * 1e6 + minor * 1e3 + patch), as if there were nothing
 * here. A request with no app version (the website, tests) isn't refused.
 */
const atLeast = (least: number) => async (req: FastifyRequest) => {
  const header = req.headers["x-realm-client"];
  const v = typeof header === "string" ? /\/(\d+)\.(\d+)\.(\d+)/.exec(header) : null;
  if (!v) return;
  const [major = 0, minor = 0, patch = 0] = v.slice(1).map(Number);
  if (major * 1e6 + minor * 1e3 + patch < least) throw notFound("Encrypted chats");
};

/**
 * `/e2ee/channels/...` and `/e2ee/inbox`: encrypted chats. The server takes and hands out
 * ciphertext only. Registered with the same quiet log level as the rest of `/e2ee`.
 */
export const e2eeChatRoutes =
  (chats: E2eeChatService): FastifyPluginAsyncZod =>
  async (app) => {
    app.addHook("preHandler", requireAuth);
    // Apps from before 0.1.5 can't get their encrypted chats back on a new phone, so they're told
    // there are none and keep using ordinary ones.
    app.addHook("preHandler", atLeast(1_005));

    app.post(
      "/channels",
      { schema: { body: OpenEncryptedDmBody, response: { 200: EncryptedGroupState } } },
      async (req) => chats.open(authOf(req), req.body.recipientId),
    );

    // Encryption as a switch inside the ordinary one-to-one chat came with 0.1.8.
    app.put(
      "/channels/:channelId/encryption",
      {
        preHandler: atLeast(1_008),
        schema: { params: ByChannel, body: SetChatEncryptionBody, response: { 200: Conversation } },
      },
      async (req) => chats.setEncryption(authOf(req), BigInt(req.params.channelId), req.body.on),
    );

    app.get(
      "/channels/:channelId",
      { schema: { params: ByChannel, response: { 200: EncryptedGroupState } } },
      async (req) => chats.state(authOf(req), BigInt(req.params.channelId)),
    );

    app.post(
      "/channels/:channelId/group",
      { schema: { params: ByChannel, body: InitEncryptedGroupBody } },
      async (req, reply) => {
        await chats.init(
          authOf(req),
          BigInt(req.params.channelId),
          req.body.welcomes,
          req.body.replace,
        );
        return reply.status(204).send();
      },
    );

    app.post(
      "/channels/:channelId/messages",
      {
        schema: { params: ByChannel, body: SendEncryptedBody, response: { 201: EncryptedSent } },
      },
      async (req, reply) =>
        reply
          .status(201)
          .send(await chats.send(authOf(req), BigInt(req.params.channelId), req.body)),
    );

    app.post(
      "/channels/:channelId/commits",
      {
        schema: { params: ByChannel, body: CommitEncryptedBody, response: { 201: EncryptedSent } },
      },
      async (req, reply) =>
        reply
          .status(201)
          .send(await chats.commit(authOf(req), BigInt(req.params.channelId), req.body)),
    );

    app.post(
      "/channels/:channelId/reports",
      { schema: { params: ByChannel, body: ReportEncryptedBody } },
      async (req, reply) => {
        await chats.report(authOf(req), BigInt(req.params.channelId), req.body);
        return reply.status(204).send();
      },
    );

    app.get("/inbox", { schema: { response: { 200: EncryptedInbox } } }, async (req) =>
      chats.inbox(authOf(req)),
    );

    app.post("/inbox/ack", { schema: { body: AckEncryptedBody } }, async (req, reply) => {
      await chats.ack(authOf(req), req.body.ids);
      return reply.status(204).send();
    });
  };
