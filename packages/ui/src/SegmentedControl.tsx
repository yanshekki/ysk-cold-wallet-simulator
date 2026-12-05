import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, fonts, hairline, radius, space } from './theme';

export type SegmentOption<T extends string = string> = {
  id: T;
  label: string;
  badge?: string;
  disabled?: boolean;
};

type Props<T extends string = string> = {
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  size?: 'sm' | 'md';
  testIDPrefix?: string;
};

export function SegmentedControl<T extends string = string>({
  options,
  value,
  onChange,
  size = 'md',
  testIDPrefix,
}: Props<T>) {
  return (
    <View style={[styles.track, size === 'sm' && styles.trackSm]} accessibilityRole="tablist">
      {options.map((opt) => {
        const active = opt.id === value;
        return (
          <Pressable
            key={opt.id}
            testID={testIDPrefix ? `${testIDPrefix}${opt.id}` : undefined}
            accessibilityRole="tab"
            accessibilityState={{ selected: active, disabled: !!opt.disabled }}
            disabled={opt.disabled}
            onPress={() => onChange(opt.id)}
            style={({ pressed }) => [
              styles.segment,
              size === 'sm' && styles.segmentSm,
              active && styles.segmentActive,
              opt.disabled && styles.disabled,
              pressed && !active && !opt.disabled && styles.pressed,
            ]}
          >
            <Text
              numberOfLines={1}
              style={[
                styles.label,
                size === 'sm' && styles.labelSm,
                active && styles.labelActive,
              ]}
            >
              {opt.label}
            </Text>
            {opt.badge ? (
              <Text style={[styles.badge, active && styles.badgeActive]}>{opt.badge}</Text>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    flexDirection: 'row',
    alignItems: 'stretch',
    backgroundColor: colors.bg,
    borderRadius: radius.md,
    borderWidth: hairline,
    borderColor: colors.border,
    padding: 3,
    gap: 3,
  },
  trackSm: {
    borderRadius: radius.sm,
    padding: 2,
    gap: 2,
  },
  segment: {
    flex: 1,
    minHeight: 38,
    borderRadius: radius.md - 3,
    paddingHorizontal: space.sm,
    paddingVertical: 6,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  segmentSm: {
    minHeight: 32,
    borderRadius: radius.sm - 2,
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  segmentActive: {
    backgroundColor: colors.surfaceInteractive,
    borderWidth: hairline,
    borderColor: colors.borderStrong,
  },
  disabled: {
    opacity: 0.4,
  },
  pressed: {
    opacity: 0.78,
  },
  label: {
    color: colors.muted,
    fontFamily: fonts.sansSemi,
    fontSize: 13,
    textAlign: 'center',
    flexShrink: 1,
  },
  labelSm: {
    fontSize: 11,
  },
  labelActive: {
    color: colors.text,
  },
  badge: {
    fontFamily: fonts.monoMedium,
    fontSize: 9,
    color: colors.muted,
    backgroundColor: colors.card,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: radius.pill,
    overflow: 'hidden',
  },
  badgeActive: {
    color: colors.accent,
    backgroundColor: colors.accentDim,
  },
});
