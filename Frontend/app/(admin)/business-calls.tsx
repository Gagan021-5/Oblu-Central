/**
 * Business Calls (Isolated WhatsApp Business Testing Sub-App — Admins Only)
 * Uses standalone /api/business-calls/ endpoints (BusinessCallLog table),
 * completely isolated from call_tracking.CallLog (SIM calls & audio recordings).
 */

import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Modal,
  ScrollView,
  RefreshControl,
  Platform,
  AppState,
  useWindowDimensions,
  Animated,
} from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import api from "@/services/api";
import AppLineChart from "@/components/charts/AppLineChart";
import { useAuth } from "@/contexts/AuthContext";
import { isAdminUser } from "@/services/permissionService";
import { useEmployeeTheme } from "@/constants/employeeTheme";
import { Typography, FontSizes, Spacing, Radius, Shadows } from "@/constants/theme";
import { SearchBar } from "@/components/ui/SearchBar";
import { StatusPill } from "@/components/ui/StatusPill";
import { SkeletonCardList, SkeletonBlock } from "@/components/ui/SkeletonCard";
import { SubAppHomeButton } from "@/components/navigation/SubAppHomeButton";
import { triggerSelectionHaptic } from "@/utils/haptics";

interface BusinessCallLogItem {
  id: number;
  user: number;
  username: string;
  phone_number: string;
  call_type: "incoming" | "outgoing" | "missed";
  duration: number;
  timestamp: string;
  synced_at?: string;
  contact_label?: string;
  contact_name?: string | null;
  contact_type?: "customer" | "employee" | null;
}

interface TeamUserItem {
  id: number;
  username: string;
}

interface StatsResponse {
  total_calls: number;
  total_duration: number;
  calls_by_type?: {
    incoming?: number;
    outgoing?: number;
    missed?: number;
  };
  top_numbers?: Array<{
    phone_number: string;
    contact_label?: string;
    count: number;
    contact_name?: string | null;
    contact_type?: "customer" | "employee" | null;
  }>;
  daily_trend?: Array<{
    date: string;
    calls: number;
    duration?: number;
  }>;
}

type FilterType = "all" | "incoming" | "outgoing" | "missed";
type DatePresetType = "all" | "today" | "1d" | "1w" | "1m" | "3m" | "custom";
type MainTabType = "timeline" | "analytics";
type TimelineRow =
  | { kind: "header"; key: string; title: string; count: number }
  | { kind: "item"; key: string; log: BusinessCallLogItem };

const WEEKDAY_LABELS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

const EMPTY_STATS: StatsResponse = {
  total_calls: 0,
  total_duration: 0,
  calls_by_type: { incoming: 0, outgoing: 0, missed: 0 },
  top_numbers: [],
  daily_trend: [],
};

const formatYMD = (d: Date) => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

const formatDuration = (seconds: number) => {
  if (!seconds || seconds <= 0) return "0s";
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
};

const formatTime = (ts: string) => {
  try {
    const d = new Date(ts);
    const timeStr = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const now = new Date();
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    if (d.toDateString() === now.toDateString()) return `Today, ${timeStr}`;
    if (d.toDateString() === yesterday.toDateString()) return `Yesterday, ${timeStr}`;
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

const getContactColor = (
  contactType: "customer" | "employee" | null | undefined,
  isDark: boolean,
  fallback: string
) => {
  if (contactType === "customer") return isDark ? "#34D399" : "#059669";
  if (contactType === "employee") return isDark ? "#818CF8" : "#4F46E5";
  return fallback;
};

export default function AdminBusinessCallsScreen() {
  const insets = useSafeAreaInsets();
  const { width: screenWidth } = useWindowDimensions();
  const { t, isDark } = useEmployeeTheme();
  const { user, permissionProfile } = useAuth();

  const isAdm = isAdminUser(user, permissionProfile);

  // Segmented Tab (Timeline vs Analytics & Reports)
  const [activeMainTab, setActiveMainTab] = useState<MainTabType>("timeline");
  const [segmentTrackWidth, setSegmentTrackWidth] = useState(0);
  const tabAnim = useRef(new Animated.Value(0)).current;

  const switchMainTab = (next: MainTabType) => {
    if (next === activeMainTab) return;
    triggerSelectionHaptic();
    setActiveMainTab(next);
    Animated.spring(tabAnim, {
      toValue: next === "timeline" ? 0 : 1,
      useNativeDriver: true,
      tension: 120,
      friction: 16,
    }).start();
  };

  // User Filter
  const [selectedUserId, setSelectedUserId] = useState<string>("all");
  const [teamMembers, setTeamMembers] = useState<TeamUserItem[]>([]);

  // Filters
  const [datePreset, setDatePreset] = useState<DatePresetType>("today");
  const [customStartDate, setCustomStartDate] = useState<string>(() => formatYMD(new Date()));
  const [customEndDate, setCustomEndDate] = useState<string>(() => formatYMD(new Date()));
  const [selectedType, setSelectedType] = useState<FilterType>("all");
  const [searchPhone, setSearchPhone] = useState<string>("");
  const [debouncedSearch, setDebouncedSearch] = useState<string>("");

  // Timeline & Stats Data
  const [logs, setLogs] = useState<BusinessCallLogItem[]>([]);
  const [stats, setStats] = useState<StatsResponse>(EMPTY_STATS);
  const [statsLoading, setStatsLoading] = useState<boolean>(true);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [page, setPage] = useState<number>(1);
  const loadingMoreRef = useRef(false);

  // Chart Zoom
  const [chartZoom, setChartZoom] = useState<number>(1);

  // Modals (Unified Filter Modal + Custom Calendar Picker)
  const [employeeModalVisible, setEmployeeModalVisible] = useState<boolean>(false);
  const [draftStartDate, setDraftStartDate] = useState<string>(() => formatYMD(new Date()));
  const [draftEndDate, setDraftEndDate] = useState<string>(() => formatYMD(new Date()));
  const [calendarModalVisible, setCalendarModalVisible] = useState<boolean>(false);
  const [calendarTarget, setCalendarTarget] = useState<"start" | "end">("start");
  const [calendarCursor, setCalendarCursor] = useState<Date>(() => new Date());

  const isMeUser = useCallback(
    (uid?: number, uname?: string) => {
      if (user?.id && uid && Number(uid) === Number(user.id)) return true;
      if (user?.username && uname && uname.toLowerCase() === user.username.toLowerCase()) {
        return true;
      }
      return false;
    },
    [user?.id, user?.username]
  );

  // Search debounce
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchPhone.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [searchPhone]);

  // Date range preset mapping
  const activeDateRange = useMemo(() => {
    const now = new Date();
    const todayStr = formatYMD(now);
    if (datePreset === "today") {
      return { start: todayStr, end: todayStr, label: "Today" };
    }
    if (datePreset === "1d") {
      const y = new Date(now);
      y.setDate(y.getDate() - 1);
      return { start: formatYMD(y), end: todayStr, label: "Yesterday" };
    }
    if (datePreset === "1w") {
      const w = new Date(now);
      w.setDate(w.getDate() - 6);
      return { start: formatYMD(w), end: todayStr, label: "Past 1 Week" };
    }
    if (datePreset === "1m") {
      const m = new Date(now);
      m.setDate(m.getDate() - 29);
      return { start: formatYMD(m), end: todayStr, label: "Past 1 Month" };
    }
    if (datePreset === "3m") {
      const m3 = new Date(now);
      m3.setDate(m3.getDate() - 89);
      return { start: formatYMD(m3), end: todayStr, label: "Past 3 Months" };
    }
    if (datePreset === "custom") {
      return {
        start: customStartDate,
        end: customEndDate,
        label: `${customStartDate.slice(5)} → ${customEndDate.slice(5)}`,
      };
    }
    return { start: "", end: "", label: "All Time" };
  }, [datePreset, customStartDate, customEndDate]);

  const fetchStatsAndUsers = useCallback(async () => {
    if (!isAdm) return;
    try {
      setStatsLoading(true);
      const endpoint =
        selectedUserId !== "all"
          ? `/business-calls/stats/${selectedUserId}/`
          : "/business-calls/stats/";
      const params: Record<string, string> = {};
      if (selectedUserId === "all") params.exclude_self = "1";
      if (activeDateRange.start) params.start_date = activeDateRange.start;
      if (activeDateRange.end) params.end_date = activeDateRange.end;

      const [statsRes, usersRes] = await Promise.allSettled([
        api.get(endpoint, { params }),
        api.get("/business-calls/users/", {
          params: { exclude_self: "1", linked_only: "1" },
        }),
      ]);
      if (statsRes.status === "fulfilled") {
        setStats(statsRes.value.data || EMPTY_STATS);
      } else {
        setStats(EMPTY_STATS);
      }
      if (usersRes.status === "fulfilled") {
        const list = usersRes.value.data?.results || usersRes.value.data || [];
        const linkedOnly = (Array.isArray(list) ? list : []).filter(
          (u: any) =>
            u.device_linked === true ||
            Boolean(u.consent_given) ||
            Number(u.total_business_calls || u.total_call_logs || 0) > 0
        );
        setTeamMembers(linkedOnly);
      }
    } finally {
      setStatsLoading(false);
    }
  }, [isAdm, selectedUserId, activeDateRange.start, activeDateRange.end]);

  const fetchLogs = useCallback(
    async (pageNum = 1, append = false, silent = false) => {
      if (!isAdm) return;
      if (!append && !silent) {
        setPage(1);
        setLoading(true);
      }
      try {
        const params: Record<string, string> = {
          page: String(pageNum),
          page_size: "25",
        };
        if (selectedUserId !== "all") {
          params.user_id = selectedUserId;
        } else {
          params.exclude_self = "1";
        }
        if (selectedType !== "all") params.call_type = selectedType;
        if (activeDateRange.start) params.start_date = activeDateRange.start;
        if (activeDateRange.end) params.end_date = activeDateRange.end;
        if (debouncedSearch) params.search = debouncedSearch;

        const response = await api.get("/business-calls/", { params });
        const data = response.data;
        const results: BusinessCallLogItem[] = data.results || data || [];

        if (typeof data.count === "number") {
          setTotalCount(data.count);
        } else if (!append) {
          setTotalCount(results.length);
        }

        if (append) {
          setLogs((prev) => {
            const seen = new Set(prev.map((p) => p.id));
            return [...prev, ...results.filter((r) => !seen.has(r.id))];
          });
        } else {
          setLogs(results);
        }
        setHasMore(Boolean(data.next));
      } catch {
        if (!append) {
          setLogs([]);
          setTotalCount(0);
        }
      } finally {
        setLoading(false);
        setLoadingMore(false);
        setRefreshing(false);
        loadingMoreRef.current = false;
      }
    },
    [
      isAdm,
      selectedUserId,
      selectedType,
      activeDateRange.start,
      activeDateRange.end,
      debouncedSearch,
    ]
  );

  useEffect(() => {
    fetchStatsAndUsers();
  }, [fetchStatsAndUsers]);

  useEffect(() => {
    fetchLogs(1, false);
  }, [fetchLogs]);

  // 15s background polling when active
  useEffect(() => {
    if (!isAdm) return;
    const id = setInterval(() => {
      if (AppState.currentState === "active") {
        fetchLogs(1, false, true);
        fetchStatsAndUsers();
      }
    }, 15000);
    return () => clearInterval(id);
  }, [isAdm, fetchLogs, fetchStatsAndUsers]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    await Promise.all([fetchStatsAndUsers(), fetchLogs(1, false, true)]);
  }, [fetchStatsAndUsers, fetchLogs]);

  const loadMore = () => {
    if (loading || loadingMore || loadingMoreRef.current || !hasMore) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    const nextPage = page + 1;
    setPage(nextPage);
    fetchLogs(nextPage, true, true);
  };

  const timelineRows = useMemo<TimelineRow[]>(() => {
    const rows: TimelineRow[] = [];
    const todayStr = new Date().toDateString();
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const yestStr = yesterday.toDateString();

    const groups = new Map<string, BusinessCallLogItem[]>();
    for (const log of logs) {
      const d = new Date(log.timestamp);
      const title = isNaN(d.getTime())
        ? "Unknown"
        : d.toDateString() === todayStr
          ? "Today"
          : d.toDateString() === yestStr
            ? "Yesterday"
            : d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
      const bucket = groups.get(title);
      if (bucket) bucket.push(log);
      else groups.set(title, [log]);
    }

    groups.forEach((items, title) => {
      rows.push({ kind: "header", key: `hdr_${title}`, title, count: items.length });
      for (const log of items) {
        rows.push({ kind: "item", key: `wa_${log.id}`, log });
      }
    });
    return rows;
  }, [logs]);

  const selectedEmployeeName = useMemo(() => {
    if (selectedUserId === "all") return "All Users";
    const found = teamMembers.find((m) => String(m.id) === selectedUserId);
    return found?.username || "Selected User";
  }, [selectedUserId, teamMembers]);

  const showEmployeeFilterChip = selectedUserId !== "all";

  const periodTotal = stats.total_calls ?? 0;
  const incomingCalls = stats.calls_by_type?.incoming ?? 0;
  const outgoingCalls = stats.calls_by_type?.outgoing ?? 0;
  const missedCalls = stats.calls_by_type?.missed ?? 0;
  const displayDuration = stats.total_duration ?? 0;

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
    if (days.length === 0) days.push(formatYMD(new Date()));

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
    const slicedData = allData.slice(-windowSize);
    const slicedLabels = fullLabels.slice(-windowSize);
    const labelStep = Math.max(1, Math.ceil(slicedLabels.length / 7));
    const displayLabels = slicedLabels.map((lbl, idx) =>
      idx % labelStep === 0 || idx === slicedLabels.length - 1 ? lbl : ""
    );
    return {
      labels: displayLabels,
      data: slicedData,
      peak: allData.length ? Math.max(...allData) : 0,
      avg: allData.length
        ? (allData.reduce((a, b) => a + b, 0) / allData.length).toFixed(1)
        : "0",
    };
  }, [stats?.daily_trend, activeDateRange.start, activeDateRange.end, chartZoom]);

  const calendarDays = useMemo(() => {
    const year = calendarCursor.getFullYear();
    const month = calendarCursor.getMonth();
    const firstDayOfWeek = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells: Array<{ day: number | null; ymd: string | null }> = [];
    for (let i = 0; i < firstDayOfWeek; i++) cells.push({ day: null, ymd: null });
    for (let d = 1; d <= daysInMonth; d++) {
      const mStr = String(month + 1).padStart(2, "0");
      const dStr = String(d).padStart(2, "0");
      cells.push({ day: d, ymd: `${year}-${mStr}-${dStr}` });
    }
    return cells;
  }, [calendarCursor]);

  const openCustomCalendar = () => {
    setDraftStartDate(customStartDate);
    setDraftEndDate(customEndDate);
    setCalendarTarget("start");
    const parsed = new Date(`${customStartDate}T00:00:00`);
    setCalendarCursor(isNaN(parsed.getTime()) ? new Date() : parsed);
    setEmployeeModalVisible(false);
    setCalendarModalVisible(true);
  };

  const handleCalendarDayPress = (ymd: string) => {
    triggerSelectionHaptic();
    if (calendarTarget === "start") {
      setDraftStartDate(ymd);
      if (ymd > draftEndDate) setDraftEndDate(ymd);
      setCalendarTarget("end");
    } else {
      if (ymd < draftStartDate) setDraftStartDate(ymd);
      else setDraftEndDate(ymd);
    }
  };

  const applyCustomCalendar = () => {
    setCustomStartDate(draftStartDate);
    setCustomEndDate(draftEndDate);
    setDatePreset("custom");
    setCalendarModalVisible(false);
  };

  // Hard Admin-Only UI Guard
  if (!isAdm) {
    return (
      <View style={[styles.container, { backgroundColor: t.bg }]}>
        <View
          style={[
            styles.topBar,
            { paddingTop: Math.max(insets.top, 14), borderBottomColor: t.border },
          ]}
        >
          <TouchableOpacity
            style={styles.backBtn}
            onPress={() => (router.canGoBack() ? router.back() : router.replace("/(employee)" as any))}
            activeOpacity={0.7}
          >
            <Ionicons name="arrow-back" size={22} color={t.text} />
          </TouchableOpacity>
          <Text style={[styles.screenHeading, { color: t.text }]}>Business Calls</Text>
          <SubAppHomeButton size={38} isAdmin={false} />
        </View>

        <View style={styles.emptyWrap}>
          <Ionicons name="shield-outline" size={44} color={t.danger} />
          <Text style={[styles.emptyTitle, { color: t.text }]}>
            Admin Access Required
          </Text>
          <Text style={[styles.emptySubtitle, { color: t.textSecondary }]}>
            Business Calls testing sub-app is restricted to administrators only.
          </Text>
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: t.bg }]}>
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
          onPress={() =>
            router.canGoBack() ? router.back() : router.replace("/(admin)/users")
          }
          activeOpacity={0.7}
        >
          <Ionicons name="arrow-back" size={22} color={t.text} />
        </TouchableOpacity>
        <Text style={[styles.screenHeading, { color: t.text }]}>
          Business Calls
        </Text>
        <View style={styles.topBarRight}>
          <SubAppHomeButton size={38} isAdmin />
        </View>
      </View>

      <View
        onLayout={(e) => setSegmentTrackWidth(e.nativeEvent.layout.width)}
        style={[
          styles.segmentTrack,
          { backgroundColor: t.surfaceAlt, borderColor: t.border },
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
        {/* VIEW 1: TIMELINE */}
        <View style={{ flex: 1, display: activeMainTab === "timeline" ? "flex" : "none" }}>
          <View style={styles.kpiStrip}>
            {(
              [
                {
                  key: "all" as FilterType,
                  label: "TOTAL",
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
                  icon: "arrow-down" as const,
                },
                {
                  key: "outgoing" as FilterType,
                  label: "OUTGOING",
                  value: outgoingCalls,
                  color: isDark ? "#60A5FA" : "#2563EB",
                  activeBorder: isDark ? "#60A5FA" : "#2563EB",
                  activeBg: isDark ? "#132238" : "#EFF6FF",
                  icon: "arrow-up" as const,
                },
                {
                  key: "missed" as FilterType,
                  label: "MISSED",
                  value: missedCalls,
                  color: t.danger,
                  activeBorder: t.danger,
                  activeBg: isDark ? "#2B161A" : "#FEF2F2",
                  icon: "close" as const,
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
                      backgroundColor: isSelected ? card.activeBg : t.surface,
                      borderColor: isSelected ? card.activeBorder : t.border,
                    },
                    Shadows.card,
                    isDark && !isSelected && { borderTopColor: "rgba(255, 255, 255, 0.12)" },
                  ]}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                    {card.icon && (
                      <Ionicons name={card.icon} size={13} color={card.color} />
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
                    adjustsFontSizeToFit
                    minimumFontScale={0.72}
                    maxFontSizeMultiplier={1}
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
          </View>

          <View style={styles.searchSection}>
            <SearchBar
              value={searchPhone}
              onChangeText={setSearchPhone}
              placeholders={[
                'Search "customer"',
                'Search "employee"',
                'Search "contact"',
                'Search "phone number"',
              ]}
              intervalMs={2000}
              onClear={() => setSearchPhone("")}
              onFilterPress={() => setEmployeeModalVisible(true)}
              filterActive={showEmployeeFilterChip || datePreset !== "all"}
            />
          </View>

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
                  setSelectedUserId("all");
                  setDatePreset("all");
                }}
                style={[
                  styles.clearEmployeeBtn,
                  { backgroundColor: t.surface, borderColor: t.border },
                ]}
              >
                <Text style={[styles.clearEmployeeText, { color: t.textSecondary }]}>
                  Reset
                </Text>
              </TouchableOpacity>
            </View>
          )}

          {loading && logs.length === 0 ? (
            <View style={{ paddingHorizontal: Spacing.screenPadding, paddingTop: 6 }}>
              <SkeletonCardList count={6} height={96} />
            </View>
          ) : logs.length === 0 ? (
            <View style={styles.emptyWrap}>
              <Ionicons name="logo-whatsapp" size={44} color={t.primary} />
              <Text style={[styles.emptyTitle, { color: t.text }]}>
                No Business Calls Yet
              </Text>
              <Text style={[styles.emptySubtitle, { color: t.textSecondary }]}>
                Synced WhatsApp Business calls from employees will appear here automatically.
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
                        ? `Showing ${logs.length}${totalCount ? ` of ${totalCount}` : ""} calls · Scroll for more`
                        : `Showing all ${logs.length} calls`}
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
                const isMissed = log.call_type === "missed";
                const iconColor = isMissed
                  ? t.danger
                  : isIncoming
                    ? t.primary
                    : isDark
                      ? "#60A5FA"
                      : "#2563EB";
                const iconName = isMissed
                  ? "close"
                  : isIncoming
                    ? "arrow-down"
                    : "arrow-up";

                const avatarBg = isMissed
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

                const pillVariant = isMissed
                  ? "overdue"
                  : isIncoming
                    ? "paid"
                    : "stage_contacted";

                const contactDisplay =
                  log.contact_name ||
                  (log.contact_label && log.contact_label.trim()) ||
                  log.phone_number;

                return (
                  <View
                    style={[
                      styles.callRow,
                      { backgroundColor: t.surface, borderColor: t.border },
                      isDark && { borderTopColor: "rgba(255, 255, 255, 0.12)" },
                    ]}
                  >
                    <View style={styles.callTopRow}>
                      <View style={styles.callIdentityRow}>
                        <View
                          style={[
                            styles.callAvatar,
                            {
                              backgroundColor: avatarBg,
                              borderColor: isMissed
                                ? "rgba(239, 68, 68, 0.25)"
                                : isIncoming
                                  ? "rgba(0, 168, 121, 0.25)"
                                  : "rgba(59, 130, 246, 0.25)",
                              borderWidth: 1,
                            },
                          ]}
                        >
                          <Ionicons name={iconName} size={17} color={iconColor} />
                        </View>

                        <View style={styles.callDetails}>
                          <Text
                            style={[styles.callerName, { color: t.text }]}
                            numberOfLines={1}
                          >
                            {isMeUser(log.user, log.username)
                              ? "Me"
                              : log.username || log.phone_number}
                          </Text>
                          <View style={styles.callPhoneRow}>
                            <Ionicons
                              name={
                                log.contact_type === "customer"
                                  ? "person-circle-outline"
                                  : log.contact_type === "employee"
                                    ? "people-outline"
                                    : "logo-whatsapp"
                              }
                              size={13}
                              color={getContactColor(
                                log.contact_type,
                                isDark,
                                t.textSecondary
                              )}
                            />
                            <Text
                              style={[
                                styles.callMeta,
                                {
                                  color: getContactColor(
                                    log.contact_type,
                                    isDark,
                                    t.textSecondary
                                  ),
                                  fontFamily: log.contact_name
                                    ? Typography.semiBold
                                    : Typography.regular,
                                },
                              ]}
                              numberOfLines={1}
                            >
                              {contactDisplay}
                            </Text>
                          </View>
                        </View>
                      </View>

                      <StatusPill
                        label={log.call_type}
                        variant={pillVariant}
                        size="small"
                        showDot={!isMissed}
                      />
                    </View>

                    <View
                      style={[
                        styles.callMetaWell,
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
                      <View style={styles.callMetaLeft}>
                        <View style={[styles.callMetaChip, { flexShrink: 0 }]}>
                          <Ionicons name="time-outline" size={13} color={t.textSecondary} />
                          <Text
                            numberOfLines={1}
                            style={[
                              styles.callDurationText,
                              { color: t.text, fontVariant: ["tabular-nums"] },
                            ]}
                          >
                            {formatDuration(log.duration)}
                          </Text>
                        </View>
                        <View
                          style={[
                            styles.metaDot,
                            { backgroundColor: t.border, flexShrink: 0 },
                          ]}
                        />
                        <View style={[styles.callMetaChip, { flexShrink: 1, minWidth: 0 }]}>
                          <Ionicons
                            name="calendar-outline"
                            size={12}
                            color={t.textSecondary}
                          />
                          <Text
                            numberOfLines={1}
                            ellipsizeMode="tail"
                            style={[
                              styles.callTimeText,
                              {
                                color: t.textSecondary,
                                fontVariant: ["tabular-nums"],
                                flexShrink: 1,
                              },
                            ]}
                          >
                            {formatTime(log.timestamp)}
                          </Text>
                        </View>
                      </View>

                      <View
                        style={[
                          styles.sourceChip,
                          { backgroundColor: t.primarySurface },
                        ]}
                      >
                        <Ionicons name="logo-whatsapp" size={11} color={t.primary} />
                        <Text style={[styles.sourceChipText, { color: t.primary }]}>
                          Business
                        </Text>
                      </View>
                    </View>
                  </View>
                );
              }}
            />
          )}
        </View>

        {/* VIEW 2: ANALYTICS & REPORTS */}
        <View style={{ flex: 1, display: activeMainTab === "analytics" ? "flex" : "none" }}>
          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{
              paddingHorizontal: Spacing.screenPadding,
              paddingBottom: Math.max(insets.bottom, 16) + 110,
            }}
          >
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => setEmployeeModalVisible(true)}
              style={[
                styles.employeeFilterBar,
                { backgroundColor: t.surface, borderColor: t.border },
                isDark && { borderTopColor: "rgba(255, 255, 255, 0.12)" },
              ]}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                <View
                  style={[
                    styles.employeeFilterIcon,
                    { backgroundColor: t.primarySurface },
                  ]}
                >
                  <Ionicons name="people" size={16} color={t.primary} />
                </View>
                <View>
                  <Text style={[styles.employeeFilterLabel, { color: t.textSecondary }]}>
                    FILTER BY USER
                  </Text>
                  <Text style={[styles.employeeFilterVal, { color: t.text }]}>
                    {selectedEmployeeName}
                  </Text>
                </View>
              </View>
              <Ionicons name="chevron-down" size={18} color={t.textSecondary} />
            </TouchableOpacity>

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.dateChipsRow}
            >
              {(
                [
                  { id: "all", label: "All Time" },
                  { id: "today", label: "Today" },
                  { id: "1d", label: "Yesterday" },
                  { id: "1w", label: "Past 1 Week" },
                  { id: "1m", label: "Past 1 Month" },
                  { id: "3m", label: "Past 3 Months" },
                  { id: "custom", label: "Custom" },
                ] as const
              ).map((preset) => {
                const isSelected = datePreset === preset.id;
                return (
                  <TouchableOpacity
                    key={preset.id}
                    activeOpacity={0.75}
                    onPress={() => {
                      if (preset.id === "custom") {
                        openCustomCalendar();
                      } else {
                        triggerSelectionHaptic();
                        setDatePreset(preset.id);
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
              <View style={{ paddingTop: 8, gap: 12 }}>
                <SkeletonBlock height={94} borderRadius={16} />
                <SkeletonBlock height={210} borderRadius={18} />
                <SkeletonCardList count={3} height={76} />
              </View>
            ) : (
              <>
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
                          borderColor: "rgba(0, 168, 121, 0.2)",
                          borderWidth: 1,
                        },
                      ]}
                    >
                      <Ionicons name="logo-whatsapp" size={16} color={t.primary} />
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
                      Business Calls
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
                          borderColor: "rgba(0, 168, 121, 0.2)",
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
                        Daily Business Call Volume
                      </Text>
                      <Text style={[styles.analyticsChartSub, { color: t.textSecondary }]}>
                        {activeDateRange.label} activity trend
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
                          onPress={() =>
                            setChartZoom((z) => Math.max(1, Number((z - 0.5).toFixed(1))))
                          }
                          disabled={chartZoom <= 1}
                          style={{
                            paddingHorizontal: 8,
                            paddingVertical: 4,
                            opacity: chartZoom <= 1 ? 0.4 : 1,
                          }}
                        >
                          <Ionicons name="remove" size={14} color={t.text} />
                        </TouchableOpacity>
                        <Text
                          style={{
                            fontSize: 11,
                            fontFamily: Typography.semiBold,
                            color: t.primary,
                            paddingHorizontal: 4,
                          }}
                        >
                          {chartZoom}x
                        </Text>
                        <TouchableOpacity
                          onPress={() =>
                            setChartZoom((z) => Math.min(3, Number((z + 0.5).toFixed(1))))
                          }
                          disabled={chartZoom >= 3}
                          style={{
                            paddingHorizontal: 8,
                            paddingVertical: 4,
                            opacity: chartZoom >= 3 ? 0.4 : 1,
                          }}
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
                          {activeDateRange.label}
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
                    width={Math.max(260, screenWidth - Spacing.screenPadding * 2 - 36)}
                    height={190}
                    fromZero
                    withShadow
                    withInnerLines
                    withOuterLines={false}
                    chartConfig={{
                      backgroundColor: t.surface,
                      backgroundGradientFrom: t.surface,
                      backgroundGradientTo: t.surface,
                      decimalPlaces: 0,
                      color: () => t.primary,
                      labelColor: () => t.textSecondary,
                      propsForDots: {
                        r: "4",
                        strokeWidth: "2",
                        stroke: t.primary,
                      },
                      propsForBackgroundLines: {
                        strokeDasharray: "4,4",
                        stroke: t.border,
                      },
                    }}
                    bezier
                    style={{ marginVertical: 4, borderRadius: 12 }}
                  />

                  <View
                    style={[
                      styles.chartMetaWell,
                      { backgroundColor: t.surfaceAlt, borderColor: t.border },
                    ]}
                  >
                    <View style={styles.chartMetaItem}>
                      <Text style={[styles.chartMetaLabel, { color: t.textSecondary }]}>
                        Peak:
                      </Text>
                      <Text style={[styles.chartMetaVal, { color: t.text }]}>
                        {trendData.peak} calls
                      </Text>
                    </View>
                    <View style={styles.chartMetaItem}>
                      <Text style={[styles.chartMetaLabel, { color: t.textSecondary }]}>
                        Daily Avg:
                      </Text>
                      <Text style={[styles.chartMetaVal, { color: t.primary }]}>
                        {trendData.avg}
                      </Text>
                    </View>
                  </View>
                </View>

                {stats.top_numbers && stats.top_numbers.length > 0 && (
                  <View
                    style={[
                      styles.analyticsChartCard,
                      { backgroundColor: t.surface, borderColor: t.border },
                      isDark && { borderTopColor: "rgba(255, 255, 255, 0.12)" },
                    ]}
                  >
                    <Text
                      style={[
                        styles.analyticsChartTitle,
                        { color: t.text, marginBottom: 10 },
                      ]}
                    >
                      Top Business Contacts
                    </Text>
                    {stats.top_numbers.map((item, idx) => (
                      <View
                        key={`${item.phone_number}_${idx}`}
                        style={[
                          styles.topNumberCard,
                          { backgroundColor: t.surfaceAlt, borderColor: t.border },
                        ]}
                      >
                        <View style={{ flex: 1, paddingRight: 8 }}>
                          <Text
                            style={{
                              fontFamily: Typography.semiBold,
                              fontSize: 13.5,
                              color: getContactColor(item.contact_type, isDark, t.text),
                            }}
                            numberOfLines={1}
                          >
                            {item.contact_name || item.contact_label || item.phone_number}
                          </Text>
                          {item.contact_name ? (
                            <Text
                              style={{
                                fontFamily: Typography.regular,
                                fontSize: 11.5,
                                color: t.textSecondary,
                              }}
                            >
                              {item.phone_number}
                            </Text>
                          ) : null}
                        </View>
                        <View
                          style={[
                            styles.analyticsChartBadge,
                            { backgroundColor: t.primarySurface },
                          ]}
                        >
                          <Text style={[styles.analyticsChartBadgeText, { color: t.primary }]}>
                            {item.count} calls
                          </Text>
                        </View>
                      </View>
                    ))}
                  </View>
                )}
              </>
            )}
          </ScrollView>
        </View>
      </View>

      {/* FILTER MODAL */}
      <Modal
        visible={employeeModalVisible}
        animationType="slide"
        transparent
        onRequestClose={() => setEmployeeModalVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalSheet, { backgroundColor: t.surface }]}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: t.text }]}>
                Filter Business Calls
              </Text>
              <TouchableOpacity onPress={() => setEmployeeModalVisible(false)}>
                <Ionicons name="close" size={22} color={t.textSecondary} />
              </TouchableOpacity>
            </View>

            <Text style={[styles.modalSectionLabel, { color: t.textSecondary }]}>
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
                ] as const
              ).map((preset) => {
                const active = datePreset === preset.id;
                return (
                  <TouchableOpacity
                    key={preset.id}
                    style={[
                      styles.modalFilterChip,
                      {
                        backgroundColor: active ? t.primary : t.surfaceAlt,
                        borderColor: active ? t.primary : t.border,
                      },
                    ]}
                    onPress={() => {
                      triggerSelectionHaptic();
                      setDatePreset(preset.id);
                    }}
                  >
                    <Text
                      style={[
                        styles.modalFilterChipText,
                        { color: active ? "#FFFFFF" : t.textSecondary },
                      ]}
                    >
                      {preset.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
              <TouchableOpacity
                style={[
                  styles.modalFilterChip,
                  {
                    backgroundColor: datePreset === "custom" ? t.primary : t.surfaceAlt,
                    borderColor: datePreset === "custom" ? t.primary : t.border,
                  },
                ]}
                onPress={openCustomCalendar}
              >
                <Ionicons
                  name="calendar-outline"
                  size={13}
                  color={datePreset === "custom" ? "#FFFFFF" : t.textSecondary}
                />
                <Text
                  style={[
                    styles.modalFilterChipText,
                    { color: datePreset === "custom" ? "#FFFFFF" : t.textSecondary },
                  ]}
                >
                  Custom Range
                </Text>
              </TouchableOpacity>
            </View>

            <Text style={[styles.modalSectionLabel, { color: t.textSecondary }]}>
              USER
            </Text>
            <ScrollView style={{ maxHeight: 240 }}>
              <TouchableOpacity
                style={[
                  styles.memberRow,
                  selectedUserId === "all" && { backgroundColor: t.primarySurface },
                ]}
                onPress={() => {
                  setSelectedUserId("all");
                  setEmployeeModalVisible(false);
                }}
              >
                <Text style={[styles.memberName, { color: t.text }]}>All Users</Text>
                {selectedUserId === "all" && (
                  <Ionicons name="checkmark-circle" size={18} color={t.primary} />
                )}
              </TouchableOpacity>

              {teamMembers.map((emp) => {
                const active = String(emp.id) === selectedUserId;
                return (
                  <TouchableOpacity
                    key={emp.id}
                    style={[
                      styles.memberRow,
                      active && { backgroundColor: t.primarySurface },
                    ]}
                    onPress={() => {
                      setSelectedUserId(String(emp.id));
                      setEmployeeModalVisible(false);
                    }}
                  >
                    <Text style={[styles.memberName, { color: t.text }]}>{emp.username}</Text>
                    {active && <Ionicons name="checkmark-circle" size={18} color={t.primary} />}
                  </TouchableOpacity>
                );
              })}
            </ScrollView>

            <TouchableOpacity
              style={[styles.showResultsBtn, { backgroundColor: t.primary }]}
              onPress={() => setEmployeeModalVisible(false)}
              activeOpacity={0.85}
            >
              <Text style={styles.showResultsBtnText}>Show Results</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* BUILT-IN CUSTOM DATE CALENDAR MODAL */}
      <Modal
        visible={calendarModalVisible}
        animationType="fade"
        transparent
        onRequestClose={() => setCalendarModalVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.calendarSheet, { backgroundColor: t.surface }]}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: t.text }]}>
                Select Date Range
              </Text>
              <TouchableOpacity onPress={() => setCalendarModalVisible(false)}>
                <Ionicons name="close" size={22} color={t.textSecondary} />
              </TouchableOpacity>
            </View>

            <View style={styles.rangeTabsRow}>
              <TouchableOpacity
                style={[
                  styles.rangeTab,
                  { backgroundColor: calendarTarget === "start" ? t.primary : t.surfaceAlt },
                ]}
                onPress={() => setCalendarTarget("start")}
              >
                <Text
                  style={[
                    styles.rangeTabLabel,
                    { color: calendarTarget === "start" ? "#FFFFFF" : t.textSecondary },
                  ]}
                >
                  From: {draftStartDate}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.rangeTab,
                  { backgroundColor: calendarTarget === "end" ? t.primary : t.surfaceAlt },
                ]}
                onPress={() => setCalendarTarget("end")}
              >
                <Text
                  style={[
                    styles.rangeTabLabel,
                    { color: calendarTarget === "end" ? "#FFFFFF" : t.textSecondary },
                  ]}
                >
                  To: {draftEndDate}
                </Text>
              </TouchableOpacity>
            </View>

            <View style={styles.monthNavRow}>
              <TouchableOpacity
                onPress={() => {
                  const prev = new Date(calendarCursor);
                  prev.setMonth(prev.getMonth() - 1);
                  setCalendarCursor(prev);
                }}
                style={styles.monthNavBtn}
              >
                <Ionicons name="chevron-back" size={20} color={t.text} />
              </TouchableOpacity>

              <Text style={[styles.monthNavTitle, { color: t.text }]}>
                {MONTH_NAMES[calendarCursor.getMonth()]} {calendarCursor.getFullYear()}
              </Text>

              <TouchableOpacity
                onPress={() => {
                  const next = new Date(calendarCursor);
                  next.setMonth(next.getMonth() + 1);
                  setCalendarCursor(next);
                }}
                style={styles.monthNavBtn}
              >
                <Ionicons name="chevron-forward" size={20} color={t.text} />
              </TouchableOpacity>
            </View>

            <View style={styles.weekHeaderRow}>
              {WEEKDAY_LABELS.map((wd) => (
                <Text key={wd} style={[styles.weekHeaderCell, { color: t.textTertiary }]}>
                  {wd}
                </Text>
              ))}
            </View>

            <View style={styles.calendarGrid}>
              {calendarDays.map((cell, idx) => {
                if (!cell.day || !cell.ymd) {
                  return <View key={`empty_${idx}`} style={styles.calendarCell} />;
                }
                const isSelectedStart = cell.ymd === draftStartDate;
                const isSelectedEnd = cell.ymd === draftEndDate;
                const inRange = cell.ymd >= draftStartDate && cell.ymd <= draftEndDate;
                return (
                  <TouchableOpacity
                    key={cell.ymd}
                    style={[
                      styles.calendarCell,
                      inRange && { backgroundColor: t.primarySurface },
                      (isSelectedStart || isSelectedEnd) && {
                        backgroundColor: t.primary,
                        borderRadius: 8,
                      },
                    ]}
                    onPress={() => handleCalendarDayPress(cell.ymd!)}
                  >
                    <Text
                      style={[
                        styles.calendarDayText,
                        {
                          color: isSelectedStart || isSelectedEnd ? "#FFFFFF" : t.text,
                          fontFamily:
                            isSelectedStart || isSelectedEnd
                              ? Typography.bold
                              : Typography.medium,
                        },
                      ]}
                    >
                      {cell.day}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <TouchableOpacity
              style={[styles.showResultsBtn, { backgroundColor: t.primary }]}
              onPress={applyCustomCalendar}
              activeOpacity={0.85}
            >
              <Text style={styles.showResultsBtnText}>Apply Date Range</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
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
  segmentTrack: {
    flexDirection: "row",
    position: "relative",
    marginHorizontal: Spacing.screenPadding,
    marginTop: 10,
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
  listenerBanner: {
    marginHorizontal: Spacing.screenPadding,
    marginBottom: 10,
    padding: 12,
    borderRadius: Radius.lg,
    borderWidth: 1,
  },
  listenerBannerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  listenerIconBox: {
    width: 36,
    height: 36,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  listenerTitle: {
    fontFamily: Typography.semiBold,
    fontSize: 13.5,
  },
  listenerSub: {
    fontFamily: Typography.regular,
    fontSize: 11.5,
    marginTop: 1,
  },
  listenerBtn: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: Radius.md,
    minWidth: 64,
    alignItems: "center",
  },
  listenerBtnText: {
    color: "#FFFFFF",
    fontFamily: Typography.semiBold,
    fontSize: 12,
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
  searchSection: {
    paddingHorizontal: Spacing.screenPadding,
    marginTop: Spacing.md,
    marginBottom: Spacing.sm,
  },
  activeEmployeeRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: Spacing.screenPadding,
    marginBottom: 10,
  },
  activeEmployeeBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  activeEmployeeText: {
    fontFamily: Typography.semiBold,
    fontSize: 12,
  },
  clearEmployeeBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  clearEmployeeText: {
    fontFamily: Typography.medium,
    fontSize: 11.5,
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
  callDurationText: {
    fontFamily: Typography.semiBold,
    fontSize: 12,
  },
  callTimeText: {
    fontFamily: Typography.medium,
    fontSize: 11.5,
  },
  sourceChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  sourceChipText: {
    fontSize: 10.5,
    fontFamily: Typography.semiBold,
  },
  listFooterWrap: {
    paddingVertical: 14,
    alignItems: "center",
  },
  loadingMoreRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  footerMetaText: {
    fontFamily: Typography.medium,
    fontSize: 12,
  },
  employeeFilterBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 12,
    borderRadius: Radius.lg,
    borderWidth: 1,
    marginBottom: 12,
    ...Shadows.card,
  },
  employeeFilterIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  employeeFilterLabel: {
    fontSize: 10,
    fontFamily: Typography.semiBold,
    letterSpacing: 0.4,
  },
  employeeFilterVal: {
    fontSize: 14,
    fontFamily: Typography.bold,
  },
  dateChipsRow: {
    gap: 8,
    marginBottom: 14,
    paddingVertical: 2,
  },
  modalFilterChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  modalFilterChipText: {
    fontFamily: Typography.semiBold,
    fontSize: 12,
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
    textAlign: "center",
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
  analyticsChartBadge: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: Radius.pill,
  },
  analyticsChartBadgeText: {
    fontSize: 11,
    fontFamily: Typography.bold,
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
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.48)",
    justifyContent: "center",
    padding: Spacing.md,
  },
  modalSheet: {
    borderRadius: Radius.xl,
    padding: Spacing.md,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 12,
  },
  modalTitle: {
    fontFamily: Typography.bold,
    fontSize: FontSizes.sectionTitle,
  },
  modalSectionLabel: {
    fontFamily: Typography.bold,
    fontSize: 11,
    letterSpacing: 0.6,
    marginBottom: 8,
    marginTop: 4,
  },
  modalChipsWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginBottom: 14,
  },
  modalSearchInput: {
    borderRadius: Radius.md,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontFamily: Typography.regular,
    fontSize: FontSizes.bodySmall,
    marginBottom: 10,
  },
  memberRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 11,
    paddingHorizontal: 10,
    borderRadius: Radius.md,
  },
  memberName: {
    fontFamily: Typography.medium,
    fontSize: FontSizes.bodySmall,
  },
  showResultsBtn: {
    marginTop: 12,
    borderRadius: Radius.md,
    paddingVertical: 12,
    alignItems: "center",
  },
  showResultsBtnText: {
    color: "#FFFFFF",
    fontFamily: Typography.bold,
    fontSize: FontSizes.button,
  },
  calendarSheet: {
    borderRadius: Radius.xl,
    padding: Spacing.md,
  },
  rangeTabsRow: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 12,
  },
  rangeTab: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: Radius.md,
    alignItems: "center",
  },
  rangeTabLabel: {
    fontFamily: Typography.semiBold,
    fontSize: 12,
  },
  monthNavRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 10,
  },
  monthNavBtn: {
    padding: 6,
  },
  monthNavTitle: {
    fontFamily: Typography.semiBold,
    fontSize: 15,
  },
  weekHeaderRow: {
    flexDirection: "row",
    marginBottom: 6,
  },
  weekHeaderCell: {
    flex: 1,
    textAlign: "center",
    fontFamily: Typography.medium,
    fontSize: 12,
  },
  calendarGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
  },
  calendarCell: {
    width: "14.2857%",
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  calendarDayText: {
    fontSize: 13.5,
  },
});
