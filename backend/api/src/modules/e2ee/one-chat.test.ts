import { eq, schema } from "@realm/db";
import {
  aes256GcmSealer,
  type BlobStore,
  type Bytes,
  E2eeClient,
  E2eeRequestError,
  newStorageKey,
  SealedKeyStore,
} from "@realm/e2ee";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  browser,
  createTestApp,
  newAccount,
  sessionCookie,
  type TestContext,
} from "../../test/helpers";

/**
 * Encryption as a switch inside the ordinary one-to-one chat (app 0.1.8): either person turns it
 * on or off for both, a line in the chat says who, and while it's on the chat only takes
 * ciphertext, which the phones keep.
 */

let t: TestContext;
beforeAll(async () => {
  t = await createTestApp();
  t.deps.config.REALM_E2EE_DMS = "on";
});
afterAll(async () => {
  await t.close();
});

let ip = 0;
const nextIp = () => `10.83.${Math.floor(++ip / 250)}.${ip % 250}`;

class Disk implements BlobStore {
  readonly files = new Map<string, Bytes>();
  async get(name: string) {
    return this.files.get(name) ?? null;
  }
  async put(name: string, value: Bytes) {
    this.files.set(name, value.slice());
  }
  async delete(name: string) {
    this.files.delete(name);
  }
}

type Method = "GET" | "POST" | "PUT" | "PATCH";
const call = (cookie: string, method: Method, url: string, payload?: unknown, client?: string) =>
  t.app.inject({
    method,
    url: `/v1${url}`,
    headers: { ...browser(cookie), ...(client ? { "x-realm-client": client } : {}) },
    remoteAddress: nextIp(),
    payload: payload as object,
  });

function transportFor(cookie: string) {
  const remoteAddress = nextIp();
  return {
    async request<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
      const res = await t.app.inject({
        method,
        url: `/v1${path}`,
        headers: browser(cookie),
        remoteAddress,
        payload: body as object,
      });
      if (res.statusCode >= 400) {
        const error = res.json().error ?? {};
        throw new E2eeRequestError(res.statusCode, error.code ?? "UNKNOWN", error.message ?? "");
      }
      return (res.body ? res.json() : undefined) as T;
    },
  };
}

async function signUp() {
  const account = newAccount();
  const res = await t.app.inject({
    method: "POST",
    url: "/v1/auth/register",
    headers: browser(),
    payload: account,
    remoteAddress: nextIp(),
  });
  const cookie = sessionCookie(res);
  if (!cookie) throw new Error("no session");
  return { cookie, userId: res.json().user.id as string, account };
}

/** A person whose phone is set up for encrypted chats. */
async function phone() {
  const person = await signUp();
  const transport = transportFor(person.cookie);
  const client = new E2eeClient({
    userId: person.userId,
    transport,
    store: new SealedKeyStore(new Disk(), aes256GcmSealer(newStorageKey())),
  });
  expect(await client.start()).toBe("ready");
  return { ...person, client, transport };
}
type Person = { cookie: string; userId: string };

/** The ordinary DM between two people, accepted so it isn't a message request any more. */
async function dmBetween(a: Person, b: Person) {
  const opened = await call(a.cookie, "POST", "/users/@me/channels", { recipientIds: [b.userId] });
  expect(opened.statusCode).toBe(200);
  const id = opened.json().id as string;
  const accepted = await call(b.cookie, "POST", `/users/@me/channels/${id}/accept`);
  expect(accepted.statusCode).toBe(200);
  return id;
}

const turn = (who: Person, channelId: string, on: boolean, client?: string) =>
  call(who.cookie, "PUT", `/e2ee/channels/${channelId}/encryption`, { on }, client);

/** The lines in a chat that say encryption changed, as the server has them. */
async function switchLines(who: Person, channelId: string) {
  const page = await call(who.cookie, "GET", `/channels/${channelId}/messages?limit=50`);
  expect(page.statusCode).toBe(200);
  return (page.json().messages as { type: string; content: string; author: { id: string } }[])
    .filter((m) => m.type === "system_encryption")
    .map((m) => [m.author.id, m.content])
    .reverse();
}

const view = async (who: Person, channelId: string) =>
  (await call(who.cookie, "GET", `/users/@me/channels/${channelId}`)).json();

/** A well-formed encrypted message body (its contents don't matter for the checks it's used in). */
const blob = {
  epoch: 1,
  ciphertext: "A".repeat(64),
  frankingCommitment: "B".repeat(43),
};

describe("encryption as a switch in a one-to-one chat", () => {
  it("turns on for both with one line, and messages go through on the same chat", async () => {
    const noor = await phone();
    const kenji = await phone();
    const dm = await dmBetween(noor, kenji);
    const before = t.bus.published.length;

    const on = await turn(noor, dm, true, "android/0.1.8");
    expect(on.statusCode).toBe(200);
    expect(on.json()).toMatchObject({ id: dm, encryption: "none", encryptedBy: noor.userId });
    expect(on.json().encryptionChangedAt).toEqual(expect.any(String));
    // Kenji sees it too, and both were told live.
    expect(await view(kenji, dm)).toMatchObject({ encryptedBy: noor.userId });
    const told = t.bus.published.slice(before);
    for (const who of [noor, kenji]) {
      expect(
        told.some(
          (p) =>
            p.topic === `user:${who.userId}` &&
            p.event.type === "CHANNEL_UPDATE" &&
            (p.event.data as { encryptedBy: string | null }).encryptedBy === noor.userId,
        ),
      ).toBe(true);
    }
    expect(
      told.some(
        (p) =>
          p.topic === `dm:${dm}` &&
          p.event.type === "MESSAGE_CREATE" &&
          (p.event.data as { type: string }).type === "system_encryption",
      ),
    ).toBe(true);

    // Asking again changes nothing and writes no second line.
    const again = await turn(noor, dm, true);
    expect(again.statusCode).toBe(200);
    expect(again.json().encryptedBy).toBe(noor.userId);
    for (const who of [noor, kenji]) {
      expect(await switchLines(who, dm)).toEqual([[noor.userId, "turned on encryption"]]);
    }

    // Both phones get into the chat's group, and a message goes through on the plain DM's id.
    await noor.client.startIn(dm, kenji.userId);
    await kenji.client.startIn(dm, noor.userId);
    await noor.client.sendText(dm, "now it's locked");
    await kenji.client.sync();
    await kenji.client.sendText(dm, "nice");
    await noor.client.sync();
    for (const who of [noor, kenji]) {
      const chat = await who.client.chat(dm);
      expect(chat?.messages.map((m) => m.text)).toEqual(["now it's locked", "nice"]);
    }
    // Starting again on a phone that's already in changes nothing.
    await kenji.client.startIn(dm, noor.userId);

    // Readable text is refused while it's on (an old app gets told to update).
    const plain = await call(kenji.cookie, "POST", `/channels/${dm}/messages`, {
      content: "this must not be stored",
    });
    expect(plain.statusCode).toBe(400);
    expect(plain.json().error).toMatchObject({
      code: "ENCRYPTED_CHAT",
      message: "This chat is end-to-end encrypted. Update the app.",
    });
    // The encrypted messages were never stored as messages in the chat.
    const rows = await t.deps.db
      .select({ content: schema.messages.content })
      .from(schema.messages)
      .where(eq(schema.messages.channelId, BigInt(dm)));
    expect(rows.map((r) => r.content)).toEqual(["turned on encryption"]);
  });

  it("can be turned off by the other person, and then takes no ciphertext", async () => {
    const noor = await phone();
    const kenji = await phone();
    const dm = await dmBetween(noor, kenji);
    expect((await turn(noor, dm, true)).statusCode).toBe(200);
    await noor.client.startIn(dm, kenji.userId);
    await kenji.client.startIn(dm, noor.userId);
    await noor.client.sendText(dm, "secret");
    await kenji.client.sync();

    const off = await turn(kenji, dm, false);
    expect(off.statusCode).toBe(200);
    expect(off.json()).toMatchObject({ encryptedBy: null });
    expect(await view(noor, dm)).toMatchObject({ encryptedBy: null });
    expect(await switchLines(noor, dm)).toEqual([
      [noor.userId, "turned on encryption"],
      [kenji.userId, "turned off encryption"],
    ]);
    // Off again: nothing changes, no second line.
    expect((await turn(noor, dm, false)).statusCode).toBe(200);
    expect(await switchLines(kenji, dm)).toHaveLength(2);

    // No ciphertext while it's off, but what each phone has stays there.
    const refused = await noor.transport
      .request("POST", `/e2ee/channels/${dm}/messages`, blob)
      .catch((err) => err);
    expect(refused).toBeInstanceOf(E2eeRequestError);
    expect(refused).toMatchObject({ status: 409, code: "E2EE_OFF" });
    const state = await call(noor.cookie, "GET", `/e2ee/channels/${dm}`);
    expect(state.statusCode).toBe(409);
    expect(state.json().error.code).toBe("E2EE_OFF");
    expect((await kenji.client.chat(dm))?.messages.map((m) => m.text)).toEqual(["secret"]);
    // The inbox still works.
    expect((await call(kenji.cookie, "GET", "/e2ee/inbox")).statusCode).toBe(200);

    // Ordinary messages work again.
    const plain = await call(kenji.cookie, "POST", `/channels/${dm}/messages`, { content: "hi" });
    expect(plain.statusCode).toBe(201);
  });

  it("needs both people to have it, and the other person's phone set up", async () => {
    const noor = await phone();
    const kenji = await phone();
    const dm = await dmBetween(noor, kenji);
    t.deps.config.REALM_E2EE_DMS = "testers";
    try {
      // Only Noor is trying it: she can't turn it on for Kenji.
      t.deps.config.REALM_E2EE_TESTERS = noor.userId;
      const one = await turn(noor, dm, true);
      expect(one.statusCode).toBe(404);
      // Kenji isn't trying it, so it isn't offered to him at all.
      expect((await turn(kenji, dm, true)).statusCode).toBe(404);
      expect(await switchLines(noor, dm)).toEqual([]);

      t.deps.config.REALM_E2EE_TESTERS = `${noor.userId}, ${kenji.userId}`;
      expect((await turn(noor, dm, true)).statusCode).toBe(200);
    } finally {
      t.deps.config.REALM_E2EE_DMS = "on";
      t.deps.config.REALM_E2EE_TESTERS = "";
    }

    // Someone whose phone has never set up encrypted chats.
    const mei = await signUp();
    const other = await dmBetween(noor, mei);
    const notYet = await turn(noor, other, true);
    expect(notYet.statusCode).toBe(409);
    expect(notYet.json().error).toMatchObject({
      code: "NOT_SET_UP",
      message: "They need to open the newest Realm app on their phone first.",
    });
    expect(await view(mei, other)).toMatchObject({ encryptedBy: null });
  });

  it("refuses message requests, blocked chats and apps older than 0.1.8", async () => {
    const noor = await phone();
    const kenji = await phone();

    // Still a message request: Kenji hasn't accepted it.
    const opened = await call(noor.cookie, "POST", "/users/@me/channels", {
      recipientIds: [kenji.userId],
    });
    const request = opened.json().id as string;
    const pending = await turn(noor, request, true);
    expect(pending.statusCode).toBe(409);
    expect(pending.json().error.code).toBe("DM_REQUEST_PENDING");

    await call(kenji.cookie, "POST", `/users/@me/channels/${request}/accept`);
    // 0.1.7 doesn't know about the switch: as if there were nothing there.
    expect((await turn(noor, request, true, "android/0.1.7")).statusCode).toBe(404);
    expect((await turn(noor, request, true, "ios/0.1.8")).statusCode).toBe(200);
    // The rest of the encrypted chat routes still work for 0.1.5 to 0.1.7.
    expect(
      (await call(noor.cookie, "GET", "/e2ee/inbox", undefined, "android/0.1.7")).statusCode,
    ).toBe(200);

    // An old separate encrypted chat can't be switched: it's always encrypted.
    const legacy = await noor.client.openDm(kenji.userId);
    expect(legacy).not.toBe(request);
    expect((await turn(noor, legacy, false)).statusCode).toBe(404);

    // Blocked: neither of them can change the chat any more.
    await call(kenji.cookie, "PUT", `/users/@me/blocks/${noor.userId}`);
    const blocked = await turn(noor, request, false);
    expect(blocked.statusCode).toBe(403);
  });

  it("starts the keys over when it's turned on again, keeping messages still on their way", async () => {
    const noor = await phone();
    const kenji = await phone();
    const dm = await dmBetween(noor, kenji);
    const channelId = BigInt(dm);
    expect((await turn(noor, dm, true)).statusCode).toBe(200);
    await noor.client.startIn(dm, kenji.userId);
    await kenji.client.startIn(dm, noor.userId);
    // Sent while it's on, and not fetched by Kenji's phone before it's turned off.
    await noor.client.sendText(dm, "before the switch");
    expect((await turn(kenji, dm, false)).statusCode).toBe(200);

    const rowsOf = async () => ({
      groups: await t.deps.db
        .select()
        .from(schema.e2eeGroups)
        .where(eq(schema.e2eeGroups.channelId, channelId)),
      devices: await t.deps.db
        .select()
        .from(schema.e2eeGroupDevices)
        .where(eq(schema.e2eeGroupDevices.channelId, channelId)),
      messages: await t.deps.db
        .select({ kind: schema.e2eeMessages.kind })
        .from(schema.e2eeMessages)
        .where(eq(schema.e2eeMessages.channelId, channelId)),
    });
    // Turning it off leaves the group alone.
    const off = await rowsOf();
    expect(off.groups).toHaveLength(1);
    expect(off.devices).toHaveLength(2);

    // Kenji turns it on again: the old group is gone, the waiting message isn't.
    const on = await turn(kenji, dm, true);
    expect(on.json()).toMatchObject({ encryptedBy: kenji.userId });
    const fresh = await rowsOf();
    expect(fresh.groups).toEqual([]);
    expect(fresh.devices).toEqual([]);
    expect(fresh.messages.map((m) => m.kind)).toEqual(["application"]);

    // His phone makes the new group, after opening what was still waiting for it.
    await kenji.client.startIn(dm, noor.userId);
    await noor.client.startIn(dm, kenji.userId);
    await kenji.client.sendText(dm, "after the switch");
    await noor.client.sync();
    expect((await kenji.client.chat(dm))?.messages.map((m) => m.text)).toEqual([
      "before the switch",
      "after the switch",
    ]);
    expect((await noor.client.chat(dm))?.messages.map((m) => m.text)).toEqual([
      "before the switch",
      "after the switch",
    ]);
    expect(await switchLines(noor, dm)).toEqual([
      [noor.userId, "turned on encryption"],
      [kenji.userId, "turned off encryption"],
      [kenji.userId, "turned on encryption"],
    ]);
  });

  it("lets both phones start at once: the second one joins the first one's group", async () => {
    const noor = await phone();
    const kenji = await phone();
    const dm = await dmBetween(noor, kenji);
    expect((await turn(kenji, dm, true)).statusCode).toBe(200);
    await Promise.all([
      noor.client.startIn(dm, kenji.userId),
      kenji.client.startIn(dm, noor.userId),
    ]);
    // Whatever happened in the race, both phones end up able to talk.
    await noor.client.sync();
    await kenji.client.sync();
    await noor.client.sendText(dm, "one");
    await kenji.client.sync();
    await kenji.client.sendText(dm, "two");
    await noor.client.sync();
    for (const who of [noor, kenji]) {
      const texts = (await who.client.chat(dm))?.messages.map((m) => m.text);
      expect(texts).toEqual(["one", "two"]);
    }
  });

  it("refuses edits with new words while it's on, and can still be turned off after the test ends", async () => {
    const noor = await phone();
    const kenji = await phone();
    const dm = await dmBetween(noor, kenji);
    const sent = await call(noor.cookie, "POST", `/channels/${dm}/messages`, { content: "hello" });
    expect(sent.statusCode).toBe(201);
    const messageId = sent.json().id as string;
    expect((await turn(kenji, dm, true)).statusCode).toBe(200);

    // A plain message written just before can't be changed into new readable words now.
    const edited = await call(noor.cookie, "PATCH", `/channels/${dm}/messages/${messageId}`, {
      content: "new words",
    });
    expect(edited.statusCode).toBe(400);
    expect(edited.json().error.code).toBe("ENCRYPTED_CHAT");

    // The test ends (switched off for everyone): turning it on is refused, but turning it off
    // still works, so the chat isn't stuck.
    t.deps.config.REALM_E2EE_DMS = "off";
    try {
      expect((await turn(noor, dm, true)).statusCode).toBe(404);
      const off = await turn(noor, dm, false);
      expect(off.statusCode).toBe(200);
      expect(off.json()).toMatchObject({ encryptedBy: null });
      expect((await turn(noor, dm, true)).statusCode).toBe(404);
    } finally {
      t.deps.config.REALM_E2EE_DMS = "on";
    }

    // Back to normal: the edit goes through.
    const again = await call(noor.cookie, "PATCH", `/channels/${dm}/messages/${messageId}`, {
      content: "new words",
    });
    expect(again.statusCode).toBe(200);
    expect(await switchLines(noor, dm)).toEqual([
      [kenji.userId, "turned on encryption"],
      [noor.userId, "turned off encryption"],
    ]);
  });
});
