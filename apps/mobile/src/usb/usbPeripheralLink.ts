import {
  CWS_USB_PORT,
  USB_FRAME_APP_STATE,
  USB_FRAME_HELLO,
  USB_FRAME_HID_REPORT,
  USB_FRAME_PING,
  UsbTunnelStreamDecoder,
  buildUsbHello,
  bytesToHex,
  decodeUsbAppState,
  encodeUsbAppState,
  encodeUsbHello,
  encodeUsbHidReport,
  encodeUsbPong,
  ledgerAppLabel,
  matchLedgerApp,
  type ApduLogEntry,
  type DeviceModel,
  type LedgerApp,
  type UsbPhonePlatform,
} from '@cws/contracts';
import { base64ToBytes, bytesToBase64, type UsbDeviceSession } from '@cws/sdk';

export type UsbNativeTransportKind = 'usbmuxd' | 'adb';

export interface UsbCapabilities {
  platform: 'ios' | 'android' | 'web';
  tunnelSupported: boolean;
  transportHint: 'usbmuxd' | 'adb' | 'unsupported';
  developerOptionsEnabled?: boolean;
  usbDebuggingEnabled?: boolean;
}

export interface UsbPrerequisites {
  platform: 'ios' | 'android' | 'web';
  developerOptionsEnabled: boolean;
  usbDebuggingEnabled: boolean;
}

export type UsbReadinessStatus = 'ready' | 'need-developer-mode' | 'need-usb-debugging';

export interface UsbReadinessAlertKeys {
  status: Exclude<UsbReadinessStatus, 'ready'>;
  titleKey: 'pro.usbDevModeAlertTitle' | 'pro.usbDebuggingAlertTitle';
  bodyKey: 'pro.usbDevModeAlertBody' | 'pro.usbDebuggingAlertBody';
  openSettingsKey: 'pro.usbOpenSettings';
}

export function evaluateUsbReadiness(prereqs: UsbPrerequisites): UsbReadinessStatus {
  if (prereqs.platform !== 'android') {
    return 'ready';
  }
  if (!prereqs.developerOptionsEnabled) {
    return 'need-developer-mode';
  }
  if (!prereqs.usbDebuggingEnabled) {
    return 'need-usb-debugging';
  }
  return 'ready';
}

export function getUsbReadinessAlertKeys(
  prereqs: UsbPrerequisites,
): UsbReadinessAlertKeys | null {
  const status = evaluateUsbReadiness(prereqs);
  if (status === 'ready') {
    return null;
  }
  if (status === 'need-developer-mode') {
    return {
      status,
      titleKey: 'pro.usbDevModeAlertTitle',
      bodyKey: 'pro.usbDevModeAlertBody',
      openSettingsKey: 'pro.usbOpenSettings',
    };
  }
  return {
    status,
    titleKey: 'pro.usbDebuggingAlertTitle',
    bodyKey: 'pro.usbDebuggingAlertBody',
    openSettingsKey: 'pro.usbOpenSettings',
  };
}

export interface UsbTunnelServerInfo {
  port: number;
  host: string;
  transport: 'usbmuxd' | 'adb';
}

export interface UsbClientStateEvent {
  connected: boolean;
  transport: UsbNativeTransportKind;
  remote?: string;
}

export interface UsbBinaryDataEvent {
  base64: string;
}

export interface UsbNativeDriver {
  probeCapabilities(): Promise<UsbCapabilities>;
  checkPrerequisites?(): Promise<UsbPrerequisites>;
  startTunnelServer(port: number): Promise<UsbTunnelServerInfo>;
  sendTunnelData(base64: string): Promise<boolean>;
  stopTunnelServer(): Promise<void>;
  addClientStateListener(cb: (e: UsbClientStateEvent) => void): () => void;
  addTunnelDataListener(cb: (e: UsbBinaryDataEvent) => void): () => void;
}

export type UsbPeripheralCallbacks = {
  onConnected: (label: string) => void;
  onDisconnected: () => void;
  onLog: (entry: Omit<ApduLogEntry, 'id' | 'at'>) => void;
  onError: (message: string) => void;
  onHostSelectApp?: (app: LedgerApp) => void;
};

export type UsbPeripheralHandle = {
  endpointLabel: string;
  notifyAppChange(app: LedgerApp): Promise<void>;
  stop(): Promise<void>;
};

export async function startUsbLink(
  model: DeviceModel,
  spawnSession: () => UsbDeviceSession,
  callbacks: UsbPeripheralCallbacks,
  driver: UsbNativeDriver,
  options?: {
    port?: number;
    platform?: UsbPhonePlatform;
    deviceLabel?: string;
  },
): Promise<UsbPeripheralHandle> {
  const port = options?.port ?? CWS_USB_PORT;
  const platform = options?.platform ?? 'ios';

  if (platform === 'android' && driver.checkPrerequisites) {
    const prereqs = await driver.checkPrerequisites();
    const readiness = evaluateUsbReadiness(prereqs);
    if (readiness === 'need-developer-mode') {
      throw new Error('pro.usbDevModeAlertBody');
    }
    if (readiness === 'need-usb-debugging') {
      throw new Error('pro.usbDebuggingAlertBody');
    }
  }

  let session: UsbDeviceSession | null = spawnSession();
  let stopped = false;
  let chain = Promise.resolve();

  const enqueue = (work: () => Promise<void>) => {
    chain = chain
      .then(() => (stopped ? undefined : work()))
      .catch((err) => {
        if (!stopped) {
          const msg = err instanceof Error ? err.message : String(err);
          callbacks.onError(msg);
        }
      });
  };

  const decoder = new UsbTunnelStreamDecoder();
  const sendFrame = async (frame: Uint8Array) => {
    await driver.sendTunnelData(bytesToBase64(frame));
  };
  const sendHello = async () => {
    const active = session;
    if (!active) return;
    const openApp =
      model.brand === 'ledger'
        ? active.getApp() === 'dashboard'
          ? 'BOLOS'
          : ledgerAppLabel(active.getApp())
        : null;
    const hello = buildUsbHello(model, {
      platform,
      openAppName: openApp,
      deviceLabel: options?.deviceLabel,
    });
    await sendFrame(encodeUsbHello(hello));
  };

  const unsubState = driver.addClientStateListener((event) => {
    if (stopped) {
      return;
    }
    if (event.connected) {
      decoder.reset();
      session?.wipe();
      session = spawnSession();
      const label = event.transport === 'usbmuxd' ? 'USB (usbmuxd)' : 'USB (ADB)';
      callbacks.onConnected(label);
      enqueue(async () => {
        await sendHello();
      });
    } else {
      decoder.reset();
      session?.resetLink();
      callbacks.onDisconnected();
    }
  });

  const unsubData = driver.addTunnelDataListener((event) => {
    if (stopped) {
      return;
    }
    enqueue(async () => {
      const chunk = base64ToBytes(event.base64);
      const frames = decoder.push(chunk);
      for (const frame of frames) {
        if (frame.type === USB_FRAME_PING) {
          await sendFrame(encodeUsbPong(frame.payload));
          continue;
        }
        if (frame.type === USB_FRAME_HELLO) {
          await sendHello();
          continue;
        }
        if (frame.type === USB_FRAME_APP_STATE) {
          const { openAppName } = decodeUsbAppState(frame.payload);
          const matched = matchLedgerApp(openAppName);
          if (matched && session) {
            const ok = session.handler.requestOpenApp
              ? await session.handler.requestOpenApp(matched)
              : false;
            if (ok) {
              callbacks.onHostSelectApp?.(matched);
            }
          }
          continue;
        }
        if (frame.type === USB_FRAME_HID_REPORT) {
          const active = session;
          if (!active) continue;
          callbacks.onLog({
            direction: 'in',
            channel: 'apdu',
            hex: bytesToHex(frame.payload),
            note: `USB HID RX (${frame.payload.length}B)`,
          });
          const prevApp = active.getApp();
          const replies = await active.handleHidReport(frame.payload);
          const nextApp = active.getApp();
          if (model.brand === 'ledger' && nextApp !== prevApp) {
            const appName = nextApp === 'dashboard' ? 'BOLOS' : ledgerAppLabel(nextApp);
            await sendFrame(encodeUsbAppState(appName));
          }
          for (const reply of replies) {
            await sendFrame(encodeUsbHidReport(reply));
            callbacks.onLog({
              direction: 'out',
              channel: 'apdu',
              hex: bytesToHex(reply),
              note: `USB HID TX (${reply.length}B)`,
            });
          }
        }
      }
    });
  });

  try {
    const info = await driver.startTunnelServer(port);
    const endpointLabel = `${info.transport}://${info.host}:${info.port}`;
    return {
      endpointLabel,
      async notifyAppChange(app: LedgerApp) {
        if (stopped || model.brand !== 'ledger') return;
        const appName = app === 'dashboard' ? 'BOLOS' : ledgerAppLabel(app);
        await sendFrame(encodeUsbAppState(appName));
      },
      async stop() {
        if (stopped) return;
        stopped = true;
        unsubState();
        unsubData();
        decoder.reset();
        session?.wipe();
        session = null;
        await driver.stopTunnelServer();
      },
    };
  } catch (error) {
    unsubState();
    unsubData();
    session?.wipe();
    session = null;
    throw error;
  }
}
