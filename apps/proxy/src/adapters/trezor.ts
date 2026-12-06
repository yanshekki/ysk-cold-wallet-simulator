import { UsbHidReassembler, wrapUsbHid, type UsbProtobuf } from '@cws/protocol-trezor';
import type { AdapterHandle, ExclusiveLock, HidPort } from '../ports';
import { createExclusive, serializeWrites } from '../ports';
import type { LogFn } from '../log';
import type { TrezorMessage } from './thp';

export type TrezorAppLike = {
  app(type: number, payload: Uint8Array): Promise<TrezorMessage>;
};

export async function forwardUsb(thp: TrezorAppLike, message: UsbProtobuf): Promise<TrezorMessage> {
  return thp.app(message.type, message.payload);
}

export function attachTrezor(
  hid: HidPort,
  thp: TrezorAppLike,
  log: LogFn,
  exclusive: ExclusiveLock = createExclusive(),
): AdapterHandle {
  const usb = new UsbHidReassembler();
  const queue = serializeWrites((error) => log(`trezor write failed: ${String(error)}`));
  let hidCount = 0;
  let labAwaiting = false;
  const offHid = hid.onInput((report) => {
    hidCount += 1;
    let message: UsbProtobuf | null;
    try {
      message = usb.push(report);
    } catch (error) {
      log(`trezor HID: ${String(error)}`);
      usb.reset();
      return;
    }
    if (!message) {
      return;
    }
    const request = message;
    queue.push(() =>
      exclusive.run(async () => {
        if (labAwaiting) {
          log('hid dropped, lab in flight');
          return;
        }
        const reply = await forwardUsb(thp, request);
        for (const out of wrapUsbHid(reply.type, reply.payload)) {
          hid.write(out);
        }
      }),
    );
  });
  return {
    close() {
      queue.abort();
      offHid();
      log(`trezor reports hid=${hidCount}`);
    },
    idle() {
      return queue.idle();
    },
    setLabAwaiting(active) {
      labAwaiting = active;
    },
    setOpenAppName() {
      // HID app cache is Ledger-only
    },
  };
}
