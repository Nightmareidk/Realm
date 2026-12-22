import { and, eq, inArray, isNull, schema } from "@realm/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_PEOPLE, DEMO_SPACE_SLUG, removeCourseDemo, seedCourseDemo } from "./course-demo";
import {
  browser,
  createTestApp,
  newAccount,
  sessionCookie,
  type TestContext,
} from "./test/helpers";

const { users, communities, communityMembers, messages, channels } = schema;
let t: TestContext;

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

describe("the course demo seed", () => {
  it("cleans the old test Spaces, adds the Study Group once, and removes it again", async () => {
    const account = newAccount();
    const reg = await t.app.inject({
      method: "POST",
      url: "/v1/auth/register",
      headers: browser(),
      payload: account,
    });
    const cookie = sessionCookie(reg) as string;
    const demoId = BigInt(reg.json().user.id);
    for (const name of ["Hi", "Www", "Keep me"]) {
      const made = await t.app.inject({
        method: "POST",
        url: "/v1/communities",
        headers: browser(cookie),
        payload: { name },
      });
      expect(made.statusCode).toBe(201);
    }
    t.deps.config.AIASD_REVIEW_EMAIL = account.email;

    t.deps.config.COURSE_DEMO_MODE = "off";
    await expect(seedCourseDemo(t.deps)).rejects.toThrow(/COURSE_DEMO_MODE is off/);
    t.deps.config.COURSE_DEMO_MODE = "on";

    const sentBefore = t.mailer.outbox.length;
    const first = await seedCourseDemo(t.deps);
    expect(first.cleaned.sort()).toEqual(["Hi", "Www"]);
    expect(first).toMatchObject({ space: "Study Group", members: 5, messages: 8 });
    expect(first.inviteCode).toMatch(/\w+/);

    // Again: nothing new, the same invite.
    const again = await seedCourseDemo(t.deps);
    expect(again).toMatchObject({ cleaned: [], members: 5, messages: 0 });
    expect(again.inviteCode).toBe(first.inviteCode);

    // The Demo account sees the Space, its members and the chat.
    const mine = await t.app.inject({
      method: "GET",
      url: "/v1/users/@me/communities",
      headers: browser(cookie),
    });
    const names = (mine.json().spaces as { name: string }[]).map((s) => s.name);
    expect(names).toContain("Study Group");
    expect(names).toContain("Keep me");
    expect(names).not.toContain("Hi");
    const [space] = await t.deps.db
      .select()
      .from(communities)
      .where(and(eq(communities.slug, DEMO_SPACE_SLUG), isNull(communities.deletedAt)));
    const [room] = await t.deps.db
      .select()
      .from(channels)
      .where(eq(channels.communityId, space?.id ?? 0n));
    const chat = await t.deps.db
      .select()
      .from(messages)
      .where(eq(messages.channelId, room?.id ?? 0n));
    const senders = new Set(chat.filter((m) => m.type === "default").map((m) => m.authorId));
    expect(senders.size).toBe(5);
    expect(senders.has(demoId)).toBe(true);

    // The demo people are clearly fake and never get mail.
    const people = await t.deps.db
      .select()
      .from(users)
      .where(
        inArray(
          users.username,
          DEMO_PEOPLE.map((p) => p.username),
        ),
      );
    expect(people).toHaveLength(4);
    for (const p of people) {
      expect(p.email).toMatch(/@demo\.invalid$/);
      expect(p.displayName).toMatch(/\(demo\)$/);
    }
    expect(t.mailer.outbox.slice(sentBefore).some((m) => m.to.endsWith(".invalid"))).toBe(false);

    const removed = await removeCourseDemo(t.deps);
    expect(removed).toEqual({ spaceClosed: true, peopleRemoved: 4 });
    const open = await t.deps.db
      .select()
      .from(communities)
      .where(and(eq(communities.slug, DEMO_SPACE_SLUG), isNull(communities.deletedAt)));
    expect(open).toHaveLength(0);
    const gone = await t.deps.db
      .select()
      .from(users)
      .where(
        inArray(
          users.id,
          people.map((p) => p.id),
        ),
      );
    expect(gone.every((u) => u.status === "deleted" && u.displayName === "Deleted account")).toBe(
      true,
    );
    // The Demo account itself is untouched.
    const [me] = await t.deps.db.select().from(users).where(eq(users.id, demoId));
    expect(me?.status).toBe("active");
    const still = await t.deps.db
      .select()
      .from(communityMembers)
      .where(eq(communityMembers.userId, demoId));
    expect(still.length).toBeGreaterThan(0);

    // And it can be added back after a removal.
    const back = await seedCourseDemo(t.deps);
    expect(back).toMatchObject({ members: 5, messages: 8 });
    await removeCourseDemo(t.deps);
    t.deps.config.AIASD_REVIEW_EMAIL = undefined;
    t.deps.config.COURSE_DEMO_MODE = "off";
  });
});
