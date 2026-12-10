import * as Haptics from "expo-haptics";
import { useEffect } from "react";
import { Pressable, StyleSheet } from "react-native";
import Animated, {
  interpolateColor,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { useTheme } from "./theme";

/** On or off: the same switch on every phone, in the theme's colour. */
export function Toggle({
  value,
  onValueChange,
  accessibilityLabel,
  disabled,
}: {
  value: boolean;
  onValueChange: (on: boolean) => void;
  accessibilityLabel: string;
  disabled?: boolean;
}) {
  const { t, accent } = useTheme();
  const at = useSharedValue(value ? 1 : 0);
  useEffect(() => {
    at.value = withSpring(value ? 1 : 0, {
      duration: 320,
      dampingRatio: 0.85,
      reduceMotion: ReduceMotion.System,
    });
  }, [at, value]);
  const off = t.colors.borderStrong;
  const track = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(at.value, [0, 1], [off, accent]),
  }));
  const thumb = useAnimatedStyle(() => ({ transform: [{ translateX: at.value * 20 }] }));
  return (
    <Pressable
      onPress={() => {
        Haptics.selectionAsync().catch(() => {});
        onValueChange(!value);
      }}
      disabled={disabled}
      accessibilityRole="switch"
      accessibilityState={{ checked: value, disabled: Boolean(disabled) }}
      accessibilityLabel={accessibilityLabel}
      hitSlop={9}
      style={disabled ? styles.off : undefined}
    >
      <Animated.View style={[styles.track, track]}>
        <Animated.View style={[styles.thumb, thumb]} />
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  off: { opacity: 0.45 },
  track: { width: 50, height: 30, borderRadius: 15, padding: 2 },
  thumb: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: "#ffffff",
    shadowColor: "#000000",
    shadowOpacity: 0.25,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
    elevation: 2,
  },
});
