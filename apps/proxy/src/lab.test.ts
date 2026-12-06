import { mnemonicToEntropy } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { describe, expect, it } from 'vitest';
import { LEDGER_MODELS, ONEKEY_MODELS, type ConfirmationPort } from '@cws/contracts';
import {
  DEFAULT_MTU,
  LedgerProtocolHandler,
  SW_OK,
  splitFramedPackets,
  unwrapHidReports,
  wrapHidApdu,
} from '@cws/protocol-ledger';
import { DEFAULT_MTU as ONEKEY_MTU, OneKeyV1ProtocolHandler } from '@cws/protocol-onekey';
import { attachLedger } from './adapters/ledger';
import { createLabHandle, labCatalogFor, parseRawApduInput } from './lab';
import {
  bleToHandler,
  createExclusive,
  createNotifyRouter,
  memoryHidPair,
  type BlePort,
} from './ports';

const FOUNDATION = 'test test test test test test test test test test test junk';

function entropy(): Uint8Array {
  return mnemonicToEntropy(FOUNDATION, wordlist);
}

function autoConfirm(): ConfirmationPort {
  return {
    async confirm() {
      return true;
    },
    async getPassphrase() {
      return undefined;
    },
  };
}

function routeBle(ble: BlePort) {
  const router = createNotifyRouter();
  ble.onNotify((packet) => router.dispatch(packet));
  return {
    router,
    port: {
      write: (packet: Uint8Array) => ble.write(packet),
      onNotify: (callback: (packet: Uint8Array) => void) => router.subscribe(callback),
      close: () => ble.close(),
    },
  };
}

function splitChunks(bytes: Uint8Array, size: number): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let i = 0; i < bytes.length; i += size) {
    out.push(bytes.subarray(i, Math.min(bytes.length, i + size)));
  }
  return out.length > 0 ? out : [bytes];
}

describe('proxy lab', () => {
  it('lists dash-version on the ledger catalog and parses raw APDU formats', () => {
    const catalog = labCatalogFor('ledger', true);
    expect(catalog.ready).toBe(true);
    expect(catalog.brand).toBe('ledger');
    expect(catalog.connectedBrand).toBe('ledger');
    expect(catalog.nearFaucet).toContain('near');
    expect(
      catalog.sections.some((section) => section.actions.some((action) => action.id === 'dash-version')),
    ).toBe(true);
    expect(labCatalogFor('onekey', true, 'ledger').ready).toBe(false);
    expect(labCatalogFor(null, false, null).brand).toBe('ledger');
    expect(labCatalogFor(null, false, null).sections.length).toBeGreaterThan(0);

    expect(Array.from(parseRawApduInput('E0 01 00 00'))).toEqual([0xe0, 0x01, 0x00, 0x00, 0x00]);
    expect(Array.from(parseRawApduInput('0xe0 0xd8 0x00 0x00 0x03 42 54 43'))).toEqual([
      0xe0, 0xd8, 0x00, 0x00, 0x03, 0x42, 0x54, 0x43,
    ]);
  });

  it('runs dash-version and custom raw APDU over GATT without writing HID', async () => {
    const model = LEDGER_MODELS.find((item) => item.id === 'nano-x')!;
    const device = new LedgerProtocolHandler({
      model,
      confirmation: autoConfirm(),
      slotId: 'slot',
      entropy: entropy(),
    });
    const { host, gadget } = memoryHidPair();
    const exclusive = createExclusive();
    const raw = bleToHandler(device, (framed) => splitFramedPackets(framed, DEFAULT_MTU));
    const routed = routeBle(raw);
    const logs: string[] = [];
    const adapter = attachLedger(
      gadget,
      routed.port,
      DEFAULT_MTU,
      (line) => logs.push(line),
      model.id,
      exclusive,
    );
    const hidReplies: Uint8Array[] = [];
    host.onInput((report) => hidReplies.push(report));
    const lab = createLabHandle({
      brand: 'ledger',
      protocol: model.protocol,
      ble: routed.port,
      router: routed.router,
      exclusive,
      log: (line) => logs.push(line),
      adapter: () => adapter,
    });

    const result = await lab.run('dash-version');
    expect(result.startsWith('0x')).toBe(true);
    expect(result.length).toBeGreaterThan(2);

    const rawOut = await lab.runRawApdu('B0 01 00 00 00');
    expect(rawOut).toContain('SW 0x9000 (OK)');
    expect(rawOut).toContain('BOLOS');

    expect(hidReplies).toEqual([]);
    expect(logs.some((line) => line.startsWith('ble =>'))).toBe(true);
    expect(logs.some((line) => line.startsWith('ble <='))).toBe(true);
    expect(logs.some((line) => line.includes('dropped extra'))).toBe(false);

    for (const report of wrapHidApdu(Uint8Array.of(0xe0, 0x01, 0x00, 0x00, 0x00))) {
      host.write(report);
    }
    await adapter.idle();
    const payload = unwrapHidReports(hidReplies).payload;
    const sw = (payload[payload.length - 2] << 8) | payload[payload.length - 1];
    expect(sw).toBe(SW_OK);

    adapter.close();
    lab.close();
  });

  it('runs OneKey Pro 2 (onekey-v2) cases including ButtonRequest confirmation over BLE', async () => {
    const model = ONEKEY_MODELS.find((item) => item.id === 'pro2')!;
    expect(model.protocol).toBe('onekey-v2');
    const device = new OneKeyV1ProtocolHandler({
      model,
      confirmation: autoConfirm(),
      slotId: 'slot',
      entropy: entropy(),
    });
    const exclusive = createExclusive();
    const raw = bleToHandler(device, (framed) => splitChunks(framed, ONEKEY_MTU));
    const routed = routeBle(raw);
    const logs: string[] = [];
    const lab = createLabHandle({
      brand: 'onekey',
      protocol: model.protocol,
      ble: routed.port,
      router: routed.router,
      exclusive,
      log: (line) => logs.push(line),
      adapter: () => undefined,
    });

    const features = await lab.run('ok-features');
    expect(features).toContain('Features type=17');

    const signed = await lab.run('ok-eth-addr');
    expect(signed.toLowerCase()).toContain('0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266');
    lab.close();
  });
});
