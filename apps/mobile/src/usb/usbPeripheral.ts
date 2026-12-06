import { Platform } from 'react-native';
import type { DeviceModel, UsbPhonePlatform } from '@cws/contracts';
import type { UsbDeviceSession } from '@cws/sdk';
import {
  addUsbClientStateListener,
  addUsbTunnelDataListener,
  probeUsbCapabilities,
  sendUsbTunnelData,
  startUsbTunnelServer,
  stopUsbTunnelServer,
} from '../../modules/cws-usb-gadget/src';
import {
  startUsbLink,
  type UsbCapabilities,
  type UsbNativeDriver,
  type UsbPeripheralCallbacks,
  type UsbPeripheralHandle,
} from './usbPeripheralLink';

export {
  probeUsbCapabilities,
  type UsbCapabilities,
  type UsbPeripheralCallbacks,
  type UsbPeripheralHandle,
};

const nativeDriver: UsbNativeDriver = {
  probeCapabilities: probeUsbCapabilities,
  startTunnelServer: startUsbTunnelServer,
  sendTunnelData: sendUsbTunnelData,
  stopTunnelServer: stopUsbTunnelServer,
  addClientStateListener: addUsbClientStateListener,
  addTunnelDataListener: addUsbTunnelDataListener,
};

function currentUsbPlatform(): UsbPhonePlatform {
  if (Platform.OS === 'android') return 'android';
  if (Platform.OS === 'ios') return 'ios';
  return 'desktop';
}

export async function startUsbEmulation(
  model: DeviceModel,
  spawnSession: () => UsbDeviceSession,
  callbacks: UsbPeripheralCallbacks,
  options?: {
    port?: number;
    deviceLabel?: string;
  },
): Promise<UsbPeripheralHandle> {
  return startUsbLink(model, spawnSession, callbacks, nativeDriver, {
    ...options,
    platform: currentUsbPlatform(),
  });
}
