import { describe, expect, it } from 'vitest';
import { createPairingGate } from './pairing';
import { createStatusBus, redactSecrets } from './status';

describe('status bus', () => {
  it('derives SCAN then HID from phase patches and tracks telemetry', () => {
    const bus = createStatusBus();
    const seen: string[] = [];
    bus.subscribe((status) => seen.push(status.radio));
    expect(bus.snapshot().radio).toBe('IDLE');
    expect(bus.snapshot().startedAt).toBeNull();
    bus.patch({ running: true, phase: 'scanning' });
    expect(bus.snapshot().radio).toBe('SCAN');
    const startedAt = bus.snapshot().startedAt;
    expect(typeof startedAt).toBe('number');
    bus.patch({ phase: 'gatt', hid: 'skipped' });
    expect(bus.snapshot().radio).toBe('GATT');
    expect(bus.snapshot().startedAt).toBe(startedAt);
    bus.patch({ hid: 'up', phase: 'hid' });
    expect(bus.snapshot().radio).toBe('HID');
    bus.patch({ labReady: true });
    expect(bus.snapshot().labReady).toBe(true);

    bus.log('ble => 10b 0500000005b001000000');
    bus.log('ble <= 6b 080000000199');
    bus.log('app cache => Ethereum');
    expect(bus.snapshot().txCount).toBe(1);
    expect(bus.snapshot().rxCount).toBe(1);
    expect(bus.snapshot().mtu).toBe(153);
    expect(bus.snapshot().openAppName).toBe('Ethereum');
    expect(bus.snapshot().logs[2]?.decoded).toContain('GET_APP_AND_VERSION');

    bus.log('hello');
    expect(bus.snapshot().logs[0].line).toBe('hello');
    bus.log('abandon '.repeat(11) + 'about');
    expect(bus.snapshot().logs[0].line).toBe('[redacted]');
    bus.log('的 一 是 在 不 了 有 和 人 這 中 大');
    expect(bus.snapshot().logs[0].line).toBe('[redacted]');
    bus.log(
      'key xprv9s21ZrQH143K3QTDL4LXw2F7HEK3wJUD2nW2nRk4stbPy6cq3jPPqjiChkVvvNKmPGJxWUtg6LnF5kejMRNNU3TGtRBeJgk33yuGBxrMPHi',
    );
    expect(bus.snapshot().logs[0].line).toBe('key [redacted]');
    bus.log(`entropy ${'ab'.repeat(32)}`);
    expect(bus.snapshot().logs[0].line).toBe('entropy [redacted]');
    expect(redactSecrets('host connected')).toBe('host connected');

    bus.setLogCap(50);
    expect(bus.snapshot().logCap).toBe(50);

    bus.idle();
    expect(bus.snapshot().running).toBe(false);
    expect(bus.snapshot().startedAt).toBeNull();
    expect(bus.snapshot().txCount).toBe(0);
    expect(bus.snapshot().rxCount).toBe(0);
    expect(bus.snapshot().radio).toBe('IDLE');
    expect(bus.snapshot().hid).toBe('up');
    expect(bus.snapshot().vendorId).toBeNull();
    expect(seen.includes('SCAN')).toBe(true);
    expect(bus.snapshot().logs.some((entry) => entry.line === 'hello')).toBe(true);
    bus.clearLogs();
    expect(bus.snapshot().logs).toEqual([]);
  });
});

describe('pairing gate', () => {
  it('resolves wait when submit is called', async () => {
    const gate = createPairingGate();
    expect(gate.isWaiting()).toBe(false);
    const pending = gate.wait();
    expect(gate.isWaiting()).toBe(true);
    expect(gate.submit('12-34-56')).toBe(true);
    await expect(pending).resolves.toBe('123456');
    expect(gate.isWaiting()).toBe(false);
    expect(gate.submit('000000')).toBe(false);
  });

  it('rejects wait when reset', async () => {
    const gate = createPairingGate();
    const pending = gate.wait();
    gate.reset();
    await expect(pending).rejects.toThrow('pairing cancelled');
  });
});
