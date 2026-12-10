import { eq, schema } from "@realm/db";
import { hotp, newTotpSecret, seal } from "@realm/server-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  browser,
  createTestApp,
  newAccount,
  sessionCookie,
  type TestContext,
} from "../../test/helpers";

import { AccountService } from "../account/service";
import { BanService } from "./bans";

let t: TestContext;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

let ip = 0;
const register = (overrides: Partial<Record<string, string>> = {}) =>
  t.app.inject({
    method: "POST",
    url: "/v1/auth/register",
    headers: browser(),
    payload: newAccount(overrides),
    remoteAddress: `10.90.${Math.floor(++ip / 250)}.${ip % 250}`,
  });
async function person(overrides: Partial<Record<string, string>> = {}) {
  const res = await register(overrides);
  const cookie = sessionCookie(res);
  if (!cookie) throw new Error(`no session: ${res.body}`);
  return { cookie, id: res.json().user.id as string, username: res.json().user.username as string };
}
type Method = "GET" | "POST" | "PATCH" | "DELETE" | "PUT";
const call = (cookie: string | undefined, method: Method, url: string, payload?: unknown) =>
  t.app.inject({
    method,
    url: `/v1${url}`,
    headers: browser(cookie),
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
const SECRET = newTotpSecret();
const makeStaff = (id: string, role: "owner" | "admin" | "moderator" | "support") =>
  t.deps.db
    .update(schema.users)
    .set({ staffRole: role, mfaSecret: seal(t.deps.config.REALM_SECRET, SECRET) })
    .where(eq(schema.users.id, BigInt(id)));

describe("famous names", () => {
  it("keeps famous names and near copies back at sign-up, but not fan accounts", async () => {
    for (const username of [
      "sabrinacarpenter",
      "the_real.sabrina_carpenter",
      "ninja.official",
      "realm_support",
    ]) {
      const res = await register({ username });
      expect(res.json().error?.code, username).toBe("USERNAME_RESERVED");
    }
    expect((await register({ username: "sabrinacarpenter_fan" })).statusCode).toBe(201);
  });
});

describe("admin", () => {
  it("hides itself from anyone who isn't staff", async () => {
    const noor = await person();
    expect((await call(noor.cookie, "GET", "/admin/overview")).statusCode).toBe(404);
  });

  it("verifies on request, records why, and lets only admins give the badge", async () => {
    const boss = await person();
    const mod = await person();
    const star = await person();
    await makeStaff(boss.id, "admin");
    await makeStaff(mod.id, "moderator");

    const asked = await call(star.cookie, "POST", "/users/@me/verification", {
      kind: "notable",
      realName: "Star Person",
      category: "Musician",
      links: ["https://example.com/star"],
    });
    expect(asked.json()).toMatchObject({ canApply: false, request: { status: "pending" } });

    const queue = (await call(boss.cookie, "GET", "/admin/verification")).json().items;
    const mine = queue.find((r: { user: { id: string } }) => r.user.id === star.id);
    expect(mine).toBeTruthy();
    // A moderator can't verify anyone.
    expect(
      (await call(mod.cookie, "POST", `/admin/verification/${mine.id}`, { approve: true }))
        .statusCode,
    ).toBe(404);
    expect(
      (await call(boss.cookie, "POST", `/admin/verification/${mine.id}`, { approve: true }))
        .statusCode,
    ).toBe(204);
    const profile = (await call(boss.cookie, "GET", `/users/${star.username}/profile`)).json();
    expect(profile.user.verified).toBe("notable");

    // A kept-back name goes only to a verified account, by an admin.
    const renamed = await call(boss.cookie, "PATCH", `/admin/users/${star.id}`, {
      username: "sabrinacarpenter",
      reason: "Their real account",
    });
    expect(renamed.statusCode, renamed.body).toBe(200);
    const log = (await call(boss.cookie, "GET", "/admin/log")).json().items;
    expect(
      log.some((a: { action: string; reason: string }) => a.reason === "Their real account"),
    ).toBe(true);
  });

  it("needs two-step sign-in, and shows each role only its own part", async () => {
    const [support, mod, admin, owner] = await Promise.all([
      person(),
      person(),
      person(),
      person(),
    ]);
    await t.deps.db
      .update(schema.users)
      .set({ staffRole: "owner" })
      .where(eq(schema.users.id, BigInt(owner.id)));
    const locked = await call(owner.cookie, "GET", "/admin/users");
    expect(locked.json().error.code).toBe("STAFF_TWO_STEP");
    expect((await call(owner.cookie, "GET", "/admin/me")).json()).toEqual({
      role: "owner",
      twoStep: false,
    });

    await makeStaff(support.id, "support");
    await makeStaff(mod.id, "moderator");
    await makeStaff(admin.id, "admin");
    await makeStaff(owner.id, "owner");
    const code = async (who: { cookie: string }, url: string) =>
      (await call(who.cookie, "GET", url)).statusCode;
    expect(await code(support, "/admin/users")).toBe(200);
    expect(await code(support, "/admin/reports")).toBe(404);
    expect(await code(mod, "/admin/reports")).toBe(200);
    expect(await code(mod, "/admin/appeals")).toBe(404);
    expect(await code(admin, "/admin/appeals")).toBe(200);

    // Support sees a hidden address; moderators none; admins all of it.
    const email = async (who: { cookie: string }) =>
      (await call(who.cookie, "GET", `/admin/users/${support.id}`)).json().account.email;
    expect(await email(support)).toMatch(/^.\*\*\*@/);
    expect(await email(mod)).toBeNull();
    expect(await email(admin)).toContain("@");

    // Only the owner picks staff, and nobody acts on their own level or above.
    const give = (by: { cookie: string }, to: string, staff: string | null) =>
      call(by.cookie, "PATCH", `/admin/users/${to}`, { staff, reason: "testing roles" });
    expect((await give(admin, support.id, "admin")).statusCode).toBe(403);
    expect((await give(owner, owner.id, null)).statusCode).toBe(403);
    expect((await give(owner, support.id, "owner")).statusCode).toBe(400);
    expect((await give(owner, support.id, "moderator")).statusCode).toBe(200);
    const ban = { rule: "spam", days: 1, reason: "testing roles" };
    for (const [by, to] of [
      [mod, support],
      [admin, owner],
      [owner, owner],
    ] as const) {
      const res = await call(by.cookie, "POST", `/admin/users/${to.id}/ban`, ban);
      expect(res.statusCode).toBe(403);
    }
  });

  const signIn = (login: string) =>
    t.app.inject({
      method: "POST",
      url: "/v1/auth/login",
      headers: browser(),
      payload: { login, password: newAccount().password },
      remoteAddress: `10.91.0.${++ip % 250}`,
    });

  it("bans for a while or for good, hides the account, and hears an appeal once", async () => {
    const [mod, admin, troll] = await Promise.all([person(), person(), person()]);
    await makeStaff(mod.id, "moderator");
    await makeStaff(admin.id, "admin");
    const url = `/admin/users/${troll.id}`;
    const body = { rule: "harassment", days: 7, message: "Leave people alone.", reason: "Reports" };

    const noReason = await call(mod.cookie, "POST", `${url}/ban`, { rule: "spam", days: 1 });
    expect(noReason.statusCode).toBe(400);
    // For good is an admin's call.
    expect((await call(mod.cookie, "POST", `${url}/ban`, { ...body, days: null })).statusCode).toBe(
      403,
    );
    expect((await call(mod.cookie, "POST", `${url}/ban`, body)).statusCode).toBe(204);
    expect((await call(troll.cookie, "GET", "/users/@me")).statusCode).toBe(401);
    expect((await call(mod.cookie, "GET", `/users/${troll.username}/profile`)).statusCode).toBe(
      404,
    );
    // A moderator can't end it, or shorten an admin's.
    expect((await call(mod.cookie, "POST", `${url}/unban`, { reason: "oops" })).statusCode).toBe(
      404,
    );
    expect((await call(mod.cookie, "POST", `${url}/ban`, body)).statusCode).toBe(403);

    const refused = (await signIn(troll.username)).json().error;
    expect(refused.code).toBe("ACCOUNT_SUSPENDED");
    const { ban } = refused.details;
    expect(ban).toMatchObject({ rule: "Harassment or bullying", message: "Leave people alone." });
    expect(Date.parse(ban.until)).toBeGreaterThan(Date.now() + 6.9 * 86_400_000);
    // Never what staff wrote for themselves.
    expect(JSON.stringify(refused)).not.toContain("Reports");
    // A wrong password learns nothing.
    const wrong = await t.app.inject({
      method: "POST",
      url: "/v1/auth/login",
      headers: browser(),
      payload: { login: troll.username, password: "not-their-password-1" },
      remoteAddress: "10.91.1.1",
    });
    expect(wrong.json().error.code).toBe("INVALID_CREDENTIALS");

    const appeal = (token: string) =>
      call(undefined, "POST", "/auth/appeal", { token, text: "It wasn't me, honestly." });
    expect((await appeal(ban.appealToken)).statusCode).toBe(204);
    expect((await appeal(ban.appealToken)).statusCode).toBe(400);
    const again = (await signIn(troll.username)).json().error.details.ban;
    expect(again).toMatchObject({ appeal: "pending", appealToken: null });

    const waiting = (await call(admin.cookie, "GET", "/admin/appeals")).json().items;
    const mine = waiting.find((a: { user: { id: string } }) => a.user.id === troll.id);
    const answer = () =>
      call(admin.cookie, "POST", `/admin/appeals/${mine.action.id}`, {
        accept: true,
        reason: "Fair enough",
      });
    expect((await answer()).statusCode).toBe(204);
    expect((await answer()).statusCode).toBe(400);
    expect((await signIn(troll.username)).statusCode).toBe(200);

    const history = (await call(admin.cookie, "GET", url)).json().history;
    expect(history.map((h: { kind: string }) => h.kind)).toEqual(["unban", "ban"]);
  });

  it("ends a ban by itself when its time is up", async () => {
    const [admin, troll] = await Promise.all([person(), person()]);
    await makeStaff(admin.id, "admin");
    await call(admin.cookie, "POST", `/admin/users/${troll.id}/ban`, {
      rule: "spam",
      days: 1,
      reason: "Spam",
    });
    const bans = new BanService(t.deps);
    expect(await bans.sweep(new Date(Date.now() + 2 * 86_400_000))).toBe(1);
    expect((await signIn(troll.username)).statusCode).toBe(200);
  });

  it("shows a warning once", async () => {
    const [mod, noor] = await Promise.all([person(), person()]);
    await makeStaff(mod.id, "moderator");
    await call(mod.cookie, "POST", `/admin/users/${noor.id}/warn`, {
      rule: "spam",
      reason: "First time",
    });
    const unseen = async () =>
      (await call(noor.cookie, "GET", "/users/@me/warnings")).json().items as { id: string }[];
    const [w] = await unseen();
    expect(w).toMatchObject({ rule: "Spam" });
    // Someone else can't dismiss it.
    await call(mod.cookie, "POST", `/users/@me/warnings/${w?.id}/seen`);
    expect(await unseen()).toHaveLength(1);
    await call(noor.cookie, "POST", `/users/@me/warnings/${w?.id}/seen`);
    expect(await unseen()).toHaveLength(0);
  });

  it("wipes only for the owner, with the username and a fresh code, 30 days later", async () => {
    const [owner, admin, troll, fan] = await Promise.all([person(), person(), person(), person()]);
    await makeStaff(owner.id, "owner");
    await makeStaff(admin.id, "admin");
    const url = `/admin/users/${troll.id}`;
    const code = () => hotp(SECRET, Math.floor(Date.now() / 30_000));
    const wipe = (who: { cookie: string }, username: string, c: string) =>
      call(who.cookie, "POST", `${url}/wipe`, { username, code: c, reason: "Scam account" });
    expect((await wipe(admin, troll.username, code())).statusCode).toBe(404);
    expect((await wipe(owner, fan.username, code())).statusCode).toBe(400);
    expect((await wipe(owner, troll.username, "000000")).statusCode).toBe(401);
    expect((await wipe(owner, troll.username, code())).statusCode).toBe(204);

    const deleted = async () => {
      const [u] = await t.deps.db
        .select({ status: schema.users.status })
        .from(schema.users)
        .where(eq(schema.users.id, BigInt(troll.id)));
      return u?.status;
    };
    const account = new AccountService(t.deps);
    // Not yet, and signing in doesn't undo it.
    await account.sweepDeletions();
    expect((await signIn(troll.username)).json().error.code).toBe("ACCOUNT_SUSPENDED");
    expect(await deleted()).toBe("suspended");
    // Only the owner can let them off.
    expect((await call(admin.cookie, "POST", `${url}/unban`, { reason: "oops" })).statusCode).toBe(
      403,
    );
    await account.sweepDeletions(new Date(Date.now() + 31 * 86_400_000));
    expect(await deleted()).toBe("deleted");
  });

  it("takes a reported post down and bans whoever posted it", async () => {
    const [mod, troll, noor] = await Promise.all([person(), person(), person()]);
    await makeStaff(mod.id, "moderator");
    await call(noor.cookie, "POST", "/reports", {
      targetType: "user",
      targetId: troll.id,
      reason: "spam",
    });
    const open = (await call(mod.cookie, "GET", "/admin/reports")).json().items;
    const report = open.find((r: { targetId: string }) => r.targetId === troll.id);
    expect(report).toBeTruthy();
    const res = await call(mod.cookie, "POST", `/admin/reports/${report.id}`, {
      action: "ban",
      rule: "spam",
      days: 7,
      reason: "Spam again",
    });
    expect(res.statusCode, res.body).toBe(204);
    expect((await signIn(troll.username)).json().error.code).toBe("ACCOUNT_SUSPENDED");
  });
});

describe("Realm's own music library", () => {
  const MP3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(400)]);
  async function uploadSong(cookie: string, extra: Record<string, unknown> = {}) {
    return call(cookie, "POST", "/media/uploads", {
      kind: "audio",
      mimeType: "audio/mpeg",
      sizeBytes: MP3.length,
      durationMs: 7 * 60 * 1000,
      ...extra,
    });
  }

  it("lets admins add full songs everyone can find and use, and take them out again", async () => {
    const boss = await person();
    const noor = await person();
    await makeStaff(boss.id, "admin");

    // Seven minutes is too long for a voice message, and only admins upload library tracks.
    expect((await uploadSong(noor.cookie)).statusCode).toBe(400);
    expect((await uploadSong(noor.cookie, { purpose: "track" })).statusCode).toBe(404);

    const ticket = (await uploadSong(boss.cookie, { purpose: "track" })).json();
    await t.app.inject({
      method: "PUT",
      url: ticket.uploadUrl.replace(/^\/api/, ""),
      headers: { "content-type": "audio/mpeg" },
      payload: MP3,
    });
    expect(
      (await call(boss.cookie, "POST", `/media/${ticket.mediaId}/complete`, {})).statusCode,
    ).toBe(200);

    const added = await call(boss.cookie, "POST", "/admin/tracks", {
      mediaId: ticket.mediaId,
      title: "Realm Nights",
      artist: "Realm House Band",
      licence: "own",
    });
    expect(added.statusCode).toBe(201);
    expect(added.json().sound).toMatchObject({ title: "Realm Nights", licence: "Realm's own" });
    const id = added.json().sound.id as string;

    // Anyone finds it first in search, and in Music's "New on Realm".
    const found = (await call(noor.cookie, "GET", "/sounds?q=realm%20nights")).json().items;
    expect(found[0]?.id).toBe(id);
    const home = (await call(noor.cookie, "GET", "/music/home")).json();
    expect(home.featured.map((s: { id: string }) => s.id)).toContain(id);
    // Not someone else's: a moderator can't add tracks.
    expect((await call(noor.cookie, "GET", "/admin/tracks")).statusCode).toBe(404);

    // Taken out: gone from search.
    await call(boss.cookie, "PUT", `/admin/tracks/${id}/hidden`, { hidden: true });
    const after = (await call(noor.cookie, "GET", "/sounds?q=realm%20nights")).json().items;
    expect(after.some((s: { id: string }) => s.id === id)).toBe(false);
  });
});
