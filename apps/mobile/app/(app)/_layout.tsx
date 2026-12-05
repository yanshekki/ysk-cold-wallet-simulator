import { Redirect, Tabs, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ledgerAppChip } from '@cws/contracts';
import {
  Hud,
  PairingTakeover,
  Toast,
  colors,
  fonts,
  formatSessionRemaining,
  hairline,
  radioMode,
  userActivityViewProps,
} from '@cws/ui';
import { useT } from '../../src/i18n';
import { HostedSigningModal } from '../../src/signing/HostedSigningModal';
import { useAppState } from '../../src/state/AppState';

export default function AppShell() {
  const t = useT();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const {
    unlockedUntil,
    advertising,
    connected,
    connectedLabel,
    model,
    seed,
    currentApp,
    pairingCode,
    sessionPassphraseApplied,
    faultCode,
    cancelPairing,
    toast,
    lock,
  } = useAppState();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (unlockedUntil != null && unlockedUntil <= now) {
      lock();
    }
  }, [lock, now, unlockedUntil]);

  if (!unlockedUntil || unlockedUntil <= now) {
    return <Redirect href="/unlock" />;
  }

  return (
    <View style={styles.root} collapsable={false} {...userActivityViewProps()}>
      <View style={{ paddingTop: insets.top, backgroundColor: colors.bgElevated }}>
        <Hud
          sessionLabel={formatSessionRemaining(unlockedUntil, now)}
          seedLabel={seed?.label ? seed.label.slice(0, 14) : undefined}
          seedXfp={seed?.xfp}
          passphraseActive={sessionPassphraseApplied}
          faultActive={faultCode !== null}
          onPressSeed={() => router.push('/(app)/vault')}
          radio={radioMode(advertising, connected)}
          host={connected ? connectedLabel : undefined}
          appChip={
            model?.brand === 'ledger' && (advertising || connected)
              ? ledgerAppChip(currentApp)
              : undefined
          }
          onLock={lock}
          lockLabel={t('hud.lock')}
          noHostLabel={t('hud.noHost')}
          noSeedLabel={t('settings.none')}
        />
      </View>
      <Tabs
        screenOptions={({ route }) => ({
          headerShown: false,
          safeAreaInsets: { left: 0, right: 0 },
          sceneStyle: styles.scene,
          tabBarStyle: [
            styles.tabBar,
            { paddingBottom: Math.max(insets.bottom, 6), height: 48 + Math.max(insets.bottom, 6) },
          ],
          tabBarActiveTintColor: colors.accent,
          tabBarInactiveTintColor: colors.muted,
          tabBarLabelStyle: styles.tabLabel,
          tabBarIcon: ({ focused, color }) => {
            const names = {
              index: focused ? 'hardware-chip' : 'hardware-chip-outline',
              vault: focused ? 'shield-checkmark' : 'shield-checkmark-outline',
              console: focused ? 'terminal' : 'terminal-outline',
              settings: focused ? 'settings' : 'settings-outline',
            } as const;
            const name = names[route.name as keyof typeof names] ?? 'ellipse-outline';
            return <Ionicons name={name} size={20} color={color} />;
          },
        })}
      >
        <Tabs.Screen name="index" options={{ title: t('tabs.device'), tabBarButtonTestID: 'tab-device' }} />
        <Tabs.Screen name="vault" options={{ title: t('tabs.vault'), tabBarButtonTestID: 'tab-vault' }} />
        <Tabs.Screen name="console" options={{ title: t('tabs.console'), tabBarButtonTestID: 'tab-console' }} />
        <Tabs.Screen name="settings" options={{ title: t('tabs.settings'), tabBarButtonTestID: 'tab-settings' }} />
      </Tabs>
      <PairingTakeover
        code={pairingCode}
        kicker={t('pairing.kicker')}
        hint={t('pairing.hint')}
        cancelLabel={t('pro.cancelPairing')}
        onCancel={cancelPairing}
      />
      <HostedSigningModal />
      <Toast message={toast} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  tabBar: {
    backgroundColor: colors.bgElevated,
    borderTopColor: colors.border,
    borderTopWidth: hairline,
    minHeight: 48,
  },
  tabLabel: {
    fontFamily: fonts.monoMedium,
    fontSize: 10,
    letterSpacing: 0.6,
  },
  scene: {
    backgroundColor: colors.bg,
    paddingLeft: 0,
    paddingRight: 0,
  },
});
