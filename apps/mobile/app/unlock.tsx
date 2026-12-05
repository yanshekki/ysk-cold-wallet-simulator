import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { Button, Screen, colors, fonts, hairline, radius, secretInputProps, space } from '@cws/ui';
import { useT } from '../src/i18n';
import { ScanButton } from '../src/lab/ScanButton';
import { describeUnlock, type UnlockStatus } from '../src/passkeys';
import { useAppState } from '../src/state/AppState';

export default function UnlockScreen() {
  const t = useT();
  const { unlock, vaultPinPending, unlockWithVaultPin, error } = useAppState();
  const [status, setStatus] = useState<UnlockStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [pinDraft, setPinDraft] = useState('');
  const unlockDisabled = status?.kind === 'not-enrolled';

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      void (async () => {
        const next = await describeUnlock();
        if (cancelled) {
          return;
        }
        setStatus(next);
        if (next.kind === 'dev-skip') {
          setBusy(true);
          try {
            await unlock();
          } finally {
            if (!cancelled) {
              setBusy(false);
            }
          }
        }
      })();
      return () => {
        cancelled = true;
        setPinDraft('');
      };
    }, [unlock]),
  );

  const onUnlock = async () => {
    setBusy(true);
    try {
      await unlock();
    } finally {
      setBusy(false);
    }
  };

  const onSubmitPin = async () => {
    if (pinDraft.trim().length < 4 || busy) {
      return;
    }
    setBusy(true);
    try {
      const ok = await unlockWithVaultPin(pinDraft);
      if (ok) {
        setPinDraft('');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen
      kicker={null}
      title={t('unlock.title')}
      subtitle={
        vaultPinPending
          ? t('pro.vaultPinTitle')
          : status
            ? t(status.message)
            : t('unlock.fallback')
      }
    >
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {vaultPinPending ? (
        <View style={styles.pinCard} testID="unlock-vault-pin-card">
          <Text style={styles.pinLabel}>{t('pro.vaultPinTitle')}</Text>
          <TextInput
            {...secretInputProps}
            testID="unlock-vault-pin"
            value={pinDraft}
            onChangeText={setPinDraft}
            placeholder={t('pro.vaultPinPlaceholder')}
            placeholderTextColor={colors.muted}
            secureTextEntry
            keyboardType="number-pad"
            onSubmitEditing={() => void onSubmitPin()}
            style={styles.pinInput}
          />
          <Button
            testID="unlock-vault-pin-submit"
            label={t('pro.vaultPinUnlock')}
            busy={busy}
            disabled={pinDraft.trim().length < 4}
            onPress={() => void onSubmitPin()}
          />
        </View>
      ) : (
        <>
          <ScanButton
            label={t('unlock.button')}
            busyLabel={t('common.unlocking')}
            disabled={unlockDisabled}
            busy={busy}
            onPress={() => void onUnlock()}
          />
          {unlockDisabled ? <Text style={styles.hint}>{t('unlock.enroll')}</Text> : null}
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  error: {
    color: colors.danger,
    fontFamily: fonts.sans,
  },
  hint: {
    color: colors.muted,
    fontFamily: fonts.sans,
    lineHeight: 20,
  },
  pinCard: {
    backgroundColor: colors.card,
    borderWidth: hairline,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: space.md,
    gap: space.sm,
  },
  pinLabel: {
    color: colors.muted,
    fontFamily: fonts.monoMedium,
    fontSize: 11,
    letterSpacing: 1.2,
    textTransform: 'uppercase',
  },
  pinInput: {
    backgroundColor: colors.bgElevated,
    borderWidth: hairline,
    borderColor: colors.borderStrong,
    borderRadius: radius.sm,
    color: colors.text,
    fontFamily: fonts.monoMedium,
    fontSize: 16,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
});
