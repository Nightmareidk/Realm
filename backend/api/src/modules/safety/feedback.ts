import { type AdminFeedback, FeedbackBody, FeedbackReceipt } from "@realm/contracts";
import { and, desc, eq, isNotNull, isNull, schema, sql } from "@realm/db";
import { Limits, layoutFromText } from "@realm/server-core";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Deps } from "../../deps";
import { summaryColumns, toUserSummary } from "../../lib/serialize-spaces";
import { authOf, requireAuth } from "../../plugins/context";
import { enforceLimit } from "../../plugins/security";

const { feedback, users } = schema;

/** Only a plain "android/0.1.9" is kept; anything else sent in the header is dropped. */
const CLIENT = /^[a-z]{2,10}\/\d{1,4}(\.\d{1,4}){1,3}$/;

export class FeedbackService {
  constructor(private readonly deps: Deps) {}

  async send(userId: bigint, body: FeedbackBody, client: unknown): Promise<FeedbackReceipt> {
    const id = this.deps.ids.next();
    await this.deps.db.insert(feedback).values({
      id,
      userId,
      kind: body.kind,
      message: body.message,
      client: typeof client === "string" && CLIENT.test(client) ? client : null,
    });
    if (body.kind === "child_safety") await this.alert(id.toString());
    return { id: id.toString() };
  }

  /** A person has to see these soon. What was written stays on Realm, never in the email. */
  private async alert(feedbackId: string) {
    this.deps.logger.warn({ feedbackId }, "safety: child safety feedback needs Realm's attention");
    const to = this.deps.config.REALM_SAFETY_EMAIL;
    if (!to) return;
    const subject = "Realm: a child safety message needs you";
    const text = `Someone sent a child safety concern from Settings.\n\nMessage ${feedbackId}. Read it on the Admin page, under Feedback, and report it to the authorities where the law requires.\n`;
    const why = "You get these because this address is set as Realm's safety inbox.";
    await this.deps.mailer
      .send({ to, subject, text, layout: layoutFromText(subject, text, why) })
      .catch((err) => this.deps.logger.error({ err, feedbackId }, "safety: alert email failed"));
  }

  /** For staff: child safety first, then the oldest waiting. */
  async list(done: boolean): Promise<AdminFeedback[]> {
    const rows = await this.deps.db
      .select({ f: feedback, user: summaryColumns })
      .from(feedback)
      .innerJoin(users, eq(users.id, feedback.userId))
      .where(done ? isNotNull(feedback.handledAt) : isNull(feedback.handledAt))
      .orderBy(
        ...(done
          ? [desc(feedback.id)]
          : [sql`(${feedback.kind} = 'child_safety') desc`, feedback.id]),
      )
      .limit(100);
    return rows.map(({ f, user }) => ({
      id: f.id.toString(),
      user: toUserSummary(user),
      kind: f.kind,
      message: f.message,
      client: f.client,
      done: f.handledAt !== null,
      createdAt: f.createdAt.toISOString(),
    }));
  }

  /** False when it doesn't exist or was already done. */
  async finish(actorId: bigint, feedbackId: bigint): Promise<boolean> {
    const rows = await this.deps.db
      .update(feedback)
      .set({ handledBy: actorId, handledAt: new Date() })
      .where(and(eq(feedback.id, feedbackId), isNull(feedback.handledAt)))
      .returning({ id: feedback.id });
    return rows.length > 0;
  }
}

/** `/feedback`: write to Realm without leaving the app. */
export const feedbackRoutes =
  (deps: Deps): FastifyPluginAsyncZod =>
  async (app) => {
    const service = new FeedbackService(deps);
    app.post(
      "/",
      {
        preHandler: requireAuth,
        schema: { body: FeedbackBody, response: { 201: FeedbackReceipt } },
      },
      async (req, reply) => {
        const { userId } = authOf(req);
        await enforceLimit(deps, Limits.feedback, userId.toString());
        return reply
          .status(201)
          .send(await service.send(userId, req.body, req.headers["x-realm-client"]));
      },
    );
  };
