import type { Channel } from "@realm/contracts";
import { E2eeNotice, E2eeRequestError } from "@realm/e2ee";
import { remember } from "../remember";
import { ApiError, api } from "../server";
import { e2ee } from "./index";

type Dm = { id: string; secure: boolean };

/** Where this phone remembers that you turned encryption on with someone. */
const key = (userId: string) => `secure-chat.${e2ee.userId ?? "nobody"}.${userId}`;

/**
 * Opens the chat with someone when you choose to message them: the ordinary DM, unless you
 * turned on end-to-end encryption with them on this phone (it's off until you do).
 */
export async function openDmWith(userId: string): Promise<Dm> {
  if (e2ee.client && (await remember.get(key(userId))) === "1") {
    try {
      return { id: await e2ee.client.openDm(userId), secure: true };
    } catch {
      // Not possible just now (they changed phones, say): the ordinary chat still works, and
      // its screen says which one it is.
    }
  }
  return ordinary(userId);
}

async function ordinary(userId: string): Promise<Dm> {
  const dm = await api<Channel>("/users/@me/channels", { body: { recipientIds: [userId] } });
  return { id: dm.id, secure: false };
}

/** Encryption turned on with someone, in that chat's settings. Failures are plain to show. */
export async function openEncryptedWith(userId: string): Promise<Dm> {
  const client = e2ee.client;
  if (!client) throw new ApiError(409, "CONFLICT", "This phone isn't set up for it yet.");
  try {
    const id = await client.openDm(userId);
    await remember.set(key(userId), "1");
    return { id, secure: true };
  } catch (err) {
    if (err instanceof E2eeNotice && err.reason === "they-are-not-set-up") {
      throw new ApiError(
        409,
        "CONFLICT",
        "They need to open the newest Realm app on their phone first. Try again after that.",
      );
    }
    if (err instanceof E2eeRequestError) throw new ApiError(err.status, err.code, err.message);
    if (err instanceof E2eeNotice) throw new ApiError(409, "CONFLICT", err.message);
    throw err;
  }
}

/** Encryption turned off again: back to the ordinary DM with them. */
export async function openOrdinaryWith(userId: string): Promise<Dm> {
  const dm = await ordinary(userId);
  await remember.del(key(userId));
  return dm;
}

/** The route params for a chat opened with `openDmWith`. */
export const dmParams = (dm: Dm, title: string) => ({
  id: dm.id,
  title,
  kind: "dm",
  ...(dm.secure ? { secure: "1" } : {}),
});
