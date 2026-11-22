import type { Post } from "@realm/contracts";
import * as Haptics from "expo-haptics";
import { useFocusEffect, useRouter } from "expo-router";
import { useVideoPlayer, VideoView } from "expo-video";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  type LayoutChangeEvent,
  Pressable,
  Share,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type ViewToken,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { usePosts } from "@/data";
import { Icon } from "@/icon";
import { SoundChip } from "@/music/chip";
import { playUse, stopSound } from "@/music/player";
import { api, mediaSource } from "@/server";
import { Avatar } from "@/social/avatar";
import { Empty, Loading } from "@/social/screen";
import { compact } from "@/social/time";
import { type NativeTheme, useStyles, useTheme } from "@/theme";
import { Pill } from "@/ui";

/**
 * Clips: short videos, one screen each. Swipe up for the next; tap to turn the sound on or off.
 * Only the Clip on screen plays, and nothing plays when you leave the tab.
 */
export default function Clips() {
  const s = useStyles(make);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const feed = usePosts("/clips");
  const [focused, setFocused] = useState(true);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  const [height, setHeight] = useState(0);
  const [active, setActive] = useState(0);
  const [muted, setMuted] = useState(false);
  const onViewable = useRef(({ viewableItems }: { viewableItems: ViewToken[] }) => {
    const first = viewableItems[0];
    if (first?.index != null) setActive(first.index);
  }).current;

  return (
    <View
      style={s.screen}
      onLayout={(e: LayoutChangeEvent) => setHeight(e.nativeEvent.layout.height)}
    >
      {feed.loading || !height ? (
        <Loading />
      ) : feed.items.length === 0 ? (
        <View style={[s.fill, { paddingTop: insets.top + 40 }]}>
          <Empty
            title="No Clips yet"
            line="Short videos from people you follow and public ones show up here."
          >
            <Pill
              label="Post a Clip"
              onPress={() => router.push({ pathname: "/create", params: { mode: "clip" } })}
            />
          </Empty>
        </View>
      ) : (
        <FlatList
          data={feed.items}
          keyExtractor={(p) => p.id}
          pagingEnabled
          showsVerticalScrollIndicator={false}
          getItemLayout={(_, i) => ({ length: height, offset: height * i, index: i })}
          onViewableItemsChanged={onViewable}
          viewabilityConfig={{ itemVisiblePercentThreshold: 80 }}
          onEndReached={feed.more}
          windowSize={3}
          renderItem={({ item, index }) => (
            <Clip
              post={item}
              height={height}
              playing={focused && index === active}
              muted={muted}
              onToggleSound={() => setMuted((m) => !m)}
              onChange={feed.update}
            />
          )}
        />
      )}
      <View style={[s.top, { paddingTop: insets.top + 4 }]} pointerEvents="box-none">
        <Text style={s.title} accessibilityRole="header">
          Clips
        </Text>
        <Pressable
          onPress={() => router.push({ pathname: "/create", params: { mode: "clip" } })}
          accessibilityRole="button"
          accessibilityLabel="Post a Clip"
          style={s.icon}
        >
          <Icon name="Camera" size={26} color="#ffffff" />
        </Pressable>
      </View>
    </View>
  );
}

function Clip({
  post,
  height,
  playing,
  muted,
  onToggleSound,
  onChange,
}: {
  post: Post;
  height: number;
  playing: boolean;
  muted: boolean;
  onToggleSound: () => void;
  onChange: (p: Post) => void;
}) {
  const s = useStyles(make);
  const likeColour = useTheme().t.colors.like;
  const router = useRouter();
  const video = post.media[0];
  const player = useVideoPlayer(video ? mediaSource(video.url) : null, (p) => {
    p.loop = true;
  });
  const view = useRef<VideoView>(null);
  const { width } = useWindowDimensions();
  // Width ÷ height of the video, as recorded at upload (after the phone's rotation note; the
  // player's own track size on Android ignores that note, so upright phone videos would look
  // sideways). Sideways (landscape) videos are shown whole, with bars, instead of being cut down
  // to fill the tall screen, and get a button to watch them full screen.
  const aspect = video?.width && video.height ? video.width / video.height : null;
  const wide = aspect !== null && aspect > 0.8;
  const shownHeight = wide && aspect ? Math.min(height, width / aspect) : height;
  const sound = post.sound;
  // With music on it, the music plays (its chosen part, looping) and the video's own sound is off.
  useEffect(() => {
    player.muted = muted || Boolean(sound);
  }, [muted, player, sound]);
  useEffect(() => {
    if (playing) player.play();
    else player.pause();
  }, [playing, player]);
  // Loading and failing are said on screen: a black screen alone looks broken.
  const [state, setState] = useState<"loading" | "ready" | "failed">(
    player.status === "error" ? "failed" : player.status === "readyToPlay" ? "ready" : "loading",
  );
  useEffect(() => {
    const sub = player.addListener("statusChange", ({ status }) => {
      setState(status === "error" ? "failed" : status === "loading" ? "loading" : "ready");
    });
    return () => sub.remove();
  }, [player]);
  async function retry() {
    if (!video) return;
    setState("loading");
    try {
      await player.replaceAsync(mediaSource(video.url));
      if (playing) player.play();
    } catch {
      setState("failed");
    }
  }
  useEffect(() => {
    if (!sound) return;
    if (playing && !muted) {
      playUse(sound, `clip:${post.id}`);
      return () => stopSound();
    }
  }, [sound, playing, muted, post.id]);

  async function like() {
    const on = !post.liked;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    onChange({ ...post, liked: on, likeCount: Math.max(0, post.likeCount + (on ? 1 : -1)) });
    try {
      onChange(await api<Post>(`/posts/${post.id}/like`, { method: on ? "PUT" : "DELETE" }));
    } catch {
      onChange(post);
    }
  }

  return (
    <View style={[s.clip, { height }]}>
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={onToggleSound}
        accessibilityRole="button"
        accessibilityLabel={muted ? "Turn sound on" : "Turn sound off"}
      >
        <VideoView
          ref={view}
          player={player}
          style={StyleSheet.absoluteFill}
          contentFit={wide ? "contain" : "cover"}
          nativeControls={false}
          fullscreenOptions={{ enable: true, orientation: "landscape", autoExitOnRotate: true }}
          // Android: the player's own black cover lifts at the first frame. Without it, a video
          // that starts while the screen is still being laid out can stay black for good.
          useExoShutter
        />
      </Pressable>
      {state === "loading" && playing ? (
        <View style={s.status} pointerEvents="none">
          <ActivityIndicator color="#ffffff" />
        </View>
      ) : null}
      {state === "failed" ? (
        <View style={s.status}>
          <Text style={s.statusText}>This Clip didn't load.</Text>
          <Pressable onPress={retry} accessibilityRole="button" hitSlop={8} style={s.retry}>
            <Icon name="ArrowClockwise" size={16} color="#ffffff" />
            <Text style={s.fullText}>Try again</Text>
          </Pressable>
        </View>
      ) : null}
      {muted && state === "ready" ? (
        <View style={s.mute} pointerEvents="none">
          <Icon name="SpeakerSlashFill" size={18} color="#ffffff" />
        </View>
      ) : null}
      {wide ? (
        <Pressable
          onPress={() => view.current?.enterFullscreen().catch(() => {})}
          accessibilityRole="button"
          accessibilityLabel="Watch full screen"
          hitSlop={8}
          style={[s.full, { top: Math.min(height - 120, height / 2 + shownHeight / 2 + 14) }]}
        >
          <Icon name="ArrowsOut" size={16} color="#ffffff" />
          <Text style={s.fullText}>Full screen</Text>
        </Pressable>
      ) : null}

      <View style={s.side}>
        <Pressable
          onPress={() =>
            router.push({
              pathname: "/user/[username]",
              params: { username: post.author.username },
            })
          }
          accessibilityRole="link"
          accessibilityLabel={post.author.displayName}
        >
          <Avatar user={post.author} size={44} />
        </Pressable>
        <SideButton
          icon={post.liked ? "HeartFill" : "Heart"}
          color={post.liked ? likeColour : "#ffffff"}
          label={compact(post.likeCount)}
          a11y={post.liked ? "Unlike" : "Like"}
          onPress={like}
        />
        <SideButton
          icon="ChatCircle"
          label={compact(post.commentCount)}
          a11y="Comments"
          onPress={() => router.push({ pathname: "/post/[id]", params: { id: post.id } })}
        />
        <SideButton
          icon="PaperPlaneTilt"
          label="Share"
          a11y="Share"
          onPress={() =>
            Share.share({
              message: `${post.author.displayName} on Realm${post.caption ? `: ${post.caption}` : ""}`,
            })
          }
        />
      </View>

      <View style={s.info} pointerEvents="box-none">
        <Text style={s.author}>{post.author.displayName}</Text>
        {post.caption ? (
          <Text style={s.caption} numberOfLines={2}>
            {post.caption}
          </Text>
        ) : null}
        {sound ? (
          <View style={s.sound}>
            <SoundChip
              sound={sound}
              playKey={`clip:${post.id}`}
              over
              autoPlaying={playing && !muted}
            />
          </View>
        ) : null}
      </View>
    </View>
  );
}

function SideButton({
  icon,
  label,
  a11y,
  onPress,
  color = "#ffffff",
}: {
  icon: Parameters<typeof Icon>[0]["name"];
  label: string;
  a11y: string;
  onPress: () => void;
  color?: string;
}) {
  const s = useStyles(make);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      style={s.sideBtn}
    >
      <Icon name={icon} size={30} color={color} />
      <Text style={s.sideLabel}>{label}</Text>
    </Pressable>
  );
}

const shadow = {
  textShadowColor: "rgba(0,0,0,0.6)",
  textShadowOffset: { width: 0, height: 1 },
  textShadowRadius: 4,
};

const make = (t: NativeTheme) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: "#000000" },
    fill: { flex: 1, backgroundColor: t.colors.bg },
    top: {
      position: "absolute",
      top: 0,
      left: 0,
      right: 0,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      paddingHorizontal: 16,
    },
    title: {
      fontFamily: t.fonts.displayBold,
      fontSize: 24 * t.textScale,
      color: "#ffffff",
      ...shadow,
    },
    icon: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
    clip: { width: "100%", backgroundColor: "#000000" },
    mute: {
      position: "absolute",
      top: "50%",
      alignSelf: "center",
      padding: 12,
      borderRadius: 999,
      backgroundColor: "rgba(11,11,14,0.6)",
    },
    full: {
      position: "absolute",
      alignSelf: "center",
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      minHeight: 40,
      paddingHorizontal: 14,
      borderRadius: 999,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: "rgba(255,255,255,0.35)",
      backgroundColor: "rgba(11,11,14,0.55)",
    },
    fullText: { fontFamily: t.fonts.bold, fontSize: 13.5 * t.textScale, color: "#ffffff" },
    status: {
      position: "absolute",
      top: "44%",
      left: 24,
      right: 24,
      alignItems: "center",
      gap: 12,
    },
    statusText: {
      fontFamily: t.fonts.bold,
      fontSize: 15.5 * t.textScale,
      color: "#ffffff",
      ...shadow,
    },
    retry: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      minHeight: 44,
      paddingHorizontal: 16,
      borderRadius: 999,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: "rgba(255,255,255,0.35)",
      backgroundColor: "rgba(11,11,14,0.55)",
    },
    side: { position: "absolute", right: 8, bottom: 28, alignItems: "center", gap: 14 },
    sideBtn: { alignItems: "center", minWidth: 52, minHeight: 52, justifyContent: "center" },
    sideLabel: {
      fontFamily: t.fonts.bold,
      fontSize: 12.5 * t.textScale,
      color: "#ffffff",
      marginTop: 2,
      ...shadow,
    },
    info: { position: "absolute", left: 16, right: 84, bottom: 28 },
    sound: { marginTop: 10, alignItems: "flex-start" },
    author: { fontFamily: t.fonts.bold, fontSize: 16 * t.textScale, color: "#ffffff", ...shadow },
    caption: {
      fontFamily: t.fonts.body,
      fontSize: 15 * t.textScale,
      lineHeight: 21 * t.textScale,
      color: "#ffffff",
      marginTop: 4,
      ...shadow,
    },
  });
