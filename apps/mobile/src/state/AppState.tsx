import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AppState as RNAppState, Keyboard, View, type AppStateStatus } from 'react-native';
import * as Crypto from 'expo-crypto';
import { setUserActivityReporter, userActivityViewProps } from '@cws/ui';
import type {
  ConfirmationPort,
  DeviceModel,
  LedgerApp,
  LedgerInstalledApp,
  LogChannel,
  ProtocolHandler,
  SeedSlot,
  SigningRequest,
} from '@cws/contracts';
import {
  formatBleIdentityToken,
  keepVersionPicks,
  ledgerCatalog,
  ledgerCatalogBase,
  ledgerVersionPicks,
  nextVersionPicks,
  sameVersionPicks,
} from '@cws/contracts';
import type { EthAirgapQr, QrFormatId, QrProfile, QrUrKind } from '@cws/protocol-qr';
import {
  QrAirgapSession,
  createHandler,
  createUsbDeviceSession,
  exportQrAccountWithPolicy,
  fetchManagerCatalog,
  getModel,
  isSimulatable,
  toBip32Seed,
  type QrScanStatus,
  type UsbDeviceSession,
} from '@cws/sdk';
import { appendLogEntry, clearLogEntries } from './logStore';
import { bleSignHostGate, centralHasLinkKey } from '../ble/bleSignGate';
import { startAdvertising } from '../ble/peripheral';
import type { PeripheralHandle } from '../ble/types';
import {
  probeUsbCapabilities,
  startUsbEmulation,
  type UsbCapabilities,
  type UsbPeripheralHandle,
} from '../usb/usbPeripheral';
import { BleHostSheet } from '../signing/BleHostSheet';
import {
  PUBLIC_READ_BATCH,
  PUBLIC_READ_BATCH_MS,
  PublicReadBatch,
  publicReadScopeOf,
} from '../signing/publicReadBatch';
import { clearDisclaimerAcceptance, loadDisclaimerAccepted, saveDisclaimerAcceptance } from '../disclaimer/store';
import { I18nProvider, translate } from '../i18n';
import { describeBlePayload, redactLogHex } from '../lab/apduNote';
import { expoRng } from '../lab/polyfillCrypto';
import { ensureNearAccount } from '../near/service';
import { isDevBuild } from '../passkeys/devFlag';
import { reauthBeforeReveal } from '../passkeys/secretReauth';
import { needsSignReauth } from '../passkeys/signGate';
import { setFaceIdEnabled, unlock as requestUnlock } from '../passkeys';
import { SecretSession } from '../seeds/secretSession';
import { createIdleLockSession, minutesToIdleMs } from './idleLock';
import { WalletPrepTimeoutError, runWalletPrep, yieldOverlayPaint } from './walletPrep';
import {
  hasVaultPin,
  isVaultPinUnlocked,
  listSlots,
  loadEntropy,
  lockVaultMemory,
  migrateLegacyVaultSlots,
  setVaultAuthPrompt,
  unlockVaultPin,
  updateSlotMeta,
  wipeAllSlots,
} from '../seeds/vault';
import {
  DEFAULT_SETTINGS,
  clearCatalogOverlay,
  clearVersionPicks,
  detectLanguage,
  loadActiveSlotId,
  loadCatalogOverlay,
  loadSettings,
  loadVersionPicks,
  normalizeSettings,
  resolveDefaultSlot,
  saveActiveSlotId,
  saveCatalogOverlay,
  saveSettings,
  saveVersionPicks,
  type AppSettings,
} from '../settings/store';

type PendingConfirm = {
  request: SigningRequest;
  resolve: (ok: boolean) => void;
};

export type { QrScanStatus };

type AppStateValue = {
  unlockedUntil: number | null;
  model: DeviceModel | null;
  seed: SeedSlot | null;
  advertising: boolean;
  usbActive: boolean;
  usbEndpoint: string;
  usbCapabilities: UsbCapabilities | null;
  connected: boolean;
  connectedLabel: string;
  currentApp: LedgerApp;
  pending: SigningRequest | null;
  pairingCode: string | null;
  sessionPassphraseApplied: boolean;
  passphraseFingerprint: string | null;
  faultCode: number | null;
  setFaultCode: (sw: number | null) => void;
  cancelPairing: () => void;
  error: string | null;
  toast: string | null;
  settings: AppSettings;
  catalog: readonly LedgerInstalledApp[];
  catalogModelId: string | null;
  unlock: () => Promise<boolean>;
  vaultPinPending: boolean;
  unlockWithVaultPin: (pin: string) => Promise<boolean>;
  lock: () => void;
  selectModel: (model: DeviceModel) => void;
  selectSeed: (slot: SeedSlot | null) => void;
  startSimulation: () => Promise<void>;
  startUsbSimulation: () => Promise<void>;
  stopSimulation: () => Promise<void>;
  setApp: (app: LedgerApp) => void;
  applySessionPassphrase: (value: string, options?: { signal?: AbortSignal }) => Promise<boolean>;
  clearSessionPassphrase: () => void;
  resolveSigning: (ok: boolean) => void;
  /** True while a screen modal is already up and hosts the signing sheet itself. */
  signingHosted: boolean;
  setSigningHosted: (hosted: boolean) => void;
  clearLogs: () => void;
  appendAppLog: (channel: LogChannel, note: string, hex?: string) => void;
  patchSettings: (patch: Partial<AppSettings>) => Promise<void>;
  updateLedgerCatalog: () => Promise<number>;
  selectLedgerAppVersion: (id: string, version: string) => Promise<void>;
  refreshNear: (slot: SeedSlot) => Promise<SeedSlot>;
  exportQrAccount: (profile: QrProfile, format?: QrFormatId | QrUrKind) => Promise<EthAirgapQr>;
  scanQrSign: (part: string) => Promise<QrScanStatus>;
  resetQrScan: () => void;
  showToast: (message: string) => void;
  loading: string | null;
  hydrated: boolean;
  disclaimerAccepted: boolean;
  acceptDisclaimer: () => Promise<void>;
  clearAllData: () => Promise<void>;
  runWithLoading: <T>(label: string, work: (signal: AbortSignal) => Promise<T>) => Promise<T>;
};

const AppStateContext = createContext<AppStateValue | null>(null);

export function AppStateProvider({ children }: { children: ReactNode }) {
  const [unlockedUntil, setUnlockedUntil] = useState<number | null>(null);
  const [vaultPinPending, setVaultPinPending] = useState(false);
  const [model, setModel] = useState<DeviceModel | null>(() => getModel('nano-x') ?? null);
  const [seed, setSeed] = useState<SeedSlot | null>(null);
  const [advertising, setAdvertising] = useState(false);
  const [usbActive, setUsbActive] = useState(false);
  const [usbEndpoint, setUsbEndpoint] = useState('');
  const [usbCapabilities, setUsbCapabilities] = useState<UsbCapabilities | null>(null);
  const [connected, setConnected] = useState(false);
  const [connectedLabel, setConnectedLabel] = useState('');
  const [currentApp, setCurrentApp] = useState<LedgerApp>('dashboard');
  const [pending, setPending] = useState<SigningRequest | null>(null);
  const [bleHostCentral, setBleHostCentral] = useState<string | null>(null);
  const [signingHosted, setSigningHosted] = useState(false);
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [sessionPassphraseApplied, setSessionPassphraseApplied] = useState(false);
  const [passphraseFingerprint, setPassphraseFingerprint] = useState<string | null>(null);
  const [faultCode, setFaultCodeState] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [catalog, setCatalog] = useState<readonly LedgerInstalledApp[]>(() => [...ledgerCatalog()]);
  const [catalogModelId, setCatalogModelId] = useState<string | null>(null);
  const [loading, setLoading] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [disclaimerAccepted, setDisclaimerAccepted] = useState(false);

  const peripheralRef = useRef<PeripheralHandle | null>(null);
  const handlerRef = useRef<ProtocolHandler | null>(null);
  const usbHandleRef = useRef<UsbPeripheralHandle | null>(null);
  const usbSessionRef = useRef<UsbDeviceSession | null>(null);
  const usbActiveRef = useRef(false);
  const currentAppRef = useRef<LedgerApp>('dashboard');
  const connectedRef = useRef(false);
  const entropyRef = useRef<Uint8Array | null>(null);
  const faultCodeRef = useRef<number | null>(null);
  const spawnHandlerRef = useRef<() => ProtocolHandler>(() => {
    throw new Error('handler factory not ready');
  });
  const pendingRef = useRef<PendingConfirm | null>(null);
  const confirmQueueRef = useRef<Promise<void>>(Promise.resolve());
  const publicReadBatchRef = useRef(new PublicReadBatch());
  const bleHostResolveRef = useRef<((ok: boolean) => void) | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const osAuthActiveRef = useRef(false);
  const secretSession = useRef(new SecretSession());
  const qrSession = useRef(new QrAirgapSession());
  const logSeq = useRef(0);
  const settingsRef = useRef(settings);
  const seedRef = useRef(seed);
  const lockRef = useRef<() => void>(() => {});
  const idleRef = useRef<ReturnType<typeof createIdleLockSession> | null>(null);
  idleRef.current ??= createIdleLockSession(() => {
    lockRef.current();
  });
  settingsRef.current = settings;
  seedRef.current = seed;

  const appendLog = useCallback(
    (direction: 'in' | 'out', hex: string, note?: string, channel?: LogChannel) => {
      const decoded = describeBlePayload(hex, direction);
      const entryNote = note && note !== 'GATT write' && note !== 'GATT notify' ? note : decoded.note;
      const entryChannel = channel ?? decoded.channel;
      const storedHex = redactLogHex(hex, entryNote);
      if (isDevBuild()) {
        console.log(`[cws-${entryChannel}] ${direction} ${entryNote} ${storedHex}`.trim());
      }
      appendLogEntry(
        {
          id: `log-${logSeq.current++}`,
          at: Date.now(),
          direction,
          hex: storedHex,
          note: entryNote,
          channel: entryChannel,
        },
        settingsRef.current.logCap || 1000,
      );
    },
    [],
  );

  const appendAppLog = useCallback((channel: LogChannel, note: string, hex = '') => {
    appendLog('out', hex, note, channel);
  }, [appendLog]);

  const showToast = useCallback((message: string) => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    setToast(message);
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, 2200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const setFaultCode = useCallback((sw: number | null) => {
    faultCodeRef.current = sw;
    setFaultCodeState(sw);
    handlerRef.current?.setFaultCode?.(sw);
    usbSessionRef.current?.setFaultCode(sw);
    if (sw !== null) {
      appendAppLog('apdu', `fault inject 0x${sw.toString(16).padStart(4, '0')}`);
    } else {
      appendAppLog('apdu', 'fault inject cleared');
    }
  }, [appendAppLog]);

  const runWithLoading = useCallback(async <T,>(label: string, work: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    const result = await runWalletPrep({
      show: () => setLoading(label),
      hide: () => setLoading(null),
      work,
    });
    if (result.status === 'timeout') {
      setError(translate(settingsRef.current.language, 'common.preparingWalletTimeout'));
      throw new WalletPrepTimeoutError();
    }
    return result.value;
  }, []);

  const clearLogs = useCallback(() => {
    clearLogEntries();
  }, []);

  const acceptDisclaimer = useCallback(async () => {
    await saveDisclaimerAcceptance();
    setDisclaimerAccepted(true);
  }, []);

  const patchSettings = useCallback(async (patch: Partial<AppSettings>) => {
    const next = normalizeSettings({ ...settingsRef.current, ...patch }, settingsRef.current.language);
    settingsRef.current = next;
    setSettings(next);
    setFaceIdEnabled(next.faceIdEnabled);
    setVaultAuthPrompt(translate(next.language, 'vault.authPrompt'));
    if (patch.autoLockMinutes != null && idleRef.current?.isArmed()) {
      const deadline = idleRef.current.setIdleMs(minutesToIdleMs(next.autoLockMinutes));
      setUnlockedUntil(deadline);
    }
    await saveSettings(next);
  }, []);

  const selectSeed = useCallback((slot: SeedSlot | null) => {
    if (seedRef.current?.id !== slot?.id) {
      secretSession.current.wipe();
      setSessionPassphraseApplied(false);
      setPassphraseFingerprint(null);
    }
    setSeed(slot);
    seedRef.current = slot;
    void saveActiveSlotId(slot?.id ?? null);
  }, []);

  const confirmation = useMemo<ConfirmationPort>(
    () => ({
      confirm(request) {
        const run = async (): Promise<boolean> => {
          if (
            request.kind === 'address' &&
            publicReadBatchRef.current.take(publicReadScopeOf(request.brand, request.path))
          ) {
            return true;
          }
          if (!usbActiveRef.current && bleSignHostGate.needsConfirm(request.kind, false)) {
            const centralId = bleSignHostGate.currentCentral();
            const linked = await centralHasLinkKey(centralId, async (id) => {
              const ble = await import('munim-bluetooth');
              return ble.getBondState(id);
            });
            if (linked) {
              bleSignHostGate.allowCurrent();
            } else if (bleSignHostGate.needsConfirm(request.kind, false)) {
              const allowed = await new Promise<boolean>((allowResolve) => {
                bleHostResolveRef.current = allowResolve;
                setBleHostCentral(centralId ?? '');
              });
              if (!allowed) {
                appendLog('out', '', `ble host reject ${request.kind}`, 'sign');
                return false;
              }
              bleSignHostGate.allowCurrent();
            }
          }
          const shown =
            request.kind === 'address'
              ? {
                  ...request,
                  message: `${request.message}\n${translate(settingsRef.current.language, 'signing.publicBatch', {
                    extra: PUBLIC_READ_BATCH - 1,
                    seconds: PUBLIC_READ_BATCH_MS / 1000,
                  })}`,
                }
              : request;
          return new Promise<boolean>((resolve) => {
            pendingRef.current = { request: shown, resolve };
            setPending(shown);
            appendLog('out', '', `${request.kind} ${request.title}`, request.kind === 'open-app' ? 'app' : 'sign');
          });
        };

        const resultPromise = confirmQueueRef.current.then(run, run);
        confirmQueueRef.current = resultPromise.then(
          () => undefined,
          () => undefined,
        );
        return resultPromise.catch(() => false);
      },
      async getPassphrase() {
        return undefined;
      },
      async getSeed() {
        return secretSession.current.copySeed();
      },
      async getIcarusRoot() {
        return secretSession.current.copyIcarusRoot();
      },
      onPairingCode(code) {
        setPairingCode(code);
        if (code) {
          appendLog('out', '', 'pairing code displayed', 'pair');
        }
      },
    }),
    [appendLog],
  );

  useEffect(() => {
    void (async () => {
      try {
        let loaded = await loadSettings();
        if (!/^\d{4}$/.test(loaded.bleIdentityToken)) {
          const raw = await Crypto.getRandomBytesAsync(2);
          loaded = { ...loaded, bleIdentityToken: formatBleIdentityToken(raw) };
          await saveSettings(loaded);
        }
        settingsRef.current = loaded;
        setSettings(loaded);
        setFaceIdEnabled(loaded.faceIdEnabled);
        setVaultAuthPrompt(translate(loaded.language, 'vault.authPrompt'));
        const storedCatalog = await loadCatalogOverlay();
        await loadVersionPicks();
        setCatalogModelId(storedCatalog?.modelId ?? null);
        setCatalog([...ledgerCatalog()]);
        const slots = await listSlots();
        const activeId = await loadActiveSlotId();
        const resolved = resolveDefaultSlot(slots, activeId);
        if (resolved) {
          setSeed(resolved);
          seedRef.current = resolved;
        }
        setDisclaimerAccepted(await loadDisclaimerAccepted());
        try {
          setUsbCapabilities(await probeUsbCapabilities());
        } catch {
          // Non-fatal capability probe
        }
      } finally {
        setHydrated(true);
      }
    })();
  }, []);

  const unlock = useCallback(async () => {
    osAuthActiveRef.current = true;
    try {
      const ok = await requestUnlock(translate(settingsRef.current.language, 'unlock.prompt'));
      if (ok) {
        if ((await hasVaultPin()) && !isVaultPinUnlocked()) {
          setVaultPinPending(true);
          setError(null);
          return false;
        }
        setVaultPinPending(false);
        const deadline = idleRef.current?.start(minutesToIdleMs(settingsRef.current.autoLockMinutes)) ?? null;
        setUnlockedUntil(deadline);
        setError(null);
        void migrateLegacyVaultSlots({ silentOnly: true }).catch(() => undefined);
      }
      return ok;
    } catch (err) {
      setError(translate(settingsRef.current.language, err instanceof Error ? err.message : 'unlock.failed'));
      return false;
    } finally {
      osAuthActiveRef.current = false;
    }
  }, []);

  const unlockWithVaultPin = useCallback(async (pin: string) => {
    try {
      const ok = await unlockVaultPin(pin.trim());
      if (!ok) {
        setError(translate(settingsRef.current.language, 'errors.vaultPinInvalid'));
        return false;
      }
      setVaultPinPending(false);
      const deadline = idleRef.current?.start(minutesToIdleMs(settingsRef.current.autoLockMinutes)) ?? null;
      setUnlockedUntil(deadline);
      setError(null);
      void migrateLegacyVaultSlots({ silentOnly: true }).catch(() => undefined);
      return true;
    } catch (err) {
      setError(translate(settingsRef.current.language, err instanceof Error ? err.message : 'errors.vaultPinInvalid'));
      return false;
    }
  }, []);

  const stopSimulation = useCallback(async () => {
    await peripheralRef.current?.stop();
    peripheralRef.current = null;
    await usbHandleRef.current?.stop();
    usbHandleRef.current = null;
    usbSessionRef.current?.wipe();
    usbSessionRef.current = null;
    usbActiveRef.current = false;
    handlerRef.current?.wipe?.();
    handlerRef.current = null;
    entropyRef.current?.fill(0);
    entropyRef.current = null;
    connectedRef.current = false;
    currentAppRef.current = 'dashboard';
    setCurrentApp('dashboard');
    setAdvertising(false);
    setUsbActive(false);
    setUsbEndpoint('');
    setConnected(false);
    setConnectedLabel('');
    if (bleHostResolveRef.current) {
      bleHostResolveRef.current(false);
      bleHostResolveRef.current = null;
      setBleHostCentral(null);
    }
    bleSignHostGate.reset();
    if (pendingRef.current) {
      pendingRef.current.resolve(false);
      pendingRef.current = null;
    }
    setPending(null);
    secretSession.current.wipe();
    setSessionPassphraseApplied(false);
    setPassphraseFingerprint(null);
    setPairingCode(null);
    appendAppLog('ble', 'advertise stop');
  }, [appendAppLog]);

  const cancelPairing = useCallback(() => {
    setPairingCode(null);
    handlerRef.current?.resetLink?.();
    void stopSimulation();
  }, [stopSimulation]);

  const lock = useCallback(() => {
    idleRef.current?.stop();
    void stopSimulation();
    lockVaultMemory();
    publicReadBatchRef.current.reset();
    setVaultPinPending(false);
    setError(null);
    setUnlockedUntil(null);
  }, [stopSimulation]);
  lockRef.current = lock;

  useEffect(() => {
    const onActivity = () => {
      const deadline = idleRef.current?.noteActivity() ?? null;
      if (deadline != null) {
        setUnlockedUntil(deadline);
      }
    };
    setUserActivityReporter(onActivity);
    const keyboard = Keyboard.addListener('keyboardDidShow', onActivity);
    const appStateSub = RNAppState.addEventListener('change', (nextState: AppStateStatus) => {
      if (nextState === 'active') {
        idleRef.current?.checkExpired();
      } else if (
        nextState === 'background' &&
        settingsRef.current.lockOnBackground &&
        !osAuthActiveRef.current &&
        idleRef.current?.isArmed()
      ) {
        lockRef.current();
      }
    });
    return () => {
      setUserActivityReporter(null);
      keyboard.remove();
      appStateSub.remove();
    };
  }, []);

  const refreshNear = useCallback(
    async (slot: SeedSlot) => {
      appendAppLog('near', 'near: derive');
      let entropy: Uint8Array | null = null;
      let seedBytes: Uint8Array | null = null;
      try {
        entropy = await loadEntropy(slot.id);
        seedBytes =
          (seedRef.current?.id === slot.id ? secretSession.current.copySeed() : undefined) ??
          toBip32Seed(entropy, slot.backup ?? 'bip39', '', slot.wordlist ?? 'en');
        const status = ensureNearAccount(seedBytes, slot);
        const updated = await updateSlotMeta({
          ...slot,
          nearAccountId: status.accountId,
          nearPublicKey: status.publicKey,
          nearPath: slot.nearPath ?? slot.paths?.near,
        });
        if (seedRef.current?.id === updated.id) {
          setSeed(updated);
          seedRef.current = updated;
        }
        appendAppLog('near', 'near: derived');
        return updated;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'NEAR failed';
        appendAppLog('error', `near: ${message}`);
        throw err;
      } finally {
        entropy?.fill(0);
        seedBytes?.fill(0);
      }
    },
    [appendAppLog],
  );

  const clearAllData = useCallback(async () => {
    await stopSimulation();
    await wipeAllSlots();
    await saveActiveSlotId(null);
    await clearCatalogOverlay();
    await clearVersionPicks();
    await clearDisclaimerAcceptance();
    const next = {
      ...DEFAULT_SETTINGS,
      language: detectLanguage(),
      bleIdentityToken: settingsRef.current.bleIdentityToken,
      blePeripheralId: settingsRef.current.blePeripheralId,
    };
    settingsRef.current = next;
    setSettings(next);
    setFaceIdEnabled(next.faceIdEnabled);
    setVaultAuthPrompt(translate(next.language, 'vault.authPrompt'));
    await saveSettings(next);
    setSeed(null);
    seedRef.current = null;
    setCatalogModelId(null);
    setCatalog([...ledgerCatalog()]);
    clearLogEntries();
    setDisclaimerAccepted(false);
    setVaultPinPending(false);
    setError(null);
    idleRef.current?.stop();
    setUnlockedUntil(null);
    currentAppRef.current = 'dashboard';
    setCurrentApp('dashboard');
  }, [stopSimulation]);

  const updateLedgerCatalog = useCallback(async () => {
    const modelId = model?.brand === 'ledger' ? model.id : 'nano-x';
    appendAppLog('manager', 'manager: fetch');
    const fresh = await fetchManagerCatalog(modelId);
    const picks = keepVersionPicks(ledgerVersionPicks(), fresh, modelId);
    await saveCatalogOverlay(fresh, modelId);
    await saveVersionPicks(picks);
    setCatalogModelId(modelId);
    setCatalog([...ledgerCatalog()]);
    await patchSettings({ catalogUpdatedAt: Date.now() });
    appendAppLog('manager', `manager: updated ${fresh.length} apps`);
    return fresh.length;
  }, [appendAppLog, model, patchSettings]);

  const selectLedgerAppVersion = useCallback(
    async (id: string, version: string) => {
      const modelId = model?.brand === 'ledger' ? model.id : 'nano-x';
      const next = nextVersionPicks(ledgerVersionPicks(), ledgerCatalogBase(), id, version, modelId, catalogModelId);
      if (!next || sameVersionPicks(ledgerVersionPicks(), next)) {
        return;
      }
      await saveVersionPicks(next);
      setCatalog([...ledgerCatalog()]);
    },
    [catalogModelId, model],
  );

  const spawnHandler = useCallback(() => {
    const currentModel = model;
    const active = seedRef.current;
    const entropy = entropyRef.current;
    if (!currentModel || !active || !entropy) {
      throw new Error('handler spawn missing session');
    }
    const handler = createHandler({
      model: currentModel,
      confirmation,
      slotId: active.id,
      entropy,
      backup: active.backup ?? 'bip39',
      confirmSilentPublic: true,
      onAppChange: (app) => {
        currentAppRef.current = app;
        setCurrentApp(app);
        appendAppLog('app', `OPEN_APP ${app}`);
      },
      rng: expoRng,
      onTrace: (note) => appendAppLog('pair', note),
    });
    const seedBytes = secretSession.current.copySeed();
    if (seedBytes) {
      handler.replaceSeed?.(seedBytes, secretSession.current.copyIcarusRoot());
      seedBytes.fill(0);
    }
    if (faultCodeRef.current !== null) {
      handler.setFaultCode?.(faultCodeRef.current);
    }
    return handler;
  }, [appendAppLog, confirmation, model]);
  spawnHandlerRef.current = spawnHandler;

  const startSimulation = useCallback(async () => {
    if (!model || !isSimulatable(model)) {
      throw new Error('errors.advertiseUnsupported');
    }
    let active = seedRef.current;
    if (!active) {
      const slots = await listSlots();
      active = resolveDefaultSlot(slots, await loadActiveSlotId());
      if (active) {
        selectSeed(active);
      }
    }
    if (!active) {
      throw new Error('errors.selectSeed');
    }
    setError(null);
    await peripheralRef.current?.stop();
    peripheralRef.current = null;
    await usbHandleRef.current?.stop();
    usbHandleRef.current = null;
    usbSessionRef.current?.wipe();
    usbSessionRef.current = null;
    usbActiveRef.current = false;
    setUsbActive(false);
    setUsbEndpoint('');
    handlerRef.current?.wipe?.();
    handlerRef.current = null;
    entropyRef.current?.fill(0);
    entropyRef.current = null;
    secretSession.current.wipe();
    setSessionPassphraseApplied(false);
    setPassphraseFingerprint(null);
    try {
      const entropy = await loadEntropy(active.id);
      entropyRef.current = entropy;
      secretSession.current.load(entropy, active.backup ?? 'bip39', active.wordlist ?? 'en');
      setLoading(translate(settingsRef.current.language, 'device.starting'));
      await yieldOverlayPaint();
      handlerRef.current = spawnHandlerRef.current();
      currentAppRef.current = 'dashboard';
      setCurrentApp('dashboard');
      appendAppLog('app', 'handler ready (dashboard; HOT probes)');
      appendAppLog('ble', 'advertise start');
      const handle = await startAdvertising(model, () => handlerRef.current!, {
        onConnected: (id) => {
          if (!connectedRef.current) {
            handlerRef.current?.wipe?.();
            handlerRef.current = spawnHandlerRef.current();
            currentAppRef.current = 'dashboard';
            setCurrentApp('dashboard');
            appendAppLog('app', 'handler ready (dashboard; HOT probes)');
          }
          connectedRef.current = true;
          setConnected(true);
          setConnectedLabel(id);
          appendAppLog('ble', `host ${id}`);
        },
        onDisconnected: () => {
          connectedRef.current = false;
          handlerRef.current?.resetLink?.();
          bleSignHostGate.reset();
          publicReadBatchRef.current.reset();
          if (bleHostResolveRef.current) {
            bleHostResolveRef.current(false);
            bleHostResolveRef.current = null;
            setBleHostCentral(null);
          }
          if (pendingRef.current) {
            pendingRef.current.resolve(false);
            pendingRef.current = null;
            setPending(null);
          }
          setPairingCode(null);
          setConnected(false);
          setConnectedLabel('');
          appendAppLog('ble', 'host disconnected');
        },
        onLog: appendLog,
        onError: (message) => {
          setError(message);
          setAdvertising(false);
          appendAppLog('error', message);
        },
        onPeripheralId: (id) => {
          if (settingsRef.current.blePeripheralId === id) {
            return;
          }
          appendAppLog('ble', `peripheral ${id}`);
          void patchSettings({ blePeripheralId: id });
        },
      }, {
        nameSuffix: settingsRef.current.bleNameSuffix,
        identityToken: settingsRef.current.bleIdentityToken,
      });
      peripheralRef.current = handle;
      setAdvertising(true);
      setCurrentApp(handlerRef.current?.getApp?.() ?? currentAppRef.current);
    } catch (err) {
      secretSession.current.wipe();
      handlerRef.current?.wipe?.();
      handlerRef.current = null;
      entropyRef.current?.fill(0);
      entropyRef.current = null;
      const message = err instanceof Error ? err.message : 'errors.advertiseFailed';
      const shown = translate(settingsRef.current.language, message);
      setError(shown);
      appendAppLog('error', shown);
    }
  }, [appendAppLog, appendLog, confirmation, model, patchSettings, selectSeed]);

  const startUsbSimulation = useCallback(
    async () => {
      if (!model || !isSimulatable(model)) {
        throw new Error('errors.advertiseUnsupported');
      }
      let active = seedRef.current;
      if (!active) {
        const slots = await listSlots();
        active = resolveDefaultSlot(slots, await loadActiveSlotId());
        if (active) {
          selectSeed(active);
        }
      }
      if (!active) {
        throw new Error('errors.selectSeed');
      }
      setError(null);
      await peripheralRef.current?.stop();
      peripheralRef.current = null;
      setAdvertising(false);
      await usbHandleRef.current?.stop();
      usbHandleRef.current = null;
      usbSessionRef.current?.wipe();
      usbSessionRef.current = null;
      usbActiveRef.current = false;
      handlerRef.current?.wipe?.();
      handlerRef.current = null;
      entropyRef.current?.fill(0);
      entropyRef.current = null;
      secretSession.current.wipe();
      setSessionPassphraseApplied(false);
      setPassphraseFingerprint(null);

      try {
        const entropy = await loadEntropy(active.id);
        entropyRef.current = entropy;
        secretSession.current.load(entropy, active.backup ?? 'bip39', active.wordlist ?? 'en');
        setLoading(translate(settingsRef.current.language, 'common.preparingWallet'));
        await yieldOverlayPaint();
        const spawnUsbSession = () => {
          const currentEntropy = entropyRef.current;
          const currentSlot = seedRef.current;
          if (!currentEntropy || !currentSlot) {
            throw new Error('USB session missing entropy');
          }
          const usbSession = createUsbDeviceSession({
            model,
            confirmation,
            slotId: currentSlot.id,
            entropy: currentEntropy,
            backup: currentSlot.backup ?? 'bip39',
            confirmSilentPublic: true,
            onAppChange: (app) => {
              currentAppRef.current = app;
              setCurrentApp(app);
              appendAppLog('app', `USB OPEN_APP ${app}`);
            },
            rng: expoRng,
            onTrace: (note) => appendAppLog('pair', note),
          });
          const seedBytes = secretSession.current.copySeed();
          if (seedBytes) {
            usbSession.replaceSeed(seedBytes, secretSession.current.copyIcarusRoot());
            seedBytes.fill(0);
          }
          if (faultCodeRef.current !== null) {
            usbSession.setFaultCode(faultCodeRef.current);
          }
          usbSessionRef.current = usbSession;
          return usbSession;
        };

        currentAppRef.current = 'dashboard';
        setCurrentApp('dashboard');
        usbActiveRef.current = true;
        const handle = await startUsbEmulation(
          model,
          spawnUsbSession,
          {
            onConnected: (label) => {
              connectedRef.current = true;
              setConnected(true);
              setConnectedLabel(label);
              appendAppLog('ble', `usb connected: ${label}`);
            },
            onDisconnected: () => {
              connectedRef.current = false;
              publicReadBatchRef.current.reset();
              if (pendingRef.current) {
                pendingRef.current.resolve(false);
                pendingRef.current = null;
                setPending(null);
              }
              setPairingCode(null);
              setConnected(false);
              setConnectedLabel('');
              appendAppLog('ble', 'usb disconnected');
            },
            onLog: (entry) => appendLog(entry.direction, entry.hex, entry.note, entry.channel),
            onError: (message) => {
              const shown = translate(settingsRef.current.language, message);
              setError(shown);
              appendAppLog('error', shown);
            },
            onHostSelectApp: (app) => {
              currentAppRef.current = app;
              setCurrentApp(app);
              appendAppLog('app', `USB HOST APP ${app}`);
            },
          },
          {
            deviceLabel: active.label,
          },
        );
        usbHandleRef.current = handle;
        setUsbEndpoint(handle.endpointLabel);
        setUsbActive(true);
        appendAppLog('ble', `usb tunnel up (${handle.endpointLabel})`);
      } catch (err) {
        usbActiveRef.current = false;
        setUsbActive(false);
        setUsbEndpoint('');
        secretSession.current.wipe();
        (usbSessionRef.current as UsbDeviceSession | null)?.wipe();
        usbSessionRef.current = null;
        entropyRef.current?.fill(0);
        entropyRef.current = null;
        const message = err instanceof Error ? err.message : 'pro.usbStartFailed';
        const shown = translate(settingsRef.current.language, message);
        setError(shown);
        appendAppLog('error', shown);
        throw err;
      }
    },
    [appendAppLog, appendLog, confirmation, model, selectSeed],
  );

  const exportQrAccount = useCallback(async (profile: QrProfile, format?: QrFormatId | QrUrKind) => {
    const active = seedRef.current;
    if (!active) {
      throw new Error('errors.selectSeed');
    }
    let entropy: Uint8Array | undefined;
    let seedBytes = secretSession.current.copySeed();
    if (!seedBytes || format === 'crypto-seed') {
      entropy = await loadEntropy(active.id);
      if (!seedBytes) {
        seedBytes = toBip32Seed(entropy, active.backup ?? 'bip39', '', active.wordlist ?? 'en');
      }
    }
    try {
      return await exportQrAccountWithPolicy({
        seed: seedBytes,
        entropy: (active.backup ?? 'bip39') === 'bip39' ? entropy : undefined,
        profile,
        format,
        confirmation,
        brand: active.brand,
      });
    } finally {
      seedBytes.fill(0);
      entropy?.fill(0);
    }
  }, [confirmation]);

  const resetQrScan = useCallback(() => {
    qrSession.current.reset();
  }, []);

  const scanQrSign = useCallback(
    async (part: string): Promise<QrScanStatus> => {
      const active = seedRef.current;
      if (!active) {
        throw new Error('errors.selectSeed');
      }
      let entropy: Uint8Array | undefined;
      let seedBytes = secretSession.current.copySeed();
      if (!seedBytes) {
        entropy = await loadEntropy(active.id);
        seedBytes = toBip32Seed(entropy, active.backup ?? 'bip39', '', active.wordlist ?? 'en');
      }
      try {
        const result = await qrSession.current.receive(part, {
          seedBytes,
          confirm: (request) => confirmation.confirm(request),
        });
        if (result.status === 'complete') {
          appendAppLog('sign', `qr ${result.qr.urKind} ${result.qr.path}`);
        }
        return result;
      } finally {
        seedBytes.fill(0);
        entropy?.fill(0);
      }
    },
    [appendAppLog, confirmation],
  );

  const setApp = useCallback((app: LedgerApp) => {
    currentAppRef.current = app;
    handlerRef.current?.setApp?.(app);
    usbSessionRef.current?.setApp(app);
    void usbHandleRef.current?.notifyAppChange(app);
    setCurrentApp(app);
    appendAppLog('app', `OPEN_APP ${app}`);
  }, [appendAppLog]);

  const applySessionPassphrase = useCallback(async (value: string, options?: { signal?: AbortSignal }) => {
    const signal = options?.signal;
    if (signal?.aborted) {
      return false;
    }
    osAuthActiveRef.current = true;
    try {
      if (!(await reauthBeforeReveal(translate(settingsRef.current.language, 'unlock.prompt')))) {
        return false;
      }
    } catch (err) {
      setError(translate(settingsRef.current.language, err instanceof Error ? err.message : 'unlock.failed'));
      return false;
    } finally {
      osAuthActiveRef.current = false;
    }
    if (signal?.aborted) {
      return false;
    }
    await yieldOverlayPaint();
    if (signal?.aborted) {
      return false;
    }
    try {
      if (!secretSession.current.hasSecret) {
        const active = seedRef.current;
        if (!active) {
          throw new Error('errors.selectSeed');
        }
        const ent = await loadEntropy(active.id);
        try {
          secretSession.current.load(ent, active.backup ?? 'bip39', active.wordlist ?? 'en');
        } finally {
          ent.fill(0);
        }
      }
      secretSession.current.applyPassphraseText(value);
    } catch (err) {
      setError(translate(settingsRef.current.language, err instanceof Error ? err.message : 'errors.passphraseFailed'));
      return false;
    }
    const seedBytes = secretSession.current.copySeed();
    if (seedBytes) {
      const icarus = secretSession.current.copyIcarusRoot();
      handlerRef.current?.replaceSeed?.(seedBytes, icarus);
      usbSessionRef.current?.replaceSeed(seedBytes, icarus);
      seedBytes.fill(0);
    }
    setSessionPassphraseApplied(secretSession.current.passphraseApplied);
    setPassphraseFingerprint(
      secretSession.current.passphraseApplied ? secretSession.current.fingerprint : null,
    );
    return true;
  }, []);

  const clearSessionPassphrase = useCallback(() => {
    secretSession.current.clearPassphrase();
    const seedBytes = secretSession.current.copySeed();
    if (seedBytes) {
      const icarus = secretSession.current.copyIcarusRoot();
      handlerRef.current?.replaceSeed?.(seedBytes, icarus);
      usbSessionRef.current?.replaceSeed(seedBytes, icarus);
      seedBytes.fill(0);
    }
    setSessionPassphraseApplied(false);
    setPassphraseFingerprint(null);
  }, []);

  const resolveSigning = useCallback(async (ok: boolean) => {
    const request = pendingRef.current?.request;
    const reauth = needsSignReauth({
      kind: request?.kind,
      signReauth: settingsRef.current.signReauth,
      devBuild: isDevBuild(),
    });
    if (ok && reauth) {
      osAuthActiveRef.current = true;
      try {
        if (!(await requestUnlock(translate(settingsRef.current.language, 'unlock.prompt'), { requireOsPrompt: true }))) {
          pendingRef.current?.resolve(false);
          pendingRef.current = null;
          setPending(null);
          appendAppLog('sign', 'reject');
          return;
        }
      } catch (err) {
        pendingRef.current?.resolve(false);
        pendingRef.current = null;
        setPending(null);
        appendAppLog('sign', 'reject');
        setError(translate(settingsRef.current.language, err instanceof Error ? err.message : 'unlock.failed'));
        return;
      } finally {
        osAuthActiveRef.current = false;
      }
    }
    if (request?.kind === 'address') {
      if (ok) {
        publicReadBatchRef.current.grant(
          PUBLIC_READ_BATCH,
          PUBLIC_READ_BATCH_MS,
          publicReadScopeOf(request.brand, request.path),
        );
      } else {
        publicReadBatchRef.current.reset();
      }
    }
    pendingRef.current?.resolve(ok);
    pendingRef.current = null;
    setPending(null);
    appendAppLog('sign', ok ? 'confirm' : 'reject');
  }, [appendAppLog]);

  const value = useMemo<AppStateValue>(
    () => ({
      unlockedUntil,
      model,
      seed,
      advertising,
      usbActive,
      usbEndpoint,
      usbCapabilities,
      connected,
      connectedLabel,
      currentApp,
      pending,
      signingHosted,
      setSigningHosted,
      pairingCode,
      sessionPassphraseApplied,
      passphraseFingerprint,
      faultCode,
      setFaultCode,
      cancelPairing,
      error,
      toast,
      settings,
      catalog,
      catalogModelId,
      unlock,
      vaultPinPending,
      unlockWithVaultPin,
      lock,
      selectModel: setModel,
      selectSeed,
      startSimulation,
      startUsbSimulation,
      stopSimulation,
      setApp,
      applySessionPassphrase,
      clearSessionPassphrase,
      resolveSigning,
      clearLogs,
      appendAppLog,
      patchSettings,
      updateLedgerCatalog,
      selectLedgerAppVersion,
      refreshNear,
      exportQrAccount,
      scanQrSign,
      resetQrScan,
      showToast,
      loading,
      hydrated,
      disclaimerAccepted,
      acceptDisclaimer,
      clearAllData,
      runWithLoading,
    }),
    [
      acceptDisclaimer,
      advertising,
      usbActive,
      usbEndpoint,
      usbCapabilities,
      clearAllData,
      appendAppLog,
      catalog,
      catalogModelId,
      clearLogs,
      connected,
      connectedLabel,
      currentApp,
      exportQrAccount,
      scanQrSign,
      resetQrScan,
      disclaimerAccepted,
      error,
      faultCode,
      setFaultCode,
      cancelPairing,
      hydrated,
      loading,
      lock,
      model,
      pairingCode,
      patchSettings,
      pending,
      signingHosted,
      refreshNear,
      resolveSigning,
      runWithLoading,
      seed,
      selectSeed,
      sessionPassphraseApplied,
      passphraseFingerprint,
      applySessionPassphrase,
      clearSessionPassphrase,
      setApp,
      settings,
      showToast,
      startSimulation,
      startUsbSimulation,
      stopSimulation,
      toast,
      unlock,
      vaultPinPending,
      unlockWithVaultPin,
      updateLedgerCatalog,
      selectLedgerAppVersion,
      unlockedUntil,
    ],
  );

  return (
    <AppStateContext.Provider value={value}>
      <I18nProvider language={settings.language}>
        <View style={{ flex: 1 }} collapsable={false} {...userActivityViewProps()}>
          {children}
          {bleHostCentral != null ? (
            <BleHostSheet
              centralId={bleHostCentral}
              onAllow={() => {
                const allowResolve = bleHostResolveRef.current;
                bleHostResolveRef.current = null;
                setBleHostCentral(null);
                allowResolve?.(true);
              }}
              onReject={() => {
                const allowResolve = bleHostResolveRef.current;
                bleHostResolveRef.current = null;
                setBleHostCentral(null);
                allowResolve?.(false);
              }}
            />
          ) : null}
        </View>
      </I18nProvider>
    </AppStateContext.Provider>
  );
}

export function useAppState(): AppStateValue {
  const value = useContext(AppStateContext);
  if (!value) {
    throw new Error('useAppState must be used within AppStateProvider');
  }
  return value;
}

export function useSessionMs(): number {
  const { settings } = useAppState();
  return minutesToIdleMs(settings.autoLockMinutes);
}
