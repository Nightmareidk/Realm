import {
  AccountBanBody,
  AdminAppealList,
  AdminFeedbackList,
  AdminOverview,
  AdminReportList,
  AdminTrack,
  AdminTrackBody,
  AdminUser,
  AdminUserDetail,
  AdminUserList,
  AdminUserQuery,
  AdminUserUpdate,
  AppealDecision,
  MyVerification,
  MyWarnings,
  ReportDecision,
  ReserveBody,
  ReservedList,
  Snowflake,
  StaffLog,
  StaffRole,
  VerificationDecision,
  VerificationList,
  VerificationRequestBody,
  WarnBody,
  WipeBody,
} from "@realm/contracts";
import { Limits } from "@realm/server-core";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Deps } from "../../deps";
import { AppError, notFound } from "../../lib/errors";
import { authOf, requireAuth } from "../../plugins/context";
import { enforceLimit } from "../../plugins/security";
import { AccountService } from "../account/service";
import { FeedbackService } from "../safety/feedback";
import { AdminService, RANK } from "./service";
import { TracksService } from "./tracks";

const Id = z.object({ id: Snowflake });
const Reason = z.object({ reason: z.string().trim().min(3, "Say why, for the record").max(300) });

/** `/users/@me/verification`: ask to be verified, and see how it went. */
export const verificationRoutes =
  (deps: Deps): FastifyPluginAsyncZod =>
  async (app) => {
    const admin = new AdminService(deps);
    app.get(
      "/@me/verification",
      { preHandler: requireAuth, schema: { response: { 200: MyVerification } } },
      async (req) => admin.myVerification(authOf(req).userId),
    );
    app.post(
      "/@me/verification",
      {
        preHandler: requireAuth,
        schema: { body: VerificationRequestBody, response: { 200: MyVerification } },
      },
      async (req) => {
        const { userId } = authOf(req);
        await enforceLimit(deps, Limits.verifyRequest, userId.toString());
        return admin.requestVerification(userId, req.body);
      },
    );
    // Warnings from staff, shown once when you next open Realm.
    app.get(
      "/@me/warnings",
      { preHandler: requireAuth, schema: { response: { 200: MyWarnings } } },
      async (req) => ({ items: await admin.bans.myWarnings(authOf(req).userId) }),
    );
    app.post(
      "/@me/warnings/:id/seen",
      { preHandler: requireAuth, schema: { params: Id } },
      async (req, reply) => {
        await admin.bans.seeWarning(authOf(req).userId, BigInt(req.params.id));
        return reply.status(204).send();
      },
    );
  };

/**
 * `/admin`: Realm's staff tools. Anyone who isn't staff gets "not found", so the pages don't
 * even admit to being there. Roles are read fresh from the database on every request.
 */
export const adminRoutes =
  (deps: Deps): FastifyPluginAsyncZod =>
  async (app) => {
    const admin = new AdminService(deps);
    const account = new AccountService(deps);
    const roles = new WeakMap<FastifyRequest, StaffRole>();
    const staff = (min: StaffRole) => async (req: FastifyRequest) => {
      await requireAuth(req);
      const me = await admin.staffOf(authOf(req).userId);
      if (!me || RANK[me.role] < RANK[min]) throw notFound("Page");
      // A stolen password alone must never open these pages.
      if (!me.twoStep) {
        throw new AppError(
          403,
          "STAFF_TWO_STEP",
          "Turn on two-step sign-in first. Staff pages need it.",
        );
      }
      roles.set(req, me.role);
    };
    const roleOf = (req: FastifyRequest) => roles.get(req) ?? "support";
    /** Who's acting, as what, and on which id from the address. */
    const who = (req: FastifyRequest): [bigint, StaffRole, bigint] => [
      authOf(req).userId,
      roleOf(req),
      BigInt((req.params as { id: string }).id),
    ];
    const limited = async (req: FastifyRequest) => {
      await enforceLimit(deps, Limits.staffAction, authOf(req).userId.toString());
    };

    app.get(
      "/overview",
      { preHandler: staff("support"), schema: { response: { 200: AdminOverview } } },
      async () => admin.overview(),
    );
    app.get(
      "/me",
      {
        preHandler: requireAuth,
        schema: { response: { 200: z.object({ role: StaffRole, twoStep: z.boolean() }) } },
      },
      async (req) => {
        const me = await admin.staffOf(authOf(req).userId);
        if (!me) throw notFound("Page");
        return me;
      },
    );

    // Accounts
    app.get(
      "/users",
      {
        preHandler: staff("support"),
        schema: { querystring: AdminUserQuery, response: { 200: AdminUserList } },
      },
      async (req) => ({ items: await admin.users(roleOf(req), req.query.q, req.query.filter) }),
    );
    app.patch(
      "/users/:id",
      {
        preHandler: staff("admin"),
        schema: { params: Id, body: AdminUserUpdate, response: { 200: AdminUser } },
      },
      async (req) => {
        await limited(req);
        return admin.updateUser(authOf(req).userId, roleOf(req), BigInt(req.params.id), req.body);
      },
    );
    app.post(
      "/users/:id/sign-out",
      { preHandler: staff("support"), schema: { params: Id, body: Reason } },
      async (req, reply) => {
        await limited(req);
        await admin.signOutEverywhere(...who(req), req.body.reason);
        return reply.status(204).send();
      },
    );
    app.get(
      "/users/:id",
      {
        preHandler: staff("support"),
        schema: { params: Id, response: { 200: AdminUserDetail } },
      },
      async (req) => admin.user(roleOf(req), BigInt(req.params.id)),
    );
    app.post(
      "/users/:id/reset-email",
      { preHandler: staff("support"), schema: { params: Id, body: Reason } },
      async (req, reply) => {
        await limited(req);
        await admin.sendReset(...who(req), req.body.reason);
        return reply.status(204).send();
      },
    );
    app.post(
      "/users/:id/warn",
      { preHandler: staff("moderator"), schema: { params: Id, body: WarnBody } },
      async (req, reply) => {
        await limited(req);
        await admin.warn(...who(req), req.body);
        return reply.status(204).send();
      },
    );
    app.post(
      "/users/:id/ban",
      { preHandler: staff("moderator"), schema: { params: Id, body: AccountBanBody } },
      async (req, reply) => {
        await limited(req);
        await admin.ban(...who(req), req.body);
        return reply.status(204).send();
      },
    );
    app.post(
      "/users/:id/unban",
      { preHandler: staff("admin"), schema: { params: Id, body: Reason } },
      async (req, reply) => {
        await limited(req);
        await admin.unban(...who(req), req.body.reason);
        return reply.status(204).send();
      },
    );
    app.post(
      "/users/:id/wipe",
      { preHandler: staff("owner"), schema: { params: Id, body: WipeBody } },
      async (req, reply) => {
        await limited(req);
        await admin.wipeTarget(...who(req), req.body.username);
        // A fresh code, so an unlocked laptop isn't enough to delete someone.
        const { userId } = authOf(req);
        await enforceLimit(deps, Limits.accountConfirm, userId.toString());
        const me = await account.user(userId);
        if (!me.mfaSecret || !(await account.checkSecondStep(me, req.body.code, req.ip))) {
          throw new AppError(401, "INVALID_CODE", "That code isn't right. Try the newest one.");
        }
        await admin.wipe(...who(req), req.body);
        return reply.status(204).send();
      },
    );
    app.post(
      "/users/:id/wipe/stop",
      { preHandler: staff("owner"), schema: { params: Id, body: Reason } },
      async (req, reply) => {
        await limited(req);
        await admin.stopWipe(...who(req), req.body.reason);
        return reply.status(204).send();
      },
    );

    // Appeals
    app.get(
      "/appeals",
      {
        preHandler: staff("admin"),
        schema: {
          querystring: z.object({
            status: z.enum(["pending", "accepted", "rejected"]).default("pending"),
          }),
          response: { 200: AdminAppealList },
        },
      },
      async (req) => ({ items: await admin.bans.appeals(req.query.status) }),
    );
    app.post(
      "/appeals/:id",
      { preHandler: staff("admin"), schema: { params: Id, body: AppealDecision } },
      async (req, reply) => {
        await limited(req);
        await admin.decideAppeal(...who(req), req.body);
        return reply.status(204).send();
      },
    );

    // Verification
    app.get(
      "/verification",
      {
        preHandler: staff("admin"),
        schema: {
          querystring: z.object({
            status: z.enum(["pending", "approved", "rejected"]).default("pending"),
          }),
          response: { 200: VerificationList },
        },
      },
      async (req) => ({ items: await admin.verificationQueue(req.query.status) }),
    );
    app.post(
      "/verification/:id",
      { preHandler: staff("admin"), schema: { params: Id, body: VerificationDecision } },
      async (req, reply) => {
        await limited(req);
        await admin.decideVerification(
          authOf(req).userId,
          BigInt(req.params.id),
          req.body.approve,
          req.body.reason,
        );
        return reply.status(204).send();
      },
    );

    // Realm's own music library: songs admins add for everyone.
    const tracks = new TracksService(deps);
    app.get(
      "/tracks",
      {
        preHandler: staff("admin"),
        schema: { response: { 200: z.object({ items: z.array(AdminTrack) }) } },
      },
      async () => ({ items: await tracks.list() }),
    );
    app.post(
      "/tracks",
      {
        preHandler: staff("admin"),
        schema: { body: AdminTrackBody, response: { 201: AdminTrack } },
      },
      async (req, reply) => {
        await limited(req);
        return reply.status(201).send(await tracks.add(authOf(req).userId, req.body));
      },
    );
    app.put(
      "/tracks/:id/hidden",
      {
        preHandler: staff("admin"),
        schema: { params: Id, body: z.object({ hidden: z.boolean() }) },
      },
      async (req, reply) => {
        await limited(req);
        await tracks.setHidden(authOf(req).userId, BigInt(req.params.id), req.body.hidden);
        return reply.status(204).send();
      },
    );

    // Kept-back names
    app.get(
      "/reserved",
      {
        preHandler: staff("admin"),
        schema: {
          querystring: z.object({ q: z.string().trim().max(60).optional() }),
          response: { 200: ReservedList },
        },
      },
      async (req) => admin.reserved(req.query.q),
    );
    app.post(
      "/reserved",
      { preHandler: staff("admin"), schema: { body: ReserveBody } },
      async (req, reply) => {
        await limited(req);
        await admin.reserve(authOf(req).userId, req.body.handle, req.body.label);
        return reply.status(204).send();
      },
    );
    app.delete(
      "/reserved/:handle",
      {
        preHandler: staff("admin"),
        schema: { params: z.object({ handle: z.string().min(1).max(60) }) },
      },
      async (req, reply) => {
        await limited(req);
        await admin.unreserve(authOf(req).userId, req.params.handle);
        return reply.status(204).send();
      },
    );

    // Reports
    app.get(
      "/reports",
      {
        preHandler: staff("moderator"),
        schema: {
          querystring: z.object({
            status: z.enum(["open", "actioned", "dismissed"]).default("open"),
          }),
          response: { 200: AdminReportList },
        },
      },
      async (req) => ({ items: await admin.reports(req.query.status) }),
    );
    app.post(
      "/reports/:id",
      { preHandler: staff("moderator"), schema: { params: Id, body: ReportDecision } },
      async (req, reply) => {
        await limited(req);
        await admin.decideReport(...who(req), req.body);
        return reply.status(204).send();
      },
    );

    // Feedback from Settings
    const feedback = new FeedbackService(deps);
    app.get(
      "/feedback",
      {
        preHandler: staff("moderator"),
        schema: {
          querystring: z.object({ status: z.enum(["open", "done"]).default("open") }),
          response: { 200: AdminFeedbackList },
        },
      },
      async (req) => ({ items: await feedback.list(req.query.status === "done") }),
    );
    app.post(
      "/feedback/:id/done",
      { preHandler: staff("moderator"), schema: { params: Id } },
      async (req, reply) => {
        await limited(req);
        const id = BigInt(req.params.id);
        if (!(await feedback.finish(authOf(req).userId, id))) throw notFound("Feedback");
        await admin.log(authOf(req).userId, "feedback.done", "feedback", req.params.id, {}, null);
        return reply.status(204).send();
      },
    );

    // The record
    app.get(
      "/log",
      { preHandler: staff("admin"), schema: { response: { 200: StaffLog } } },
      async () => ({ items: await admin.staffLog() }),
    );
  };
