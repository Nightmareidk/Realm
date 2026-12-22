import type { Channel, Conversation } from "@realm/contracts";
import { E2eeNotice, E2eeRequestError } from "@realm/e2ee";
import { remember } from "../remember";
import { ApiError, api } from "../server";
import { e2ee } from "./index";

type Dm = { id: string };

/**
 * Opens the chat with someone when you choose to message them. There is one chat per pair:
 * end-to-end encryption is turned on and off inside it, for both people, so this is always the
 * ordinary DM.
 */
export async function openDmWith(userId: string): Promise<Dm> {
  const dm = await api<Channel>("/users/@me/channels", { body: { recipientIds: [userId] } });
  return { id: dm.id };
}

/** The route params for a chat opened with `openDmWith`. */
export const dmParams = (dm: Dm, title: string) => ({ id: dm.id, title, kind: "dm" });

/** The other person in a one-to-one chat. */
function otherIn(conv: Conversation): string | null {
  const me = e2ee.userId;
  return conv.recipients.find((r) => r.id !== me)?.id ?? null;
}

/** Turns what went wrong with encryption into an error with plain words to show. */
export function plainE2eeError(err: unknown): unknown {
  if (err instanceof E2eeNotice && err.reason === "they-are-not-set-up") {
    return new ApiError(
      409,
      "NOT_SET_UP",
      "They need to open the newest Realm app on their phone first. Try again after that.",
    );
  }
  if (err instanceof E2eeRequestError) {
    if (err.status === 404) {
      return new ApiError(404, err.code, "Encryption isn't available in this chat yet.");
    }
    return new ApiError(err.status, err.code, err.message);
  }
  if (err instanceof E2eeNotice) return new ApiError(409, "CONFLICT", err.message);
  if (err instanceof ApiError && err.status === 404) {
    return new ApiError(404, err.code, "Encryption isn't available in this chat yet.");
  }
  return err;
}

/** Makes sure this phone is in the chat's encrypted group (it starts the group if nobody has). */
async function joinOnThisPhone(conv: Conversation): Promise<void> {
  const client = e2ee.client;
  if (!client) throw new ApiError(409, "CONFLICT", "This phone isn't set up for it yet.");
  const other = otherIn(conv);
  if (!other) throw new ApiError(409, "CONFLICT", "This chat can't be encrypted.");
  try {
    await client.startIn(conv.id, other);
  } catch (err) {
    throw plainE2eeError(err);
  }
}

/**
 * Turns end-to-end encryption on or off in a one-to-one chat, for both people. Turning it on
 * also sets this phone up in the chat's encrypted group. When that part fails (offline, say),
 * encryption is still on: `problem` says why, and opening the chat tries again.
 */
export async function setEncryption(
  conv: Conversation,
  on: boolean,
): Promise<{ conv: Conversation; problem: string | null }> {
  if (on && !e2ee.client) {
    throw new ApiError(409, "CONFLICT", "This phone isn't set up for it yet.");
  }
  let next: Conversation;
  try {
    next = await api<Conversation>(`/e2ee/channels/${conv.id}/encryption`, {
      method: "PUT",
      body: { on },
    });
  } catch (err) {
    throw plainE2eeError(err);
  }
  if (!on) return { conv: next, problem: null };
  try {
    await joinOnThisPhone(next);
    // You turned it on here, so this phone has nothing to say OK to.
    await acknowledge(next);
    return { conv: next, problem: null };
  } catch (err) {
    return {
      conv: next,
      problem: err instanceof ApiError ? err.message : "This phone couldn't get ready for it.",
    };
  }
}

/** Where this phone remembers that you said OK to encryption in a chat (and to which change). */
const ackKey = (channelId: string) => `e2ee-ack.${e2ee.userId ?? "nobody"}.${channelId}`;

async function acknowledge(conv: Conversation): Promise<void> {
  if (conv.encryptionChangedAt) await remember.set(ackKey(conv.id), conv.encryptionChangedAt);
}

/** Whether this phone already said OK to the time encryption was last turned on in this chat. */
export async function acknowledged(
  conv: Pick<Conversation, "id" | "encryptionChangedAt">,
): Promise<boolean> {
  if (!conv.encryptionChangedAt) return true;
  return (await remember.get(ackKey(conv.id))) === conv.encryptionChangedAt;
}

/**
 * "OK" on the bar that says the other person turned encryption on: this phone joins the
 * encrypted group, then stops showing the bar for this change.
 */
export async function acceptEncryption(conv: Conversation): Promise<void> {
  await joinOnThisPhone(conv);
  await acknowledge(conv);
}

/**
 * Makes sure this phone is in the encrypted group, quietly (opening a chat that's encrypted).
 * Having a group isn't enough on its own: one left from an earlier time encryption was on is out
 * of date, so this phone also checks once each time encryption is turned on again.
 */
export async function rejoinEncryption(conv: Conversation): Promise<void> {
  const client = e2ee.client;
  if (!client) return;
  if ((await client.isIn(conv.id)) && (await acknowledged(conv))) return;
  await joinOnThisPhone(conv);
  await acknowledge(conv);
}
