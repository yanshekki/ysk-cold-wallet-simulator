import { useEffect, useState } from 'react';
import { Alert, Pressable, Switch, Text, TextInput, View } from 'react-native';
import { HOLD_CONFIRM_SECONDS } from '@cws/contracts';
import { Button, colors, secretInputProps } from '@cws/ui';
import { useT } from '../../../src/i18n';
import { clearVaultPin, hasVaultPin, setVaultPin } from '../../../src/seeds/vault';
import { useAppState } from '../../../src/state/AppState';
import { SettingsScreen } from '../../../src/settings/screen';
import { settingsStyles as styles } from '../../../src/settings/styles';

export default function SecuritySettingsScreen() {
  const t = useT();
  const { settings, patchSettings, showToast } = useAppState();
  const [autoLockDraft, setAutoLockDraft] = useState(() => String(settings.autoLockMinutes));
  const [pinConfigured, setPinConfigured] = useState(false);
  const [pinCurrent, setPinCurrent] = useState('');
  const [pinNext, setPinNext] = useState('');
  const [pinBusy, setPinBusy] = useState(false);

  useEffect(() => {
    setAutoLockDraft(String(settings.autoLockMinutes));
  }, [settings.autoLockMinutes]);

  useEffect(() => {
    void hasVaultPin().then(setPinConfigured);
  }, []);

  const onSavePin = async () => {
    if (pinNext.trim().length < 4 || pinBusy) {
      return;
    }
    setPinBusy(true);
    try {
      await setVaultPin(pinNext.trim(), pinCurrent.trim() || undefined);
      setPinConfigured(true);
      setPinCurrent('');
      setPinNext('');
      showToast(t('common.save'));
    } catch (err) {
      Alert.alert(t('common.error'), err instanceof Error ? t(err.message) : t('common.error'));
    } finally {
      setPinBusy(false);
    }
  };

  const onRemovePin = async () => {
    if (!pinCurrent.trim() || pinBusy) {
      return;
    }
    setPinBusy(true);
    try {
      const ok = await clearVaultPin(pinCurrent.trim());
      if (!ok) {
        Alert.alert(t('common.error'), t('errors.vaultPinInvalid'));
        return;
      }
      setPinConfigured(false);
      setPinCurrent('');
      setPinNext('');
      showToast(t('pro.vaultPinClear'));
    } finally {
      setPinBusy(false);
    }
  };

  return (
    <SettingsScreen title={t('settings.security')}>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>{t('settings.session')}</Text>
        <View style={styles.switchRow}>
          <Text style={styles.label}>{t('settings.faceId')}</Text>
          <Switch
            testID="security-faceid"
            value={settings.faceIdEnabled}
            onValueChange={(value) => void patchSettings({ faceIdEnabled: value })}
          />
        </View>
        <View style={styles.switchRow}>
          <Text style={styles.label}>{t('settings.signReauth')}</Text>
          <Switch
            testID="security-sign-reauth"
            value={settings.signReauth}
            onValueChange={(value) => void patchSettings({ signReauth: value })}
          />
        </View>
        <Text style={styles.meta}>{t('settings.signReauthHelp')}</Text>

        <View style={styles.switchRow}>
          <Text style={styles.label}>{t('pro.lockOnBg')}</Text>
          <Switch
            testID="security-lock-bg"
            value={settings.lockOnBackground}
            onValueChange={(value) => void patchSettings({ lockOnBackground: value })}
          />
        </View>

        <Text style={styles.label}>{t('settings.autoLock')}</Text>
        <TextInput
          testID="security-autolock"
          value={autoLockDraft}
          onChangeText={(value) => {
            const digits = value.replace(/[^0-9]/g, '');
            setAutoLockDraft(digits);
            const parsed = Number.parseInt(digits, 10);
            if (Number.isFinite(parsed) && parsed > 0 && parsed <= 240) {
              void patchSettings({ autoLockMinutes: parsed });
            }
          }}
          onBlur={() => {
            const parsed = Number.parseInt(autoLockDraft, 10);
            if (!Number.isFinite(parsed) || parsed <= 0) {
              setAutoLockDraft(String(settings.autoLockMinutes));
            }
          }}
          keyboardType="number-pad"
          style={styles.input}
        />

        <Text style={styles.label}>{t('settings.holdDuration')}</Text>
        <View testID="security-hold-duration" style={styles.row}>
          {HOLD_CONFIRM_SECONDS.map((seconds) => (
            <Pressable
              key={seconds}
              testID={`hold-duration-${seconds}`}
              accessibilityRole="button"
              accessibilityState={{ selected: settings.holdDurationSeconds === seconds }}
              onPress={() => void patchSettings({ holdDurationSeconds: seconds })}
              style={[styles.chip, settings.holdDurationSeconds === seconds && styles.chipOn]}
            >
              <Text
                style={[styles.chipLabel, settings.holdDurationSeconds === seconds && styles.chipLabelOn]}
              >
                {seconds}s
              </Text>
            </Pressable>
          ))}
        </View>
        <Text style={styles.meta}>{t('settings.holdDurationHelp')}</Text>
      </View>

      <View style={styles.card} testID="security-vault-pin">
        <Text style={styles.cardTitle}>{t('pro.vaultPinTitle')}</Text>
        {pinConfigured ? (
          <TextInput
            {...secretInputProps}
            value={pinCurrent}
            onChangeText={setPinCurrent}
            placeholder="Current PIN"
            placeholderTextColor={colors.muted}
            secureTextEntry
            keyboardType="number-pad"
            style={styles.input}
          />
        ) : null}
        <TextInput
          {...secretInputProps}
          value={pinNext}
          onChangeText={setPinNext}
          placeholder="New PIN (4+ digits)"
          placeholderTextColor={colors.muted}
          secureTextEntry
          keyboardType="number-pad"
          style={styles.input}
        />
        <Button
          label={t('pro.vaultPinSet')}
          variant="secondary"
          compact
          busy={pinBusy}
          disabled={pinNext.trim().length < 4}
          onPress={() => void onSavePin()}
        />
        {pinConfigured ? (
          <Button
            label={t('pro.vaultPinClear')}
            variant="danger"
            compact
            busy={pinBusy}
            disabled={!pinCurrent.trim()}
            onPress={() => void onRemovePin()}
          />
        ) : null}
      </View>
    </SettingsScreen>
  );
}
