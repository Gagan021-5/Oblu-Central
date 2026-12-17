import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  Linking,
  Alert,
  Modal,
  TouchableWithoutFeedback,
} from "react-native";
import { useLocalSearchParams, router } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTheme } from "@/contexts/ThemeContext";
import { useEmployeeTheme } from "@/constants/employeeTheme";
import { useAuth } from "@/contexts/AuthContext";
import { hasPermission, hasRole } from "@/services/permissionService";
import { Typography, FontSizes, Shadows, Radius } from "@/constants/theme";
import { StatusPill } from "@/components/ui/StatusPill";
import { TimelineItem } from "@/components/employee/TimelineItem";
import { AddCustomerRemarkModal } from "@/components/employee/AddCustomerRemarkModal";
import { ScheduleFollowUpModal } from "@/components/employee/ScheduleFollowUpModal";
import { CustomerNavDrawer } from "@/components/CustomerNavDrawer";
import { Customer } from "@/data/customerTypes";
import {
  fetchCustomerByIdFromApi,
  addCustomerRemarkApi,
  scheduleCustomerFollowUpApi,
  handlePaymentTicketApi,
  updatePaymentExpectedDateApi,
} from "@/services/customerService";
import { scheduleFollowUpNotifications } from "@/services/followUpNotificationService";
import { useNotifications } from "@/contexts/NotificationContext";

type SegmentTab = "overview" | "remarks" | "followups" | "payments" | "purchases";

export default function CustomerDetailScreen() {
  const { customerId, tab } = useLocalSearchParams<{ customerId: string; tab?: string }>();
  const insets = useSafeAreaInsets();
  const { t, isDark } = useEmployeeTheme();
  const { colors } = useTheme();
  const { user, permissionProfile } = useAuth();
  const { notifyPaymentTicket } = useNotifications();
  const roleText = `${user?.role || ""} ${permissionProfile?.user.role || ""}`.toLowerCase();
  const canViewPayments = hasPermission(permissionProfile, "payment.view") || hasRole(permissionProfile, "admin") || hasRole(permissionProfile, "accountant") || roleText.includes("superuser") || roleText.includes("accountant");

  const [customer, setCustomer] = useState<Customer | null>(null);
  const [customerLoadError, setCustomerLoadError] = useState("");
  const [customerLoading, setCustomerLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<SegmentTab>(() => tab === "purchases" || tab === "payments" || tab === "remarks" || tab === "followups" ? tab : "overview");
  const [remarkModalVisible, setRemarkModalVisible] = useState(false);
  const [followUpModalVisible, setFollowUpModalVisible] = useState(false);
  const [drawerVisible, setDrawerVisible] = useState(false);

  const fetchCustomer = useCallback(async () => {
    if (!customerId) return;
    setCustomerLoadError("");
    try {
      const data = await fetchCustomerByIdFromApi(customerId);
      setCustomer(data);
    } catch {
      setCustomerLoadError("Customer details could not be loaded from the server.");
    } finally {
      setCustomerLoading(false);
    }
  }, [customerId]);

  const handleRaiseTicket = async (
    paymentId: string,
    invoiceNum: string,
    amount: string,
    expDate: string
  ) => {
    if (!customer) return;
    try {
      const result = await handlePaymentTicketApi(customer.id, paymentId, "raise");
      await notifyPaymentTicket({
        customerName: customer.name,
        customerId: customer.id,
        invoiceNumber: invoiceNum,
        amount: amount,
        expectedDate: expDate || "Crossed",
      });
      await fetchCustomer();
      Alert.alert(
        "Payment Ticket Raised",
        `Ticket for Invoice #${invoiceNum} (${amount}) has been saved.${result.email_sent ? " Email notification sent." : " The ticket was saved, but the email notification could not be sent."}`
      );
    } catch {
      Alert.alert("Error", "Could not raise payment ticket.");
    }
  };

  const handleSolveTicket = async (paymentId: string) => {
    if (!customer) return;
    try {
      await handlePaymentTicketApi(customer.id, paymentId, "solve");
      await fetchCustomer();
      Alert.alert("Ticket Resolved", "Payment ticket marked as SOLVED.");
    } catch (err: any) {
      Alert.alert("Error", err?.response?.data?.error || err?.message || "Could not resolve payment ticket.");
    }
  };

  const handleSendReminderEmail = async (paymentId: string, invoiceNum: string) => {
    if (!customer) return;
    try {
      const result = await handlePaymentTicketApi(customer.id, paymentId, "email");
      if (!result.email_sent) throw new Error("Reminder email was not sent.");
      await fetchCustomer();
      Alert.alert(
        "Payment Reminder Sent",
        `A payment reminder for Invoice #${invoiceNum} was sent to ${customer.email}.`
      );
    } catch (err: any) {
      Alert.alert("Error", err?.response?.data?.error || err?.message || "Could not send payment reminder email.");
    }
  };

  const saveExpectedDate = async (paymentId: string, date: string) => {
    if (!customer) return;
    try {
      await updatePaymentExpectedDateApi(customer.id, paymentId, date);
      await fetchCustomer();
      Alert.alert("Success", "Expected date saved to the database.");
    } catch (err: any) {
      Alert.alert("Error", err?.response?.data?.error || err?.message || "The expected date could not be saved.");
    }
  };

  const [expectedDateModal, setExpectedDateModal] = useState<{
    visible: boolean;
    paymentId: string;
    invoiceNum: string;
  }>({ visible: false, paymentId: "", invoiceNum: "" });
  const [calendarMonth, setCalendarMonth] = useState(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  const [selectedExpectedYMD, setSelectedExpectedYMD] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 3);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  });
  const [savingExpectedDate, setSavingExpectedDate] = useState(false);

  const toLocalYMD = (d: Date) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  };

  const todayMidnight = useMemo(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  }, []);

  const expectedCalendarCells = useMemo(() => {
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

  const handleUpdateExpectedDate = (paymentId: string, invoiceNum: string) => {
    if (!customer) return;
    const d = new Date();
    d.setDate(d.getDate() + 3);
    setSelectedExpectedYMD(toLocalYMD(d));
    setCalendarMonth(new Date(d.getFullYear(), d.getMonth(), 1));
    setExpectedDateModal({ visible: true, paymentId: String(paymentId), invoiceNum });
  };

  useEffect(() => {
    fetchCustomer();
  }, [fetchCustomer]);

  const handleCall = () => {
    if (!customer) return;
    const cleaned = customer.phone.replace(/[^0-9+]/g, "");
    Linking.openURL(`tel:${cleaned}`).catch(() => {
      Alert.alert("Unable to place call", customer.phone);
    });
  };

  const handleMessage = () => {
    if (!customer) return;
    const cleaned = customer.phone.replace(/[^0-9+]/g, "");
    Linking.openURL(`sms:${cleaned}`).catch(() => {
      Alert.alert("Unable to open SMS", customer.phone);
    });
  };

  const handleAddRemark = async (text: string) => {
    if (!customer) return;
    try {
      const newRem = await addCustomerRemarkApi(customer.id, text);
      setCustomer((prev) => prev ? {
        ...prev,
        remarks: [newRem, ...prev.remarks],
        lastContactTime: `Today, ${newRem.time}`,
      } : null);
    } catch {
      Alert.alert("Could not save remark", "The server did not save this remark. Please retry.");
    }
  };

  const handleScheduleFollowUp = async (data: any) => {
    if (!customer) return;
    try {
      const newFol = await scheduleCustomerFollowUpApi(customer.id, data);
      setCustomer((prev) => prev ? {
        ...prev,
        followUps: [newFol, ...prev.followUps],
        nextFollowUp: `${newFol.date}, ${newFol.time}`,
      } : null);
      await scheduleFollowUpNotifications({
        customerName: customer.name,
        customerId: customer.id,
        followUpDate: data.date,
        followUpTime: data.time,
        purpose: data.purpose,
        notes: data.notes,
      });
    } catch {
      Alert.alert("Could not schedule follow-up", "The server did not save this follow-up. Please retry.");
    }
  };

  if (!customer) {
    return (
      <View
        style={[
          styles.container,
          {
            backgroundColor: colors.background,
            paddingTop: insets.top,
            justifyContent: "center",
            alignItems: "center",
          },
        ]}
      >
        {customerLoading ? <Text style={{ color: t.textSecondary, fontFamily: Typography.regular }}>Loading customer record...</Text> : <>
          <Text style={{ color: t.text, textAlign: "center", marginBottom: 12, fontFamily: Typography.medium }}>{customerLoadError || "Customer record is not available to your account."}</Text>
          <TouchableOpacity onPress={() => { setCustomerLoading(true); void fetchCustomer(); }} style={{ padding: 12, borderRadius: 10, backgroundColor: "#0E9E83" }}><Text style={{ color: "#FFFFFF", fontFamily: Typography.semiBold }}>Retry</Text></TouchableOpacity>
        </>}
      </View>
    );
  }

  const initials = customer.name
    .split(" ")
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();

  return (
    <View style={[styles.container, { backgroundColor: t.bg, paddingTop: insets.top }]}>
      {/* Top Header Row */}
      <View style={styles.topNav}>
        <TouchableOpacity
          style={[
            styles.backBtn,
            {
              backgroundColor: t.surface,
              borderColor: t.border,
            },
            Shadows.card,
          ]}
          onPress={() => (router.canGoBack() ? router.back() : router.replace("/(employee)/customers"))}
          activeOpacity={0.7}
        >
          <Ionicons
            name="arrow-back"
            size={18}
            color={t.text}
          />
        </TouchableOpacity>

        <Text
          style={[
            styles.headerTitle,
            { color: t.text },
          ]}
        >
          Customer Profile
        </Text>

        <TouchableOpacity
          style={[
            styles.backBtn,
            {
              backgroundColor: t.surface,
              borderColor: t.border,
            },
            Shadows.card,
          ]}
          onPress={() => setDrawerVisible(true)}
          activeOpacity={0.7}
          accessibilityLabel="Open navigation menu"
        >
          <Ionicons
            name="menu"
            size={18}
            color={t.text}
          />
        </TouchableOpacity>
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: insets.bottom + 96 },
        ]}
      >
        {/* Customer Header Card */}
        <View
          style={[
            styles.profileCard,
            {
              backgroundColor: t.surface,
              borderColor: t.border,
            },
          ]}
        >
          <View style={styles.avatarRow}>
            <View
              style={[
                styles.largeAvatar,
                {
                  backgroundColor: isDark
                    ? "rgba(53, 214, 160, 0.14)"
                    : "rgba(0, 168, 121, 0.12)",
                },
              ]}
            >
              <Text
                style={[
                  styles.largeAvatarText,
                  { color: isDark ? "#35D6A0" : "#00A879" },
                ]}
              >
                {initials}
              </Text>
            </View>

            <View style={styles.companyMeta}>
              <View style={styles.titleStatusRow}>
                <Text
                  style={[
                    styles.companyName,
                    { color: t.text },
                  ]}
                >
                  {customer.name}
                </Text>
                <StatusPill
                  label={customer.status}
                  variant={customer.status === "VIP" ? "high_intent" : "neutral"}
                  size="small"
                />
              </View>

              {customer.contactPerson ? <Text style={[styles.contactPerson, { color: t.textSecondary }]}>{customer.contactPerson}</Text> : null}

              <View style={styles.contactDetails}>
                <Text
                  style={[
                    styles.detailItem,
                    { color: t.textSecondary },
                  ]}
                >
                  {customer.phone}
                  {([customer.district, customer.state].filter(Boolean).join(", ") || customer.city)
                    ? ` • ${[customer.district, customer.state].filter(Boolean).join(", ") || customer.city}`
                    : ""}
                </Text>
                {customer.address ? (
                  <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 4, marginTop: 2 }}>
                    <Ionicons
                      name="location-outline"
                      size={13}
                      color={isDark ? "#35D6A0" : "#00A879"}
                      style={{ marginTop: 2 }}
                    />
                    <Text
                      style={[
                        styles.detailItem,
                        { color: t.textSecondary, flex: 1, lineHeight: 17 },
                      ]}
                    >
                      {(() => {
                        const cleanPin = String(customer.pincode || "").replace(/\.0+$/, "").trim();
                        return cleanPin && !customer.address.includes(cleanPin)
                          ? `${customer.address} - ${cleanPin}`
                          : customer.address;
                      })()}
                    </Text>
                  </View>
                ) : null}
                {customer.email ? (
                  <Text
                    style={[
                      styles.detailItem,
                      { color: t.textSecondary },
                    ]}
                  >
                    {customer.email}
                  </Text>
                ) : null}
              </View>
            </View>
          </View>

          {/* Sleek Tactile Quick Actions */}
          <View style={styles.primaryActionRow}>
            <TouchableOpacity
              style={[
                styles.actionBtn,
                styles.actionBtnCall,
                {
                  backgroundColor: isDark ? "#103C2E" : "#00A879",
                  borderColor: isDark ? "#35D6A0" : "#008E66",
                },
              ]}
              onPress={handleCall}
              activeOpacity={0.8}
            >
              <Ionicons
                name="call"
                size={16}
                color="#FFFFFF"
              />
              <Text
                style={styles.actionBtnCallText}
                numberOfLines={1}
              >
                Call
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.actionBtn,
                {
                  backgroundColor: isDark ? "#121F1B" : "#F4F7F5",
                  borderColor: isDark ? "#243831" : "#D8E0DC",
                },
              ]}
              onPress={handleMessage}
              activeOpacity={0.75}
            >
              <Ionicons
                name="chatbubble-outline"
                size={15}
                color={t.text}
              />
              <Text
                style={[
                  styles.actionBtnText,
                  { color: t.text },
                ]}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                Message
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.actionBtn,
                {
                  backgroundColor: isDark ? "#121F1B" : "#F4F7F5",
                  borderColor: isDark ? "#243831" : "#D8E0DC",
                },
              ]}
              onPress={() => setRemarkModalVisible(true)}
              activeOpacity={0.75}
            >
              <Ionicons
                name="add-outline"
                size={15}
                color={t.text}
              />
              <Text
                style={[
                  styles.actionBtnText,
                  { color: t.text },
                ]}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                Remark
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.actionBtn,
                {
                  backgroundColor: isDark ? "#121F1B" : "#F4F7F5",
                  borderColor: isDark ? "#243831" : "#D8E0DC",
                },
              ]}
              onPress={() => setFollowUpModalVisible(true)}
              activeOpacity={0.75}
            >
              <Ionicons
                name="calendar-outline"
                size={15}
                color={t.text}
              />
              <Text
                style={[
                  styles.actionBtnText,
                  { color: t.text },
                ]}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                Follow-up
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* Segmented Tabs (Tactile Elevated Dock) */}
        <View
          style={[
            styles.segmentBar,
            {
              backgroundColor: isDark ? "#0C1411" : "#E8EFEB",
              borderColor: isDark ? "#243831" : "rgba(0,0,0,0.06)",
            },
          ]}
        >
          {(
            [
              { key: "overview", label: "Overview" },
              { key: "remarks", label: `Remarks (${customer.remarks.length})` },
              { key: "purchases", label: `Purchases (${customer.purchases?.length || 0})` },
              { key: "followups", label: `Follow-ups (${customer.followUps.length})` },
              ...(canViewPayments ? [{ key: "payments" as const, label: `Payments (${customer.payments.length})` }] : []),
            ] as const
          ).map((tab) => {
            const isSelected = activeTab === tab.key;
            return (
              <TouchableOpacity
                key={tab.key}
                style={[
                  styles.segmentItem,
                  isSelected && [
                    {
                      backgroundColor: t.surface,
                    },
                    Shadows.card,
                  ],
                ]}
                onPress={() => setActiveTab(tab.key)}
                activeOpacity={0.7}
              >
                <Text
                  style={[
                    styles.segmentText,
                    {
                      color: isSelected
                        ? isDark
                          ? "#35D6A0"
                          : "#00A879"
                        : isDark
                        ? "#8FA09A"
                        : "#5E6964",
                      fontFamily: isSelected
                        ? Typography.bold
                        : Typography.medium,
                    },
                  ]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                >
                  {tab.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>

        {/* Tab 1: Overview */}
        {activeTab === "overview" && (
          <View
            style={[
              styles.cardBox,
              {
                backgroundColor: t.surface,
                borderColor: t.border,
                borderTopColor: isDark ? "rgba(255, 255, 255, 0.08)" : "rgba(255, 255, 255, 0.85)",
              },
            ]}
          >
            <Text
              style={[
                styles.boxTitle,
                { color: t.textSecondary },
              ]}
            >
              RELATIONSHIP PARAMETERS
            </Text>

            <View style={styles.grid2x2}>
              <View
                style={[
                  styles.paramItem,
                  {
                    backgroundColor: isDark ? "#121E19" : "#F8FAF9",
                    borderColor: isDark ? "#1D2F28" : "#E8EFEB",
                  },
                ]}
              >
                <Text style={[styles.paramLabel, { color: isDark ? "#65756F" : "#87928D" }]}>
                  Assigned Salesperson
                </Text>
                <Text style={[styles.paramValue, { color: t.text }]}>
                  {customer.assignedSalesperson}
                </Text>
              </View>

              <View
                style={[
                  styles.paramItem,
                  {
                    backgroundColor: isDark ? "#121E19" : "#F8FAF9",
                    borderColor: isDark ? "#1D2F28" : "#E8EFEB",
                  },
                ]}
              >
                <Text style={[styles.paramLabel, { color: isDark ? "#65756F" : "#87928D" }]}>
                  Customer Since
                </Text>
                <Text style={[styles.paramValue, { color: t.text }]}>
                  {customer.customerSince}
                </Text>
              </View>

              <View
                style={[
                  styles.paramItem,
                  {
                    backgroundColor: isDark ? "#121E19" : "#F8FAF9",
                    borderColor: isDark ? "#1D2F28" : "#E8EFEB",
                  },
                ]}
              >
                <Text style={[styles.paramLabel, { color: isDark ? "#65756F" : "#87928D" }]}>
                  Credit Period
                </Text>
                <Text style={[styles.paramValue, { color: t.text }]}>
                  {customer.creditPeriod}
                </Text>
              </View>

              <View
                style={[
                  styles.paramItem,
                  {
                    backgroundColor: isDark ? "#121E19" : "#F8FAF9",
                    borderColor: isDark ? "#1D2F28" : "#E8EFEB",
                  },
                ]}
              >
                <Text style={[styles.paramLabel, { color: isDark ? "#65756F" : "#87928D" }]}>
                  Outstanding Payment
                </Text>
                <Text
                  style={[
                    styles.paramValue,
                    {
                      color:
                        String(customer.outstandingPayment || '').startsWith('-') || customer.outstandingPayment === '₹0'
                          ? isDark
                            ? '#35D6A0'
                            : '#00A879'
                          : isDark
                          ? '#F2B84B'
                          : '#C97A1E',
                    },
                  ]}
                >
                  {String(customer.outstandingPayment || '').startsWith('-') ? `${customer.outstandingPayment} (Cr)` : customer.outstandingPayment}
                </Text>
              </View>

              <View
                style={[
                  styles.paramItem,
                  {
                    backgroundColor: isDark ? "#121E19" : "#F8FAF9",
                    borderColor: isDark ? "#1D2F28" : "#E8EFEB",
                  },
                ]}
              >
                <Text style={[styles.paramLabel, { color: isDark ? "#65756F" : "#87928D" }]}>
                  Last Interaction
                </Text>
                <Text style={[styles.paramValue, { color: t.text }]}>
                  {customer.lastContactTime}
                </Text>
              </View>

              <View
                style={[
                  styles.paramItem,
                  {
                    backgroundColor: isDark ? "#121E19" : "#F8FAF9",
                    borderColor: isDark ? "#1D2F28" : "#E8EFEB",
                  },
                ]}
              >
                <Text style={[styles.paramLabel, { color: isDark ? "#65756F" : "#87928D" }]}>
                  Upcoming Follow-up
                </Text>
                <Text
                  style={[
                    styles.paramValue,
                    { color: isDark ? "#35D6A0" : "#00A879", fontFamily: Typography.bold },
                  ]}
                >
                  {customer.nextFollowUp}
                </Text>
              </View>

              <View
                style={[
                  styles.paramItem,
                  {
                    backgroundColor: isDark ? "#121E19" : "#F8FAF9",
                    borderColor: isDark ? "#1D2F28" : "#E8EFEB",
                  },
                ]}
              >
                <Text style={[styles.paramLabel, { color: isDark ? "#65756F" : "#87928D" }]}>
                  Last Purchase
                </Text>
                <Text style={[styles.paramValue, { color: t.text }]}>
                  {customer.lastOrderDate || customer.purchases?.[0]?.entries?.[0]?.date || "—"}
                </Text>
              </View>

              <View
                style={[
                  styles.paramItem,
                  {
                    backgroundColor: isDark ? "#121E19" : "#F8FAF9",
                    borderColor: isDark ? "#1D2F28" : "#E8EFEB",
                  },
                ]}
              >
                <Text style={[styles.paramLabel, { color: isDark ? "#65756F" : "#87928D" }]}>
                  Last Product
                </Text>
                <Text style={[styles.paramValue, { color: t.text }]} numberOfLines={2}>
                  {customer.purchases?.[0]?.product || "—"}
                </Text>
              </View>
            </View>
          </View>
        )}

        {/* Tab 2: Remarks Activity Timeline */}
        {activeTab === "remarks" && (
          <View
            style={[
              styles.cardBox,
              {
                backgroundColor: t.surface,
                borderColor: t.border,
              },
            ]}
          >
            <View style={styles.sectionHeaderRow}>
              <Text
                style={[
                  styles.boxTitle,
                  { color: t.textSecondary },
                ]}
              >
                REMARKS TIMELINE
              </Text>
              <TouchableOpacity
                onPress={() => setRemarkModalVisible(true)}
                style={styles.inlineAddBtn}
              >
                <Ionicons
                  name="add"
                  size={14}
                  color={isDark ? "#35D6A0" : "#00A879"}
                />
                <Text
                  style={[
                    styles.inlineAddText,
                    { color: isDark ? "#35D6A0" : "#00A879" },
                  ]}
                >
                  Add Remark
                </Text>
              </TouchableOpacity>
            </View>

            {customer.remarks.map((rem, idx) => (
              <TimelineItem
                key={rem.id}
                time={`${rem.date}, ${rem.time}`}
                title={rem.text}
                subtitle={`Logged by ${rem.author}`}
                type="note"
                isLast={idx === customer.remarks.length - 1}
              />
            ))}
          </View>
        )}

        {/* Tab 3: Follow-ups */}
        {activeTab === "followups" && (
          <View
            style={[
              styles.cardBox,
              {
                backgroundColor: t.surface,
                borderColor: t.border,
              },
            ]}
          >
            <View style={styles.sectionHeaderRow}>
              <Text
                style={[
                  styles.boxTitle,
                  { color: t.textSecondary },
                ]}
              >
                SCHEDULED FOLLOW-UPS
              </Text>
              <TouchableOpacity
                onPress={() => setFollowUpModalVisible(true)}
                style={styles.inlineAddBtn}
              >
                <Ionicons
                  name="add"
                  size={14}
                  color={isDark ? "#35D6A0" : "#00A879"}
                />
                <Text
                  style={[
                    styles.inlineAddText,
                    { color: isDark ? "#35D6A0" : "#00A879" },
                  ]}
                >
                  Schedule
                </Text>
              </TouchableOpacity>
            </View>

            {customer.followUps.map((fol) => (
              <View
                key={fol.id}
                style={[
                  styles.followUpCard,
                  {
                    backgroundColor: isDark ? "#121F1B" : "#F7F9F8",
                    borderColor: isDark ? "#1C2D26" : "#E8EFEB",
                  },
                ]}
              >
                <View style={styles.followUpTop}>
                  <View style={styles.followUpDateTime}>
                    <Ionicons
                      name="calendar"
                      size={14}
                      color={isDark ? "#35D6A0" : "#00A879"}
                    />
                    <Text
                      style={[
                        styles.followUpDateText,
                        { color: t.text },
                      ]}
                    >
                      {fol.date} at {fol.time}
                    </Text>
                  </View>
                  <StatusPill
                    label={fol.status}
                    variant={fol.status === "scheduled" ? "paid" : "neutral"}
                    size="small"
                  />
                </View>
                <Text
                  style={[
                    styles.followUpPurpose,
                    { color: t.text },
                  ]}
                >
                  {fol.purpose}
                </Text>
                {fol.notes ? (
                  <Text
                    style={[
                      styles.followUpNotes,
                      { color: t.textSecondary },
                    ]}
                  >
                    {fol.notes}
                  </Text>
                ) : null}
              </View>
            ))}
          </View>
        )}

        {/* Tab 4: Payments */}
          {activeTab === "purchases" && (
            <View style={[styles.cardBox, { backgroundColor: t.surface, borderColor: t.border }]}>
              <Text style={[styles.boxTitle, { color: t.textSecondary }]}>PURCHASE HISTORY</Text>
              {(customer.purchases || []).length === 0 ? <Text style={[styles.emptySubtext, { color: t.textSecondary }]}>No invoice purchases found for this ledger.</Text> : (customer.purchases || []).map((purchase, index) => (
                <View key={`${purchase.product}-${index}`} style={[styles.paymentCard, { backgroundColor: isDark ? "#121F1B" : "#F7F9F8", borderColor: isDark ? "#1C2D26" : "#E8EFEB" }]}>
                  <View style={styles.paymentCardHeader}><Text style={[styles.invoiceNum, { color: t.text, flex: 1 }]}>{purchase.product}</Text><Text style={[styles.paymentAmountLarge, { color: isDark ? "#35D6A0" : "#008E66" }]}>×{purchase.quantity}</Text></View>
                  <View style={styles.paymentDetailRow}><Text style={[styles.paymentSubLabel, { color: t.textSecondary }]}>Total purchase value</Text><Text style={[styles.paymentDetailValue, { color: t.text }]}>₹{Number(purchase.amount || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}</Text></View>
                  {purchase.entries?.slice(0, 4).map((entry, entryIndex) => <Text key={`${entry.date}-${entryIndex}`} style={[styles.detailItem, { color: t.textSecondary }]}>{entry.date}  ·  Qty {entry.quantity}</Text>)}
                </View>
              ))}
            </View>
          )}

        {/* Tab 5: Payments */}
          {activeTab === "payments" && (
          <View
            style={[
              styles.cardBox,
              {
                backgroundColor: t.surface,
                borderColor: t.border,
              },
            ]}
          >
            <Text
              style={[
                styles.boxTitle,
                { color: t.textSecondary },
              ]}
            >
              INVOICES & RECOVERY
            </Text>

            {customer.payments.length === 0 ? (
              <Text
                style={[
                  styles.emptySubtext,
                  { color: t.textSecondary },
                ]}
              >
                No pending or past invoices recorded for this customer.
              </Text>
            ) : (
              customer.payments.map((p) => {
                const isTicketRaised = p.ticketStatus === "RAISED";
                const isSolved = p.ticketStatus === "SOLVED";

                return (
                  <View
                    key={p.id}
                    style={[
                      styles.paymentCard,
                      {
                        backgroundColor: isDark ? "#121F1B" : "#F7F9F8",
                        borderColor: isTicketRaised
                          ? "#FF4D4F"
                          : p.isDateCrossed
                          ? "#FFA940"
                          : isDark
                          ? "#1C2D26"
                          : "#E8EFEB",
                      },
                    ]}
                  >
                    {/* Header Row: Invoice & Status Pill / Ticket Pill */}
                    <View style={styles.paymentCardHeader}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 120 }}>
                        <Ionicons
                          name="receipt-outline"
                          size={18}
                          color={isDark ? "#35D6A0" : "#00A879"}
                        />
                        <Text
                          style={[
                            styles.invoiceNum,
                            { color: t.text, flexShrink: 1 },
                          ]}
                          numberOfLines={1}
                        >
                          {p.invoiceNumber}
                        </Text>
                      </View>

                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
                        {isTicketRaised && (
                          <View style={styles.ticketBadgeRaised}>
                            <Ionicons name="alert-circle" size={11} color="#FF4D4F" />
                            <Text style={styles.ticketBadgeRaisedText}>TICKET RAISED</Text>
                          </View>
                        )}
                        {isSolved && (
                          <View style={styles.ticketBadgeSolved}>
                            <Ionicons name="checkmark-circle" size={11} color="#35D6A0" />
                            <Text style={styles.ticketBadgeSolvedText}>RESOLVED</Text>
                          </View>
                        )}
                        <StatusPill label={p.status} variant={p.status} size="small" />
                      </View>
                    </View>

                    {/* Amount & Due Date Details */}
                    <View style={styles.paymentDetailRow}>
                      <View>
                        <Text style={[styles.paymentSubLabel, { color: t.textSecondary }]}>
                          Amount
                        </Text>
                        <Text style={[styles.paymentAmountLarge, { color: t.text }]}>
                          {p.amount}
                        </Text>
                      </View>
                      <View style={{ alignItems: "flex-end" }}>
                        <Text style={[styles.paymentSubLabel, { color: t.textSecondary }]}>
                          Due Date
                        </Text>
                        <Text style={[styles.paymentDetailValue, { color: t.text }]}>
                          {p.dueDate}
                        </Text>
                      </View>
                    </View>

                    {/* Expected Date Warning Banner */}
                    {p.expectedDate && (
                      <View
                        style={[
                          styles.expectedDateBox,
                          {
                            backgroundColor: p.isDateCrossed
                              ? isDark ? "rgba(255, 77, 79, 0.12)" : "#FFF1F0"
                              : isDark ? "#162821" : "#EEF5F1",
                            borderColor: p.isDateCrossed
                              ? isDark ? "rgba(255, 77, 79, 0.3)" : "#FFCCC7"
                              : t.border,
                          },
                        ]}
                      >
                        <Ionicons
                          name={p.isDateCrossed ? "warning" : "calendar-outline"}
                          size={15}
                          color={p.isDateCrossed ? "#FF4D4F" : isDark ? "#35D6A0" : "#00A879"}
                        />
                        <View style={{ flex: 1 }}>
                          <Text
                            style={[
                              styles.expectedDateText,
                              {
                                color: p.isDateCrossed
                                  ? "#FF4D4F"
                                  : t.text,
                              },
                            ]}
                          >
                            Expected Date: {p.expectedDate}
                            {p.isDateCrossed ? " (Crossed - Overdue)" : ""}
                          </Text>
                          {p.ticketRaisedAt && (
                            <Text style={[styles.ticketRaisedSub, { color: t.textSecondary }]}>
                              Ticket raised at {p.ticketRaisedAt}
                            </Text>
                          )}
                        </View>
                      </View>
                    )}

                    {/* Automated Gmail Notification Notice */}
                    {p.emailSent && (
                      <View
                        style={[
                          styles.gmailNoticeBox,
                          {
                            backgroundColor: isDark ? "rgba(53, 214, 160, 0.08)" : "#E6F7F0",
                            borderColor: isDark ? "rgba(53, 214, 160, 0.25)" : "#B5E8D5",
                          },
                        ]}
                      >
                        <Ionicons
                          name="mail-unread-outline"
                          size={15}
                          color={isDark ? "#35D6A0" : "#00A879"}
                        />
                        <View style={{ flex: 1 }}>
                          <Text
                            style={[
                              styles.gmailNoticeTitle,
                              { color: isDark ? "#35D6A0" : "#007A57" },
                            ]}
                          >
                            Automated Gmail Alert Dispatched
                          </Text>
                          <Text
                            style={[
                              styles.gmailNoticeDetail,
                              { color: isDark ? "#A0B5AC" : "#4A5E55" },
                            ]}
                            numberOfLines={2}
                          >
                            Sent to: {p.emailRecipient || "Finance & Sales Team"}
                            {p.emailSentAt ? ` • ${p.emailSentAt}` : ""}
                          </Text>
                        </View>
                      </View>
                    )}

                    {/* Action Buttons */}
                    <View style={styles.paymentActionRow}>
                      {isTicketRaised ? (
                        <>
                          <TouchableOpacity
                            style={[styles.actionBtnSecondary, { borderColor: t.border }]}
                            onPress={() => handleSendReminderEmail(p.id, p.invoiceNumber)}
                          >
                            <Ionicons name="mail" size={13} color={isDark ? "#35D6A0" : "#00A879"} />
                            <Text style={[styles.actionBtnSecondaryText, { color: isDark ? "#35D6A0" : "#00A879" }]}>
                              Send Payment Reminder
                            </Text>
                          </TouchableOpacity>

                          <TouchableOpacity
                            style={[styles.actionBtnSecondary, { borderColor: t.border }]}
                            onPress={() => handleUpdateExpectedDate(p.id, p.invoiceNumber)}
                          >
                            <Ionicons name="calendar" size={13} color={isDark ? "#35D6A0" : "#00A879"} />
                            <Text style={[styles.actionBtnSecondaryText, { color: isDark ? "#35D6A0" : "#00A879" }]}>
                              {p.expectedDate ? "Update Date" : "Set Expected Date"}
                            </Text>
                          </TouchableOpacity>

                          <TouchableOpacity
                            style={styles.actionBtnPrimary}
                            onPress={() => handleSolveTicket(p.id)}
                          >
                            <Ionicons name="checkmark-done" size={13} color="#000" />
                            <Text style={styles.actionBtnPrimaryText}>Mark Solved</Text>
                          </TouchableOpacity>
                        </>
                      ) : p.isDateCrossed && !isSolved ? (
                        <TouchableOpacity
                          style={styles.actionBtnDanger}
                          onPress={() =>
                            handleRaiseTicket(
                              p.id,
                              p.invoiceNumber,
                              p.amount,
                              p.expectedDate || p.dueDate
                            )
                          }
                        >
                          <Ionicons name="alert-circle" size={14} color="#FFF" />
                          <Text style={styles.actionBtnDangerText}>Raise Payment Ticket</Text>
                        </TouchableOpacity>
                      ) : null}
                    </View>
                  </View>
                );
              })
            )}
          </View>
        )}
      </ScrollView>

      {/* Screen Modals */}
      <AddCustomerRemarkModal
        visible={remarkModalVisible}
        onClose={() => setRemarkModalVisible(false)}
        onSave={handleAddRemark}
        customerName={customer.name}
      />

      <ScheduleFollowUpModal
        visible={followUpModalVisible}
        onClose={() => setFollowUpModalVisible(false)}
        onSchedule={handleScheduleFollowUp}
        targetName={customer.name}
      />

      <CustomerNavDrawer
        visible={drawerVisible}
        onClose={() => setDrawerVisible(false)}
      />

      <Modal
        visible={expectedDateModal.visible}
        transparent
        animationType="fade"
        onRequestClose={() => setExpectedDateModal((prev) => ({ ...prev, visible: false }))}
      >
        <TouchableWithoutFeedback
          onPress={() => setExpectedDateModal((prev) => ({ ...prev, visible: false }))}
        >
          <View
            style={{
              flex: 1,
              backgroundColor: isDark ? "rgba(0,0,0,0.7)" : "rgba(16,21,19,0.5)",
              justifyContent: "center",
              paddingHorizontal: 18,
            }}
          >
            <TouchableWithoutFeedback>
              <View
                style={{
                  borderRadius: 20,
                  borderWidth: 1,
                  padding: 18,
                  backgroundColor: isDark ? "#0E1714" : "#FFFFFF",
                  borderColor: isDark ? "#294039" : "#D8E0DC",
                }}
              >
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                  <Text style={{ fontSize: 16, fontFamily: Typography.bold, color: t.text }}>
                    Set Expected Payment Date
                  </Text>
                  <TouchableOpacity
                    onPress={() => setExpectedDateModal((prev) => ({ ...prev, visible: false }))}
                    hitSlop={8}
                  >
                    <Ionicons name="close" size={20} color={t.textSecondary} />
                  </TouchableOpacity>
                </View>
                <Text style={{ fontSize: 12, fontFamily: Typography.medium, color: t.textSecondary, marginBottom: 12 }}>
                  Invoice #{expectedDateModal.invoiceNum}
                </Text>

                {/* Quick Presets */}
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
                  {[
                    { label: "In 3 Days", days: 3 },
                    { label: "In 1 Week", days: 7 },
                    { label: "In 2 Weeks", days: 14 },
                  ].map((opt) => {
                    const d = new Date();
                    d.setDate(d.getDate() + opt.days);
                    const ymd = toLocalYMD(d);
                    const active = selectedExpectedYMD === ymd;
                    return (
                      <TouchableOpacity
                        key={opt.label}
                        onPress={() => {
                          setSelectedExpectedYMD(ymd);
                          setCalendarMonth(new Date(d.getFullYear(), d.getMonth(), 1));
                        }}
                        style={{
                          paddingHorizontal: 12,
                          paddingVertical: 7,
                          borderRadius: 999,
                          borderWidth: 1,
                          borderColor: active ? t.primary : isDark ? "#294039" : "#D8E0DC",
                          backgroundColor: active
                            ? isDark
                              ? "rgba(53,214,160,0.16)"
                              : "#DDF4EA"
                            : isDark
                            ? "#121F1B"
                            : "#F7F9F8",
                        }}
                      >
                        <Text style={{ fontSize: 12, fontFamily: Typography.semiBold, color: active ? t.primary : t.textSecondary }}>
                          {opt.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>

                {/* Built-in Calendar */}
                <View
                  style={{
                    padding: 12,
                    borderRadius: 14,
                    borderWidth: 1,
                    backgroundColor: isDark ? "#121F1B" : "#F7F9F8",
                    borderColor: isDark ? "#294039" : "#D8E0DC",
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
                    <TouchableOpacity
                      onPress={() => setCalendarMonth((m) => new Date(m.getFullYear(), m.getMonth() - 1, 1))}
                      style={{ padding: 6 }}
                    >
                      <Ionicons name="chevron-back" size={18} color={t.text} />
                    </TouchableOpacity>
                    <Text style={{ fontSize: 13.5, fontFamily: Typography.bold, color: t.text }}>
                      {calendarMonth.toLocaleString("en-US", { month: "long", year: "numeric" })}
                    </Text>
                    <TouchableOpacity
                      onPress={() => setCalendarMonth((m) => new Date(m.getFullYear(), m.getMonth() + 1, 1))}
                      style={{ padding: 6 }}
                    >
                      <Ionicons name="chevron-forward" size={18} color={t.text} />
                    </TouchableOpacity>
                  </View>

                  <View style={{ flexDirection: "row", marginBottom: 6 }}>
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
                    {expectedCalendarCells.map((cell) => {
                      if (cell.day === null) {
                        return <View key={cell.ymd} style={{ width: "14.28%", height: 34 }} />;
                      }
                      const isDaySelected = selectedExpectedYMD === cell.ymd;
                      const isToday = toLocalYMD(todayMidnight) === cell.ymd;
                      return (
                        <TouchableOpacity
                          key={cell.ymd}
                          disabled={cell.disabled}
                          onPress={() => setSelectedExpectedYMD(cell.ymd)}
                          style={{ width: "14.28%", height: 34, alignItems: "center", justifyContent: "center" }}
                        >
                          <View
                            style={{
                              width: 30,
                              height: 30,
                              borderRadius: 15,
                              alignItems: "center",
                              justifyContent: "center",
                              backgroundColor: isDaySelected
                                ? t.primary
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
                                color: isDaySelected ? (isDark ? "#080C0B" : "#FFFFFF") : t.text,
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

                <View style={{ flexDirection: "row", gap: 10, marginTop: 14 }}>
                  <TouchableOpacity
                    onPress={() => setExpectedDateModal((prev) => ({ ...prev, visible: false }))}
                    style={{
                      flex: 1,
                      paddingVertical: 11,
                      borderRadius: 12,
                      borderWidth: 1,
                      borderColor: t.border,
                      alignItems: "center",
                    }}
                  >
                    <Text style={{ fontSize: 13, fontFamily: Typography.semiBold, color: t.textSecondary }}>
                      Cancel
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    disabled={savingExpectedDate}
                    onPress={async () => {
                      setSavingExpectedDate(true);
                      try {
                        await saveExpectedDate(expectedDateModal.paymentId, selectedExpectedYMD);
                        setExpectedDateModal((prev) => ({ ...prev, visible: false }));
                      } finally {
                        setSavingExpectedDate(false);
                      }
                    }}
                    style={{
                      flex: 1.4,
                      paddingVertical: 11,
                      borderRadius: 12,
                      backgroundColor: t.primary,
                      alignItems: "center",
                      opacity: savingExpectedDate ? 0.6 : 1,
                    }}
                  >
                    <Text style={{ fontSize: 13, fontFamily: Typography.bold, color: isDark ? "#080C0B" : "#FFFFFF" }}>
                      {savingExpectedDate ? "Saving..." : `Save (${selectedExpectedYMD})`}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            </TouchableWithoutFeedback>
          </View>
        </TouchableWithoutFeedback>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  topNav: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitle: {
    fontSize: 18,
    fontFamily: Typography.bold,
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 4,
  },
  profileCard: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 16,
    marginBottom: 14,
    ...Shadows.card,
  },
  avatarRow: {
    flexDirection: "row",
    marginBottom: 14,
  },
  largeAvatar: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 14,
  },
  largeAvatarText: {
    fontSize: 20,
    fontFamily: Typography.bold,
  },
  companyMeta: {
    flex: 1,
  },
  titleStatusRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 2,
  },
  companyName: {
    fontSize: 18,
    fontFamily: Typography.bold,
    letterSpacing: -0.3,
    flex: 1,
    marginRight: 8,
  },
  contactPerson: {
    fontSize: FontSizes.bodySmall,
    fontFamily: Typography.medium,
    marginBottom: 4,
  },
  contactDetails: {
    gap: 2,
  },
  detailItem: {
    fontSize: FontSizes.caption,
    fontFamily: Typography.regular,
  },
  primaryActionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderTopWidth: 1,
    borderTopColor: "rgba(128,128,128,0.12)",
    paddingTop: 12,
  },
  actionBtn: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    height: 42,
    paddingHorizontal: 8,
    borderRadius: 11,
    borderWidth: 1,
    gap: 5,
    ...Shadows.card,
  },
  actionBtnCall: {
    paddingHorizontal: 10,
    ...Shadows.mintButton,
  },
  actionBtnText: {
    fontSize: 11.5,
    lineHeight: 15,
    fontFamily: Typography.semiBold,
    textAlign: "center",
    includeFontPadding: false,
  },
  actionBtnCallText: {
    color: "#FFFFFF",
    fontSize: 13,
    lineHeight: 17,
    fontFamily: Typography.bold,
    textAlign: "center",
    includeFontPadding: false,
  },
  segmentBar: {
    flexDirection: "row",
    borderRadius: 14,
    borderWidth: 1,
    padding: 4,
    marginBottom: 14,
  },
  segmentItem: {
    flex: 1,
    paddingVertical: 8,
    paddingHorizontal: 4,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    minWidth: 0,
  },
  segmentText: {
    fontFamily: Typography.semiBold,
    fontSize: 11,
    textAlign: "center",
  },
  cardBox: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 16,
    marginBottom: 16,
    ...Shadows.card,
  },
  boxTitle: {
    fontSize: FontSizes.micro,
    fontFamily: Typography.semiBold,
    letterSpacing: 0.6,
    marginBottom: 12,
  },
  sectionHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 12,
  },
  inlineAddBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  inlineAddText: {
    fontSize: FontSizes.caption,
    fontFamily: Typography.semiBold,
  },
  grid2x2: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  paramItem: {
    width: "48.5%",
    borderRadius: 12,
    borderWidth: 1,
    padding: 10,
  },
  paramLabel: {
    fontSize: FontSizes.micro,
    fontFamily: Typography.regular,
    marginBottom: 2,
  },
  paramValue: {
    fontSize: FontSizes.bodySmall,
    fontFamily: Typography.semiBold,
  },
  followUpCard: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 12,
    marginBottom: 10,
    ...Shadows.card,
  },
  followUpTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 6,
  },
  followUpDateTime: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flex: 1,
    marginRight: 8,
  },
  followUpDateText: {
    fontSize: FontSizes.caption,
    fontFamily: Typography.semiBold,
    flexShrink: 1,
  },
  followUpPurpose: {
    fontSize: FontSizes.bodySmall,
    fontFamily: Typography.semiBold,
    marginBottom: 2,
  },
  followUpNotes: {
    fontSize: FontSizes.caption,
    fontFamily: Typography.regular,
  },
  paymentRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
    marginBottom: 10,
  },
  paymentLeft: {
    flex: 1,
    marginRight: 10,
  },
  invoiceNum: {
    fontSize: FontSizes.bodySmall,
    fontFamily: Typography.semiBold,
  },
  paymentDueDate: {
    fontSize: FontSizes.caption,
    fontFamily: Typography.regular,
    marginTop: 2,
  },
  paymentRight: {
    alignItems: "flex-end",
    gap: 4,
    flexShrink: 0,
  },
  paymentAmount: {
    fontSize: FontSizes.body,
    fontFamily: Typography.bold,
  },
  emptySubtext: {
    fontSize: FontSizes.bodySmall,
    fontFamily: Typography.regular,
    paddingVertical: 12,
  },
  paymentCard: {
    borderRadius: 14,
    borderWidth: 1.5,
    padding: 14,
    marginBottom: 12,
  },
  paymentCardHeader: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
    marginBottom: 10,
  },
  ticketBadgeRaised: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "rgba(255, 77, 79, 0.15)",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: "rgba(255, 77, 79, 0.3)",
  },
  ticketBadgeRaisedText: {
    fontSize: 10,
    fontFamily: Typography.bold,
    color: "#FF4D4F",
    letterSpacing: 0.5,
  },
  ticketBadgeSolved: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "rgba(53, 214, 160, 0.15)",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: "rgba(53, 214, 160, 0.3)",
  },
  ticketBadgeSolvedText: {
    fontSize: 10,
    fontFamily: Typography.bold,
    color: "#35D6A0",
    letterSpacing: 0.5,
  },
  paymentDetailRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-end",
    marginBottom: 10,
  },
  paymentSubLabel: {
    fontSize: 11,
    fontFamily: Typography.medium,
    marginBottom: 2,
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  paymentAmountLarge: {
    fontSize: FontSizes.sectionTitle,
    fontFamily: Typography.bold,
  },
  paymentDetailValue: {
    fontSize: FontSizes.bodySmall,
    fontFamily: Typography.semiBold,
  },
  expectedDateBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
    marginBottom: 10,
  },
  expectedDateText: {
    fontSize: FontSizes.caption,
    fontFamily: Typography.semiBold,
  },
  ticketRaisedSub: {
    fontSize: 10,
    fontFamily: Typography.regular,
    marginTop: 2,
  },
  gmailNoticeBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
    marginBottom: 10,
  },
  gmailNoticeTitle: {
    fontSize: FontSizes.caption,
    fontFamily: Typography.bold,
  },
  gmailNoticeDetail: {
    fontSize: 11,
    fontFamily: Typography.regular,
    marginTop: 2,
  },
  paymentActionRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: 8,
    marginTop: 4,
  },
  actionBtnSecondary: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
  },
  actionBtnSecondaryText: {
    fontSize: FontSizes.caption,
    fontFamily: Typography.semiBold,
  },
  actionBtnPrimary: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#35D6A0",
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
  },
  actionBtnPrimaryText: {
    fontSize: FontSizes.caption,
    fontFamily: Typography.bold,
    color: "#05130D",
  },
  actionBtnDanger: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#FF4D4F",
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
  },
  actionBtnDangerText: {
    fontSize: FontSizes.caption,
    fontFamily: Typography.bold,
    color: "#FFFFFF",
  },
});
