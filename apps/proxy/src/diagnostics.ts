import fs from 'node:fs';
import type { ProxyStatus } from './status';

export type DiagnosticLevel = 'ok' | 'warn' | 'error';

export type DiagnosticItem = {
  id: 'bluetooth' | 'hid' | 'ipc' | 'trezord';
  level: DiagnosticLevel;
  code: string;
  detail: string;
  remediation: string | null;
};

export type ProxyDiagnostics = {
  platform: NodeJS.Platform;
  arch: string;
  nodeVersion: string;
  uiPort: number;
  trezordPort: number;
  skipHid: boolean;
  nativeOk: boolean;
  macAppManaged: boolean;
  ipcProtected: boolean;
  uhidStatus: 'ok' | 'missing' | 'eacces' | 'n/a';
  items: DiagnosticItem[];
};

function checkSocketSecure(socketPath: string | undefined): { exists: boolean; mode0600: boolean } {
  if (!socketPath) {
    return { exists: false, mode0600: false };
  }
  try {
    const stat = fs.statSync(socketPath);
    const mode = stat.mode & 0o777;
    // Allow 0600 or 0700 owner-only permissions
    return { exists: true, mode0600: (mode & 0o077) === 0 };
  } catch {
    return { exists: false, mode0600: false };
  }
}

function checkLinuxUhid(): 'ok' | 'missing' | 'eacces' {
  try {
    fs.accessSync('/dev/uhid', fs.constants.F_OK);
  } catch {
    return 'missing';
  }
  try {
    fs.accessSync('/dev/uhid', fs.constants.R_OK | fs.constants.W_OK);
    return 'ok';
  } catch {
    return 'eacces';
  }
}

export function collectDiagnostics(opts: {
  status: ProxyStatus;
  uiPort: number;
  trezordPort: number;
  skipHid: boolean;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}): ProxyDiagnostics {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const bleSock = env.CWS_BLE_SOCKET?.trim();
  const hidSock = env.CWS_HID_SOCKET?.trim();
  const ipcToken = Boolean(env.CWS_IPC_TOKEN?.trim());
  const macAppManaged = platform === 'darwin' && Boolean(bleSock && hidSock);
  const bleCheck = checkSocketSecure(bleSock);
  const hidCheck = checkSocketSecure(hidSock);

  const uhidStatus = platform === 'linux' ? checkLinuxUhid() : 'n/a';
  const ipcProtected = macAppManaged
    ? bleCheck.mode0600 && hidCheck.mode0600 && ipcToken
    : true;

  const items: DiagnosticItem[] = [];

  // 1. Bluetooth Central
  if (macAppManaged) {
    items.push({
      id: 'bluetooth',
      level: bleCheck.exists ? 'ok' : 'error',
      code: bleCheck.exists ? 'corebluetooth_ready' : 'ble_socket_missing',
      detail: bleCheck.exists
        ? 'CoreBluetooth IPC bridge connected'
        : `CoreBluetooth socket unavailable (${bleSock})`,
      remediation: bleCheck.exists
        ? null
        : 'Restart CWS Proxy.app and allow Bluetooth access in macOS System Settings → Privacy & Security → Bluetooth.',
    });
  } else if (opts.status.nativeOk) {
    items.push({
      id: 'bluetooth',
      level: 'ok',
      code: 'native_ble_ready',
      detail: 'Native BLE central module (@cws/native-proxy) loaded',
      remediation: null,
    });
  } else {
    items.push({
      id: 'bluetooth',
      level: 'error',
      code: 'native_missing',
      detail: 'Native BLE module (@cws/native-proxy) is not built',
      remediation: 'yarn workspace @cws/native-proxy build',
    });
  }

  // 2. Virtual USB HID
  if (opts.skipHid) {
    items.push({
      id: 'hid',
      level: 'warn',
      code: 'hid_skipped',
      detail: 'Virtual USB HID disabled (BLE-only lab mode)',
      remediation: 'Enable Virtual USB HID in Settings to expose devices to Chrome WebHID or Ledger Live.',
    });
  } else if (platform === 'darwin') {
    if (macAppManaged && hidCheck.exists) {
      items.push({
        id: 'hid',
        level: opts.status.hid === 'failed' ? 'error' : 'ok',
        code: opts.status.hid === 'failed' ? 'hid_entitlement_error' : 'macos_virtual_hid_ready',
        detail:
          opts.status.hid === 'failed'
            ? opts.status.hidError || 'CoreHID VirtualHIDDevice failed to activate'
            : 'CoreHID VirtualHIDDevice socket ready',
        remediation:
          opts.status.hid === 'failed'
            ? 'Ensure CWS Proxy.app is signed with com.apple.developer.hid.virtual.device and Input Monitoring is allowed.'
            : null,
      });
    } else {
      items.push({
        id: 'hid',
        level: 'warn',
        code: 'macos_cli_no_hid',
        detail: 'Running outside signed CWS Proxy.app (macOS VirtualHIDDevice requires app bundle)',
        remediation: 'Open CWS Proxy.app on macOS for Chrome WebHID / desktop wallet USB emulation.',
      });
    }
  } else if (platform === 'linux') {
    if (uhidStatus === 'ok') {
      items.push({
        id: 'hid',
        level: 'ok',
        code: 'linux_uhid_ready',
        detail: '/dev/uhid is present and writable',
        remediation: null,
      });
    } else if (uhidStatus === 'eacces') {
      items.push({
        id: 'hid',
        level: 'error',
        code: 'linux_uhid_permission',
        detail: '/dev/uhid permission denied (missing udev rule or plugdev group)',
        remediation:
          'sudo cp apps/proxy/udev/99-cws-uhid.rules /etc/udev/rules.d/ && sudo udevadm control --reload-rules && sudo udevadm trigger',
      });
    } else {
      items.push({
        id: 'hid',
        level: 'error',
        code: 'linux_uhid_missing',
        detail: '/dev/uhid kernel device not found',
        remediation: 'sudo modprobe uhid',
      });
    }
  } else {
    items.push({
      id: 'hid',
      level: 'warn',
      code: 'hid_unsupported_os',
      detail: `Virtual USB HID is not supported on ${platform}`,
      remediation: 'Use macOS (CWS Proxy.app) or Linux (/dev/uhid) for Virtual USB HID.',
    });
  }

  // 3. IPC & Loopback Security
  items.push({
    id: 'ipc',
    level: ipcProtected ? 'ok' : 'warn',
    code: ipcProtected ? 'loopback_ipc_hardened' : 'ipc_legacy_socket',
    detail: macAppManaged
      ? ipcProtected
        ? '127.0.0.1 origin guard + 0600 per-PID socket + IPC token active'
        : '127.0.0.1 origin guard active (Unix socket missing 0600 or IPC token)'
      : `127.0.0.1:${opts.uiPort} loopback host & X-CWS-Proxy CSRF guard active`,
    remediation: null,
  });

  // 4. Trezor Bridge (trezord)
  items.push({
    id: 'trezord',
    level: 'ok',
    code: opts.status.trezord ? 'trezord_listening' : 'trezord_standby',
    detail: opts.status.trezord
      ? `Active on ${opts.status.trezord}`
      : `Standby on 127.0.0.1:${opts.trezordPort} (starts automatically on Trezor THP session)`,
    remediation: null,
  });

  return {
    platform,
    arch: process.arch,
    nodeVersion: process.version,
    uiPort: opts.uiPort,
    trezordPort: opts.trezordPort,
    skipHid: opts.skipHid,
    nativeOk: opts.status.nativeOk,
    macAppManaged,
    ipcProtected,
    uhidStatus,
    items,
  };
}
