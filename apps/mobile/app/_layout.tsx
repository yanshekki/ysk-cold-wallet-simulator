import '../src/lab/polyfillCrypto';
import 'react-native-reanimated';
import { useEffect, useState } from 'react';
import { AppState as RNAppState, Platform, StyleSheet, Text, View } from 'react-native';
import Constants from 'expo-constants';
import { Redirect, Stack, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { preventScreenCaptureAsync } from 'expo-screen-capture';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { BootSplash, KeyboardProvider, LoadingOverlay, colors, fonts } from '@cws/ui';
import { isRtl, useT } from '../src/i18n';
import { sessionRedirect } from '../src/passkeys';
import { isDevBuild } from '../src/passkeys/devFlag';
import { releaseCaptureOverlay } from '../src/seeds/screenGuard';
import { AppStateProvider, useAppState } from '../src/state/AppState';
import { useAppFonts } from '../src/ui/loadFonts';

export { ErrorBoundary } from 'expo-router';

function SessionGate() {
  const { unlockedUntil, disclaimerAccepted } = useAppState();
  const segments = useSegments();
  const unlocked = !!unlockedUntil && unlockedUntil > Date.now();
  const href = sessionRedirect(unlocked, segments[0], disclaimerAccepted);
  if (!href) {
    return null;
  }
  return <Redirect href={href} />;
}

function LoadingHost() {
  const { loading } = useAppState();
  const t = useT();
  return <LoadingOverlay visible={!!loading} label={loading ?? t('common.loading')} />;
}

/**
 * Top-level App Switcher privacy shield.
 * On iOS, `preventScreenCaptureAsync` blacks live Mirroring, so we keep live Mirroring
 * unobstructed and render an opaque hardware-styled shield when the app enters
 * background (or inactive in release builds) to mask sensitive views in recents.
 */
function PrivacyCurtain() {
  const [shielded, setShielded] = useState(false);

  useEffect(() => {
    const sub = RNAppState.addEventListener('change', (state) => {
      if (isDevBuild()) {
        setShielded(state === 'background');
      } else {
        setShielded(state !== 'active');
      }
    });
    return () => sub.remove();
  }, []);

  if (!shielded) {
    return null;
  }
  return (
    <View pointerEvents="none" style={styles.curtain}>
      <Text style={styles.curtainBadge}>CWS · PROTECTED SESSION</Text>
    </View>
  );
}

function BootGate({ fontsReady }: { fontsReady: boolean }) {
  const { hydrated, settings } = useAppState();
  const t = useT();
  const frame = isRtl(settings.language) ? ({ flex: 1, direction: 'rtl' } as const) : styles.frame;
  if (!fontsReady || !hydrated) {
    return (
      <View style={frame}>
        <BootSplash
          label={t('common.loading')}
          version={Constants.expoConfig?.version ?? '1.1.11'}
        />
      </View>
    );
  }
  return (
    <>
      <SessionGate />
      <View style={frame}>
        <Stack
          screenOptions={{
            headerShown: false,
            contentStyle: styles.stack,
          }}
        >
          <Stack.Screen name="index" />
          <Stack.Screen name="disclaimer" />
          <Stack.Screen name="unlock" />
          <Stack.Screen name="(app)" />
          <Stack.Screen name="seeds/new" options={{ presentation: 'modal' }} />
          <Stack.Screen name="seeds/import" options={{ presentation: 'modal' }} />
        </Stack>
        <LoadingHost />
        <PrivacyCurtain />
      </View>
    </>
  );
}

export default function RootLayout() {
  const fontsReady = useAppFonts();
  useEffect(() => {
    if (Platform.OS === 'android' && !isDevBuild()) {
      void preventScreenCaptureAsync('cws-global').catch(() => undefined);
    } else if (Platform.OS === 'ios') {
      releaseCaptureOverlay();
    }
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: colors.bg }}>
      <KeyboardProvider preload={false}>
        <SafeAreaProvider style={{ flex: 1 }}>
          <AppStateProvider>
            <StatusBar style="light" />
            <BootGate fontsReady={fontsReady} />
          </AppStateProvider>
        </SafeAreaProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  frame: {
    flex: 1,
  },
  stack: {
    backgroundColor: colors.bg,
    paddingLeft: 0,
    paddingRight: 0,
  },
  curtain: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 9999,
  },
  curtainBadge: {
    fontFamily: fonts.monoMedium,
    fontSize: 12,
    letterSpacing: 1.6,
    color: colors.muted,
  },
});
