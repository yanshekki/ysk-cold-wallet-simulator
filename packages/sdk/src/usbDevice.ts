import {
  hidDescriptorFor,
  normalizeUsbHidReport64,
  type DeviceModel,
  type LedgerApp,
  type ProtocolHandler,
  type UsbHidIdentity,
} from '@cws/contracts';
import {
  LedgerProtocolHandler,
  UsbBleProxy,
  splitFramedPackets,
} from '@cws/protocol-ledger';
import {
  OneKeyUsbBleBridge,
  OneKeyV1ProtocolHandler,
  splitOneKeyV1,
} from '@cws/protocol-onekey';
import {
  TrezorThpProtocolHandler,
  UsbHidReassembler,
  wrapUsbHid,
} from '@cws/protocol-trezor';
import type { CreateHandlerOptions } from './handler';

const LEDGER_USB_INTERNAL_MTU = 153;
const ONEKEY_USB_INTERNAL_MTU = 180;

export interface UsbDeviceSession {
  readonly model: DeviceModel;
  readonly usb: UsbHidIdentity;
  readonly reportDescriptor: Uint8Array;
  readonly handler: ProtocolHandler;
  /** Feed one 64-byte USB HID Output report from the host; returns 0+ 64-byte Input reports. */
  handleHidReport(report: Uint8Array): Promise<Uint8Array[]>;
  replaceSeed(seed: Uint8Array, icarusRoot?: Uint8Array): void;
  setApp(app: LedgerApp): void;
  getApp(): LedgerApp;
  setFaultCode(sw: number | null): void;
  resetLink(): void;
  wipe(): void;
}

function isBlankReport(report: Uint8Array): boolean {
  for (let i = 0; i < report.length; i += 1) {
    if (report[i] !== 0) {
      return false;
    }
  }
  return true;
}

export function createUsbDeviceSession(options: CreateHandlerOptions): UsbDeviceSession {
  const { model } = options;
  const usb = model.usb;
  const reportDescriptor = hidDescriptorFor(usb);

  if (model.protocol === 'ledger-apdu') {
    const ledger = new LedgerProtocolHandler({
      ...options,
      mtu: LEDGER_USB_INTERNAL_MTU,
    });
    const bridge = new UsbBleProxy(LEDGER_USB_INTERNAL_MTU);
    return {
      model,
      usb,
      reportDescriptor,
      handler: ledger,
      async handleHidReport(rawReport: Uint8Array): Promise<Uint8Array[]> {
        const report = normalizeUsbHidReport64(rawReport);
        if (isBlankReport(report)) {
          return [];
        }
        const packets = bridge.pushHid(report);
        if (!packets) {
          return [];
        }
        let replyFramed: Uint8Array | null = null;
        for (const packet of packets) {
          const out = await ledger.handleWrite(packet);
          if (out) {
            replyFramed = out;
          }
        }
        if (!replyFramed) {
          return [];
        }
        const outReports: Uint8Array[] = [];
        for (const chunk of splitFramedPackets(replyFramed, LEDGER_USB_INTERNAL_MTU)) {
          const built = bridge.pushBle(chunk);
          if (built) {
            outReports.push(...built);
          }
        }
        return outReports;
      },
      replaceSeed(seed, icarusRoot) {
        ledger.replaceSeed(seed, icarusRoot);
      },
      setApp(app) {
        ledger.setApp(app);
      },
      getApp() {
        return ledger.getApp();
      },
      setFaultCode(sw) {
        ledger.setFaultCode(sw);
      },
      resetLink() {
        bridge.resetBle();
        ledger.resetLink();
      },
      wipe() {
        bridge.resetBle();
        ledger.wipe();
      },
    };
  }

  if (model.protocol === 'thp') {
    const trezor = new TrezorThpProtocolHandler({
      model: options.model,
      confirmation: options.confirmation,
      slotId: options.slotId,
      entropy: options.entropy,
      backup: options.backup,
      mtu: options.mtu,
      rng: options.rng,
      onTrace: options.onTrace,
    });
    const usbAssembler = new UsbHidReassembler();
    return {
      model,
      usb,
      reportDescriptor,
      handler: trezor,
      async handleHidReport(rawReport: Uint8Array): Promise<Uint8Array[]> {
        const report = normalizeUsbHidReport64(rawReport);
        if (isBlankReport(report)) {
          return [];
        }
        let message;
        try {
          message = usbAssembler.push(report);
        } catch (error) {
          usbAssembler.reset();
          throw error;
        }
        if (!message) {
          return [];
        }
        const reply = await trezor.handleUsbMessage(message.type, message.payload);
        if (!reply) {
          return [];
        }
        return wrapUsbHid(reply.type, reply.payload);
      },
      replaceSeed(seed, icarusRoot) {
        trezor.replaceSeed(seed, icarusRoot);
      },
      setApp() {
        // Ledger-only
      },
      getApp() {
        return 'dashboard';
      },
      setFaultCode(sw) {
        trezor.setFaultCode(sw);
      },
      resetLink() {
        usbAssembler.reset();
        trezor.resetLink();
      },
      wipe() {
        usbAssembler.reset();
        trezor.wipe();
      },
    };
  }

  if (model.protocol === 'onekey-v1' || model.protocol === 'onekey-v2') {
    const protocol = model.protocol;
    const onekey = new OneKeyV1ProtocolHandler({
      model: options.model,
      confirmation: options.confirmation,
      slotId: options.slotId,
      entropy: options.entropy,
      backup: options.backup,
      mtu: ONEKEY_USB_INTERNAL_MTU,
      confirmSilentPublic: options.confirmSilentPublic,
    });
    let bridge = new OneKeyUsbBleBridge(protocol, ONEKEY_USB_INTERNAL_MTU);
    return {
      model,
      usb,
      reportDescriptor,
      handler: onekey,
      async handleHidReport(rawReport: Uint8Array): Promise<Uint8Array[]> {
        const report = normalizeUsbHidReport64(rawReport);
        if (isBlankReport(report)) {
          return [];
        }
        let packets: Uint8Array[] | null;
        try {
          packets = bridge.pushHid(report);
        } catch (error) {
          bridge = new OneKeyUsbBleBridge(protocol, ONEKEY_USB_INTERNAL_MTU);
          throw error;
        }
        if (!packets) {
          return [];
        }
        const outReports: Uint8Array[] = [];
        for (const packet of packets) {
          const reply = await onekey.handleWrite(packet);
          if (!reply) {
            continue;
          }
          const pieces =
            protocol === 'onekey-v2'
              ? [reply]
              : splitOneKeyV1(reply, ONEKEY_USB_INTERNAL_MTU);
          for (const piece of pieces) {
            const built = bridge.pushBle(piece);
            if (built) {
              outReports.push(...built);
            }
          }
        }
        return outReports;
      },
      replaceSeed(seed, icarusRoot) {
        onekey.replaceSeed(seed, icarusRoot);
      },
      setApp() {
        // Ledger-only
      },
      getApp() {
        return 'dashboard';
      },
      setFaultCode(sw) {
        onekey.setFaultCode(sw);
      },
      resetLink() {
        bridge = new OneKeyUsbBleBridge(protocol, ONEKEY_USB_INTERNAL_MTU);
        onekey.resetLink();
      },
      wipe() {
        bridge = new OneKeyUsbBleBridge(protocol, ONEKEY_USB_INTERNAL_MTU);
        onekey.wipe();
      },
    };
  }

  throw new Error(`USB HID device session is not implemented for ${model.protocol}`);
}
