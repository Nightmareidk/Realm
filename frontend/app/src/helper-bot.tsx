import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { Icon } from "@/icon";
import { type NativeTheme, useStyles, useTheme } from "@/theme";

/** The helper's own name, so the list row and its chat say the same thing. */
export const HELPER_NAME = "Realm Helper";

/** The sunset of Realm's icon: the helper wears it in every Look, so it never passes for a person. */
const SUNSET = ["#ff6a5c", "#ff9a5c", "#ffc46b"] as const;

/** The helper's picture: a sparkle on the sunset, round like everyone else's. */
export function HelperAvatar({ size = 52 }: { size?: number }) {
  return (
    <LinearGradient
      colors={SUNSET}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        alignItems: "center",
        justifyContent: "center",
      }}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Icon name="Sparkle" size={Math.round(size * 0.5)} color="#ffffff" />
    </LinearGradient>
  );
}

/** The small "AI" tag next to the helper's name, wherever it shows. */
export function AiTag() {
  const s = useStyles(make);
  return (
    <View style={s.tag}>
      <Text style={s.tagText}>AI</Text>
    </View>
  );
}

type Hover = { pressed: boolean; hovered?: boolean };

/**
 * The helper as a chat at the top of Messages, pinned, so people can see there is a chatbot and
 * open it like any other chat.
 */
export function HelperRow() {
  const s = useStyles(make);
  const { t } = useTheme();
  const router = useRouter();
  return (
    <Pressable
      onPress={() => router.push("/message-helper")}
      accessibilityRole="link"
      accessibilityLabel={`${HELPER_NAME}, AI chatbot, pinned. Ask it to write a message for you.`}
      style={({ pressed, hovered }: Hover) => [
        s.row,
        (pressed || hovered) && { backgroundColor: t.colors.surface },
      ]}
    >
      <HelperAvatar />
      <View style={s.fill}>
        <View style={s.top}>
          <Text style={s.name} numberOfLines={1}>
            {HELPER_NAME}
          </Text>
          <AiTag />
          <View style={s.fill} />
          <Icon name="PushPin" size={14} color={t.colors.textSoft} />
        </View>
        <Text style={s.preview} numberOfLines={1}>
          Tell me what to say, I'll write the message
        </Text>
      </View>
      {Platform.OS === "web" ? null : (
        <Icon name="CaretRight" size={18} color={t.colors.textSoft} />
      )}
    </Pressable>
  );
}

const make = (t: NativeTheme) =>
  StyleSheet.create({
    fill: { flex: 1 },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      paddingHorizontal: 16,
      paddingVertical: 10,
      minHeight: 72,
    },
    top: { flexDirection: "row", alignItems: "center", gap: 6 },
    name: { fontFamily: t.fonts.bold, fontSize: 16 * t.textScale, color: t.colors.text },
    preview: {
      marginTop: 2,
      fontFamily: t.fonts.body,
      fontSize: 14.5 * t.textScale,
      color: t.colors.textSoft,
    },
    tag: {
      paddingHorizontal: 6,
      paddingVertical: 1,
      borderRadius: 6,
      backgroundColor: "#ff6a5c",
    },
    tagText: {
      fontFamily: t.fonts.bold,
      fontSize: 10.5 * t.textScale,
      letterSpacing: 0.6,
      color: "#ffffff",
    },
  });
