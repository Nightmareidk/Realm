import { Limits } from "@realm/server-core";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  browser,
  createTestApp,
  newAccount,
  sessionCookie,
  type TestContext,
} from "../../test/helpers";

let t: TestContext;
let ip = 0;

beforeAll(async () => {
  t = await createTestApp();
  // These tests call from the website, which has the helper while the course switch is on.
  t.deps.config.COURSE_DEMO_MODE = "on";
});
afterAll(async () => {
  await t.close();
});
afterEach(() => {
  vi.unstubAllGlobals();
  t.deps.config.GROQ_API_KEY = undefined;
});

async function signedIn() {
  const res = await t.app.inject({
    method: "POST",
    url: "/v1/auth/register",
    headers: browser(),
    payload: newAccount(),
    remoteAddress: `10.9.${Math.floor(++ip / 250)}.${ip % 250}`,
  });
  return { cookie: sessionCookie(res) as string, id: res.json().user.id as string };
}

const call = (cookie: string | undefined, url: string, payload: unknown) =>
  t.app.inject({
    method: "POST",
    url: `/v1/helper${url}`,
    headers: browser(cookie),
    payload: payload as object,
  });

/** A stand-in for Groq that answers `answer`, or fails with `status`. */
function fakeGroq(answer: string, status = 200) {
  const fn = vi.fn(async (_url: string, init: RequestInit) => {
    const sent = JSON.parse(String(init.body));
    expect(sent.messages.at(-1).content).toBeTypeOf("string");
    return new Response(JSON.stringify({ choices: [{ message: { content: answer } }] }), {
      status,
    });
  });
  vi.stubGlobal("fetch", fn);
  t.deps.config.GROQ_API_KEY = "test-key";
  return fn;
}

describe("the AI message helper", () => {
  it("writes a message from only what the user typed, and counts down the day's 20", async () => {
    const { cookie } = await signedIn();
    const groq = fakeGroq("Hey! Are we still on for Friday?");

    const res = await call(cookie, "/write", { message: "ask Sam if Friday still works" });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ answer: "Hey! Are we still on for Friday?", left: 19 });
    const sent = JSON.parse(String(groq.mock.calls[0]?.[1].body));
    expect(sent.messages).toHaveLength(2); // the system prompt and the user's words, nothing else
    expect(sent.messages[1].content).toBe("ask Sam if Friday still works");
  });

  it("needs a sign-in, and checks the message", async () => {
    fakeGroq("x");
    const { cookie } = await signedIn();
    expect((await call(undefined, "/write", { message: "hi" })).statusCode).toBe(401);
    expect((await call(cookie, "/write", { message: "   " })).statusCode).toBe(400);
    expect((await call(cookie, "/write", { message: "a".repeat(1001) })).statusCode).toBe(400);
  });

  it("says it's not available when the AI service fails, without using one of the 20", async () => {
    const { cookie } = await signedIn();
    expect((await call(cookie, "/write", { message: "hi" })).statusCode).toBe(503); // no key
    fakeGroq("", 500);
    const failed = await call(cookie, "/write", { message: "hi" });
    expect(failed.statusCode).toBe(503);
    expect(failed.json().error.code).toBe("HELPER_UNAVAILABLE");
    fakeGroq("Hi!");
    expect((await call(cookie, "/write", { message: "hi" })).json().left).toBe(19);
  });

  it("stops at 20 answers a day", async () => {
    const { cookie, id: user } = await signedIn();
    fakeGroq("ok");
    // Use up 19 without going through the burst limit.
    for (let i = 0; i < 19; i++) await t.deps.limiter.hit(Limits.helperWrite, user);
    expect((await call(cookie, "/write", { message: "one more" })).json().left).toBe(0);
    expect((await call(cookie, "/write", { message: "and another" })).statusCode).toBe(429);
  });

  it("takes a report, emails the owner, and keeps it", async () => {
    const { cookie } = await signedIn();
    t.deps.config.REALM_ALERT_EMAIL = "owner@example.com";
    try {
      const res = await call(cookie, "/report", { answer: "A rude answer", reason: "It is rude" });
      expect(res.statusCode).toBe(201);
      const { reportId } = res.json();
      expect(t.mailer.last("owner@example.com")?.text).toContain("It is rude");
      const kept = JSON.parse((await t.deps.kv.get(`helper:report:${reportId}`)) as string);
      expect(kept).toMatchObject({ answer: "A rude answer", reason: "It is rude" });
      expect((await call(cookie, "/report", { answer: "x", reason: " " })).statusCode).toBe(400);
      expect((await call(undefined, "/report", { answer: "x", reason: "y" })).statusCode).toBe(401);
    } finally {
      t.deps.config.REALM_ALERT_EMAIL = undefined;
    }
  });

  it("answers the website only while COURSE_DEMO_MODE is on; the app always", async () => {
    const { cookie } = await signedIn();
    const app = await t.app.inject({
      method: "POST",
      url: "/v1/auth/register",
      headers: { "x-realm-client": "android/0.1.8" },
      payload: newAccount(),
      remoteAddress: `10.9.${Math.floor(++ip / 250)}.${ip % 250}`,
    });
    const token = app.json().token as string;
    expect(token).toBeTypeOf("string");
    fakeGroq("Hi!");
    t.deps.config.COURSE_DEMO_MODE = "off";
    try {
      expect((await call(cookie, "/write", { message: "hi" })).statusCode).toBe(404);
      expect((await call(cookie, "/report", { answer: "x", reason: "y" })).statusCode).toBe(404);
      const fromApp = await t.app.inject({
        method: "POST",
        url: "/v1/helper/write",
        headers: { authorization: `Bearer ${token}`, "x-realm-client": "android/0.1.8" },
        payload: { message: "hi" },
      });
      expect(fromApp.statusCode).toBe(200);
    } finally {
      t.deps.config.COURSE_DEMO_MODE = "on";
    }
  });
});
