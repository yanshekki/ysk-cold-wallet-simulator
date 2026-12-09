import {
  ALL_MODELS,
  USB_FRAME_APP_STATE,
  USB_FRAME_HID_REPORT,
  USB_FRAME_PING,
  UsbTunnelStreamDecoder,
  decodeUsbAppState,
  encodeUsbAppState,
  encodeUsbHidReport,
  encodeUsbPong,
  type DeviceModel,
  type UsbHelloPayload,
} from '@cws/contracts';
import {
  DEFAULT_MTU as LEDGER_MTU,
  UsbBleProxy,
  splitFramedPackets,
} from '@cws/protocol-ledger';
import {
  DEFAULT_MTU as ONEKEY_MTU,
  OneKeyUsbBleBridge,
} from '@cws/protocol-onekey';
import {
  UsbHidReassembler,
  wrapUsbHid,
} from '@cws/protocol-trezor';
import type { ConnectedBle, ProxyIo } from './daemon';
import type { LogFn } from './log';
import type { AdapterHandle, ExclusiveLock, HidPort, Unsubscribe } from './ports';
import { createExclusive, serializeWrites } from './ports';
import type { TrezorMessage } from './adapters/thp';
import {
  isUsbTargetId,
  openUsbTargetStream,
  probeAllUsbPhones,
  type OpenedUsbStream,
} from './usbMux';

export interface TrezorAppChannel {
  app(type: number, payload: Uint8Array): Promise<TrezorMessage>;
  close?(): void;
}

export class UsbTunnelClient {
  readonly hello: UsbHelloPayload;
  readonly model: DeviceModel;
  private readonly stream: OpenedUsbStream;
  private readonly decoder = new UsbTunnelStreamDecoder();
  private readonly hidListeners = new Set<(report: Uint8Array) => void>();
  private readonly appListeners = new Set<(openAppName: string) => void>();
  private closed = false;

  constructor(stream: OpenedUsbStream, hello: UsbHelloPayload, fallbackModel: DeviceModel) {
    this.stream = stream;
    this.hello = hello;
    this.model = ALL_MODELS.find((m) => m.id === hello.modelId) ?? fallbackModel;

    const { socket } = stream;
    socket.on('data', (chunk: Buffer) => {
      if (this.closed) return;
      try {
        const frames = this.decoder.push(Uint8Array.from(chunk));
        for (const frame of frames) {
          if (frame.type === USB_FRAME_PING) {
            this.rawSend(encodeUsbPong(frame.payload));
            continue;
          }
          if (frame.type === USB_FRAME_APP_STATE) {
            const { openAppName } = decodeUsbAppState(frame.payload);
            for (const listener of this.appListeners) {
              listener(openAppName);
            }
            continue;
          }
          if (frame.type === USB_FRAME_HID_REPORT) {
            for (const listener of this.hidListeners) {
              listener(frame.payload);
            }
          }
        }
      } catch {
        this.close();
      }
    });
    socket.once('close', () => {
      this.closed = true;
    });
    socket.on('error', () => {
      this.closed = true;
    });
  }

  get isOpen(): boolean {
    return !this.closed && !this.stream.socket.destroyed;
  }

  private rawSend(bytes: Uint8Array): void {
    if (!this.isOpen) {
      throw new Error('USB tunnel disconnected');
    }
    this.stream.socket.write(Buffer.from(bytes));
  }

  sendHidReport(report: Uint8Array): void {
    this.rawSend(encodeUsbHidReport(report));
  }

  sendOpenAppName(name: string): void {
    this.rawSend(encodeUsbAppState(name));
  }

  onHidReport(listener: (report: Uint8Array) => void): Unsubscribe {
    this.hidListeners.add(listener);
    return () => {
      this.hidListeners.delete(listener);
    };
  }

  onAppChange(listener: (openAppName: string) => void): Unsubscribe {
    this.appListeners.add(listener);
    return () => {
      this.appListeners.delete(listener);
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.hidListeners.clear();
    this.appListeners.clear();
    this.decoder.reset();
    this.stream.socket.destroy();
    void this.stream.cleanup?.();
  }
}

export type ConnectedUsbBle = ConnectedBle & {
  readonly usbTunnel: UsbTunnelClient;
};

export function hasUsbTunnel(ble: ConnectedBle | undefined): ble is ConnectedUsbBle {
  return Boolean(ble && 'usbTunnel' in ble && (ble as ConnectedUsbBle).usbTunnel instanceof UsbTunnelClient);
}

/**
 * Adapts a UsbTunnelClient into a ConnectedBle so CWS Proxy's Testnet Host (Lab)
 * and Raw APDU sender work seamlessly over wired USB alongside VirtualHid.
 */
export function wrapUsbTunnelAsConnectedBle(
  usbTunnel: UsbTunnelClient,
  targetId: string,
): ConnectedUsbBle {
  const { model } = usbTunnel;
  const notifyListeners = new Set<(packet: Uint8Array) => void>();

  const ledgerBridge = model.brand === 'ledger' ? new UsbBleProxy(LEDGER_MTU) : null;
  const onekeyBridge =
    model.brand === 'onekey'
      ? new OneKeyUsbBleBridge(
          model.protocol === 'onekey-v2' ? 'onekey-v2' : 'onekey-v1',
          ONEKEY_MTU,
        )
      : null;

  const offHid = usbTunnel.onHidReport((report) => {
    if (notifyListeners.size === 0) {
      return;
    }
    if (ledgerBridge) {
      const packets = ledgerBridge.pushHid(report);
      if (!packets) return;
      for (const pkt of packets) {
        for (const cb of notifyListeners) cb(pkt);
      }
      return;
    }
    if (onekeyBridge) {
      const packets = onekeyBridge.pushHid(report);
      if (!packets) return;
      for (const pkt of packets) {
        for (const cb of notifyListeners) cb(pkt);
      }
    }
  });

  return {
    usbTunnel,
    async write(packet) {
      if (ledgerBridge) {
        const reports = ledgerBridge.pushBle(packet);
        if (!reports) return;
        for (const report of reports) {
          usbTunnel.sendHidReport(report);
        }
        return;
      }
      if (onekeyBridge) {
        const reports = onekeyBridge.pushBle(packet);
        if (!reports) return;
        for (const report of reports) {
          usbTunnel.sendHidReport(report);
        }
      }
    },
    onNotify(callback) {
      notifyListeners.add(callback);
      return () => {
        notifyListeners.delete(callback);
      };
    },
    async close() {
      offHid();
      notifyListeners.clear();
      usbTunnel.close();
    },
    async isConnected() {
      return usbTunnel.isOpen;
    },
    debugInfo() {
      return `transport=usb id=${targetId} write=${model.writeCharUUID}`;
    },
  };
}

function preview(bytes: Uint8Array): string {
  const take = Math.min(bytes.length, 16);
  let hex = '';
  for (let i = 0; i < take; i += 1) {
    hex += bytes[i]!.toString(16).padStart(2, '0');
  }
  return `${bytes.length}b ${hex}`;
}

/**
 * 1:1 64-byte USB HID report pass-through between desktop VirtualHid and a USB-connected CWS phone.
 * Works identically for Ledger, Trezor, and OneKey with zero BLE re-framing overhead.
 */
export function attachUsbDirect(
  hid: HidPort,
  usbTunnel: UsbTunnelClient,
  log: LogFn,
  exclusive: ExclusiveLock = createExclusive(),
): AdapterHandle {
  const queue = serializeWrites((error) => log(`usb write failed: ${String(error)}`));
  let hidRxCount = 0;
  let hidTxCount = 0;
  let labAwaiting = false;

  const offHid = hid.onInput((report) => {
    hidRxCount += 1;
    queue.push(() =>
      exclusive.run(async () => {
        if (labAwaiting) {
          log('hid dropped, lab in flight');
          return;
        }
        log(`usb <= hid ${preview(report)}`);
        usbTunnel.sendHidReport(report);
      }),
    );
  });

  const offUsb = usbTunnel.onHidReport((report) => {
    if (labAwaiting) {
      return;
    }
    hidTxCount += 1;
    log(`hid => usb ${preview(report)}`);
    hid.write(report);
  });

  return {
    close() {
      queue.abort();
      offHid();
      offUsb();
      log(`usb hid pass-through rx=${hidRxCount} tx=${hidTxCount}`);
    },
    idle() {
      return queue.idle();
    },
    setLabAwaiting(active) {
      labAwaiting = active;
    },
    setOpenAppName(name) {
      if (usbTunnel.model.brand === 'ledger') {
        try {
          usbTunnel.sendOpenAppName(name);
        } catch {
          // Ignore if tunnel already closed
        }
      }
    },
  };
}

/**
 * Trezor application channel over CWSU 64-byte USB HID reports (for trezord 127.0.0.1:21325 & Lab).
 * Requires zero THP Noise XX or 6-digit pairing code.
 */
export function createUsbTrezorChannel(
  usbTunnel: UsbTunnelClient,
  adapter?: () => AdapterHandle | undefined,
  exclusive: ExclusiveLock = createExclusive(),
  timeoutMs = 180_000,
): TrezorAppChannel {
  return {
    app(type: number, payload: Uint8Array): Promise<TrezorMessage> {
      return exclusive.run(async () => {
        const currentAdapter = adapter?.();
        currentAdapter?.setLabAwaiting(true);
        try {
          return await new Promise<TrezorMessage>((resolve, reject) => {
            const assembler = new UsbHidReassembler();
            let settled = false;
            const finish = (err?: Error, msg?: TrezorMessage) => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              off();
              if (err) reject(err);
              else resolve(msg!);
            };
            const timer = setTimeout(
              () => finish(new Error('Trezor USB response timed out')),
              timeoutMs,
            );
            const off = usbTunnel.onHidReport((report) => {
              try {
                const parsed = assembler.push(report);
                if (parsed) {
                  finish(undefined, { sessionId: 0, type: parsed.type, payload: parsed.payload });
                }
              } catch (err) {
                finish(err instanceof Error ? err : new Error(String(err)));
              }
            });
            try {
              for (const report of wrapUsbHid(type, payload)) {
                usbTunnel.sendHidReport(report);
              }
            } catch (err) {
              finish(err instanceof Error ? err : new Error(String(err)));
            }
          });
        } finally {
          currentAdapter?.setLabAwaiting(false);
        }
      });
    },
  };
}

/**
 * Wraps an existing ProxyIo so scan() discovers both wired USB phones (iOS usbmuxd / Android ADB)
 * and BLE peripherals, and openBle() transparently opens usb:* targets.
 */
export function withUsbDiscovery(baseIo: ProxyIo, log: LogFn): ProxyIo {
  return {
    ...baseIo,
    async scan(uuids, timeoutMs) {
      const bleGuardMs = Math.max(timeoutMs, 500) + 1_500;
      const blePromise = new Promise<{ ok: true; hits: Awaited<ReturnType<ProxyIo['scan']>> } | { ok: false; error: unknown }>((resolve) => {
        const timer = setTimeout(() => {
          resolve({ ok: false, error: new Error(`BLE scan timed out after ${bleGuardMs}ms`) });
        }, bleGuardMs);
        baseIo
          .scan(uuids, timeoutMs)
          .then((hits) => {
            clearTimeout(timer);
            resolve({ ok: true, hits });
          })
          .catch((error: unknown) => {
            clearTimeout(timer);
            resolve({ ok: false, error });
          });
      });

      const [usbHits, bleResult] = await Promise.all([
        probeAllUsbPhones().catch(() => []),
        blePromise,
      ]);
      if (!bleResult.ok) {
        if (usbHits.length > 0) {
          log(`ble unavailable (${String(bleResult.error)}); continuing with ${usbHits.length} USB phone(s)`);
          return usbHits;
        }
        throw bleResult.error;
      }
      return [...usbHits, ...bleResult.hits];
    },
    async openBle(id, model) {
      if (isUsbTargetId(id)) {
        const { stream, hello } = await openUsbTargetStream(id);
        const client = new UsbTunnelClient(stream, hello, model);
        return wrapUsbTunnelAsConnectedBle(client, id);
      }
      return baseIo.openBle(id, model);
    },
    async identify(id) {
      if (isUsbTargetId(id)) {
        return;
      }
      await baseIo.identify?.(id);
    },
  };
}

// Re-export splitFramedPackets reference to avoid unused import lint if needed
void splitFramedPackets;
