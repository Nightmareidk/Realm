import { type Conversation, DISAPPEAR_AFTER, disappearLabel } from "@realm/contracts";
import * as Haptics from "expo-haptics";
import { type ReactElement, useCallback, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  interpolate,
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { alert } from "../alert";
import { Icon } from "../icon";
import { ApiError, api } from "../server";
import { useSheet } from "../sheet";
import { type NativeTheme, useStyles, useTheme } from "../theme";

/** How far the list comes up before letting go opens the timer. */
const OPENS_AT = 64;
const MAX_PULL = 104;

/** Whether the timer can be changed here: not while it's still a message request, either way. */
export const canDisappear = (conv: Conversation | null) =>
  conv !== null && !conv.request && !conv.awaiting;

/** Opens the timer: how long new messages last in this chat, for everyone in it. */
export function useDisappearing(
  conv: Conversation | null,
  onChange: (c: Conversation) => void,
): () => void {
  const sheet = useSheet();
  return useCallback(() => {
    if (!conv || !canDisappear(conv)) return;
    const set = async (disappearAfter: number | null) => {
      if (disappearAfter === conv.disappearAfter) return;
      try {
        onChange(
          await api<Conversation>(`/users/@me/channels/${conv.id}`, {
            method: "PATCH",
            body: { disappearAfter },
          }),
        );
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      } catch (err) {
        alert("Not changed", err instanceof ApiError ? err.message : "Try again.");
      }
    };
    const now = (seconds: number | null) => conv.disappearAfter === seconds;
    sheet({
      title: "Disappearing messages",
      line: "New messages go away by themselves, for everyone in this chat. The time starts when a message is sent. People can still take a screenshot, and a message somebody reports is kept until it's been looked at.",
      actions: [
        ...DISAPPEAR_AFTER.map((seconds) => ({
          label: `After ${disappearLabel(seconds)}${now(seconds) ? " (now)" : ""}`,
          icon: now(seconds) ? ("CheckBold" as const) : ("HourglassMedium" as const),
          onPress: () => void set(seconds),
        })),
        {
          label: now(null) ? "Off (now)" : "Turn off",
          icon: now(null) ? ("CheckBold" as const) : ("X" as const),
          onPress: () => void set(null),
        },
      ],
    });
  }, [conv, onChange, sheet]);
}

/** Under the chat's header while the timer is on, so nobody is surprised. Tap to change it. */
export function DisappearPill({ seconds, onPress }: { seconds: number; onPress: () => void }) {
  const { t } = useTheme();
  const s = useStyles(make);
  const label = `Messages disappear after ${disappearLabel(seconds)}`;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint="Changes the timer"
      hitSlop={8}
      style={({ pressed }) => [s.pill, pressed && s.pressed]}
    >
      <Icon name="HourglassMedium" size={13} color={t.colors.textSoft} />
      <Text style={s.pillText}>{label}</Text>
    </Pressable>
  );
}

/**
 * Swipe up past the newest message to set disappearing messages (as on Instagram). The list
 * follows your finger, held back a little more the further it goes; past the mark it taps back,
 * and letting go opens the timer. The same thing is in the chat's settings, for a keyboard, a
 * screen reader or the website.
 *
 * `atNewest` is whether the list is resting on its newest message; its `onScroll` keeps it right.
 */
export function SwipeUp({
  enabled,
  on,
  atNewest,
  onOpen,
  children,
}: {
  enabled: boolean;
  /** The timer is already on. */
  on: boolean;
  atNewest: SharedValue<boolean>;
  onOpen: () => void;
  children: ReactElement;
}) {
  const { t, accent, onAccent } = useTheme();
  const s = useStyles(make);
  const pull = useSharedValue(0);
  const tracking = useSharedValue(false);
  const from = useSharedValue(0);
  const armed = useSharedValue(false);
  const [ready, setReady] = useState(false);

  const arm = (now: boolean) => {
    setReady(now);
    if (now) Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
  };
  const pan = Gesture.Pan()
    .enabled(enabled && Platform.OS !== "web")
    .maxPointers(1)
    // Upwards only, and not a sideways pull (that's a reply).
    .activeOffsetY(-14)
    .failOffsetY(20)
    .failOffsetX([-20, 20])
    .onStart((e) => {
      tracking.value = atNewest.value;
      from.value = e.translationY;
    })
    .onUpdate((e) => {
      if (!tracking.value) return;
      const raw = Math.max(0, from.value - e.translationY);
      // A rubber band: half speed, then slower and slower.
      const x = MAX_PULL * (1 - Math.exp((-raw * 0.55) / MAX_PULL));
      pull.value = x;
      const past = x >= OPENS_AT;
      if (past !== armed.value) {
        armed.value = past;
        scheduleOnRN(arm, past);
      }
    })
    .onFinalize((_e, finished) => {
      if (finished && armed.value) scheduleOnRN(onOpen);
      if (armed.value) scheduleOnRN(arm, false);
      armed.value = false;
      tracking.value = false;
      pull.value = withSpring(0, {
        duration: 380,
        dampingRatio: 0.9,
        reduceMotion: ReduceMotion.System,
      });
    });

  const list = useAnimatedStyle(() => ({ transform: [{ translateY: -pull.value }] }));
  const hint = useAnimatedStyle(() => ({
    opacity: interpolate(pull.value, [8, OPENS_AT * 0.7], [0, 1], "clamp"),
    transform: [{ translateY: interpolate(pull.value, [0, OPENS_AT], [14, 0], "clamp") }],
  }));
  const fill = useAnimatedStyle(() => ({
    transform: [{ scale: interpolate(pull.value, [8, OPENS_AT], [0, 1], "clamp") }],
  }));

  return (
    <View style={s.area}>
      <Animated.View
        style={[s.hint, hint]}
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <View style={s.disc}>
          <Animated.View style={[s.discFill, { backgroundColor: accent }, fill]} />
          <Icon name="HourglassMedium" size={18} color={ready ? onAccent : t.colors.text} />
        </View>
        <Text style={s.hintText}>
          {ready
            ? "Let go to set the timer"
            : on
              ? "Swipe up to change disappearing messages"
              : "Swipe up for disappearing messages"}
        </Text>
      </Animated.View>
      <Animated.View style={[s.fill, list]}>
        <GestureDetector gesture={Gesture.Simultaneous(Gesture.Native(), pan)}>
          {children}
        </GestureDetector>
      </Animated.View>
    </View>
  );
}

const make = (t: NativeTheme) =>
  StyleSheet.create({
    fill: { flex: 1 },
    area: { flex: 1, overflow: "hidden" },
    hint: {
      position: "absolute",
      left: 0,
      right: 0,
      bottom: 6,
      alignItems: "center",
      gap: 5,
    },
    disc: {
      width: 36,
      height: 36,
      borderRadius: 18,
      alignItems: "center",
      justifyContent: "center",
      overflow: "hidden",
      backgroundColor: t.colors.surfaceRaised,
    },
    discFill: {
      position: "absolute",
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      borderRadius: 18,
    },
    hintText: {
      fontFamily: t.fonts.bold,
      fontSize: 12.5 * t.textScale,
      color: t.colors.textSoft,
    },
    pill: {
      flexDirection: "row",
      alignItems: "center",
      alignSelf: "center",
      gap: 6,
      minHeight: 28,
      marginTop: 6,
      marginBottom: 6,
      paddingHorizontal: 11,
      borderRadius: 999,
      backgroundColor: t.colors.surfaceRaised,
    },
    pressed: { opacity: 0.6 },
    pillText: {
      fontFamily: t.fonts.bold,
      fontSize: 12.5 * t.textScale,
      color: t.colors.textSoft,
    },
  });
