import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  AppState as RNAppState,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  findNodeHandle,
} from 'react-native';
import {
  QR_PROFILES,
  defaultQrFormat,
  groupQrFormats,
  isQrFormatId,
  qrFormatDetail,
  qrFormatsFor,
  type EthAirgapQr,
  type QrFormatId,
  type QrProfile,
} from '@cws/protocol-qr';
import type { Brand, DeviceModel, LedgerApp } from '@cws/contracts';
import {
  ALL_MODELS,
  bleGapLocalName,
  ledgerAppChip,
  ledgerAppLabel,
  ledgerPickerApps,
} from '@cws/contracts';
import { isSimulatable } from '@cws/sdk';
import {
  BRAND_LABEL,
  Button,
  DeviceCard,
  GroupedSelectSheet,
  HardwareDisplay,
  LoadingOverlay,
  Screen,
  SegmentedControl,
  SelectSheet,
  Sheet,
  colors,
  fonts,
  hairline,
  radius,
  secretInputProps,
  space,
} from '@cws/ui';
import { copyText } from '../../src/lab/copy';
import { HostedSigningModal } from '../../src/signing/HostedSigningModal';
import { QrMatrix } from '../../src/qr/QrMatrix';
import { QrScanner } from '../../src/qr/QrScanner';
import { useT } from '../../src/i18n';
import { SecretScreenshotBoundary } from '../../src/seeds/secretScreenshot';
import { useAppState } from '../../src/state/AppState';
import { isWalletPrepTimeout, runWalletPrep } from '../../src/state/walletPrep';
import {
  checkUsbPrerequisites,
  getUsbReadinessAlertKeys,
  openUsbDeveloperSettings,
  type UsbPrerequisites,
} from '../../src/usb/usbPeripheral';

const BRANDS: Brand[] = ['ledger', 'trezor', 'onekey'];
const FAULT_OPTIONS: Array<{ sw: number | null; key: string; short: string }> = [
  { sw: null, key: 'pro.faultNormal', short: '0x9000' },
  { sw: 0x6985, key: 'pro.faultDeny', short: '0x6985' },
  { sw: 0x5515, key: 'pro.faultLocked', short: '0x5515' },
  { sw: 0x6d00, key: 'pro.faultIns', short: '0x6D00' },
];

export default function DeviceScreen() {
  const t = useT();
  const router = useRouter();
  const {
    model,
    seed,
    advertising,
    usbActive,
    usbEndpoint,
    connected,
    connectedLabel,
    currentApp,
    error,
    selectModel,
    startSimulation,
    startUsbSimulation,
    stopSimulation,
    settings,
    setApp,
    showToast,
    hydrated,
    sessionPassphraseApplied,
    passphraseFingerprint,
    faultCode,
    setFaultCode,
    applySessionPassphrase,
    clearSessionPassphrase,
    exportQrAccount,
    scanQrSign,
    resetQrScan,
    runWithLoading,
    pending,
    setSigningHosted,
  } = useAppState();

  const [transportTab, setTransportTab] = useState<'ble' | 'usb' | 'qr'>('ble');
  const [androidUsbPrereqs, setAndroidUsbPrereqs] = useState<UsbPrerequisites | null>(null);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [appSheet, setAppSheet] = useState(false);
  const [appPicked, setAppPicked] = useState(false);
  const [passSheet, setPassSheet] = useState(false);
  const [passDraft, setPassDraft] = useState('');
  const [passPreparing, setPassPreparing] = useState(false);
  const passActionRef = useRef<View>(null);
  const [qrSheet, setQrSheet] = useState(false);
  const [qr, setQr] = useState<EthAirgapQr | null>(null);
  const [qrProfile, setQrProfile] = useState<QrProfile | null>(null);
  const [formatSheet, setFormatSheet] = useState(false);
  const [formatOpening, setFormatOpening] = useState(false);
  const [qrRefreshing, setQrRefreshing] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [scanProgress, setScanProgress] = useState<{ received: number; expected: number } | null>(null);
  const [scanBusy, setScanBusy] = useState(false);
  const lastPart = useRef('');

  useLayoutEffect(() => {
    setSigningHosted(qrSheet);
    return () => setSigningHosted(false);
  }, [qrSheet, setSigningHosted]);

  useEffect(() => {
    if (!advertising && !usbActive) {
      setAppSheet(false);
      setAppPicked(false);
    }
  }, [advertising, usbActive]);

  useEffect(() => {
    if (pending) {
      setScanOpen(false);
    }
  }, [pending]);

  const refreshAndroidUsbPrereqs = useCallback(async (): Promise<UsbPrerequisites | null> => {
    if (Platform.OS !== 'android') {
      return null;
    }
    try {
      const next = await checkUsbPrerequisites();
      setAndroidUsbPrereqs(next);
      return next;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'android' || transportTab !== 'usb') {
      return;
    }
    void refreshAndroidUsbPrereqs();
    const sub = RNAppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        void refreshAndroidUsbPrereqs();
      }
    });
    return () => sub.remove();
  }, [refreshAndroidUsbPrereqs, transportTab]);

  const gapName = (item: DeviceModel) =>
    bleGapLocalName(item, { token: settings.bleIdentityToken, suffix: settings.bleNameSuffix });
  const isLedger = model?.protocol === 'ledger-apdu';
  const canStart = !!seed && !!model && isSimulatable(model) && !advertising && !usbActive;
  const pickerApps = ledgerPickerApps();

  const onSelect = (next: DeviceModel) => {
    if (!isSimulatable(next)) {
      return;
    }
    if ((advertising || usbActive) && model?.id !== next.id) {
      void stopSimulation().then(() => {
        selectModel(next);
        setLocalError(null);
      });
      return;
    }
    selectModel(next);
    setLocalError(null);
  };

  const onCopy = async (label: string, value: string) => {
    await copyText(value);
    showToast(t('common.copied'));
    void label;
  };

  const onStart = async () => {
    setBusy(true);
    setLocalError(null);
    try {
      await runWithLoading(t('common.preparingWallet'), () => startSimulation());
    } catch (err) {
      if (isWalletPrepTimeout(err)) {
        return;
      }
      setLocalError(err instanceof Error ? t(err.message) : t('errors.advertiseFailed'));
    } finally {
      setBusy(false);
    }
  };

  const onStartUsb = async () => {
    if (Platform.OS === 'android') {
      const prereqs = await refreshAndroidUsbPrereqs();
      const alertKeys = prereqs ? getUsbReadinessAlertKeys(prereqs) : null;
      if (alertKeys) {
        Alert.alert(t(alertKeys.titleKey), t(alertKeys.bodyKey), [
          { text: t('common.cancel'), style: 'cancel' },
          {
            text: t(alertKeys.openSettingsKey),
            onPress: () => {
              void openUsbDeveloperSettings();
            },
          },
        ]);
        return;
      }
    }
    setBusy(true);
    setLocalError(null);
    try {
      await runWithLoading(t('common.preparingWallet'), () => startUsbSimulation());
    } catch (err) {
      if (isWalletPrepTimeout(err)) {
        return;
      }
      setLocalError(err instanceof Error ? t(err.message) : t('pro.usbStartFailed'));
    } finally {
      setBusy(false);
    }
  };

  const onOpenQr = (profile: QrProfile, format?: QrFormatId) => {
    if (!seed) {
      setLocalError(t('device.qrNeedSeed'));
      return;
    }
    const nextFormat = format ?? defaultQrFormat(profile);
    void runWithLoading(t('device.qrPreparing'), () => exportQrAccount(profile, nextFormat))
      .then((next) => {
        setQr(next);
        setQrProfile(profile);
        setQrSheet(true);
        setQrRefreshing(false);
        setLocalError(null);
      })
      .catch((err) => {
        setLocalError(err instanceof Error ? t(err.message) : t('device.qrNeedSeed'));
      });
  };

  const onRefreshQrFormat = (profile: QrProfile, format: QrFormatId) => {
    if (!seed) {
      setLocalError(t('device.qrNeedSeed'));
      return;
    }
    setFormatSheet(false);
    setFormatOpening(false);
    setQrRefreshing(true);
    void exportQrAccount(profile, format)
      .then((next) => {
        setQr(next);
        setQrProfile(profile);
        setLocalError(null);
      })
      .catch((err) => {
        setLocalError(err instanceof Error ? t(err.message) : t('device.qrNeedSeed'));
      })
      .finally(() => {
        setQrRefreshing(false);
      });
  };

  const closeScan = () => {
    setScanOpen(false);
    setScanProgress(null);
    setScanBusy(false);
    lastPart.current = '';
    resetQrScan();
  };

  const onOpenScan = () => {
    if (!seed) {
      setLocalError(t('device.qrNeedSeed'));
      return;
    }
    lastPart.current = '';
    setScanProgress(null);
    resetQrScan();
    setScanOpen(true);
    setLocalError(null);
  };

  const onScanPart = (part: string) => {
    if (part === lastPart.current) {
      return;
    }
    lastPart.current = part;
    setScanBusy(true);
    void scanQrSign(part)
      .then((result) => {
        if (result.status === 'progress') {
          setScanProgress({ received: result.received, expected: result.expected });
          setScanBusy(false);
          return;
        }
        setScanBusy(false);
        closeScan();
        if (result.status === 'complete') {
          setQr(result.qr);
          setQrProfile(null);
          setQrSheet(true);
          setLocalError(null);
        }
      })
      .catch((err) => {
        setScanBusy(false);
        closeScan();
        setLocalError(err instanceof Error ? t(err.message) : t('errors.qrBadUr'));
      });
  };

  const qrHint = (() => {
    if (qr?.urKind === 'eth-signature') {
      return t('device.qrGetSignature');
    }
    if (qr?.urKind === 'crypto-psbt' || (qr?.urKind === 'bbqr' && !qrProfile)) {
      return t('device.qrGetSignatureBtc');
    }
    if (qr?.urKind === 'sol-signature' || qr?.urKind === 'cosmos-signature' || qr?.urKind === 'btc-signature') {
      return t('device.qrGetSignatureOther');
    }
    if (!qr || !qrProfile) {
      return t('device.qrNeedSeed');
    }
    if (qr.format === 'bbqr-xpub' || qr.urKind === 'bbqr') {
      return t('device.qrHintBbqr');
    }
    if (qr.format === 'crypto-seed' || qr.urKind === 'crypto-seed') {
      return t('device.qrHintSeed');
    }
    if (qr.format === 'btc-output' || qr.urKind === 'crypto-output') {
      return t('device.qrHintOutput');
    }
    if (qr.format === 'eth-account' || qr.urKind === 'crypto-account') {
      return t('device.qrHintAccount');
    }
    if (
      qr.format === 'btc-hdkey' ||
      qr.format === 'btc-nested' ||
      qr.format === 'btc-legacy' ||
      qr.format === 'btc-taproot' ||
      qr.format === 'btc-test'
    ) {
      return t('device.qrHintBtc');
    }
    if (qr.format === 'eth-multi' || qr.urKind === 'crypto-multi-accounts') {
      return t('device.qrHintMulti');
    }
    if (qrProfile.walletHint === 'metamask') {
      return t('device.qrHintMetamask');
    }
    return t('device.qrHintRabby', { name: t(`device.qrBrand.${qrProfile.id}`) });
  })();
  const qrFormat = qr?.format ?? (qrProfile ? defaultQrFormat(qrProfile) : 'eth-hdkey');
  const showFormatPicker = Boolean(qrProfile);
  const formatDefaultId = qrProfile ? defaultQrFormat(qrProfile) : null;
  const formatBusy = formatOpening || formatSheet || qrRefreshing;
  const isSensitiveQr = qr?.format === 'crypto-seed' || qr?.urKind === 'crypto-seed';

  const openFormatPicker = useCallback(() => {
    if (qrRefreshing || formatSheet || formatOpening) {
      return;
    }
    setFormatOpening(true);
    requestAnimationFrame(() => {
      setFormatSheet(true);
      setFormatOpening(false);
    });
  }, [formatOpening, formatSheet, qrRefreshing]);

  const modelGroups = useMemo(
    () =>
      BRANDS.map((brand) => ({
        id: brand,
        label: BRAND_LABEL[brand],
        options: ALL_MODELS.filter((m) => m.brand === brand).map((m) => ({
          id: m.id,
          label: m.name,
          subtitle: m.protocol,
          chip: isSimulatable(m) ? m.protocol : t('device.notImplemented'),
        })),
      })),
    [t],
  );

  const formatGroups = useMemo(() => {
    if (!qrProfile) {
      return [];
    }
    return groupQrFormats(qrFormatsFor(qrProfile)).map((group) => ({
      id: group.id,
      label: t(`device.qrFormatGroup.${group.id}`),
      options: group.formats.map((id) => {
        const isDefault = id === formatDefaultId;
        const chip =
          id === 'crypto-seed'
            ? t('device.qrFormatGroup.sensitive')
            : isDefault
              ? t('device.qrFormatDefault')
              : id === 'eth-multi'
                ? 'OKX'
                : id === 'eth-hdkey' || id === 'eth-account'
                  ? t('device.qrWalletsRabby')
                  : id === 'bbqr-xpub'
                    ? 'Sparrow'
                    : undefined;
        return {
          id,
          label: t(`device.qrFormatOption.${id}`),
          subtitle: qrFormatDetail(id),
          chip,
          danger: id === 'crypto-seed',
        };
      }),
    }));
  }, [formatDefaultId, qrProfile, t]);

  if (!hydrated) {
    return (
      <Screen kicker={t('device.kicker')} title={model?.name ?? 'CWS'} edges={[]}>
        <View style={styles.loading}>
          <ActivityIndicator color={colors.accent} />
          <Text style={styles.hint}>{t('common.loading')}</Text>
        </View>
        {Array.from({ length: 3 }).map((_, index) => (
          <View key={index} style={styles.skeleton} />
        ))}
      </Screen>
    );
  }

  const closePassSheet = () => {
    if (passPreparing) {
      return;
    }
    setPassDraft('');
    setPassSheet(false);
  };

  const focusPassAction = () => {
    requestAnimationFrame(() => {
      const node = findNodeHandle(passActionRef.current);
      if (node != null) {
        AccessibilityInfo.setAccessibilityFocus(node);
      }
    });
  };

  const onApplyPassphrase = async () => {
    if (passPreparing) {
      return;
    }
    setLocalError(null);
    const result = await runWalletPrep({
      show: () => setPassPreparing(true),
      hide: () => setPassPreparing(false),
      work: (signal) => applySessionPassphrase(passDraft, { signal }),
    });
    if (result.status === 'timeout') {
      setLocalError(t('common.preparingWalletTimeout'));
      return;
    }
    if (result.value) {
      setPassDraft('');
      setPassSheet(false);
      focusPassAction();
    }
  };

  const onClearPassphrase = () => {
    Alert.alert(t('device.passphraseClearTitle'), t('device.passphraseClearBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('device.passphraseClear'),
        style: 'destructive',
        onPress: () => {
          void (async () => {
            try {
              await runWithLoading(t('common.preparingWallet'), async () => {
                clearSessionPassphrase();
              });
              focusPassAction();
            } catch (err) {
              if (!isWalletPrepTimeout(err)) {
                setLocalError(err instanceof Error ? err.message : t('errors.passphraseFailed'));
              }
            }
          })();
        },
      },
    ]);
  };

  const activeModel = model ?? ALL_MODELS[0]!;
  const faultShort = FAULT_OPTIONS.find((f) => f.sw === faultCode)?.short ?? null;
  const androidUsbAlert =
    Platform.OS === 'android' && androidUsbPrereqs ? getUsbReadinessAlertKeys(androidUsbPrereqs) : null;

  const renderPassphraseButton = () => {
    if (!seed || seed.backup === 'slip39' || seed.backup === 'raw-seed') {
      return null;
    }
    if (sessionPassphraseApplied) {
      return (
        <Button
          ref={passActionRef}
          testID="device-passphrase-applied"
          label={
            passphraseFingerprint
              ? t('device.fingerprint', { hex: passphraseFingerprint })
              : t('device.passphraseApplied')
          }
          variant="secondary"
          onPress={onClearPassphrase}
        />
      );
    }
    return (
      <Button
        ref={passActionRef}
        testID="device-passphrase"
        label={t('device.passphrase')}
        variant="ghost"
        onPress={() => setPassSheet(true)}
      />
    );
  };

  return (
    <>
      <Screen kicker={t('device.kicker')} title={activeModel.name} edges={[]}>
        <SegmentedControl
          testIDPrefix="workbench-mode-"
          value={transportTab}
          onChange={setTransportTab}
          options={[
            { id: 'ble', label: t('pro.modeBle'), badge: advertising ? (connected ? 'GATT' : 'ADV') : undefined },
            { id: 'usb', label: t('pro.modeUsb'), badge: usbActive ? (connected ? 'HID' : 'USB') : undefined },
            { id: 'qr', label: t('pro.modeQr'), badge: `${QR_PROFILES.length}` },
          ]}
        />

        {!seed ? (
          <View style={styles.seedAlertCard}>
            <View style={styles.seedAlertTextWrap}>
              <Text style={styles.seedAlertTitle} testID="device-need-seed">
                {t('device.selectSeed')}
              </Text>
              <Text style={styles.hint}>{t('vault.empty')}</Text>
            </View>
            <Button
              testID="device-goto-vault"
              label={t('pro.goToVault')}
              compact
              onPress={() => router.push('/(app)/vault')}
            />
          </View>
        ) : null}

        {transportTab === 'ble' ? (
          <>
            <HardwareDisplay
              mode="idle"
              brand={activeModel.brand}
              modelId={activeModel.id}
              modelName={activeModel.name}
              transportLabel={
                connected
                  ? `${t('device.hostGatt')} · ${connectedLabel || 'GATT'}`
                  : advertising
                    ? t('device.advertising', { name: gapName(activeModel) })
                    : `${gapName(activeModel)} · ${activeModel.protocol}`
              }
              statusLabel={connected ? 'GATT' : advertising ? 'ADV' : 'STANDBY'}
              live={advertising || connected}
              appName={isLedger ? ledgerAppLabel(currentApp) : undefined}
              seedLabel={seed?.label}
              seedXfp={seed?.xfp}
              passphraseActive={sessionPassphraseApplied}
              faultBadge={faultCode !== null ? `SW ${faultShort}` : null}
            />

            <View style={styles.selectorBar}>
              <Text style={styles.groupLabel}>{t('device.kicker')}</Text>
              <Pressable
                testID="device-open-model-picker"
                accessibilityRole="button"
                onPress={() => setModelPickerOpen(true)}
                style={styles.allModelsBtn}
              >
                <Text style={styles.allModelsText}>{t('pro.switchModel')}</Text>
                <Ionicons name="chevron-down" size={14} color={colors.accent} />
              </Pressable>
            </View>

            <View style={styles.faultCard}>
              <Text style={styles.groupLabel}>{t('pro.faultTitle')}</Text>
              <View style={styles.faultRow}>
                {FAULT_OPTIONS.map((opt) => {
                  const active = faultCode === opt.sw;
                  return (
                    <Pressable
                      key={opt.key}
                      testID={`fault-${opt.short}`}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      onPress={() => setFaultCode(opt.sw)}
                      style={[
                        styles.faultChip,
                        active && (opt.sw === null ? styles.faultChipOk : styles.faultChipDanger),
                      ]}
                    >
                      <Text
                        style={[
                          styles.faultChipLabel,
                          active && (opt.sw === null ? { color: colors.ok } : { color: colors.danger }),
                        ]}
                      >
                        {t(opt.key)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {BRANDS.map((brand) => (
              <View key={brand} style={styles.group}>
                <Text style={styles.groupLabel}>{BRAND_LABEL[brand]}</Text>
                {ALL_MODELS.filter((item) => item.brand === brand).map((item) => {
                  const ready = isSimulatable(item);
                  const isSelected = activeModel.id === item.id;
                  return (
                    <DeviceCard
                      key={item.id}
                      model={item}
                      selected={isSelected}
                      enabled={ready}
                      badge={ready ? undefined : t('device.notImplemented')}
                      onSelect={() => onSelect(item)}
                      localName={gapName(item)}
                      localNameLabel={t('pro.localName')}
                      serviceUuidLabel={t('pro.serviceUuid')}
                      copyNameLabel={t('pro.copyName')}
                      copyUuidLabel={t('pro.copyUuid')}
                      peripheralId={settings.blePeripheralId}
                      peripheralIdLabel={t('device.peripheralId')}
                      peripheralIdHint={t('device.peripheralIdHint')}
                      copyPeripheralIdLabel={t('device.copyPeripheralId')}
                      onCopyName={() => void onCopy('name', gapName(item))}
                      onCopyUuid={() => void onCopy('uuid', item.serviceUUID)}
                      onCopyPeripheralId={
                        settings.blePeripheralId
                          ? () => void onCopy('peripheral', settings.blePeripheralId)
                          : undefined
                      }
                    >
                      {isSelected ? (
                        <View style={styles.bezelActions}>
                          {seed?.backup === 'slip39' && item.brand === 'ledger' ? (
                            <Text style={styles.warnHint}>{t('device.slip39Ledger')}</Text>
                          ) : null}

                          {advertising ? (
                            <>
                              <Text style={styles.live}>
                                {connected
                                  ? t('device.hostGatt')
                                  : t('device.advertising', { name: gapName(item) })}
                              </Text>
                              <Text style={styles.hint} testID="device-host-derive">
                                {t('device.hostDerive')}
                              </Text>
                              {isLedger ? (
                                <>
                                  <Button
                                    testID="device-select-app"
                                    label={
                                      appPicked || currentApp !== 'dashboard'
                                        ? t('device.appSelected', { app: ledgerAppLabel(currentApp) })
                                        : t('device.selectApp')
                                    }
                                    variant="secondary"
                                    onPress={() => setAppSheet(true)}
                                  />
                                  <SelectSheet
                                    visible={appSheet}
                                    title={t('device.openApp')}
                                    selectedId={currentApp}
                                    testIDPrefix="device-app-"
                                    options={pickerApps.map((app) => ({
                                      id: app,
                                      label: ledgerAppLabel(app),
                                      chip: ledgerAppChip(app),
                                    }))}
                                    onSelect={(id) => {
                                      setApp(id as LedgerApp);
                                      setAppPicked(true);
                                      setAppSheet(false);
                                    }}
                                    onClose={() => setAppSheet(false)}
                                    cancelLabel={t('common.cancel')}
                                    searchPlaceholder={t('common.search')}
                                  />
                                </>
                              ) : null}
                              {renderPassphraseButton()}
                              <Button
                                testID="device-stop"
                                label={t('device.stop')}
                                variant="danger"
                                onPress={() => void stopSimulation()}
                              />
                            </>
                          ) : (
                            <>
                              <Button
                                testID="device-start"
                                label={t('device.start')}
                                busy={busy}
                                disabled={!canStart || busy}
                                onPress={() => void onStart()}
                              />
                              {renderPassphraseButton()}
                            </>
                          )}

                          {error || localError ? (
                            <Text style={styles.error} testID="device-error">
                              {localError ?? error}
                            </Text>
                          ) : null}
                        </View>
                      ) : null}
                    </DeviceCard>
                  );
                })}
              </View>
            ))}
          </>
        ) : null}

        {transportTab === 'usb' ? (
          <>
            <HardwareDisplay
              mode="idle"
              brand={activeModel.brand}
              modelId={activeModel.id}
              modelName={activeModel.name}
              transportLabel={
                usbActive
                  ? connected
                    ? `${t('device.hostGatt')} · ${connectedLabel || usbEndpoint}`
                    : t('pro.usbListening', { endpoint: usbEndpoint })
                  : `VID 0x${activeModel.usb.vendorId.toString(16).padStart(4, '0')} · PID 0x${activeModel.usb.productId.toString(16).padStart(4, '0')} · 64B HID`
              }
              statusLabel={usbActive ? (connected ? 'USB HID' : 'USB') : 'STANDBY'}
              live={usbActive}
              appName={isLedger ? ledgerAppLabel(currentApp) : undefined}
              seedLabel={seed?.label}
              seedXfp={seed?.xfp}
              passphraseActive={sessionPassphraseApplied}
              faultBadge={faultCode !== null ? `SW ${faultShort}` : null}
            />

            <View style={styles.selectorBar}>
              <Text style={styles.groupLabel}>{t('pro.modeUsb')}</Text>
              <Pressable
                testID="usb-open-model-picker"
                accessibilityRole="button"
                onPress={() => setModelPickerOpen(true)}
                style={styles.allModelsBtn}
              >
                <Text style={styles.allModelsText}>{t('pro.switchModel')}</Text>
                <Ionicons name="chevron-down" size={14} color={colors.accent} />
              </Pressable>
            </View>

            <View style={styles.faultCard}>
              <Text style={styles.groupLabel}>
                {`USB HID · VID 0x${activeModel.usb.vendorId.toString(16).padStart(4, '0')} · PID 0x${activeModel.usb.productId.toString(16).padStart(4, '0')} · PAGE 0x${activeModel.usb.usagePage.toString(16).padStart(4, '0')}`}
              </Text>

              <Text style={styles.hint}>
                {Platform.OS === 'ios' ? t('pro.usbHintTunnelIos') : t('pro.usbHintTunnelAndroid')}
              </Text>

              {!usbActive && androidUsbAlert ? (
                <View style={styles.usbDevAlertCard} testID="usb-android-dev-warning">
                  <View style={styles.seedAlertTextWrap}>
                    <Text style={styles.seedAlertTitle}>{t(androidUsbAlert.titleKey)}</Text>
                    <Text style={styles.hint}>{t(androidUsbAlert.bodyKey)}</Text>
                  </View>
                  <Button
                    testID="usb-open-dev-settings"
                    label={t(androidUsbAlert.openSettingsKey)}
                    variant="secondary"
                    compact
                    onPress={() => {
                      void openUsbDeveloperSettings();
                    }}
                  />
                </View>
              ) : null}

              {seed?.backup === 'slip39' && activeModel.brand === 'ledger' ? (
                <Text style={styles.warnHint}>{t('device.slip39Ledger')}</Text>
              ) : null}

              {usbActive ? (
                <View style={styles.bezelActions}>
                  <Text style={styles.live}>
                    {connected
                      ? `${t('device.hostGatt')} · ${connectedLabel || usbEndpoint}`
                      : t('pro.usbListening', { endpoint: usbEndpoint })}
                  </Text>
                  <Text style={styles.hint}>{t('device.hostDerive')}</Text>
                  {isLedger ? (
                    <>
                      <Button
                        testID="usb-select-app"
                        label={
                          appPicked || currentApp !== 'dashboard'
                            ? t('device.appSelected', { app: ledgerAppLabel(currentApp) })
                            : t('device.selectApp')
                        }
                        variant="secondary"
                        onPress={() => setAppSheet(true)}
                      />
                      <SelectSheet
                        visible={appSheet}
                        title={t('device.openApp')}
                        selectedId={currentApp}
                        testIDPrefix="usb-app-"
                        options={pickerApps.map((app) => ({
                          id: app,
                          label: ledgerAppLabel(app),
                          chip: ledgerAppChip(app),
                        }))}
                        onSelect={(id) => {
                          setApp(id as LedgerApp);
                          setAppPicked(true);
                          setAppSheet(false);
                        }}
                        onClose={() => setAppSheet(false)}
                        cancelLabel={t('common.cancel')}
                        searchPlaceholder={t('common.search')}
                      />
                    </>
                  ) : null}
                  {renderPassphraseButton()}
                  <Button
                    testID="usb-stop"
                    label={t('pro.usbStop')}
                    variant="danger"
                    onPress={() => void stopSimulation()}
                  />
                </View>
              ) : (
                <View style={styles.bezelActions}>
                  <Button
                    testID="usb-start"
                    label={t('pro.usbStartTunnel')}
                    busy={busy}
                    disabled={!canStart || busy}
                    onPress={() => void onStartUsb()}
                  />
                  {renderPassphraseButton()}
                </View>
              )}

              {error || localError ? (
                <Text style={styles.error} testID="usb-error">
                  {localError ?? error}
                </Text>
              ) : null}
            </View>

            <View style={styles.faultCard}>
              <Text style={styles.groupLabel}>{t('pro.faultTitle')}</Text>
              <View style={styles.faultRow}>
                {FAULT_OPTIONS.map((opt) => {
                  const active = faultCode === opt.sw;
                  return (
                    <Pressable
                      key={`usb-${opt.key}`}
                      testID={`usb-fault-${opt.short}`}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      onPress={() => setFaultCode(opt.sw)}
                      style={[
                        styles.faultChip,
                        active && (opt.sw === null ? styles.faultChipOk : styles.faultChipDanger),
                      ]}
                    >
                      <Text
                        style={[
                          styles.faultChipLabel,
                          active && (opt.sw === null ? { color: colors.ok } : { color: colors.danger }),
                        ]}
                      >
                        {t(opt.key)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          </>
        ) : null}

        <View style={styles.group}>
          <View style={styles.qrToolbarCard}>
            <View style={styles.qrToolbarHead}>
              <View style={styles.seedAlertTextWrap}>
                <Text style={styles.groupLabel}>{t('device.qrGroup')}</Text>
                <Text style={styles.qrActiveSeed}>
                  {seed ? `${seed.label}${seed.xfp ? ` · XFP ${seed.xfp}` : ''}` : t('settings.none')}
                </Text>
              </View>
              {sessionPassphraseApplied ? <Text style={styles.ppPill}>+PP</Text> : null}
            </View>
            {transportTab === 'qr' ? renderPassphraseButton() : null}
            <Button
              testID="device-qr-scan"
              label={t('device.qrScan')}
              variant="primary"
              onPress={onOpenScan}
            />
            <Text style={styles.hint}>{t('device.qrScanHint')}</Text>
          </View>

          <View style={styles.qrGrid}>
            {QR_PROFILES.map((profile) => {
              const selected = qrSheet && qrProfile?.id === profile.id;
              return (
                <Pressable
                  key={profile.id}
                  testID={`device-qr-${profile.id}`}
                  accessibilityRole="button"
                  accessibilityLabel={t(`device.qrBrand.${profile.id}`)}
                  onPress={() => onOpenQr(profile)}
                  style={[styles.qrCard, selected && styles.qrCardSelected]}
                >
                  <Text style={styles.qrBrand}>{t(`device.qrBrand.${profile.id}`)}</Text>
                  <Text style={styles.qrMeta}>
                    {t(
                      profile.walletHint === 'metamask'
                        ? 'device.qrWalletsMetamask'
                        : 'device.qrWalletsRabby',
                    )}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          {localError ? (
            <Text style={styles.error} testID="device-qr-error">
              {localError}
            </Text>
          ) : null}
        </View>
      </Screen>

      <GroupedSelectSheet
        visible={modelPickerOpen}
        title={t('pro.switchModel')}
        selectedId={activeModel.id}
        groups={modelGroups}
        onSelect={(id) => {
          const found = ALL_MODELS.find((m) => m.id === id);
          if (found && isSimulatable(found)) {
            onSelect(found);
          }
          setModelPickerOpen(false);
        }}
        onClose={() => setModelPickerOpen(false)}
        cancelLabel={t('common.cancel')}
        searchPlaceholder={t('common.search')}
        testIDPrefix="picker-model-"
      />

      <Sheet
        visible={passSheet}
        title={t('device.passphrase')}
        onClose={closePassSheet}
        closeLabel={t('common.close')}
        closeIcon={<Ionicons name="close" size={22} color={colors.text} />}
        testID="device-passphrase-sheet"
        overlay={
          passPreparing ? <LoadingOverlay visible label={t('common.preparingWallet')} /> : null
        }
        footer={
          <Button
            testID="device-passphrase-apply"
            label={t('device.passphraseApply')}
            busy={passPreparing}
            disabled={passPreparing}
            onPress={() => void onApplyPassphrase()}
          />
        }
      >
        <Text style={styles.hint}>{t('device.passphraseHint')}</Text>
        {localError || error ? <Text style={styles.error}>{localError ?? error}</Text> : null}
        <TextInput
          {...secretInputProps}
          testID="device-passphrase-input"
          value={passDraft}
          onChangeText={setPassDraft}
          placeholder={t('device.passphrase')}
          placeholderTextColor={colors.muted}
          accessibilityLabel={t('device.passphrase')}
          secureTextEntry
          autoCapitalize="none"
          textContentType="oneTimeCode"
          style={styles.input}
        />
      </Sheet>

      {passSheet || (qrSheet && qr?.format === 'crypto-seed') ? <SecretScreenshotBoundary /> : null}

      <QrScanner
        visible={scanOpen && !pending}
        hint={t('device.qrScanHint')}
        progressLabel={
          scanProgress && scanProgress.expected > 0
            ? t('device.qrScanProgress', {
                received: scanProgress.received,
                expected: scanProgress.expected,
              })
            : undefined
        }
        busy={scanBusy}
        busyLabel={t('device.qrDecoding')}
        deniedLabel={t('device.qrCameraDenied')}
        allowLabel={t('device.qrAllowCamera')}
        closeLabel={t('common.close')}
        onClose={closeScan}
        onPart={onScanPart}
      />

      <Sheet
        visible={qrSheet}
        title={
          qr?.urKind === 'eth-signature' ||
          qr?.urKind === 'crypto-psbt' ||
          qr?.urKind === 'sol-signature' ||
          qr?.urKind === 'cosmos-signature' ||
          qr?.urKind === 'btc-signature' ||
          (qr?.urKind === 'bbqr' && !qrProfile)
            ? t('device.qrSignTitle')
            : qrProfile
              ? t(`device.qrBrand.${qrProfile.id}`)
              : t('device.qrTitle')
        }
        onClose={() => {
          setQrSheet(false);
          setFormatSheet(false);
          setFormatOpening(false);
          setQrRefreshing(false);
          setQr(null);
          setQrProfile(null);
        }}
        closeLabel={t('common.close')}
        closeIcon={<Ionicons name="close" size={22} color={colors.text} />}
        testID="device-qr-sheet"
        overlay={
          pending ? (
            <HostedSigningModal embedded />
          ) : showFormatPicker && qrProfile && formatSheet ? (
            <GroupedSelectSheet
              embedded
              visible={formatSheet}
              title={t('device.qrFormat')}
              selectedId={qrFormat}
              groups={formatGroups}
              onSelect={(id) => {
                if (!isQrFormatId(id) || !qrProfile) {
                  setFormatSheet(false);
                  return;
                }
                if (id === qrFormat) {
                  setFormatSheet(false);
                  return;
                }
                onRefreshQrFormat(qrProfile, id);
              }}
              onClose={() => setFormatSheet(false)}
              cancelLabel={t('common.cancel')}
              searchPlaceholder={t('common.search')}
              testIDPrefix="device-qr-format-"
            />
          ) : null
        }
      >
        <Text style={styles.hint}>{qrHint}</Text>
        {qr ? (
          <>
            <View style={styles.qrStage}>
              <View
                style={[
                  styles.qrMatrixWrap,
                  (qrRefreshing || formatOpening) && styles.qrMatrixDimmed,
                ]}
              >
                <QrMatrix
                  value={qr.ur}
                  parts={qr.parts}
                  paused={formatBusy}
                  sensitive={isSensitiveQr}
                />
              </View>
              {qrRefreshing || formatOpening ? (
                <View style={styles.qrRefreshOverlay} pointerEvents="none">
                  <ActivityIndicator color={colors.accent} />
                  <Text style={styles.qrRefreshLabel}>{t('device.qrPreparing')}</Text>
                </View>
              ) : null}
            </View>
            <Text
              style={styles.qrAddress}
              onPress={() => {
                void onCopy('address', qr.address);
              }}
            >
              {qr.address}
            </Text>
            {showFormatPicker && qrProfile ? (
              <Pressable
                testID="device-qr-path"
                accessibilityRole="button"
                accessibilityLabel={t('device.qrPathHint')}
                disabled={formatBusy}
                onPress={openFormatPicker}
                style={({ pressed }) => [
                  styles.pathRow,
                  pressed && !formatBusy && styles.pathRowPressed,
                  formatBusy && styles.rowDisabled,
                ]}
              >
                <View style={styles.pathCopy}>
                  <Text style={styles.pathValue}>{qr.path}</Text>
                  <Text style={styles.pathMeta}>{t('device.qrPathFollowsFormat')}</Text>
                </View>
                {formatBusy ? (
                  <ActivityIndicator color={colors.accent} />
                ) : (
                  <Ionicons name="chevron-forward" size={16} color={colors.muted} />
                )}
              </Pressable>
            ) : (
              <Text style={styles.hint}>{qr.path}</Text>
            )}
            {showFormatPicker && qrProfile ? (
              <Pressable
                testID="device-qr-format"
                accessibilityRole="button"
                accessibilityLabel={t('device.qrFormat')}
                disabled={formatBusy}
                onPress={openFormatPicker}
                style={({ pressed }) => [
                  styles.formatRow,
                  pressed && !formatBusy && styles.pathRowPressed,
                  formatBusy && styles.rowDisabled,
                ]}
              >
                <Text style={styles.formatLabel}>{t('device.qrFormat')}</Text>
                <View style={styles.formatValueWrap}>
                  <Text style={styles.formatValue}>{t(`device.qrFormatOption.${qrFormat}`)}</Text>
                  {formatBusy ? (
                    <ActivityIndicator color={colors.accent} />
                  ) : (
                    <Ionicons name="chevron-forward" size={16} color={colors.muted} />
                  )}
                </View>
              </Pressable>
            ) : null}
          </>
        ) : null}
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  loading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
  },
  skeleton: {
    height: 76,
    borderRadius: radius.md,
    borderWidth: hairline,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  seedAlertCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.md,
    padding: space.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.warn,
    backgroundColor: colors.warnDim,
  },
  usbDevAlertCard: {
    gap: space.sm,
    padding: space.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.warn,
    backgroundColor: colors.warnDim,
  },
  seedAlertTextWrap: {
    flex: 1,
    gap: 2,
  },
  seedAlertTitle: {
    color: colors.warn,
    fontFamily: fonts.sansSemi,
    fontSize: 14,
  },
  selectorBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
    flexWrap: 'wrap',
  },
  brandPills: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  brandPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.pill,
    borderWidth: hairline,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  brandDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  brandPillText: {
    color: colors.muted,
    fontFamily: fonts.monoMedium,
    fontSize: 11,
  },
  allModelsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.sm,
    borderWidth: hairline,
    borderColor: colors.borderStrong,
    backgroundColor: colors.accentDim,
  },
  allModelsText: {
    color: colors.accent,
    fontFamily: fonts.monoMedium,
    fontSize: 11,
  },
  modelStrip: {
    gap: 8,
    paddingVertical: 2,
  },
  modelChip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.sm,
    borderWidth: hairline,
    borderColor: colors.border,
    backgroundColor: colors.card,
    gap: 2,
  },
  modelChipOn: {
    borderColor: colors.borderStrong,
    backgroundColor: colors.surfaceInteractive,
  },
  modelChipOff: {
    opacity: 0.4,
  },
  modelChipName: {
    color: colors.text,
    fontFamily: fonts.sansSemi,
    fontSize: 13,
  },
  modelChipNameOn: {
    color: colors.accent,
  },
  modelChipProto: {
    color: colors.muted,
    fontFamily: fonts.mono,
    fontSize: 10,
  },
  group: {
    gap: space.sm,
  },
  groupLabel: {
    color: colors.muted,
    fontFamily: fonts.monoMedium,
    fontSize: 10,
    letterSpacing: 1.4,
    textTransform: 'uppercase',
  },
  bezelActions: {
    marginTop: space.sm,
    gap: space.sm,
  },
  live: {
    color: colors.ok,
    fontFamily: fonts.monoMedium,
    fontSize: 12,
  },
  hint: {
    color: colors.muted,
    fontFamily: fonts.sans,
    fontSize: 13,
    lineHeight: 19,
  },
  warnHint: {
    color: colors.warn,
    fontFamily: fonts.sansMedium,
    fontSize: 13,
    lineHeight: 19,
  },
  error: {
    color: colors.danger,
    fontFamily: fonts.sans,
    fontSize: 13,
  },
  faultCard: {
    backgroundColor: colors.card,
    borderWidth: hairline,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: space.md,
    gap: space.sm,
  },
  faultRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  faultChip: {
    borderWidth: hairline,
    borderColor: colors.border,
    backgroundColor: colors.bg,
    borderRadius: radius.sm,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  faultChipOk: {
    borderColor: colors.ok,
    backgroundColor: colors.okDim,
  },
  faultChipDanger: {
    borderColor: colors.danger,
    backgroundColor: colors.dangerDim,
  },
  faultChipLabel: {
    color: colors.muted,
    fontFamily: fonts.monoMedium,
    fontSize: 11,
  },
  qrToolbarCard: {
    backgroundColor: colors.card,
    borderWidth: hairline,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: space.md,
    gap: space.sm,
  },
  qrToolbarHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  qrActiveSeed: {
    color: colors.text,
    fontFamily: fonts.sansSemi,
    fontSize: 15,
  },
  ppPill: {
    color: colors.warn,
    fontFamily: fonts.monoBold,
    fontSize: 11,
    backgroundColor: colors.warnDim,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: radius.pill,
    overflow: 'hidden',
  },
  qrGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.sm,
  },
  qrCard: {
    width: '48%',
    flexGrow: 1,
    minWidth: 140,
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderWidth: hairline,
    borderRadius: radius.md,
    padding: space.md,
    gap: 4,
  },
  qrCardSelected: {
    borderColor: colors.borderStrong,
    backgroundColor: colors.bgElevated,
  },
  qrBrand: {
    color: colors.text,
    fontFamily: fonts.sansSemi,
    fontSize: 15,
  },
  qrMeta: {
    color: colors.muted,
    fontFamily: fonts.mono,
    fontSize: 11,
  },
  qrStage: {
    position: 'relative',
    alignItems: 'center',
    justifyContent: 'center',
  },
  qrMatrixWrap: {
    opacity: 1,
  },
  qrMatrixDimmed: {
    opacity: 0.2,
  },
  qrRefreshOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
  },
  qrRefreshLabel: {
    color: colors.text,
    fontFamily: fonts.monoMedium,
    fontSize: 12,
  },
  qrAddress: {
    color: colors.accent,
    fontFamily: fonts.mono,
    fontSize: 12,
    textAlign: 'center',
  },
  input: {
    borderWidth: hairline,
    borderColor: colors.borderStrong,
    backgroundColor: colors.bg,
    borderRadius: radius.sm,
    color: colors.text,
    fontFamily: fonts.mono,
    paddingHorizontal: space.md,
    minHeight: 44,
  },
  pathRow: {
    minHeight: 50,
    borderRadius: radius.sm,
    borderWidth: hairline,
    borderColor: colors.border,
    backgroundColor: colors.card,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
  },
  pathRowPressed: {
    opacity: 0.8,
  },
  rowDisabled: {
    opacity: 0.45,
  },
  pathCopy: {
    flex: 1,
    gap: 2,
  },
  pathValue: {
    color: colors.text,
    fontFamily: fonts.mono,
    fontSize: 12,
  },
  pathMeta: {
    color: colors.muted,
    fontFamily: fonts.sans,
    fontSize: 11,
  },
  formatRow: {
    minHeight: 46,
    borderRadius: radius.sm,
    borderWidth: hairline,
    borderColor: colors.border,
    backgroundColor: colors.card,
    paddingHorizontal: space.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
  },
  formatLabel: {
    color: colors.muted,
    fontFamily: fonts.monoMedium,
    fontSize: 11,
    textTransform: 'uppercase',
    letterSpacing: 1,
  },
  formatValueWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  formatValue: {
    color: colors.accent,
    fontFamily: fonts.sansSemi,
    fontSize: 14,
  },
});
