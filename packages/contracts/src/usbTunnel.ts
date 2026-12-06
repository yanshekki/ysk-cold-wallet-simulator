import type { Brand, DeviceModel } from './index';
import { concatBytes } from './bytes';
import { USB_HID_REPORT_SIZE } from './usb';

/** Default loopback TCP port for wired USB tunnel (iOS usbmuxd / Android adb forward). */
export const CWS_USB_PORT = 21326;

/** "CWSU" 4-byte wire magic. */
export const CWS_USB_MAGIC = Uint8Array.of(0x43, 0x57, 0x53, 0x55);
export const CWS_USB_VERSION = 1;
export const CWS_USB_HEADER_BYTES = 10;
export const CWS_USB_MAX_PAYLOAD_BYTES = 65_536;

export const USB_FRAME_HELLO = 0x01;
export const USB_FRAME_HID_REPORT = 0x02;
export const USB_FRAME_PING = 0x03;
export const USB_FRAME_PONG = 0x04;
export const USB_FRAME_APP_STATE = 0x05;

export type UsbTunnelFrameType =
  | typeof USB_FRAME_HELLO
  | typeof USB_FRAME_HID_REPORT
  | typeof USB_FRAME_PING
  | typeof USB_FRAME_PONG
  | typeof USB_FRAME_APP_STATE;

export type UsbPhonePlatform = 'ios' | 'android' | 'desktop';

export interface UsbHelloPayload {
  version: number;
  modelId: string;
  brand: Brand;
  name: string;
  protocol: DeviceModel['protocol'];
  serviceUUID: string;
  vendorId: number;
  productId: number;
  usagePage: number;
  usage: number;
  openAppName?: string | null;
  platform: UsbPhonePlatform;
  deviceLabel?: string;
}

export interface UsbAppStatePayload {
  openAppName: string;
}

export interface UsbTunnelFrame {
  type: UsbTunnelFrameType;
  payload: Uint8Array;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function writeU32BE(value: number): Uint8Array {
  const out = new Uint8Array(4);
  out[0] = (value >>> 24) & 0xff;
  out[1] = (value >>> 16) & 0xff;
  out[2] = (value >>> 8) & 0xff;
  out[3] = value & 0xff;
  return out;
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>>
    0
  );
}

function isKnownFrameType(type: number): type is UsbTunnelFrameType {
  return (
    type === USB_FRAME_HELLO ||
    type === USB_FRAME_HID_REPORT ||
    type === USB_FRAME_PING ||
    type === USB_FRAME_PONG ||
    type === USB_FRAME_APP_STATE
  );
}

export function normalizeUsbHidReport64(report: Uint8Array): Uint8Array {
  let src = report;
  if (src.length === USB_HID_REPORT_SIZE + 1 && src[0] === 0) {
    src = src.subarray(1);
  }
  if (src.length === USB_HID_REPORT_SIZE) {
    return Uint8Array.from(src);
  }
  const out = new Uint8Array(USB_HID_REPORT_SIZE);
  out.set(src.subarray(0, Math.min(src.length, USB_HID_REPORT_SIZE)));
  return out;
}

export function encodeUsbTunnelFrame(type: UsbTunnelFrameType, payload: Uint8Array): Uint8Array {
  if (payload.length > CWS_USB_MAX_PAYLOAD_BYTES) {
    throw new Error(`USB tunnel payload exceeds ${CWS_USB_MAX_PAYLOAD_BYTES} bytes`);
  }
  const header = new Uint8Array(CWS_USB_HEADER_BYTES);
  header.set(CWS_USB_MAGIC, 0);
  header[4] = CWS_USB_VERSION;
  header[5] = type;
  header.set(writeU32BE(payload.length), 6);
  return concatBytes(header, payload);
}

export function buildUsbHello(
  model: DeviceModel,
  options?: {
    platform?: UsbPhonePlatform;
    openAppName?: string | null;
    deviceLabel?: string;
  },
): UsbHelloPayload {
  return {
    version: CWS_USB_VERSION,
    modelId: model.id,
    brand: model.brand,
    name: model.name,
    protocol: model.protocol,
    serviceUUID: model.serviceUUID,
    vendorId: model.usb.vendorId,
    productId: model.usb.productId,
    usagePage: model.usb.usagePage,
    usage: model.usb.usage,
    openAppName: options?.openAppName ?? (model.brand === 'ledger' ? 'BOLOS' : null),
    platform: options?.platform ?? 'ios',
    deviceLabel: options?.deviceLabel,
  };
}

export function encodeUsbHello(hello: UsbHelloPayload): Uint8Array {
  return encodeUsbTunnelFrame(USB_FRAME_HELLO, textEncoder.encode(JSON.stringify(hello)));
}

export function decodeUsbHello(payload: Uint8Array): UsbHelloPayload {
  const parsed = JSON.parse(textDecoder.decode(payload)) as Partial<UsbHelloPayload>;
  if (
    typeof parsed.modelId !== 'string' ||
    !parsed.modelId ||
    (parsed.brand !== 'ledger' && parsed.brand !== 'trezor' && parsed.brand !== 'onekey') ||
    typeof parsed.vendorId !== 'number' ||
    typeof parsed.productId !== 'number'
  ) {
    throw new Error('Invalid USB HELLO payload');
  }
  return {
    version: typeof parsed.version === 'number' ? parsed.version : CWS_USB_VERSION,
    modelId: parsed.modelId,
    brand: parsed.brand,
    name: typeof parsed.name === 'string' && parsed.name ? parsed.name : parsed.modelId,
    protocol: parsed.protocol ?? 'ledger-apdu',
    serviceUUID: typeof parsed.serviceUUID === 'string' ? parsed.serviceUUID : '',
    vendorId: parsed.vendorId,
    productId: parsed.productId,
    usagePage: typeof parsed.usagePage === 'number' ? parsed.usagePage : 0xff00,
    usage: typeof parsed.usage === 'number' ? parsed.usage : 0x01,
    openAppName: typeof parsed.openAppName === 'string' ? parsed.openAppName : null,
    platform:
      parsed.platform === 'ios' || parsed.platform === 'android' || parsed.platform === 'desktop'
        ? parsed.platform
        : 'ios',
    deviceLabel: typeof parsed.deviceLabel === 'string' ? parsed.deviceLabel : undefined,
  };
}

export function encodeUsbHidReport(report: Uint8Array): Uint8Array {
  return encodeUsbTunnelFrame(USB_FRAME_HID_REPORT, normalizeUsbHidReport64(report));
}

export function encodeUsbPing(nonce: Uint8Array = new Uint8Array(0)): Uint8Array {
  return encodeUsbTunnelFrame(USB_FRAME_PING, nonce);
}

export function encodeUsbPong(nonce: Uint8Array = new Uint8Array(0)): Uint8Array {
  return encodeUsbTunnelFrame(USB_FRAME_PONG, nonce);
}

export function encodeUsbAppState(openAppName: string): Uint8Array {
  const body: UsbAppStatePayload = { openAppName: openAppName.trim() || 'BOLOS' };
  return encodeUsbTunnelFrame(USB_FRAME_APP_STATE, textEncoder.encode(JSON.stringify(body)));
}

export function decodeUsbAppState(payload: Uint8Array): UsbAppStatePayload {
  const parsed = JSON.parse(textDecoder.decode(payload)) as Partial<UsbAppStatePayload>;
  return {
    openAppName:
      typeof parsed.openAppName === 'string' && parsed.openAppName.trim()
        ? parsed.openAppName.trim()
        : 'BOLOS',
  };
}

/**
 * Streaming TCP reassembler for CWSU frames. Handles arbitrary TCP chunk splits
 * and back-to-back coalesced frames.
 */
export class UsbTunnelStreamDecoder {
  private buffer: Uint8Array = new Uint8Array(0);

  reset(): void {
    this.buffer = new Uint8Array(0);
  }

  get bufferedBytes(): number {
    return this.buffer.length;
  }

  push(chunk: Uint8Array): UsbTunnelFrame[] {
    if (chunk.length === 0) {
      return [];
    }
    this.buffer = this.buffer.length === 0 ? Uint8Array.from(chunk) : concatBytes(this.buffer, chunk);
    const frames: UsbTunnelFrame[] = [];
    while (this.buffer.length >= CWS_USB_HEADER_BYTES) {
      if (
        this.buffer[0] !== CWS_USB_MAGIC[0] ||
        this.buffer[1] !== CWS_USB_MAGIC[1] ||
        this.buffer[2] !== CWS_USB_MAGIC[2] ||
        this.buffer[3] !== CWS_USB_MAGIC[3]
      ) {
        this.reset();
        throw new Error('Invalid CWSU magic header');
      }
      const version = this.buffer[4]!;
      if (version !== CWS_USB_VERSION) {
        this.reset();
        throw new Error(`Unsupported CWSU protocol version ${version}`);
      }
      const rawType = this.buffer[5]!;
      if (!isKnownFrameType(rawType)) {
        this.reset();
        throw new Error(`Unknown CWSU frame type 0x${rawType.toString(16)}`);
      }
      const length = readU32BE(this.buffer, 6);
      if (length > CWS_USB_MAX_PAYLOAD_BYTES) {
        this.reset();
        throw new Error(`CWSU frame length ${length} exceeds max ${CWS_USB_MAX_PAYLOAD_BYTES}`);
      }
      const total = CWS_USB_HEADER_BYTES + length;
      if (this.buffer.length < total) {
        break;
      }
      const payload = this.buffer.slice(CWS_USB_HEADER_BYTES, total);
      this.buffer =
        this.buffer.length === total ? new Uint8Array(0) : this.buffer.slice(total);
      frames.push({ type: rawType, payload });
    }
    return frames;
  }
}
