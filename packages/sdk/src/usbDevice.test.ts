import { describe, expect, it } from 'vitest';
import {
  ALL_MODELS,
  USB_FRAME_APP_STATE,
  USB_FRAME_HELLO,
  USB_FRAME_HID_REPORT,
  USB_FRAME_PING,
  USB_FRAME_PONG,
  UsbTunnelStreamDecoder,
  buildUsbHello,
  decodeUsbAppState,
  decodeUsbHello,
  encodeUsbAppState,
  encodeUsbHello,
  encodeUsbHidReport,
  encodeUsbPing,
  encodeUsbPong,
  wrapPrefixedHid,
  type ConfirmationPort,
} from '@cws/contracts';
import { unwrapHidReports, wrapHidApdu } from '@cws/protocol-ledger';
import {
  MessageType as OneKeyMessageType,
  V2FrameAssembler,
  decodeUsbV1,
  encodeProtobufFrame,
  encodeUsbV1,
} from '@cws/protocol-onekey';
import {
  MessageType as TrezorMessageType,
  unwrapUsbHidReports,
  wrapUsbHid,
} from '@cws/protocol-trezor';
import { entropyFromMnemonic } from './entropy';
import { createUsbDeviceSession } from './usbDevice';

const TEST_MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const TEST_ENTROPY = entropyFromMnemonic(TEST_MNEMONIC);

function autoConfirmPort(): ConfirmationPort {
  return {
    async confirm() {
      return true;
    },
    async getPassphrase() {
      return '';
    },
  };
}

describe('UsbTunnelStreamDecoder', () => {
  it('reassembles fragmented 1-byte TCP chunks and coalesced frames across all frame types', () => {
    const model = ALL_MODELS.find((m) => m.id === 'nano-x')!;
    const hello = buildUsbHello(model, {
      platform: 'ios',
      openAppName: 'Ethereum',
      deviceLabel: 'iPhone 16 Pro',
    });
    const report = new Uint8Array(64);
    report[0] = 0x01;
    report[1] = 0x01;
    report[2] = 0x05;

    const wire = new Uint8Array([
      ...encodeUsbHello(hello),
      ...encodeUsbHidReport(report),
      ...encodeUsbPing(Uint8Array.of(1, 2, 3, 4)),
      ...encodeUsbPong(Uint8Array.of(1, 2, 3, 4)),
      ...encodeUsbAppState('Bitcoin'),
    ]);

    const decoder = new UsbTunnelStreamDecoder();
    const collected = [];
    for (let i = 0; i < wire.length; i += 1) {
      collected.push(...decoder.push(wire.subarray(i, i + 1)));
    }
    expect(decoder.bufferedBytes).toBe(0);
    expect(collected).toHaveLength(5);

    expect(collected[0]!.type).toBe(USB_FRAME_HELLO);
    expect(decodeUsbHello(collected[0]!.payload)).toMatchObject({
      modelId: 'nano-x',
      brand: 'ledger',
      vendorId: 0x2c97,
      productId: 0x4001,
      openAppName: 'Ethereum',
      platform: 'ios',
      deviceLabel: 'iPhone 16 Pro',
    });

    expect(collected[1]!.type).toBe(USB_FRAME_HID_REPORT);
    expect(collected[1]!.payload).toHaveLength(64);
    expect(collected[1]!.payload.subarray(0, 3)).toEqual(Uint8Array.of(0x01, 0x01, 0x05));

    expect(collected[2]!.type).toBe(USB_FRAME_PING);
    expect(collected[3]!.type).toBe(USB_FRAME_PONG);
    expect(collected[4]!.type).toBe(USB_FRAME_APP_STATE);
    expect(decodeUsbAppState(collected[4]!.payload)).toEqual({ openAppName: 'Bitcoin' });
  });

  it('rejects malformed magic headers and resets buffer', () => {
    const decoder = new UsbTunnelStreamDecoder();
    expect(() => decoder.push(new Uint8Array(12).fill(0xff))).toThrow(/Invalid CWSU magic/);
    expect(decoder.bufferedBytes).toBe(0);
  });
});

describe('createUsbDeviceSession', () => {
  it('handles Ledger Nano X 64-byte USB HID APDUs (GET_APP_AND_VERSION + Ethereum GET_ADDRESS)', async () => {
    const model = ALL_MODELS.find((m) => m.id === 'nano-x')!;
    const session = createUsbDeviceSession({
      model,
      confirmation: autoConfirmPort(),
      slotId: 'slot-ledger-usb',
      entropy: TEST_ENTROPY,
    });

    expect(session.usb.vendorId).toBe(0x2c97);
    expect(session.usb.productId).toBe(0x4001);
    expect(session.reportDescriptor).toHaveLength(27);

    // 1. Dashboard GET_APP_AND_VERSION (B0 01 00 00 00)
    const getAppReports = wrapHidApdu(Uint8Array.of(0xb0, 0x01, 0x00, 0x00, 0x00));
    const dashOut: Uint8Array[] = [];
    for (const r of getAppReports) {
      dashOut.push(...(await session.handleHidReport(r)));
    }
    const dashFrame = unwrapHidReports(dashOut);
    expect(dashFrame.payload.slice(-2)).toEqual(Uint8Array.of(0x90, 0x00));

    // 2. Switch to Ethereum and derive m/44'/60'/0'/0/0
    session.setApp('ethereum');
    const ethGetAddr = Uint8Array.of(
      0xe0,
      0x02,
      0x00,
      0x00,
      0x15,
      0x05,
      0x80, 0x00, 0x00, 0x2c,
      0x80, 0x00, 0x00, 0x3c,
      0x80, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00,
    );
    const addrReports = wrapHidApdu(ethGetAddr);
    const addrOut: Uint8Array[] = [];
    for (const r of addrReports) {
      addrOut.push(...(await session.handleHidReport(r)));
    }
    const addrFrame = unwrapHidReports(addrOut);
    expect(addrFrame.payload.slice(-2)).toEqual(Uint8Array.of(0x90, 0x00));
    const ascii = new TextDecoder().decode(addrFrame.payload);
    expect(ascii.toLowerCase()).toContain('9858effd232b4033e47d90003d41ec34ecaeda94');
    session.wipe();
  });

  it('handles Trezor Safe 7 direct 64-byte USB HID protobuf without BLE THP pairing', async () => {
    const model = ALL_MODELS.find((m) => m.id === 'safe-7')!;
    let confirmCalls = 0;
    const session = createUsbDeviceSession({
      model,
      confirmation: {
        async confirm() {
          confirmCalls += 1;
          return true;
        },
        async getPassphrase() {
          return '';
        },
      },
      slotId: 'slot-trezor-usb',
      entropy: TEST_ENTROPY,
    });

    expect(session.usb.vendorId).toBe(0x1209);
    expect(session.usb.productId).toBe(0x53c0);

    // Initialize (type 0, empty payload) over 0x3f USB HID reports — no Noise/pairing needed!
    const initReports = wrapUsbHid(TrezorMessageType.Initialize, new Uint8Array(0));
    const initOut: Uint8Array[] = [];
    for (const r of initReports) {
      initOut.push(...(await session.handleHidReport(r)));
    }
    const features = unwrapUsbHidReports(initOut);
    expect(features.type).toBe(TrezorMessageType.Features);
    expect(features.payload.length).toBeGreaterThan(10);
    expect(confirmCalls).toBe(0);

    // Ping -> Success
    const pingOut: Uint8Array[] = [];
    for (const r of wrapUsbHid(TrezorMessageType.Ping, new Uint8Array(0))) {
      pingOut.push(...(await session.handleHidReport(r)));
    }
    expect(unwrapUsbHidReports(pingOut).type).toBe(TrezorMessageType.Success);
    session.wipe();
  });

  it('handles OneKey Classic 1s (V1) and OneKey Pro 2 (V2) 64-byte USB HID reports', async () => {
    // OneKey V1
    const v1Model = ALL_MODELS.find((m) => m.id === 'classic1s')!;
    const v1Session = createUsbDeviceSession({
      model: v1Model,
      confirmation: autoConfirmPort(),
      slotId: 'slot-onekey-v1-usb',
      entropy: TEST_ENTROPY,
    });
    expect(v1Session.usb.vendorId).toBe(0x1209);
    expect(v1Session.usb.productId).toBe(0x4f4b);

    const v1Init = encodeUsbV1({ type: OneKeyMessageType.Initialize, payload: new Uint8Array(0) });
    const v1Out: Uint8Array[] = [];
    for (const r of v1Init) {
      v1Out.push(...(await v1Session.handleHidReport(r)));
    }
    const v1Reply = decodeUsbV1(v1Out);
    expect(v1Reply.type).toBe(OneKeyMessageType.Features);
    v1Session.wipe();

    // OneKey V2
    const v2Model = ALL_MODELS.find((m) => m.id === 'pro2')!;
    const v2Session = createUsbDeviceSession({
      model: v2Model,
      confirmation: autoConfirmPort(),
      slotId: 'slot-onekey-v2-usb',
      entropy: TEST_ENTROPY,
    });
    expect(v2Session.usb.productId).toBe(0x4f4d);

    const v2InitFrame = encodeProtobufFrame(OneKeyMessageType.Initialize, new Uint8Array(0));
    const v2InitReports = wrapPrefixedHid(v2InitFrame);
    const v2Out: Uint8Array[] = [];
    for (const r of v2InitReports) {
      v2Out.push(...(await v2Session.handleHidReport(r)));
    }
    expect(v2Out.length).toBeGreaterThan(0);
    const stream = new Uint8Array(v2Out.length * 63);
    v2Out.forEach((r, idx) => stream.set(r.subarray(1, 64), idx * 63));
    const frames = new V2FrameAssembler().drain(stream);
    expect(frames.length).toBeGreaterThanOrEqual(2); // ACK + Features
    v2Session.wipe();
  });

  it('propagates fault injection (0x6985 / 0x5515) and ignores blank 64-byte keepalive reports across all brands', async () => {
    const blank = new Uint8Array(64);
    for (const id of ['nano-x', 'safe-7', 'classic1s']) {
      const model = ALL_MODELS.find((m) => m.id === id)!;
      const session = createUsbDeviceSession({
        model,
        confirmation: autoConfirmPort(),
        slotId: `fault-${id}`,
        entropy: TEST_ENTROPY,
      });
      expect(await session.handleHidReport(blank)).toEqual([]);
      session.setFaultCode(0x5515);
      if (model.brand === 'ledger') {
        const out: Uint8Array[] = [];
        for (const r of wrapHidApdu(Uint8Array.of(0xb0, 0x01, 0x00, 0x00, 0x00))) {
          out.push(...(await session.handleHidReport(r)));
        }
        expect(unwrapHidReports(out).payload.slice(-2)).toEqual(Uint8Array.of(0x55, 0x15));
      } else if (model.brand === 'trezor') {
        const out: Uint8Array[] = [];
        for (const r of wrapUsbHid(TrezorMessageType.Ping, new Uint8Array(0))) {
          out.push(...(await session.handleHidReport(r)));
        }
        expect(unwrapUsbHidReports(out).type).toBe(TrezorMessageType.Failure);
      } else {
        const out: Uint8Array[] = [];
        for (const r of encodeUsbV1({ type: OneKeyMessageType.Ping, payload: new Uint8Array(0) })) {
          out.push(...(await session.handleHidReport(r)));
        }
        expect(decodeUsbV1(out).type).toBe(OneKeyMessageType.Failure);
      }
      session.setFaultCode(null);
      session.resetLink();
      session.wipe();
    }
  });
});
