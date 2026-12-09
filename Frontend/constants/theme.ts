/**
 * Graphite Mint / NEXUS CRM Design System
 * Single source of truth for color tokens, typography, and controlled geometry.
 */

import { Dimensions, PixelRatio, Platform } from "react-native";

// ── Responsive Scaling (adapts to compact screens & OEM font/display zoom) ──
const _winWidth = Dimensions.get("window").width || 390;
const _fontScale = PixelRatio.getFontScale() || 1;
const _widthScale = _winWidth < 390 ? Math.max(0.84, _winWidth / 390) : 1;
const _fontGuard = _fontScale > 1.15 ? 1.15 / _fontScale : 1;
export const rs = (size: number): number => Math.round(size * _widthScale * _fontGuard);
export const ws = (size: number): number => Math.round(size * _widthScale);

// ── Light Theme Palette ────────────────────────────────────────────────
export const LightTheme = {
  isDark: false,
  background: "#F4F6FA",
  primarySurface: "#FFFFFF",
  secondarySurface: "#F7F9F8",
  mintTintedSurface: "#DDF4EA",
  strongSurface: "#E4ECE7",
  card: "#FFFFFF",
  cardSecondary: "#F7F9F8",
  cardElevated: "#FFFFFF",
  cardBorder: "#D8E0DC",
  border: "#D8E0DC",
  borderLight: "#E8EFEB",
  borderDark: "#C5D1CB",

  // Text
  textPrimary: "#101513",
  textSecondary: "#5E6964",
  textMuted: "#636F69",
  textLight: "#8B9590",

  // Mint & Accent
  strongGraphite: "#18312A",
  primary: "#00A879",
  primaryHover: "#009168",
  primaryLight: "rgba(0, 168, 121, 0.12)",
  primaryBorder: "rgba(0, 168, 121, 0.28)",
  primaryGlow: "rgba(0, 168, 121, 0.16)",
  primarySoft: "rgba(0, 168, 121, 0.08)",
  brightMint: "#19C997",
  acidLime: "#A6E22E",
  acidLimeSoft: "rgba(166, 226, 46, 0.14)",

  // Semantic
  success: "#00A879",
  successBg: "#DDF4EA",
  warning: "#D69227",
  warningBg: "rgba(214, 146, 39, 0.12)",
  error: "#E05260",
  errorBg: "rgba(224, 82, 96, 0.12)",

  // Call Types & Status
  incoming: "#00A879",
  incomingBg: "#DDF4EA",
  outgoing: "#18312A",
  outgoingBg: "rgba(24, 49, 42, 0.08)",
  missed: "#E05260",
  missedBg: "rgba(224, 82, 96, 0.12)",

  // Legacy & Compatibility Aliases
  emerald: "#00A879",
  emeraldLight: "#DDF4EA",
  emeraldGlow: "rgba(0, 168, 121, 0.20)",
  amber: "#D69227",
  amberLight: "rgba(214, 146, 39, 0.12)",
  cyan: "#19C997",
  cyanLight: "rgba(25, 201, 151, 0.12)",
  rose: "#E05260",
  roseLight: "rgba(224, 82, 96, 0.12)",
  blue: "#00A879",
  blueLight: "rgba(0, 168, 121, 0.12)",
  secondary: "#19C997",
  secondaryLight: "rgba(25, 201, 151, 0.12)",
  secondaryGlow: "rgba(25, 201, 151, 0.20)",

  // UI Elements
  inputBg: "#FFFFFF",
  inputBorder: "#D8E0DC",
  tabBarBg: "#18312A", // Greenish graphite dock
  tabBarBorder: "rgba(255, 255, 255, 0.08)",
  tabActive: "#19C997",
  tabInactive: "#87928D",
  overlay: "rgba(16, 21, 19, 0.5)",
  dockSurface: "#18312A",

  // Expo Theme Compatibility
  light: {
    text: "#101513",
    background: "#F4F6FA",
    tint: "#00A879",
    icon: "#5E6964",
    tabIconDefault: "#87928D",
    tabIconSelected: "#00A879",
  },
  dark: {
    text: "#F8FAFC",
    background: "#090B10",
    tint: "#10B981",
    icon: "#94A3B8",
    tabIconDefault: "#64748B",
    tabIconSelected: "#10B981",
  },
};

// ── Dark Theme Palette ─────────────────────────────────────────────────
export const DarkTheme = {
  isDark: true,
  background: "#090B10",
  primarySurface: "#12151E",
  secondarySurface: "#1A1E2B",
  mintTintedSurface: "rgba(16, 185, 129, 0.14)",
  strongSurface: "#161A26",
  card: "#12151E",
  cardSecondary: "#1A1E2B",
  cardElevated: "#161A26",
  cardBorder: "rgba(255, 255, 255, 0.07)",
  border: "rgba(255, 255, 255, 0.07)",
  borderLight: "rgba(255, 255, 255, 0.05)",
  borderDark: "rgba(255, 255, 255, 0.12)",

  // Text
  textPrimary: "#F8FAFC",
  textSecondary: "#94A3B8",
  textMuted: "#64748B",
  textLight: "#475569",

  // Mint & Accent
  strongGraphite: "#141822",
  primary: "#10B981",
  primaryHover: "#059669",
  primaryLight: "rgba(16, 185, 129, 0.14)",
  primaryBorder: "rgba(16, 185, 129, 0.35)",
  primaryGlow: "rgba(16, 185, 129, 0.20)",
  primarySoft: "rgba(16, 185, 129, 0.08)",
  brightMint: "#34D399",
  acidLime: "#B7F34A",
  acidLimeSoft: "rgba(183, 243, 74, 0.14)",

  // Semantic
  success: "#10B981",
  successBg: "rgba(16, 185, 129, 0.14)",
  warning: "#F3B84B",
  warningBg: "rgba(243, 184, 75, 0.14)",
  error: "#FF6B78",
  errorBg: "rgba(255, 107, 120, 0.14)",

  // Call Types & Status
  incoming: "#10B981",
  incomingBg: "rgba(16, 185, 129, 0.14)",
  outgoing: "#34D399",
  outgoingBg: "rgba(52, 211, 153, 0.10)",
  missed: "#FF6B78",
  missedBg: "rgba(255, 107, 120, 0.14)",

  // Legacy & Compatibility Aliases
  emerald: "#10B981",
  emeraldLight: "rgba(16, 185, 129, 0.14)",
  emeraldGlow: "rgba(16, 185, 129, 0.20)",
  amber: "#F3B84B",
  amberLight: "rgba(243, 184, 75, 0.14)",
  cyan: "#34D399",
  cyanLight: "rgba(52, 211, 153, 0.12)",
  rose: "#FF6B78",
  roseLight: "rgba(255, 107, 120, 0.14)",
  blue: "#10B981",
  blueLight: "rgba(16, 185, 129, 0.12)",
  secondary: "#34D399",
  secondaryLight: "rgba(52, 211, 153, 0.12)",
  secondaryGlow: "rgba(52, 211, 153, 0.20)",

  // UI Elements
  inputBg: "#141822",
  inputBorder: "rgba(255, 255, 255, 0.09)",
  tabBarBg: "#0C0E15",
  tabBarBorder: "rgba(255, 255, 255, 0.07)",
  tabActive: "#10B981",
  tabInactive: "#64748B",
  overlay: "rgba(9, 11, 16, 0.75)",
  dockSurface: "#0C0E15",

  // Expo Theme Compatibility
  light: {
    text: "#101513",
    background: "#F4F6FA",
    tint: "#00A879",
    icon: "#5E6964",
    tabIconDefault: "#87928D",
    tabIconSelected: "#00A879",
  },
  dark: {
    text: "#F8FAFC",
    background: "#090B10",
    tint: "#10B981",
    icon: "#94A3B8",
    tabIconDefault: "#64748B",
    tabIconSelected: "#10B981",
  },
};

// Default export alias for backwards-compatibility
export const Colors = LightTheme;

export type ThemeColors = typeof DarkTheme;

// ── Typography ────────────────────────────────────────────────────────
export const Typography = {
  // Headings & Display (General Sans)
  heading: "GeneralSans-Bold",
  headingExtra: "GeneralSans-Bold",
  headingSemi: "GeneralSans-Semibold",
  headingMedium: "GeneralSans-Medium",
  headingRegular: "GeneralSans-Regular",

  // Core App Font Family
  regular: "GeneralSans-Regular",
  medium: "GeneralSans-Medium",
  semiBold: "GeneralSans-Semibold",
  bold: "GeneralSans-Bold",
  extraBold: "GeneralSans-Bold",

  // Explicit Weights
  generalSansBold: "GeneralSans-Bold",
  generalSansSemiBold: "GeneralSans-Semibold",
  generalSansMedium: "GeneralSans-Medium",
  generalSansRegular: "GeneralSans-Regular",
  generalSansLight: "GeneralSans-Light",
  generalSansExtraLight: "GeneralSans-Extralight",
  generalSansItalic: "GeneralSans-Italic",
  generalSansBoldItalic: "GeneralSans-BoldItalic",
  generalSansMediumItalic: "GeneralSans-MediumItalic",
  generalSansLightItalic: "GeneralSans-LightItalic",
  generalSansExtraLightItalic: "GeneralSans-ExtralightItalic",
  generalSansSemiBoldItalic: "GeneralSans-SemiboldItalic",

  // Backward compatibility aliases
  clashBold: "GeneralSans-Bold",
  clashSemiBold: "GeneralSans-Semibold",
  clashMedium: "GeneralSans-Medium",
  clashRegular: "GeneralSans-Regular",
  clashLight: "GeneralSans-Light",
  clashExtraLight: "GeneralSans-Light",

  gambettaBold: "GeneralSans-Bold",
  gambettaSemiBold: "GeneralSans-Semibold",
  gambettaMedium: "GeneralSans-Medium",
  gambettaRegular: "GeneralSans-Regular",
  gambettaLight: "GeneralSans-Light",
  gambettaItalic: "GeneralSans-Italic",

  // Clean Sans-Serif (Inter)
  interRegular: "GeneralSans-Regular",
  interMedium: "GeneralSans-Medium",
  interSemiBold: "GeneralSans-Semibold",
  interBold: "GeneralSans-Bold",
  interExtraBold: "GeneralSans-Bold",
};

// ── Font Sizes ────────────────────────────────────────────────────────
export const FontSizes = {
  mainHeading: rs(30),
  largeMetric: rs(56),
  screenTitle: rs(22),
  sectionTitle: rs(17),
  primaryMetric: rs(32),
  body: rs(15),
  bodySmall: rs(13),
  label: rs(12),
  caption: rs(11),
  micro: rs(10),
  button: rs(15),
  tabLabel: rs(10),
};

// ── Spacing (8px grid) ────────────────────────────────────────────────
export const Spacing = {
  xs: ws(4),
  sm: ws(8),
  md: ws(12),
  lg: ws(16),
  xl: ws(20),
  xxl: ws(24),
  xxxl: ws(32),
  screenPadding: ws(16),
  sectionSpacing: ws(24),
};

// ── Controlled Radius System ──────────────────────────────────────────
export const Radius = {
  xs: 6,
  sm: 8,
  md: 10,
  lg: 14,
  xl: 18,
  dock: 28,
  pill: 999,
  avatar: 22,
};

// ── Subtle Shadows ────────────────────────────────────────────────────
export const Shadows = {
  card: Platform.select({
    ios: {
      shadowColor: "#0D2B20",
      shadowOffset: { width: 0, height: 6 },
      shadowOpacity: 0.08,
      shadowRadius: 14,
    },
    android: {
      elevation: 5,
    },
    default: {
      boxShadow: "0 8px 24px -4px rgba(13, 43, 32, 0.08), 0 2px 6px -1px rgba(13, 43, 32, 0.04)",
    },
  }),

  cardElevated: Platform.select({
    ios: {
      shadowColor: "#0D2B20",
      shadowOffset: { width: 0, height: 8 },
      shadowOpacity: 0.12,
      shadowRadius: 18,
    },
    android: {
      elevation: 7,
    },
    default: {
      boxShadow: "0 12px 30px -5px rgba(13, 43, 32, 0.10), 0 4px 10px -2px rgba(13, 43, 32, 0.05)",
    },
  }),

  floatingDock: Platform.select({
    ios: {
      shadowColor: "#000000",
      shadowOffset: { width: 0, height: 8 },
      shadowOpacity: 0.28,
      shadowRadius: 18,
    },
    android: {
      elevation: 10,
    },
    default: {},
  }),

  mintButton: Platform.select({
    ios: {
      shadowColor: "#00A879",
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.35,
      shadowRadius: 12,
    },
    android: {
      elevation: 4,
    },
    default: {},
  }),

  button: Platform.select({
    ios: {
      shadowColor: "#00A879",
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.30,
      shadowRadius: 10,
    },
    android: {
      elevation: 4,
    },
    default: {},
  }),

  none: {},
};
