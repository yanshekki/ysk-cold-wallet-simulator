import { EventEmitter, requireOptionalNativeModule } from 'expo-modules-core';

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

type NativeCwsUsbGadgetModule = {
  probeCapabilities(): Promise<UsbCapabilities>;
  checkPrerequisites?(): Promise<UsbPrerequisites>;
  openDeveloperSettings?(): Promise<boolean>;
  startTunnelServer(port: number): Promise<UsbTunnelServerInfo>;
  sendTunnelData(base64: string): Promise<boolean>;
  stopTunnelServer(): Promise<void>;
};

const nativeModule = requireOptionalNativeModule<NativeCwsUsbGadgetModule>('CwsUsbGadget');
const emitter = nativeModule ? new EventEmitter(nativeModule as never) : null;

export function isNativeUsbModuleAvailable(): boolean {
  return nativeModule !== null;
}

export async function probeUsbCapabilities(): Promise<UsbCapabilities> {
  if (!nativeModule) {
    return {
      platform: 'web',
      tunnelSupported: false,
      transportHint: 'unsupported',
      developerOptionsEnabled: true,
      usbDebuggingEnabled: true,
    };
  }
  return nativeModule.probeCapabilities();
}

export async function checkUsbPrerequisites(): Promise<UsbPrerequisites> {
  if (!nativeModule) {
    return {
      platform: 'web',
      developerOptionsEnabled: true,
      usbDebuggingEnabled: true,
    };
  }
  if (typeof nativeModule.checkPrerequisites === 'function') {
    return nativeModule.checkPrerequisites();
  }
  const caps = await nativeModule.probeCapabilities();
  return {
    platform: caps.platform,
    developerOptionsEnabled: caps.developerOptionsEnabled ?? true,
    usbDebuggingEnabled: caps.usbDebuggingEnabled ?? true,
  };
}

export async function openUsbDeveloperSettings(): Promise<boolean> {
  if (!nativeModule || typeof nativeModule.openDeveloperSettings !== 'function') {
    return false;
  }
  return nativeModule.openDeveloperSettings();
}

export async function startUsbTunnelServer(port: number): Promise<UsbTunnelServerInfo> {
  if (!nativeModule) {
    throw new Error('pro.usbNativeMissing');
  }
  return nativeModule.startTunnelServer(port);
}

export async function sendUsbTunnelData(base64: string): Promise<boolean> {
  if (!nativeModule) {
    return false;
  }
  return nativeModule.sendTunnelData(base64);
}

export async function stopUsbTunnelServer(): Promise<void> {
  if (!nativeModule) {
    return;
  }
  await nativeModule.stopTunnelServer();
}

export function addUsbClientStateListener(
  listener: (event: UsbClientStateEvent) => void,
): () => void {
  if (!emitter) {
    return () => undefined;
  }
  const sub = (emitter as { addListener: (name: string, cb: (e: UsbClientStateEvent) => void) => { remove(): void } })
    .addListener('onClientStateChanged', listener);
  return () => sub.remove();
}

export function addUsbTunnelDataListener(
  listener: (event: UsbBinaryDataEvent) => void,
): () => void {
  if (!emitter) {
    return () => undefined;
  }
  const sub = (emitter as { addListener: (name: string, cb: (e: UsbBinaryDataEvent) => void) => { remove(): void } })
    .addListener('onTunnelData', listener);
  return () => sub.remove();
}
