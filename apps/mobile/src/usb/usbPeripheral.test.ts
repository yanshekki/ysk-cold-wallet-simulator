import { describe, expect, it } from 'vitest';
import {
  ALL_MODELS,
  USB_FRAME_APP_STATE,
  USB_FRAME_HELLO,
  USB_FRAME_HID_REPORT,
  UsbTunnelStreamDecoder,
  decodeUsbAppState,
  decodeUsbHello,
  encodeUsbAppState,
  encodeUsbHello,
  encodeUsbHidReport,
  encodeUsbPing,
} from '@cws/contracts';
import { unwrapHidReports, wrapHidApdu } from '@cws/protocol-ledger';
import { base64ToBytes, bytesToBase64, createUsbDeviceSession, entropyFromMnemonic } from '@cws/sdk';
import { APP_LANGUAGES, translate } from '../i18n/translate';
import {
  evaluateUsbReadiness,
  getUsbReadinessAlertKeys,
  startUsbLink,
  type UsbBinaryDataEvent,
  type UsbClientStateEvent,
  type UsbNativeDriver,
  type UsbPrerequisites,
} from './usbPeripheralLink';

const TEST_ENTROPY = entropyFromMnemonic(
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
);

function createMockUsbDriver(
  transport: 'usbmuxd' | 'adb' = 'usbmuxd',
  prereqs?: UsbPrerequisites,
) {
  const stateListeners = new Set<(e: UsbClientStateEvent) => void>();
  const tunnelListeners = new Set<(e: UsbBinaryDataEvent) => void>();
  const txTunnelChunks: Uint8Array[] = [];
  let startServerCalls = 0;

  const driver: UsbNativeDriver = {
    async probeCapabilities() {
      return {
        platform: transport === 'usbmuxd' ? 'ios' : 'android',
        tunnelSupported: true,
        transportHint: transport,
      };
    },
    ...(prereqs
      ? {
          async checkPrerequisites() {
            return prereqs;
          },
        }
      : {}),
    async startTunnelServer(port) {
      startServerCalls += 1;
      return { port, host: '127.0.0.1', transport };
    },
    async sendTunnelData(base64) {
      txTunnelChunks.push(base64ToBytes(base64));
      return true;
    },
    async stopTunnelServer() {},
    addClientStateListener(cb) {
      stateListeners.add(cb);
      return () => stateListeners.delete(cb);
    },
    addTunnelDataListener(cb) {
      tunnelListeners.add(cb);
      return () => tunnelListeners.delete(cb);
    },
  };

  return {
    driver,
    txTunnelChunks,
    getStartServerCalls: () => startServerCalls,
    emitClient(event: UsbClientStateEvent) {
      for (const cb of stateListeners) cb(event);
    },
    emitTunnelBytes(bytes: Uint8Array) {
      for (const cb of tunnelListeners) cb({ base64: bytesToBase64(bytes) });
    },
  };
}

describe('startUsbLink (Store-compliant loopback USB tunnel)', () => {
  it('speaks CWSU HELLO, PING/PONG, bidirectional APP_STATE, and Ledger 64-byte USB HID APDUs', async () => {
    const model = ALL_MODELS.find((m) => m.id === 'nano-x')!;
    const harness = createMockUsbDriver('usbmuxd');
    const connectedLabels: string[] = [];
    const hostSelectedApps: string[] = [];
    let disconnectedCount = 0;

    const handle = await startUsbLink(
      model,
      () =>
        createUsbDeviceSession({
          model,
          confirmation: {
            async confirm() {
              return true;
            },
            async getPassphrase() {
              return '';
            },
          },
          slotId: 'usb-test-slot',
          entropy: TEST_ENTROPY,
        }),
      {
        onConnected: (label) => connectedLabels.push(label),
        onDisconnected: () => {
          disconnectedCount += 1;
        },
        onLog: () => undefined,
        onError: (err) => {
          throw new Error(err);
        },
        onHostSelectApp: (app) => hostSelectedApps.push(app),
      },
      harness.driver,
      { platform: 'ios', deviceLabel: 'Test Seed' },
    );

    expect(handle.endpointLabel).toBe('usbmuxd://127.0.0.1:21326');

    harness.emitClient({ connected: true, transport: 'usbmuxd' });
    await new Promise((r) => setTimeout(r, 15));

    const hostDecoder = new UsbTunnelStreamDecoder();
    const initialFrames = harness.txTunnelChunks.splice(0).flatMap((c) => hostDecoder.push(c));
    expect(connectedLabels).toEqual(['USB (usbmuxd)']);
    expect(initialFrames[0]?.type).toBe(USB_FRAME_HELLO);
    expect(decodeUsbHello(initialFrames[0]!.payload)).toMatchObject({
      vendorId: 0x2c97,
      productId: 0x4001,
      deviceLabel: 'Test Seed',
    });

    // Host selects Ethereum app via APP_STATE, sends PING, and queries GET_APP_AND_VERSION
    harness.emitTunnelBytes(encodeUsbAppState('Ethereum'));
    harness.emitTunnelBytes(encodeUsbPing(Uint8Array.of(9, 9)));
    for (const report of wrapHidApdu(Uint8Array.of(0xb0, 0x01, 0x00, 0x00, 0x00))) {
      harness.emitTunnelBytes(encodeUsbHidReport(report));
    }
    await new Promise((r) => setTimeout(r, 25));

    expect(hostSelectedApps).toEqual(['ethereum']);
    const replyFrames = harness.txTunnelChunks.splice(0).flatMap((c) => hostDecoder.push(c));
    const hidReports = replyFrames
      .filter((f) => f.type === USB_FRAME_HID_REPORT)
      .map((f) => f.payload);
    const unwrapped = unwrapHidReports(hidReports);
    expect(unwrapped.payload.slice(-2)).toEqual(Uint8Array.of(0x90, 0x00));
    expect(new TextDecoder().decode(unwrapped.payload)).toContain('Ethereum');

    // Phone switches Ledger app to Bitcoin -> notifies host via APP_STATE
    await handle.notifyAppChange('bitcoin');
    const phoneAppFrames = harness.txTunnelChunks.splice(0).flatMap((c) => hostDecoder.push(c));
    expect(phoneAppFrames[0]?.type).toBe(USB_FRAME_APP_STATE);
    expect(decodeUsbAppState(phoneAppFrames[0]!.payload)).toEqual({ openAppName: 'Bitcoin' });

    // Host responds to a HELLO re-probe and disconnects cleanly
    harness.emitTunnelBytes(encodeUsbHello(decodeUsbHello(initialFrames[0]!.payload)));
    await new Promise((r) => setTimeout(r, 15));
    expect(harness.txTunnelChunks.length).toBeGreaterThan(0);

    harness.emitClient({ connected: false, transport: 'usbmuxd' });
    expect(disconnectedCount).toBe(1);

    await handle.stop();
  });

  it('checks Android Developer Mode and USB debugging before starting Wired USB', async () => {
    expect(
      evaluateUsbReadiness({
        platform: 'android',
        developerOptionsEnabled: false,
        usbDebuggingEnabled: false,
      }),
    ).toBe('need-developer-mode');
    expect(
      evaluateUsbReadiness({
        platform: 'android',
        developerOptionsEnabled: false,
        usbDebuggingEnabled: true,
      }),
    ).toBe('need-developer-mode');
    expect(
      getUsbReadinessAlertKeys({
        platform: 'android',
        developerOptionsEnabled: false,
        usbDebuggingEnabled: false,
      }),
    ).toEqual({
      status: 'need-developer-mode',
      titleKey: 'pro.usbDevModeAlertTitle',
      bodyKey: 'pro.usbDevModeAlertBody',
      openSettingsKey: 'pro.usbOpenSettings',
    });

    expect(
      evaluateUsbReadiness({
        platform: 'android',
        developerOptionsEnabled: true,
        usbDebuggingEnabled: false,
      }),
    ).toBe('need-usb-debugging');
    expect(
      getUsbReadinessAlertKeys({
        platform: 'android',
        developerOptionsEnabled: true,
        usbDebuggingEnabled: false,
      }),
    ).toEqual({
      status: 'need-usb-debugging',
      titleKey: 'pro.usbDebuggingAlertTitle',
      bodyKey: 'pro.usbDebuggingAlertBody',
      openSettingsKey: 'pro.usbOpenSettings',
    });

    expect(
      getUsbReadinessAlertKeys({
        platform: 'android',
        developerOptionsEnabled: true,
        usbDebuggingEnabled: true,
      }),
    ).toBeNull();
    expect(
      getUsbReadinessAlertKeys({
        platform: 'ios',
        developerOptionsEnabled: false,
        usbDebuggingEnabled: false,
      }),
    ).toBeNull();

    const model = ALL_MODELS.find((m) => m.id === 'nano-x')!;
    let spawnedCount = 0;
    const spawn = () => {
      spawnedCount += 1;
      return createUsbDeviceSession({
        model,
        confirmation: {
          async confirm() {
            return true;
          },
          async getPassphrase() {
            return '';
          },
        },
        slotId: 'usb-android-test',
        entropy: TEST_ENTROPY,
      });
    };
    const noopCallbacks = {
      onConnected: () => undefined,
      onDisconnected: () => undefined,
      onLog: () => undefined,
      onError: () => undefined,
    };

    const devOff = createMockUsbDriver('adb', {
      platform: 'android',
      developerOptionsEnabled: false,
      usbDebuggingEnabled: false,
    });
    await expect(
      startUsbLink(model, spawn, noopCallbacks, devOff.driver, { platform: 'android' }),
    ).rejects.toThrow('pro.usbDevModeAlertBody');
    expect(spawnedCount).toBe(0);
    expect(devOff.getStartServerCalls()).toBe(0);

    const adbOff = createMockUsbDriver('adb', {
      platform: 'android',
      developerOptionsEnabled: true,
      usbDebuggingEnabled: false,
    });
    await expect(
      startUsbLink(model, spawn, noopCallbacks, adbOff.driver, { platform: 'android' }),
    ).rejects.toThrow('pro.usbDebuggingAlertBody');
    expect(spawnedCount).toBe(0);
    expect(adbOff.getStartServerCalls()).toBe(0);

    const readyHarness = createMockUsbDriver('adb', {
      platform: 'android',
      developerOptionsEnabled: true,
      usbDebuggingEnabled: true,
    });
    const handle = await startUsbLink(model, spawn, noopCallbacks, readyHarness.driver, {
      platform: 'android',
    });
    expect(handle.endpointLabel).toBe('adb://127.0.0.1:21326');
    expect(spawnedCount).toBe(1);
    expect(readyHarness.getStartServerCalls()).toBe(1);
    await handle.stop();
  });

  it('localizes Wired USB UI strings across all 10 supported app languages', () => {
    for (const entry of APP_LANGUAGES) {
      for (const key of [
        'pro.modeUsb',
        'pro.usbStartTunnel',
        'pro.usbStop',
        'pro.usbListening',
        'pro.usbHintTunnelIos',
        'pro.usbHintTunnelAndroid',
        'pro.usbDevModeAlertTitle',
        'pro.usbDevModeAlertBody',
        'pro.usbDebuggingAlertTitle',
        'pro.usbDebuggingAlertBody',
        'pro.usbOpenSettings',
        'pro.usbNativeMissing',
        'pro.usbStartFailed',
      ] as const) {
        const val = translate(entry.id, key, { endpoint: 'usbmuxd://127.0.0.1:21326' });
        expect(val, `${entry.id} ${key}`).not.toBe(key);
        expect(val.length).toBeGreaterThan(2);
      }
    }
    expect(translate('zh-HK', 'pro.usbHintTunnelAndroid')).toContain('開發者模式');
    expect(translate('zh-HK', 'pro.usbDevModeAlertTitle')).toContain('開發者模式');
    expect(translate('zh-HK', 'pro.usbDebuggingAlertTitle')).toContain('USB 偵錯');
  });
});
