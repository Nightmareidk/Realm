/**
 * For the course, remove after it. The Demo account's example Space, so a reviewer who taps Demo
 * sees a real-looking community: a member list, an invite code and a chat that every member reads.
 *
 * - `seedCourseDemo` cleans the Demo account's leftover test Spaces, then adds the "Study Group"
 *   Space with four demo people and a few messages. Running it again changes nothing.
 * - `removeCourseDemo` takes it all away again: the Space closes, and the demo people become
 *   empty "Deleted account"s through the normal account wipe.
 *
 * The demo people are not real: their names say "(demo)" and their emails end in `.invalid`, a
 * name that can never get mail (the mailer never sends there either). The Demo account is the
 * review account (AIASD_REVIEW_EMAIL on the server); its address is never printed.
 * The command is `src/course-demo-cli.ts` (`pnpm course-demo seed | remove`).
 */
import { and, eq, inArray, isNull, schema, sql } from "@realm/db";
import { hashPassword, randomToken, SnowflakeGenerator } from "@realm/server-core";
import type { Deps } from "./deps";
import { AccountService } from "./modules/account/service";
import { newInviteCode } from "./modules/spaces/invites";
import { SpacesService } from "./modules/spaces/service";

const { users, userSettings, communities, communityMembers, channels, messages, invites } = schema;

/** The Demo account's test Spaces from before (issue 35), cleaned by the seed. */
export const OLD_TEST_SPACES = ["Teast", "Hi", "Whatever", "Www", "Dhhss", "Wthch"];

export const DEMO_SPACE_SLUG = "study-group-demo";

/** The demo people. The first one owns the Space. */
export const DEMO_PEOPLE = [
  { username: "demo_amara", displayName: "Amara (demo)" },
  { username: "demo_kenji", displayName: "Kenji (demo)" },
  { username: "demo_lucia", displayName: "Lucía (demo)" },
  { username: "demo_omar", displayName: "Omar (demo)" },
] as const;

const demoEmail = (username: string) => `${username.replace(/^demo_/, "")}@demo.invalid`;
const DEMO_BIO = "A demo account for the course. Not a real person.";

/** The example chat: who says it, and how many minutes ago. "you" is the Demo account. */
const CHAT: { from: number | "you"; minutesAgo: number; text: string }[] = [
  {
    from: 0,
    minutesAgo: 2 * 24 * 60 + 35,
    text: "Welcome to the Study Group! Exam week plans go here.",
  },
  { from: 1, minutesAgo: 2 * 24 * 60 + 20, text: "Thanks! Is the library open on Saturday?" },
  { from: 2, minutesAgo: 2 * 24 * 60 + 5, text: "Yes, 10 to 6. I can book a room for four." },
  {
    from: 3,
    minutesAgo: 26 * 60,
    text: "I made notes for chapters 3 and 4, I'll share them tonight.",
  },
  { from: 0, minutesAgo: 25 * 60, text: "Amazing, thank you Omar 🙌" },
  { from: "you", minutesAgo: 3 * 60, text: "Hi everyone! Can I join you on Saturday?" },
  { from: 2, minutesAgo: 2 * 60 + 40, text: "Of course! Room 2B, see you at 10." },
  { from: 1, minutesAgo: 45, text: "Bring snacks 😄" },
];

export interface SeedResult {
  cleaned: string[];
  space: string;
  members: number;
  messages: number;
  inviteCode: string;
}

/** The review account, or an error that never shows its address. */
async function demoAccount(deps: Deps) {
  const email = (deps.config.AIASD_REVIEW_EMAIL ?? "").trim().toLowerCase();
  if (!email) throw new Error("The review account isn't set on this server (AIASD_REVIEW_EMAIL).");
  const [user] = await deps.db
    .select()
    .from(users)
    .where(and(sql`lower(${users.email}) = ${email}`, eq(users.status, "active")))
    .limit(1);
  if (!user)
    throw new Error("The review account has no Realm account yet. Sign in with Demo once.");
  return user;
}

/** The Demo account's old test Spaces: deleted if it owns them (kept a while, as usual), else left. */
async function cleanTestSpaces(deps: Deps, spaces: SpacesService, demoId: bigint) {
  const rows = await deps.db
    .select({ id: communities.id, name: communities.name, ownerId: communities.ownerId })
    .from(communities)
    .innerJoin(communityMembers, eq(communityMembers.communityId, communities.id))
    .where(
      and(
        eq(communityMembers.userId, demoId),
        inArray(communities.name, OLD_TEST_SPACES),
        isNull(communities.deletedAt),
      ),
    );
  for (const row of rows) {
    if (row.ownerId === demoId) await spaces.remove(row.id.toString(), demoId);
    else await spaces.leave(row.id.toString(), demoId);
  }
  return rows.map((r) => r.name);
}

/** A demo person, made once and found again after that. */
async function demoPerson(deps: Deps, p: (typeof DEMO_PEOPLE)[number]) {
  const [found] = await deps.db
    .select({ id: users.id, status: users.status })
    .from(users)
    .where(eq(users.username, p.username))
    .limit(1);
  if (found?.status === "active") return found.id;
  if (found) throw new Error(`@${p.username} exists but isn't active. Run "remove" first.`);
  const id = deps.ids.next();
  await deps.db.transaction(async (tx) => {
    await tx.insert(users).values({
      id,
      username: p.username,
      displayName: p.displayName,
      email: demoEmail(p.username),
      emailVerifiedAt: new Date(),
      // Nobody can sign in as a demo person: a random password nobody knows, and no inbox.
      passwordHash: await hashPassword(randomToken()),
      birthDate: "2000-01-01",
      bio: DEMO_BIO,
    });
    await tx.insert(userSettings).values({ userId: id });
  });
  return id;
}

export async function seedCourseDemo(deps: Deps): Promise<SeedResult> {
  if (deps.config.COURSE_DEMO_MODE !== "on") {
    throw new Error("COURSE_DEMO_MODE is off on this server, so the demo seed doesn't run.");
  }
  const spaces = new SpacesService(deps);
  const demo = await demoAccount(deps);
  const cleaned = await cleanTestSpaces(deps, spaces, demo.id);
  const people: bigint[] = [];
  for (const p of DEMO_PEOPLE) people.push(await demoPerson(deps, p));
  const owner = people[0] as bigint;

  // The demo owner's open Space (its address may get a number after a remove and a new seed).
  let [space] = await deps.db
    .select()
    .from(communities)
    .where(and(eq(communities.ownerId, owner), isNull(communities.deletedAt)))
    .limit(1);
  const fresh = !space;
  if (!space) {
    const made = await spaces.create(owner, {
      name: "Study Group",
      slug: DEMO_SPACE_SLUG,
      description:
        "An example Space for the course demo. The other members are demo accounts, not real people.",
      visibility: "private",
      accent: "aqua",
    });
    [space] = await deps.db
      .select()
      .from(communities)
      .where(eq(communities.id, BigInt(made.id)))
      .limit(1);
  }
  if (!space) throw new Error("The demo Space couldn't be made.");
  const spaceId = space.id;

  const [room] = await deps.db
    .select({ id: channels.id })
    .from(channels)
    .where(
      and(eq(channels.communityId, spaceId), eq(channels.type, "text"), isNull(channels.deletedAt)),
    )
    .limit(1);
  if (!room) throw new Error("The demo Space has no chat room.");

  // Everyone in: the demo people and the Demo account (joining twice is harmless).
  await deps.db
    .insert(communityMembers)
    .values([...people, demo.id].map((userId) => ({ communityId: spaceId, userId })))
    .onConflictDoNothing();
  const [{ n } = { n: 0 }] = await deps.db
    .select({ n: sql<number>`count(*)::int` })
    .from(communityMembers)
    .where(eq(communityMembers.communityId, spaceId));
  await deps.db.update(communities).set({ memberCount: n }).where(eq(communities.id, spaceId));

  // The chat, once: written at different times in the last two days, by different people.
  let written = 0;
  const [already] = await deps.db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.channelId, room.id), eq(messages.type, "default")))
    .limit(1);
  if (fresh || !already) {
    const now = Date.now();
    let last: bigint | null = null;
    for (const line of CHAT) {
      const at = now - line.minutesAgo * 60_000;
      // An id from that moment, so the chat is in order and shows the right times.
      const id = new SnowflakeGenerator(1023, () => at).next();
      const authorId = line.from === "you" ? demo.id : (people[line.from] as bigint);
      await deps.db.insert(messages).values({
        id,
        channelId: room.id,
        authorId,
        content: line.text,
        createdAt: new Date(at),
      });
      last = id;
      written++;
    }
    if (last)
      await deps.db.update(channels).set({ lastMessageId: last }).where(eq(channels.id, room.id));
  }

  // An invite code that doesn't run out, made by the owner.
  let [invite] = await deps.db
    .select({ code: invites.code })
    .from(invites)
    .where(and(eq(invites.communityId, spaceId), isNull(invites.revokedAt)))
    .limit(1);
  if (!invite) {
    [invite] = await deps.db
      .insert(invites)
      .values({ code: newInviteCode(), communityId: spaceId, channelId: room.id, inviterId: owner })
      .returning({ code: invites.code });
  }
  if (!invite) throw new Error("The demo invite couldn't be made.");

  return { cleaned, space: space.name, members: n, messages: written, inviteCode: invite.code };
}

export async function removeCourseDemo(deps: Deps) {
  const people = await deps.db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        inArray(
          users.username,
          DEMO_PEOPLE.map((p) => p.username),
        ),
        sql`${users.email} like '%@demo.invalid'`,
      ),
    );
  const ids = people.map((p) => p.id);
  const [space] = ids.length
    ? await deps.db
        .select({ id: communities.id })
        .from(communities)
        .where(and(inArray(communities.ownerId, ids), isNull(communities.deletedAt)))
        .limit(1)
    : [];
  if (space) {
    // Closed for everyone at once (kept a while before purging, as any deleted Space).
    await deps.db
      .update(communities)
      .set({ deletedAt: new Date() })
      .where(eq(communities.id, space.id));
    await deps.db
      .update(invites)
      .set({ revokedAt: new Date() })
      .where(and(eq(invites.communityId, space.id), isNull(invites.revokedAt)));
    await deps.bus.publish(`community:${space.id}`, {
      type: "COMMUNITY_DELETE",
      data: { id: space.id.toString(), unavailable: false },
    });
  }
  if (ids.length > 0) {
    // The normal account wipe: each becomes an empty "Deleted account".
    const due = new Date(Date.now() - 1000);
    await deps.db
      .update(users)
      .set({ status: "deactivated", deletionScheduledAt: due })
      .where(inArray(users.id, ids));
    await new AccountService(deps).sweepDeletions(new Date(), ids);
  }
  return { spaceClosed: Boolean(space), peopleRemoved: ids.length };
}
