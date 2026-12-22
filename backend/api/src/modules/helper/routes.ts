import { Limits, layoutFromText } from "@realm/server-core";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Deps } from "../../deps";
import { AppError } from "../../lib/errors";
import { authOf, requireAuth } from "../../plugins/context";
import { checkLimit, enforceLimit } from "../../plugins/security";

/**
 * `/helper`: the AI message helper. The user says what they want to say to a friend or a group,
 * and the helper writes the message. It sees only what the user types on its screen: never their
 * chats, posts or account details, and nothing is stored. The AI service (Groq) is called only
 * from here, with the key in GROQ_API_KEY; the app never talks to it.
 *
 * Reports on an answer (wrong, rude) are emailed to the owner's inbox (REALM_ALERT_EMAIL, else
 * REALM_SAFETY_EMAIL) and kept for 90 days under `helper:report:<id>`.
 */

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const TIMEOUT_MS = 20_000;
const MAX_MESSAGE = 1000;
const MAX_ANSWER = 4000;
const MAX_REASON = 300;
const REPORT_KEEP_SECONDS = 90 * 86_400;

const SYSTEM_PROMPT =
  "You are the message helper of Realm, a social app. The user tells you what they want to say " +
  "to a friend or to a group, and you write that message for them. Answer only with the ready " +
  "message, in the language of the user, short and natural, with no explanation and no quotation " +
  "marks. Keep the meaning of the user and the tone they ask for. If the request is not about " +
  "writing or rewording a message, say in one sentence that you only help write messages. Never " +
  "write threats, insults, harassment or messages that pretend to be someone else.";

const unavailable = () =>
  new AppError(503, "HELPER_UNAVAILABLE", "The helper isn't available right now. Try again soon.");

export const HelperAsk = z.object({ message: z.string().trim().min(1).max(MAX_MESSAGE) });
export const HelperReport = z.object({
  answer: z.string().trim().min(1).max(MAX_ANSWER),
  reason: z.string().trim().min(1).max(MAX_REASON),
});

/** Sends only the user's words and the system prompt to Groq; returns the written message. */
async function askModel(deps: Deps, message: string): Promise<string> {
  const key = deps.config.GROQ_API_KEY;
  if (!key) throw unavailable();
  let res: Response;
  try {
    res = await fetch(GROQ_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: deps.config.HELPER_MODEL,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: message },
        ],
        max_tokens: 600,
        temperature: 0.7,
        ...(deps.config.HELPER_MODEL.startsWith("openai/gpt-oss")
          ? { reasoning_effort: "low" }
          : {}),
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    deps.logger.warn({ err: (err as Error).name }, "helper: AI service unreachable");
    throw unavailable();
  }
  if (!res.ok) {
    // The status only: the body could echo parts of the request.
    deps.logger.warn({ status: res.status }, "helper: AI service answered an error");
    throw unavailable();
  }
  const data = (await res.json().catch(() => null)) as {
    choices?: { message?: { content?: unknown } }[];
  } | null;
  const answer = data?.choices?.[0]?.message?.content;
  if (typeof answer !== "string" || !answer.trim()) throw unavailable();
  return answer.trim().slice(0, MAX_ANSWER);
}

export const helperRoutes =
  (deps: Deps): FastifyPluginAsyncZod =>
  async (app) => {
    // For the course, remove after it: the website (signed in with its cookie) gets the helper
    // only while COURSE_DEMO_MODE is on. The app (its own token) always does.
    app.addHook("preHandler", async (req) => {
      if (deps.config.COURSE_DEMO_MODE !== "on" && req.authVia === "cookie") {
        throw new AppError(404, "NOT_FOUND", "Not found");
      }
    });

    app.post(
      "/write",
      // Quiet: no request lines for what people ask.
      {
        preHandler: requireAuth,
        logLevel: "warn",
        schema: {
          body: HelperAsk,
          response: { 200: z.object({ answer: z.string(), left: z.number().int() }) },
        },
      },
      async (req) => {
        const user = authOf(req).userId.toString();
        await enforceLimit(deps, Limits.helperBurst, user);
        await checkLimit(deps, Limits.helperWrite, user);
        const answer = await askModel(deps, req.body.message);
        // Only an answer that came back uses up one of the day's 20.
        const used = await deps.limiter.hit(Limits.helperWrite, user);
        return { answer, left: used.remaining };
      },
    );

    app.post(
      "/report",
      {
        preHandler: requireAuth,
        logLevel: "warn",
        schema: { body: HelperReport, response: { 201: z.object({ reportId: z.string() }) } },
      },
      async (req, reply) => {
        const user = authOf(req).userId.toString();
        await enforceLimit(deps, Limits.helperReport, user);
        const reportId = deps.ids.next().toString();
        const { answer, reason } = req.body;
        const reportedAt = new Date().toISOString();
        await deps.kv.set(
          `helper:report:${reportId}`,
          JSON.stringify({ reporter: user, answer, reason, reportedAt }),
          REPORT_KEEP_SECONDS,
        );
        deps.logger.warn({ reportId }, "helper: an answer was reported");
        const to = deps.config.REALM_ALERT_EMAIL ?? deps.config.REALM_SAFETY_EMAIL;
        if (to) {
          const subject = "Realm: a message helper answer was reported";
          const text = `Report ${reportId}, ${reportedAt}, from user ${user}.\n\nReason:\n${reason}\n\nThe answer:\n${answer}\n`;
          const why = "You get these because this address is set as Realm's alert inbox.";
          await deps.mailer
            .send({ to, subject, text, layout: layoutFromText(subject, text, why) })
            .catch((err) => deps.logger.error({ err, reportId }, "helper: report email failed"));
        }
        return reply.status(201).send({ reportId });
      },
    );
  };
