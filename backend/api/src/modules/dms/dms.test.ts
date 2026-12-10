import { eq, schema } from "@realm/db";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  browser,
  createTestApp,
  newAccount,
  sessionCookie,
  type TestContext,
} from "../../test/helpers";
import { MessagesService } from "../spaces/messages";

let t: TestContext;

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

let ip = 0;
async function person(overrides: Partial<Record<string, string>> = {}) {
  const account = newAccount(overrides);
  const res = await t.app.inject({
    method: "POST",
    url: "/v1/auth/register",
    headers: browser(),
    payload: account,
    remoteAddress: `10.40.${Math.floor(++ip / 250)}.${ip % 250}`,
  });
  const cookie = sessionCookie(res);
  if (!cookie) throw new Error("no session");
  return { cookie, id: res.json().user.id as string, username: account.username as string };
}

type Method = "GET" | "POST" | "PATCH" | "DELETE" | "PUT";
const call = (cookie: string | undefined, method: Method, url: string, payload?: unknown) =>
  t.app.inject({
    method,
    url: `/v1${url}`,
    headers: browser(cookie),
    ...(payload === undefined ? {} : { payload: payload as object }),
  });

/** A Space with everyone in it, so they may message each other. */
async function together(owner: { cookie: string }, ...others: { cookie: string }[]) {
  const space = (await call(owner.cookie, "POST", "/communities", { name: "Crew" })).json();
  const invite = (await call(owner.cookie, "POST", `/communities/${space.id}/invites`, {})).json();
  for (const o of others) await call(o.cookie, "POST", `/invites/${invite.code}`);
  return space;
}

const inbox = async (cookie: string) =>
  (await call(cookie, "GET", "/users/@me/channels")).json().conversations as {
    id: string;
    type: string;
    name: string | null;
    recipients: { id: string }[];
    lastMessage: { content: string } | null;
    pinned: boolean;
    seen: { userId: string; messageId: string }[];
    request: boolean;
    colour?: string | null;
    awaiting: boolean;
    unread: number;
  }[];

describe("direct messages", () => {
  it("opens one DM per pair, which the other side sees once something is said", async () => {
    const noor = await person();
    const kenji = await person();
    await together(noor, kenji);

    const dm = await call(noor.cookie, "POST", "/users/@me/channels", { recipientIds: [kenji.id] });
    expect(dm.statusCode).toBe(200);
    expect(dm.json()).toMatchObject({ type: "dm", recipients: [{ id: kenji.id }] });
    const again = await call(noor.cookie, "POST", "/users/@me/channels", {
      recipientIds: [kenji.id],
    });
    expect(again.json().id).toBe(dm.json().id);
    expect(await inbox(kenji.cookie)).toHaveLength(0);

    const sent = await call(noor.cookie, "POST", `/channels/${dm.json().id}/messages`, {
      content: "ranked at 9?",
    });
    expect(sent.statusCode).toBe(201);
    const theirs = await inbox(kenji.cookie);
    expect(theirs).toHaveLength(1);
    expect(theirs[0]?.lastMessage?.content).toBe("ranked at 9?");
    expect(theirs[0]?.unread).toBe(1);
    const reply = await call(kenji.cookie, "POST", `/channels/${dm.json().id}/messages`, {
      content: "in",
    });
    expect(reply.statusCode).toBe(201);
  });

  it("follows the other person's DM setting, and blocks always win", async () => {
    const noor = await person();
    const stranger = await person();
    const kenji = await person();
    await together(noor, kenji);

    // Someone who takes no new messages can't be reached by a stranger, even as a request.
    await call(noor.cookie, "PATCH", "/users/@me/settings", { dmPolicy: "nobody" });
    const cold = await call(stranger.cookie, "POST", "/users/@me/channels", {
      recipientIds: [noor.id],
    });
    expect(cold.statusCode).toBe(403);
    expect(cold.json().error.code).toBe("DM_NOT_ALLOWED");
    await call(noor.cookie, "PATCH", "/users/@me/settings", {
      dmPolicy: "friends_and_communities",
    });

    const dm = (
      await call(noor.cookie, "POST", "/users/@me/channels", { recipientIds: [kenji.id] })
    ).json();
    await call(kenji.cookie, "PUT", `/users/@me/blocks/${noor.id}`);
    const blocked = await call(noor.cookie, "POST", `/channels/${dm.id}/messages`, {
      content: "hello?",
    });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.code).toBe("BLOCKED");
    const reopen = await call(noor.cookie, "POST", "/users/@me/channels", {
      recipientIds: [kenji.id],
    });
    expect(reopen.json().error.code).toBe("BLOCKED");
  });

  it("sends a stranger's message as a request: words only, no seen, until accepted", async () => {
    const noor = await person();
    const kenji = await person();
    const dm = (
      await call(noor.cookie, "POST", "/users/@me/channels", { recipientIds: [kenji.id] })
    ).json();
    expect(dm).toMatchObject({ request: false, awaiting: true });
    const said = await call(noor.cookie, "POST", `/channels/${dm.id}/messages`, { content: "hi!" });
    expect(said.statusCode).toBe(201);
    // No photos, files or places until they accept.
    const place = await call(noor.cookie, "POST", `/channels/${dm.id}/messages`, {
      content: "",
      place: { name: "Cafe", address: "Main St", lat: 41.01, lng: 28.97 },
    });
    expect(place.json().error.code).toBe("DM_REQUEST_PENDING");

    const theirs = (await inbox(kenji.cookie)).find((c) => c.id === dm.id);
    expect(theirs).toMatchObject({ request: true });
    // Reading a request doesn't tell the sender.
    const ack = await call(kenji.cookie, "POST", `/channels/${dm.id}/ack`, {
      messageId: said.json().id,
    });
    expect(ack.statusCode).toBeLessThan(300);
    expect((await inbox(noor.cookie)).find((c) => c.id === dm.id)?.seen).toEqual([]);

    const accepted = await call(kenji.cookie, "POST", `/users/@me/channels/${dm.id}/accept`);
    expect(accepted.json()).toMatchObject({ request: false });
    const after = (await inbox(noor.cookie)).find((c) => c.id === dm.id);
    expect(after).toMatchObject({ awaiting: false });
    // Once accepted, "seen" shows again.
    expect(after?.seen).toEqual([{ userId: kenji.id, messageId: said.json().id }]);
  });

  it("puts a message from someone you follow, or a reply, straight in the inbox", async () => {
    const noor = await person();
    const kenji = await person();
    await call(kenji.cookie, "PUT", `/users/${noor.username}/follow`);
    const dm = (
      await call(noor.cookie, "POST", "/users/@me/channels", { recipientIds: [kenji.id] })
    ).json();
    expect(dm.awaiting).toBe(false);

    const mei = await person();
    const toMei = (
      await call(noor.cookie, "POST", "/users/@me/channels", { recipientIds: [mei.id] })
    ).json();
    await call(noor.cookie, "POST", `/channels/${toMei.id}/messages`, { content: "hey" });
    await call(mei.cookie, "POST", `/channels/${toMei.id}/messages`, { content: "hi back" });
    expect((await inbox(mei.cookie)).find((c) => c.id === toMei.id)).toMatchObject({
      request: false,
    });
    // Strangers can't be pulled into group chats.
    const group = await call(noor.cookie, "POST", "/users/@me/channels", {
      recipientIds: [kenji.id, (await person()).id],
    });
    expect(group.json().error.code).toBe("DM_NOT_ALLOWED");
  });

  it("keeps under-18s to people they know", async () => {
    const teen = await person({ birthDate: "2011-03-01" });
    const adult = await person();
    await together(adult, teen);
    // A teen's default is friends only, so an adult in the same Space can't start one.
    const toTeen = await call(adult.cookie, "POST", "/users/@me/channels", {
      recipientIds: [teen.id],
    });
    expect(toTeen.json().error.code).toBe("DM_NOT_ALLOWED");
    // The teen can start one with someone they share a Space with.
    const fromTeen = await call(teen.cookie, "POST", "/users/@me/channels", {
      recipientIds: [adult.id],
    });
    expect(fromTeen.statusCode).toBe(200);
  });

  it("runs group chats: names, adding people, leaving", async () => {
    const noor = await person();
    const kenji = await person();
    const ama = await person();
    const sol = await person();
    await together(noor, kenji, ama, sol);

    const group = (
      await call(noor.cookie, "POST", "/users/@me/channels", {
        recipientIds: [kenji.id, ama.id],
      })
    ).json();
    expect(group.type).toBe("group_dm");
    expect(await inbox(kenji.cookie)).toHaveLength(1);

    const named = await call(kenji.cookie, "PATCH", `/users/@me/channels/${group.id}`, {
      name: "Ranked night",
    });
    expect(named.json().name).toBe("Ranked night");
    // A colour one person picks is everyone's.
    const coloured = await call(kenji.cookie, "PATCH", `/users/@me/channels/${group.id}`, {
      colour: "orchid",
    });
    expect(coloured.json().colour).toBe("orchid");
    expect((await inbox(noor.cookie))[0]?.colour).toBe("orchid");
    const added = await call(
      ama.cookie,
      "PUT",
      `/users/@me/channels/${group.id}/recipients/${sol.id}`,
    );
    expect(added.json().recipients).toHaveLength(3);
    const history = (await call(sol.cookie, "GET", `/channels/${group.id}/messages`)).json();
    expect(history.messages.map((m: { type: string }) => m.type)).toEqual([
      "system_recipient_add",
      "system_channel_rename",
    ]);

    // Only the starter removes others; anyone can leave.
    const kick = await call(
      kenji.cookie,
      "DELETE",
      `/users/@me/channels/${group.id}/recipients/${ama.id}`,
    );
    expect(kick.statusCode).toBe(403);
    expect(
      (await call(sol.cookie, "DELETE", `/users/@me/channels/${group.id}/recipients/@me`))
        .statusCode,
    ).toBe(204);
    expect((await call(sol.cookie, "GET", `/channels/${group.id}/messages`)).statusCode).toBe(404);
  });

  it("reacts, pins and shows how far the other person has read", async () => {
    const noor = await person();
    const kenji = await person();
    await together(noor, kenji);
    const dm = (
      await call(noor.cookie, "POST", "/users/@me/channels", { recipientIds: [kenji.id] })
    ).json();
    const msg = (
      await call(noor.cookie, "POST", `/channels/${dm.id}/messages`, { content: "gg" })
    ).json();

    const fire = encodeURIComponent("🔥");
    expect(
      (
        await call(
          kenji.cookie,
          "PUT",
          `/channels/${dm.id}/messages/${msg.id}/reactions/${fire}/@me`,
        )
      ).statusCode,
    ).toBe(204);
    const bad = await call(
      kenji.cookie,
      "PUT",
      `/channels/${dm.id}/messages/${msg.id}/reactions/hi/@me`,
    );
    expect(bad.statusCode).toBe(400);
    let page = (await call(kenji.cookie, "GET", `/channels/${dm.id}/messages`)).json();
    expect(page.messages[0].reactions).toEqual([{ emoji: "🔥", count: 1, me: true }]);
    page = (await call(noor.cookie, "GET", `/channels/${dm.id}/messages`)).json();
    expect(page.messages[0].reactions).toEqual([{ emoji: "🔥", count: 1, me: false }]);
    await call(
      kenji.cookie,
      "DELETE",
      `/channels/${dm.id}/messages/${msg.id}/reactions/${fire}/@me`,
    );
    page = (await call(noor.cookie, "GET", `/channels/${dm.id}/messages`)).json();
    expect(page.messages[0].reactions).toEqual([]);

    const pinned = await call(kenji.cookie, "PUT", `/channels/${dm.id}/pins/${msg.id}`);
    expect(pinned.json().pinned).toBe(true);
    const pins = (await call(noor.cookie, "GET", `/channels/${dm.id}/pins`)).json();
    expect(pins.messages.map((m: { id: string }) => m.id)).toEqual([msg.id]);

    await call(kenji.cookie, "POST", `/channels/${dm.id}/ack`, { messageId: msg.id });
    expect((await inbox(noor.cookie))[0]?.seen).toEqual([{ userId: kenji.id, messageId: msg.id }]);
    // Mutual: once Kenji hides read receipts, Noor sees none from him.
    await call(kenji.cookie, "PATCH", "/users/@me/settings", { showReadReceipts: false });
    expect((await inbox(noor.cookie))[0]?.seen).toEqual([]);
  });

  it("keeps DM reports on record, and acts at once on the gravest", async () => {
    const noor = await person();
    const kenji = await person();
    await together(noor, kenji);
    const dm = (
      await call(noor.cookie, "POST", "/users/@me/channels", { recipientIds: [kenji.id] })
    ).json();
    const a = (
      await call(kenji.cookie, "POST", `/channels/${dm.id}/messages`, { content: "spam" })
    ).json();
    const b = (
      await call(kenji.cookie, "POST", `/channels/${dm.id}/messages`, { content: "worse" })
    ).json();
    const noted = await call(noor.cookie, "POST", "/reports", {
      targetType: "message",
      targetId: a.id,
      reason: "spam",
    });
    expect(noted.json()).toMatchObject({ goesTo: "noted", hidden: false });
    const grave = await call(noor.cookie, "POST", "/reports", {
      targetType: "message",
      targetId: b.id,
      reason: "sexual_minors",
    });
    expect(grave.json()).toMatchObject({ goesTo: "realm", hidden: true });
  });

  it("unsends while unseen or for 2 minutes after, then only deletes for you", async () => {
    const noor = await person();
    const kenji = await person();
    await together(noor, kenji);
    const dm = (
      await call(noor.cookie, "POST", "/users/@me/channels", { recipientIds: [kenji.id] })
    ).json();
    const say = async (content: string) =>
      (await call(noor.cookie, "POST", `/channels/${dm.id}/messages`, { content })).json();
    const old = await say("typo");
    // Seen, but within 2 minutes: unsend works.
    await call(kenji.cookie, "POST", `/channels/${dm.id}/ack`, { messageId: old.id });
    expect(
      (await call(noor.cookie, "DELETE", `/channels/${dm.id}/messages/${old.id}`)).statusCode,
    ).toBe(204);

    const late = await say("hello");
    await t.deps.db
      .update(schema.messages)
      .set({ createdAt: new Date(Date.now() - 5 * 60_000) })
      .where(eq(schema.messages.id, BigInt(late.id)));
    await call(kenji.cookie, "POST", `/channels/${dm.id}/ack`, { messageId: late.id });
    const tooLate = await call(noor.cookie, "DELETE", `/channels/${dm.id}/messages/${late.id}`);
    expect(tooLate.json().error.code).toBe("UNSEND_EXPIRED");
    // Delete for you: gone for Noor, still there for Kenji.
    expect(
      (await call(noor.cookie, "POST", `/channels/${dm.id}/messages/${late.id}/hide`)).statusCode,
    ).toBe(204);
    const ids = async (cookie: string) =>
      (await call(cookie, "GET", `/channels/${dm.id}/messages`))
        .json()
        .messages.map((m: { id: string }) => m.id);
    expect(await ids(noor.cookie)).not.toContain(late.id);
    expect(await ids(kenji.cookie)).toContain(late.id);
  });

  it("sends a photo to view once: no link in the chat, one open, then gone", async () => {
    const noor = await person();
    const kenji = await person();
    await together(noor, kenji);
    const dm = (
      await call(noor.cookie, "POST", "/users/@me/channels", { recipientIds: [kenji.id] })
    ).json();
    const bytes = await sharp({
      create: { width: 20, height: 20, channels: 3, background: "#123456" },
    })
      .png()
      .toBuffer();
    const ticket = (
      await call(noor.cookie, "POST", "/media/uploads", {
        kind: "image",
        mimeType: "image/png",
        sizeBytes: bytes.length,
      })
    ).json();
    await t.app.inject({
      method: "PUT",
      url: ticket.uploadUrl.replace(/^\/api/, ""),
      headers: { "content-type": "image/png" },
      payload: bytes,
    });
    await call(noor.cookie, "POST", `/media/${ticket.mediaId}/complete`, {});
    const sent = await call(noor.cookie, "POST", `/channels/${dm.id}/messages`, {
      attachmentIds: [ticket.mediaId],
      viewLimit: 1,
    });
    expect(sent.statusCode, sent.body).toBe(201);
    const theirs = (await call(kenji.cookie, "GET", `/channels/${dm.id}/messages`)).json()
      .messages[0];
    expect(theirs).toMatchObject({ viewLimit: 1, viewsLeft: 1 });
    expect(theirs.attachments[0].url).toBe("");
    // Not readable through its file link.
    expect((await call(kenji.cookie, "GET", `/media/${ticket.mediaId}/raw`)).statusCode).toBe(404);
    const opened = await call(
      kenji.cookie,
      "POST",
      `/channels/${dm.id}/messages/${sent.json().id}/open`,
    );
    expect(opened.json()).toMatchObject({ viewsLeft: 0, seconds: 10 });
    expect(opened.json().urls).toHaveLength(1);
    const again = await call(
      kenji.cookie,
      "POST",
      `/channels/${dm.id}/messages/${sent.json().id}/open`,
    );
    expect(again.json().error.code).toBe("VIEW_USED");
    expect(
      (await call(noor.cookie, "GET", `/channels/${dm.id}/messages`)).json().messages[0].opened,
    ).toBe(true);
  });
});

describe("disappearing messages", () => {
  it("turns on for both, removes messages when their time is up, and keeps reported ones", async () => {
    const a = await person();
    const b = await person();
    const c = await person();
    await together(a, b);
    const dm = (
      await call(a.cookie, "POST", "/users/@me/channels", { recipientIds: [b.id] })
    ).json();
    expect(dm.disappearAfter).toBeNull();
    const say = async (who: { cookie: string }, content: string) =>
      (await call(who.cookie, "POST", `/channels/${dm.id}/messages`, { content })).json();
    const kept = await say(a, "this one stays");
    expect(kept.expiresAt).toBeNull();

    const url = `/users/@me/channels/${dm.id}`;
    expect((await call(a.cookie, "PATCH", url, { disappearAfter: 42 })).statusCode).toBe(400);
    expect((await call(c.cookie, "PATCH", url, { disappearAfter: 3600 })).statusCode).toBe(404);
    const on = await call(a.cookie, "PATCH", url, { disappearAfter: 3600 });
    expect(on.json().disappearAfter).toBe(3600);
    expect((await call(b.cookie, "GET", url)).json().disappearAfter).toBe(3600);

    const going = await say(a, "gone soon");
    const bad = await say(a, "something nasty");
    const reply = (
      await call(b.cookie, "POST", `/channels/${dm.id}/messages`, {
        content: "a reply",
        replyToId: going.id,
      })
    ).json();
    expect(Date.parse(going.expiresAt) - Date.now()).toBeGreaterThan(3_500_000);
    const reported = await call(b.cookie, "POST", "/reports", {
      targetType: "message",
      targetId: bad.id,
      reason: "harassment",
    });
    expect(reported.statusCode).toBeLessThan(300);

    // An hour goes by, for these two.
    for (const m of [going, bad]) {
      await t.deps.db
        .update(schema.messages)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(schema.messages.id, BigInt(m.id)));
    }
    const list = async () =>
      (await call(b.cookie, "GET", `/channels/${dm.id}/messages`)).json().messages as {
        type: string;
        content: string;
        replyTo: { content: string | null } | null;
      }[];
    const words = (await list()).map((m) => m.content);
    expect(words).toEqual(["a reply", "set messages to disappear after 1 hour", "this one stays"]);
    expect((await list())[0]?.replyTo?.content).toBeNull();
    expect(
      (await call(b.cookie, "GET", `/channels/${dm.id}/messages`)).json().messages[1].type,
    ).toBe("system_disappear");
    // No reacting to, editing or pinning what's gone.
    expect((await call(a.cookie, "PUT", `/channels/${dm.id}/pins/${going.id}`)).statusCode).toBe(
      404,
    );

    const sweep = new MessagesService(t.deps);
    expect(await sweep.sweepExpired()).toBe(1);
    const row = async (id: string) =>
      (
        await t.deps.db
          .select()
          .from(schema.messages)
          .where(eq(schema.messages.id, BigInt(id)))
      )[0];
    expect((await row(going.id))?.content).toBeNull();
    // The reported one is still there for whoever looks at the report, then goes too.
    expect((await row(bad.id))?.content).toBe("something nasty");
    await t.deps.db
      .update(schema.reports)
      .set({ status: "actioned" })
      .where(eq(schema.reports.targetId, BigInt(bad.id)));
    expect(await sweep.sweepExpired()).toBe(1);
    expect((await row(bad.id))?.content).toBeNull();
    expect((await row(reply.id))?.content).toBe("a reply");

    const off = await call(b.cookie, "PATCH", url, { disappearAfter: null });
    expect(off.json().disappearAfter).toBeNull();
    expect((await say(a, "stays again")).expiresAt).toBeNull();
  });
});
