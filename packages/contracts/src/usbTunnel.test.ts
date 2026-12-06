import { describe, expect, it } from 'vitest';
import { ALL_MODELS } from './models';
import {
  CWS_USB_MAX_PAYLOAD_BYTES,
  CWS_USB_PORT,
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
  encodeUsbTunnelFrame,
  normalizeUsbHidReport64,
} from './usbTunnel';

describe('usbTunnel CWSU wire protocol', () => {
  it('normalizes 64-byte, short, and 65-byte leading-0x00 HID reports', () => {
    expect(CWS_USB_PORT).toBe(21326);
    const short = normalizeUsbHidReport64(Uint8Array.of(0x3f, 0x23, 0x23));
    expect(short).toHaveLength(64);
    expect(short.subarray(0, 3)).toEqual(Uint8Array.of(0x3f, 0x23, 0x23));
    expect(short[63]).toBe(0);

    const prefixed65 = new Uint8Array(65);
    prefixed65[0] = 0x00;
    prefixed65[1] = 0x01;
    prefixed65[2] = 0x01;
    prefixed65[64] = 0xaa;
    const normalized = normalizeUsbHidReport64(prefixed65);
    expect(normalized).toHaveLength(64);
    expect(normalized[0]).toBe(0x01);
    expect(normalized[63]).toBe(0xaa);
  });

  it('enforces payload size cap and rejects unsupported version / unknown frame types', () => {
    expect(() =>
      encodeUsbTunnelFrame(USB_FRAME_HID_REPORT, new Uint8Array(CWS_USB_MAX_PAYLOAD_BYTES + 1)),
    ).toThrow(/exceeds/);

    const badVersion = Uint8Array.of(0x43, 0x57, 0x53, 0x55, 0x09, 0x01, 0, 0, 0, 0);
    expect(() => new UsbTunnelStreamDecoder().push(badVersion)).toThrow(/Unsupported CWSU protocol version/);

    const badType = Uint8Array.of(0x43, 0x57, 0x53, 0x55, 0x01, 0xfe, 0, 0, 0, 0);
    expect(() => new UsbTunnelStreamDecoder().push(badType)).toThrow(/Unknown CWSU frame type/);
  });

  it('validates HELLO and APP_STATE payloads across Ledger, Trezor, and OneKey models', () => {
    for (const id of ['nano-x', 'safe-7', 'pro2']) {
      const model = ALL_MODELS.find((m) => m.id === id)!;
      const hello = buildUsbHello(model, { platform: 'android', deviceLabel: 'Pixel 9' });
      const frames = new UsbTunnelStreamDecoder().push(encodeUsbHello(hello));
      expect(frames).toHaveLength(1);
      expect(frames[0]!.type).toBe(USB_FRAME_HELLO);
      const parsed = decodeUsbHello(frames[0]!.payload);
      expect(parsed.modelId).toBe(id);
      expect(parsed.vendorId).toBe(model.usb.vendorId);
      expect(parsed.productId).toBe(model.usb.productId);
      expect(parsed.platform).toBe('android');
    }

    expect(() => decodeUsbHello(new TextEncoder().encode('{"brand":"unknown"}'))).toThrow(
      /Invalid USB HELLO/,
    );

    const appFrames = new UsbTunnelStreamDecoder().push(encodeUsbAppState('  Solana  '));
    expect(appFrames[0]!.type).toBe(USB_FRAME_APP_STATE);
    expect(decodeUsbAppState(appFrames[0]!.payload)).toEqual({ openAppName: 'Solana' });

    const pingPong = new UsbTunnelStreamDecoder().push(
      new Uint8Array([...encodeUsbPing(Uint8Array.of(7)), ...encodeUsbPong(Uint8Array.of(8)), ...encodeUsbHidReport(Uint8Array.of(0x3f))]),
    );
    expect(pingPong.map((f) => f.type)).toEqual([
      USB_FRAME_PING,
      USB_FRAME_PONG,
      USB_FRAME_HID_REPORT,
    ]);
  });
});
