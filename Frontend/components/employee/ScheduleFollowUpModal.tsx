import React, { useMemo, useState } from "react";
import {
  Modal,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  TouchableWithoutFeedback,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTheme } from "@/contexts/ThemeContext";
import { Typography, FontSizes } from "@/constants/theme";

interface ScheduleFollowUpModalProps {
  visible: boolean;
  onClose: () => void;
  onSchedule: (data: { date: string; time: string; purpose: string; notes: string }) => void;
  targetName?: string;
}

const COMMON_PURPOSES = [
  "Contract Review",
  "Product Demo",
  "Payment Reminder",
  "Account Health Check",
  "Proposal Discussion",
];

const PRESET_DATES = ["Today", "Tomorrow", "In 3 Days", "Next Monday", "Custom Date"];
const PRESET_TIMES = ["10:30 AM", "02:00 PM", "04:30 PM", "Custom Time"];
const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

const toLocalYMD = (d: Date) => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

const resolvePresetToYMD = (preset: string): string => {
  const target = new Date();
  if (preset === "Tomorrow") {
    target.setDate(target.getDate() + 1);
  } else if (preset === "In 3 Days") {
    target.setDate(target.getDate() + 3);
  } else if (preset === "Next Monday") {
    const day = target.getDay();
    const distance = (1 + 7 - day) % 7 || 7;
    target.setDate(target.getDate() + distance);
  }
  return toLocalYMD(target);
};

export const ScheduleFollowUpModal: React.FC<ScheduleFollowUpModalProps> = ({
  visible,
  onClose,
  onSchedule,
  targetName,
}) => {
  const { colors, isDark } = useTheme();
  const todayMidnight = useMemo(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  }, []);

  const [purpose, setPurpose] = useState(COMMON_PURPOSES[0]);
  const [date, setDate] = useState(PRESET_DATES[1]);
  const [calendarMonth, setCalendarMonth] = useState(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  const [selectedCalendarYMD, setSelectedCalendarYMD] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return toLocalYMD(d);
  });

  const [time, setTime] = useState(PRESET_TIMES[0]);
  const [customHour, setCustomHour] = useState(11);
  const [customMinute, setCustomMinute] = useState(0);
  const [customPeriod, setCustomPeriod] = useState<"AM" | "PM">("AM");
  const [notes, setNotes] = useState("");

  const calendarCells = useMemo(() => {
    const year = calendarMonth.getFullYear();
    const month = calendarMonth.getMonth();
    const firstDay = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells: Array<{ day: number | null; ymd: string; disabled: boolean }> = [];
    for (let i = 0; i < firstDay; i++) {
      cells.push({ day: null, ymd: `empty-${i}`, disabled: true });
    }
    for (let day = 1; day <= daysInMonth; day++) {
      const cellDate = new Date(year, month, day);
      cells.push({
        day,
        ymd: toLocalYMD(cellDate),
        disabled: cellDate < todayMidnight,
      });
    }
    return cells;
  }, [calendarMonth, todayMidnight]);

  const formattedCustomTime = `${String(customHour).padStart(2, "0")}:${String(customMinute).padStart(2, "0")} ${customPeriod}`;

  const handleSave = () => {
    const resolvedDate =
      date === "Custom Date" ? selectedCalendarYMD : resolvePresetToYMD(date);
    const resolvedTime = time === "Custom Time" ? formattedCustomTime : time;

    onSchedule({
      purpose,
      date: resolvedDate,
      time: resolvedTime,
      notes: notes.trim() || "Follow up on scheduled agenda.",
    });
    setNotes("");
    onClose();
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        style={styles.keyboardContainer}
      >
        <TouchableWithoutFeedback onPress={onClose}>
          <View
            style={[
              styles.backdrop,
              { backgroundColor: isDark ? "rgba(0,0,0,0.7)" : "rgba(16,21,19,0.5)" },
            ]}
          >
            <TouchableWithoutFeedback>
              <View
                style={[
                  styles.sheet,
                  {
                    backgroundColor: isDark ? "#0E1714" : "#FFFFFF",
                    borderColor: isDark ? "#294039" : "#D8E0DC",
                  },
                ]}
              >
                <View
                  style={[
                    styles.handle,
                    { backgroundColor: isDark ? "#294039" : "#D8E0DC" },
                  ]}
                />

                <View style={styles.header}>
                  <View>
                    <Text
                      style={[
                        styles.title,
                        { color: isDark ? "#F1F7F4" : "#101513" },
                      ]}
                    >
                      Schedule Follow-up
                    </Text>
                    {targetName && (
                      <Text
                        style={[
                          styles.subtitle,
                          { color: isDark ? "#8FA09A" : "#5E6964" },
                        ]}
                      >
                        with {targetName}
                      </Text>
                    )}
                  </View>
                  <TouchableOpacity onPress={onClose}>
                    <Ionicons
                      name="close"
                      size={22}
                      color={isDark ? "#8FA09A" : "#5E6964"}
                    />
                  </TouchableOpacity>
                </View>

                <ScrollView showsVerticalScrollIndicator={false}>
                  {/* Purpose Chips */}
                  <Text
                    style={[
                      styles.sectionLabel,
                      { color: isDark ? "#8FA09A" : "#5E6964" },
                    ]}
                  >
                    Select Purpose
                  </Text>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    style={styles.chipRow}
                  >
                    {COMMON_PURPOSES.map((item) => {
                      const isSelected = purpose === item;
                      return (
                        <TouchableOpacity
                          key={item}
                          style={[
                            styles.chip,
                            {
                              backgroundColor: isSelected
                                ? isDark
                                  ? "rgba(53, 214, 160, 0.16)"
                                  : "#DDF4EA"
                                : isDark
                                ? "#121F1B"
                                : "#F7F9F8",
                              borderColor: isSelected
                                ? colors.primary
                                : isDark
                                ? "#294039"
                                : "#D8E0DC",
                            },
                          ]}
                          onPress={() => setPurpose(item)}
                        >
                          <Text
                            style={[
                              styles.chipText,
                              {
                                color: isSelected
                                  ? colors.primary
                                  : isDark
                                  ? "#8FA09A"
                                  : "#5E6964",
                              },
                            ]}
                          >
                            {item}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </ScrollView>

                  {/* Date Chips */}
                  <Text
                    style={[
                      styles.sectionLabel,
                      { color: isDark ? "#8FA09A" : "#5E6964" },
                    ]}
                  >
                    Date
                  </Text>
                  <View style={styles.gridRow}>
                    {PRESET_DATES.map((item) => {
                      const isSelected = date === item;
                      return (
                        <TouchableOpacity
                          key={item}
                          style={[
                            styles.gridChip,
                            {
                              backgroundColor: isSelected
                                ? isDark
                                  ? "rgba(53, 214, 160, 0.16)"
                                  : "#DDF4EA"
                                : isDark
                                ? "#121F1B"
                                : "#F7F9F8",
                              borderColor: isSelected
                                ? colors.primary
                                : isDark
                                ? "#294039"
                                : "#D8E0DC",
                            },
                          ]}
                          onPress={() => {
                            setDate(item);
                          }}
                        >
                          <Text
                            style={[
                              styles.chipText,
                              {
                                color: isSelected
                                  ? colors.primary
                                  : isDark
                                  ? "#8FA09A"
                                  : "#5E6964",
                              },
                            ]}
                          >
                            {item}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>

                  {date === "Custom Date" && (
                    <View
                      style={{
                        marginTop: 10,
                        padding: 12,
                        borderRadius: 14,
                        borderWidth: 1,
                        backgroundColor: isDark ? "#121F1B" : "#F7F9F8",
                        borderColor: isDark ? "#294039" : "#D8E0DC",
                      }}
                    >
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          marginBottom: 10,
                        }}
                      >
                        <TouchableOpacity
                          onPress={() =>
                            setCalendarMonth(
                              (m) => new Date(m.getFullYear(), m.getMonth() - 1, 1)
                            )
                          }
                          style={{ padding: 6 }}
                        >
                          <Ionicons
                            name="chevron-back"
                            size={18}
                            color={isDark ? "#F1F7F4" : "#101513"}
                          />
                        </TouchableOpacity>
                        <Text
                          style={{
                            fontSize: 13.5,
                            fontFamily: Typography.bold,
                            color: isDark ? "#F1F7F4" : "#101513",
                          }}
                        >
                          {MONTH_NAMES[calendarMonth.getMonth()]} {calendarMonth.getFullYear()}
                        </Text>
                        <TouchableOpacity
                          onPress={() =>
                            setCalendarMonth(
                              (m) => new Date(m.getFullYear(), m.getMonth() + 1, 1)
                            )
                          }
                          style={{ padding: 6 }}
                        >
                          <Ionicons
                            name="chevron-forward"
                            size={18}
                            color={isDark ? "#F1F7F4" : "#101513"}
                          />
                        </TouchableOpacity>
                      </View>

                      <View style={{ flexDirection: "row", marginBottom: 6 }}>
                        {WEEKDAYS.map((wd) => (
                          <Text
                            key={wd}
                            style={{
                              width: "14.28%",
                              textAlign: "center",
                              fontSize: 11,
                              fontFamily: Typography.semiBold,
                              color: isDark ? "#8FA09A" : "#5E6964",
                            }}
                          >
                            {wd}
                          </Text>
                        ))}
                      </View>

                      <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
                        {calendarCells.map((cell) => {
                          if (cell.day === null) {
                            return <View key={cell.ymd} style={{ width: "14.28%", height: 34 }} />;
                          }
                          const isDaySelected = selectedCalendarYMD === cell.ymd;
                          const isToday = toLocalYMD(todayMidnight) === cell.ymd;
                          return (
                            <TouchableOpacity
                              key={cell.ymd}
                              disabled={cell.disabled}
                              onPress={() => setSelectedCalendarYMD(cell.ymd)}
                              style={{
                                width: "14.28%",
                                height: 34,
                                alignItems: "center",
                                justifyContent: "center",
                              }}
                            >
                              <View
                                style={{
                                  width: 30,
                                  height: 30,
                                  borderRadius: 15,
                                  alignItems: "center",
                                  justifyContent: "center",
                                  backgroundColor: isDaySelected
                                    ? colors.primary
                                    : isToday
                                    ? isDark
                                      ? "rgba(53,214,160,0.14)"
                                      : "#E6F6F0"
                                    : "transparent",
                                  opacity: cell.disabled ? 0.3 : 1,
                                }}
                              >
                                <Text
                                  style={{
                                    fontSize: 12.5,
                                    fontFamily: isDaySelected ? Typography.bold : Typography.medium,
                                    color: isDaySelected
                                      ? isDark
                                        ? "#080C0B"
                                        : "#FFFFFF"
                                      : isDark
                                      ? "#F1F7F4"
                                      : "#101513",
                                  }}
                                >
                                  {cell.day}
                                </Text>
                              </View>
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    </View>
                  )}

                  {/* Time Chips */}
                  <Text
                    style={[
                      styles.sectionLabel,
                      { color: isDark ? "#8FA09A" : "#5E6964" },
                    ]}
                  >
                    Time
                  </Text>
                  <View style={styles.gridRow}>
                    {PRESET_TIMES.map((item) => {
                      const isSelected = time === item;
                      return (
                        <TouchableOpacity
                          key={item}
                          style={[
                            styles.gridChip,
                            {
                              backgroundColor: isSelected
                                ? isDark
                                  ? "rgba(53, 214, 160, 0.16)"
                                  : "#DDF4EA"
                                : isDark
                                ? "#121F1B"
                                : "#F7F9F8",
                              borderColor: isSelected
                                ? colors.primary
                                : isDark
                                ? "#294039"
                                : "#D8E0DC",
                            },
                          ]}
                          onPress={() => setTime(item)}
                        >
                          <Text
                            style={[
                              styles.chipText,
                              {
                                color: isSelected
                                  ? colors.primary
                                  : isDark
                                  ? "#8FA09A"
                                  : "#5E6964",
                              },
                            ]}
                          >
                            {item}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>

                  {time === "Custom Time" && (
                    <View
                      style={{
                        marginTop: 10,
                        padding: 12,
                        borderRadius: 14,
                        borderWidth: 1,
                        backgroundColor: isDark ? "#121F1B" : "#F7F9F8",
                        borderColor: isDark ? "#294039" : "#D8E0DC",
                      }}
                    >
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "center",
                          gap: 10,
                        }}
                      >
                        {/* Hour Stepper */}
                        <View style={{ alignItems: "center" }}>
                          <TouchableOpacity
                            onPress={() => setCustomHour((h) => (h >= 12 ? 1 : h + 1))}
                            style={{ padding: 6 }}
                          >
                            <Ionicons name="chevron-up" size={18} color={colors.primary} />
                          </TouchableOpacity>
                          <View
                            style={{
                              minWidth: 52,
                              paddingVertical: 6,
                              borderRadius: 10,
                              borderWidth: 1,
                              borderColor: isDark ? "#294039" : "#D8E0DC",
                              backgroundColor: isDark ? "#0E1714" : "#FFFFFF",
                              alignItems: "center",
                            }}
                          >
                            <Text
                              style={{
                                fontSize: 18,
                                fontFamily: Typography.bold,
                                color: isDark ? "#F1F7F4" : "#101513",
                              }}
                            >
                              {String(customHour).padStart(2, "0")}
                            </Text>
                          </View>
                          <TouchableOpacity
                            onPress={() => setCustomHour((h) => (h <= 1 ? 12 : h - 1))}
                            style={{ padding: 6 }}
                          >
                            <Ionicons name="chevron-down" size={18} color={colors.primary} />
                          </TouchableOpacity>
                        </View>

                        <Text
                          style={{
                            fontSize: 20,
                            fontFamily: Typography.bold,
                            color: isDark ? "#8FA09A" : "#5E6964",
                          }}
                        >
                          :
                        </Text>

                        {/* Minute Stepper */}
                        <View style={{ alignItems: "center" }}>
                          <TouchableOpacity
                            onPress={() => setCustomMinute((m) => (m + 1) % 60)}
                            style={{ padding: 6 }}
                          >
                            <Ionicons name="chevron-up" size={18} color={colors.primary} />
                          </TouchableOpacity>
                          <View
                            style={{
                              minWidth: 52,
                              paddingVertical: 6,
                              borderRadius: 10,
                              borderWidth: 1,
                              borderColor: isDark ? "#294039" : "#D8E0DC",
                              backgroundColor: isDark ? "#0E1714" : "#FFFFFF",
                              alignItems: "center",
                            }}
                          >
                            <Text
                              style={{
                                fontSize: 18,
                                fontFamily: Typography.bold,
                                color: isDark ? "#F1F7F4" : "#101513",
                              }}
                            >
                              {String(customMinute).padStart(2, "0")}
                            </Text>
                          </View>
                          <TouchableOpacity
                            onPress={() => setCustomMinute((m) => (m - 1 + 60) % 60)}
                            style={{ padding: 6 }}
                          >
                            <Ionicons name="chevron-down" size={18} color={colors.primary} />
                          </TouchableOpacity>
                        </View>

                        {/* AM / PM Toggle */}
                        <View style={{ gap: 6, marginLeft: 4 }}>
                          {(["AM", "PM"] as const).map((p) => {
                            const active = customPeriod === p;
                            return (
                              <TouchableOpacity
                                key={p}
                                onPress={() => setCustomPeriod(p)}
                                style={{
                                  paddingHorizontal: 12,
                                  paddingVertical: 6,
                                  borderRadius: 8,
                                  borderWidth: 1,
                                  borderColor: active
                                    ? colors.primary
                                    : isDark
                                    ? "#294039"
                                    : "#D8E0DC",
                                  backgroundColor: active
                                    ? colors.primary
                                    : isDark
                                    ? "#0E1714"
                                    : "#FFFFFF",
                                }}
                              >
                                <Text
                                  style={{
                                    fontSize: 12,
                                    fontFamily: Typography.bold,
                                    color: active
                                      ? isDark
                                        ? "#080C0B"
                                        : "#FFFFFF"
                                      : isDark
                                      ? "#8FA09A"
                                      : "#5E6964",
                                  }}
                                >
                                  {p}
                                </Text>
                              </TouchableOpacity>
                            );
                          })}
                        </View>
                      </View>

                      <View
                        style={{
                          flexDirection: "row",
                          justifyContent: "center",
                          gap: 8,
                          marginTop: 8,
                        }}
                      >
                        {[0, 15, 30, 45].map((minVal) => {
                          const active = customMinute === minVal;
                          return (
                            <TouchableOpacity
                              key={minVal}
                              onPress={() => setCustomMinute(minVal)}
                              style={{
                                paddingHorizontal: 10,
                                paddingVertical: 4,
                                borderRadius: 999,
                                borderWidth: 1,
                                borderColor: active
                                  ? colors.primary
                                  : isDark
                                  ? "#294039"
                                  : "#D8E0DC",
                                backgroundColor: active
                                  ? isDark
                                    ? "rgba(53,214,160,0.16)"
                                    : "#DDF4EA"
                                  : "transparent",
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: 11,
                                  fontFamily: Typography.semiBold,
                                  color: active
                                    ? colors.primary
                                    : isDark
                                    ? "#8FA09A"
                                    : "#5E6964",
                                }}
                              >
                                :{String(minVal).padStart(2, "0")}
                              </Text>
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    </View>
                  )}

                  {/* Agenda Notes */}
                  <Text
                    style={[
                      styles.sectionLabel,
                      { color: isDark ? "#8FA09A" : "#5E6964" },
                    ]}
                  >
                    Notes & Agenda (optional)
                  </Text>
                  <TextInput
                    style={[
                      styles.textArea,
                      {
                        backgroundColor: isDark ? "#121F1B" : "#F7F9F8",
                        borderColor: isDark ? "#294039" : "#D8E0DC",
                        color: isDark ? "#F1F7F4" : "#101513",
                      },
                    ]}
                    placeholder="Specific questions or items to review..."
                    placeholderTextColor={isDark ? "#65756F" : "#87928D"}
                    multiline
                    numberOfLines={2}
                    value={notes}
                    onChangeText={setNotes}
                    textAlignVertical="top"
                  />

                  {/* Schedule Button */}
                  <TouchableOpacity
                    style={[
                      styles.scheduleButton,
                      { backgroundColor: colors.primary, marginTop: 18 },
                    ]}
                    onPress={handleSave}
                    activeOpacity={0.8}
                  >
                    <Text
                      style={[
                        styles.scheduleButtonText,
                        { color: isDark ? "#080C0B" : "#FFFFFF" },
                      ]}
                    >
                      Confirm Schedule
                    </Text>
                  </TouchableOpacity>
                </ScrollView>
              </View>
            </TouchableWithoutFeedback>
          </View>
        </TouchableWithoutFeedback>
      </KeyboardAvoidingView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  keyboardContainer: {
    flex: 1,
  },
  backdrop: {
    flex: 1,
    justifyContent: "flex-end",
  },
  sheet: {
    width: "100%",
    maxWidth: 480,
    alignSelf: "center",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderWidth: 1,
    borderBottomWidth: 0,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 36,
    maxHeight: "85%",
  },
  handle: {
    width: 38,
    height: 4,
    borderRadius: 2,
    alignSelf: "center",
    marginBottom: 16,
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: 16,
  },
  title: {
    fontSize: 20,
    fontFamily: Typography.bold,
    letterSpacing: -0.3,
  },
  subtitle: {
    fontSize: FontSizes.caption,
    fontFamily: Typography.regular,
    marginTop: 2,
  },
  sectionLabel: {
    fontSize: FontSizes.caption,
    fontFamily: Typography.semiBold,
    marginBottom: 8,
    marginTop: 10,
    textTransform: "uppercase",
    letterSpacing: 0.4,
  },
  chipRow: {
    flexDirection: "row",
    marginBottom: 8,
  },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    marginRight: 8,
  },
  gridRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginBottom: 8,
  },
  gridChip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
  },
  chipText: {
    fontSize: FontSizes.bodySmall,
    fontFamily: Typography.medium,
  },
  textArea: {
    height: 64,
    borderWidth: 1,
    borderRadius: 12,
    padding: 10,
    fontSize: FontSizes.bodySmall,
    fontFamily: Typography.regular,
    marginBottom: 18,
  },
  scheduleButton: {
    height: 48,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 6,
  },
  scheduleButtonText: {
    fontSize: FontSizes.button,
    fontFamily: Typography.semiBold,
  },
});
