import type { DeviceModel } from '@cws/contracts';
import type { UsbDeviceSession } from '@cws/sdk';
import type {
  UsbCapabilities,
  UsbPeripheralCallbacks,
  UsbPeripheralHandle,
} from './usbPeripheralLink';

export type {
  UsbCapabilities,
  UsbPeripheralCallbacks,
  UsbPeripheralHandle,
};

export async function probeUsbCapabilities(): Promise<UsbCapabilities> {
  return {
    platform: 'web',
    tunnelSupported: false,
    transportHint: 'unsupported',
  };
}

export async function startUsbEmulation(
  _model: DeviceModel,
  _spawnSession: () => UsbDeviceSession,
  _callbacks: UsbPeripheralCallbacks,
  _options?: {
    port?: number;
    deviceLabel?: string;
  },
): Promise<UsbPeripheralHandle> {
  throw new Error('pro.usbNativeMissing');
}
