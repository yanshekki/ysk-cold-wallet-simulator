import { useEffect, useRef } from 'react';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, fonts, hairline, motion, radius, space } from './theme';

export type RadioMode = 'IDLE' | 'ADV' | 'GATT';

type Props = {
  sessionLabel: string;
  radio: RadioMode;
  host?: string;
  appChip?: string;
  seedLabel?: string;
  seedXfp?: string;
  passphraseActive?: boolean;
  faultActive?: boolean;
  onPressSeed?: () => void;
  onLock?: () => void;
  lockLabel?: string;
  noHostLabel?: string;
  noSeedLabel?: string;
};

export function formatSessionRemaining(unlockedUntil: number | null, now = Date.now()): string {
  if (unlockedUntil == null || unlockedUntil <= now) {
    return 'LOCKED';
  }
  const total = Math.max(0, Math.floor((unlockedUntil - now) / 1000));
  const mm = Math.floor(total / 60);
  const ss = total % 60;
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

export function radioMode(advertising: boolean, connected: boolean): RadioMode {
  if (connected) {
    return 'GATT';
  }
  if (advertising) {
    return 'ADV';
  }
  return 'IDLE';
}

export function Hud({
  sessionLabel,
  radio,
  host,
  appChip,
  seedLabel,
  seedXfp,
  passphraseActive,
  faultActive,
  onPressSeed,
  onLock,
  lockLabel = 'LOCK',
  noHostLabel = 'NO HOST',
  noSeedLabel = 'NO SEED',
}: Props) {
  const locked = sessionLabel === 'LOCKED';
  const live = radio !== 'IDLE';
  const connected = radio === 'GATT';

  const seedContent = (
    <View style={[styles.seedPill, onPressSeed && styles.seedPillInteractive]}>
      <Text style={[styles.seedName, !seedLabel && styles.seedEmpty]} numberOfLines={1}>
        {seedLabel ?? noSeedLabel}
      </Text>
      {seedXfp ? <Text style={styles.xfp}>{seedXfp.slice(0, 8)}</Text> : null}
      {passphraseActive ? <Text style={styles.ppBadge}>+PP</Text> : null}
    </View>
  );

  return (
    <View style={styles.bar}>
      {onPressSeed ? (
        <Pressable
          testID="hud-seed-picker"
          accessibilityRole="button"
          onPress={onPressSeed}
          hitSlop={6}
          style={styles.seedHit}
        >
          {seedContent}
        </Pressable>
      ) : (
        seedContent
      )}

      <View style={styles.cluster}>
        <RadioPip active={live} connected={connected} />
        <Text
          style={[
            styles.radio,
            radio === 'ADV' && styles.radioAdv,
            connected && styles.radioGatt,
          ]}
        >
          {radio}
        </Text>
      </View>

      {appChip ? (
        <Text style={[styles.chip, live && styles.chipOn]} numberOfLines={1}>
          {appChip}
        </Text>
      ) : null}

      {faultActive ? <Text style={styles.faultChip}>FAULT</Text> : null}

      <View style={[styles.cluster, styles.hostCluster]}>
        <Text style={[styles.host, connected && styles.hostConnected]} numberOfLines={1}>
          {host ? host : noHostLabel}
        </Text>
        <Text style={[styles.timer, locked && styles.locked]}>{sessionLabel}</Text>
        {onLock ? (
          <Pressable
            testID="hud-lock"
            accessibilityRole="button"
            accessibilityLabel={lockLabel}
            onPress={onLock}
            hitSlop={8}
            style={styles.lockBtn}
          >
            <Text style={styles.lock}>{lockLabel}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

function RadioPip({ active, connected }: { active: boolean; connected: boolean }) {
  const opacity = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    if (!active) {
      opacity.stopAnimation();
      opacity.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: 0.28,
          duration: motion.radioPulse / 2,
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 1,
          duration: motion.radioPulse / 2,
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => {
      loop.stop();
    };
  }, [active, opacity]);

  return (
    <Animated.View
      style={[
        styles.pip,
        active && (connected ? styles.pipConnected : styles.pipAdv),
        { opacity },
      ]}
    />
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: space.md,
    paddingVertical: 6,
    borderTopWidth: hairline,
    borderBottomWidth: hairline,
    borderColor: colors.border,
    backgroundColor: colors.bgElevated,
    minHeight: 44,
  },
  seedHit: {
    flexShrink: 1,
  },
  seedPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radius.sm,
    backgroundColor: colors.card,
    borderWidth: hairline,
    borderColor: colors.border,
    maxWidth: 168,
  },
  seedPillInteractive: {
    borderColor: colors.borderStrong,
  },
  seedName: {
    color: colors.text,
    fontFamily: fonts.sansSemi,
    fontSize: 11,
    flexShrink: 1,
  },
  seedEmpty: {
    color: colors.warn,
  },
  xfp: {
    color: colors.accent,
    fontFamily: fonts.monoMedium,
    fontSize: 10,
  },
  ppBadge: {
    color: colors.warn,
    fontFamily: fonts.monoBold,
    fontSize: 9,
  },
  cluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  hostCluster: {
    flex: 1,
    justifyContent: 'flex-end',
    gap: 8,
  },
  pip: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: colors.muted,
  },
  pipAdv: {
    backgroundColor: colors.accent,
  },
  pipConnected: {
    backgroundColor: colors.ok,
  },
  radio: {
    color: colors.muted,
    fontFamily: fonts.monoBold,
    fontSize: 10,
    letterSpacing: 0.6,
  },
  radioAdv: {
    color: colors.accent,
  },
  radioGatt: {
    color: colors.ok,
  },
  chip: {
    color: colors.muted,
    fontFamily: fonts.monoMedium,
    fontSize: 10,
    borderWidth: hairline,
    borderColor: colors.border,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
    overflow: 'hidden',
    maxWidth: 68,
  },
  chipOn: {
    color: colors.ok,
    borderColor: colors.ok,
  },
  faultChip: {
    color: colors.danger,
    fontFamily: fonts.monoBold,
    fontSize: 9,
    borderWidth: hairline,
    borderColor: colors.danger,
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 4,
  },
  host: {
    flexShrink: 1,
    color: colors.muted,
    fontFamily: fonts.mono,
    fontSize: 10,
  },
  hostConnected: {
    color: colors.ok,
  },
  timer: {
    color: colors.muted,
    fontFamily: fonts.monoMedium,
    fontSize: 10,
  },
  locked: {
    color: colors.danger,
  },
  lockBtn: {
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: radius.sm,
    backgroundColor: colors.dangerDim,
    borderWidth: hairline,
    borderColor: colors.danger,
  },
  lock: {
    color: colors.danger,
    fontFamily: fonts.monoBold,
    fontSize: 10,
    letterSpacing: 0.6,
  },
});
