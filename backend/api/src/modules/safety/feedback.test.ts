import { eq, schema } from "@realm/db";
import { newTotpSecret, seal } from "@realm/server-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  browser,
  createTestApp,
  newAccount,
  sessionCookie,
  type TestContext,
} from "../../test/helpers";
import { AccountService } from "../account/service";

let t: TestContext;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

let ip = 0;
async function person() {
  const res = await t.app.inject({
    method: "POST",
    url: "/v1/auth/register",
    headers: browser(),
    payload: newAccount(),
    remoteAddress: `10.77.0.${++ip}`,
  });
  const cookie = sessionCookie(res);
  if (!cookie) throw new Error(`no session: ${res.body}`);
  return { cookie, id: BigInt(res.json().user.id) };
}
const call = (
  cookie: string | undefined,
  method: "GET" | "POST",
  url: string,
  payload?: object,
  headers: Record<string, string> = {},
) =>
  t.app.inject({
    method,
    url: `/v1${url}`,
    headers: { ...browser(cookie), ...headers },
    ...(payload ? { payload } : {}),
  });
const makeStaff = (id: bigint, role: "moderator" | "support") =>
  t.deps.db
    .update(schema.users)
    .set({ staffRole: role, mfaSecret: seal(t.deps.config.REALM_SECRET, newTotpSecret()) })
    .where(eq(schema.users.id, id));

describe("feedback", () => {
  it("needs an account and a real message", async () => {
    const good = { kind: "idea", message: "More stickers please" };
    expect((await call(undefined, "POST", "/feedback", good)).statusCode).toBe(401);
    const noor = await person();
    for (const bad of [
      { kind: "idea", message: "    " },
      { kind: "nope", message: "More stickers please" },
      { kind: "idea", message: "x".repeat(2001) },
    ]) {
      expect((await call(noor.cookie, "POST", "/feedback", bad)).statusCode).toBe(400);
    }
  });

  it("reaches staff with child safety first, and can be marked done once", async () => {
    const noor = await person();
    const mod = await person();
    const support = await person();
    await makeStaff(mod.id, "moderator");
    await makeStaff(support.id, "support");
    const send = (kind: string, message: string, client: string) =>
      call(noor.cookie, "POST", "/feedback", { kind, message }, { "x-realm-client": client });
    expect((await send("problem", "The page is blank", "<b>web</b>")).statusCode).toBe(201);
    const sent = await send("child_safety", "Please look at @someone", "android/0.1.9");
    expect(sent.statusCode).toBe(201);

    const queue = await call(mod.cookie, "GET", "/admin/feedback");
    expect(queue.statusCode, queue.body).toBe(200);
    expect(queue.json().items).toMatchObject([
      { kind: "child_safety", message: "Please look at @someone", client: "android/0.1.9" },
      { kind: "problem", client: null },
    ]);
    expect((await call(mod.cookie, "GET", "/admin/overview")).json().openFeedback).toBe(2);
    // Private: not for other people, nor for support staff.
    expect((await call(noor.cookie, "GET", "/admin/feedback")).statusCode).toBe(404);
    expect((await call(support.cookie, "GET", "/admin/feedback")).statusCode).toBe(404);

    const done = `/admin/feedback/${sent.json().id}/done`;
    expect((await call(noor.cookie, "POST", done)).statusCode).toBe(404);
    expect((await call(mod.cookie, "POST", done)).statusCode).toBe(204);
    expect((await call(mod.cookie, "POST", done)).statusCode).toBe(404);
    expect((await call(mod.cookie, "GET", "/admin/feedback")).json().items).toHaveLength(1);
    expect(
      (await call(mod.cookie, "GET", "/admin/feedback?status=done")).json().items,
    ).toHaveLength(1);
  });

  it("alerts the safety inbox about child safety only, without the words", async () => {
    const noor = await person();
    const config = t.deps.config as { REALM_SAFETY_EMAIL?: string };
    const before = config.REALM_SAFETY_EMAIL;
    config.REALM_SAFETY_EMAIL = "safety@example.com";
    try {
      const mail = () => t.mailer.outbox.filter((m) => m.to === "safety@example.com");
      await call(noor.cookie, "POST", "/feedback", { kind: "idea", message: "A darker theme" });
      expect(mail()).toHaveLength(0);
      const message = "A private worry about someone";
      await call(noor.cookie, "POST", "/feedback", { kind: "child_safety", message });
      expect(mail()).toHaveLength(1);
      expect(JSON.stringify(mail()[0])).not.toContain(message);
    } finally {
      config.REALM_SAFETY_EMAIL = before;
    }
  });

  it("stops after 20 a day", async () => {
    const noor = await person();
    const body = { kind: "other", message: "Hello Realm" };
    for (let i = 0; i < 20; i++) {
      expect((await call(noor.cookie, "POST", "/feedback", body)).statusCode).toBe(201);
    }
    expect((await call(noor.cookie, "POST", "/feedback", body)).statusCode).toBe(429);
  });

  it("goes with a deleted account, except child safety concerns", async () => {
    const noor = await person();
    await call(noor.cookie, "POST", "/feedback", { kind: "idea", message: "More colours" });
    await call(noor.cookie, "POST", "/feedback", { kind: "child_safety", message: "Look at this" });
    await t.deps.db
      .update(schema.users)
      .set({ status: "deactivated", deletionScheduledAt: new Date(Date.now() - 1000) })
      .where(eq(schema.users.id, noor.id));
    await new AccountService(t.deps).sweepDeletions(new Date(), [noor.id]);
    const left = await t.deps.db
      .select({ kind: schema.feedback.kind })
      .from(schema.feedback)
      .where(eq(schema.feedback.userId, noor.id));
    expect(left).toEqual([{ kind: "child_safety" }]);
  });
});
