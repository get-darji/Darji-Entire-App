import { Ionicons } from "@expo/vector-icons";
import { useEffect, useRef, type ComponentType, type ComponentProps } from "react";
import { AccessibilityInfo, ActivityIndicator, Animated, Pressable, StyleSheet, Text as NativeText, View } from "react-native";
import { ASSISTANCE_PHONE, QUOTE_WAIT_SECONDS } from "./quote-assistance";

const ink = "#0b2241";
const orange = "#f6a313";

export function QuoteWaitingExperience({ assistance, progress, quoteCount, received, onCall, onWhatsApp, onDetails, onQuotes, Text }: {
  assistance: boolean;
  progress: number;
  quoteCount: number;
  received: boolean;
  onCall: () => void;
  onWhatsApp: () => void;
  onDetails: () => void;
  onQuotes: () => void;
  Text: ComponentType<ComponentProps<typeof NativeText>>;
}) {
  const fade = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    let disposed = false;
    void AccessibilityInfo.isReduceMotionEnabled().then((reduce) => {
      if (disposed || reduce) return;
      fade.setValue(0);
      Animated.timing(fade, { toValue: 1, duration: 320, useNativeDriver: true }).start();
    }).catch(() => undefined);
    return () => { disposed = true; fade.stopAnimation(); };
  }, [assistance, fade]);
  const seconds = Math.max(0, Math.ceil(QUOTE_WAIT_SECONDS * (1 - progress / 100)));
  const clock = `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;

  function button(label: string, icon: ComponentProps<typeof Ionicons>["name"], onPress: () => void, secondary = false) {
    return <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.button, secondary && styles.secondary, pressed && { opacity: 0.75 }]}>
      <Ionicons name={icon} size={21} color={ink} /><Text style={styles.buttonText}>{label}</Text>
    </Pressable>;
  }

  return <Animated.View style={[styles.container, { opacity: fade }]}>
    {assistance ? <>
      <View style={styles.supportIcon}><Ionicons name="headset-outline" size={44} color={ink} /></View>
      <View style={styles.success}><Ionicons name="checkmark-circle" size={18} color="#26734d" /><Text style={styles.successText}>Request received successfully</Text></View>
      <Text accessibilityRole="header" style={styles.title}>Let's find the right tailor for you!</Text>
      <Text style={styles.copy}>Our team is personally assisting with your request to understand your requirements and arrange a suitable quote.</Text>
      {quoteCount > 0 ? <View accessibilityLiveRegion="polite" style={styles.ready}>
        <Text style={styles.cardTitle}>Your quote is ready</Text>
        <Text style={styles.cardCopy}>Review your tailor's quote and continue with your booking.</Text>
        {button("View quotes", "arrow-forward", onQuotes)}
      </View> : null}
      <View style={styles.card}>
        <View style={styles.cardHeading}><Ionicons name="call-outline" size={21} color={ink} /><Text style={styles.cardTitle}>Expect a call from Darji</Text></View>
        <Text selectable style={styles.phone}>{ASSISTANCE_PHONE}</Text>
        <Text style={styles.cardCopy}>Our team may contact you shortly to discuss your requirements and pricing.</Text>
      </View>
      {button("Call Darji Now", "call-outline", onCall)}
      {button("Continue on WhatsApp", "logo-whatsapp", onWhatsApp, true)}
      <Text style={styles.footnote}>You can leave this screen. Your request is saved, and we'll notify you when your quote is ready.</Text>
    </> : <>
      <View accessibilityRole="progressbar" accessibilityLabel="Initial tailor search" accessibilityValue={{ min: 0, max: 90, now: 90 - seconds, text: `${seconds} seconds remaining in the initial search` }} style={styles.clock}>
        {Array.from({ length: 90 }, (_, index) => <View key={index} style={[styles.tickPivot, { transform: [{ rotate: `${index * 4}deg` }] }]}><View style={[styles.tick, { backgroundColor: index < progress * 0.9 ? orange : "#ece7dd" }]} /></View>)}
        <Text style={styles.time}>{clock}</Text><Text style={styles.clockLabel}>INITIAL SEARCH</Text>
      </View>
      <Text accessibilityRole="header" style={styles.title}>Finding the right tailor for you!</Text>
      <Text style={styles.copy}>We're checking tailor availability and looking for suitable quotes based on your requirements.</Text>
      <Text style={styles.footnote}>Quotes may take longer than this initial search.</Text>
      <View style={styles.stages}>
        <View style={styles.stage}><Ionicons name={received ? "checkmark-circle" : "ellipse-outline"} size={24} color={received ? "#26734d" : "#64748b"} /><Text style={styles.stageText}>{received ? "Your requirements received" : "Checking your saved request"}</Text></View>
        <View style={styles.connector} />
        <View style={styles.stage}><ActivityIndicator color="#a96900" /><Text style={styles.stageText}>Checking tailor availability</Text></View>
        <View style={styles.connector} />
        <View style={styles.stage}><Ionicons name="ellipse-outline" size={24} color="#64748b" /><View style={{ flex: 1 }}><Text style={styles.stageText}>Preparing your quote</Text><Text style={styles.pending}>Pending a tailor response</Text></View></View>
      </View>
      <View style={[styles.card, styles.info]}><Ionicons name="headset-outline" size={22} color={ink} /><Text style={[styles.cardCopy, { flex: 1, marginTop: 0 }]}>If additional assistance is needed, our team will personally help you with your booking.</Text></View>
    </>}
    <Pressable accessibilityRole="button" onPress={onDetails} style={styles.textButton}><Text style={styles.textButtonLabel}>View My Request</Text><Ionicons name="chevron-forward" size={17} color={ink} /></Pressable>
  </Animated.View>;
}

const styles = StyleSheet.create({
  container: { width: "100%", maxWidth: 520, alignSelf: "center", alignItems: "center", paddingVertical: 20, gap: 14 },
  title: { color: ink, fontSize: 27, lineHeight: 34, fontWeight: "800", textAlign: "center" },
  copy: { color: "#526075", fontSize: 15, lineHeight: 23, textAlign: "center" },
  clock: { width: 180, height: 180, alignItems: "center", justifyContent: "center", marginBottom: 10 },
  tickPivot: { position: "absolute", width: 180, height: 180, alignItems: "center" },
  tick: { width: 3, height: 10, borderRadius: 2 },
  time: { color: ink, fontSize: 38, fontWeight: "800", fontVariant: ["tabular-nums"] },
  clockLabel: { color: "#526075", fontSize: 10, letterSpacing: 1.5, marginTop: 6, fontWeight: "700" },
  supportIcon: { width: 94, height: 94, borderRadius: 32, backgroundColor: "#fff0d4", alignItems: "center", justifyContent: "center", marginBottom: 4 },
  success: { flexDirection: "row", alignItems: "center", gap: 7, flexWrap: "wrap", justifyContent: "center" },
  successText: { color: "#26734d", fontSize: 13, fontWeight: "600" },
  card: { width: "100%", borderRadius: 20, padding: 19, backgroundColor: "#fff8eb", borderWidth: 1, borderColor: "#eddfc5" },
  cardHeading: { flexDirection: "row", gap: 10, alignItems: "center" },
  cardTitle: { color: ink, fontSize: 16, fontWeight: "700", flexShrink: 1 },
  cardCopy: { color: "#526075", fontSize: 14, lineHeight: 21, marginTop: 8 },
  phone: { color: ink, fontSize: 24, fontWeight: "700", marginTop: 12 },
  ready: { width: "100%", padding: 16, borderRadius: 20, backgroundColor: "#edf8f1", gap: 10 },
  button: { width: "100%", minHeight: 54, borderRadius: 16, padding: 15, backgroundColor: orange, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10 },
  secondary: { backgroundColor: "#ffffff", borderWidth: 1, borderColor: "#b8c5c0" },
  buttonText: { color: ink, fontSize: 15, fontWeight: "700", flexShrink: 1 },
  footnote: { color: "#526075", fontSize: 12, lineHeight: 19, textAlign: "center" },
  stages: { width: "100%", padding: 20, borderRadius: 20, backgroundColor: "#ffffff", borderWidth: 1, borderColor: "#e6eaf0", marginVertical: 4 },
  stage: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 30 },
  stageText: { color: ink, fontSize: 14, fontWeight: "600", flexShrink: 1 },
  connector: { height: 22, width: 1, backgroundColor: "#dfe5eb", marginLeft: 11, marginVertical: 5 },
  pending: { color: "#526075", fontSize: 12, marginTop: 4 },
  info: { flexDirection: "row", gap: 12, alignItems: "center" },
  textButton: { minHeight: 48, padding: 12, flexDirection: "row", gap: 6, alignItems: "center", justifyContent: "center" },
  textButtonLabel: { color: ink, fontSize: 14, fontWeight: "700" }
});
