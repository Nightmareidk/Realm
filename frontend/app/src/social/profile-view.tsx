import type {
  Collection,
  FollowState,
  Note,
  NoteList,
  Post,
  Profile,
  Story,
} from "@realm/contracts";
import { FlashList } from "@shopify/flash-list";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { useFocusEffect, useRouter } from "expo-router";
import { type ReactNode, useCallback, useState } from "react";
import {
  Linking,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  Share,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Animated, { ReduceMotion, useAnimatedStyle, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { alert } from "../alert";
import { postsChanged, useApi, usePosts } from "../data";
import { dmParams, openDmWith } from "../e2ee/open-dm";
import { Icon } from "../icon";
import { Bubble, CLOSE_BG, playNote } from "../inbox/notes";
import { useContentWidth } from "../layout";
import { useLiveEvent } from "../live";
import { useStories } from "../music/stories";
import { HScroll } from "../scroll-row";
import { ApiError, api, mediaSource } from "../server";
import { useSheet } from "../sheet";
import { type NativeTheme, useStyles, useTheme } from "../theme";
import { Pill } from "../ui";
import { Avatar, fillFor } from "./avatar";
import { untilOpen } from "./capsule";
import { Highlights } from "./highlights";
import { MentionText } from "./mention-text";
import { firstPhoto } from "./post-card";
import { useSafety } from "./safety";
import { Empty, Loading, Problem } from "./screen";
import { compact } from "./time";
import { Verified } from "./verified";

type Tab = "posts" | "clips" | "tagged" | "saved" | "archive";

/** How much of the banner shows below the bar. */
const BANNER = 130;

const TAB_LABEL: Record<Tab, string> = {
  posts: "Posts",
  clips: "Clips",
  tagged: "Tagged",
  saved: "Saved",
  archive: "Archive",
};

/**
 * A profile (yours on the You tab, anyone's from a name): banner, picture, name, counts, follow
 * or edit, then the grid of Posts, Clips and (yours only) Saved.
 */
export function ProfileView({ username, top }: { username: string; top: ReactNode }) {
  const s = useStyles(make);
  const insets = useSafeAreaInsets();
  // The banner runs up behind the bar; the bar turns solid once the banner has scrolled away.
  const [solid, setSolid] = useState(false);
  const back = useAnimatedStyle(() => ({
    opacity: withTiming(solid ? 1 : 0, { duration: 180, reduceMotion: ReduceMotion.System }),
  }));
  return (
    <View style={s.all}>
      <ProfileBody username={username} headHeight={insets.top + BAR} onSolid={setSolid} />
      <View style={s.over}>
        <Animated.View style={[s.overSolid, back]} pointerEvents="none" />
        {top}
      </View>
    </View>
  );
}

/** The bar's own height, under the phone's status bar. */
const BAR = 52;

function ProfileBody({
  username,
  headHeight,
  onSolid,
}: {
  username: string;
  headHeight: number;
  onSolid: (solid: boolean) => void;
}) {
  const { t } = useTheme();
  const notes = useApi<NoteList>("/notes");
  const reloadNotes = notes.reload;
  const theme = t;
  const s = useStyles(make);
  const router = useRouter();
  const { data: profile, setData, error, reload } = useApi<Profile>(`/users/${username}/profile`);
  const [tab, setTab] = useState<Tab>("posts");
  // Saved: everything, or one collection.
  const [folder, setFolder] = useState<string | null>(null);
  const folders = useApi<{ items: Collection[] }>(
    profile?.isSelf && tab === "saved" ? "/users/@me/collections" : null,
  );
  const path =
    tab === "saved"
      ? folder
        ? `/users/@me/collections/${folder}/posts`
        : "/users/@me/saved"
      : tab === "archive"
        ? "/users/@me/archive"
        : tab === "tagged"
          ? `/users/${username}/tagged`
          : `/users/${username}/posts${tab === "clips" ? "?kind=clip" : ""}`;
  const list = usePosts(profile ? path : null);
  // Your archive holds your Stories from every day (open one to watch or delete it) and the posts
  // you archived. Stories first, as people look there for a Story they want gone.
  const [archiveKind, setArchiveKind] = useState<"stories" | "posts">("stories");
  const storiesShown = Boolean(profile?.isSelf) && tab === "archive" && archiveKind === "stories";
  const myStories = useApi<{ items: Story[] }>(storiesShown ? "/stories/archive" : null);
  const reloadStories = myStories.reload;
  // Their Stories right now, for the ring on their picture.
  const rings = useStories();
  const ring = rings?.find((r) => r.author.username === username);
  const sheet = useSheet();
  const safety = useSafety();
  // Fresh each time you come back to it, and live while it's open: follower counts change as
  // people follow and unfollow.
  useFocusEffect(
    useCallback(() => {
      reload();
      reloadNotes();
      // Back from watching one: a Story you deleted there is gone from the grid.
      if (storiesShown) reloadStories();
    }, [reload, reloadNotes, reloadStories, storiesShown]),
  );
  useLiveEvent("PROFILE_COUNTS", (d) => {
    if (!profile || d.userId !== profile.user.id) return;
    setData({
      ...profile,
      counts: { ...profile.counts, followers: d.followers, following: d.following },
    });
  });

  if (error && !profile)
    return (
      <View style={{ paddingTop: headHeight }}>
        <Problem message={error} onRetry={reload} />
      </View>
    );
  if (!profile)
    return (
      <View style={{ paddingTop: headHeight }}>
        <Loading shape="profile" />
      </View>
    );

  async function follow(next: "follow" | "unfollow") {
    if (!profile) return;
    const was = profile;
    try {
      const res = await api<{ follow: FollowState }>(`/users/${username}/follow`, {
        method: next === "follow" ? "PUT" : "DELETE",
      });
      const followers =
        profile.counts.followers +
        (res.follow === "following" && profile.follow !== "following" ? 1 : 0) -
        (res.follow !== "following" && profile.follow === "following" ? 1 : 0);
      setData({
        ...profile,
        follow: res.follow,
        counts: { ...profile.counts, followers },
        canSeeAll: profile.isSelf || !profile.isPrivate || res.follow === "following",
      });
      list.refresh();
    } catch (err) {
      setData(was);
      alert("That didn't work", err instanceof ApiError ? err.message : "Try again.");
    }
  }

  async function message() {
    if (!profile) return;
    try {
      const dm = await openDmWith(profile.user.id);
      // An encrypted chat says so in its header, so it's opened as the DM it is.
      router.push({
        pathname: "/chat/[id]",
        params: dm.secure ? dmParams(dm, profile.user.displayName) : { id: dm.id },
      });
    } catch (err) {
      alert("Can't message them", err instanceof ApiError ? err.message : "Try again.");
    }
  }

  /** Someone else's profile menu: report, block, or stop them following you. */
  function more() {
    if (!profile) return;
    const them = profile.user;
    const summary = {
      id: them.id,
      username: them.username,
      displayName: them.displayName,
      avatarUrl: them.avatarUrl,
      accentColor: them.accentColor,
    };
    const mute = async (m: { posts: boolean; stories: boolean }) => {
      try {
        await api(`/users/${them.username}/mute`, { method: "PUT", body: m });
        reload();
        postsChanged();
      } catch (err) {
        alert("Not changed", err instanceof ApiError ? err.message : "Try again.");
      }
    };
    sheet({
      title: them.displayName,
      actions: [
        {
          label: profile.closeFriend ? "Remove from Close Friends" : "Add to Close Friends",
          icon: profile.closeFriend ? ("StarFill" as const) : ("Star" as const),
          onPress: async () => {
            try {
              await api(`/users/@me/close-friends/${them.username}`, {
                method: profile.closeFriend ? "DELETE" : "PUT",
              });
              reload();
            } catch (err) {
              alert("Not changed", err instanceof ApiError ? err.message : "Try again.");
            }
          },
        },
        {
          label: profile.muted.posts ? "Unmute posts" : "Mute posts",
          icon: "SpeakerSimpleSlash" as const,
          onPress: () => void mute({ posts: !profile.muted.posts, stories: profile.muted.stories }),
        },
        {
          label: profile.muted.stories ? "Unmute Stories" : "Mute Stories",
          icon: "SpeakerSimpleSlash" as const,
          onPress: () => void mute({ posts: profile.muted.posts, stories: !profile.muted.stories }),
        },
        ...(profile.followsYou
          ? [
              {
                label: "Remove follower",
                icon: "UserMinus" as const,
                onPress: () =>
                  sheet({
                    title: `Remove ${them.displayName} as a follower?`,
                    line: profile.isPrivate
                      ? "They'll stop seeing your followers-only posts, and would have to ask again. They aren't told."
                      : "They'll stop seeing your posts on their Home. They aren't told.",
                    actions: [
                      {
                        label: "Remove",
                        danger: true,
                        onPress: async () => {
                          try {
                            await api(`/users/@me/followers/${them.username}`, {
                              method: "DELETE",
                            });
                            reload();
                          } catch (err) {
                            sheet({
                              title: "Not removed",
                              line: err instanceof ApiError ? err.message : "Try again.",
                              actions: [],
                            });
                          }
                        },
                      },
                    ],
                  }),
              },
            ]
          : []),
        {
          label: "Report account",
          icon: "Flag",
          danger: true,
          onPress: () => safety.report("user", them.id, summary),
        },
        {
          label: `Block @${them.username}`,
          icon: "Prohibit",
          danger: true,
          onPress: () =>
            safety.block(summary, () =>
              router.canGoBack() ? router.back() : router.replace("/home"),
            ),
        },
      ],
    });
  }

  const note =
    (profile.isSelf
      ? notes.data?.mine
      : notes.data?.items.find((n) => n.author.id === profile.user.id)) ?? null;
  /** Someone's thought in full, and its song if it has one. */
  function openNote(n: Note) {
    void playNote(n);
    sheet({
      title: `${n.author.displayName}'s thought`,
      line: [n.text, n.sound ? `${n.sound.title} · ${n.sound.artist}` : ""]
        .filter(Boolean)
        .join("\n"),
      actions: [{ label: "Reply", icon: "ChatCircle", onPress: message }],
    });
  }
  const scrolls = {
    onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) =>
      onSolid(e.nativeEvent.contentOffset.y > BANNER - 40),
    scrollEventThrottle: 32,
    progressViewOffset: headHeight,
  };

  const tabs: Tab[] = profile.isSelf
    ? ["posts", "clips", "tagged", "saved", "archive"]
    : ["posts", "clips", "tagged"];

  const header = (
    <View>
      <Banner profile={profile} headHeight={headHeight} />
      <View style={s.body}>
        <View style={s.picRow}>
          <Pressable
            onPress={
              ring
                ? () => router.push({ pathname: "/stories", params: { start: ring.author.id } })
                : undefined
            }
            disabled={!ring}
            accessibilityRole={ring ? "button" : undefined}
            accessibilityLabel={ring ? `${profile.user.displayName}'s Story` : undefined}
            style={s.pic}
          >
            {ring ? (
              <LinearGradient
                colors={
                  ring.unseen
                    ? [theme.colors.lights[0] ?? theme.colors.accent, theme.colors.accent]
                    : [theme.colors.borderStrong, theme.colors.borderStrong]
                }
                start={{ x: 0, y: 1 }}
                end={{ x: 1, y: 0 }}
                style={s.storyRing}
              >
                <View style={s.storyGap}>
                  <Avatar user={profile.user} size={80} />
                </View>
              </LinearGradient>
            ) : (
              <Avatar user={profile.user} size={88} />
            )}
          </Pressable>
          {note || profile.isSelf ? (
            <Pressable
              onPress={() => (profile.isSelf ? router.push("/note") : note && openNote(note))}
              accessibilityRole="button"
              accessibilityLabel={
                profile.isSelf
                  ? note
                    ? `Your thought: ${note.text}. Change it`
                    : "Add a thought"
                  : `${profile.user.displayName}'s thought: ${note?.text}`
              }
              hitSlop={8}
              style={({ pressed }) => [s.thought, pressed && s.thoughtPressed]}
            >
              <Bubble note={note} empty="Add a thought" wide />
              <View style={[s.dot, note?.audience === "close_friends" && s.dotClose]} />
              <View style={[s.dotSmall, note?.audience === "close_friends" && s.dotClose]} />
            </Pressable>
          ) : null}
          <View style={s.who}>
            <View style={s.nameRow}>
              <Text style={s.name} accessibilityRole="header" numberOfLines={2}>
                {profile.user.displayName}
              </Text>
              <Verified kind={profile.user.verified} size={20} />
            </View>
            <Text style={s.handle} numberOfLines={1}>
              @{profile.user.username}
              {profile.user.pronouns ? ` · ${profile.user.pronouns}` : ""}
            </Text>
          </View>
        </View>
        {/* The counts, said quietly in one line (the way profiles do it now). */}
        <View style={s.stats}>
          <Count n={profile.counts.posts} label={profile.counts.posts === 1 ? "post" : "posts"} />
          <Count
            n={profile.counts.followers}
            label={profile.counts.followers === 1 ? "follower" : "followers"}
            onPress={
              profile.canSeeAll
                ? () =>
                    router.push({
                      pathname: "/people/[username]",
                      params: { username, side: "followers" },
                    })
                : undefined
            }
          />
          <Count
            n={profile.counts.following}
            label="following"
            onPress={
              profile.canSeeAll
                ? () =>
                    router.push({
                      pathname: "/people/[username]",
                      params: { username, side: "following" },
                    })
                : undefined
            }
          />
          {profile.followsYou && !profile.isSelf ? (
            <View style={s.followsYou}>
              <Text style={s.followsYouText}>Follows you</Text>
            </View>
          ) : null}
        </View>
        {profile.followedBy.count > 0 ? (
          <View style={s.mutuals}>
            <View style={s.faces}>
              {profile.followedBy.users.map((f, i) => (
                <View key={f.id} style={[s.face, i > 0 && { marginLeft: -8 }]}>
                  <Avatar user={f} size={22} />
                </View>
              ))}
            </View>
            <Text style={s.mutualsText} numberOfLines={2}>
              Followed by{" "}
              <Text style={s.mutualsName}>
                {profile.followedBy.users.map((f) => f.username).join(", ")}
              </Text>
              {profile.followedBy.count > profile.followedBy.users.length
                ? ` and ${compact(profile.followedBy.count - profile.followedBy.users.length)} more`
                : ""}
            </Text>
          </View>
        ) : null}
        {profile.accountKind === "business" && profile.category ? (
          <View style={s.category}>
            <Icon name="Briefcase" size={14} color={t.colors.textSoft} />
            <Text style={s.categoryText}>{profile.category}</Text>
          </View>
        ) : null}
        {profile.user.bio ? (
          <Text style={s.bio}>
            <MentionText text={profile.user.bio} />
          </Text>
        ) : null}
        {profile.websiteUrl && /^https?:\/\//i.test(profile.websiteUrl) ? (
          <Pressable
            accessibilityRole="link"
            onPress={() => Linking.openURL(profile.websiteUrl as string)}
            style={s.site}
          >
            <Icon name="Link" size={15} color={t.colors.text} />
            <Text style={s.siteText} numberOfLines={1}>
              {profile.websiteUrl.replace(/^https?:\/\//, "")}
            </Text>
          </Pressable>
        ) : null}

        <Pressable
          accessibilityRole="link"
          accessibilityLabel={
            profile.isSelf ? "Your music" : `Music by ${profile.user.displayName}`
          }
          onPress={() =>
            router.push({
              pathname: "/music/by/[username]",
              params: { username: profile.user.username },
            })
          }
          style={s.site}
        >
          <Icon name="MusicNotesFill" size={15} color={t.colors.text} />
          <Text style={s.siteText} numberOfLines={1}>
            {profile.isSelf ? "Your music" : "Music"}
          </Text>
        </Pressable>

        <View style={s.actions}>
          {profile.isSelf ? (
            <>
              <Pill
                size="md"
                kind="ghost"
                label="Edit profile"
                onPress={() => router.push("/edit-profile")}
                style={s.grow}
              />
              <Pill
                size="md"
                kind="ghost"
                label="Share profile"
                onPress={() => Share.share({ message: `@${profile.user.username} on Realm` })}
                style={s.grow}
              />
              <Pressable
                onPress={() => router.push("/explore")}
                accessibilityRole="button"
                accessibilityLabel="Find people to follow"
                style={({ pressed }) => [
                  s.more,
                  pressed && { backgroundColor: t.colors.surfaceRaised },
                ]}
              >
                <Icon name="UserPlus" size={20} color={t.colors.text} />
              </Pressable>
            </>
          ) : (
            <>
              {profile.follow === "none" ? (
                <Pill
                  size="md"
                  label={profile.followsYou ? "Follow back" : "Follow"}
                  onPress={() => follow("follow")}
                  style={s.grow}
                />
              ) : (
                <Pill
                  size="md"
                  kind="ghost"
                  label={profile.follow === "requested" ? "Requested" : "Following"}
                  onPress={() =>
                    alert(
                      profile.follow === "requested"
                        ? "Cancel your request?"
                        : `Unfollow ${profile.user.displayName}?`,
                      profile.isPrivate && profile.follow === "following"
                        ? "Their account is private, so you'd have to ask again to see their posts."
                        : undefined,
                      [
                        { text: "Keep", style: "cancel" },
                        {
                          text: profile.follow === "requested" ? "Cancel request" : "Unfollow",
                          style: "destructive",
                          onPress: () => follow("unfollow"),
                        },
                      ],
                    )
                  }
                  style={s.grow}
                />
              )}
              <Pill size="md" kind="ghost" label="Message" onPress={message} style={s.grow} />
              <Pressable
                onPress={more}
                accessibilityRole="button"
                accessibilityLabel={`More about ${profile.user.displayName}`}
                style={({ pressed }) => [
                  s.more,
                  pressed && { backgroundColor: t.colors.surfaceRaised },
                ]}
              >
                <Icon name="DotsThreeBold" size={20} color={t.colors.text} />
              </Pressable>
            </>
          )}
        </View>

        {!profile.canSeeAll ? (
          <View style={s.private}>
            <Icon name="Lock" size={22} color={t.colors.text} />
            <View style={s.grow}>
              <Text style={s.privateTitle}>This account is private</Text>
              <Text style={s.privateLine}>
                Follow to see their posts. Anything they've made public still shows below.
              </Text>
            </View>
          </View>
        ) : null}
      </View>

      {profile.canSeeAll || profile.isSelf ? (
        <Highlights username={profile.user.username} mine={profile.isSelf} />
      ) : null}
      <View style={s.tabs} accessibilityRole="tablist">
        {tabs.map((t) => (
          <Pressable
            key={t}
            onPress={() => {
              setTab(t);
              setFolder(null);
            }}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === t }}
            style={[s.tab, tab === t && s.tabOn]}
          >
            <Icon
              name={
                t === "posts"
                  ? tab === t
                    ? "GridFourFill"
                    : "GridFour"
                  : t === "clips"
                    ? "PlayFill"
                    : t === "tagged"
                      ? "UserSquare"
                      : t === "archive"
                        ? "Archive"
                        : tab === t
                          ? "BookmarkSimpleFill"
                          : "BookmarkSimple"
              }
              size={24}
              color={tab === t ? theme.colors.text : theme.colors.textSoft}
              label={TAB_LABEL[t]}
            />
          </Pressable>
        ))}
      </View>
      {tab === "saved" && (folders.data?.items.length ?? 0) > 0 ? (
        <HScroll showsHorizontalScrollIndicator={false} contentContainerStyle={s.folders}>
          {[{ id: null as string | null, name: "All saved" }, ...(folders.data?.items ?? [])].map(
            (c) => {
              const on = folder === c.id;
              return (
                <Pressable
                  key={c.id ?? "all"}
                  onPress={() => setFolder(c.id)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  style={[s.folder, on && { backgroundColor: theme.colors.text }]}
                >
                  <Text style={[s.folderText, on && { color: theme.colors.bg }]}>{c.name}</Text>
                </Pressable>
              );
            },
          )}
        </HScroll>
      ) : null}
      {tab === "archive" && profile.isSelf ? (
        <View style={s.folders} accessibilityRole="tablist">
          {(
            [
              ["stories", "Stories"],
              ["posts", "Posts"],
            ] as const
          ).map(([kind, label]) => {
            const on = archiveKind === kind;
            return (
              <Pressable
                key={kind}
                onPress={() => setArchiveKind(kind)}
                accessibilityRole="tab"
                accessibilityState={{ selected: on }}
                style={[s.folder, on && { backgroundColor: theme.colors.text }]}
              >
                <Text style={[s.folderText, on && { color: theme.colors.bg }]}>{label}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );

  if (storiesShown) {
    return (
      <FlashList
        {...scrolls}
        data={myStories.data?.items ?? []}
        numColumns={3}
        keyExtractor={(st) => st.id}
        renderItem={({ item }) => <StoryTile story={item} />}
        ListHeaderComponent={header}
        ListEmptyComponent={
          myStories.loading || (!myStories.data && !myStories.error) ? (
            <Loading shape="grid" count={9} />
          ) : myStories.error ? (
            <Problem message={myStories.error} onRetry={myStories.reload} />
          ) : (
            <Empty
              title="No Stories yet"
              line="Your Stories stay here after their day is over. Only you can see them. Open one to delete it."
            />
          )
        }
        refreshing={false}
        onRefresh={() => {
          reload();
          myStories.reload();
        }}
      />
    );
  }

  return (
    <FlashList
      {...scrolls}
      data={list.items}
      numColumns={3}
      keyExtractor={(p) => p.id}
      renderItem={({ item }) => <Tile post={item} />}
      ListHeaderComponent={header}
      ListEmptyComponent={
        list.loading ? (
          <Loading shape="grid" count={9} />
        ) : (
          <Empty
            title={
              tab === "saved"
                ? folder
                  ? "This collection is empty"
                  : "Nothing saved yet"
                : tab === "archive"
                  ? "Nothing archived"
                  : tab === "tagged"
                    ? "No tagged posts"
                    : tab === "clips"
                      ? "No Clips yet"
                      : "No posts yet"
            }
            line={
              tab === "saved"
                ? "Tap the bookmark on a post to keep it here. Sort them into collections from a post's menu."
                : tab === "archive"
                  ? "Archive a post from its menu to take it off your profile without deleting it."
                  : tab === "tagged"
                    ? "Posts people tag them in show up here."
                    : profile.isSelf
                      ? "Share your first one with the + on Home."
                      : undefined
            }
          />
        )
      }
      onEndReached={list.more}
      refreshing={list.refreshing && !list.loading}
      onRefresh={() => {
        reload();
        list.refresh();
      }}
    />
  );
}

function Banner({ profile, headHeight }: { profile: Profile; headHeight: number }) {
  const { t } = useTheme();
  const s = useStyles(make);
  const fill = fillFor(profile.user.id, t);
  return (
    <View style={[s.banner, { height: BANNER + headHeight }]}>
      {profile.user.bannerUrl ? (
        <Image
          transition={150}
          source={mediaSource(profile.user.bannerUrl)}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
        />
      ) : profile.user.avatarUrl ? (
        // No banner: their picture, blurred into light (Look B: photos light the room).
        <Image
          transition={150}
          source={mediaSource(profile.user.avatarUrl)}
          style={[StyleSheet.absoluteFill, s.bannerLight]}
          contentFit="cover"
          blurRadius={60}
        />
      ) : (
        <LinearGradient
          colors={[`${fill}b3`, `${fill}38`, t.colors.bg]}
          locations={[0, 0.55, 1]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={StyleSheet.absoluteFill}
        />
      )}
      <LinearGradient
        // The page's own colour at both ends: the bar's words stay readable over any picture,
        // and the banner melts into the page instead of stopping at a line.
        colors={[`${t.colors.bg}b8`, `${t.colors.bg}26`, `${t.colors.bg}00`, t.colors.bg]}
        locations={[0, 0.35, 0.6, 1]}
        style={StyleSheet.absoluteFill}
      />
    </View>
  );
}

function Count({ n, label, onPress }: { n: number; label: string; onPress?: () => void }) {
  const s = useStyles(make);
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? "link" : "text"}
      accessibilityLabel={`${n} ${label}`}
      style={s.count}
    >
      <Text style={s.countLabel}>
        <Text style={s.countN}>{compact(n)}</Text> {label}
      </Text>
    </Pressable>
  );
}

/** A square in the grid: the first photo, a Clip's play mark, or a text post's opening words. */
function Tile({ post }: { post: Post }) {
  const s = useStyles(make);
  const { t } = useTheme();
  const router = useRouter();
  const width = useContentWidth(935);
  const size = (width - 4) / 3;
  const first = post.media[0];
  // A post can start with a video: the tile shows its first photo, or a dark tile if it has none.
  const cover = post.kind === "image" ? firstPhoto(post.media) : undefined;
  return (
    <Pressable
      onPress={() => router.push({ pathname: "/post/[id]", params: { id: post.id } })}
      accessibilityRole="link"
      accessibilityLabel={
        post.capsule?.sealed && !post.caption && !first
          ? `Time capsule, opens in ${untilOpen(post.capsule.opensAt).n} ${untilOpen(post.capsule.opensAt).unit}`
          : post.kind === "clip"
            ? "Clip"
            : post.kind === "text"
              ? (post.caption ?? "Post")
              : "Photo"
      }
      style={[s.tile, { width: size, height: size * 1.25 }]}
    >
      {post.capsule?.sealed && !post.caption && !first ? (
        // Someone else's sealed time capsule: only the countdown.
        <View style={s.tileCapsule}>
          <Icon name="HourglassMedium" size={22} color={t.colors.accent} />
          <Text style={s.tileCapsuleN}>{untilOpen(post.capsule.opensAt).n}</Text>
          <Text style={s.tileCapsuleUnit}>{untilOpen(post.capsule.opensAt).unit}</Text>
        </View>
      ) : post.kind === "image" && cover ? (
        <Image
          transition={150}
          source={mediaSource(cover.url)}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          recyclingKey={cover.id}
        />
      ) : post.kind === "text" ? (
        <Text style={s.tileText} numberOfLines={6}>
          {post.caption}
        </Text>
      ) : null}
      {post.capsule?.sealed && (post.caption || first) ? (
        // Your own sealed capsule: what's inside, marked as sealed.
        <View style={[s.tileMark, s.tileSealed]}>
          <Icon name="HourglassMedium" size={14} color="#ffffff" />
        </View>
      ) : null}
      {post.pinned ? (
        <View style={[s.tileMark, s.tilePin]}>
          <Icon name="PushPin" size={14} color="#ffffff" />
        </View>
      ) : null}
      {post.kind === "clip" || (post.media.length === 1 && first?.kind === "video") ? (
        <View style={s.tileMark}>
          <Icon name="PlayFill" size={16} color="#ffffff" />
        </View>
      ) : post.media.length > 1 ? (
        <View style={s.tileMark}>
          <Icon name="GridFourFill" size={14} color="#ffffff" />
        </View>
      ) : null}
    </Pressable>
  );
}

/** One of your Stories in your archive: its day, and "Up now" while it's still showing. */
function StoryTile({ story }: { story: Story }) {
  const s = useStyles(make);
  const { t, accent } = useTheme();
  const router = useRouter();
  const width = useContentWidth(935);
  const size = (width - 4) / 3;
  const made = new Date(story.createdAt);
  const live = new Date(story.expiresAt).getTime() > Date.now();
  const month = made.toLocaleDateString(undefined, { month: "short" });
  return (
    <Pressable
      onPress={() =>
        router.push({ pathname: "/stories", params: { archive: "1", story: story.id } })
      }
      accessibilityRole="button"
      accessibilityLabel={`Your Story from ${made.toLocaleDateString(undefined, { day: "numeric", month: "long" })}${live ? ", still showing" : ""}. Open it to watch or delete it`}
      style={[s.tile, { width: size, height: size * 1.25 }]}
    >
      {story.media.kind === "image" ? (
        <Image
          transition={150}
          source={mediaSource(story.media.url)}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          recyclingKey={story.media.id}
        />
      ) : (
        <View style={s.storyVideo}>
          <Icon name="PlayFill" size={22} color={t.colors.textSoft} />
        </View>
      )}
      <View style={s.storyDate}>
        <Text style={s.storyDay}>{made.getDate()}</Text>
        <Text style={s.storyMonth}>{month}</Text>
      </View>
      {live ? (
        <View style={[s.storyLive, { backgroundColor: accent }]}>
          <Text style={[s.storyLiveText, { color: t.colors.onAccent }]}>Up now</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

const make = (t: NativeTheme) =>
  StyleSheet.create({
    storyVideo: {
      ...StyleSheet.absoluteFill,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: t.colors.surfaceRaised,
    },
    storyDate: {
      position: "absolute",
      top: 6,
      left: 6,
      minWidth: 34,
      paddingVertical: 3,
      paddingHorizontal: 5,
      borderRadius: 8,
      alignItems: "center",
      backgroundColor: "rgba(9,9,12,0.62)",
    },
    storyDay: { fontFamily: t.fonts.displayBold, fontSize: 15, lineHeight: 18, color: "#ffffff" },
    storyMonth: {
      fontFamily: t.fonts.bold,
      fontSize: 10.5,
      lineHeight: 13,
      color: "rgba(255,255,255,0.85)",
    },
    storyLive: {
      position: "absolute",
      left: 6,
      bottom: 6,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 999,
    },
    storyLiveText: { fontFamily: t.fonts.bold, fontSize: 11 * t.textScale },
    nameRow: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
    all: { flex: 1 },
    over: { position: "absolute", top: 0, left: 0, right: 0 },
    overSolid: { ...StyleSheet.absoluteFill, backgroundColor: t.colors.bg },
    banner: { overflow: "hidden" },
    thought: { position: "absolute", left: 66, bottom: 78, zIndex: 3, alignItems: "flex-start" },
    thoughtPressed: { transform: [{ scale: 0.97 }] },
    dot: {
      width: 9,
      height: 9,
      borderRadius: 5,
      marginTop: -3,
      marginLeft: 8,
      backgroundColor: t.colors.surfaceRaised,
    },
    dotSmall: {
      width: 5,
      height: 5,
      borderRadius: 3,
      marginTop: 1,
      marginLeft: 4,
      backgroundColor: t.colors.surfaceRaised,
    },
    dotClose: { backgroundColor: CLOSE_BG },
    body: { paddingHorizontal: 16, marginTop: -40 },
    picRow: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
    pic: { borderRadius: 48, borderWidth: 4, borderColor: t.colors.bg },
    storyRing: { width: 88, height: 88, borderRadius: 44, padding: 3 },
    storyGap: {
      flex: 1,
      borderRadius: 42,
      backgroundColor: t.colors.bg,
      alignItems: "center",
      justifyContent: "center",
    },
    who: { flex: 1, minWidth: 0, paddingLeft: 6 },
    bannerLight: { opacity: 0.75, transform: [{ scale: 1.3 }] },
    stats: {
      flexDirection: "row",
      alignItems: "center",
      flexWrap: "wrap",
      columnGap: 18,
      marginTop: 10,
    },
    followsYou: {
      paddingHorizontal: 9,
      paddingVertical: 3,
      borderRadius: 999,
      backgroundColor: t.colors.surfaceRaised,
    },
    mutuals: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 8 },
    faces: { flexDirection: "row" },
    face: { borderRadius: 13, borderWidth: 2, borderColor: t.colors.bg },
    mutualsText: {
      flex: 1,
      fontFamily: t.fonts.body,
      fontSize: 13.5 * t.textScale,
      color: t.colors.textSoft,
    },
    mutualsName: { fontFamily: t.fonts.bold, color: t.colors.text },
    tilePin: { left: 6, right: undefined },
    followsYouText: { fontFamily: t.fonts.bold, fontSize: 12 * t.textScale, color: t.colors.text },
    name: {
      fontFamily: t.fonts.displayBold,
      fontSize: 24 * t.textScale,
      color: t.colors.text,
      letterSpacing: -0.5,
    },
    handle: {
      fontFamily: t.fonts.body,
      fontSize: 15 * t.textScale,
      color: t.colors.textSoft,
      marginTop: 2,
    },
    category: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      alignSelf: "flex-start",
      marginTop: 8,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 999,
      backgroundColor: "rgba(11,11,14,0.65)",
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: "rgba(255,255,255,0.14)",
    },
    categoryText: {
      fontFamily: t.fonts.bold,
      fontSize: 13 * t.textScale,
      color: t.colors.textSoft,
    },
    bio: {
      fontFamily: t.fonts.body,
      fontSize: 15.5 * t.textScale,
      lineHeight: 23 * t.textScale,
      color: t.colors.text,
      marginTop: 10,
    },
    site: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 40 },
    siteText: {
      fontFamily: t.fonts.bold,
      fontSize: 15 * t.textScale,
      color: t.colors.text,
      textDecorationLine: "underline",
    },
    counts: { flexDirection: "row", gap: 24, marginTop: 12 },
    count: { minHeight: 36, justifyContent: "center" },
    countN: { fontFamily: t.fonts.bold, color: t.colors.text },
    countLabel: {
      fontFamily: t.fonts.body,
      fontSize: 15 * t.textScale,
      color: t.colors.textSoft,
    },
    actions: { flexDirection: "row", gap: 8, marginTop: 10 },
    more: {
      width: 44,
      height: 44,
      borderRadius: 22,
      borderWidth: 1.5,
      borderColor: t.colors.borderStrong,
      alignItems: "center",
      justifyContent: "center",
    },
    grow: { flex: 1 },
    private: {
      flexDirection: "row",
      gap: 12,
      alignItems: "flex-start",
      marginTop: 18,
      paddingVertical: 14,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: t.colors.border,
    },
    privateTitle: { fontFamily: t.fonts.bold, fontSize: 16 * t.textScale, color: t.colors.text },
    privateLine: {
      fontFamily: t.fonts.body,
      fontSize: 14.5 * t.textScale,
      lineHeight: 21 * t.textScale,
      color: t.colors.textSoft,
      marginTop: 2,
    },
    folders: { gap: 8, paddingHorizontal: 12, paddingVertical: 10 },
    folder: {
      height: 34,
      paddingHorizontal: 14,
      borderRadius: 17,
      justifyContent: "center",
      backgroundColor: t.colors.surfaceRaised,
    },
    folderText: { fontFamily: t.fonts.bold, fontSize: 14 * t.textScale, color: t.colors.text },
    tabs: {
      flexDirection: "row",
      marginTop: 14,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: t.colors.border,
    },
    tab: {
      flex: 1,
      flexDirection: "row",
      gap: 6,
      alignItems: "center",
      justifyContent: "center",
      minHeight: 48,
    },
    tabOn: { borderBottomWidth: 2, borderBottomColor: t.colors.text },
    tabText: { fontFamily: t.fonts.bold, fontSize: 14 * t.textScale, color: t.colors.textSoft },
    tabTextOn: { color: t.colors.text },
    tile: {
      margin: 0.66,
      backgroundColor: t.colors.surfaceSunken,
      overflow: "hidden",
      justifyContent: "center",
    },
    tileText: {
      fontFamily: t.fonts.body,
      fontSize: 13 * t.textScale,
      lineHeight: 18 * t.textScale,
      color: t.colors.text,
      padding: 10,
    },
    tileMark: { position: "absolute", top: 6, right: 6 },
    tileSealed: { top: undefined, bottom: 6 },
    tileCapsule: {
      position: "absolute",
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      alignItems: "center",
      justifyContent: "center",
      gap: 2,
      backgroundColor: t.colors.surfaceSunken,
    },
    tileCapsuleN: {
      marginTop: 6,
      fontFamily: t.fonts.displayBold,
      fontSize: 30,
      lineHeight: 34,
      color: t.colors.text,
    },
    tileCapsuleUnit: {
      fontFamily: t.fonts.bold,
      fontSize: 12.5 * t.textScale,
      color: t.colors.textSoft,
    },
  });
