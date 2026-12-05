import { Platform, StyleSheet } from 'react-native';
import type { Brand } from '@cws/contracts';

/**
 * Style A + C Hybrid Design System:
 * - Style A ("Precision Bench"): Layered dark slate surfaces, electric cyan primary interactive
 *   tokens, signal emerald connected/verified state, dedicated amber warning callouts, and crimson
 *   destructive alerts — completely disentangled from hardware brand colors.
 * - Style C ("Hardware Viewport"): Authentic E-Ink, OLED, and Color-Touch physical screen tokens.
 */
export const colors = {
  bg: '#080B10',
  card: '#10151E',
  bgElevated: '#161E2B',
  surfaceInteractive: '#1E293B',
  border: '#263244',
  borderStrong: '#38BDF8',
  text: '#F1F5F9',
  muted: '#94A3B8',
  accent: '#38BDF8',
  onAccent: '#04131D',
  accentDim: '#0C2D42',
  ok: '#10B981',
  okDim: '#063225',
  warn: '#F59E0B',
  warnDim: '#3B2506',
  danger: '#F43F5E',
  dangerDim: '#3B0D19',
  ledger: '#FF5A1F',
  trezor: '#4A90D9',
  onekey: '#44D62C',
};

export const hardwarePalette = {
  einkBg: '#EAE6DF',
  einkSurface: '#DFD9CE',
  einkText: '#141413',
  einkMuted: '#57554F',
  einkBorder: '#C5BEB0',
  einkChassis: '#22262E',
  oledBg: '#03060A',
  oledText: '#E2F8FF',
  oledAccent: '#5CC8EA',
  oledMuted: '#64899E',
  oledBorder: '#1B2A38',
  oledChassis: '#121720',
  touchBg: '#0A101D',
  touchSurface: '#131D31',
  touchText: '#F8FAFC',
  touchMuted: '#94A3B8',
  touchChassis: '#192130',
};

export const space = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 20,
  xl: 28,
};

export const radius = {
  sm: 6,
  md: 10,
  lg: 14,
  pill: 999,
};

export const hairline = StyleSheet.hairlineWidth;

export const fonts = {
  sans: 'IBMPlexSans_400Regular',
  sansMedium: 'IBMPlexSans_500Medium',
  sansSemi: 'IBMPlexSans_600SemiBold',
  sansBold: 'IBMPlexSans_700Bold',
  mono: 'IBMPlexMono_400Regular',
  monoMedium: 'IBMPlexMono_500Medium',
  monoBold: 'IBMPlexMono_700Bold',
  systemMono: Platform.select({
    ios: 'Menlo',
    android: 'monospace',
    default: 'ui-monospace, Menlo, Courier, monospace',
  }) as string,
};

export const typography = {
  kicker: {
    fontFamily: fonts.monoMedium,
    fontSize: 10,
    letterSpacing: 1.5,
    color: colors.muted,
    textTransform: 'uppercase' as const,
  },
  title: {
    fontFamily: fonts.sansSemi,
    fontSize: 20,
    letterSpacing: 0.2,
    color: colors.text,
  },
  body: {
    fontFamily: fonts.sans,
    fontSize: 14,
    lineHeight: 20,
    color: colors.text,
  },
  meta: {
    fontFamily: fonts.sans,
    fontSize: 12,
    lineHeight: 18,
    color: colors.muted,
  },
  data: {
    fontFamily: fonts.mono,
    fontSize: 12,
    color: colors.text,
  },
};

export const BRAND_LABEL: Record<Brand, string> = {
  ledger: 'Ledger',
  trezor: 'Trezor',
  onekey: 'OneKey',
};

export function brandColor(brand: Brand): string {
  return colors[brand];
}

export const motion = {
  sheet: 220,
  enter: 180,
  radioPulse: 1600,
};
