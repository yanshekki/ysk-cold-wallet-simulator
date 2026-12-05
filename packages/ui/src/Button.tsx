import { forwardRef } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, fonts, hairline, radius, space } from './theme';

type Props = {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  disabled?: boolean;
  busy?: boolean;
  compact?: boolean;
  testID?: string;
};

export const Button = forwardRef<View, Props>(function Button(
  { label, onPress, variant = 'primary', disabled, busy, compact = false, testID },
  ref,
) {
  const inactive = !!disabled || !!busy;
  const spinnerColor =
    variant === 'primary' ? colors.onAccent : variant === 'danger' ? colors.danger : colors.accent;

  return (
    <Pressable
      ref={ref}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: inactive, busy: !!busy }}
      collapsable={false}
      disabled={inactive}
      onPress={onPress}
      style={({ pressed }) => [
        styles.base,
        compact && styles.compact,
        variant === 'primary' && styles.primary,
        variant === 'secondary' && styles.secondary,
        variant === 'ghost' && styles.ghost,
        variant === 'danger' && styles.danger,
        inactive && styles.disabled,
        pressed && !inactive && styles.pressed,
      ]}
    >
      {busy ? <ActivityIndicator size="small" color={spinnerColor} style={styles.spinner} /> : null}
      <Text
        numberOfLines={2}
        style={[
          styles.label,
          compact && styles.labelCompact,
          variant === 'primary' && styles.primaryLabel,
          variant === 'secondary' && styles.secondaryLabel,
          variant === 'ghost' && styles.ghostLabel,
          variant === 'danger' && styles.dangerLabel,
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  base: {
    minHeight: 44,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.lg,
    paddingVertical: space.sm + 2,
    flexDirection: 'row',
    gap: 8,
    ...Platform.select({
      ios: { overflow: 'hidden' as const },
      default: {},
    }),
  },
  compact: {
    minHeight: 36,
    borderRadius: radius.sm,
    paddingHorizontal: space.md,
    paddingVertical: 6,
  },
  primary: {
    backgroundColor: colors.accent,
  },
  secondary: {
    backgroundColor: colors.surfaceInteractive,
    borderWidth: hairline,
    borderColor: colors.borderStrong,
  },
  ghost: {
    backgroundColor: colors.card,
    borderWidth: hairline,
    borderColor: colors.border,
  },
  danger: {
    backgroundColor: colors.dangerDim,
    borderWidth: hairline,
    borderColor: colors.danger,
  },
  disabled: {
    opacity: 0.42,
  },
  pressed: {
    opacity: 0.82,
  },
  spinner: {
    marginRight: 2,
  },
  label: {
    fontFamily: fonts.sansSemi,
    fontSize: 14,
    lineHeight: 18,
    letterSpacing: Platform.OS === 'android' ? 0 : 0.3,
    includeFontPadding: false,
    flexShrink: 1,
    textAlign: 'center',
  },
  labelCompact: {
    fontSize: 12,
    lineHeight: 16,
  },
  primaryLabel: {
    color: colors.onAccent,
  },
  secondaryLabel: {
    color: colors.accent,
  },
  ghostLabel: {
    color: colors.text,
  },
  dangerLabel: {
    color: colors.danger,
  },
});
