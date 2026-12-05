import { useEffect, useRef } from 'react';
import { Animated, Modal, StyleSheet, Text, View } from 'react-native';
import { Button } from './Button';
import { colors, fonts, hairline, motion, radius, space } from './theme';

type Props = {
  code: string | null;
  kicker?: string;
  hint?: string;
  cancelLabel?: string;
  onCancel?: () => void;
};

export function PairingTakeover({
  code,
  kicker = '/ Pairing',
  hint = 'Enter this code on the host. Pairing waits until the host confirms.',
  cancelLabel = 'Cancel pairing',
  onCancel,
}: Props) {
  const scale = useRef(new Animated.Value(0.92)).current;
  const opacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!code) {
      scale.setValue(0.92);
      opacity.setValue(0);
      return;
    }
    scale.setValue(0.92);
    opacity.setValue(0);
    Animated.parallel([
      Animated.timing(scale, {
        toValue: 1,
        duration: motion.sheet,
        useNativeDriver: true,
      }),
      Animated.timing(opacity, {
        toValue: 1,
        duration: motion.sheet,
        useNativeDriver: true,
      }),
    ]).start();
  }, [code, opacity, scale]);

  return (
    <Modal visible={!!code} transparent animationType="fade" onRequestClose={onCancel} statusBarTranslucent>
      <View style={styles.backdrop} accessibilityViewIsModal>
        <Animated.View style={[styles.panel, { opacity, transform: [{ scale }] }]}>
          <Text style={styles.kicker}>{kicker}</Text>
          <View style={styles.codeBox}>
            <Text style={styles.code}>{code ?? ''}</Text>
          </View>
          <Text style={styles.hint}>{hint}</Text>
          {onCancel ? (
            <View style={styles.actionWrap}>
              <Button
                testID="pairing-cancel"
                label={cancelLabel}
                variant="danger"
                compact
                onPress={onCancel}
              />
            </View>
          ) : null}
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(8, 11, 16, 0.86)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.lg,
  },
  panel: {
    alignItems: 'center',
    gap: space.md,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radius.lg,
    backgroundColor: colors.bgElevated,
    paddingHorizontal: space.xl,
    paddingVertical: space.lg,
    maxWidth: 340,
    width: '100%',
  },
  kicker: {
    color: colors.accent,
    fontFamily: fonts.monoMedium,
    fontSize: 10,
    letterSpacing: 1.6,
    textTransform: 'uppercase',
  },
  codeBox: {
    backgroundColor: colors.bg,
    borderWidth: hairline,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
  },
  code: {
    color: colors.text,
    fontFamily: fonts.monoBold,
    fontSize: 38,
    letterSpacing: 8,
  },
  hint: {
    color: colors.muted,
    fontFamily: fonts.sans,
    fontSize: 13,
    textAlign: 'center',
    maxWidth: 280,
    lineHeight: 20,
  },
  actionWrap: {
    marginTop: space.xs,
    alignSelf: 'stretch',
  },
});
