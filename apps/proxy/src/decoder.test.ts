import { describe, expect, it } from 'vitest';
import { decodeLogLine, formatStatusWord } from './decoder';
import { collectDiagnostics } from './diagnostics';
import { createStatusBus } from './status';

describe('protocol frame decoder', () => {
  it('decodes Ledger BLE APDU commands, MTU replies, and status words', () => {
    expect(decodeLogLine('ble => 10b 0500000005b001000000')).toEqual({
      channel: 'BLE',
      decoded: 'Ledger BLE → BOLOS · GET_APP_AND_VERSION (5B)',
    });
    expect(decodeLogLine('ble <= 6b 080000000199')).toEqual({
      channel: 'BLE',
      decoded: 'Ledger BLE ← MTU Negotiated (153B)',
    });
    expect(decodeLogLine('ble <= 7b 05000000026985')).toEqual({
      channel: 'BLE',
      decoded: 'Ledger BLE ← SW 0x6985 (User Rejected)',
    });
    expect(decodeLogLine('ble <= 9b 050000000433009000')).toEqual({
      channel: 'BLE',
      decoded: 'Ledger BLE ← SW 0x9000 (OK) + 2B data',
    });
    expect(formatStatusWord(0x5515)).toBe('SW 0x5515 (Device Locked)');
  });

  it('decodes OneKey V1, OneKey V2, USB HID, and Trezor THP lines', () => {
    expect(decodeLogLine('ble => 9b 3f2323003800000000')).toEqual({
      channel: 'BLE',
      decoded: 'OneKey V1 → EthereumGetAddress (9B)',
    });
    expect(decodeLogLine('ble <= 8b 5a08008f000103')).toEqual({
      channel: 'BLE',
      decoded: 'OneKey V2 ← ACK #3',
    });
    expect(decodeLogLine('ble => 10b 5a0a003a0000013800')).toEqual({
      channel: 'BLE',
      decoded: 'OneKey V2 → #1 EthereumGetAddress',
    });
    expect(decodeLogLine('hid <= apdu cla=e0 ins=04')).toEqual({
      channel: 'HID',
      decoded: 'USB HID ← EVM · SIGN_TX',
    });
    expect(decodeLogLine('THP cid 42')).toEqual({
      channel: 'GATT',
      decoded: 'Trezor THP · Channel Allocated',
    });
  });
});

describe('environment doctor diagnostics', () => {
  it('reports skipHid warning and loopback IPC protection', () => {
    const bus = createStatusBus(true);
    const report = collectDiagnostics({
      status: bus.snapshot(),
      uiPort: 8788,
      trezordPort: 21325,
      skipHid: true,
      platform: 'darwin',
      env: {},
    });
    expect(report.items.find((item) => item.id === 'bluetooth')?.level).toBe('ok');
    expect(report.items.find((item) => item.id === 'hid')?.code).toBe('hid_skipped');
    expect(report.items.find((item) => item.id === 'ipc')?.level).toBe('ok');
  });
});
