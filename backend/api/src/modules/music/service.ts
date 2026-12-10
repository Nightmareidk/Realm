import { createHash } from "node:crypto";
import type {
  CreateSoundBody,
  CreateStoryBody,
  ReportSongBody,
  Sound,
  SoundPick,
  SoundUse,
  Story,
  StoryFeed,
  StoryRing,
  StoryViewer,
  UploadSongBody,
} from "@realm/contracts";
import { STORY_DEFAULT_MS, STORY_HOURS, STORY_MAX_MS } from "@realm/contracts";
import { and, desc, eq, gt, ilike, inArray, isNotNull, isNull, or, schema, sql } from "@realm/db";
import type { Deps } from "../../deps";
import { AppError, forbidden, notFound } from "../../lib/errors";
import { mediaUrl } from "../../lib/serialize";
import { summaryColumns, toMediaRef, toUserSummary } from "../../lib/serialize-spaces";
import { guardMessage } from "../../lib/spam";
import { followsActively, isPrivateAccount } from "../social/access";
import { blockedEitherWay } from "../spaces/access";

const { sounds, stories, storyViews, media, users, follows, closeFriends, accountMutes } = schema;
type SoundRow = typeof sounds.$inferSelect;
type StoryRow = typeof stories.$inferSelect;

const invalid = (message: string) => new AppError(400, "BAD_REQUEST", message);
/** This many different people reporting a song takes it down until someone has looked. */
const SONG_REPORTS_TO_HIDE = 3;

/** Library tracks only ever stream from Jamendo, and covers from Openverse or Jamendo. */
const AUDIO_HOST = /^https:\/\/([a-z0-9-]+\.)*jamendo\.com\//i;
const COVER_HOST = /^https:\/\/(api\.openverse\.org|([a-z0-9-]+\.)*jamendo\.com)\//i;
const SEARCH_TTL = 24 * 3600;
/** How long a search waits on Openverse before answering with what Realm already has. */
const LIBRARY_WAIT_MS = 4000;
const inFlight = new Map<string, Promise<bigint[] | null>>();

interface OpenverseTrack {
  id: string;
  title?: string;
  creator?: string;
  url?: string;
  thumbnail?: string | null;
  license?: string;
  foreign_landing_url?: string;
  duration?: number | null;
}

const licenceName = (l?: string) =>
  !l ? null : l.toLowerCase() === "cc0" ? "CC0" : `CC ${l.toUpperCase()}`;

/**
 * Music: the free library (Creative Commons tracks from Jamendo, searched through Openverse and
 * kept in Realm's own list so posts can point at them), creators' own sounds, and Stories.
 */
export class MusicService {
  constructor(private readonly deps: Deps) {}

  private get db() {
    return this.deps.db;
  }

  // ── Sounds ─────────────────────────────────────────────────────────────────

  async toSounds(rows: SoundRow[], viewerId?: bigint): Promise<Sound[]> {
    const creatorIds = [...new Set(rows.flatMap((r) => (r.creatorId ? [r.creatorId] : [])))];
    const creators = creatorIds.length
      ? await this.db.select(summaryColumns).from(users).where(inArray(users.id, creatorIds))
      : [];
    const liked =
      viewerId && rows.length
        ? new Set(
            (
              await this.db
                .select({ id: schema.soundLikes.soundId })
                .from(schema.soundLikes)
                .where(
                  and(
                    eq(schema.soundLikes.userId, viewerId),
                    inArray(
                      schema.soundLikes.soundId,
                      rows.map((r) => r.id),
                    ),
                  ),
                )
            ).map((l) => l.id),
          )
        : null;
    return rows.map((r) => {
      const creator = creators.find((c) => c.id === r.creatorId);
      return {
        id: String(r.id),
        kind: r.kind,
        title: r.title,
        artist: r.artist,
        coverUrl: r.coverMediaId ? mediaUrl(r.coverMediaId) : r.coverUrl,
        audioUrl: r.mediaId ? mediaUrl(r.mediaId) : (r.audioUrl ?? ""),
        durationMs: r.durationMs,
        licence: r.licence,
        sourceUrl: r.sourceUrl,
        creator: creator ? toUserSummary(creator) : null,
        uses: r.uses,
        ...(liked ? { liked: liked.has(r.id) } : {}),
      };
    });
  }

  /** Ask Openverse for free music (Jamendo, licences that allow reuse). Null when it can't answer. */
  /** Realm's Openverse key, if it has one (a token that lasts hours, kept until near its end). */
  private async openverseToken(): Promise<string | null> {
    const { OPENVERSE_CLIENT_ID: id, OPENVERSE_CLIENT_SECRET: secret } = this.deps.config;
    if (!id || !secret) return null;
    const cached = await this.deps.kv.get("music:openverse-token");
    if (cached) return cached;
    try {
      const res = await fetch("https://api.openverse.org/v1/auth_tokens/token/", {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          client_id: id,
          client_secret: secret,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`token ${res.status}`);
      const body = (await res.json()) as { access_token?: string; expires_in?: number };
      if (!body.access_token) throw new Error("no token");
      const ttl = Math.max(60, Math.min(12 * 3600, Number(body.expires_in ?? 3600) - 300));
      await this.deps.kv.set("music:openverse-token", body.access_token, ttl);
      return body.access_token;
    } catch (err) {
      // Searching without the key still works, just with a lower limit.
      this.deps.logger.warn({ err }, "openverse token failed");
      return null;
    }
  }

  private async openverse(q: string): Promise<OpenverseTrack[] | null> {
    const url = `https://api.openverse.org/v1/audio/?q=${encodeURIComponent(q)}&category=music&license=by,by-sa,cc0&source=jamendo&page_size=20`;
    try {
      const token = await this.openverseToken();
      const res = await fetch(url, {
        headers: {
          Accept: "application/json",
          "User-Agent": "Realm (tomyrealm.com)",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        // Openverse can be slow on a search nobody has made before.
        signal: AbortSignal.timeout(11_000),
      });
      if (!res.ok) return null;
      const body = (await res.json()) as { results?: OpenverseTrack[] };
      return Array.isArray(body.results) ? body.results : null;
    } catch (err) {
      this.deps.logger.warn({ err }, "openverse search failed");
      return null;
    }
  }

  /** Ask Openverse, keep what it finds (as sounds Realm knows), and remember the answer a day. */
  private async fetchLibrary(query: string, key: string): Promise<bigint[] | null> {
    const found = await this.openverse(query);
    if (!found) return null;
    const ids: bigint[] = [];
    for (const t of found) {
      const audio = t.url && AUDIO_HOST.test(t.url) ? t.url : null;
      const durationMs = Math.round(Number(t.duration ?? 0));
      if (!audio || durationMs < 15_000) continue;
      const values = {
        kind: "library" as const,
        title: (t.title ?? "Untitled").trim().slice(0, 120),
        artist: (t.creator ?? "Unknown artist").trim().slice(0, 80),
        externalId: `openverse:${t.id}`,
        audioUrl: audio,
        coverUrl: t.thumbnail && COVER_HOST.test(t.thumbnail) ? t.thumbnail : null,
        durationMs,
        licence: licenceName(t.license),
        sourceUrl: t.foreign_landing_url?.startsWith("https://") ? t.foreign_landing_url : null,
      };
      const [row] = await this.db
        .insert(sounds)
        .values({ id: this.deps.ids.next(), ...values })
        .onConflictDoUpdate({ target: sounds.externalId, set: values })
        .returning({ id: sounds.id });
      if (row) ids.push(row.id);
    }
    await this.deps.kv.set(key, JSON.stringify(ids.map(String)), SEARCH_TTL);
    return ids;
  }

  /**
   * Search the free library. Results are kept for a day so Openverse isn't asked twice. A new
   * search can take Openverse ten seconds, so after a few the answer is what Realm already knows,
   * with `searching` set: the search carries on, and asking again shortly gets the rest.
   */
  async search(q?: string): Promise<{ items: Sound[]; searching: boolean }> {
    const query = (q?.trim() || "pop").toLowerCase().slice(0, 60);
    const key = `music:search:${createHash("sha1").update(query).digest("base64url")}`;
    const cached = await this.deps.kv.get(key);
    let ids: bigint[] | null = cached ? (JSON.parse(cached) as string[]).map(BigInt) : null;
    let searching = false;

    if (!ids) {
      // The same search from many people at once asks Openverse once.
      let ask = inFlight.get(key);
      if (!ask) {
        ask = this.fetchLibrary(query, key)
          .catch((err) => {
            this.deps.logger.warn({ err }, "music library search failed");
            return null;
          })
          .finally(() => inFlight.delete(key));
        inFlight.set(key, ask);
      }
      const late = Symbol("late");
      let wait: ReturnType<typeof setTimeout> | undefined;
      const answer = await Promise.race([
        ask,
        new Promise<typeof late>((r) => {
          wait = setTimeout(() => r(late), LIBRARY_WAIT_MS);
        }),
      ]);
      clearTimeout(wait);
      if (answer === late) searching = true;
      else ids = answer;
    }

    // Music that lives on Realm comes first when it matches: tracks admins added, and the
    // songs people uploaded themselves.
    const like = `%${query.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    const matches = sql`(${sounds.title} ilike ${like} or ${sounds.artist} ilike ${like})`;
    const own = await this.db
      .select()
      .from(sounds)
      .where(
        and(
          or(isNotNull(sounds.addedBy), isNotNull(sounds.rightsConfirmedAt)),
          isNull(sounds.hiddenAt),
          matches,
        ),
      )
      .orderBy(desc(sounds.uses))
      .limit(10);

    if (ids?.length) {
      const rows = await this.db
        .select()
        .from(sounds)
        .where(and(inArray(sounds.id, ids), isNull(sounds.hiddenAt)));
      const found = ids.flatMap((id) => rows.filter((r) => r.id === id));
      return {
        items: await this.toSounds([
          ...own,
          ...found.filter((r) => !own.some((o) => o.id === r.id)),
        ]),
        searching,
      };
    }
    // Openverse is away or still looking: search what Realm already knows.
    const rows = await this.db
      .select()
      .from(sounds)
      .where(and(isNull(sounds.hiddenAt), matches))
      .orderBy(desc(sounds.uses))
      .limit(20);
    return { items: await this.toSounds(rows), searching };
  }

  /** The sounds people use most, topped up from the library when Realm is new. */
  async trending(): Promise<Sound[]> {
    const rows = await this.db
      .select()
      .from(sounds)
      .where(and(gt(sounds.uses, 0), isNull(sounds.hiddenAt)))
      .orderBy(desc(sounds.uses))
      .limit(20);
    const used = await this.toSounds(rows);
    if (used.length >= 8) return used;
    const { items: fill } = await this.search("pop");
    return [...used, ...fill.filter((s) => !used.some((u) => u.id === s.id))].slice(0, 20);
  }

  /** Realm's own library, newest first (what admins added and haven't taken out). */
  async featured(viewerId?: bigint): Promise<Sound[]> {
    const rows = await this.db
      .select()
      .from(sounds)
      .where(and(isNotNull(sounds.addedBy), isNull(sounds.hiddenAt)))
      .orderBy(desc(sounds.createdAt))
      .limit(24);
    return this.toSounds(rows, viewerId);
  }

  /** The stored rows behind some sounds (to send them again, for a particular person). */
  async rowsOf(list: Sound[]): Promise<SoundRow[]> {
    if (!list.length) return [];
    const ids = list.map((x) => BigInt(x.id));
    const rows = await this.db.select().from(sounds).where(inArray(sounds.id, ids));
    return ids.flatMap((id) => rows.filter((r) => r.id === id));
  }

  async mine(userId: bigint): Promise<Sound[]> {
    const rows = await this.db
      .select()
      .from(sounds)
      .where(eq(sounds.creatorId, userId))
      .orderBy(desc(sounds.createdAt))
      .limit(50);
    return this.toSounds(rows);
  }

  async get(id: bigint): Promise<Sound> {
    const [row] = await this.db.select().from(sounds).where(eq(sounds.id, id)).limit(1);
    if (!row) throw notFound("Sound");
    return (await this.toSounds([row]))[0] as Sound;
  }

  /** Make your own sound from a recording or upload, so you (and others) can use it. */
  async create(userId: bigint, body: CreateSoundBody): Promise<Sound> {
    const [file] = await this.db
      .select()
      .from(media)
      .where(eq(media.id, BigInt(body.mediaId)))
      .limit(1);
    if (!file || file.ownerId !== userId || file.status !== "ready") {
      throw invalid("Upload the sound first, and wait for it to finish.");
    }
    if (file.kind !== "audio" && file.kind !== "video") {
      throw invalid("A sound has to be audio (or a video, for its sound).");
    }
    const durationMs = file.durationMs ?? 0;
    if (durationMs > 0 && durationMs < 3000) throw invalid("Sounds need to be at least 3 seconds.");
    const [author] = await this.db
      .select({
        id: users.id,
        createdAt: users.createdAt,
        emailVerifiedAt: users.emailVerifiedAt,
        name: users.displayName,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!author) throw notFound("User");
    await guardMessage(this.deps, author, body.title);
    const id = this.deps.ids.next();
    await this.db.insert(sounds).values({
      id,
      kind: "original",
      title: body.title,
      artist: author.name,
      creatorId: userId,
      mediaId: file.id,
      durationMs,
    });
    return this.get(id);
  }

  /**
   * Share a whole song of your own: the file, its name, who it's by and a cover. You have to say
   * it's yours to share (kept on record with the time), and it can be reported and taken down.
   */
  async uploadSong(userId: bigint, body: UploadSongBody): Promise<Sound> {
    const wanted = [
      BigInt(body.mediaId),
      ...(body.coverMediaId ? [BigInt(body.coverMediaId)] : []),
    ];
    const files = await this.db.select().from(media).where(inArray(media.id, wanted));
    const file = files.find((f) => f.id === BigInt(body.mediaId));
    if (!file || file.ownerId !== userId || file.status !== "ready") {
      throw invalid("Upload the song first, and wait for it to finish.");
    }
    if (file.kind !== "audio") throw invalid("A song has to be an audio file.");
    const durationMs = file.durationMs ?? 0;
    if (durationMs > 0 && durationMs < 3000) throw invalid("Songs need to be at least 3 seconds.");
    const cover = body.coverMediaId
      ? files.find((f) => f.id === BigInt(body.coverMediaId as string))
      : undefined;
    if (body.coverMediaId && (!cover || cover.ownerId !== userId || cover.status !== "ready")) {
      throw invalid("Upload the cover first, and wait for it to finish.");
    }
    if (cover && cover.kind !== "image") throw invalid("The cover has to be a picture.");

    const [author] = await this.db
      .select({
        id: users.id,
        createdAt: users.createdAt,
        emailVerifiedAt: users.emailVerifiedAt,
        name: users.displayName,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!author) throw notFound("User");
    const artist = body.artist ?? author.name;
    await guardMessage(this.deps, author, `${body.title} ${artist}`);
    const id = this.deps.ids.next();
    await this.db.insert(sounds).values({
      id,
      kind: "original",
      title: body.title,
      artist,
      creatorId: userId,
      mediaId: file.id,
      coverMediaId: cover?.id ?? null,
      durationMs,
      rightsConfirmedAt: new Date(),
    });
    return this.get(id);
  }

  /** The songs a person has shared, newest first. Not shown between people who blocked. */
  async byCreator(username: string, viewerId: bigint): Promise<Sound[]> {
    const [them] = await this.db
      .select({ id: users.id })
      .from(users)
      .where(
        and(sql`lower(${users.username}) = ${username.toLowerCase()}`, isNull(users.deletedAt)),
      )
      .limit(1);
    if (!them || (await blockedEitherWay(this.db, viewerId, them.id))) throw notFound("User");
    const rows = await this.db
      .select()
      .from(sounds)
      .where(
        and(
          eq(sounds.creatorId, them.id),
          isNotNull(sounds.rightsConfirmedAt),
          isNull(sounds.hiddenAt),
        ),
      )
      .orderBy(desc(sounds.createdAt))
      .limit(100);
    return this.toSounds(rows, viewerId);
  }

  /** The newest songs people uploaded themselves, for the music home. */
  async fresh(viewerId: bigint): Promise<Sound[]> {
    const rows = await this.db
      .select()
      .from(sounds)
      .where(and(isNotNull(sounds.rightsConfirmedAt), isNull(sounds.hiddenAt)))
      .orderBy(desc(sounds.createdAt))
      .limit(12);
    return this.toSounds(rows, viewerId);
  }

  /** Take a song down: its uploader, or Realm's admins. It leaves search, lists and profiles. */
  async removeSong(userId: bigint, id: bigint): Promise<void> {
    const [row] = await this.db.select().from(sounds).where(eq(sounds.id, id)).limit(1);
    if (row?.kind !== "original") throw notFound("Sound");
    if (row.creatorId !== userId) {
      const [me] = await this.db
        .select({ role: users.staffRole })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      if (me?.role !== "admin" && me?.role !== "owner") throw notFound("Sound");
    }
    if (!row.hiddenAt) {
      await this.db.update(sounds).set({ hiddenAt: new Date() }).where(eq(sounds.id, id));
    }
  }

  /**
   * Report someone's song (not theirs to share, or harmful). It goes to Realm's own reports, and
   * a song three different people report comes down by itself until someone has looked.
   */
  async reportSong(userId: bigint, id: bigint, body: ReportSongBody): Promise<void> {
    const [row] = await this.db
      .select()
      .from(sounds)
      .where(and(eq(sounds.id, id), isNull(sounds.hiddenAt)))
      .limit(1);
    if (row?.kind !== "original" || !row.creatorId) throw notFound("Sound");
    if (row.creatorId === userId) throw invalid("That's your own song.");
    const why =
      body.why === "not_theirs"
        ? "Not theirs to share (copyright)"
        : body.why === "harmful"
          ? "Harmful or offensive"
          : "Something else";
    await this.db
      .insert(schema.reports)
      .values({
        id: this.deps.ids.next(),
        reporterId: userId,
        targetType: "user",
        targetId: row.creatorId,
        communityId: null,
        reason: body.why === "not_theirs" ? "impersonation" : "other",
        details: `Song "${row.title}" by ${row.artist}. ${why}.${body.details ? ` ${body.details}` : ""}`,
        evidence: {
          soundId: row.id.toString(),
          title: row.title,
          artist: row.artist,
          why: body.why,
        },
      })
      .onConflictDoNothing();
    const [seen] = await this.db
      .select({ n: sql<number>`count(distinct ${schema.reports.reporterId})::int` })
      .from(schema.reports)
      .where(sql`${schema.reports.evidence}->>'soundId' = ${row.id.toString()}`);
    if ((seen?.n ?? 0) >= SONG_REPORTS_TO_HIDE) {
      await this.db.update(sounds).set({ hiddenAt: new Date() }).where(eq(sounds.id, id));
    }
  }

  /** Check a sound pick and count one more use. */
  async pick(pick: SoundPick | undefined) {
    if (!pick) return null;
    const [row] = await this.db
      .select()
      .from(sounds)
      .where(eq(sounds.id, BigInt(pick.soundId)))
      .limit(1);
    if (!row) throw invalid("That sound isn't available.");
    const startMs = row.durationMs ? Math.min(pick.startMs, Math.max(0, row.durationMs - 5000)) : 0;
    await this.db
      .update(sounds)
      .set({ uses: sql`${sounds.uses} + 1` })
      .where(eq(sounds.id, row.id));
    return { soundId: row.id, soundStartMs: startMs, soundPlayMs: pick.durationMs };
  }

  /** The sounds on posts or Stories, with the part each plays. */
  async uses(
    rows: { soundId: bigint | null; soundStartMs: number | null; soundPlayMs: number | null }[],
  ): Promise<(SoundUse | null)[]> {
    const ids = [...new Set(rows.flatMap((r) => (r.soundId ? [r.soundId] : [])))];
    const found = ids.length
      ? await this.toSounds(await this.db.select().from(sounds).where(inArray(sounds.id, ids)))
      : [];
    return rows.map((r) => {
      const s = r.soundId ? found.find((x) => x.id === String(r.soundId)) : undefined;
      return s ? { ...s, startMs: r.soundStartMs ?? 0, playMs: r.soundPlayMs ?? 15_000 } : null;
    });
  }

  // ── Stories ────────────────────────────────────────────────────────────────

  async createStory(userId: bigint, body: CreateStoryBody): Promise<Story> {
    const [file] = await this.db
      .select()
      .from(media)
      .where(eq(media.id, BigInt(body.mediaId)))
      .limit(1);
    if (!file || file.ownerId !== userId || file.status !== "ready") {
      throw invalid("Add a photo or video first, and wait for it to finish uploading.");
    }
    if (file.kind !== "image" && file.kind !== "video")
      throw invalid("Stories are a photo or a video.");
    if (file.kind === "video" && (file.durationMs ?? 0) > 60_000) {
      throw invalid("Story videos can be up to 60 seconds.");
    }
    const caption = body.caption?.trim() || null;
    if (caption) {
      const [author] = await this.db
        .select({
          id: users.id,
          createdAt: users.createdAt,
          emailVerifiedAt: users.emailVerifiedAt,
        })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      if (author) await guardMessage(this.deps, author, caption);
    }
    const sound = await this.pick(body.sound);
    const visibility =
      body.visibility ?? ((await isPrivateAccount(this.db, userId)) ? "followers" : "public");
    const id = this.deps.ids.next();
    await this.db.insert(stories).values({
      id,
      authorId: userId,
      mediaId: file.id,
      caption,
      visibility,
      expiresAt: new Date(Date.now() + STORY_HOURS * 3600 * 1000),
      durationMs:
        file.kind === "video"
          ? Math.min(STORY_MAX_MS, file.durationMs ?? STORY_MAX_MS)
          : (body.durationMs ?? sound?.soundPlayMs ?? STORY_DEFAULT_MS),
      ...(sound ?? {}),
    });
    const [row] = await this.db.select().from(stories).where(eq(stories.id, id));
    return (await this.toStories([row as StoryRow], userId))[0] as Story;
  }

  /**
   * Whether someone may watch a Story: its author; for Close Friends ones, only people on that
   * list; everyone for public ones; followers otherwise.
   */
  private async canSee(row: StoryRow, viewerId: bigint | null) {
    if (row.deletedAt || row.expiresAt < new Date()) return false;
    if (viewerId === row.authorId) return true;
    if (row.visibility === "close_friends") {
      if (!viewerId) return false;
      const [on] = await this.db
        .select({ id: closeFriends.friendId })
        .from(closeFriends)
        .where(and(eq(closeFriends.userId, row.authorId), eq(closeFriends.friendId, viewerId)))
        .limit(1);
      return Boolean(on) && !(await blockedEitherWay(this.db, viewerId, row.authorId));
    }
    if (row.visibility === "public" && !(await isPrivateAccount(this.db, row.authorId)))
      return true;
    return viewerId ? followsActively(this.db, viewerId, row.authorId) : false;
  }

  async toStories(rows: StoryRow[], viewerId: bigint | null): Promise<Story[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const [authors, files, seen, counts, soundList] = await Promise.all([
      this.db
        .select(summaryColumns)
        .from(users)
        .where(inArray(users.id, [...new Set(rows.map((r) => r.authorId))])),
      this.db
        .select()
        .from(media)
        .where(
          inArray(
            media.id,
            rows.map((r) => r.mediaId),
          ),
        ),
      viewerId
        ? this.db
            .select({ storyId: storyViews.storyId })
            .from(storyViews)
            .where(and(eq(storyViews.viewerId, viewerId), inArray(storyViews.storyId, ids)))
        : Promise.resolve([]),
      this.db
        .select({ storyId: storyViews.storyId, n: sql<number>`count(*)::int` })
        .from(storyViews)
        .where(inArray(storyViews.storyId, ids))
        .groupBy(storyViews.storyId),
      this.uses(rows),
    ]);
    const seenSet = new Set(seen.map((v) => String(v.storyId)));
    return rows.flatMap((r, i) => {
      const author = authors.find((a) => a.id === r.authorId);
      const file = files.find((f) => f.id === r.mediaId);
      if (!author || !file) return [];
      const mine = viewerId === r.authorId;
      return [
        {
          id: String(r.id),
          author: toUserSummary(author),
          media: toMediaRef(file),
          sound: soundList[i] ?? null,
          caption: r.caption,
          durationMs: r.durationMs ?? STORY_DEFAULT_MS,
          createdAt: r.createdAt.toISOString(),
          expiresAt: r.expiresAt.toISOString(),
          seen: mine || seenSet.has(String(r.id)),
          views: mine ? Number(counts.find((c) => c.storyId === r.id)?.n ?? 0) : null,
          closeFriends: r.visibility === "close_friends",
        },
      ];
    });
  }

  /** Stories from you and the people you follow, grouped by person, new ones first. */
  async feed(viewerId: bigint): Promise<StoryFeed> {
    const followed = await this.db
      .select({ id: follows.followeeId })
      .from(follows)
      .where(and(eq(follows.followerId, viewerId), eq(follows.status, "active")));
    // Muting someone's Stories takes them out of the row (they aren't told).
    const muted = await this.db
      .select({ id: accountMutes.targetId })
      .from(accountMutes)
      .where(and(eq(accountMutes.userId, viewerId), eq(accountMutes.stories, true)));
    const authorIds = [
      viewerId,
      ...followed.map((f) => f.id).filter((id) => !muted.some((m) => m.id === id)),
    ];
    const rows = await this.db
      .select()
      .from(stories)
      .where(
        and(
          inArray(stories.authorId, authorIds),
          isNull(stories.deletedAt),
          gt(stories.expiresAt, new Date()),
        ),
      )
      .orderBy(stories.createdAt)
      .limit(500);
    const visible: StoryRow[] = [];
    for (const r of rows) if (await this.canSee(r, viewerId)) visible.push(r);
    const all = await this.toStories(visible, viewerId);
    const rings: StoryRing[] = [];
    for (const s of all) {
      let ring = rings.find((x) => x.author.id === s.author.id);
      if (!ring) {
        ring = { author: s.author, stories: [], unseen: false, closeFriends: false };
        rings.push(ring);
      }
      ring.stories.push(s);
      if (!s.seen) ring.unseen = true;
      if (!s.seen && s.closeFriends) ring.closeFriends = true;
    }
    const me = String(viewerId);
    rings.sort((a, b) => {
      if (a.author.id === me) return -1;
      if (b.author.id === me) return 1;
      if (a.unseen !== b.unseen) return a.unseen ? -1 : 1;
      const last = (r: StoryRing) => r.stories.at(-1)?.createdAt ?? "";
      return last(b).localeCompare(last(a));
    });
    return { rings };
  }

  /** One person's current Stories, for their profile. */
  async ofUser(username: string, viewerId: bigint | null): Promise<Story[]> {
    const [u] = await this.db
      .select({ id: users.id })
      .from(users)
      .where(
        ilike(
          users.username,
          username.replace(/[\\%_]/g, (m) => `\\${m}`),
        ),
      )
      .limit(1);
    if (!u) throw notFound("User");
    const rows = await this.db
      .select()
      .from(stories)
      .where(
        and(
          eq(stories.authorId, u.id),
          isNull(stories.deletedAt),
          gt(stories.expiresAt, new Date()),
        ),
      )
      .orderBy(stories.createdAt)
      .limit(100);
    const visible: StoryRow[] = [];
    for (const r of rows) if (await this.canSee(r, viewerId)) visible.push(r);
    return this.toStories(visible, viewerId);
  }

  async view(viewerId: bigint, storyId: bigint) {
    const [row] = await this.db.select().from(stories).where(eq(stories.id, storyId)).limit(1);
    if (!row || !(await this.canSee(row, viewerId))) throw notFound("Story");
    if (row.authorId === viewerId) return;
    await this.db.insert(storyViews).values({ storyId, viewerId }).onConflictDoNothing();
  }

  /** Who watched your Story, newest first (only its author may ask). */
  async viewers(userId: bigint, storyId: bigint): Promise<StoryViewer[]> {
    const [row] = await this.db.select().from(stories).where(eq(stories.id, storyId)).limit(1);
    if (!row || row.deletedAt || row.authorId !== userId) throw notFound("Story");
    const rows = await this.db
      .select({ user: summaryColumns, at: storyViews.createdAt })
      .from(storyViews)
      .innerJoin(users, eq(users.id, storyViews.viewerId))
      .where(and(eq(storyViews.storyId, storyId), eq(users.status, "active")))
      .orderBy(desc(storyViews.createdAt))
      .limit(500);
    return rows.map((r) => ({ user: toUserSummary(r.user), viewedAt: r.at.toISOString() }));
  }

  async remove(userId: bigint, storyId: bigint) {
    const [row] = await this.db.select().from(stories).where(eq(stories.id, storyId)).limit(1);
    if (!row || row.deletedAt) throw notFound("Story");
    if (row.authorId !== userId) throw forbidden("Only its author can delete a Story.");
    await this.db.update(stories).set({ deletedAt: new Date() }).where(eq(stories.id, storyId));
  }

  /** For media access: may this person see a picture or video that's in a Story, or a sound? */
  async mediaVisible(mediaId: bigint, viewerId: bigint | null): Promise<boolean> {
    const [asSound] = await this.db
      .select({ id: sounds.id })
      .from(sounds)
      .where(eq(sounds.mediaId, mediaId))
      .limit(1);
    if (asSound) return true;
    const rows = await this.db.select().from(stories).where(eq(stories.mediaId, mediaId)).limit(5);
    for (const r of rows) if (await this.canSee(r, viewerId)) return true;
    return false;
  }
}
