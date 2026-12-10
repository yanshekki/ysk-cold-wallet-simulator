import type { DeviceModel } from '@cws/contracts';
import type { UsbDeviceSession } from '@cws/sdk';
import {
  evaluateUsbReadiness,
  getUsbReadinessAlertKeys,
  type UsbCapabilities,
  type UsbPeripheralCallbacks,
  type UsbPeripheralHandle,
  type UsbPrerequisites,
  type UsbReadinessAlertKeys,
  type UsbReadinessStatus,
} from './usbPeripheralLink';

export {
  evaluateUsbReadiness,
  getUsbReadinessAlertKeys,
  type UsbCapabilities,
  type UsbPeripheralCallbacks,
  type UsbPeripheralHandle,
  type UsbPrerequisites,
  type UsbReadinessAlertKeys,
  type UsbReadinessStatus,
};

export async function probeUsbCapabilities(): Promise<UsbCapabilities> {
  return {
    platform: 'web',
    tunnelSupported: false,
    transportHint: 'unsupported',
    developerOptionsEnabled: true,
    usbDebuggingEnabled: true,
  };
}

export async function checkUsbPrerequisites(): Promise<UsbPrerequisites> {
  return {
    platform: 'web',
    developerOptionsEnabled: true,
    usbDebuggingEnabled: true,
  };
}

export async function openUsbDeveloperSettings(): Promise<boolean> {
  return false;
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
