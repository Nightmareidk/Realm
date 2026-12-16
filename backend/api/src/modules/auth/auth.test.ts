import { createHash } from "node:crypto";
import { eq, schema } from "@realm/db";
import { sha256Hex } from "@realm/server-core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  browser,
  createTestApp,
  newAccount,
  sessionCookie,
  type TestContext,
} from "../../test/helpers";

let t: TestContext;

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

let ip = 0;
/** Each simulated sign-up comes from its own IP (5 accounts per IP in 5 minutes). */
const nextIp = () => `10.0.${Math.floor(++ip / 250)}.${ip % 250}`;

async function register(account = newAccount(), remoteAddress = nextIp()) {
  const res = await t.app.inject({
    method: "POST",
    url: "/v1/auth/register",
    headers: browser(),
    payload: account,
    remoteAddress,
  });
  return { res, account, cookie: sessionCookie(res) };
}

function codeFrom(email: string): string {
  const mail = t.mailer.last(email);
  const code = mail?.text.match(/^(\d{6})$/m)?.[1];
  if (!code) throw new Error(`no verification code mailed to ${email}`);
  return code;
}

function tokenFrom(email: string, path: string): string {
  const mail = t.mailer.last(email);
  const token = mail?.text.match(new RegExp(`${path}\\?token=([\\w-]+)`))?.[1];
  if (!token) throw new Error(`no ${path} link mailed to ${email}`);
  return token;
}

describe("registration", () => {
  it("creates an account, a session cookie, and sends a verification email", async () => {
    const { res, account, cookie } = await register();
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.user.username).toBe(account.username);
    expect(body.user.emailVerified).toBe(false);
    expect(body.token).toBeUndefined(); // web clients never see the token
    expect(cookie).toBeTruthy();
    const setCookie = String(res.headers["set-cookie"]);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(t.mailer.last(account.email)?.subject).toMatch(/verify/i);
  });

  it("gives native clients a bearer token instead of a cookie", async () => {
    const res = await t.app.inject({
      method: "POST",
      url: "/v1/auth/register",
      headers: { "x-realm-client": "ios/1.0.0" },
      payload: newAccount(),
    });
    expect(res.statusCode).toBe(201);
    const { token, session } = res.json();
    expect(typeof token).toBe("string");
    expect(session.platform).toBe("ios");
    expect(sessionCookie(res)).toBeUndefined();

    const me = await t.app.inject({
      method: "GET",
      url: "/v1/users/@me",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(me.statusCode).toBe(200);
  });

  it("names an app session after the phone, stripped of anything that isn't plain text", async () => {
    const named = await t.app.inject({
      method: "POST",
      url: "/v1/auth/register",
      headers: { "x-realm-client": "android/0.1.0", "x-realm-device": "Google <b>Pixel 7</b>" },
      payload: newAccount(),
    });
    expect(named.json().session.deviceName).toBe("Realm app on Google bPixel 7b");
    const unnamed = await t.app.inject({
      method: "POST",
      url: "/v1/auth/register",
      headers: { "x-realm-client": "android/0.1.0" },
      payload: newAccount(),
    });
    expect(unnamed.json().session.deviceName).toBe("Realm app on Android phone");
  });

  it("saves usernames in lowercase, however they're typed", async () => {
    const { res } = await register(newAccount({ username: "NigHtmaRe_Up" }));
    expect(res.statusCode).toBe(201);
    expect(res.json().user.username).toBe("nightmare_up");
  });

  it("rejects taken usernames case-insensitively and taken emails", async () => {
    const { account } = await register();
    const dupeName = await register(newAccount({ username: account.username.toUpperCase() }));
    expect(dupeName.res.json().error.code).toBe("USERNAME_TAKEN");
    const dupeEmail = await register(newAccount({ email: account.email.toUpperCase() }));
    expect(dupeEmail.res.json().error.code).toBe("EMAIL_TAKEN");
  });

  it("rejects under-13s, reserved names, and weak passwords with field details", async () => {
    const young = await register(newAccount({ birthDate: new Date().toISOString().slice(0, 10) }));
    expect(young.res.statusCode).toBe(400);
    expect(young.res.json().error.code).toBe("VALIDATION_FAILED");
    expect(young.res.json().error.details.issues[0].path).toEqual(["birthDate"]);

    const reserved = await register(newAccount({ username: "admin" }));
    expect(reserved.res.json().error.code).toBe("USERNAME_RESERVED");

    const weak = await register(newAccount({ password: "short" }));
    expect(weak.res.json().error.details.issues[0].path).toEqual(["password"]);
  });

  it("rate-limits sign-ups per IP", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++)
      statuses.push((await register(newAccount(), "192.0.2.99")).res.statusCode);
    expect(statuses.slice(0, 5).every((s) => s === 201)).toBe(true);
    expect(statuses[5]).toBe(429);
  });

  it("doesn't count turned-down tries against the sign-up limit", async () => {
    const from = "192.0.2.77";
    for (let i = 0; i < 6; i++) {
      const tried = await register(newAccount({ password: "password123" }), from);
      expect(tried.res.json().error.code).toBe("PASSWORD_TOO_COMMON");
    }
    for (let i = 0; i < 5; i++) {
      expect((await register(newAccount(), from)).res.statusCode).toBe(201);
    }
  });

  it("allows 8-character passwords", async () => {
    const { res } = await register(newAccount({ password: "tq7#mVw2" }));
    expect(res.statusCode).toBe(201);
  });

  it("warns about a password found in breaches, then keeps it when asked", async () => {
    const password = "breached but mine 2026";
    const hash = createHash("sha1").update(password).digest("hex").toUpperCase();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response(`0000000000000000000000000000000000A:3

${hash.slice(5)}:42`),
    );
    const config = t.deps.config as { REALM_PWNED_PASSWORDS: boolean };
    config.REALM_PWNED_PASSWORDS = true;
    try {
      const account = newAccount({ password });
      const warned = await register(account);
      expect(warned.res.statusCode).toBe(400);
      expect(warned.res.json().error.code).toBe("PASSWORD_BREACHED");
      const kept = await register({ ...account, allowBreached: true } as never);
      expect(kept.res.statusCode).toBe(201);
    } finally {
      config.REALM_PWNED_PASSWORDS = false;
      fetchSpy.mockRestore();
    }
  });
});

describe("changing your password", () => {
  const change = (cookie: string | undefined, currentPassword: string, newPassword: string) =>
    t.app.inject({
      method: "POST",
      url: "/v1/auth/password/change",
      headers: browser(cookie),
      payload: { currentPassword, newPassword },
    });

  it("never pauses someone for picking a new password that's turned down", async () => {
    const { account, cookie } = await register();
    for (let i = 0; i < 10; i++) {
      const tried = await change(cookie, account.password, "password123");
      expect(tried.json().error.code).toBe("PASSWORD_TOO_COMMON");
    }
    expect((await change(cookie, account.password, "another long passphrase")).statusCode).toBe(
      204,
    );
  });

  it("pauses after too many wrong current passwords", async () => {
    const { cookie } = await register();
    const statuses: number[] = [];
    for (let i = 0; i < 9; i++) {
      statuses.push(
        (await change(cookie, "not my password at all", "fresh long passphrase")).statusCode,
      );
    }
    expect(statuses.slice(0, 8).every((s) => s === 401)).toBe(true);
    expect(statuses[8]).toBe(429);
  });
});

describe("login & sessions", () => {
  it("logs in with username or email, and rejects wrong passwords uniformly", async () => {
    const { account } = await register();
    for (const login of [account.username, account.email.toUpperCase()]) {
      const res = await t.app.inject({
        method: "POST",
        url: "/v1/auth/login",
        headers: browser(),
        payload: { login, password: account.password },
      });
      expect(res.statusCode).toBe(200);
    }
    const wrong = await t.app.inject({
      method: "POST",
      url: "/v1/auth/login",
      headers: browser(),
      payload: { login: account.username, password: "not the password" },
    });
    const unknown = await t.app.inject({
      method: "POST",
      url: "/v1/auth/login",
      headers: browser(),
      payload: { login: "nobody_here", password: "whatever-password" },
    });
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json().error.message).toBe(unknown.json().error.message);
  });

  it("signs in with a one-time emailed code that works once, without telling who has an account", async () => {
    const { account } = await register();
    const send = (login: string) =>
      t.app.inject({
        method: "POST",
        url: "/v1/auth/login/code/send",
        headers: browser(),
        payload: { login },
        remoteAddress: nextIp(),
      });
    const withCode = (emailCode: string) =>
      t.app.inject({
        method: "POST",
        url: "/v1/auth/login/code",
        headers: browser(),
        payload: { login: account.username, emailCode },
      });

    expect((await send("nobody_here_at_all")).statusCode).toBe(202);
    expect((await send(account.username)).statusCode).toBe(202);
    const mail = t.mailer.last(account.email);
    const code = mail?.text.match(/^(\d{4})$/m)?.[1];
    expect(code).toBeTruthy();

    const wrongCode = code === "0000" ? "1111" : "0000";
    expect((await withCode(wrongCode)).statusCode).toBe(401);
    const ok = await withCode(code as string);
    expect(ok.statusCode).toBe(200);
    expect(ok.json().user.username).toBe(account.username);
    expect(sessionCookie(ok)).toBeTruthy();
    expect((await withCode(code as string)).statusCode).toBe(401); // used up
  });

  it("turns password sign-in away when it's switched off, while the emailed code still works", async () => {
    const { account } = await register();
    const config = t.deps.config as { REALM_PASSWORD_SIGN_IN: "on" | "off" };
    config.REALM_PASSWORD_SIGN_IN = "off";
    try {
      const res = await t.app.inject({
        method: "POST",
        url: "/v1/auth/login",
        headers: browser(),
        payload: { login: account.username, password: account.password },
        remoteAddress: nextIp(),
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe("PASSWORD_SIGN_IN_OFF");
      expect(sessionCookie(res)).toBeUndefined();

      await t.app.inject({
        method: "POST",
        url: "/v1/auth/login/code/send",
        headers: browser(),
        payload: { login: account.username },
        remoteAddress: nextIp(),
      });
      const code = t.mailer.last(account.email)?.text.match(/^(\d{4})$/m)?.[1];
      const ok = await t.app.inject({
        method: "POST",
        url: "/v1/auth/login/code",
        headers: browser(),
        payload: { login: account.username, emailCode: code },
        remoteAddress: nextIp(),
      });
      expect(ok.statusCode).toBe(200);
    } finally {
      config.REALM_PASSWORD_SIGN_IN = "on";
    }
  });

  it("without passwords: signs up with none, and confirms deleting with an emailed code", async () => {
    const config = t.deps.config as { REALM_PASSWORD_SIGN_IN: "on" | "off" };
    const { password: _, ...body } = newAccount();
    const signUp = () =>
      t.app.inject({
        method: "POST",
        url: "/v1/auth/register",
        headers: browser(),
        payload: body,
        remoteAddress: nextIp(),
      });
    // With passwords on, one is still needed.
    expect((await signUp()).statusCode).toBe(400);
    try {
      config.REALM_PASSWORD_SIGN_IN = "off";
      const made = await signUp();
      expect(made.statusCode).toBe(201);
      const cookie = sessionCookie(made);
      const post = (url: string, payload?: object) =>
        t.app.inject({
          method: "POST",
          url: `/v1/users/@me/${url}`,
          headers: browser(cookie),
          ...(payload ? { payload } : {}),
        });
      expect((await post("delete", {})).statusCode).toBe(400);
      expect((await post("delete", { emailCode: "0000" })).statusCode).toBe(401);
      expect((await post("confirm-code")).statusCode).toBe(202);
      const code = t.mailer.last(body.email)?.subject.match(/\d{4}/)?.[0] as string;
      const wrong = code === "0000" ? "1111" : "0000";
      expect((await post("delete", { emailCode: wrong })).statusCode).toBe(401);
      expect((await post("delete", { emailCode: code })).statusCode).toBe(200);
    } finally {
      config.REALM_PASSWORD_SIGN_IN = "on";
    }
  });

  it("lets the review account sign in with its fixed code, and nobody else", async () => {
    const { account } = await register();
    const other = await register();
    const config = t.deps.config;
    const withCode = (login: string, emailCode: string) =>
      t.app.inject({
        method: "POST",
        url: "/v1/auth/login/code",
        headers: browser(),
        payload: { login, emailCode },
        remoteAddress: nextIp(),
      });
    try {
      // Not set up: the fixed code does nothing.
      expect((await withCode(account.email, "2468")).statusCode).toBe(401);

      config.AIASD_REVIEW_EMAIL = ` ${account.email.toUpperCase()} `;
      config.AIASD_REVIEW_CODE = "2468";
      const before = t.mailer.last(account.email);
      const send = await t.app.inject({
        method: "POST",
        url: "/v1/auth/login/code/send",
        headers: browser(),
        payload: { login: account.email },
        remoteAddress: nextIp(),
      });
      expect(send.statusCode).toBe(202);
      expect(t.mailer.last(account.email)).toBe(before); // no email for the review account

      expect((await withCode(account.email, "1357")).statusCode).toBe(401);
      expect((await withCode(other.account.email, "2468")).statusCode).toBe(401);
      expect((await withCode(account.username, "2468")).statusCode).toBe(401); // the address only
      const ok = await withCode(account.email, "2468");
      expect(ok.statusCode).toBe(200);
      expect(ok.json().user.username).toBe(account.username);
      expect((await withCode(account.email, "2468")).statusCode).toBe(200); // works again

      // The previous code keeps working next to the new one, for this account only, until it's unset.
      config.AIASD_REVIEW_CODE_OLD = "8642";
      expect((await withCode(account.email, "8642")).statusCode).toBe(200);
      expect((await withCode(account.email, "2468")).statusCode).toBe(200);
      expect((await withCode(other.account.email, "8642")).statusCode).toBe(401);
      config.AIASD_REVIEW_CODE_OLD = undefined;
      expect((await withCode(account.email, "8642")).statusCode).toBe(401);

      // A code that isn't 4 digits turns the review account off.
      config.AIASD_REVIEW_CODE = "24680";
      expect((await withCode(account.email, "24680")).statusCode).not.toBe(200);
    } finally {
      config.AIASD_REVIEW_EMAIL = undefined;
      config.AIASD_REVIEW_CODE = undefined;
      config.AIASD_REVIEW_CODE_OLD = undefined;
    }
  });

  it("lists sessions, revokes one, and logs out", async () => {
    const { account, cookie: first } = await register();
    const second = await t.app.inject({
      method: "POST",
      url: "/v1/auth/login",
      headers: { ...browser(), "user-agent": "Mozilla/5.0 (Windows NT 10.0) Firefox/140.0" },
      payload: { login: account.username, password: account.password },
    });
    const secondCookie = sessionCookie(second);

    const list = await t.app.inject({
      method: "GET",
      url: "/v1/auth/sessions",
      headers: browser(first),
    });
    const sessions = list.json().sessions as { id: string; current: boolean; deviceName: string }[];
    expect(sessions).toHaveLength(2);
    expect(sessions.filter((s) => s.current)).toHaveLength(1);
    expect(sessions.some((s) => s.deviceName === "Firefox on Windows")).toBe(true);

    const other = sessions.find((s) => !s.current);
    const revoke = await t.app.inject({
      method: "DELETE",
      url: `/v1/auth/sessions/${other?.id}`,
      headers: browser(first),
    });
    expect(revoke.statusCode).toBe(204);
    const afterRevoke = await t.app.inject({
      method: "GET",
      url: "/v1/users/@me",
      headers: browser(secondCookie),
    });
    expect(afterRevoke.statusCode).toBe(401);

    const logout = await t.app.inject({
      method: "POST",
      url: "/v1/auth/logout",
      headers: browser(first),
    });
    expect(logout.statusCode).toBe(204);
    const afterLogout = await t.app.inject({
      method: "GET",
      url: "/v1/users/@me",
      headers: browser(first),
    });
    expect(afterLogout.statusCode).toBe(401);
  });

  it("never extends a session when the web server only peeks at it", async () => {
    const { cookie } = await register();
    if (!cookie) throw new Error("no session cookie");
    // Bring the session near its end, inside the window where it would normally be extended.
    const soon = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    await t.deps.db
      .update(schema.sessions)
      .set({ expiresAt: soon })
      .where(eq(schema.sessions.tokenHash, sha256Hex(cookie)));
    await t.deps.kv.del(`sess:${sha256Hex(cookie)}`);

    const peek = await t.app.inject({
      method: "GET",
      url: "/v1/users/@me",
      headers: { ...browser(cookie), "x-realm-peek": "1" },
    });
    expect(peek.statusCode).toBe(200);
    expect(sessionCookie(peek)).toBeUndefined();

    const visit = await t.app.inject({
      method: "GET",
      url: "/v1/users/@me",
      headers: browser(cookie),
    });
    expect(visit.statusCode).toBe(200);
    expect(sessionCookie(visit)).toBe(cookie);
  });

  it("blocks cookie-authenticated mutations from foreign or missing origins (CSRF)", async () => {
    const { cookie } = await register();
    const foreign = await t.app.inject({
      method: "POST",
      url: "/v1/auth/logout",
      headers: { origin: "https://evil.example", cookie: `realm_session=${cookie}` },
    });
    expect(foreign.statusCode).toBe(403);
    const missing = await t.app.inject({
      method: "POST",
      url: "/v1/auth/logout",
      headers: { cookie: `realm_session=${cookie}` },
    });
    expect(missing.statusCode).toBe(403);
  });
});

describe("email verification", () => {
  it("verifies with the mailed 6-digit code", async () => {
    const { account, cookie } = await register();
    const bad = await t.app.inject({
      method: "POST",
      url: "/v1/auth/email/verify",
      headers: browser(cookie),
      payload: { code: "000000" === codeFrom(account.email) ? "111111" : "000000" },
    });
    expect(bad.json().error.code).toBe("INVALID_CODE");

    const ok = await t.app.inject({
      method: "POST",
      url: "/v1/auth/email/verify",
      headers: browser(cookie),
      payload: { code: codeFrom(account.email) },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().emailVerified).toBe(true);
  });

  it("verifies with the mailed link without being signed in", async () => {
    const { account } = await register();
    const res = await t.app.inject({
      method: "POST",
      url: "/v1/auth/email/verify",
      headers: browser(),
      payload: { token: tokenFrom(account.email, "/verify") },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().emailVerified).toBe(true);
  });

  it("locks a code after too many wrong attempts", async () => {
    const { account, cookie } = await register();
    const real = codeFrom(account.email);
    const wrong = real === "123456" ? "654321" : "123456";
    for (let i = 0; i < 5; i++) {
      await t.app.inject({
        method: "POST",
        url: "/v1/auth/email/verify",
        headers: browser(cookie),
        payload: { code: wrong },
      });
    }
    const res = await t.app.inject({
      method: "POST",
      url: "/v1/auth/email/verify",
      headers: browser(cookie),
      payload: { code: real },
    });
    expect(res.json().error.code).toBe("INVALID_CODE");
  });
});

describe("password reset", () => {
  it("never reveals whether an email has an account", async () => {
    const res = await t.app.inject({
      method: "POST",
      url: "/v1/auth/password/forgot",
      headers: browser(),
      payload: { email: "no-such-person@example.com" },
    });
    expect(res.statusCode).toBe(202);
  });

  it("resets with a single-use link and signs out every session", async () => {
    const { account, cookie } = await register();
    await t.app.inject({
      method: "POST",
      url: "/v1/auth/password/forgot",
      headers: browser(),
      payload: { email: account.email },
    });
    const token = tokenFrom(account.email, "/reset");
    const newPassword = "an entirely new passphrase";

    const reset = await t.app.inject({
      method: "POST",
      url: "/v1/auth/password/reset",
      headers: browser(),
      payload: { token, password: newPassword },
    });
    expect(reset.statusCode).toBe(204);

    const reuse = await t.app.inject({
      method: "POST",
      url: "/v1/auth/password/reset",
      headers: browser(),
      payload: { token, password: "yet another passphrase" },
    });
    expect(reuse.json().error.code).toBe("TOKEN_INVALID");

    const oldSession = await t.app.inject({
      method: "GET",
      url: "/v1/users/@me",
      headers: browser(cookie),
    });
    expect(oldSession.statusCode).toBe(401);

    const login = await t.app.inject({
      method: "POST",
      url: "/v1/auth/login",
      headers: browser(),
      payload: { login: account.email, password: newPassword },
    });
    expect(login.statusCode).toBe(200);
  });
});

describe("gateway tickets & releases", () => {
  it("issues single-use gateway tickets to signed-in users only", async () => {
    const anon = await t.app.inject({
      method: "POST",
      url: "/v1/gateway/tickets",
      headers: browser(),
    });
    expect(anon.statusCode).toBe(401);
    const { cookie } = await register();
    const res = await t.app.inject({
      method: "POST",
      url: "/v1/gateway/tickets",
      headers: browser(cookie),
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().ticket.length).toBeGreaterThan(30);
  });

  it("lists every native platform as coming soon", async () => {
    const res = await t.app.inject({ method: "GET", url: "/v1/releases" });
    const platforms = res
      .json()
      .releases.map((r: { platform: string; status: string }) => [r.platform, r.status]);
    expect(platforms).toEqual([
      ["windows", "coming_soon"],
      ["macos", "coming_soon"],
      ["linux", "coming_soon"],
      ["android", "coming_soon"],
      ["ios", "coming_soon"],
    ]);
  });
});

describe("sign-up's steps and the recovery details", () => {
  it("asks the age first and holds an under-age browser for a day, also on register", async () => {
    const remoteAddress = nextIp();
    const adult = await t.app.inject({
      method: "POST",
      url: "/v1/auth/age-check",
      headers: browser(),
      payload: { birthDate: "2001-04-12" },
      remoteAddress,
    });
    expect(adult.statusCode).toBe(204);

    const young = new Date();
    young.setUTCFullYear(young.getUTCFullYear() - 10);
    const child = await t.app.inject({
      method: "POST",
      url: "/v1/auth/age-check",
      headers: browser(),
      payload: { birthDate: young.toISOString().slice(0, 10) },
      remoteAddress,
    });
    expect(child.statusCode).toBe(403);
    expect(child.json().error.code).toBe("UNDER_AGE");
    const hold = child.cookies.find((c) => c.name === "realm_age_hold");
    expect(hold?.httpOnly).toBe(true);

    const retry = await t.app.inject({
      method: "POST",
      url: "/v1/auth/register",
      headers: { ...browser(), cookie: `realm_age_hold=${hold?.value}` },
      payload: newAccount(),
      remoteAddress,
    });
    expect(retry.statusCode).toBe(403);
    expect(retry.json().error.code).toBe("UNDER_AGE");

    const forged = await t.app.inject({
      method: "POST",
      url: "/v1/auth/age-check",
      headers: { ...browser(), cookie: `realm_age_hold=${Date.now()}.forged` },
      payload: { birthDate: "2001-04-12" },
      remoteAddress,
    });
    expect(forged.statusCode).toBe(204);
  });

  it("says whether a username is free, taken, reserved or not allowed", async () => {
    const { account } = await register();
    const check = async (username: string) =>
      (
        await t.app.inject({
          method: "GET",
          url: `/v1/auth/username-available?username=${encodeURIComponent(username)}`,
          headers: browser(),
        })
      ).json();
    expect(await check(account.username.toUpperCase())).toEqual({
      available: false,
      reason: "taken",
    });
    expect(await check("admin")).toEqual({ available: false, reason: "reserved" });
    expect(await check("a b")).toEqual({ available: false, reason: "invalid" });
    expect(await check(`fresh_${Date.now() % 100000}`)).toEqual({ available: true });
  });

  it("refuses common passwords and the account's own name as a password", async () => {
    const common = await register(newAccount({ password: "1234567890" }));
    expect(common.res.json().error.code).toBe("PASSWORD_TOO_COMMON");
    const own = newAccount();
    const named = await register({ ...own, password: `${own.username}2026` });
    expect(named.res.json().error.code).toBe("PASSWORD_TOO_COMMON");
  });

  it("keeps the colour picked on sign-up", async () => {
    const { cookie } = await register({ ...newAccount(), accent: "orchid" } as never);
    const settings = await t.app.inject({
      method: "GET",
      url: "/v1/users/@me/settings",
      headers: browser(cookie),
    });
    expect(settings.json().accent).toBe("orchid");
  });

  it("answers a verification link opened after verifying as success, not as broken", async () => {
    const { account, cookie } = await register();
    const token = tokenFrom(account.email, "/verify");
    await t.app.inject({
      method: "POST",
      url: "/v1/auth/email/verify",
      headers: browser(cookie),
      payload: { code: codeFrom(account.email) },
    });
    const late = await t.app.inject({
      method: "POST",
      url: "/v1/auth/email/verify",
      headers: browser(),
      payload: { token },
    });
    expect(late.statusCode).toBe(200);
    expect(late.json().emailVerified).toBe(true);
  });

  it("reports a reset link's state without using it up", async () => {
    const { account } = await register();
    await t.app.inject({
      method: "POST",
      url: "/v1/auth/password/forgot",
      headers: browser(),
      payload: { email: account.email },
    });
    const token = tokenFrom(account.email, "/reset");
    const status = async (tk: string) =>
      (
        await t.app.inject({
          method: "GET",
          url: `/v1/auth/password/reset/status?token=${tk}`,
          headers: browser(),
        })
      ).json().status;
    expect(await status(token)).toBe("valid");
    expect(await status(token)).toBe("valid");
    await t.app.inject({
      method: "POST",
      url: "/v1/auth/password/reset",
      headers: browser(),
      payload: { token, password: "a brand new passphrase" },
    });
    expect(await status(token)).toBe("used");
    expect(await status("x".repeat(43))).toBe("invalid");
  });
});
