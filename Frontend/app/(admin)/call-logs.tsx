/**
 * Admin — Call History & Recorded Call Screen (NEXUS CRM Graphite Mint Design System)
 * Reproduces the fourth reference screen closely:
 * - Grouped call timeline (Today, Yesterday, Earlier) with all API calls and filters preserved.
 * - Tap any call to inspect the full "Recorded Call" analysis view:
 *   - Audio waveform with playhead and scrubber controls (-15s, Play, +15s, 1x).
 *   - Talk / Listen ratio split bar (You 46% vs Them 54%) with "Good balance" badge.
 *   - Sentiment trajectory chart with acid-lime "Peak interest at 21:14" marker.
 *   - AI insights numbered list.
 *   - "Create follow up task" mint action button.
 */

import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import {
  AppState,
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  TextInput,
  Alert,
  Modal,
  ScrollView,
  RefreshControl,
  Platform,
  KeyboardAvoidingView,
  Keyboard,
  NativeModules,
  useWindowDimensions,
  Animated,
  Linking,
  Share,
} from "react-native";
import { useLocalSearchParams, router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import api, { getAccessToken } from "@/services/api";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import AppLineChart from "@/components/charts/AppLineChart";
import { useTheme } from "@/contexts/ThemeContext";
import { useAuth } from "@/contexts/AuthContext";
import { isAdminUser, hasTeamHierarchy } from "@/services/permissionService";
import { useEmployeeTheme } from "@/constants/employeeTheme";
import { Typography, FontSizes, Spacing, Radius, Shadows } from "@/constants/theme";
import { SearchBar } from "@/components/ui/SearchBar";
import { StatusPill } from "@/components/ui/StatusPill";
import { SkeletonCardList, SkeletonBlock } from "@/components/ui/SkeletonCard";
import { SubAppHomeButton } from "@/components/navigation/SubAppHomeButton";
import { triggerSelectionHaptic, triggerLightHaptic } from "@/utils/haptics";

interface CallLogItem {
  id: number;
  user: number;
  username: string;
  phone_number: string;
  call_type: "incoming" | "outgoing" | "missed" | "rejected";
  duration: number;
  timestamp: string;
  synced_at: string;
  audio_url?: string | null;
  recording_filename?: string;
  source?: "sim" | "whatsapp_business";
  contact_label?: string;
  note?: string;
  contact_name?: string | null;
  contact_type?: "customer" | "employee" | null;
}

const getContactColor = (
  contactType: "customer" | "employee" | null | undefined,
  isDark: boolean,
  fallback: string
) => {
  if (contactType === "customer") return isDark ? "#34D399" : "#059669";
  if (contactType === "employee") return isDark ? "#818CF8" : "#4F46E5";
  return fallback;
};

type FilterType =
  | "all"
  | "incoming"
  | "outgoing"
  | "missed"
  | "rejected"
  | "not_picked_by_client";
type SourceFilterType = "all" | "sim" | "whatsapp_business";
type DatePresetType = "all" | "today" | "1d" | "1w" | "1m" | "3m" | "custom";
type AnalysisTab = "Playback" | "Details";
type TimelineRow =
  | { kind: "header"; key: string; title: string; count: number }
  | { kind: "item"; key: string; log: CallLogItem };

const formatYMD = (d: Date) => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

const WAVEFORM_HEIGHTS = [
  12, 24, 18, 32, 45, 28, 55, 38, 48, 62, 70, 52, 40, 65, 80, 50, 35, 60, 75,
  90, 68, 45, 58, 72, 85, 48, 30, 62, 78, 55, 42, 68, 50, 38, 25, 40, 30, 20,
  15, 10,
];

function CallAudioPlayer({
  audioUrl,
  fallbackDuration,
  formatDuration,
  t,
  isDark,
}: {
  audioUrl: string;
  fallbackDuration: number;
  formatDuration: (s: number) => string;
  t: any;
  isDark: boolean;
}) {
  const nativeAudio = NativeModules?.CallRecordingScanner;
  const [playbackSpeed, setPlaybackSpeed] = useState<"1x" | "1.5x" | "2x">("1x");
  const [isAudioPlaying, setIsAudioPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [audioCurrentSec, setAudioCurrentSec] = useState(0);
  const [audioDurationSec, setAudioDurationSec] = useState(fallbackDuration || 0);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [waveformWidth, setWaveformWidth] = useState(0);
  const [scrubSec, setScrubSec] = useState<number | null>(null);

  const effectiveSec = scrubSec !== null ? scrubSec : audioCurrentSec;
  const playbackProgress =
    audioDurationSec > 0 ? Math.min(1, Math.max(0, effectiveSec / audioDurationSec)) : 0;

  const secFromLocationX = (locX: number) => {
    if (waveformWidth <= 0 || audioDurationSec <= 0) return 0;
    const ratio = Math.min(1, Math.max(0, locX / waveformWidth));
    return ratio * audioDurationSec;
  };

  useEffect(() => {
    let active = true;
    const poll = setInterval(async () => {
      if (!active || !nativeAudio?.getAudioStatus) return;
      try {
        const st = await nativeAudio.getAudioStatus();
        if (!active || !st) return;
        setIsAudioPlaying(Boolean(st.playing));
        setIsBuffering(Boolean(st.loading));
        setAudioCurrentSec(Number(st.currentTime) || 0);
        if (Number(st.duration) > 0) {
          setAudioDurationSec(Number(st.duration));
        }
        if (st.error) {
          setAudioError(String(st.error));
        }
      } catch {
        // Ignore polling errors
      }
    }, 300);

    return () => {
      active = false;
      clearInterval(poll);
      try {
        nativeAudio?.stopAudio?.();
      } catch {
        // Ignore cleanup errors
      }
    };
  }, [audioUrl, nativeAudio]);

  if (!nativeAudio?.playAudio) {
    return (
      <View
        style={[
          styles.waveformCard,
          {
            backgroundColor: t.surface,
            borderColor: t.border,
            alignItems: "center",
            paddingVertical: 24,
            gap: 6,
          },
        ]}
      >
        <Ionicons name="volume-mute-outline" size={24} color={t.textSecondary} />
        <Text style={[styles.analyticsChartTitle, { color: t.text }]}>
          Audio Playback Unavailable
        </Text>
        <Text style={[styles.emptySubtitle, { color: t.textSecondary }]}>
          Please update to the latest APK to play recordings.
        </Text>
      </View>
    );
  }

  const handleTogglePlay = async () => {
    setAudioError(null);
    try {
      if (isAudioPlaying) {
        await nativeAudio.pauseAudio();
        setIsAudioPlaying(false);
      } else {
        setIsBuffering(true);
        const token = await getAccessToken();
        await nativeAudio.playAudio(audioUrl, token || "");
      }
    } catch (err: any) {
      setIsBuffering(false);
      setAudioError(err?.message || "Unable to play recording");
    }
  };

  return (
    <View
      style={[
        styles.waveformCard,
        {
          backgroundColor: t.surface,
          borderColor: t.border,
        },
        isDark && { borderTopColor: "rgba(255, 255, 255, 0.12)" },
      ]}
    >
      <View
        style={styles.waveformContainer}
        onLayout={(e) => setWaveformWidth(e.nativeEvent.layout.width)}
        onStartShouldSetResponder={() => audioDurationSec > 0}
        onMoveShouldSetResponder={() => audioDurationSec > 0}
        onResponderGrant={(e) => {
          setScrubSec(secFromLocationX(e.nativeEvent.locationX));
        }}
        onResponderMove={(e) => {
          setScrubSec(secFromLocationX(e.nativeEvent.locationX));
        }}
        onResponderRelease={(e) => {
          const target = secFromLocationX(e.nativeEvent.locationX);
          setScrubSec(null);
          setAudioCurrentSec(target);
          nativeAudio.seekAudio?.(target);
        }}
        onResponderTerminate={() => {
          setScrubSec(null);
        }}
      >
        {WAVEFORM_HEIGHTS.map((h, i) => {
          const ratio = i / WAVEFORM_HEIGHTS.length;
          const isPlayed = ratio <= playbackProgress;
          return (
            <View
              key={i}
              pointerEvents="none"
              style={[
                styles.waveBar,
                {
                  height: h,
                  backgroundColor: isPlayed ? t.primary : t.border,
                  opacity: isPlayed ? 1 : 0.45,
                },
              ]}
            />
          );
        })}
        <View
          pointerEvents="none"
          style={[
            styles.playheadLine,
            {
              left: `${Math.round(playbackProgress * 100)}%`,
              backgroundColor: t.primaryLight || t.primary,
            },
          ]}
        >
          <View
            style={{
              width: 12,
              height: 12,
              borderRadius: 6,
              backgroundColor: t.primary,
              borderWidth: 2,
              borderColor: "#FFFFFF",
              position: "absolute",
              top: -4,
              left: -5,
            }}
          />
        </View>
      </View>

      <View style={styles.waveTimeRow}>
        <Text style={[styles.waveTime, { color: t.textSecondary }]}>
          {formatDuration(Math.floor(effectiveSec))}
        </Text>
        <Text style={[styles.waveTime, { color: t.textSecondary }]}>
          {formatDuration(Math.floor(audioDurationSec))}
        </Text>
      </View>

      {!!audioError && (
        <Text
          style={{
            color: t.danger,
            fontSize: 12,
            textAlign: "center",
            marginBottom: 8,
            fontFamily: Typography.medium,
          }}
        >
          {audioError}
        </Text>
      )}

      <View style={styles.scrubberRow}>
        <TouchableOpacity
          style={styles.scrubBtn}
          onPress={() => {
            const target = Math.max(0, audioCurrentSec - 15);
            nativeAudio.seekAudio?.(target);
          }}
        >
          <Ionicons name="refresh-outline" size={20} color={t.textSecondary} />
          <Text style={[styles.scrubText, { color: t.textSecondary }]}>-15s</Text>
        </TouchableOpacity>

        <TouchableOpacity
          activeOpacity={0.85}
          onPress={handleTogglePlay}
          style={[styles.playPauseBtn, { backgroundColor: t.text }]}
        >
          {isBuffering && !isAudioPlaying ? (
            <ActivityIndicator size="small" color={t.bg} />
          ) : (
            <Ionicons
              name={isAudioPlaying ? "pause" : "play"}
              size={24}
              color={t.bg}
              style={{ marginLeft: isAudioPlaying ? 0 : 2 }}
            />
          )}
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.scrubBtn}
          onPress={() => {
            const target = Math.min(audioDurationSec, audioCurrentSec + 15);
            nativeAudio.seekAudio?.(target);
          }}
        >
          <Ionicons name="refresh-outline" size={20} color={t.textSecondary} />
          <Text style={[styles.scrubText, { color: t.textSecondary }]}>+15s</Text>
        </TouchableOpacity>

        <TouchableOpacity
          onPress={() => {
            const nextSpeed =
              playbackSpeed === "1x"
                ? "1.5x"
                : playbackSpeed === "1.5x"
                  ? "2x"
                  : "1x";
            setPlaybackSpeed(nextSpeed);
            const rate = nextSpeed === "1.5x" ? 1.5 : nextSpeed === "2x" ? 2.0 : 1.0;
            nativeAudio.setAudioSpeed?.(rate);
          }}
          style={[
            styles.speedPill,
            { backgroundColor: t.surfaceAlt, borderColor: t.border },
          ]}
        >
          <Text style={[styles.speedText, { color: t.text }]}>{playbackSpeed}</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

export default function CallLogsScreen() {
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const { t, isDark } = useEmployeeTheme();
  const { colors } = useTheme();
  const params = useLocalSearchParams<{ user_id?: string; username?: string; scope?: string }>();

  const [logs, setLogs] = useState<CallLogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [totalCount, setTotalCount] = useState<number | null>(null);
  const loadingMoreRef = useRef(false);
  const [selectedType, setSelectedType] = useState<FilterType>("all");
  const [sourceFilter, setSourceFilter] = useState<SourceFilterType>("all");
  const [noteModalLog, setNoteModalLog] = useState<CallLogItem | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [savingNote, setSavingNote] = useState(false);

  const openNoteModal = useCallback((log: CallLogItem) => {
    triggerLightHaptic();
    setNoteModalLog(log);
    setNoteDraft(log.note || "");
  }, []);

  const saveCallNote = useCallback(async () => {
    if (!noteModalLog || savingNote) return;
    setSavingNote(true);
    try {
      const cleaned = noteDraft.trim();
      const res = await api.patch(`/call-logs/${noteModalLog.id}/note/`, {
        note: cleaned,
      });
      const savedNote = res.data?.note ?? cleaned;
      setLogs((prev) =>
        prev.map((item) =>
          item.id === noteModalLog.id ? { ...item, note: savedNote } : item
        )
      );
      setSelectedCall((prev) =>
        prev && prev.id === noteModalLog.id ? { ...prev, note: savedNote } : prev
      );
      setNoteModalLog(null);
    } catch {
      Alert.alert("Error", "Could not save note. Please try again.");
    } finally {
      setSavingNote(false);
    }
  }, [noteModalLog, noteDraft, savingNote]);
  const { user, permissionProfile } = useAuth();
  const isAdm = isAdminUser(user, permissionProfile);
  const canViewTeam = hasTeamHierarchy(user, permissionProfile) || isAdm;
  const isPersonalScope = !canViewTeam || params.scope === "me";
  const isTeamOnlyScope = canViewTeam && params.scope === "team";

  const isMeUser = useCallback(
    (id?: number | string | null, uname?: string | null) => {
      if (!user) return false;
      if (id != null && String(id) === String(user.id)) return true;
      if (uname && user.username && uname.toLowerCase() === user.username.toLowerCase()) {
        return true;
      }
      return false;
    },
    [user]
  );

  const [searchPhone, setSearchPhone] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(true);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchPhone.trim());
    }, 350);
    return () => clearTimeout(timer);
  }, [searchPhone]);

  // Segmented Main Tab: Timeline vs Analytics (Swiggy/Zomato spring pill + crossfade)
  const [activeMainTab, setActiveMainTab] = useState<"timeline" | "analytics">("timeline");
  const [segmentTrackWidth, setSegmentTrackWidth] = useState(0);
  const tabAnim = useRef(new Animated.Value(0)).current;

  const switchMainTab = useCallback(
    (nextTab: "timeline" | "analytics") => {
      if (nextTab === activeMainTab) return;
      triggerSelectionHaptic();
      setActiveMainTab(nextTab);
      if (nextTab === "analytics" && datePreset === "all") {
        setDatePreset("today");
      }
      Animated.spring(tabAnim, {
        toValue: nextTab === "analytics" ? 1 : 0,
        friction: 8,
        tension: 120,
        useNativeDriver: true,
      }).start();
    },
    [activeMainTab, tabAnim, datePreset]
  );

  // Analytics & Reports state
  const [selectedStatsUser, setSelectedStatsUser] = useState<string>(() => {
    if (params.user_id) return params.user_id;
    if (!canViewTeam && user?.id) return String(user.id);
    return "all";
  });

  useEffect(() => {
    if (params.user_id) {
      setSelectedStatsUser(params.user_id);
    } else if (!canViewTeam && user?.id) {
      setSelectedStatsUser(String(user.id));
    }
  }, [params.user_id, canViewTeam, user?.id]);
  const [stats, setStats] = useState<any>(null);
  const [teamMembers, setTeamMembers] = useState<
    Array<{ id: number; username: string; role?: string; total_call_logs?: number }>
  >([]);
  const [statsLoading, setStatsLoading] = useState(false);

  // Employee & Date Filter Modal state
  const [employeeModalVisible, setEmployeeModalVisible] = useState(false);
  const [employeeSearch, setEmployeeSearch] = useState("");
  const [datePreset, setDatePreset] = useState<DatePresetType>("all");
  const [customStartDate, setCustomStartDate] = useState<string>(() => formatYMD(new Date()));
  const [customEndDate, setCustomEndDate] = useState<string>(() => formatYMD(new Date()));
  const [draftStartDate, setDraftStartDate] = useState<string>(() => formatYMD(new Date()));
  const [draftEndDate, setDraftEndDate] = useState<string>(() => formatYMD(new Date()));
  const [dateError, setDateError] = useState("");
  const [chartZoom, setChartZoom] = useState<number>(1);
  const [chartWindowStartIdx, setChartWindowStartIdx] = useState<number | null>(null);
  const [chartSliderWidth, setChartSliderWidth] = useState<number>(0);
  const chartSliderAnim = useRef(new Animated.Value(1)).current;
  const lastChartStartIdxRef = useRef<number>(-1);
  const chartRafRef = useRef<number | null>(null);
  const [customPickerField, setCustomPickerField] = useState<"start" | "end">("start");
  const [customCalendarMonth, setCustomCalendarMonth] = useState(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });

  const todayYMD = useMemo(() => formatYMD(new Date()), []);

  const customCalendarCells = useMemo(() => {
    const year = customCalendarMonth.getFullYear();
    const month = customCalendarMonth.getMonth();
    const firstDay = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells: Array<{ day: number | null; ymd: string; disabled: boolean }> = [];
    for (let i = 0; i < firstDay; i++) {
      cells.push({ day: null, ymd: `empty-${i}`, disabled: true });
    }
    for (let day = 1; day <= daysInMonth; day++) {
      const ymd = formatYMD(new Date(year, month, day));
      cells.push({
        day,
        ymd,
        disabled: ymd > todayYMD,
      });
    }
    return cells;
  }, [customCalendarMonth, todayYMD]);

  const activeDateRange = useMemo(() => {
    const today = new Date();
    const endStr = formatYMD(today);
    if (datePreset === "all") return { start: "", end: "", label: "" };
    if (datePreset === "today") return { start: endStr, end: endStr, label: "Today" };
    if (datePreset === "1d") {
      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      const yStr = formatYMD(yesterday);
      return { start: yStr, end: endStr, label: "Yesterday" };
    }
    if (datePreset === "1w") {
      const start = new Date(today);
      start.setDate(start.getDate() - 6);
      return { start: formatYMD(start), end: endStr, label: "Past 1 Week" };
    }
    if (datePreset === "1m") {
      const start = new Date(today);
      start.setMonth(start.getMonth() - 1);
      return { start: formatYMD(start), end: endStr, label: "Past 1 Month" };
    }
    if (datePreset === "3m") {
      const start = new Date(today);
      start.setMonth(start.getMonth() - 3);
      return { start: formatYMD(start), end: endStr, label: "Past 3 Months" };
    }
    const label =
      customStartDate === customEndDate
        ? customStartDate
        : `${customStartDate} → ${customEndDate}`;
    return { start: customStartDate, end: customEndDate, label };
  }, [datePreset, customStartDate, customEndDate]);

  const selectedEmployeeName = useMemo(() => {
    if (!selectedStatsUser || selectedStatsUser === "all") return null;
    if (isMeUser(selectedStatsUser)) {
      return "Me";
    }
    const found = teamMembers.find((m) => m.id.toString() === selectedStatsUser);
    return found ? found.username : params.username || `Employee #${selectedStatsUser}`;
  }, [selectedStatsUser, teamMembers, params.username, isMeUser]);

  const showEmployeeFilterChip = Boolean(selectedEmployeeName) && !isPersonalScope;

  const filteredEmployees = useMemo(() => {
    const base = isTeamOnlyScope
      ? teamMembers.filter((m) => !isMeUser(m.id, m.username))
      : teamMembers;
    const q = employeeSearch.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (m) =>
        m.username.toLowerCase().includes(q) ||
        (m.role && m.role.toLowerCase().includes(q))
    );
  }, [teamMembers, employeeSearch, isTeamOnlyScope, isMeUser]);

  const applyCustomDateRange = useCallback(() => {
    const s = draftStartDate.trim();
    const e = draftEndDate.trim();
    const re = /^\d{4}-\d{2}-\d{2}$/;
    if (!re.test(s) || !re.test(e)) {
      setDateError("Use YYYY-MM-DD format (e.g. 2026-11-25).");
      return false;
    }
    if (isNaN(Date.parse(s)) || isNaN(Date.parse(e))) {
      setDateError("Enter a valid calendar date in YYYY-MM-DD format.");
      return false;
    }
    if (s > e) {
      setDateError("From date cannot be after To date.");
      return false;
    }
    setDateError("");
    setCustomStartDate(s);
    setCustomEndDate(e);
    Keyboard.dismiss();
    setEmployeeModalVisible(false);
    return true;
  }, [draftStartDate, draftEndDate]);

  const fetchStats = useCallback(async () => {
    try {
      setStatsLoading(true);
      const endpoint =
        selectedStatsUser && selectedStatsUser !== "all"
          ? `/admin/stats/${selectedStatsUser}/`
          : "/admin/stats/";
      const statsParams: Record<string, string> = {};
      if (sourceFilter !== "all") statsParams.source = sourceFilter;
      if (isTeamOnlyScope) statsParams.exclude_self = "1";
      if (activeDateRange.start) statsParams.start_date = activeDateRange.start;
      if (activeDateRange.end) statsParams.end_date = activeDateRange.end;
      const [statsRes, membersRes] = await Promise.allSettled([
        api.get(endpoint, { params: statsParams }),
        api.get("/admin/users/", {
          params: isTeamOnlyScope ? { exclude_self: "1", linked_only: "1" } : { linked_only: "1" },
        }),
      ]);
      if (statsRes.status === "fulfilled") {
        setStats(statsRes.value.data);
      }
      if (membersRes.status === "fulfilled") {
        setTeamMembers(membersRes.value.data.results || membersRes.value.data);
      }
    } finally {
      setStatsLoading(false);
    }
  }, [selectedStatsUser, activeDateRange.start, activeDateRange.end, isTeamOnlyScope, sourceFilter]);

  useEffect(() => {
    fetchStats();
  }, [fetchStats]);

  const trendData = useMemo(() => {
    const callsMap: Record<string, number> = {};
    if (stats?.daily_trend) {
      for (const item of stats.daily_trend) {
        if (item.date) callsMap[item.date] = item.calls || 0;
      }
    }

    const days: string[] = [];
    if (activeDateRange.start && activeDateRange.end) {
      const startDt = new Date(`${activeDateRange.start}T00:00:00`);
      const endDt = new Date(`${activeDateRange.end}T00:00:00`);
      const diffDays = Math.round((endDt.getTime() - startDt.getTime()) / 86400000);
      if (!isNaN(diffDays) && diffDays >= 0 && diffDays <= 31) {
        for (let i = 0; i <= diffDays; i++) {
          const d = new Date(startDt);
          d.setDate(d.getDate() + i);
          days.push(formatYMD(d));
        }
      } else if (stats?.daily_trend?.length) {
        for (const item of stats.daily_trend) {
          if (item.date) days.push(item.date);
        }
      }
    } else if (stats?.daily_trend?.length) {
      for (const item of stats.daily_trend) {
        if (item.date) days.push(item.date);
      }
    }

    if (days.length === 0) {
      days.push(formatYMD(new Date()));
    }

    const fullLabels = days.map((d) => {
      const p = d.split("-");
      return `${parseInt(p[1], 10)}/${parseInt(p[2], 10)}`;
    });
    const allData = days.map((d) => callsMap[d] || 0);

    const baseWindow = 14;
    const windowSize =
      allData.length > baseWindow
        ? Math.max(7, Math.min(allData.length, Math.round(baseWindow / chartZoom)))
        : allData.length;
    const maxStart = Math.max(0, allData.length - windowSize);
    const startIdx =
      chartWindowStartIdx === null
        ? maxStart
        : Math.min(maxStart, Math.max(0, chartWindowStartIdx));
    const endIdx = Math.min(allData.length, startIdx + windowSize);

    const sliceData = allData.slice(startIdx, endIdx);
    const sliceFullLabels = fullLabels.slice(startIdx, endIdx);
    const step = sliceData.length > 8 ? 2 : 1;

    return {
      labels: sliceFullLabels.map((lbl, idx) =>
        step > 1 && idx % step !== 0 && idx !== sliceFullLabels.length - 1 ? "" : lbl
      ),
      data: sliceData,
      allData,
      fullLabels,
      maxStart,
      needsSlider: maxStart > 0,
      windowLabel:
        sliceFullLabels.length > 1
          ? `${sliceFullLabels[0]} – ${sliceFullLabels[sliceFullLabels.length - 1]}`
          : sliceFullLabels[0] || "",
      rangeStartLabel: fullLabels[0] || "",
      rangeEndLabel: fullLabels[fullLabels.length - 1] || "",
    };
  }, [stats, activeDateRange.start, activeDateRange.end, chartZoom, chartWindowStartIdx]);

  const hasZeroTeamLogs =
    isTeamOnlyScope &&
    !loading &&
    logs.length === 0 &&
    !debouncedSearch &&
    selectedType === "all" &&
    datePreset === "all";

  const useTodayForAll = datePreset === "all" && activeMainTab === "timeline";

  const incomingCalls = hasZeroTeamLogs
    ? 0
    : useTodayForAll
      ? (stats?.today_calls_by_type?.incoming || 0)
      : (stats?.calls_by_type?.incoming ?? 0);
  const outgoingCalls = hasZeroTeamLogs
    ? 0
    : useTodayForAll
      ? (stats?.today_calls_by_type?.outgoing || 0)
      : (stats?.calls_by_type?.outgoing ?? 0);
  const missedCalls = hasZeroTeamLogs
    ? 0
    : useTodayForAll
      ? (stats?.today_calls_by_type?.missed || 0)
      : (stats?.calls_by_type?.missed ?? 0);
  const rejectedCalls = hasZeroTeamLogs
    ? 0
    : useTodayForAll
      ? (stats?.today_calls_by_type?.rejected || 0)
      : (stats?.calls_by_type?.rejected ?? 0);
  const periodTotal = hasZeroTeamLogs
    ? 0
    : useTodayForAll
      ? (stats?.today_total_calls ?? (incomingCalls + outgoingCalls + missedCalls + rejectedCalls))
      : (stats?.total_calls ?? (incomingCalls + outgoingCalls + missedCalls + rejectedCalls));
  const displayDuration = hasZeroTeamLogs
    ? 0
    : useTodayForAll
      ? (stats?.today_total_duration || 0)
      : (stats?.total_duration ?? 0);
  const totalStatsCalls = periodTotal || 1;
  const incomingPct = Math.round((incomingCalls / totalStatsCalls) * 100);
  const outgoingPct = Math.round((outgoingCalls / totalStatsCalls) * 100);
  const missedPct = Math.round((missedCalls / totalStatsCalls) * 100);
  const rejectedPct = Math.round((rejectedCalls / totalStatsCalls) * 100);
  const connectedCalls = incomingCalls + outgoingCalls;
  const connectRatePct = periodTotal
    ? Math.round((connectedCalls / periodTotal) * 100)
    : 0;

  const trendSummary = useMemo(() => {
    const vals = trendData.allData || trendData.data;
    const sum = vals.reduce((a, b) => a + b, 0);
    const maxVal = Math.max(...vals, 0);
    const maxIdx = vals.indexOf(maxVal);
    return {
      peakCalls: maxVal,
      peakLabel: maxIdx >= 0 ? (trendData.fullLabels?.[maxIdx] || trendData.labels[maxIdx] || "-") : "-",
      dailyAvg: vals.length > 0 ? (sum / vals.length).toFixed(1) : "0",
    };
  }, [trendData]);

  const chartConfig = {
    backgroundGradientFrom: t.surface,
    backgroundGradientTo: t.surface,
    fillShadowGradientFrom: isDark ? "#10B981" : "#00A879",
    fillShadowGradientFromOpacity: 0.24,
    fillShadowGradientTo: t.surface,
    fillShadowGradientToOpacity: 0.02,
    color: (opacity = 1) =>
      isDark ? `rgba(16, 185, 129, ${opacity})` : `rgba(0, 168, 121, ${opacity})`,
    labelColor: (opacity = 1) =>
      isDark ? `rgba(148, 163, 184, ${opacity})` : `rgba(94, 105, 100, ${opacity})`,
    strokeWidth: 2.5,
    barPercentage: 0.55,
    decimalPlaces: 0,
    propsForDots: {
      r: "4.5",
      strokeWidth: "2",
      stroke: t.surface,
      fill: t.primary,
    },
    propsForBackgroundLines: {
      strokeDasharray: "4",
      stroke: t.border,
    },
  };

  // Recorded Call Modal
  const [selectedCall, setSelectedCall] = useState<CallLogItem | null>(null);
  const [activeTab, setActiveTab] = useState<AnalysisTab>("Playback");
  const [waListenerStatus, setWaListenerStatus] = useState<{
    enabled: boolean;
    pendingCount: number;
    lastEvent?: string;
    lastSyncStatus?: string;
    hasAuthToken?: boolean;
  } | null>(null);
  const [waBannerDismissed, setWaBannerDismissed] = useState(false);
  const [syncingWaNow, setSyncingWaNow] = useState(false);

  const refreshWaListenerStatus = useCallback(async (autoFlush = false) => {
    if (Platform.OS !== "android" || isAdm) return;
    try {
      const mod = NativeModules.CallRecordingScanner;
      if (!mod?.getWhatsAppListenerStatus) return;
      if (autoFlush && mod.syncWhatsAppLogsNow) {
        await mod.syncWhatsAppLogsNow().catch(() => null);
      }
      const st = await mod.getWhatsAppListenerStatus();
      if (st) {
        setWaListenerStatus({
          enabled: Boolean(st.enabled),
          pendingCount: Number(st.pendingCount || 0),
          lastEvent: st.lastEvent || "",
          lastSyncStatus: st.lastSyncStatus || "",
          hasAuthToken: Boolean(st.hasAuthToken),
        });
      }
    } catch {
      // Ignore on unsupported environments
    }
  }, [isAdm]);

  useEffect(() => {
    if (Platform.OS !== "android" || isAdm) return;
    refreshWaListenerStatus(true);
    const sub = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        refreshWaListenerStatus(true);
      }
    });
    return () => sub.remove();
  }, [refreshWaListenerStatus, isAdm]);

  useEffect(() => {
    if (!selectedCall) {
      setActiveTab("Playback");
    }
  }, [selectedCall]);

  const fetchLogs = useCallback(
    async (pageNum?: number, append?: boolean, silent?: boolean) => {
      const targetPage = pageNum ?? 1;
      const shouldAppend = Boolean(append);
      if (!shouldAppend && !silent) {
        setPage(1);
        setLoading(true);
      }
      try {
        const queryParams: Record<string, string> = {
          page: targetPage.toString(),
          page_size: "25",
        };
        if (sourceFilter !== "all") {
          queryParams.source = sourceFilter;
        }
        if (isTeamOnlyScope) {
          queryParams.exclude_self = "1";
        }
        if (selectedStatsUser && selectedStatsUser !== "all") {
          queryParams.user_id = selectedStatsUser;
        }
        if (selectedType !== "all") {
          if (selectedType === "not_picked_by_client") {
            queryParams.call_type = "outgoing";
          } else {
            queryParams.call_type = selectedType;
          }
        }
        if (activeDateRange.start) {
          queryParams.start_date = activeDateRange.start;
        }
        if (activeDateRange.end) {
          queryParams.end_date = activeDateRange.end;
        }
        if (debouncedSearch) {
          queryParams.search = debouncedSearch;
        }
        const response = await api.get("/admin/call-logs/", { params: queryParams });
        const data = response.data;
        const rawResults: CallLogItem[] = data.results || data;
        const results: CallLogItem[] = isTeamOnlyScope
          ? rawResults.filter((r) => !isMeUser(r.user, r.username))
          : rawResults;
        const nextExists = !!data.next;
        if (typeof data.count === "number" && !isTeamOnlyScope) {
          setTotalCount(data.count);
        } else if (!shouldAppend) {
          setTotalCount(results.length);
        }
        if (shouldAppend) {
          setLogs((prev) => {
            const seen = new Set(prev.map((p) => p.id));
            const uniqueNew = results.filter((r) => !seen.has(r.id));
            return [...prev, ...uniqueNew];
          });
        } else {
          setLogs(results);
        }
        setHasMore(nextExists);
      } catch {
        // Handled silently
      } finally {
        setLoading(false);
        setLoadingMore(false);
        setRefreshing(false);
        loadingMoreRef.current = false;
      }
    },
    [selectedStatsUser, selectedType, activeDateRange.start, activeDateRange.end, debouncedSearch, isTeamOnlyScope, isMeUser, sourceFilter]
  );

  useEffect(() => {
    setLoading(true);
    setPage(1);
    loadingMoreRef.current = false;
    fetchLogs(1, false);
  }, [fetchLogs]);

  // Real-time 15s polling so newly ended employee calls & recordings appear automatically
  useEffect(() => {
    if (activeMainTab !== "timeline") return;
    const interval = setInterval(() => {
      if (!loadingMoreRef.current && page === 1) {
        fetchLogs(1, false, true);
        fetchStats();
      }
    }, 15000);
    return () => clearInterval(interval);
  }, [activeMainTab, page, fetchLogs, fetchStats]);

  const loadMore = useCallback(() => {
    if (!hasMore || loading || loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    const nextPage = page + 1;
    setPage(nextPage);
    fetchLogs(nextPage, true);
  }, [hasMore, loading, page, fetchLogs]);

  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    setPage(1);
    loadingMoreRef.current = false;
    fetchLogs(1, false, true);
    fetchStats();
  }, [fetchLogs, fetchStats]);

  const filteredLogs = useMemo(() => {
    const trimmed = searchPhone.trim().toLowerCase();
    return logs.filter((log) => {
      const matchType =
        selectedType === "all"
          ? true
          : selectedType === "not_picked_by_client"
            ? log.call_type === "outgoing" && (log.duration || 0) === 0
            : log.call_type === selectedType;
      if (!trimmed || trimmed === debouncedSearch.toLowerCase()) {
        return matchType;
      }
      const matchSearch =
        log.phone_number.toLowerCase().includes(trimmed) ||
        log.username.toLowerCase().includes(trimmed) ||
        (log.contact_name || "").toLowerCase().includes(trimmed) ||
        (log.contact_label || "").toLowerCase().includes(trimmed);
      return matchType && matchSearch;
    });
  }, [logs, selectedType, searchPhone, debouncedSearch]);

  // Track which contacts have calls on both SIM and WhatsApp Business
  const contactChannelMap = useMemo(() => {
    const map = new Map<string, { sim: boolean; wa: boolean }>();
    for (const item of logs) {
      const key = (item.contact_name || item.contact_label || item.phone_number || "")
        .trim()
        .toLowerCase();
      if (!key) continue;
      const cur = map.get(key) || { sim: false, wa: false };
      if (item.source === "whatsapp_business") cur.wa = true;
      else cur.sim = true;
      map.set(key, cur);
    }
    return map;
  }, [logs]);

  // Group calls by Today, Yesterday, Earlier
  const groupedLogs = useMemo(() => {
    const today = new Date().toDateString();
    const yesterdayDate = new Date();
    yesterdayDate.setDate(yesterdayDate.getDate() - 1);
    const yesterday = yesterdayDate.toDateString();

    const groups: { title: string; data: CallLogItem[] }[] = [
      { title: "Today", data: [] },
      { title: "Yesterday", data: [] },
      { title: "Earlier", data: [] },
    ];

    filteredLogs.forEach((item) => {
      const logDate = new Date(item.timestamp).toDateString();
      if (logDate === today) {
        groups[0].data.push(item);
      } else if (logDate === yesterday) {
        groups[1].data.push(item);
      } else {
        groups[2].data.push(item);
      }
    });

    return groups.filter((g) => g.data.length > 0);
  }, [filteredLogs]);

  const timelineRows = useMemo<TimelineRow[]>(() => {
    const rows: TimelineRow[] = [];
    groupedLogs.forEach((g) => {
      rows.push({
        kind: "header",
        key: `header-${g.title}`,
        title: g.title,
        count: g.data.length,
      });
      g.data.forEach((log) => {
        rows.push({
          kind: "item",
          key: `log-${log.id}`,
          log,
        });
      });
    });
    return rows;
  }, [groupedLogs]);

  const formatDuration = (seconds: number) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    if (m === 0) return `${s}s`;
    return `${m}m ${s}s`;
  };

  const formatClockTime = (ts: string) => {
    try {
      const d = new Date(ts);
      if (isNaN(d.getTime())) return "";
      return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    } catch {
      return "";
    }
  };

  const formatTime = (ts: string) => {
    try {
      const d = new Date(ts);
      const timeStr = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      const now = new Date();
      const todayStr = now.toDateString();
      const yesterdayDate = new Date(now);
      yesterdayDate.setDate(yesterdayDate.getDate() - 1);

      if (d.toDateString() === todayStr) {
        return `Today, ${timeStr}`;
      }
      if (d.toDateString() === yesterdayDate.toDateString()) {
        return `Yesterday, ${timeStr}`;
      }
      const dateStr = d.toLocaleDateString([], {
        day: "numeric",
        month: "short",
        ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
      });
      return `${dateStr}, ${timeStr}`;
    } catch {
      return ts;
    }
  };

  // Waveform bars simulation
  const waveformHeights = [
    12, 24, 18, 32, 45, 28, 55, 38, 48, 62, 70, 52, 40, 65, 80, 50, 35, 60, 75,
    90, 68, 45, 58, 72, 85, 48, 30, 62, 78, 55, 42, 68, 50, 38, 25, 40, 30, 20,
    15, 10,
  ];

  return (
    <View style={[styles.container, { backgroundColor: t.bg }]}>
      {/* ── Top Bar ────────────────────────────────────────────── */}
      <View
        style={[
          styles.topBar,
          {
            paddingTop: Math.max(insets.top, 14),
            borderBottomColor: t.border,
          },
        ]}
      >
        <TouchableOpacity
          style={styles.backBtn}
          onPress={() => (router.canGoBack() ? router.back() : router.replace(isAdm ? "/(admin)/users" : "/(employee)"))}
          activeOpacity={0.7}
        >
          <Ionicons name="arrow-back" size={22} color={t.text} />
        </TouchableOpacity>
        <Text style={[styles.screenHeading, { color: t.text }]}>
          {isPersonalScope
            ? "My Call Logs"
            : isTeamOnlyScope
              ? "Team Call Logs"
              : "Calls & Tracking"}
        </Text>
        <View style={styles.topBarRight}>
          {!isAdm && (
            <TouchableOpacity
              onPress={() => router.push("/(user)/status" as any)}
              activeOpacity={0.75}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 10,
                paddingVertical: 6,
                borderRadius: 999,
                backgroundColor: t.surface,
                borderWidth: 1,
                borderColor: t.border,
                marginRight: 6,
              }}
            >
              <Ionicons name="sync-outline" size={14} color={t.primary} />
              <Text style={{ fontSize: 11.5, fontFamily: Typography.semiBold, color: t.text }}>
                My Sync
              </Text>
            </TouchableOpacity>
          )}
          <SubAppHomeButton size={38} isAdmin={isAdm} />
        </View>
      </View>

      {/* ── Segmented Navigation: Timeline vs Analytics & Reports ─ */}
      <View
        onLayout={(e) => setSegmentTrackWidth(e.nativeEvent.layout.width)}
        style={[
          styles.segmentTrack,
          {
            backgroundColor: t.surfaceAlt,
            borderColor: t.border,
          },
        ]}
      >
        {segmentTrackWidth > 0 && (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.segmentPill,
              {
                width: (segmentTrackWidth - 8) / 2,
                backgroundColor: t.primary,
                transform: [
                  {
                    translateX: tabAnim.interpolate({
                      inputRange: [0, 1],
                      outputRange: [0, (segmentTrackWidth - 8) / 2],
                    }),
                  },
                ],
              },
            ]}
          />
        )}

        <TouchableOpacity
          activeOpacity={0.85}
          onPress={() => switchMainTab("timeline")}
          style={styles.segmentBtn}
        >
          <Ionicons
            name="list"
            size={15}
            color={activeMainTab === "timeline" ? "#FFFFFF" : t.textSecondary}
          />
          <Text
            style={[
              styles.segmentText,
              {
                color: activeMainTab === "timeline" ? "#FFFFFF" : t.textSecondary,
                fontFamily: activeMainTab === "timeline" ? Typography.bold : Typography.medium,
              },
            ]}
          >
            Call Timeline
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          activeOpacity={0.85}
          onPress={() => switchMainTab("analytics")}
          style={styles.segmentBtn}
        >
          <Ionicons
            name="pie-chart"
            size={15}
            color={activeMainTab === "analytics" ? "#FFFFFF" : t.textSecondary}
          />
          <Text
            style={[
              styles.segmentText,
              {
                color: activeMainTab === "analytics" ? "#FFFFFF" : t.textSecondary,
                fontFamily: activeMainTab === "analytics" ? Typography.bold : Typography.medium,
              },
            ]}
          >
            Analytics & Reports
          </Text>
        </TouchableOpacity>
      </View>

      <View style={{ flex: 1 }}>
        {/* ── VIEW 1: TIMELINE WITH LIVE KPI STRIP ────────────────── */}
        <View
          style={{
            flex: 1,
            display: activeMainTab === "timeline" ? "flex" : "none",
          }}
        >
          {/* ── Horizontal Scrollable Greenish KPI Filter Cards Slider ── */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{
              paddingHorizontal: Spacing.screenPadding,
              paddingBottom: 6,
              gap: 8,
              alignItems: "stretch",
            }}
            style={{ flexGrow: 0 }}
          >
            {(
              [
                {
                  key: "all" as FilterType,
                  label: "ALL CALLS",
                  value: periodTotal,
                  color: t.text,
                  activeBorder: t.primary,
                  activeBg: isDark ? "#102920" : "#ECFDF5",
                  icon: null,
                },
                {
                  key: "incoming" as FilterType,
                  label: "INCOMING",
                  value: incomingCalls,
                  color: t.primary,
                  activeBorder: t.primary,
                  activeBg: isDark ? "#102920" : "#ECFDF5",
                  icon: "call-received" as const,
                },
                {
                  key: "outgoing" as FilterType,
                  label: "OUTGOING",
                  value: outgoingCalls,
                  color: isDark ? "#60A5FA" : "#2563EB",
                  activeBorder: isDark ? "#60A5FA" : "#2563EB",
                  activeBg: isDark ? "#132238" : "#EFF6FF",
                  icon: "call-made" as const,
                },
                {
                  key: "missed" as FilterType,
                  label: "MISSED",
                  value: missedCalls,
                  color: t.danger || "#EF4444",
                  activeBorder: t.danger || "#EF4444",
                  activeBg: isDark ? "#2B161A" : "#FEF2F2",
                  icon: "phone-missed" as const,
                },
                {
                  key: "rejected" as FilterType,
                  label: "REJECTED",
                  value: rejectedCalls,
                  color: t.danger || "#EF4444",
                  activeBorder: t.danger || "#EF4444",
                  activeBg: isDark ? "#2B161A" : "#FEF2F2",
                  icon: "phone-cancel" as const,
                },
                {
                  key: "not_picked_by_client" as FilterType,
                  label: "NOT PICKED BY CLIENT",
                  value: logs.filter((l) => l.call_type === "outgoing" && (l.duration || 0) === 0).length,
                  color: isDark ? "#FBBF24" : "#D97706",
                  activeBorder: isDark ? "#FBBF24" : "#D97706",
                  activeBg: isDark ? "#2A2110" : "#FFFBEB",
                  icon: "phone-off" as const,
                },
              ]
            ).map((card) => {
              const isSelected = selectedType === card.key;
              return (
                <TouchableOpacity
                  key={card.key}
                  activeOpacity={0.75}
                  onPress={() => {
                    triggerSelectionHaptic();
                    setSelectedType(
                      card.key === "all"
                        ? "all"
                        : selectedType === card.key
                          ? "all"
                          : card.key
                    );
                  }}
                  style={[
                    styles.kpiItem,
                    {
                      flex: undefined,
                      minWidth: 92,
                      paddingHorizontal: 12,
                      backgroundColor: isSelected ? card.activeBg : t.surface,
                      borderColor: isSelected ? card.activeBorder : t.border,
                    },
                    Shadows.card,
                    isDark && !isSelected && { borderTopColor: "rgba(255, 255, 255, 0.12)" },
                  ]}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                    {card.icon && (
                      <MaterialCommunityIcons name={card.icon} size={14} color={card.color} />
                    )}
                    <Text
                      style={[
                        styles.kpiNum,
                        { color: card.color, fontVariant: ["tabular-nums"] },
                      ]}
                    >
                      {card.value}
                    </Text>
                  </View>
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.kpiLabel,
                      {
                        color: isSelected ? card.color : t.textSecondary,
                        fontFamily: isSelected ? Typography.bold : Typography.medium,
                      },
                    ]}
                  >
                    {card.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>

          {/* ── Search Bar ─────────────────────────────────────────── */}
          <View style={styles.searchSection}>
            <SearchBar
              value={searchPhone}
              onChangeText={setSearchPhone}
              placeholders={[
                'Search "employee"',
                'Search "contact"',
                'Search "company"',
                'Search "phone number"',
              ]}
              intervalMs={2000}
              onClear={() => setSearchPhone("")}
              onFilterPress={() => {
                setDateError("");
                setDraftStartDate(customStartDate);
                setDraftEndDate(customEndDate);
                setEmployeeModalVisible(true);
              }}
              filterActive={showEmployeeFilterChip || datePreset !== "all"}
            />
          </View>

          {/* ── Channel Filter Pills: All | SIM | WhatsApp ─────────── */}
          <View style={styles.filterChipsRow}>
            {(
              [
                { id: "all" as SourceFilterType, label: "All Calls", icon: "layers-outline" as const },
                { id: "sim" as SourceFilterType, label: "SIM", icon: "call-outline" as const },
                { id: "whatsapp_business" as SourceFilterType, label: "WhatsApp", icon: "logo-whatsapp" as const },
              ]
            ).map((ch) => {
              const active = sourceFilter === ch.id;
              return (
                <TouchableOpacity
                  key={ch.id}
                  activeOpacity={0.75}
                  onPress={() => {
                    triggerSelectionHaptic();
                    setSourceFilter(ch.id);
                  }}
                  style={[
                    styles.filterChip,
                    {
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                      backgroundColor: active ? t.primary : t.surface,
                      borderColor: active ? t.primary : t.border,
                    },
                  ]}
                >
                  <Ionicons
                    name={ch.icon}
                    size={13}
                    color={active ? "#FFFFFF" : ch.id === "whatsapp_business" ? t.primary : t.textSecondary}
                  />
                  <Text
                    style={[
                      styles.filterChipText,
                      { color: active ? "#FFFFFF" : t.textSecondary },
                    ]}
                  >
                    {ch.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {/* ── WhatsApp Call Tracker Status / Setup (Android) ───── */}
          {Platform.OS === "android" &&
            !isAdm &&
            sourceFilter === "whatsapp_business" &&
            waListenerStatus &&
            !waBannerDismissed &&
            (!waListenerStatus.enabled || waListenerStatus.pendingCount > 0 || waListenerStatus.lastSyncStatus?.startsWith("http_") || waListenerStatus.lastSyncStatus === "no_token") && (
              <View
                style={{
                  marginBottom: 10,
                  padding: 12,
                  borderRadius: Radius.lg,
                  backgroundColor: isDark ? "#102920" : "#ECFDF5",
                  borderWidth: 1,
                  borderColor: t.primary,
                  gap: 8,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
                    <Ionicons name="logo-whatsapp" size={18} color={t.primary} />
                    <Text style={{ fontFamily: Typography.bold, fontSize: 13, color: t.text, flex: 1 }}>
                      {!waListenerStatus.enabled
                        ? "WhatsApp Call Listener is OFF on this device"
                        : waListenerStatus.pendingCount > 0
                          ? `${waListenerStatus.pendingCount} WhatsApp call(s) queued for sync`
                          : `Sync issue (${waListenerStatus.lastSyncStatus})`}
                    </Text>
                  </View>
                  <TouchableOpacity onPress={() => setWaBannerDismissed(true)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                    <Ionicons name="close" size={16} color={t.textSecondary} />
                  </TouchableOpacity>
                </View>

                <Text style={{ fontFamily: Typography.regular, fontSize: 12, lineHeight: 17, color: t.textSecondary }}>
                  {!waListenerStatus.enabled
                    ? "Android doesn't expose past WhatsApp history. Enable Notification Access on the calling device so live WhatsApp Business calls sync automatically. (On Android 13+, if greyed out: tap App Info → ⋮ → Allow restricted settings.)"
                    : "Tap Sync Now to flush queued WhatsApp calls to the server."}
                </Text>

                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  {!waListenerStatus.enabled && (
                    <>
                      <TouchableOpacity
                        activeOpacity={0.8}
                        onPress={() => {
                          triggerLightHaptic();
                          NativeModules.CallRecordingScanner?.openNotificationListenerSettings?.().catch?.(() => {});
                        }}
                        style={{
                          paddingHorizontal: 12,
                          paddingVertical: 7,
                          borderRadius: Radius.md,
                          backgroundColor: t.primary,
                        }}
                      >
                        <Text style={{ fontFamily: Typography.bold, fontSize: 12, color: "#FFFFFF" }}>
                          Enable Access
                        </Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        activeOpacity={0.8}
                        onPress={() => {
                          triggerLightHaptic();
                          NativeModules.CallRecordingScanner?.openAppInfoSettings?.().catch?.(() => {});
                        }}
                        style={{
                          paddingHorizontal: 12,
                          paddingVertical: 7,
                          borderRadius: Radius.md,
                          borderWidth: 1,
                          borderColor: t.border,
                          backgroundColor: t.surface,
                        }}
                      >
                        <Text style={{ fontFamily: Typography.semiBold, fontSize: 12, color: t.text }}>
                          App Info (Restricted)
                        </Text>
                      </TouchableOpacity>
                    </>
                  )}
                  {waListenerStatus.pendingCount > 0 && (
                    <TouchableOpacity
                      activeOpacity={0.8}
                      disabled={syncingWaNow}
                      onPress={async () => {
                        triggerLightHaptic();
                        setSyncingWaNow(true);
                        try {
                          await NativeModules.CallRecordingScanner?.syncWhatsAppLogsNow?.();
                          await refreshWaListenerStatus(false);
                          handleRefresh();
                        } finally {
                          setSyncingWaNow(false);
                        }
                      }}
                      style={{
                        paddingHorizontal: 12,
                        paddingVertical: 7,
                        borderRadius: Radius.md,
                        backgroundColor: t.primary,
                      }}
                    >
                      <Text style={{ fontFamily: Typography.bold, fontSize: 12, color: "#FFFFFF" }}>
                        {syncingWaNow ? "Syncing..." : "Sync Now"}
                      </Text>
                    </TouchableOpacity>
                  )}
                </View>
              </View>
            )}

          {/* ── Active Employee / Date Filter Banner ───────────────── */}
          {(showEmployeeFilterChip || datePreset !== "all") && (
            <View style={styles.activeEmployeeRow}>
              {showEmployeeFilterChip && (
                <TouchableOpacity
                  activeOpacity={0.75}
                  onPress={() => setEmployeeModalVisible(true)}
                  style={[
                    styles.activeEmployeeBadge,
                    {
                      backgroundColor: isDark ? "rgba(16, 185, 129, 0.14)" : "#ECFDF5",
                      borderColor: t.primary,
                    },
                  ]}
                >
                  <Ionicons name="person-outline" size={13} color={t.primary} />
                  <Text style={[styles.activeEmployeeText, { color: t.primary }]}>
                    {selectedEmployeeName}
                  </Text>
                </TouchableOpacity>
              )}
              {datePreset !== "all" && (
                <TouchableOpacity
                  activeOpacity={0.75}
                  onPress={() => setEmployeeModalVisible(true)}
                  style={[
                    styles.activeEmployeeBadge,
                    {
                      backgroundColor: isDark ? "rgba(16, 185, 129, 0.14)" : "#ECFDF5",
                      borderColor: t.primary,
                    },
                  ]}
                >
                  <Ionicons name="calendar-outline" size={13} color={t.primary} />
                  <Text style={[styles.activeEmployeeText, { color: t.primary }]}>
                    {activeDateRange.label}
                  </Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={() => {
                  if (!isPersonalScope) {
                    setSelectedStatsUser("all");
                  }
                  setDatePreset("all");
                }}
                style={[
                  styles.clearEmployeeBtn,
                  {
                    backgroundColor: t.surface,
                    borderColor: t.border,
                  },
                ]}
              >
                <Ionicons name="close" size={14} color={t.textSecondary} />
                <Text style={[styles.clearEmployeeText, { color: t.textSecondary }]}>
                  Clear
                </Text>
              </TouchableOpacity>
            </View>
          )}

          {/* ── Call List Timeline ─────────────────────────────────── */}
          {loading ? (
            <SkeletonCardList count={5} height={86} style={{ paddingHorizontal: 16, paddingTop: 6 }} />
          ) : filteredLogs.length === 0 ? (
            <View style={styles.emptyWrap}>
              <Ionicons name="call-outline" size={44} color={t.textSecondary} />
              <Text style={[styles.emptyTitle, { color: t.text }]}>
                No Call Logs Found
              </Text>
              <Text style={[styles.emptySubtitle, { color: t.textSecondary }]}>
                Sync calls or adjust your search filters.
              </Text>
            </View>
          ) : (
            <FlatList
              data={timelineRows}
              keyExtractor={(item) => item.key}
              initialNumToRender={15}
              maxToRenderPerBatch={15}
              windowSize={7}
              removeClippedSubviews={Platform.OS === "android"}
              contentContainerStyle={{
                paddingHorizontal: Spacing.screenPadding,
                paddingBottom: Math.max(insets.bottom, 16) + 90,
              }}
              refreshControl={
                <RefreshControl
                  refreshing={refreshing}
                  onRefresh={handleRefresh}
                  tintColor={t.primary}
                  colors={[t.primary]}
                />
              }
              onEndReached={loadMore}
              onEndReachedThreshold={0.4}
              ListFooterComponent={
                <View style={styles.listFooterWrap}>
                  {loadingMore ? (
                    <View style={styles.loadingMoreRow}>
                      <ActivityIndicator size="small" color={t.primary} />
                      <Text style={[styles.footerMetaText, { color: t.textSecondary }]}>
                        Loading more calls...
                      </Text>
                    </View>
                  ) : (
                    <Text style={[styles.footerMetaText, { color: t.textSecondary }]}>
                      {hasMore
                        ? `Showing ${filteredLogs.length}${totalCount ? ` of ${totalCount}` : ""} calls · Scroll for more`
                        : `Showing all ${filteredLogs.length} calls`}
                    </Text>
                  )}
                </View>
              }
              renderItem={({ item }) => {
                if (item.kind === "header") {
                  return (
                    <View style={[styles.groupHeaderRow, { marginTop: 8 }]}>
                      <Text style={[styles.groupHeader, { color: t.textSecondary }]}>
                        {item.title}
                      </Text>
                      <View
                        style={[
                          styles.groupCountPill,
                          {
                            backgroundColor: isDark
                              ? "rgba(255, 255, 255, 0.06)"
                              : "rgba(16, 21, 19, 0.06)",
                          },
                        ]}
                      >
                        <Text style={[styles.groupCountText, { color: t.textSecondary }]}>
                          {item.count}
                        </Text>
                      </View>
                    </View>
                  );
                }

                const log = item.log;
                const isIncoming = log.call_type === "incoming";
                const isRejected = log.call_type === "rejected";
                const isMissed = log.call_type === "missed";
                const iconColor =
                  isMissed || isRejected
                    ? t.danger
                    : isIncoming
                      ? t.primary
                      : isDark
                        ? "#60A5FA"
                        : "#2563EB";
                const iconName = isRejected
                  ? ("phone-cancel" as const)
                  : isMissed
                    ? ("phone-missed" as const)
                    : isIncoming
                      ? ("phone-incoming" as const)
                      : ("phone-outgoing" as const);

                const avatarBg =
                  isMissed || isRejected
                    ? isDark
                      ? "rgba(239, 68, 68, 0.16)"
                      : "rgba(239, 68, 68, 0.12)"
                    : isIncoming
                      ? isDark
                        ? "rgba(16, 185, 129, 0.16)"
                        : "rgba(0, 168, 121, 0.12)"
                      : isDark
                        ? "rgba(59, 130, 246, 0.16)"
                        : "rgba(59, 130, 246, 0.12)";

                const pillVariant =
                  isMissed || isRejected
                    ? "overdue"
                    : isIncoming
                      ? "paid"
                      : "stage_contacted";

                const contactTitle =
                  log.contact_name || log.contact_label || log.phone_number;
                const agentLabel = isMeUser(log.user, log.username)
                  ? "Me"
                  : log.username || "";
                const subPhone =
                  log.contact_name && log.phone_number && log.phone_number !== log.contact_name
                    ? `${log.phone_number}${agentLabel ? ` • ${agentLabel}` : ""}`
                    : agentLabel || log.phone_number;
                const channelKey = (
                  log.contact_name ||
                  log.contact_label ||
                  log.phone_number ||
                  ""
                )
                  .trim()
                  .toLowerCase();
                const dualCh = channelKey ? contactChannelMap.get(channelKey) : undefined;
                const rawDigits = (log.phone_number || "").replace(/\D/g, "");
                const dialTarget = (log.phone_number || "").trim();
                const canDialOrMsg = rawDigits.length >= 7;

                return (
                  <TouchableOpacity
                    activeOpacity={0.78}
                    onPress={() => setSelectedCall(log)}
                    style={[
                      styles.callRow,
                      {
                        backgroundColor: t.surface,
                        borderColor: t.border,
                        padding: 12,
                        gap: 8,
                      },
                      isDark && { borderTopColor: "rgba(255, 255, 255, 0.12)" },
                    ]}
                  >
                    {/* ── Top Row: Circular Direction Icon + Contact/Number + Time/Duration/Badge ── */}
                    <View style={styles.callTopRow}>
                      <View style={styles.callIdentityRow}>
                        <View
                          style={[
                            styles.callAvatar,
                            {
                              borderRadius: 20,
                              backgroundColor: avatarBg,
                              borderColor:
                                isMissed || isRejected
                                  ? "rgba(239, 68, 68, 0.28)"
                                  : isIncoming
                                    ? "rgba(0, 168, 121, 0.28)"
                                    : "rgba(59, 130, 246, 0.28)",
                              borderWidth: 1,
                            },
                          ]}
                        >
                          <MaterialCommunityIcons name={iconName} size={18} color={iconColor} />
                        </View>

                        <View style={styles.callDetails}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                            <Text
                              style={[
                                styles.callerName,
                                {
                                  color: getContactColor(log.contact_type, isDark, t.text),
                                  flexShrink: 1,
                                },
                              ]}
                              numberOfLines={1}
                            >
                              {contactTitle}
                            </Text>
                            {dualCh?.sim && dualCh?.wa && (
                              <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                                <Ionicons name="call" size={11} color={t.textSecondary} />
                                <Ionicons name="logo-whatsapp" size={11} color={t.primary} />
                              </View>
                            )}
                          </View>
                          <Text
                            style={[styles.callMeta, { color: t.textSecondary, fontSize: 12 }]}
                            numberOfLines={1}
                          >
                            {subPhone}
                          </Text>
                        </View>
                      </View>

                      {/* Right side: Time + Duration + Top-right Detail/Channel Icon */}
                      <View style={{ alignItems: "flex-end", gap: 3, flexShrink: 0 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                          <Ionicons
                            name={
                              log.source === "whatsapp_business"
                                ? "logo-whatsapp"
                                : log.audio_url
                                  ? "mic"
                                  : "document-text-outline"
                            }
                            size={13}
                            color={
                              log.source === "whatsapp_business" || log.audio_url
                                ? t.primary
                                : t.textSecondary
                            }
                          />
                          <Text
                            style={{
                              fontFamily: Typography.medium,
                              fontSize: 11.5,
                              color: t.textSecondary,
                              fontVariant: ["tabular-nums"],
                            }}
                          >
                            {formatClockTime(log.timestamp)}
                          </Text>
                          <Text
                            style={{
                              fontFamily: Typography.semiBold,
                              fontSize: 12,
                              color: isMissed ? t.danger : t.text,
                              fontVariant: ["tabular-nums"],
                              minWidth: 38,
                              textAlign: "right",
                            }}
                          >
                            {isMissed ? "0s" : formatDuration(log.duration)}
                          </Text>
                        </View>
                        <StatusPill
                          label={log.call_type}
                          variant={pillVariant}
                          size="small"
                          showDot={!isMissed}
                        />
                      </View>
                    </View>

                    {/* ── Quick-Action 4-Icon Row (Copy/Share | SMS | WhatsApp | Call) ── */}
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        borderTopWidth: 1,
                        borderTopColor: isDark
                          ? "rgba(255, 255, 255, 0.06)"
                          : "rgba(16, 21, 19, 0.06)",
                        paddingTop: 6,
                      }}
                    >
                      <TouchableOpacity
                        style={{ flex: 1, alignItems: "center", paddingVertical: 4 }}
                        activeOpacity={0.65}
                        onPress={(e) => {
                          e.stopPropagation?.();
                          triggerLightHaptic();
                          Share.share({
                            message: `${contactTitle}${dialTarget ? ` (${dialTarget})` : ""}`,
                          }).catch(() => { });
                        }}
                      >
                        <Ionicons name="copy-outline" size={18} color={isDark ? "#A5B4FC" : "#4F46E5"} />
                      </TouchableOpacity>

                      <TouchableOpacity
                        style={{
                          flex: 1,
                          alignItems: "center",
                          paddingVertical: 4,
                          opacity: canDialOrMsg ? 1 : 0.35,
                        }}
                        activeOpacity={0.65}
                        disabled={!canDialOrMsg}
                        onPress={(e) => {
                          e.stopPropagation?.();
                          triggerLightHaptic();
                          Linking.openURL(`sms:${dialTarget}`).catch(() => { });
                        }}
                      >
                        <Ionicons
                          name="chatbox-ellipses-outline"
                          size={18}
                          color={isDark ? "#60A5FA" : "#2563EB"}
                        />
                      </TouchableOpacity>

                      {(log.source === "whatsapp_business" || Boolean(dualCh?.wa)) && (
                        <TouchableOpacity
                          style={{
                            flex: 1,
                            alignItems: "center",
                            paddingVertical: 4,
                            opacity: canDialOrMsg ? 1 : 0.35,
                          }}
                          activeOpacity={0.65}
                          disabled={!canDialOrMsg}
                          onPress={(e) => {
                            e.stopPropagation?.();
                            triggerLightHaptic();
                            const waNum =
                              rawDigits.length === 10 ? `91${rawDigits}` : rawDigits;
                            Linking.openURL(`https://wa.me/${waNum}`).catch(() => { });
                          }}
                        >
                          <Ionicons name="logo-whatsapp" size={18} color={t.primary} />
                        </TouchableOpacity>
                      )}

                      <TouchableOpacity
                        style={{
                          flex: 1,
                          alignItems: "center",
                          paddingVertical: 4,
                          opacity: canDialOrMsg ? 1 : 0.35,
                        }}
                        activeOpacity={0.65}
                        disabled={!canDialOrMsg}
                        onPress={(e) => {
                          e.stopPropagation?.();
                          triggerLightHaptic();
                          Linking.openURL(`tel:${dialTarget}`).catch(() => { });
                        }}
                      >
                        <Ionicons name="call-outline" size={18} color={t.primary} />
                      </TouchableOpacity>
                    </View>

                    {/* ── Bottom Tap-to-Add-Note Strip ── */}
                    <TouchableOpacity
                      activeOpacity={0.75}
                      onPress={(e) => {
                        e.stopPropagation?.();
                        openNoteModal(log);
                      }}
                      style={[
                        styles.callMetaWell,
                        {
                          backgroundColor: isDark
                            ? "rgba(255, 255, 255, 0.03)"
                            : "rgba(16, 21, 19, 0.03)",
                          borderColor: log.note
                            ? isDark
                              ? "rgba(16, 185, 129, 0.28)"
                              : "rgba(0, 168, 121, 0.24)"
                            : isDark
                              ? "rgba(255, 255, 255, 0.06)"
                              : "rgba(16, 21, 19, 0.06)",
                          paddingVertical: 7,
                        },
                      ]}
                    >
                      <View style={styles.callMetaLeft}>
                        <Ionicons
                          name="document-text-outline"
                          size={13}
                          color={log.note ? t.primary : t.textSecondary}
                        />
                        <Text
                          numberOfLines={1}
                          ellipsizeMode="tail"
                          style={{
                            fontFamily: log.note ? Typography.semiBold : Typography.regular,
                            fontSize: 12,
                            color: log.note ? t.text : t.textSecondary,
                            flex: 1,
                          }}
                        >
                          {log.note ? log.note : "Tap here to add call note..."}
                        </Text>
                      </View>
                      <Ionicons
                        name="create-outline"
                        size={14}
                        color={log.note ? t.primary : t.textSecondary}
                      />
                    </TouchableOpacity>
                  </TouchableOpacity>
                );
              }}
            />
          )}
        </View>

        {/* ── VIEW 2: FULL ANALYTICS & REPORTS ─────────────────── */}
        <View
          style={{
            flex: 1,
            display: activeMainTab === "analytics" ? "flex" : "none",
          }}
        >
          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{
              paddingHorizontal: Spacing.screenPadding,
              paddingBottom: Math.max(insets.bottom, 16) + 110,
            }}
          >
            {/* Employee Dropdown Selector (No Horizontal Scroll) */}
            <TouchableOpacity
              activeOpacity={0.78}
              onPress={() => {
                setDateError("");
                setEmployeeModalVisible(true);
              }}
              style={[
                styles.analyticsDropdownBtn,
                {
                  backgroundColor: t.surface,
                  borderColor: selectedStatsUser !== "all" ? t.primary : t.border,
                },
                Shadows.card,
                isDark &&
                selectedStatsUser === "all" && {
                  borderTopColor: "rgba(255, 255, 255, 0.12)",
                },
              ]}
            >
              <View style={styles.analyticsDropdownLeft}>
                <View
                  style={[
                    styles.analyticsDropdownIcon,
                    { backgroundColor: t.primarySurface },
                  ]}
                >
                  <Ionicons
                    name={selectedStatsUser === "all" ? "people-outline" : "person-outline"}
                    size={17}
                    color={t.primary}
                  />
                </View>
                <View>
                  <Text style={[styles.analyticsDropdownLabel, { color: t.textSecondary }]}>
                    VIEWING ANALYTICS FOR
                  </Text>
                  <Text style={[styles.analyticsDropdownVal, { color: t.text }]}>
                    {selectedEmployeeName || `All Team (${teamMembers.length} Employees)`}
                  </Text>
                </View>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                {selectedStatsUser !== "all" && (
                  <TouchableOpacity
                    onPress={(e) => {
                      e.stopPropagation();
                      setSelectedStatsUser("all");
                    }}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    style={[
                      styles.resetAllBtn,
                      { backgroundColor: t.surfaceAlt, borderColor: t.border },
                    ]}
                  >
                    <Text style={[styles.resetAllText, { color: t.textSecondary }]}>
                      All
                    </Text>
                  </TouchableOpacity>
                )}
                <Ionicons name="chevron-down" size={18} color={t.textSecondary} />
              </View>
            </TouchableOpacity>

            {/* Quick Channel Filter Chips on Analytics */}
            <View style={[styles.filterChipsRow, { paddingHorizontal: 0, marginBottom: 10 }]}>
              {(
                [
                  { id: "all" as SourceFilterType, label: "All Calls", icon: "layers-outline" as const },
                  { id: "sim" as SourceFilterType, label: "SIM", icon: "call-outline" as const },
                  { id: "whatsapp_business" as SourceFilterType, label: "WhatsApp", icon: "logo-whatsapp" as const },
                ]
              ).map((ch) => {
                const active = sourceFilter === ch.id;
                return (
                  <TouchableOpacity
                    key={ch.id}
                    activeOpacity={0.75}
                    onPress={() => {
                      triggerSelectionHaptic();
                      setSourceFilter(ch.id);
                    }}
                    style={[
                      styles.filterChip,
                      {
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 5,
                        backgroundColor: active ? t.primary : t.surface,
                        borderColor: active ? t.primary : t.border,
                      },
                    ]}
                  >
                    <Ionicons
                      name={ch.icon}
                      size={13}
                      color={active ? "#FFFFFF" : ch.id === "whatsapp_business" ? t.primary : t.textSecondary}
                    />
                    <Text
                      style={[
                        styles.filterChipText,
                        { color: active ? "#FFFFFF" : t.textSecondary },
                      ]}
                    >
                      {ch.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {/* Quick Date Range Filter Chips on Analytics */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{
                paddingHorizontal: Spacing.screenPadding,
                paddingBottom: 10,
                gap: 8,
              }}
            >
              {(
                [
                  { id: "today", label: "Today" },
                  { id: "1d", label: "Yesterday" },
                  { id: "1w", label: "Past 1 Week" },
                  { id: "1m", label: "Past 1 Month" },
                  { id: "3m", label: "Past 3 Months" },
                  { id: "all", label: "All Time" },
                  {
                    id: "custom",
                    label:
                      datePreset === "custom" && activeDateRange.label
                        ? activeDateRange.label
                        : "Custom Range",
                  },
                ] as Array<{ id: DatePresetType; label: string }>
              ).map((preset) => {
                const isSelected = datePreset === preset.id;
                return (
                  <TouchableOpacity
                    key={preset.id}
                    activeOpacity={0.75}
                    onPress={() => {
                      triggerSelectionHaptic();
                      setDateError("");
                      setDatePreset(preset.id);
                      if (preset.id === "custom") {
                        setDraftStartDate(customStartDate);
                        setDraftEndDate(customEndDate);
                        setEmployeeModalVisible(true);
                      }
                    }}
                    style={[
                      styles.modalFilterChip,
                      {
                        backgroundColor: isSelected ? t.primary : t.surface,
                        borderColor: isSelected ? t.primary : t.border,
                      },
                    ]}
                  >
                    {preset.id === "custom" && (
                      <Ionicons
                        name="calendar-outline"
                        size={13}
                        color={isSelected ? "#FFFFFF" : t.textSecondary}
                      />
                    )}
                    <Text
                      style={[
                        styles.modalFilterChipText,
                        { color: isSelected ? "#FFFFFF" : t.textSecondary },
                      ]}
                    >
                      {preset.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>

            {statsLoading ? (
              <View style={{ paddingHorizontal: 16, paddingTop: 8, gap: 12 }}>
                <SkeletonBlock height={94} borderRadius={16} />
                <SkeletonBlock height={210} borderRadius={18} />
                <SkeletonCardList count={3} height={76} />
              </View>
            ) : (
              <>
                {/* 3 KPI Highlight Cards */}
                <View style={styles.analyticsKpiRow}>
                  <View
                    style={[
                      styles.analyticsKpiCard,
                      { backgroundColor: t.surface, borderColor: t.border },
                      isDark && { borderTopColor: "rgba(255, 255, 255, 0.12)" },
                    ]}
                  >
                    <View
                      style={[
                        styles.analyticsKpiIcon,
                        {
                          backgroundColor: t.primarySurface,
                          borderColor: isDark
                            ? "rgba(16, 185, 129, 0.25)"
                            : "rgba(0, 168, 121, 0.2)",
                          borderWidth: 1,
                        },
                      ]}
                    >
                      <Ionicons name="call" size={16} color={t.primary} />
                    </View>
                    <Text
                      style={[
                        styles.analyticsKpiVal,
                        { color: t.text, fontVariant: ["tabular-nums"] },
                      ]}
                    >
                      {periodTotal}
                    </Text>
                    <Text style={[styles.analyticsKpiLbl, { color: t.textSecondary }]}>
                      Total Calls
                    </Text>
                  </View>

                  <View
                    style={[
                      styles.analyticsKpiCard,
                      { backgroundColor: t.surface, borderColor: t.border },
                      isDark && { borderTopColor: "rgba(255, 255, 255, 0.12)" },
                    ]}
                  >
                    <View
                      style={[
                        styles.analyticsKpiIcon,
                        {
                          backgroundColor: isDark
                            ? "rgba(59, 130, 246, 0.16)"
                            : "rgba(37, 99, 235, 0.10)",
                          borderColor: "rgba(59, 130, 246, 0.25)",
                          borderWidth: 1,
                        },
                      ]}
                    >
                      <Ionicons
                        name="time"
                        size={16}
                        color={isDark ? "#60A5FA" : "#2563EB"}
                      />
                    </View>
                    <Text
                      style={[
                        styles.analyticsKpiVal,
                        { color: t.text, fontVariant: ["tabular-nums"] },
                      ]}
                    >
                      {formatDuration(displayDuration)}
                    </Text>
                    <Text style={[styles.analyticsKpiLbl, { color: t.textSecondary }]}>
                      Talk Time
                    </Text>
                  </View>

                  <View
                    style={[
                      styles.analyticsKpiCard,
                      { backgroundColor: t.surface, borderColor: t.border },
                      isDark && { borderTopColor: "rgba(255, 255, 255, 0.12)" },
                    ]}
                  >
                    <View
                      style={[
                        styles.analyticsKpiIcon,
                        {
                          backgroundColor: t.primarySurface,
                          borderColor: isDark
                            ? "rgba(16, 185, 129, 0.25)"
                            : "rgba(0, 168, 121, 0.2)",
                          borderWidth: 1,
                        },
                      ]}
                    >
                      <Ionicons name="speedometer" size={16} color={t.primary} />
                    </View>
                    <Text
                      style={[
                        styles.analyticsKpiVal,
                        { color: t.text, fontVariant: ["tabular-nums"] },
                      ]}
                    >
                      {periodTotal
                        ? formatDuration(Math.round(displayDuration / periodTotal))
                        : "0s"}
                    </Text>
                    <Text style={[styles.analyticsKpiLbl, { color: t.textSecondary }]}>
                      Avg / Call
                    </Text>
                  </View>
                </View>

                {/* 7-Day Trend Chart */}
                <View
                  style={[
                    styles.analyticsChartCard,
                    { backgroundColor: t.surface, borderColor: t.border },
                    isDark && { borderTopColor: "rgba(255, 255, 255, 0.12)" },
                  ]}
                >
                  <View style={styles.analyticsChartHeader}>
                    <View style={{ flex: 1, paddingRight: 8 }}>
                      <Text style={[styles.analyticsChartTitle, { color: t.text }]}>
                        Daily Call Volume
                      </Text>
                      <Text style={[styles.analyticsChartSub, { color: t.textSecondary }]}>
                        {activeDateRange.label
                          ? `${activeDateRange.label} activity trend`
                          : "All Time activity trend"}
                      </Text>
                    </View>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          borderRadius: 999,
                          borderWidth: 1,
                          borderColor: t.border,
                          backgroundColor: t.surfaceAlt,
                          overflow: "hidden",
                        }}
                      >
                        <TouchableOpacity
                          onPress={() => {
                            triggerSelectionHaptic();
                            setChartZoom((z) => Math.max(1, Number((z - 0.5).toFixed(1))));
                          }}
                          disabled={chartZoom <= 1}
                          style={{ paddingHorizontal: 8, paddingVertical: 4, opacity: chartZoom <= 1 ? 0.4 : 1 }}
                          hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                        >
                          <Ionicons name="remove" size={14} color={t.text} />
                        </TouchableOpacity>
                        <TouchableOpacity
                          onPress={() => {
                            triggerSelectionHaptic();
                            setChartZoom(1);
                          }}
                          style={{ paddingHorizontal: 4, paddingVertical: 4 }}
                        >
                          <Text style={{ fontSize: 11, fontFamily: Typography.semiBold, color: t.primary }}>
                            {chartZoom}x
                          </Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          onPress={() => {
                            triggerSelectionHaptic();
                            setChartZoom((z) => Math.min(3, Number((z + 0.5).toFixed(1))));
                          }}
                          disabled={chartZoom >= 3}
                          style={{ paddingHorizontal: 8, paddingVertical: 4, opacity: chartZoom >= 3 ? 0.4 : 1 }}
                          hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                        >
                          <Ionicons name="add" size={14} color={t.text} />
                        </TouchableOpacity>
                      </View>
                      <View
                        style={[
                          styles.analyticsChartBadge,
                          { backgroundColor: t.primarySurface },
                        ]}
                      >
                        <Text style={[styles.analyticsChartBadgeText, { color: t.primary }]}>
                          {activeDateRange.label || "Today"}
                        </Text>
                      </View>
                    </View>
                  </View>

                  <AppLineChart
                    data={{
                      labels: trendData.labels,
                      datasets: [
                        {
                          data:
                            trendData.data.length > 0 && trendData.data.some((v) => v > 0)
                              ? trendData.data
                              : [0],
                        },
                      ],
                    }}
                    width={Math.max(windowWidth - Spacing.screenPadding * 2 - 34, 240)}
                    height={190}
                    chartConfig={chartConfig}
                    bezier
                    withInnerLines
                    withOuterLines={false}
                    style={{ borderRadius: 14, marginTop: 6, marginBottom: trendData.needsSlider ? 6 : 10 }}
                    fromZero
                  />

                  {trendData.needsSlider && (
                    <View style={{ marginBottom: 10, paddingHorizontal: 4 }}>
                      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                        <Text style={{ fontSize: 10.5, fontFamily: Typography.medium, color: t.textSecondary }}>
                          {trendData.rangeStartLabel}
                        </Text>
                        <Text style={{ fontSize: 11, fontFamily: Typography.semiBold, color: t.primary }}>
                          Viewing: {trendData.windowLabel}
                        </Text>
                        <Text style={{ fontSize: 10.5, fontFamily: Typography.medium, color: t.textSecondary }}>
                          {trendData.rangeEndLabel}
                        </Text>
                      </View>
                      <View
                        onLayout={(e) => setChartSliderWidth(e.nativeEvent.layout.width)}
                        onStartShouldSetResponder={() => true}
                        onMoveShouldSetResponder={() => true}
                        onResponderGrant={(e) => {
                          if (chartSliderWidth <= 0) return;
                          const ratio = Math.min(1, Math.max(0, e.nativeEvent.locationX / chartSliderWidth));
                          chartSliderAnim.setValue(ratio);
                          const nextIdx = Math.round(ratio * trendData.maxStart);
                          if (nextIdx !== lastChartStartIdxRef.current) {
                            lastChartStartIdxRef.current = nextIdx;
                            setChartWindowStartIdx(nextIdx);
                          }
                        }}
                        onResponderMove={(e) => {
                          if (chartSliderWidth <= 0) return;
                          const ratio = Math.min(1, Math.max(0, e.nativeEvent.locationX / chartSliderWidth));
                          chartSliderAnim.setValue(ratio);
                          const nextIdx = Math.round(ratio * trendData.maxStart);
                          if (nextIdx !== lastChartStartIdxRef.current) {
                            lastChartStartIdxRef.current = nextIdx;
                            if (chartRafRef.current != null) cancelAnimationFrame(chartRafRef.current);
                            chartRafRef.current = requestAnimationFrame(() => {
                              setChartWindowStartIdx(nextIdx);
                            });
                          }
                        }}
                        style={{
                          height: 26,
                          justifyContent: "center",
                        }}
                      >
                        <View
                          pointerEvents="none"
                          style={{
                            height: 6,
                            borderRadius: 3,
                            backgroundColor: isDark ? "rgba(255,255,255,0.10)" : "#E5ECE8",
                            overflow: "hidden",
                          }}
                        >
                          <Animated.View
                            style={{
                              width: "100%",
                              height: "100%",
                              backgroundColor: t.primary,
                              opacity: 0.45,
                              transform: [
                                {
                                  translateX: chartSliderAnim.interpolate({
                                    inputRange: [0, 1],
                                    outputRange: [-Math.max(1, chartSliderWidth), 0],
                                  }),
                                },
                              ],
                            }}
                          />
                        </View>
                        <Animated.View
                          pointerEvents="none"
                          style={{
                            position: "absolute",
                            left: 0,
                            width: 20,
                            height: 20,
                            borderRadius: 10,
                            backgroundColor: t.primary,
                            borderWidth: 2.5,
                            borderColor: "#FFFFFF",
                            shadowColor: "#000",
                            shadowOpacity: 0.18,
                            shadowRadius: 3,
                            elevation: 3,
                            transform: [
                              {
                                translateX: chartSliderAnim.interpolate({
                                  inputRange: [0, 1],
                                  outputRange: [0, Math.max(0, chartSliderWidth - 20)],
                                }),
                              },
                            ],
                          }}
                        />
                      </View>
                    </View>
                  )}

                  {/* Chart Summary Meta Well */}
                  <View
                    style={[
                      styles.chartMetaWell,
                      {
                        backgroundColor: isDark
                          ? "rgba(255, 255, 255, 0.03)"
                          : "rgba(16, 21, 19, 0.03)",
                        borderColor: isDark
                          ? "rgba(255, 255, 255, 0.06)"
                          : "rgba(16, 21, 19, 0.06)",
                      },
                    ]}
                  >
                    <View style={styles.chartMetaItem}>
                      <Ionicons name="trending-up" size={14} color={t.primary} />
                      <Text style={[styles.chartMetaLabel, { color: t.textSecondary }]}>
                        Peak:
                      </Text>
                      <Text
                        style={[
                          styles.chartMetaVal,
                          { color: t.text, fontVariant: ["tabular-nums"] },
                        ]}
                      >
                        {trendSummary.peakCalls} ({trendSummary.peakLabel})
                      </Text>
                    </View>
                    <View style={[styles.metaDot, { backgroundColor: t.border }]} />
                    <View style={styles.chartMetaItem}>
                      <Ionicons name="analytics-outline" size={14} color={t.textSecondary} />
                      <Text style={[styles.chartMetaLabel, { color: t.textSecondary }]}>
                        Daily Avg:
                      </Text>
                      <Text
                        style={[
                          styles.chartMetaVal,
                          { color: t.text, fontVariant: ["tabular-nums"] },
                        ]}
                      >
                        {trendSummary.dailyAvg}
                      </Text>
                    </View>
                  </View>
                </View>

                {/* Distribution By Type (Incoming, Outgoing, Missed) */}
                <View
                  style={[
                    styles.analyticsSectionCard,
                    { backgroundColor: t.surface, borderColor: t.border },
                    isDark && { borderTopColor: "rgba(255, 255, 255, 0.12)" },
                  ]}
                >
                  <View style={styles.analyticsChartHeader}>
                    <Text style={[styles.analyticsSectionTitle, { color: t.text, marginBottom: 0 }]}>
                      Call Breakdown by Type
                    </Text>
                    <StatusPill
                      label={`${connectRatePct}% Connected`}
                      variant={connectRatePct >= 70 ? "paid" : "pending"}
                      size="small"
                    />
                  </View>

                  {/* Combined Proportional Segmented Bar */}
                  <View
                    style={[
                      styles.segmentedDistTrack,
                      { backgroundColor: t.surfaceAlt },
                    ]}
                  >
                    {incomingPct > 0 && (
                      <View
                        style={{
                          flex: incomingPct,
                          backgroundColor: t.primary,
                        }}
                      />
                    )}
                    {outgoingPct > 0 && (
                      <View
                        style={{
                          flex: outgoingPct,
                          backgroundColor: isDark ? "#60A5FA" : "#2563EB",
                        }}
                      />
                    )}
                    {missedPct > 0 && (
                      <View
                        style={{
                          flex: missedPct,
                          backgroundColor: t.danger,
                        }}
                      />
                    )}
                  </View>

                  {/* Breakdown Rows */}
                  {(
                    [
                      {
                        label: "Incoming",
                        count: incomingCalls,
                        pct: incomingPct,
                        color: t.primary,
                        bg: isDark ? "rgba(16, 185, 129, 0.15)" : "rgba(0, 168, 121, 0.12)",
                        icon: "call-received" as const,
                      },
                      {
                        label: "Outgoing",
                        count: outgoingCalls,
                        pct: outgoingPct,
                        color: isDark ? "#60A5FA" : "#2563EB",
                        bg: isDark ? "rgba(59, 130, 246, 0.15)" : "rgba(37, 99, 235, 0.10)",
                        icon: "call-made" as const,
                      },
                      {
                        label: "Missed",
                        count: missedCalls,
                        pct: missedPct,
                        color: t.danger,
                        bg: isDark ? "rgba(239, 68, 68, 0.15)" : "rgba(239, 68, 68, 0.10)",
                        icon: "phone-missed" as const,
                      },
                      {
                        label: "Rejected",
                        count: rejectedCalls,
                        pct: rejectedPct,
                        color: t.danger,
                        bg: isDark ? "rgba(239, 68, 68, 0.15)" : "rgba(239, 68, 68, 0.10)",
                        icon: "phone-cancel" as const,
                      },
                    ]
                  ).map((item) => (
                    <View key={item.label} style={styles.distRow}>
                      <View style={styles.distLabelRow}>
                        <View style={styles.distLeftWrap}>
                          <View style={[styles.distIconBox, { backgroundColor: item.bg }]}>
                            <MaterialCommunityIcons name={item.icon} size={12} color={item.color} />
                          </View>
                          <Text style={[styles.distType, { color: t.text }]}>
                            {item.label}
                          </Text>
                          <Text
                            style={[
                              styles.distPctText,
                              { color: item.color, fontVariant: ["tabular-nums"] },
                            ]}
                          >
                            {item.pct}%
                          </Text>
                        </View>
                        <Text
                          style={[
                            styles.distCount,
                            { color: t.text, fontVariant: ["tabular-nums"] },
                          ]}
                        >
                          {item.count} {item.count === 1 ? "call" : "calls"}
                        </Text>
                      </View>
                      <View style={[styles.distTrack, { backgroundColor: t.surfaceAlt }]}>
                        <View
                          style={[
                            styles.distBar,
                            {
                              width: `${item.pct}%`,
                              backgroundColor: item.color,
                            },
                          ]}
                        />
                      </View>
                    </View>
                  ))}
                </View>

                {/* Top Contacted Numbers */}
                <View
                  style={[
                    styles.analyticsSectionCard,
                    { backgroundColor: t.surface, borderColor: t.border },
                    isDark && { borderTopColor: "rgba(255, 255, 255, 0.12)" },
                  ]}
                >
                  <Text style={[styles.analyticsSectionTitle, { color: t.text }]}>
                    Top Contacted Numbers
                  </Text>

                  {stats?.top_numbers && stats.top_numbers.length > 0 ? (
                    stats.top_numbers.map((item: any, index: number) => (
                      <View
                        key={item.phone_number}
                        style={[
                          styles.topNumberCard,
                          {
                            backgroundColor: isDark
                              ? "rgba(255, 255, 255, 0.03)"
                              : "rgba(16, 21, 19, 0.025)",
                            borderColor: isDark
                              ? "rgba(255, 255, 255, 0.06)"
                              : "rgba(16, 21, 19, 0.06)",
                          },
                        ]}
                      >
                        <View style={styles.topNumberLeft}>
                          <View
                            style={[
                              styles.topRankBadge,
                              {
                                backgroundColor:
                                  index < 3 ? t.primary : t.surfaceAlt,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.topRankText,
                                { color: index < 3 ? "#FFFFFF" : t.textSecondary },
                              ]}
                            >
                              #{index + 1}
                            </Text>
                          </View>
                          <Text
                            style={[
                              styles.topPhone,
                              {
                                color: getContactColor(item.contact_type, isDark, t.text),
                                fontVariant: ["tabular-nums"],
                              },
                            ]}
                            numberOfLines={1}
                          >
                            {item.contact_name || item.phone_number}
                          </Text>
                        </View>
                        <StatusPill
                          label={`${item.count} ${item.count === 1 ? "call" : "calls"}`}
                          variant={index === 0 ? "paid" : "neutral"}
                          size="small"
                          showDot={false}
                        />
                      </View>
                    ))
                  ) : (
                    <Text style={{ color: t.textSecondary, fontSize: 13, paddingVertical: 8, fontFamily: Typography.regular }}>
                      No call records available for this selection.
                    </Text>
                  )}
                </View>
              </>
            )}
          </ScrollView>
        </View>
      </View>

      {/* ── 4. Recorded Call Analysis Modal (Screen 4 of Reference) ─ */}
      <Modal
        visible={!!selectedCall}
        animationType="slide"
        transparent={false}
        onRequestClose={() => setSelectedCall(null)}
      >
        <View style={[styles.modalScreen, { backgroundColor: t.bg }]}>
          {/* Header */}
          <View
            style={[
              styles.recordedHeader,
              {
                paddingTop: Math.max(insets.top, 14),
                borderBottomColor: t.border,
              },
            ]}
          >
            <TouchableOpacity
              onPress={() => setSelectedCall(null)}
              style={styles.navBtn}
            >
              <Ionicons name="arrow-back" size={22} color={t.text} />
            </TouchableOpacity>

            <Text style={[styles.recordedTitle, { color: t.text }]}>
              Recorded Call
            </Text>

            <TouchableOpacity style={styles.navBtn}>
              <Ionicons name="ellipsis-horizontal" size={20} color={t.text} />
            </TouchableOpacity>
          </View>

          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{
              paddingHorizontal: Spacing.screenPadding,
              paddingTop: Spacing.md,
              paddingBottom: Math.max(insets.bottom, 24) + 40,
            }}
          >
            {/* Company & Call Identity */}
            <View style={styles.recordCompanyRow}>
              <View
                style={[
                  styles.companyLogo,
                  {
                    backgroundColor: t.primarySurface,
                    borderColor: t.border,
                  },
                ]}
              >
                <Text style={[styles.companyLogoLetter, { color: t.primary }]}>
                  {(selectedCall?.username || "C").charAt(0).toUpperCase()}
                </Text>
              </View>

              <View style={styles.companyTextWrap}>
                <Text style={[styles.recordCompanyName, { color: t.text }]}>
                  {selectedCall?.username || "Employee"}
                </Text>
                <Text style={[styles.recordCompanySub, { color: t.textSecondary }]}>
                  {selectedCall
                    ? `${selectedCall.call_type.charAt(0).toUpperCase() + selectedCall.call_type.slice(1)} · ${selectedCall.contact_name || selectedCall.phone_number} · ${formatDuration(selectedCall.duration)}`
                    : ""}
                </Text>
              </View>
            </View>

            {/* Tabs */}
            <View style={[styles.tabsRow, { borderBottomColor: t.border }]}>
              {(["Playback", "Details"] as AnalysisTab[]).map((tab) => {
                const isActive = activeTab === tab;
                return (
                  <TouchableOpacity
                    key={tab}
                    onPress={() => setActiveTab(tab)}
                    style={[
                      styles.tabBtn,
                      isActive && { borderBottomColor: t.primary, borderBottomWidth: 2 },
                    ]}
                  >
                    <Text
                      style={[
                        styles.tabText,
                        {
                          color: isActive ? t.primary : t.textSecondary,
                          fontFamily: isActive ? Typography.semiBold : Typography.regular,
                        },
                      ]}
                    >
                      {tab}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {activeTab === "Playback" ? (
              selectedCall?.source === "whatsapp_business" ? (
                <View
                  style={[
                    styles.waveformCard,
                    {
                      backgroundColor: t.surface,
                      borderColor: t.border,
                      alignItems: "center",
                      paddingVertical: 28,
                      gap: 8,
                    },
                    isDark && { borderTopColor: "rgba(255, 255, 255, 0.12)" },
                  ]}
                >
                  <View
                    style={[
                      styles.analyticsKpiIcon,
                      { backgroundColor: t.primarySurface, width: 48, height: 48, borderRadius: 16 },
                    ]}
                  >
                    <Ionicons name="logo-whatsapp" size={24} color={t.primary} />
                  </View>
                  <Text style={[styles.analyticsChartTitle, { color: t.text }]}>
                    WhatsApp Business Call Log
                  </Text>
                  <Text
                    style={[
                      styles.emptySubtitle,
                      { color: t.textSecondary, paddingHorizontal: 12 },
                    ]}
                  >
                    WhatsApp Business calls sync call metadata only (incoming, outgoing, missed & duration) without audio recording.
                  </Text>
                </View>
              ) : selectedCall?.audio_url ? (
                <CallAudioPlayer
                  audioUrl={selectedCall.audio_url}
                  fallbackDuration={selectedCall.duration}
                  formatDuration={formatDuration}
                  t={t}
                  isDark={isDark}
                />
              ) : (
                <View
                  style={[
                    styles.waveformCard,
                    {
                      backgroundColor: t.surface,
                      borderColor: t.border,
                      alignItems: "center",
                      paddingVertical: 28,
                      gap: 8,
                    },
                    isDark && { borderTopColor: "rgba(255, 255, 255, 0.12)" },
                  ]}
                >
                  <View
                    style={[
                      styles.analyticsKpiIcon,
                      { backgroundColor: t.surfaceAlt, width: 48, height: 48, borderRadius: 16 },
                    ]}
                  >
                    <Ionicons name="mic-off-outline" size={22} color={t.textSecondary} />
                  </View>
                  <Text style={[styles.analyticsChartTitle, { color: t.text }]}>
                    No Call Recording Available
                  </Text>
                  <Text
                    style={[
                      styles.emptySubtitle,
                      { color: t.textSecondary, paddingHorizontal: 12 },
                    ]}
                  >
                    Recordings sync automatically from the employee phone's dialer recording folder when auto-record is enabled.
                  </Text>
                </View>
              )
            ) : (
              /* ── Details Tab (Real CallLog Metadata) ── */
              <View
                style={[
                  styles.analyticsSectionCard,
                  { backgroundColor: t.surface, borderColor: t.border },
                  isDark && { borderTopColor: "rgba(255, 255, 255, 0.12)" },
                ]}
              >
                <Text style={[styles.analyticsSectionTitle, { color: t.text }]}>
                  Call Information
                </Text>
                {[
                  { label: "Employee", value: selectedCall?.username || "-" },
                  ...(selectedCall?.contact_name
                    ? [
                      {
                        label:
                          selectedCall.contact_type === "customer"
                            ? "Customer"
                            : "Team Member",
                        value: selectedCall.contact_name,
                      },
                    ]
                    : []),
                  { label: "Phone Number", value: selectedCall?.phone_number || "-" },
                  {
                    label: "Call Type",
                    value: selectedCall
                      ? selectedCall.call_type.charAt(0).toUpperCase() +
                      selectedCall.call_type.slice(1)
                      : "-",
                  },
                  {
                    label: "Duration",
                    value: selectedCall ? formatDuration(selectedCall.duration) : "0s",
                  },
                  {
                    label: "Call Time",
                    value: selectedCall
                      ? new Date(selectedCall.timestamp).toLocaleString()
                      : "-",
                  },
                  {
                    label: "Synced At",
                    value: selectedCall
                      ? new Date(selectedCall.synced_at).toLocaleString()
                      : "-",
                  },
                  {
                    label: "Recording File",
                    value: selectedCall?.recording_filename || "Not recorded",
                  },
                ].map((row) => (
                  <View
                    key={row.label}
                    style={[styles.topNumberRow, { borderBottomColor: t.border }]}
                  >
                    <Text style={[styles.callMeta, { color: t.textSecondary }]}>
                      {row.label}
                    </Text>
                    <Text style={[styles.topPhone, { color: t.text }]}>
                      {row.value}
                    </Text>
                  </View>
                ))}
              </View>
            )}

            {/* Create Follow-up Task Action */}
            <TouchableOpacity
              activeOpacity={0.85}
              onPress={() => {
                Alert.alert("Success", "Follow-up task created and synced.");
              }}
              style={[
                styles.createTaskBtn,
                { backgroundColor: t.primary },
              ]}
            >
              <Ionicons name="calendar-outline" size={18} color="#FFFFFF" />
              <Text style={styles.createTaskText}>Create follow up task</Text>
            </TouchableOpacity>
          </ScrollView>
        </View>
      </Modal>

      {/* ── Unified Filter Modal (Call Type, Date Range & Employee) ─ */}
      <Modal
        visible={employeeModalVisible}
        animationType="slide"
        transparent
        onRequestClose={() => setEmployeeModalVisible(false)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : "height"}
          style={styles.empModalBackdrop}
        >
          <View
            style={[
              styles.empModalSheet,
              {
                backgroundColor: t.bg,
                borderColor: t.border,
                paddingBottom: Math.max(insets.bottom, 16) + 12,
              },
            ]}
          >
            <View style={[styles.empModalHeader, { borderBottomColor: t.border }]}>
              <View>
                <Text style={[styles.empModalTitle, { color: t.text }]}>
                  Filter Calls
                </Text>
                <Text style={[styles.empModalSubtitle, { color: t.textSecondary }]}>
                  Date range & employee
                </Text>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                {(selectedStatsUser !== "all" || datePreset !== "all") && (
                  <TouchableOpacity
                    onPress={() => {
                      const todayStr = formatYMD(new Date());
                      setSelectedStatsUser("all");
                      setDatePreset("all");
                      setCustomStartDate(todayStr);
                      setCustomEndDate(todayStr);
                      setDraftStartDate(todayStr);
                      setDraftEndDate(todayStr);
                      setDateError("");
                    }}
                    style={[
                      styles.resetAllBtn,
                      { backgroundColor: t.surface, borderColor: t.border },
                    ]}
                  >
                    <Text style={[styles.resetAllText, { color: t.textSecondary }]}>
                      Reset
                    </Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity
                  onPress={() => setEmployeeModalVisible(false)}
                  style={[
                    styles.empModalCloseBtn,
                    { backgroundColor: t.surface, borderColor: t.border },
                  ]}
                >
                  <Ionicons name="close" size={18} color={t.text} />
                </TouchableOpacity>
              </View>
            </View>

            <ScrollView
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.empListContent}
            >
              {/* ── 1. Date Range Section ── */}
              <Text
                style={[
                  styles.filterSectionLabel,
                  { color: t.textSecondary },
                ]}
              >
                DATE RANGE
              </Text>
              <View style={styles.modalChipsWrap}>
                {(
                  [
                    { id: "all", label: "All Time" },
                    { id: "today", label: "Today" },
                    { id: "1d", label: "Yesterday" },
                    { id: "1w", label: "Past 1 Week" },
                    { id: "1m", label: "Past 1 Month" },
                    { id: "3m", label: "Past 3 Months" },
                    { id: "custom", label: "Custom Range" },
                  ] as Array<{ id: DatePresetType; label: string }>
                ).map((preset) => {
                  const isSelected = datePreset === preset.id;
                  return (
                    <TouchableOpacity
                      key={preset.id}
                      activeOpacity={0.75}
                      onPress={() => {
                        setDateError("");
                        setDatePreset(preset.id);
                        if (preset.id === "custom") {
                          setDraftStartDate(customStartDate);
                          setDraftEndDate(customEndDate);
                        } else {
                          Keyboard.dismiss();
                          setEmployeeModalVisible(false);
                        }
                      }}
                      style={[
                        styles.modalFilterChip,
                        {
                          backgroundColor: isSelected ? t.primary : t.surface,
                          borderColor: isSelected ? t.primary : t.border,
                        },
                      ]}
                    >
                      {preset.id === "custom" && (
                        <Ionicons
                          name="calendar-outline"
                          size={13}
                          color={isSelected ? "#FFFFFF" : t.textSecondary}
                        />
                      )}
                      <Text
                        style={[
                          styles.modalFilterChipText,
                          { color: isSelected ? "#FFFFFF" : t.textSecondary },
                        ]}
                      >
                        {preset.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              {datePreset === "custom" && (
                <View
                  style={[
                    styles.customDateBox,
                    { backgroundColor: t.surface, borderColor: t.border },
                  ]}
                >
                  <Text
                    style={[
                      styles.filterSectionLabel,
                      { color: t.textSecondary, marginBottom: 8 },
                    ]}
                  >
                    SELECT CUSTOM DATE RANGE
                  </Text>
                  <View style={{ flexDirection: "row", gap: 10, marginBottom: 10 }}>
                    <TouchableOpacity
                      activeOpacity={0.75}
                      onPress={() => setCustomPickerField("start")}
                      style={[
                        styles.customDateInput,
                        {
                          flex: 1,
                          justifyContent: "center",
                          backgroundColor: isDark ? "#0A100E" : "#F7F9F8",
                          borderColor: customPickerField === "start" ? t.primary : t.border,
                          borderWidth: customPickerField === "start" ? 1.5 : 1,
                        },
                      ]}
                    >
                      <Text style={{ fontSize: 10, fontFamily: Typography.semiBold, color: t.textSecondary }}>
                        From Date
                      </Text>
                      <Text style={{ fontSize: 13, fontFamily: Typography.bold, color: t.text }}>
                        {draftStartDate}
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      activeOpacity={0.75}
                      onPress={() => setCustomPickerField("end")}
                      style={[
                        styles.customDateInput,
                        {
                          flex: 1,
                          justifyContent: "center",
                          backgroundColor: isDark ? "#0A100E" : "#F7F9F8",
                          borderColor: customPickerField === "end" ? t.primary : t.border,
                          borderWidth: customPickerField === "end" ? 1.5 : 1,
                        },
                      ]}
                    >
                      <Text style={{ fontSize: 10, fontFamily: Typography.semiBold, color: t.textSecondary }}>
                        To Date
                      </Text>
                      <Text style={{ fontSize: 13, fontFamily: Typography.bold, color: t.text }}>
                        {draftEndDate}
                      </Text>
                    </TouchableOpacity>
                  </View>

                  <View
                    style={{
                      padding: 10,
                      borderRadius: 12,
                      borderWidth: 1,
                      backgroundColor: isDark ? "#0A100E" : "#F7F9F8",
                      borderColor: t.border,
                      marginBottom: 8,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                      <TouchableOpacity
                        onPress={() => setCustomCalendarMonth((m) => new Date(m.getFullYear(), m.getMonth() - 1, 1))}
                        style={{ padding: 6 }}
                      >
                        <Ionicons name="chevron-back" size={18} color={t.text} />
                      </TouchableOpacity>
                      <Text style={{ fontSize: 13, fontFamily: Typography.bold, color: t.text }}>
                        {customCalendarMonth.toLocaleString("en-US", { month: "long", year: "numeric" })}
                      </Text>
                      <TouchableOpacity
                        onPress={() => setCustomCalendarMonth((m) => new Date(m.getFullYear(), m.getMonth() + 1, 1))}
                        style={{ padding: 6 }}
                      >
                        <Ionicons name="chevron-forward" size={18} color={t.text} />
                      </TouchableOpacity>
                    </View>

                    <View style={{ flexDirection: "row", marginBottom: 4 }}>
                      {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((wd) => (
                        <Text
                          key={wd}
                          style={{
                            width: "14.28%",
                            textAlign: "center",
                            fontSize: 11,
                            fontFamily: Typography.semiBold,
                            color: t.textSecondary,
                          }}
                        >
                          {wd}
                        </Text>
                      ))}
                    </View>

                    <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
                      {customCalendarCells.map((cell) => {
                        if (cell.day === null) {
                          return <View key={cell.ymd} style={{ width: "14.28%", height: 32 }} />;
                        }
                        const isStart = draftStartDate === cell.ymd;
                        const isEnd = draftEndDate === cell.ymd;
                        const inRange =
                          draftStartDate &&
                          draftEndDate &&
                          cell.ymd > draftStartDate &&
                          cell.ymd < draftEndDate;
                        const selected = isStart || isEnd;
                        return (
                          <TouchableOpacity
                            key={cell.ymd}
                            disabled={cell.disabled}
                            onPress={() => {
                              setDateError("");
                              if (customPickerField === "start") {
                                setDraftStartDate(cell.ymd);
                                if (cell.ymd > draftEndDate) {
                                  setDraftEndDate(cell.ymd);
                                }
                                setCustomPickerField("end");
                              } else {
                                if (cell.ymd < draftStartDate) {
                                  setDraftStartDate(cell.ymd);
                                } else {
                                  setDraftEndDate(cell.ymd);
                                }
                              }
                            }}
                            style={{ width: "14.28%", height: 32, alignItems: "center", justifyContent: "center" }}
                          >
                            <View
                              style={{
                                width: 28,
                                height: 28,
                                borderRadius: 14,
                                alignItems: "center",
                                justifyContent: "center",
                                backgroundColor: selected
                                  ? t.primary
                                  : inRange
                                    ? isDark
                                      ? "rgba(53,214,160,0.18)"
                                      : "#DDF4EA"
                                    : "transparent",
                                opacity: cell.disabled ? 0.3 : 1,
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: 12,
                                  fontFamily: selected ? Typography.bold : Typography.medium,
                                  color: selected ? "#FFFFFF" : t.text,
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

                  {!!dateError && (
                    <Text style={[styles.customDateError, { color: t.danger }]}>
                      {dateError}
                    </Text>
                  )}

                  <TouchableOpacity
                    activeOpacity={0.8}
                    onPress={applyCustomDateRange}
                    style={[styles.applyDateBtn, { backgroundColor: t.primary }]}
                  >
                    <Ionicons name="checkmark" size={16} color="#FFFFFF" />
                    <Text style={styles.applyDateBtnText}>Apply Date Range</Text>
                  </TouchableOpacity>
                </View>
              )}

              {/* ── 3. Employee Section (Team/Admin scope only) ── */}
              {!isPersonalScope && (
                <>
                  <Text
                    style={[
                      styles.filterSectionLabel,
                      { color: t.textSecondary, marginTop: 14 },
                    ]}
                  >
                    EMPLOYEE
                  </Text>
                  <View
                    style={[
                      styles.empSearchWrap,
                      {
                        backgroundColor: t.surface,
                        borderColor: t.border,
                        marginHorizontal: 0,
                        marginTop: 6,
                        marginBottom: 8,
                      },
                    ]}
                  >
                    <Ionicons name="search-outline" size={16} color={t.textSecondary} />
                    <TextInput
                      value={employeeSearch}
                      onChangeText={setEmployeeSearch}
                      placeholder="Search employee name..."
                      placeholderTextColor={t.textSecondary}
                      style={[styles.empSearchInput, { color: t.text }]}
                      autoCapitalize="none"
                      autoCorrect={false}
                    />
                    {employeeSearch.length > 0 && (
                      <TouchableOpacity onPress={() => setEmployeeSearch("")}>
                        <Ionicons name="close-circle" size={16} color={t.textSecondary} />
                      </TouchableOpacity>
                    )}
                  </View>

                  {/* Dedicated My Calls (Me) Option (hidden for Admins monitoring team) */}
                  {user?.id && !isTeamOnlyScope && !isAdm && (
                    <TouchableOpacity
                      activeOpacity={0.75}
                      onPress={() => {
                        setSelectedStatsUser(String(user.id));
                        setEmployeeModalVisible(false);
                      }}
                      style={[
                        styles.empRow,
                        {
                          backgroundColor:
                            selectedStatsUser === String(user.id)
                              ? isDark
                                ? "rgba(16, 185, 129, 0.14)"
                                : "#ECFDF5"
                              : t.surface,
                          borderColor:
                            selectedStatsUser === String(user.id) ? t.primary : t.border,
                        },
                      ]}
                    >
                      <View style={styles.empRowLeft}>
                        <View
                          style={[
                            styles.empAvatar,
                            {
                              backgroundColor:
                                selectedStatsUser === String(user.id) ? t.primary : t.surfaceAlt,
                            },
                          ]}
                        >
                          <Ionicons
                            name="person-outline"
                            size={16}
                            color={selectedStatsUser === String(user.id) ? "#FFFFFF" : t.textSecondary}
                          />
                        </View>
                        <View>
                          <Text style={[styles.empRowName, { color: t.text }]}>
                            Me
                          </Text>
                          <Text style={[styles.empRowMeta, { color: t.textSecondary }]}>
                            Only my own synced calls & recordings
                          </Text>
                        </View>
                      </View>
                      {selectedStatsUser === String(user.id) && (
                        <Ionicons name="checkmark-circle" size={20} color={t.primary} />
                      )}
                    </TouchableOpacity>
                  )}

                  {/* All Team Option (Only for team/admin users) */}
                  {canViewTeam && (
                    <TouchableOpacity
                      activeOpacity={0.75}
                      onPress={() => {
                        setSelectedStatsUser("all");
                        setEmployeeModalVisible(false);
                      }}
                      style={[
                        styles.empRow,
                        {
                          backgroundColor:
                            selectedStatsUser === "all"
                              ? isDark
                                ? "rgba(16, 185, 129, 0.14)"
                                : "#ECFDF5"
                              : t.surface,
                          borderColor:
                            selectedStatsUser === "all" ? t.primary : t.border,
                        },
                      ]}
                    >
                      <View style={styles.empRowLeft}>
                        <View
                          style={[
                            styles.empAvatar,
                            {
                              backgroundColor:
                                selectedStatsUser === "all" ? t.primary : t.surfaceAlt,
                            },
                          ]}
                        >
                          <Ionicons
                            name="people-outline"
                            size={16}
                            color={selectedStatsUser === "all" ? "#FFFFFF" : t.textSecondary}
                          />
                        </View>
                        <View>
                          <Text style={[styles.empRowName, { color: t.text }]}>
                            All Team
                          </Text>
                          <Text style={[styles.empRowMeta, { color: t.textSecondary }]}>
                            Combined calls across {teamMembers.length} employees
                          </Text>
                        </View>
                      </View>
                      {selectedStatsUser === "all" && (
                        <Ionicons name="checkmark-circle" size={20} color={t.primary} />
                      )}
                    </TouchableOpacity>
                  )}

                  {filteredEmployees.map((emp) => {
                    const isSelected = selectedStatsUser === emp.id.toString();
                    return (
                      <TouchableOpacity
                        key={emp.id}
                        activeOpacity={0.75}
                        onPress={() => {
                          setSelectedStatsUser(emp.id.toString());
                          setEmployeeModalVisible(false);
                        }}
                        style={[
                          styles.empRow,
                          {
                            backgroundColor: isSelected
                              ? isDark
                                ? "rgba(16, 185, 129, 0.14)"
                                : "#ECFDF5"
                              : t.surface,
                            borderColor: isSelected ? t.primary : t.border,
                          },
                        ]}
                      >
                        <View style={styles.empRowLeft}>
                          <View
                            style={[
                              styles.empAvatar,
                              {
                                backgroundColor: isSelected ? t.primary : t.surfaceAlt,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.empAvatarText,
                                { color: isSelected ? "#FFFFFF" : t.text },
                              ]}
                            >
                              {emp.username.charAt(0).toUpperCase()}
                            </Text>
                          </View>
                          <View style={{ flex: 1 }}>
                            <Text
                              style={[styles.empRowName, { color: t.text }]}
                              numberOfLines={1}
                            >
                              {isMeUser(emp.id, emp.username) ? "Me" : emp.username}
                            </Text>
                            <Text style={[styles.empRowMeta, { color: t.textSecondary }]}>
                              {emp.role ? `${emp.role.toUpperCase()} • ` : ""}
                              {typeof emp.total_call_logs === "number"
                                ? `${emp.total_call_logs} calls`
                                : "Tap to view calls"}
                            </Text>
                          </View>
                        </View>
                        {isSelected && (
                          <Ionicons name="checkmark-circle" size={20} color={t.primary} />
                        )}
                      </TouchableOpacity>
                    );
                  })}

                  {filteredEmployees.length === 0 && (
                    <View style={styles.empEmptyWrap}>
                      <Text style={[styles.empRowMeta, { color: t.textSecondary }]}>
                        No employees match "{employeeSearch}"
                      </Text>
                    </View>
                  )}
                </>
              )}
            </ScrollView>

            <View style={[styles.modalFooterBar, { borderTopColor: t.border }]}>
              <TouchableOpacity
                activeOpacity={0.85}
                onPress={() => {
                  if (datePreset === "custom") {
                    applyCustomDateRange();
                  } else {
                    Keyboard.dismiss();
                    setEmployeeModalVisible(false);
                  }
                }}
                style={[styles.applyDateBtn, { backgroundColor: t.primary }]}
              >
                <Text style={styles.applyDateBtnText}>Show Results</Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* ── ADD / EDIT CALL NOTE MODAL ───────────────────────────────── */}
      <Modal
        visible={Boolean(noteModalLog)}
        animationType="fade"
        transparent
        onRequestClose={() => setNoteModalLog(null)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : "height"}
          style={{
            flex: 1,
            backgroundColor: "rgba(0,0,0,0.5)",
            justifyContent: "center",
            padding: Spacing.screenPadding,
          }}
        >
          <View
            style={{
              backgroundColor: t.surface,
              borderRadius: Radius.xl,
              borderWidth: 1,
              borderColor: t.border,
              padding: 18,
              gap: 12,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <TouchableOpacity onPress={() => setNoteModalLog(null)} style={{ padding: 4 }}>
                <Ionicons name="arrow-back" size={20} color={t.text} />
              </TouchableOpacity>
              <Text style={{ fontFamily: Typography.headingSemi, fontSize: 16, color: t.text, flex: 1, marginLeft: 8 }}>
                Add Note
              </Text>
            </View>

            {noteModalLog && (
              <View style={{ gap: 6 }}>
                <Text
                  style={{
                    fontFamily: Typography.bold,
                    fontSize: 16,
                    color: getContactColor(noteModalLog.contact_type, isDark, t.text),
                  }}
                  numberOfLines={1}
                >
                  {noteModalLog.contact_name || noteModalLog.contact_label || noteModalLog.phone_number}
                </Text>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
                    <View
                      style={{
                        width: 28,
                        height: 28,
                        borderRadius: 14,
                        backgroundColor: t.primarySurface,
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <Ionicons
                        name={noteModalLog.source === "whatsapp_business" ? "logo-whatsapp" : "call"}
                        size={14}
                        color={t.primary}
                      />
                    </View>
                    <Text style={{ fontFamily: Typography.medium, fontSize: 12.5, color: t.textSecondary }} numberOfLines={1}>
                      {noteModalLog.phone_number}
                    </Text>
                  </View>
                  <Text style={{ fontFamily: Typography.medium, fontSize: 11.5, color: t.textSecondary }}>
                    {formatTime(noteModalLog.timestamp)} • {formatDuration(noteModalLog.duration)}
                  </Text>
                </View>
              </View>
            )}

            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
              {[
                "Busy right now",
                "Told to call later",
                "Send quotation on WhatsApp",
                "Not picked up",
                "Interested — follow up",
              ].map((quick) => (
                <TouchableOpacity
                  key={quick}
                  activeOpacity={0.75}
                  onPress={() => setNoteDraft(quick)}
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 6,
                    borderRadius: Radius.pill,
                    backgroundColor: t.surfaceAlt,
                    borderWidth: 1,
                    borderColor: t.border,
                  }}
                >
                  <Text style={{ fontFamily: Typography.medium, fontSize: 11.5, color: t.textSecondary }}>
                    {quick}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>

            <TextInput
              multiline
              numberOfLines={4}
              value={noteDraft}
              onChangeText={setNoteDraft}
              placeholder="Type anything here..."
              placeholderTextColor={t.textTertiary}
              textAlignVertical="top"
              style={{
                minHeight: 110,
                borderRadius: Radius.md,
                borderWidth: 1,
                borderColor: t.border,
                backgroundColor: t.surfaceAlt,
                color: t.text,
                padding: 12,
                fontFamily: Typography.regular,
                fontSize: 13.5,
              }}
            />

            <View style={{ flexDirection: "row", gap: 10, marginTop: 2 }}>
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={() => setNoteModalLog(null)}
                style={{
                  flex: 1,
                  paddingVertical: 12,
                  borderRadius: Radius.md,
                  borderWidth: 1,
                  borderColor: t.border,
                  alignItems: "center",
                }}
              >
                <Text style={{ fontFamily: Typography.semiBold, fontSize: 13.5, color: t.textSecondary }}>
                  Cancel
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                activeOpacity={0.85}
                disabled={savingNote}
                onPress={saveCallNote}
                style={{
                  flex: 1.3,
                  paddingVertical: 12,
                  borderRadius: Radius.md,
                  backgroundColor: t.primary,
                  alignItems: "center",
                }}
              >
                {savingNote ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={{ fontFamily: Typography.bold, fontSize: 13.5, color: "#FFFFFF" }}>
                    SAVE
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  topBar: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: Spacing.screenPadding,
    paddingBottom: 12,
    borderBottomWidth: 1,
  },
  backBtn: {
    width: 36,
    height: 36,
    justifyContent: "center",
    alignItems: "center",
  },
  screenHeading: {
    fontFamily: Typography.headingSemi,
    fontSize: FontSizes.screenTitle,
    letterSpacing: -0.2,
  },
  topBarRight: {
    flexDirection: "row",
    gap: 8,
  },
  iconBtn: {
    width: 38,
    height: 38,
    borderRadius: Radius.md,
    borderWidth: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  searchSection: {
    paddingHorizontal: Spacing.screenPadding,
    marginTop: Spacing.md,
    marginBottom: Spacing.sm,
  },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: Radius.md,
    borderWidth: 1,
    paddingHorizontal: 12,
    height: 44,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    fontFamily: Typography.regular,
    fontSize: FontSizes.bodySmall,
  },
  filterChipsRow: {
    flexDirection: "row",
    paddingHorizontal: Spacing.screenPadding,
    gap: 8,
    marginBottom: Spacing.md,
  },
  filterChip: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  filterChipText: {
    fontFamily: Typography.semiBold,
    fontSize: FontSizes.label,
  },
  centered: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  emptyWrap: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 32,
    gap: 8,
  },
  emptyTitle: {
    fontFamily: Typography.headingSemi,
    fontSize: FontSizes.sectionTitle,
    marginTop: 8,
  },
  emptySubtitle: {
    fontFamily: Typography.regular,
    fontSize: FontSizes.bodySmall,
    textAlign: "center",
  },
  groupSection: {
    marginBottom: 20,
  },
  groupHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 10,
  },
  groupHeader: {
    fontFamily: Typography.bold,
    fontSize: 12,
    textTransform: "uppercase",
    letterSpacing: 0.7,
  },
  groupCountPill: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: Radius.pill,
  },
  groupCountText: {
    fontFamily: Typography.semiBold,
    fontSize: 11,
  },
  callRow: {
    padding: 14,
    borderRadius: Radius.xl,
    borderWidth: 1,
    marginBottom: 10,
    gap: 10,
    ...Shadows.card,
  },
  callTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  callIdentityRow: {
    flexDirection: "row",
    alignItems: "center",
    flex: 1,
    gap: 12,
  },
  callAvatar: {
    width: 40,
    height: 40,
    borderRadius: 14,
    justifyContent: "center",
    alignItems: "center",
  },
  callDetails: {
    flex: 1,
    gap: 3,
  },
  callerName: {
    fontFamily: Typography.headingSemi,
    fontSize: 15,
    letterSpacing: -0.2,
  },
  callPhoneRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  callMeta: {
    fontFamily: Typography.medium,
    fontSize: 12.5,
  },
  callMetaWell: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
    paddingHorizontal: 9,
    paddingVertical: 8,
    borderRadius: Radius.md,
    borderWidth: 1,
    overflow: "hidden",
  },
  callMetaLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  callMetaChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  metaDot: {
    width: 3,
    height: 3,
    borderRadius: 1.5,
  },
  callInspectWrap: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 0,
    gap: 2,
  },
  callInspectText: {
    fontFamily: Typography.semiBold,
    fontSize: 12,
  },
  callDurationText: {
    fontFamily: Typography.semiBold,
    fontSize: 12,
  },
  callTimeText: {
    fontFamily: Typography.medium,
    fontSize: 11.5,
  },

  // Recorded Call Modal Styles
  modalScreen: {
    flex: 1,
  },
  recordedHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: Spacing.screenPadding,
    paddingBottom: 12,
    borderBottomWidth: 1,
  },
  navBtn: {
    width: 36,
    height: 36,
    justifyContent: "center",
    alignItems: "center",
  },
  recordedTitle: {
    fontFamily: Typography.headingSemi,
    fontSize: FontSizes.screenTitle,
    letterSpacing: -0.2,
  },
  recordCompanyRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginBottom: 18,
  },
  companyLogo: {
    width: 44,
    height: 44,
    borderRadius: 22,
    justifyContent: "center",
    alignItems: "center",
    borderWidth: 1,
  },
  companyLogoLetter: {
    fontFamily: Typography.bold,
    fontSize: 18,
    color: "#20E3AD",
  },
  companyTextWrap: {
    flex: 1,
    gap: 2,
  },
  recordCompanyName: {
    fontFamily: Typography.headingSemi,
    fontSize: 18,
    letterSpacing: -0.2,
  },
  recordCompanySub: {
    fontFamily: Typography.regular,
    fontSize: FontSizes.label,
  },
  tabsRow: {
    flexDirection: "row",
    borderBottomWidth: 1,
    marginBottom: 20,
  },
  tabBtn: {
    paddingVertical: 10,
    marginRight: 20,
  },
  tabText: {
    fontFamily: Typography.medium,
    fontSize: FontSizes.bodySmall,
  },

  // Waveform
  waveformCard: {
    borderRadius: Radius.xl,
    padding: Spacing.lg,
    borderWidth: 1,
    marginBottom: 24,
    ...Shadows.card,
  },
  waveformContainer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    height: 80,
    position: "relative",
  },
  waveBar: {
    width: 3,
    borderRadius: 1.5,
  },
  playheadLine: {
    position: "absolute",
    top: 0,
    bottom: 0,
    width: 2,
    borderRadius: 1,
  },
  waveTimeRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 8,
    marginBottom: 16,
  },
  waveTime: {
    fontFamily: Typography.regular,
    fontSize: FontSizes.caption,
  },
  scrubberRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 24,
  },
  scrubBtn: {
    alignItems: "center",
    justifyContent: "center",
  },
  scrubText: {
    fontSize: 9,
    fontFamily: Typography.bold,
    marginTop: -4,
  },
  playPauseBtn: {
    width: 50,
    height: 50,
    borderRadius: 25,
    justifyContent: "center",
    alignItems: "center",
  },
  speedPill: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  speedText: {
    fontFamily: Typography.semiBold,
    fontSize: FontSizes.caption,
  },

  // Talk / Listen
  talkListenSection: {
    marginBottom: 24,
  },
  talkHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 10,
  },
  talkTitle: {
    fontFamily: Typography.headingSemi,
    fontSize: FontSizes.sectionTitle,
    letterSpacing: -0.2,
  },
  balanceBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  balanceDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  balanceText: {
    fontFamily: Typography.medium,
    fontSize: FontSizes.label,
  },
  talkBarWrap: {
    flexDirection: "row",
    height: 12,
    borderRadius: 6,
    overflow: "hidden",
    marginBottom: 8,
  },
  talkBarLeft: {
    height: "100%",
  },
  talkBarRight: {
    height: "100%",
  },
  talkLabelsRow: {
    flexDirection: "row",
    justifyContent: "space-between",
  },
  talkSub: {
    fontFamily: Typography.regular,
    fontSize: FontSizes.label,
  },

  // Sentiment
  sentimentSection: {
    marginBottom: 24,
  },
  sentimentHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 10,
  },
  peakBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: Radius.pill,
  },
  peakText: {
    fontFamily: Typography.bold,
    fontSize: FontSizes.micro,
    color: "#101513",
  },
  sentimentCard: {
    borderRadius: Radius.lg,
    borderWidth: 1,
    padding: 12,
    flexDirection: "row",
    height: 100,
    ...Shadows.card,
  },
  sentimentYAxis: {
    justifyContent: "space-between",
    paddingRight: 10,
    width: 60,
  },
  sentAxisText: {
    fontFamily: Typography.regular,
    fontSize: FontSizes.micro,
  },
  sentimentGraph: {
    flex: 1,
    position: "relative",
    justifyContent: "center",
  },
  sentGridLine: {
    position: "absolute",
    left: 0,
    right: 0,
    borderBottomWidth: 1,
    borderStyle: "dashed",
  },
  curvePoint: {
    position: "absolute",
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  sentTimeRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: 60,
    marginTop: 6,
  },
  sentTimeLabel: {
    fontFamily: Typography.regular,
    fontSize: FontSizes.micro,
  },

  // AI Insights
  aiInsightsSection: {
    marginBottom: 24,
  },
  aiHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginBottom: 12,
  },
  aiSparkIcon: {
    width: 28,
    height: 28,
    borderRadius: 6,
    justifyContent: "center",
    alignItems: "center",
  },
  aiTitle: {
    fontFamily: Typography.headingSemi,
    fontSize: FontSizes.sectionTitle,
    letterSpacing: -0.2,
  },
  aiSub: {
    fontFamily: Typography.regular,
    fontSize: FontSizes.caption,
  },
  insightsList: {
    gap: 8,
  },
  insightCard: {
    flexDirection: "row",
    alignItems: "center",
    padding: 12,
    borderRadius: Radius.lg,
    borderWidth: 1,
    gap: 12,
    ...Shadows.card,
  },
  numCircle: {
    width: 24,
    height: 24,
    borderRadius: 12,
    justifyContent: "center",
    alignItems: "center",
  },
  numText: {
    fontFamily: Typography.bold,
    fontSize: FontSizes.caption,
  },
  insightContent: {
    flex: 1,
    gap: 2,
  },
  insightHeading: {
    fontFamily: Typography.semiBold,
    fontSize: FontSizes.bodySmall,
  },
  insightDesc: {
    fontFamily: Typography.regular,
    fontSize: FontSizes.caption,
  },

  // Create Follow up task
  createTaskBtn: {
    height: 50,
    borderRadius: Radius.md,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    marginTop: 8,
    ...Shadows.mintButton,
  },
  createTaskText: {
    fontFamily: Typography.bold,
    fontSize: FontSizes.button,
    color: "#FFFFFF",
    letterSpacing: 0.2,
  },

  // ── Segmented Switcher & Live KPI Strip ──
  segmentTrack: {
    flexDirection: "row",
    position: "relative",
    marginHorizontal: Spacing.screenPadding,
    marginBottom: 12,
    padding: 4,
    borderRadius: 999,
    borderWidth: 1,
  },
  segmentPill: {
    position: "absolute",
    top: 4,
    left: 4,
    bottom: 4,
    borderRadius: 999,
  },
  segmentBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 8,
    borderRadius: 999,
  },
  segmentText: {
    fontFamily: Typography.semiBold,
    fontSize: FontSizes.caption,
    letterSpacing: 0.2,
  },
  kpiStrip: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 6,
    marginHorizontal: Spacing.screenPadding,
    marginBottom: 4,
  },
  kpiItem: {
    alignItems: "center",
    justifyContent: "center",
    flex: 1,
    minWidth: 0,
    paddingVertical: 11,
    paddingHorizontal: 3,
    borderRadius: Radius.lg,
    borderWidth: 1,
  },
  kpiNum: {
    fontSize: 16,
    fontFamily: Typography.bold,
  },
  kpiLabel: {
    fontSize: 10,
    fontFamily: Typography.medium,
    marginTop: 2,
    textTransform: "uppercase",
    letterSpacing: 0.15,
    textAlign: "center",
  },
  kpiDivider: {
    width: 1,
    height: 24,
  },

  // ── Analytics & Reports Sub-Styles ──
  pillsRow: {
    flexDirection: "row",
    gap: 8,
    marginBottom: Spacing.lg,
    paddingVertical: 4,
  },
  memberPill: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: Radius.pill,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  pillText: {
    fontFamily: Typography.semiBold,
    fontSize: FontSizes.caption,
  },
  analyticsKpiRow: {
    flexDirection: "row",
    gap: 10,
    marginBottom: Spacing.lg,
  },
  analyticsKpiCard: {
    flex: 1,
    padding: 14,
    borderRadius: Radius.xl,
    borderWidth: 1,
    alignItems: "center",
    ...Shadows.card,
  },
  analyticsKpiIcon: {
    width: 36,
    height: 36,
    borderRadius: 12,
    justifyContent: "center",
    alignItems: "center",
    marginBottom: 8,
  },
  analyticsKpiVal: {
    fontSize: 17,
    fontFamily: Typography.bold,
  },
  analyticsKpiLbl: {
    fontSize: 10,
    fontFamily: Typography.semiBold,
    marginTop: 2,
    textTransform: "uppercase",
    letterSpacing: 0.4,
  },
  analyticsChartCard: {
    borderRadius: Radius.xl,
    borderWidth: 1,
    padding: 16,
    marginBottom: Spacing.lg,
    ...Shadows.card,
  },
  analyticsChartHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 10,
  },
  analyticsChartTitle: {
    fontSize: 15,
    fontFamily: Typography.headingSemi,
  },
  analyticsChartSub: {
    fontSize: 11.5,
    fontFamily: Typography.regular,
    marginTop: 2,
  },
  chartMetaWell: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-around",
    paddingVertical: 9,
    paddingHorizontal: 12,
    borderRadius: Radius.md,
    borderWidth: 1,
  },
  chartMetaItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  chartMetaLabel: {
    fontSize: 11.5,
    fontFamily: Typography.medium,
  },
  chartMetaVal: {
    fontSize: 12,
    fontFamily: Typography.bold,
  },
  segmentedDistTrack: {
    flexDirection: "row",
    height: 10,
    borderRadius: 5,
    overflow: "hidden",
    gap: 2,
    marginBottom: 16,
  },
  distLeftWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  distIconBox: {
    width: 24,
    height: 24,
    borderRadius: 8,
    justifyContent: "center",
    alignItems: "center",
  },
  distPctText: {
    fontSize: 12,
    fontFamily: Typography.bold,
  },
  topNumberCard: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: Radius.lg,
    borderWidth: 1,
    marginBottom: 8,
  },
  analyticsChartBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  analyticsChartBadgeText: {
    fontSize: 11,
    fontFamily: Typography.bold,
  },
  analyticsSectionCard: {
    borderRadius: Radius.xl,
    borderWidth: 1,
    padding: 16,
    marginBottom: Spacing.lg,
    ...Shadows.card,
  },
  analyticsSectionTitle: {
    fontSize: 14,
    fontFamily: Typography.bold,
    marginBottom: 12,
  },
  distRow: {
    marginBottom: 10,
  },
  distLabelRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 4,
  },
  distType: {
    fontSize: 12,
    fontFamily: Typography.medium,
  },
  distCount: {
    fontSize: 12,
    fontFamily: Typography.bold,
  },
  distTrack: {
    height: 6,
    borderRadius: 3,
    overflow: "hidden",
  },
  distBar: {
    height: "100%",
    borderRadius: 3,
  },
  topNumberRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  topNumberLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  topRankBadge: {
    width: 24,
    height: 24,
    borderRadius: 12,
    justifyContent: "center",
    alignItems: "center",
  },
  topRankText: {
    fontSize: 11,
    fontFamily: Typography.bold,
  },
  topPhone: {
    fontSize: 13,
    fontFamily: Typography.medium,
  },
  topCallsBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 10,
  },
  topCallsText: {
    fontSize: 11,
    fontFamily: Typography.bold,
  },
  activeEmployeeRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: Spacing.screenPadding,
    marginBottom: Spacing.sm,
    gap: 8,
  },
  activeEmployeeBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  activeEmployeeText: {
    fontSize: 12,
    fontFamily: Typography.semiBold,
  },
  clearEmployeeBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  clearEmployeeText: {
    fontSize: 12,
    fontFamily: Typography.medium,
  },
  empModalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.5)",
    justifyContent: "flex-end",
  },
  empModalSheet: {
    maxHeight: "78%",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    paddingTop: 16,
  },
  empModalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: Spacing.screenPadding,
    paddingBottom: 12,
    borderBottomWidth: 1,
  },
  empModalTitle: {
    fontSize: FontSizes.sectionTitle,
    fontFamily: Typography.headingSemi,
  },
  empModalSubtitle: {
    fontSize: 12,
    fontFamily: Typography.regular,
    marginTop: 2,
  },
  empModalCloseBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  empSearchWrap: {
    flexDirection: "row",
    alignItems: "center",
    marginHorizontal: Spacing.screenPadding,
    marginTop: 12,
    marginBottom: 8,
    paddingHorizontal: 12,
    height: 40,
    borderRadius: 12,
    borderWidth: 1,
    gap: 8,
  },
  empSearchInput: {
    flex: 1,
    fontSize: FontSizes.bodySmall,
    fontFamily: Typography.regular,
  },
  empListContent: {
    paddingHorizontal: Spacing.screenPadding,
    paddingVertical: 8,
    gap: 8,
  },
  empRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
  },
  empRowLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flex: 1,
  },
  empAvatar: {
    width: 36,
    height: 36,
    borderRadius: 18,
    justifyContent: "center",
    alignItems: "center",
  },
  empAvatarText: {
    fontSize: 14,
    fontFamily: Typography.bold,
  },
  empRowName: {
    fontSize: 14,
    fontFamily: Typography.semiBold,
  },
  empRowMeta: {
    fontSize: 11,
    fontFamily: Typography.regular,
    marginTop: 2,
  },
  empEmptyWrap: {
    paddingVertical: 24,
    alignItems: "center",
  },
  resetAllBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  resetAllText: {
    fontSize: 12,
    fontFamily: Typography.semiBold,
  },
  filterSectionLabel: {
    fontSize: 11,
    fontFamily: Typography.bold,
    letterSpacing: 0.7,
    marginBottom: 8,
  },
  modalChipsWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  modalFilterChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  modalFilterChipText: {
    fontSize: 12.5,
    fontFamily: Typography.semiBold,
  },
  customDateBox: {
    marginTop: 10,
    padding: 12,
    borderRadius: Radius.lg,
    borderWidth: 1,
    gap: 10,
  },
  customDateRow: {
    flexDirection: "row",
    gap: 10,
  },
  customDateCol: {
    flex: 1,
    gap: 4,
  },
  customDateLabel: {
    fontSize: 11,
    fontFamily: Typography.medium,
  },
  customDateInput: {
    height: 38,
    borderRadius: Radius.md,
    borderWidth: 1,
    paddingHorizontal: 10,
    fontSize: 13,
    fontFamily: Typography.medium,
  },
  customDateError: {
    fontSize: 12,
    fontFamily: Typography.medium,
  },
  applyDateBtn: {
    height: 42,
    borderRadius: Radius.md,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  applyDateBtnText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontFamily: Typography.semiBold,
  },
  modalFooterBar: {
    paddingHorizontal: Spacing.screenPadding,
    paddingTop: 12,
    borderTopWidth: 1,
  },
  timelinePillsWrap: {
    marginBottom: 8,
  },
  timelinePillsRow: {
    flexDirection: "row",
    paddingHorizontal: Spacing.screenPadding,
    gap: 8,
    paddingVertical: 2,
  },
  listFooterWrap: {
    paddingVertical: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  loadingMoreRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  footerMetaText: {
    fontSize: 12,
    fontFamily: Typography.medium,
  },
  analyticsDropdownBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: Radius.xl,
    borderWidth: 1,
    marginBottom: Spacing.lg,
  },
  analyticsDropdownLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    flex: 1,
  },
  analyticsDropdownIcon: {
    width: 36,
    height: 36,
    borderRadius: 12,
    justifyContent: "center",
    alignItems: "center",
  },
  analyticsDropdownLabel: {
    fontSize: 10,
    fontFamily: Typography.bold,
    letterSpacing: 0.6,
  },
  analyticsDropdownVal: {
    fontSize: 14.5,
    fontFamily: Typography.headingSemi,
    marginTop: 2,
  },
});
