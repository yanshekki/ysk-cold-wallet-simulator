import { execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  ALL_MODELS,
  CWS_USB_PORT,
  USB_FRAME_HELLO,
  UsbTunnelStreamDecoder,
  decodeUsbHello,
  encodeUsbHello,
  buildUsbHello,
  type DeviceModel,
  type UsbHelloPayload,
} from '@cws/contracts';
import type { ScanHit } from './match';
import { loopbackTcpHost, parseUsbTcpTarget } from './origin';

const execFileAsync = promisify(execFile);

export interface UsbmuxdUsbDevice {
  deviceId: number;
  serialNumber: string;
  connectionType: string;
  productId?: number;
}

export interface OpenedUsbStream {
  socket: net.Socket;
  initialChunk: Uint8Array;
  hello?: UsbHelloPayload;
  cleanup?: () => Promise<void>;
}

const USBMUX_HEADER_LEN = 16;
const USBMUX_VERSION_PLIST = 1;
const USBMUX_TYPE_PLIST = 8;

function htons(port: number): number {
  const p = port & 0xffff;
  return ((p & 0xff) << 8) | ((p >>> 8) & 0xff);
}

function encodeUsbmuxPlistPacket(plistXml: string, tag = 1): Buffer {
  const body = Buffer.from(plistXml, 'utf8');
  const header = Buffer.alloc(USBMUX_HEADER_LEN);
  header.writeUInt32LE(USBMUX_HEADER_LEN + body.length, 0);
  header.writeUInt32LE(USBMUX_VERSION_PLIST, 4);
  header.writeUInt32LE(USBMUX_TYPE_PLIST, 8);
  header.writeUInt32LE(tag >>> 0, 12);
  return Buffer.concat([header, body]);
}

function listDevicesPlistXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>MessageType</key><string>ListDevices</string>
  <key>ClientVersionString</key><string>cws-proxy-1.3.1</string>
  <key>ProgName</key><string>cws-proxy</string>
</dict></plist>`;
}

function connectPlistXml(deviceId: number, port: number): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>MessageType</key><string>Connect</string>
  <key>ClientVersionString</key><string>cws-proxy-1.3.1</string>
  <key>ProgName</key><string>cws-proxy</string>
  <key>DeviceID</key><integer>${Math.trunc(deviceId)}</integer>
  <key>PortNumber</key><integer>${htons(port)}</integer>
</dict></plist>`;
}

/** Parse USB entries from a usbmuxd XML plist DeviceList response. */
export function parseUsbmuxdDeviceListXml(xml: string): UsbmuxdUsbDevice[] {
  const results: UsbmuxdUsbDevice[] = [];
  const arrayMatch = xml.match(/<key>\s*DeviceList\s*<\/key>\s*<array>([\s\S]*?)<\/array>/i);
  if (!arrayMatch) {
    return results;
  }
  const inner = arrayMatch[1]!;
  // Each outer entry contains a <key>Properties</key><dict>...</dict>
  const propsRegex = /<key>\s*Properties\s*<\/key>\s*<dict>([\s\S]*?)<\/dict>/gi;
  let match: RegExpExecArray | null;
  while ((match = propsRegex.exec(inner)) !== null) {
    const props = match[1]!;
    const devIdMatch = props.match(/<key>\s*DeviceID\s*<\/key>\s*<integer>\s*(\d+)\s*<\/integer>/i);
    const connMatch = props.match(
      /<key>\s*ConnectionType\s*<\/key>\s*<string>\s*([^<]+?)\s*<\/string>/i,
    );
    const serialMatch = props.match(
      /<key>\s*SerialNumber\s*<\/key>\s*<string>\s*([^<]+?)\s*<\/string>/i,
    );
    const pidMatch = props.match(/<key>\s*ProductID\s*<\/key>\s*<integer>\s*(\d+)\s*<\/integer>/i);
    if (!devIdMatch) {
      continue;
    }
    const connectionType = (connMatch?.[1] ?? 'USB').trim();
    if (connectionType.toUpperCase() !== 'USB') {
      // Ignore Wi-Fi sync entries; only enumerate physically cabled USB iOS devices.
      continue;
    }
    results.push({
      deviceId: Number(devIdMatch[1]),
      serialNumber: (serialMatch?.[1] ?? `ios-${devIdMatch[1]}`).trim(),
      connectionType,
      productId: pidMatch ? Number(pidMatch[1]) : undefined,
    });
  }
  return results;
}

export function parseUsbmuxdResultNumber(xml: string): number {
  const match = xml.match(/<key>\s*Number\s*<\/key>\s*<integer>\s*(-?\d+)\s*<\/integer>/i);
  if (!match) {
    return -1;
  }
  return Number(match[1]);
}

function openUsbmuxdRawSocket(env: NodeJS.ProcessEnv = process.env): net.Socket {
  const custom = env.CWS_USBMUXD_SOCKET?.trim();
  if (custom) {
    if (custom.includes(':')) {
      const [host, portText] = custom.split(':');
      return net.createConnection({ host: host || '127.0.0.1', port: Number(portText) || 27015 });
    }
    return net.createConnection(custom);
  }
  if (process.platform === 'win32') {
    return net.createConnection({ host: '127.0.0.1', port: 27015 });
  }
  return net.createConnection('/var/run/usbmuxd');
}

export function isMacAppSandboxed(env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    process.platform === 'darwin' &&
    Boolean(env.APP_SANDBOX_CONTAINER_ID) &&
    !env.CWS_USBMUXD_SOCKET
  );
}

export async function listUsbmuxdDevices(timeoutMs = 600): Promise<UsbmuxdUsbDevice[]> {
  if (isMacAppSandboxed()) {
    return [];
  }
  if (process.platform !== 'win32' && !process.env.CWS_USBMUXD_SOCKET) {
    if (!fs.existsSync('/var/run/usbmuxd')) {
      return [];
    }
  }
  return new Promise<UsbmuxdUsbDevice[]>((resolve) => {
    let settled = false;
    let buf = Buffer.alloc(0);
    const sock = openUsbmuxdRawSocket();
    const done = (items: UsbmuxdUsbDevice[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      resolve(items);
    };
    const timer = setTimeout(() => done([]), timeoutMs);
    sock.on('error', () => done([]));
    sock.once('connect', () => {
      sock.write(encodeUsbmuxPlistPacket(listDevicesPlistXml(), 1));
    });
    sock.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length < USBMUX_HEADER_LEN) {
        return;
      }
      const packetLen = buf.readUInt32LE(0);
      if (buf.length < packetLen) {
        return;
      }
      const xml = buf.subarray(USBMUX_HEADER_LEN, packetLen).toString('utf8');
      done(parseUsbmuxdDeviceListXml(xml));
    });
  });
}

export async function connectUsbmuxdPort(
  deviceId: number,
  port = CWS_USB_PORT,
  timeoutMs = 1_000,
): Promise<OpenedUsbStream> {
  return new Promise<OpenedUsbStream>((resolve, reject) => {
    let settled = false;
    let buf = Buffer.alloc(0);
    const sock = openUsbmuxdRawSocket();

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      reject(err);
    };

    const timer = setTimeout(() => fail(new Error('usbmuxd connect timed out')), timeoutMs);
    sock.on('error', (err) => fail(err instanceof Error ? err : new Error(String(err))));
    sock.once('close', () => fail(new Error('usbmuxd socket closed before connect result')));
    sock.once('connect', () => {
      sock.write(encodeUsbmuxPlistPacket(connectPlistXml(deviceId, port), 2));
    });

    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length < USBMUX_HEADER_LEN) {
        return;
      }
      const packetLen = buf.readUInt32LE(0);
      if (buf.length < packetLen) {
        return;
      }
      sock.off('data', onData);
      const xml = buf.subarray(USBMUX_HEADER_LEN, packetLen).toString('utf8');
      const rc = parseUsbmuxdResultNumber(xml);
      if (rc !== 0) {
        fail(new Error(`usbmuxd Connect refused (code ${rc})`));
        return;
      }
      const leftover = Uint8Array.from(buf.subarray(packetLen));
      settled = true;
      clearTimeout(timer);
      resolve({ socket: sock, initialChunk: leftover });
    };
    sock.on('data', onData);
  });
}

function resolveAdbBinary(): string | null {
  const fromEnv = process.env.CWS_ADB_PATH?.trim();
  if (fromEnv && fs.existsSync(fromEnv)) {
    return fromEnv;
  }
  const home = os.homedir();
  const bundledDir = path.dirname(process.execPath);
  const candidates = [
    path.join(bundledDir, 'adb'),
    '/opt/homebrew/bin/adb',
    '/usr/local/bin/adb',
    '/usr/bin/adb',
    path.join(home, 'Library/Android/sdk/platform-tools/adb'),
    path.join(home, 'Android/Sdk/platform-tools/adb'),
  ];
  for (const bin of candidates) {
    if (fs.existsSync(bin)) {
      return bin;
    }
  }
  return 'adb';
}

/** Keep only ADB rows that `adb devices -l` marks as a USB transport. */
export function parseAdbUsbSerials(stdout: string): string[] {
  const serials: string[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('List of devices') || line.startsWith('*')) {
      continue;
    }
    const parts = line.split(/\s+/);
    if (parts.length < 2 || parts[1] !== 'device') {
      continue;
    }
    if (!/\busb:/.test(line)) {
      continue;
    }
    serials.push(parts[0]!);
  }
  return serials;
}

export function matchUsbmuxdSerial<T extends { serialNumber: string }>(
  devices: readonly T[],
  serial: string,
): T | undefined {
  return devices.find((device) => device.serialNumber === serial);
}

export async function listAdbUsbSerials(timeoutMs = 800): Promise<string[]> {
  if (isMacAppSandboxed()) {
    return [];
  }
  const adb = resolveAdbBinary();
  if (!adb) {
    return [];
  }
  try {
    const { stdout } = await execFileAsync(adb, ['devices', '-l'], { timeout: timeoutMs });
    return parseAdbUsbSerials(stdout);
  } catch {
    return [];
  }
}

export async function connectAdbPort(
  serial: string,
  remotePort = CWS_USB_PORT,
  timeoutMs = 1_200,
): Promise<OpenedUsbStream> {
  const adb = resolveAdbBinary() ?? 'adb';
  const { stdout } = await execFileAsync(
    adb,
    ['-s', serial, 'forward', 'tcp:0', `tcp:${remotePort}`],
    { timeout: timeoutMs },
  );
  const localPort = Number(stdout.trim().split(/\s+/).pop());
  if (!Number.isFinite(localPort) || localPort <= 0) {
    throw new Error(`adb forward did not return a local TCP port (${stdout.trim()})`);
  }
  const cleanup = async () => {
    await execFileAsync(adb, ['-s', serial, 'forward', '--remove', `tcp:${localPort}`], {
      timeout: 600,
    }).catch(() => undefined);
  };
  try {
    const opened = await connectLocalTcp('127.0.0.1', localPort, timeoutMs);
    return { ...opened, cleanup };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

export async function connectLocalTcp(
  host: string,
  port: number,
  timeoutMs = 500,
): Promise<OpenedUsbStream> {
  return new Promise<OpenedUsbStream>((resolve, reject) => {
    let settled = false;
    const sock = net.createConnection({ host, port });
    sock.setNoDelay(true);
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      sock.destroy();
      reject(new Error(`TCP ${host}:${port} timed out`));
    }, timeoutMs);
    sock.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      reject(err);
    });
    sock.once('connect', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ socket: sock, initialChunk: new Uint8Array(0) });
    });
  });
}

export async function readHelloFromStream(
  opened: OpenedUsbStream,
  timeoutMs = 600,
): Promise<{ stream: OpenedUsbStream; hello: UsbHelloPayload }> {
  const decoder = new UsbTunnelStreamDecoder();
  if (opened.initialChunk.length > 0) {
    const early = decoder.push(opened.initialChunk);
    const helloFrame = early.find((f) => f.type === USB_FRAME_HELLO);
    if (helloFrame) {
      const hello = decodeUsbHello(helloFrame.payload);
      return {
        stream: { ...opened, initialChunk: new Uint8Array(0), hello },
        hello,
      };
    }
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const { socket } = opened;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.off('data', onData);
      socket.destroy();
      void opened.cleanup?.();
      reject(err);
    };
    const timer = setTimeout(() => fail(new Error('Timed out waiting for CWS USB HELLO')), timeoutMs);
    // Nudge the phone in case this socket reused a pre-forwarded listener
    const probeModel = ALL_MODELS[0]!;
    socket.write(Buffer.from(encodeUsbHello(buildUsbHello(probeModel, { platform: 'desktop' }))));

    const onData = (chunk: Buffer) => {
      try {
        const frames = decoder.push(Uint8Array.from(chunk));
        const helloFrame = frames.find((f) => f.type === USB_FRAME_HELLO);
        if (!helloFrame) {
          return;
        }
        const hello = decodeUsbHello(helloFrame.payload);
        settled = true;
        clearTimeout(timer);
        socket.off('data', onData);
        resolve({
          stream: { ...opened, initialChunk: new Uint8Array(0), hello },
          hello,
        });
      } catch (err) {
        fail(err instanceof Error ? err : new Error(String(err)));
      }
    };
    socket.on('error', (err) => fail(err instanceof Error ? err : new Error(String(err))));
    socket.once('close', () => fail(new Error('USB stream closed before HELLO')));
    socket.on('data', onData);
  });
}

export function isUsbTargetId(id: string | null | undefined): boolean {
  return typeof id === 'string' && id.startsWith('usb:');
}

function modelFromHello(hello: UsbHelloPayload): DeviceModel | undefined {
  return ALL_MODELS.find((m) => m.id === hello.modelId);
}

function scanHitFromHello(id: string, transportBadge: string, hello: UsbHelloPayload): ScanHit | null {
  const model = modelFromHello(hello);
  if (!model) {
    return null;
  }
  const label = hello.deviceLabel ? `${hello.deviceLabel} · ${model.name}` : model.name;
  return {
    id,
    name: `⚡ ${label} (${transportBadge})`,
    rssi: 0,
    services: [model.serviceUUID],
  };
}

export async function probeAllUsbPhones(port = CWS_USB_PORT): Promise<ScanHit[]> {
  if (process.env.CWS_DISABLE_USB === '1') {
    return [];
  }
  const hits: ScanHit[] = [];

  // 1. iOS physical USB via usbmuxd
  const iosDevices = await listUsbmuxdDevices().catch(() => []);
  for (const dev of iosDevices) {
    try {
      const raw = await connectUsbmuxdPort(dev.deviceId, port, 550);
      const { stream, hello } = await readHelloFromStream(raw, 550);
      stream.socket.destroy();
      const hit = scanHitFromHello(`usb:ios:${dev.serialNumber}`, 'iOS USB', hello);
      if (hit) {
        hits.push(hit);
      }
    } catch {
      // CWS USB mode is not active on this iPhone
    }
  }

  // 2. Android physical USB via ADB
  const androidSerials = await listAdbUsbSerials().catch(() => []);
  for (const serial of androidSerials) {
    try {
      const raw = await connectAdbPort(serial, port, 700);
      const { stream, hello } = await readHelloFromStream(raw, 550);
      stream.socket.destroy();
      await stream.cleanup?.();
      const hit = scanHitFromHello(`usb:android:${serial}`, 'Android USB', hello);
      if (hit) {
        hits.push(hit);
      }
    } catch {
      // CWS USB mode is not active on this Android device
    }
  }

  // 3. Direct TCP tunnel fallback (macOS sandbox forwarder / custom CWS_USB_TCP)
  const customTcp = process.env.CWS_USB_TCP?.trim();
  const probeTcpTarget = customTcp || (hits.length === 0 ? `127.0.0.1:${port}` : '');
  if (probeTcpTarget) {
    const [hostPart, portPart] = probeTcpTarget.split(':');
    const tcpHost = hostPart || '127.0.0.1';
    const tcpPort = Number(portPart) || port;
    if (!loopbackTcpHost(tcpHost)) {
      return hits;
    }
    try {
      const raw = await connectLocalTcp(tcpHost, tcpPort, 300);
      const { stream, hello } = await readHelloFromStream(raw, 450);
      stream.socket.destroy();
      const badge = hello.platform === 'android' ? 'Android USB' : 'iOS USB';
      const hit = scanHitFromHello(`usb:tcp:${tcpHost}:${tcpPort}`, badge, hello);
      if (hit) {
        hits.push(hit);
      }
    } catch {
      // No localhost USB forwarder active
    }
  }

  return hits;
}

export async function connectUsbTargetSocket(
  targetId: string,
  port = CWS_USB_PORT,
): Promise<OpenedUsbStream> {
  if (targetId.startsWith('usb:ios:')) {
    const serial = targetId.slice('usb:ios:'.length);
    const devices = await listUsbmuxdDevices(900);
    const match = matchUsbmuxdSerial(devices, serial);
    if (!match) {
      throw new Error(`iOS USB device ${serial} is not connected to usbmuxd`);
    }
    return connectUsbmuxdPort(match.deviceId, port, 1_200);
  }

  if (targetId.startsWith('usb:android:')) {
    const serial = targetId.slice('usb:android:'.length);
    if (serial.includes(':')) {
      throw new Error(`Android USB serial must be a USB transport (${serial})`);
    }
    return connectAdbPort(serial, port, 1_500);
  }

  if (targetId.startsWith('usb:tcp:')) {
    const parsed = parseUsbTcpTarget(targetId, port);
    if (!parsed || !loopbackTcpHost(parsed.host)) {
      throw new Error('usb tcp host must be loopback');
    }
    return connectLocalTcp(parsed.host, parsed.port, 1_000);
  }

  throw new Error(`Unsupported USB target id: ${targetId}`);
}

export async function openUsbTargetStream(
  targetId: string,
  port = CWS_USB_PORT,
): Promise<{ stream: OpenedUsbStream; hello: UsbHelloPayload }> {
  const raw = await connectUsbTargetSocket(targetId, port);
  return readHelloFromStream(raw, 1_000);
}
