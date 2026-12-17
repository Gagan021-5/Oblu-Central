import React, { useState, useMemo, useEffect } from "react";
import {
  Modal,
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  Pressable,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withSpring,
  withRepeat,
  withSequence,
  withTiming,
  FadeIn,
  FadeOut,
  SlideInDown,
  FadeInDown,
  Easing,
} from "react-native-reanimated";
import Svg, { Circle, Path, Rect, Ellipse, G } from "react-native-svg";
import { useTheme } from "@/contexts/ThemeContext";
import { Typography, FontSizes } from "@/constants/theme";
import { employeeTheme } from "@/constants/employeeTheme";
import { useNotifications } from "@/contexts/NotificationContext";
import { FollowUpNotificationItem } from "@/services/followUpNotificationService";
import { triggerLightHaptic, triggerSelectionHaptic } from "@/utils/haptics";

const APP_UPDATE_DATE = "2026-12-17";

function formatUpdateDateLabel(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const release = new Date(y, (m || 1) - 1, d || 1);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffDays = Math.round((today.getTime() - release.getTime()) / 86400000);
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  return release.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

const NotificationMascot: React.FC<{ isDark: boolean }> = ({ isDark }) => {
  const floatY = useSharedValue(0);
  const tilt = useSharedValue(0);
  const bellSwing = useSharedValue(0);
  const sparkleScale = useSharedValue(0.8);

  useEffect(() => {
    floatY.value = withRepeat(
      withSequence(
        withTiming(-10, { duration: 1100, easing: Easing.inOut(Easing.ease) }),
        withTiming(0, { duration: 1100, easing: Easing.inOut(Easing.ease) })
      ),
      -1,
      true
    );
    tilt.value = withRepeat(
      withSequence(
        withTiming(-3.5, { duration: 1300, easing: Easing.inOut(Easing.ease) }),
        withTiming(3.5, { duration: 1300, easing: Easing.inOut(Easing.ease) })
      ),
      -1,
      true
    );
    bellSwing.value = withRepeat(
      withSequence(
        withTiming(-14, { duration: 350, easing: Easing.inOut(Easing.ease) }),
        withTiming(14, { duration: 350, easing: Easing.inOut(Easing.ease) }),
        withTiming(-8, { duration: 250, easing: Easing.inOut(Easing.ease) }),
        withTiming(0, { duration: 300, easing: Easing.inOut(Easing.ease) }),
        withTiming(0, { duration: 1400 })
      ),
      -1,
      false
    );
    sparkleScale.value = withRepeat(
      withSequence(
        withTiming(1.18, { duration: 900, easing: Easing.inOut(Easing.ease) }),
        withTiming(0.75, { duration: 900, easing: Easing.inOut(Easing.ease) })
      ),
      -1,
      true
    );
  }, [floatY, tilt, bellSwing, sparkleScale]);

  const bodyAnimStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: floatY.value },
      { rotate: `${tilt.value}deg` },
    ],
  }));

  const shadowAnimStyle = useAnimatedStyle(() => {
    const progress = Math.min(1, Math.max(0, -floatY.value / 10));
    return {
      transform: [{ scaleX: 1 - progress * 0.24 }],
      opacity: 0.22 - progress * 0.1,
    };
  });

  const bellAnimStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${bellSwing.value}deg` }],
  }));

  const sparkleAnimStyle = useAnimatedStyle(() => ({
    transform: [{ scale: sparkleScale.value }],
    opacity: sparkleScale.value > 1 ? 0.95 : 0.55,
  }));

  const primary = isDark ? "#10B981" : "#00A879";
  const primarySoft = isDark ? "#065F46" : "#A7F3D0";
  const faceColor = isDark ? "#1E293B" : "#FFFFFF";
  const cheekColor = "#FB7185";
  const bellGold = "#F59E0B";

  return (
    <View style={styles.mascotWrap}>
      {/* Floating Sparkles */}
      <Animated.View style={[styles.sparkleLeft, sparkleAnimStyle]}>
        <Svg width={18} height={18} viewBox="0 0 24 24">
          <Path
            d="M12 2L14.4 9.6L22 12L14.4 14.4L12 22L9.6 14.4L2 12L9.6 9.6L12 2Z"
            fill={bellGold}
          />
        </Svg>
      </Animated.View>

      <Animated.View style={[styles.sparkleRight, sparkleAnimStyle]}>
        <Svg width={14} height={14} viewBox="0 0 24 24">
          <Path
            d="M12 2L14.4 9.6L22 12L14.4 14.4L12 22L9.6 14.4L2 12L9.6 9.6L12 2Z"
            fill={primary}
          />
        </Svg>
      </Animated.View>

      {/* Ringing Bell Badge */}
      <Animated.View style={[styles.mascotBellBadge, bellAnimStyle]}>
        <View style={[styles.bellCircle, { backgroundColor: bellGold }]}>
          <Ionicons name="notifications" size={16} color="#FFFFFF" />
        </View>
      </Animated.View>

      {/* Main Bouncing Mascot */}
      <Animated.View style={bodyAnimStyle}>
        <Svg width={116} height={108} viewBox="0 0 120 112">
          {/* Soft Aura */}
          <Circle cx={60} cy={56} r={48} fill={primarySoft} opacity={isDark ? 0.25 : 0.45} />

          {/* Cute Antenna */}
          <Path d="M60 18 L60 8" stroke={primary} strokeWidth={3.5} strokeLinecap="round" />
          <Circle cx={60} cy={7} r={5} fill={bellGold} />

          {/* Waving Left Arm */}
          <Path
            d="M25 64 Q12 52 17 41"
            stroke={primary}
            strokeWidth={8}
            strokeLinecap="round"
            fill="none"
          />
          <Circle cx={17} cy={40} r={5} fill={bellGold} />

          {/* Right Arm */}
          <Path
            d="M95 64 Q107 70 103 80"
            stroke={primary}
            strokeWidth={8}
            strokeLinecap="round"
            fill="none"
          />

          {/* Rounded Buddy Body */}
          <Rect x={26} y={20} width={68} height={68} rx={28} fill={primary} />

          {/* Inner Visor / Face */}
          <Rect x={34} y={32} width={52} height={36} rx={18} fill={faceColor} />

          {/* Happy Eyes */}
          <Circle cx={49} cy={48} r={4.2} fill={isDark ? "#F8FAFC" : "#0F172A"} />
          <Circle cx={71} cy={48} r={4.2} fill={isDark ? "#F8FAFC" : "#0F172A"} />
          <Circle cx={50.5} cy={46.5} r={1.4} fill="#FFFFFF" />
          <Circle cx={72.5} cy={46.5} r={1.4} fill="#FFFFFF" />

          {/* Rosy Cheeks */}
          <Ellipse cx={42} cy={55} rx={4} ry={2.4} fill={cheekColor} opacity={0.55} />
          <Ellipse cx={78} cy={55} rx={4} ry={2.4} fill={cheekColor} opacity={0.55} />

          {/* Cheerful Smile */}
          <Path
            d="M52 55 Q60 62 68 55"
            stroke={isDark ? "#10B981" : "#00A879"}
            strokeWidth={3}
            strokeLinecap="round"
            fill="none"
          />

          {/* Little Feet */}
          <G>
            <Ellipse cx={46} cy={92} rx={9} ry={5} fill={isDark ? "#059669" : "#047857"} />
            <Ellipse cx={74} cy={92} rx={9} ry={5} fill={isDark ? "#059669" : "#047857"} />
          </G>
        </Svg>
      </Animated.View>

      {/* Squash & Stretch Ground Shadow */}
      <Animated.View
        style={[
          styles.mascotShadow,
          { backgroundColor: isDark ? "#000000" : "#0D2B20" },
          shadowAnimStyle,
        ]}
      />
    </View>
  );
};

export interface NotificationCenterModalProps {
  visible: boolean;
  onClose: () => void;
}

type FilterTab = "all" | "unread" | "followups" | "tickets";

interface NotificationCardItemProps {
  item: FollowUpNotificationItem;
  index: number;
  isDark: boolean;
  onPress: () => void;
  onDelete: () => void;
}

const NotificationCardItem: React.FC<NotificationCardItemProps> = ({
  item,
  index,
  isDark,
  onPress,
  onDelete,
}) => {
  const scale = useSharedValue(1);
  const pulseOpacity = useSharedValue(1);
  const isTicket = item.type === "payment_ticket_raised";
  const isUnread = !item.read;

  useEffect(() => {
    if (isUnread) {
      pulseOpacity.value = withRepeat(
        withSequence(
          withTiming(0.4, { duration: 800 }),
          withTiming(1.0, { duration: 800 })
        ),
        -1,
        true
      );
    }
  }, [isUnread, pulseOpacity]);

  const handlePressIn = () => {
    scale.value = withSpring(0.98, { damping: 16, stiffness: 300 });
  };

  const handlePressOut = () => {
    scale.value = withSpring(1.0, { damping: 18, stiffness: 280 });
  };

  const handlePress = () => {
    triggerLightHaptic();
    onPress();
  };

  const animStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  const pulseDotStyle = useAnimatedStyle(() => ({
    opacity: pulseOpacity.value,
  }));

  const accentColor = isTicket
    ? "#EF4444"
    : isDark
    ? "#10B981"
    : "#00A879";

  return (
    <Animated.View
      entering={FadeInDown.delay(Math.min(index, 8) * 35).springify().damping(18).stiffness(240)}
      style={animStyle}
    >
      <AnimatedPressable
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
        onPress={handlePress}
        style={[
          styles.notifCard,
          {
            backgroundColor: isDark
              ? isUnread
                ? "#12151E"
                : "#0D0F17"
              : isUnread
              ? "#FFFFFF"
              : "#F7F9F8",
            borderColor: isDark
              ? isUnread
                ? "rgba(16, 185, 129, 0.28)"
                : "rgba(255, 255, 255, 0.07)"
              : isUnread
              ? "rgba(0, 168, 121, 0.25)"
              : "#E1E8E4",
            borderTopColor: isDark
              ? isUnread
                ? "rgba(255, 255, 255, 0.14)"
                : "rgba(255, 255, 255, 0.08)"
              : "rgba(255, 255, 255, 0.95)",
            shadowColor: isDark ? "#000000" : "#0D2B20",
          },
        ]}
      >
        {/* Subtle Left Accent Bar for Unread */}
        {isUnread && (
          <View
            style={[
              styles.leftAccentBar,
              { backgroundColor: accentColor },
            ]}
          />
        )}

        {/* Top Row: Clean Category Pill + Time + Delete */}
        <View style={styles.notifTopRow}>
          <View style={styles.pillContainer}>
            {isUnread && (
              <Animated.View
                style={[
                  styles.liveDot,
                  { backgroundColor: accentColor },
                  pulseDotStyle,
                ]}
              />
            )}
            <View
              style={[
                styles.cleanPill,
                {
                  backgroundColor: isTicket
                    ? isDark
                      ? "rgba(239, 68, 68, 0.14)"
                      : "#FDECEB"
                    : isDark
                    ? "rgba(16, 185, 129, 0.14)"
                    : "#DDF4EA",
                },
              ]}
            >
              <Ionicons
                name={isTicket ? "alert-circle" : "calendar"}
                size={11}
                color={accentColor}
              />
              <Text style={[styles.cleanPillText, { color: accentColor }]}>
                {isTicket ? "Payment Ticket" : "Follow-up"}
              </Text>
            </View>
          </View>

          <View style={styles.topRightActions}>
            <Text
              style={[
                styles.itemDate,
                {
                  color: isTicket
                    ? isDark
                      ? "#F87171"
                      : "#DC2626"
                    : isDark
                    ? "#94A3B8"
                    : "#5E6964",
                },
              ]}
              numberOfLines={1}
            >
              {isTicket
                ? `Overdue • ${item.expectedDate || "Passed"}`
                : `${item.followUpDate || "Scheduled"} • ${item.followUpTime || ""}`}
            </Text>

            <TouchableOpacity
              onPress={(e) => {
                e.stopPropagation();
                triggerLightHaptic();
                onDelete();
              }}
              style={styles.trashIconBtn}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Ionicons
                name="trash-outline"
                size={14}
                color={isDark ? "#64748B" : "#8FA09A"}
              />
            </TouchableOpacity>
          </View>
        </View>

        {/* Customer Name */}
        <Text
          style={[
            styles.customerTitle,
            { color: isDark ? "#F8FAFC" : "#101513" },
          ]}
          numberOfLines={1}
        >
          {item.customerName}
        </Text>

        {/* Context Line: Invoice or Purpose */}
        <View style={styles.contextLine}>
          <Ionicons
            name={isTicket ? "receipt-outline" : "bookmark-outline"}
            size={13}
            color={isDark ? "#94A3B8" : "#5E6964"}
          />
          <Text
            style={[
              styles.contextText,
              { color: isDark ? "#94A3B8" : "#5E6964" },
            ]}
            numberOfLines={1}
          >
            {isTicket
              ? `Invoice #${item.invoiceNumber || "INV"} • Amount: ${item.amount || ""}`
              : item.purpose || "Customer Follow-up"}
          </Text>
        </View>

        {/* Note / Snippet */}
        {isTicket ? (
          <Text
            style={[
              styles.messageSnippet,
              { color: isDark ? "#CBD5E1" : "#4A5852" },
            ]}
            numberOfLines={2}
          >
            Expected payment date ({item.expectedDate}) passed. Automated alert dispatched to accounts.
          </Text>
        ) : item.notes ? (
          <Text
            style={[
              styles.messageSnippet,
              { color: isDark ? "#CBD5E1" : "#4A5852" },
            ]}
            numberOfLines={2}
          >
            "{item.notes}"
          </Text>
        ) : null}

        {/* Footer Action Link */}
        <View style={styles.notifFooter}>
          <Text
            style={[
              styles.actionHint,
              { color: isDark ? "#10B981" : "#00A879" },
            ]}
          >
            {isTicket ? "View invoice details" : "View customer profile"}
          </Text>
          <Ionicons
            name="arrow-forward"
            size={12}
            color={isDark ? "#10B981" : "#00A879"}
          />
        </View>
      </AnimatedPressable>
    </Animated.View>
  );
};

export const NotificationCenterModal: React.FC<NotificationCenterModalProps> = ({
  visible,
  onClose,
}) => {
  const { isDark } = useTheme();
  const t = isDark ? employeeTheme.dark : employeeTheme.light;
  const {
    notifications,
    unreadCount,
    markAllAsRead,
    deleteNotification,
  } = useNotifications();
  const [activeFilter, setActiveFilter] = useState<FilterTab>("all");

  const ticketCount = useMemo(
    () => notifications.filter((n) => n.type === "payment_ticket_raised").length,
    [notifications]
  );

  const followUpCount = useMemo(
    () => notifications.filter((n) => n.type === "1_day_reminder").length,
    [notifications]
  );

  const filteredNotifications = useMemo(() => {
    switch (activeFilter) {
      case "unread":
        return notifications.filter((n) => !n.read);
      case "followups":
        return notifications.filter((n) => n.type === "1_day_reminder");
      case "tickets":
        return notifications.filter((n) => n.type === "payment_ticket_raised");
      case "all":
      default:
        return notifications;
    }
  }, [notifications, activeFilter]);

  const handleItemPress = (customerId?: string) => {
    onClose();
    if (customerId) {
      router.push(`/(employee)/customers/${customerId}` as any);
    } else {
      router.push("/(employee)/customers" as any);
    }
  };

  if (!visible) return null;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="none"
      onRequestClose={onClose}
    >
      <View style={styles.modalRoot}>
        {/* Backdrop */}
        <Animated.View
          entering={FadeIn.duration(200)}
          exiting={FadeOut.duration(150)}
          style={[
            styles.backdrop,
            { backgroundColor: isDark ? "rgba(0,0,0,0.72)" : "rgba(16,21,19,0.52)" },
          ]}
        >
          <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        </Animated.View>

        {/* Modal Tray Sheet */}
        <Animated.View
          entering={SlideInDown.springify().damping(17).stiffness(240)}
          style={[
            styles.modalCard,
            {
              backgroundColor: isDark ? "#0D0F17" : "#FFFFFF",
              borderColor: isDark ? "rgba(255, 255, 255, 0.08)" : "#D8E0DC",
              borderTopColor: isDark ? "rgba(255, 255, 255, 0.14)" : "rgba(255, 255, 255, 0.95)",
            },
          ]}
        >
          {/* Drag Handle Pill */}
          <View
            style={[
              styles.handle,
              { backgroundColor: isDark ? "rgba(255, 255, 255, 0.16)" : t.border },
            ]}
          />

          {/* Clean Header */}
          <View
            style={[
              styles.header,
              {
                borderBottomColor: isDark
                  ? "rgba(255, 255, 255, 0.06)"
                  : "rgba(216, 224, 220, 0.8)",
              },
            ]}
          >
            <View style={styles.headerLeft}>
              <Text
                style={[
                  styles.headerTitle,
                  { color: isDark ? "#F8FAFC" : "#101513" },
                ]}
              >
                Notifications
              </Text>
              {unreadCount > 0 && (
                <View
                  style={[
                    styles.unreadBadge,
                    {
                      backgroundColor: isDark
                        ? "rgba(16, 185, 129, 0.14)"
                        : "#DDF4EA",
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.unreadBadgeText,
                      { color: isDark ? "#10B981" : "#00A879" },
                    ]}
                  >
                    {unreadCount} new
                  </Text>
                </View>
              )}
            </View>

            <View style={styles.headerRight}>
              {unreadCount > 0 && (
                <TouchableOpacity
                  onPress={() => {
                    triggerSelectionHaptic();
                    markAllAsRead();
                  }}
                  style={styles.markAllReadBtn}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                >
                  <Text
                    style={[
                      styles.markAllReadText,
                      { color: isDark ? "#10B981" : "#00A879" },
                    ]}
                  >
                    Mark all read
                  </Text>
                </TouchableOpacity>
              )}

              <TouchableOpacity
                onPress={() => {
                  triggerLightHaptic();
                  onClose();
                }}
                style={[
                  styles.closeBtn,
                  {
                    backgroundColor: isDark ? "#161A26" : "#F7F9F8",
                    borderColor: isDark ? "rgba(255, 255, 255, 0.08)" : "#D8E0DC",
                  },
                ]}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Ionicons
                  name="close"
                  size={16}
                  color={isDark ? "#94A3B8" : "#5E6964"}
                />
              </TouchableOpacity>
            </View>
          </View>

          {/* Refined Filter Chips */}
          <View
            style={[
              styles.filterRow,
              {
                borderBottomColor: isDark
                  ? "rgba(255, 255, 255, 0.05)"
                  : "rgba(216, 224, 220, 0.6)",
              },
            ]}
          >
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.filterScrollContent}
            >
              {(
                [
                  { key: "all", label: `All (${notifications.length})` },
                  { key: "unread", label: `Unread (${unreadCount})` },
                  { key: "followups", label: `Follow-ups (${followUpCount})` },
                  { key: "tickets", label: `Tickets (${ticketCount})` },
                ] as const
              ).map((tab) => {
                const isSelected = activeFilter === tab.key;
                return (
                  <TouchableOpacity
                    key={tab.key}
                    style={[
                      styles.filterChip,
                      {
                        backgroundColor: isSelected
                          ? isDark
                            ? "rgba(16, 185, 129, 0.14)"
                            : "#DDF4EA"
                          : isDark
                          ? "#161A26"
                          : "#F7F9F8",
                        borderColor: isSelected
                          ? isDark
                            ? "#10B981"
                            : "#00A879"
                          : isDark
                          ? "rgba(255, 255, 255, 0.08)"
                          : "#D8E0DC",
                      },
                    ]}
                    onPress={() => {
                      triggerSelectionHaptic();
                      setActiveFilter(tab.key);
                    }}
                    activeOpacity={0.7}
                  >
                    <Text
                      style={[
                        styles.filterChipText,
                        {
                          color: isSelected
                            ? isDark
                              ? "#10B981"
                              : "#00A879"
                            : isDark
                            ? "#94A3B8"
                            : "#5E6964",
                          fontFamily: isSelected
                            ? Typography.semiBold
                            : Typography.medium,
                        },
                      ]}
                    >
                      {tab.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>

          {/* Notification Cards List with Cascade Animation */}
          <ScrollView
            style={styles.list}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.listContent}
          >
            {activeFilter === "all" && (
              <View
                style={[
                  styles.notifCard,
                  {
                    backgroundColor: isDark ? "#121B18" : "#F0FDF9",
                    borderColor: isDark ? "rgba(16, 185, 129, 0.30)" : "rgba(0, 168, 121, 0.25)",
                    marginBottom: 4,
                  },
                ]}
              >
                <View style={styles.notifTopRow}>
                  <View
                    style={[
                      styles.cleanPill,
                      {
                        backgroundColor: isDark ? "rgba(16, 185, 129, 0.16)" : "#DDF4EA",
                      },
                    ]}
                  >
                    <Ionicons
                      name="sparkles"
                      size={11}
                      color={isDark ? "#10B981" : "#00A879"}
                    />
                    <Text
                      style={[
                        styles.cleanPillText,
                        { color: isDark ? "#10B981" : "#00A879" },
                      ]}
                    >
                      App Update
                    </Text>
                  </View>
                  <Text
                    style={[
                      styles.itemDate,
                      { color: isDark ? "#94A3B8" : "#5E6964" },
                    ]}
                  >
                    {formatUpdateDateLabel(APP_UPDATE_DATE)}
                  </Text>
                </View>
                <Text
                  style={[
                    styles.customerTitle,
                    { color: isDark ? "#F8FAFC" : "#101513" },
                  ]}
                >
                  Call App Optimization & Sync Upgrade
                </Text>
                <Text
                  style={[
                    styles.messageSnippet,
                    { color: isDark ? "#CBD5E1" : "#475569", marginBottom: 0 },
                  ]}
                >
                  Hey! We've rolled out a major call-tracking optimization — faster call list loading, smoother pagination for large call histories, and more reliable background recording & sync.
                </Text>
              </View>
            )}

            {filteredNotifications.length === 0 ? (
              <View style={styles.emptyState}>
                <NotificationMascot isDark={isDark} />
                <Text
                  style={[
                    styles.emptyTitle,
                    { color: isDark ? "#F8FAFC" : "#101513" },
                  ]}
                >
                  {activeFilter === "unread"
                    ? "Zero unread — you're crushing it!"
                    : activeFilter === "followups"
                    ? "No pending follow-ups"
                    : activeFilter === "tickets"
                    ? "All clear on payment tickets"
                    : "Welcome to your Notification Hub!"}
                </Text>
                <Text
                  style={[
                    styles.emptyBody,
                    { color: isDark ? "#94A3B8" : "#5E6964" },
                  ]}
                >
                  {activeFilter === "unread"
                    ? "Nothing waiting for your attention right now. New alerts will pop up here as soon as they arrive."
                    : activeFilter === "followups"
                    ? "Scheduled customer callbacks and reminders will show up here right on time."
                    : activeFilter === "tickets"
                    ? "No overdue or raised payment tickets right now. Keep up the great momentum!"
                    : "You're all set! New follow-up reminders, payment ticket alerts, and important updates will land right here."}
                </Text>
              </View>
            ) : (
              filteredNotifications.map((item, idx) => (
                <NotificationCardItem
                  key={item.id}
                  item={item}
                  index={idx}
                  isDark={isDark}
                  onPress={() => handleItemPress(item.customerId)}
                  onDelete={() => deleteNotification(item.id)}
                />
              ))
            )}
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  modalRoot: {
    flex: 1,
    justifyContent: "flex-end",
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
  },
  modalCard: {
    width: "100%",
    maxWidth: 480,
    alignSelf: "center",
    maxHeight: "86%",
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    borderWidth: 1.2,
    borderBottomWidth: 0,
    paddingTop: 12,
    paddingBottom: 28,
    shadowOffset: { width: 0, height: -8 },
    shadowOpacity: 0.28,
    shadowRadius: 20,
    elevation: 24,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    alignSelf: "center",
    marginBottom: 12,
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 20,
    paddingBottom: 14,
    borderBottomWidth: 1,
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  headerTitle: {
    fontSize: 20,
    fontFamily: Typography.bold,
    letterSpacing: -0.3,
  },
  unreadBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 12,
  },
  unreadBadgeText: {
    fontSize: 11,
    fontFamily: Typography.bold,
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  markAllReadBtn: {
    paddingVertical: 4,
    paddingHorizontal: 6,
  },
  markAllReadText: {
    fontSize: FontSizes.caption,
    fontFamily: Typography.semiBold,
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  filterRow: {
    borderBottomWidth: 1,
    paddingVertical: 10,
  },
  filterScrollContent: {
    paddingHorizontal: 20,
    gap: 8,
  },
  filterChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 14,
    borderWidth: 1,
  },
  filterChipText: {
    fontSize: FontSizes.caption,
  },
  list: {
    flexGrow: 0,
    paddingHorizontal: 20,
  },
  listContent: {
    paddingTop: 12,
    paddingBottom: 20,
    gap: 10,
  },
  notifCard: {
    borderRadius: 18,
    borderWidth: 1.2,
    padding: 14,
    position: "relative",
    overflow: "hidden",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.08,
    shadowRadius: 10,
    elevation: 3,
  },
  leftAccentBar: {
    position: "absolute",
    left: 0,
    top: 10,
    bottom: 10,
    width: 3.5,
    borderTopRightRadius: 3,
    borderBottomRightRadius: 3,
  },
  notifTopRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 8,
  },
  pillContainer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  liveDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  cleanPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  cleanPillText: {
    fontSize: FontSizes.micro,
    fontFamily: Typography.semiBold,
  },
  topRightActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  itemDate: {
    fontSize: FontSizes.micro,
    fontFamily: Typography.medium,
  },
  trashIconBtn: {
    padding: 2,
  },
  customerTitle: {
    fontSize: FontSizes.body,
    fontFamily: Typography.semiBold,
    marginBottom: 4,
  },
  contextLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    marginBottom: 6,
  },
  contextText: {
    fontSize: FontSizes.caption,
    fontFamily: Typography.regular,
  },
  messageSnippet: {
    fontSize: FontSizes.caption,
    fontFamily: Typography.regular,
    lineHeight: 18,
    marginBottom: 8,
  },
  notifFooter: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: 2,
  },
  actionHint: {
    fontSize: FontSizes.micro,
    fontFamily: Typography.bold,
  },
  emptyState: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 28,
    paddingHorizontal: 24,
  },
  mascotWrap: {
    width: 150,
    height: 126,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 14,
  },
  mascotShadow: {
    width: 68,
    height: 10,
    borderRadius: 999,
    marginTop: 2,
  },
  mascotBellBadge: {
    position: "absolute",
    top: 4,
    right: 12,
    zIndex: 4,
  },
  bellCircle: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#F59E0B",
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.35,
    shadowRadius: 6,
    elevation: 4,
  },
  sparkleLeft: {
    position: "absolute",
    top: 18,
    left: 10,
    zIndex: 3,
  },
  sparkleRight: {
    position: "absolute",
    bottom: 24,
    right: 8,
    zIndex: 3,
  },
  emptyTitle: {
    fontSize: FontSizes.sectionTitle,
    fontFamily: Typography.bold,
    textAlign: "center",
    marginBottom: 6,
  },
  emptyBody: {
    fontSize: FontSizes.caption,
    fontFamily: Typography.regular,
    textAlign: "center",
    lineHeight: 20,
    maxWidth: 290,
  },
});
