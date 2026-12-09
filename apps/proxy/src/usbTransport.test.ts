import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { mnemonicToEntropy } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import {
  ALL_MODELS,
  USB_FRAME_HELLO,
  USB_FRAME_HID_REPORT,
  USB_FRAME_PING,
  UsbTunnelStreamDecoder,
  buildUsbHello,
  encodeUsbHello,
  encodeUsbHidReport,
  encodeUsbPong,
  type ConfirmationPort,
  type DeviceModel,
} from '@cws/contracts';
import {
  LedgerProtocolHandler,
  UsbBleProxy,
  splitFramedPackets,
  unwrapHidReports,
  wrapHidApdu,
} from '@cws/protocol-ledger';
import {
  MessageType as OneKeyMessageType,
  OneKeyUsbBleBridge,
  OneKeyV1ProtocolHandler,
  decodeUsbV1,
  encodeUsbV1,
  splitOneKeyV1,
} from '@cws/protocol-onekey';
import {
  MessageType as TrezorMessageType,
  TrezorThpProtocolHandler,
  UsbHidReassembler,
  bytesToHex,
  encodeUsbProtobuf,
  unwrapUsbHidReports,
  wrapUsbHid,
} from '@cws/protocol-trezor';
import { runProxy, type ProxyIo } from './daemon';
import type { LabHandle } from './lab';
import { memoryHidPair } from './ports';
import { createStatusBus } from './status';
import {
  connectUsbmuxdPort,
  listUsbmuxdDevices,
  parseUsbmuxdDeviceListXml,
  parseUsbmuxdResultNumber,
  readHelloFromStream,
} from './usbMux';
import { withUsbDiscovery } from './usbTransport';

const TEST_ENTROPY = mnemonicToEntropy(
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
  wordlist,
);

const autoConfirm: ConfirmationPort = {
  async confirm() {
    return true;
  },
  async getPassphrase() {
    return '';
  },
};

function startSimulatedUsbPhoneServer(model: DeviceModel): Promise<{
  port: number;
  close(): Promise<void>;
}> {
  const ledger =
    model.protocol === 'ledger-apdu'
      ? new LedgerProtocolHandler({
          model,
          confirmation: autoConfirm,
          slotId: 'e2e-slot',
          entropy: TEST_ENTROPY,
          mtu: 153,
        })
      : null;
  const ledgerBridge = ledger ? new UsbBleProxy(153) : null;

  const trezor =
    model.protocol === 'thp'
      ? new TrezorThpProtocolHandler({
          model,
          confirmation: autoConfirm,
          slotId: 'e2e-slot',
          entropy: TEST_ENTROPY,
        })
      : null;
  const trezorUsb = trezor ? new UsbHidReassembler() : null;

  const onekey =
    model.protocol === 'onekey-v1' || model.protocol === 'onekey-v2'
      ? new OneKeyV1ProtocolHandler({
          model,
          confirmation: autoConfirm,
          slotId: 'e2e-slot',
          entropy: TEST_ENTROPY,
          mtu: 180,
        })
      : null;
  const onekeyBridge = onekey
    ? new OneKeyUsbBleBridge(model.protocol === 'onekey-v2' ? 'onekey-v2' : 'onekey-v1', 180)
    : null;

  const sockets = new Set<net.Socket>();
  const server = net.createServer((sock) => {
    sockets.add(sock);
    sock.on('error', () => {});
    sock.once('close', () => sockets.delete(sock));
    sock.setNoDelay(true);
    const decoder = new UsbTunnelStreamDecoder();
    const sendHello = () => {
      const hello = buildUsbHello(model, {
        platform: 'ios',
        deviceLabel: 'iPhone 16 Pro',
      });
      sock.write(Buffer.from(encodeUsbHello(hello)));
    };
    sendHello();

    let queue = Promise.resolve();
    sock.on('data', (chunk: Buffer) => {
      queue = queue.then(async () => {
        const frames = decoder.push(Uint8Array.from(chunk));
        for (const frame of frames) {
          if (frame.type === USB_FRAME_PING) {
            sock.write(Buffer.from(encodeUsbPong(frame.payload)));
            continue;
          }
          if (frame.type === USB_FRAME_HELLO) {
            sendHello();
            continue;
          }
          if (frame.type !== USB_FRAME_HID_REPORT) {
            continue;
          }
          const report = frame.payload;
          if (ledger && ledgerBridge) {
            const pkts = ledgerBridge.pushHid(report);
            if (!pkts) continue;
            let reply: Uint8Array | null = null;
            for (const p of pkts) {
              const out = await ledger.handleWrite(p);
              if (out) reply = out;
            }
            if (!reply) continue;
            for (const piece of splitFramedPackets(reply, 153)) {
              const outReports = ledgerBridge.pushBle(piece);
              if (outReports) {
                for (const r of outReports) {
                  sock.write(Buffer.from(encodeUsbHidReport(r)));
                }
              }
            }
          } else if (trezor && trezorUsb) {
            const msg = trezorUsb.push(report);
            if (!msg) continue;
            const reply = await trezor.handleUsbMessage(msg.type, msg.payload);
            if (!reply) continue;
            for (const r of wrapUsbHid(reply.type, reply.payload)) {
              sock.write(Buffer.from(encodeUsbHidReport(r)));
            }
          } else if (onekey && onekeyBridge) {
            const pkts = onekeyBridge.pushHid(report);
            if (!pkts) continue;
            for (const p of pkts) {
              const reply = await onekey.handleWrite(p);
              if (!reply) continue;
              const pieces = model.protocol === 'onekey-v2' ? [reply] : splitOneKeyV1(reply, 180);
              for (const piece of pieces) {
                const outReports = onekeyBridge.pushBle(piece);
                if (outReports) {
                  for (const r of outReports) {
                    sock.write(Buffer.from(encodeUsbHidReport(r)));
                  }
                }
              }
            }
          }
        }
      });
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as net.AddressInfo;
      resolve({
        port: addr.port,
        close: () =>
          new Promise<void>((done) => {
            for (const s of sockets) s.destroy();
            server.close(() => done());
          }),
      });
    });
  });
}

afterEach(() => {
  delete process.env.CWS_USB_TCP;
  delete process.env.CWS_USBMUXD_SOCKET;
  delete process.env.CWS_HID_SOCKET;
  delete process.env.CWS_BLE_SOCKET;
  delete process.env.APP_SANDBOX_CONTAINER_ID;
});

describe('usbmuxd plist parser', () => {
  it('extracts physical USB iOS devices and ignores Network Wi-Fi sync entries', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>DeviceList</key>
  <array>
    <dict>
      <key>DeviceID</key><integer>4</integer>
      <key>MessageType</key><string>Attached</string>
      <key>Properties</key>
      <dict>
        <key>ConnectionType</key><string>USB</string>
        <key>DeviceID</key><integer>4</integer>
        <key>ProductID</key><integer>4776</integer>
        <key>SerialNumber</key><string>00008130-001A2B3C4D5E6F</string>
      </dict>
    </dict>
    <dict>
      <key>DeviceID</key><integer>9</integer>
      <key>MessageType</key><string>Attached</string>
      <key>Properties</key>
      <dict>
        <key>ConnectionType</key><string>Network</string>
        <key>DeviceID</key><integer>9</integer>
        <key>SerialNumber</key><string>WIFI-ONLY-DEVICE</string>
      </dict>
    </dict>
  </array>
</dict></plist>`;
    const devices = parseUsbmuxdDeviceListXml(xml);
    expect(devices).toEqual([
      {
        deviceId: 4,
        serialNumber: '00008130-001A2B3C4D5E6F',
        connectionType: 'USB',
        productId: 4776,
      },
    ]);
    expect(parseUsbmuxdResultNumber('<dict><key>Number</key><integer>0</integer></dict>')).toBe(0);
    expect(parseUsbmuxdResultNumber('<dict><key>Number</key><integer>3</integer></dict>')).toBe(3);
  });

  it('connects over a live mock usbmuxd server with coalesced Result=0 + CWSU HELLO bytes and respects Mac App Sandbox guard', async () => {
    const model = ALL_MODELS.find((m) => m.id === 'stax')!;
    const helloBytes = encodeUsbHello(buildUsbHello(model, { platform: 'ios', deviceLabel: 'Stax Test' }));

    function packUsbmuxXml(xml: string, tag = 1): Buffer {
      const body = Buffer.from(xml, 'utf8');
      const hdr = Buffer.alloc(16);
      hdr.writeUInt32LE(16 + body.length, 0);
      hdr.writeUInt32LE(1, 4);
      hdr.writeUInt32LE(8, 8);
      hdr.writeUInt32LE(tag, 12);
      return Buffer.concat([hdr, body]);
    }

    const muxServer = net.createServer((sock) => {
      sock.on('error', () => {});
      let buf = Buffer.alloc(0);
      sock.on('data', (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        if (buf.length < 16) return;
        const total = buf.readUInt32LE(0);
        if (buf.length < total) return;
        const xml = buf.subarray(16, total).toString('utf8');
        buf = buf.subarray(total);
        if (xml.includes('ListDevices')) {
          sock.write(
            packUsbmuxXml(`<plist version="1.0"><dict><key>DeviceList</key><array><dict><key>Properties</key><dict><key>DeviceID</key><integer>7</integer><key>ConnectionType</key><string>USB</string><key>SerialNumber</key><string>UDID-STAX-007</string></dict></dict></array></dict></plist>`),
          );
        } else if (xml.includes('Connect')) {
          const resultPkt = packUsbmuxXml(`<plist version="1.0"><dict><key>MessageType</key><string>Result</string><key>Number</key><integer>0</integer></dict></plist>`, 2);
          // Coalesce Result=0 and immediate CWSU HELLO in a single TCP write!
          sock.write(Buffer.concat([resultPkt, Buffer.from(helloBytes)]));
        }
      });
    });

    await new Promise<void>((resolve) => muxServer.listen(0, '127.0.0.1', () => resolve()));
    const muxPort = (muxServer.address() as net.AddressInfo).port;
    process.env.CWS_USBMUXD_SOCKET = `127.0.0.1:${muxPort}`;

    try {
      const listed = await listUsbmuxdDevices();
      expect(listed).toEqual([
        { deviceId: 7, serialNumber: 'UDID-STAX-007', connectionType: 'USB', productId: undefined },
      ]);

      const raw = await connectUsbmuxdPort(7, 21326);
      const { stream, hello } = await readHelloFromStream(raw);
      expect(hello.modelId).toBe('stax');
      expect(hello.vendorId).toBe(0x2c97);
      expect(hello.productId).toBe(0x6001);
      stream.socket.destroy();

      // When APP_SANDBOX_CONTAINER_ID is set (Mac App Store sandbox) without explicit override, usbmuxd is skipped cleanly;
      // non-sandboxed Direct DMG builds (CWS_HID_SOCKET + CWS_BLE_SOCKET without APP_SANDBOX_CONTAINER_ID) still access usbmuxd directly.
      process.env.CWS_HID_SOCKET = '/tmp/mock-hid.sock';
      process.env.CWS_BLE_SOCKET = '/tmp/mock-ble.sock';
      expect(await listUsbmuxdDevices()).toEqual([
        { deviceId: 7, serialNumber: 'UDID-STAX-007', connectionType: 'USB', productId: undefined },
      ]);

      delete process.env.CWS_USBMUXD_SOCKET;
      process.env.APP_SANDBOX_CONTAINER_ID = 'hk.ysk.cws.proxy';
      if (process.platform === 'darwin') {
        expect(await listUsbmuxdDevices()).toEqual([]);
      }
    } finally {
      await new Promise<void>((resolve) => muxServer.close(() => resolve()));
    }
  });
});

describe('End-to-end Wired USB CWS Proxy (Ledger, Trezor + trezord, OneKey)', () => {
  it('bridges Ledger Nano X over wired USB even when Bluetooth hardware is absent, including WebHID & Raw APDU Lab', async () => {
    const model = ALL_MODELS.find((m) => m.id === 'nano-x')!;
    const phone = await startSimulatedUsbPhoneServer(model);
    process.env.CWS_USB_TCP = `127.0.0.1:${phone.port}`;

    const hidPair = memoryHidPair();
    let labHandle: LabHandle | undefined;
    const status = createStatusBus(true);
    const abort = new AbortController();

    const baseIo: ProxyIo = {
      async scan() {
        throw new Error('Bluetooth adapter unavailable');
      },
      async openBle() {
        throw new Error('BLE should not be called for usb:* target');
      },
      createHid: () => hidPair.gadget,
      async askPairingCode() {
        throw new Error('No pairing code expected');
      },
    };
    const io = withUsbDiscovery(baseIo, () => undefined);

    // Verify a hung D-Bus / BlueZ scan on a Bluetooth-less Linux VM never blocks USB discovery indefinitely
    const hungBleIo = withUsbDiscovery(
      { ...baseIo, scan: () => new Promise(() => {}) },
      () => undefined,
    );
    const usbOnlyHits = await hungBleIo.scan([], 50);
    expect(usbOnlyHits).toHaveLength(1);
    expect(usbOnlyHits[0]!.id).toContain('usb:');

    const loop = runProxy(io, () => undefined, abort.signal, {
      status,
      trezordPort: 0,
      labSlot: {
        set(h) {
          labHandle = h;
        },
      },
    });

    try {
      // Wait for HID + Lab to come up
      for (let i = 0; i < 40 && (!labHandle || status.snapshot().hid !== 'up'); i += 1) {
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(status.snapshot().hid).toBe('up');
      expect(status.snapshot().vendorId).toBe(0x2c97);
      expect(status.snapshot().productId).toBe(0x4001);
      expect(status.snapshot().mtu).toBe(64);
      expect(status.snapshot().phoneName).toContain('USB');

      // 1. Exchange 64-byte WebHID APDU through host HidPort
      const hostReplies: Uint8Array[] = [];
      const offHost = hidPair.host.onInput((r) => hostReplies.push(r));
      for (const r of wrapHidApdu(Uint8Array.of(0xb0, 0x01, 0x00, 0x00, 0x00))) {
        hidPair.host.write(r);
      }
      for (let i = 0; i < 30 && hostReplies.length === 0; i += 1) {
        await new Promise((r) => setTimeout(r, 20));
      }
      offHost();
      expect(hostReplies.length).toBeGreaterThan(0);
      expect(unwrapHidReports(hostReplies).payload.slice(-2)).toEqual(Uint8Array.of(0x90, 0x00));

      // 2. Run Raw APDU via CWS Proxy Workbench LabHandle over the same USB tunnel
      const rawOut = await labHandle!.runRawApdu('B0 01 00 00 00');
      expect(rawOut.toLowerCase()).toContain('9000');
    } finally {
      abort.abort();
      await loop.catch(() => undefined);
      await phone.close();
    }
  });

  it('bridges Trezor Safe 7 over wired USB with zero THP pairing and serves live trezord HTTP bridge', async () => {
    const model = ALL_MODELS.find((m) => m.id === 'safe-7')!;
    const phone = await startSimulatedUsbPhoneServer(model);
    process.env.CWS_USB_TCP = `127.0.0.1:${phone.port}`;

    const hidPair = memoryHidPair();
    const status = createStatusBus(true);
    const abort = new AbortController();
    let pairingAsked = false;

    const io = withUsbDiscovery(
      {
        async scan() {
          return [];
        },
        async openBle() {
          throw new Error('unreachable');
        },
        createHid: () => hidPair.gadget,
        async askPairingCode() {
          pairingAsked = true;
          return '000000';
        },
      },
      () => undefined,
    );

    const loop = runProxy(io, () => undefined, abort.signal, {
      status,
      trezordPort: 0,
    });

    try {
      for (let i = 0; i < 40 && !status.snapshot().trezord; i += 1) {
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(pairingAsked).toBe(false);
      expect(status.snapshot().hid).toBe('up');
      expect(status.snapshot().vendorId).toBe(0x1209);
      expect(status.snapshot().productId).toBe(0x53c0);
      const trezordUrl = status.snapshot().trezord!;
      expect(trezordUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

      // 1. Test VirtualHid 0x3f Initialize -> Features
      const hidReplies: Uint8Array[] = [];
      const offHost = hidPair.host.onInput((r) => hidReplies.push(r));
      for (const r of wrapUsbHid(TrezorMessageType.Initialize, new Uint8Array(0))) {
        hidPair.host.write(r);
      }
      for (let i = 0; i < 30 && hidReplies.length === 0; i += 1) {
        await new Promise((r) => setTimeout(r, 20));
      }
      offHost();
      expect(unwrapUsbHidReports(hidReplies).type).toBe(TrezorMessageType.Features);

      // 2. Test trezord HTTP enumerate + acquire + call
      const enumRes = await fetch(`${trezordUrl}/enumerate`);
      const devices = (await enumRes.json()) as Array<{ path: string; vendor: number; product: number }>;
      expect(devices[0]).toMatchObject({ vendor: 0x1209, product: 0x53c0 });

      const acqRes = await fetch(`${trezordUrl}/acquire/${encodeURIComponent(devices[0]!.path)}/null`, {
        method: 'POST',
      });
      const { session } = (await acqRes.json()) as { session: string };
      expect(session).toBeTruthy();

      const initHex = bytesToHex(encodeUsbProtobuf(TrezorMessageType.Initialize, new Uint8Array(0)));
      const callRes = await fetch(`${trezordUrl}/call/${session}`, {
        method: 'POST',
        body: initHex,
      });
      const replyHex = await callRes.text();
      // Response starts with ## (2323) + uint16BE MessageType.Features (0011 = 17)
      expect(replyHex.slice(0, 8)).toBe('23230011');
    } finally {
      abort.abort();
      await loop.catch(() => undefined);
      await phone.close();
    }
  });

  it('bridges OneKey Classic 1s over wired USB VirtualHid', async () => {
    const model = ALL_MODELS.find((m) => m.id === 'classic1s')!;
    const phone = await startSimulatedUsbPhoneServer(model);
    process.env.CWS_USB_TCP = `127.0.0.1:${phone.port}`;

    const hidPair = memoryHidPair();
    const status = createStatusBus(true);
    const abort = new AbortController();

    const io = withUsbDiscovery(
      {
        async scan() {
          return [];
        },
        async openBle() {
          throw new Error('unreachable');
        },
        createHid: () => hidPair.gadget,
        async askPairingCode() {
          return '000000';
        },
      },
      () => undefined,
    );

    const loop = runProxy(io, () => undefined, abort.signal, {
      status,
      trezordPort: 0,
    });

    try {
      for (let i = 0; i < 40 && status.snapshot().hid !== 'up'; i += 1) {
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(status.snapshot().vendorId).toBe(0x1209);
      expect(status.snapshot().productId).toBe(0x4f4b);

      const hidReplies: Uint8Array[] = [];
      const offHost = hidPair.host.onInput((r) => hidReplies.push(r));
      for (const r of encodeUsbV1({ type: OneKeyMessageType.Initialize, payload: new Uint8Array(0) })) {
        hidPair.host.write(r);
      }
      for (let i = 0; i < 30 && hidReplies.length === 0; i += 1) {
        await new Promise((r) => setTimeout(r, 20));
      }
      offHost();
      expect(decodeUsbV1(hidReplies).type).toBe(OneKeyMessageType.Features);
    } finally {
      abort.abort();
      await loop.catch(() => undefined);
      await phone.close();
    }
  });
});
