import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createSettingsStore,
  defaultProxySettings,
  defaultProxySettingsPath,
  readProxySettings,
  sanitizePort,
  sanitizeProxySettings,
  sanitizeScanMs,
  writeProxySettings,
} from './proxySettings';

describe('proxySettings', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolves override path and sanitizes invalid fields', () => {
    expect(defaultProxySettingsPath({ CWS_PROXY_SETTINGS_PATH: '/tmp/custom-settings.json' })).toBe(
      '/tmp/custom-settings.json',
    );
    const clean = sanitizeProxySettings({
      autoStart: true,
      scanMs: 9999,
      skipHid: true,
      trezordPort: 80,
      logCap: 2000,
      decodeLogs: false,
      keepInMenuBar: false,
      bookmarks: [
        { id: ' dev-1 ', alias: ' Lab iPhone ', name: 'Nano X', brand: 'ledger', modelId: 'nano-x' },
        { id: 'dev-1', alias: 'Duplicate' },
        { id: '' },
      ],
    });
    expect(clean).toEqual({
      autoStart: true,
      scanMs: 4000,
      skipHid: true,
      trezordPort: 21325,
      logCap: 2000,
      decodeLogs: false,
      keepInMenuBar: false,
      bookmarks: [
        {
          id: 'dev-1',
          alias: 'Lab iPhone',
          name: 'Nano X',
          brand: 'ledger',
          modelId: 'nano-x',
          lastSeenAt: 0,
        },
      ],
    });
  });

  it('persists settings and bookmarks with 0600 permissions and resets cleanly', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cws-proxy-settings-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'proxy-settings.json');

    const store = createSettingsStore({ file });
    expect(store.snapshot()).toEqual(defaultProxySettings());

    store.update({ autoStart: true, scanMs: 8000, logCap: 500 });
    store.saveBookmark({
      id: 'AAA-111',
      alias: '測試 iPhone 16',
      name: 'Ledger Stax',
      brand: 'ledger',
      modelId: 'stax',
    });

    if (process.platform !== 'win32') {
      const mode = fs.statSync(file).mode & 0o777;
      expect(mode).toBe(0o600);
    }

    const reloaded = readProxySettings(file);
    expect(reloaded.autoStart).toBe(true);
    expect(reloaded.scanMs).toBe(8000);
    expect(reloaded.logCap).toBe(500);
    expect(reloaded.bookmarks).toHaveLength(1);
    expect(reloaded.bookmarks[0]?.alias).toBe('測試 iPhone 16');

    store.deleteBookmark('AAA-111');
    expect(store.snapshot().bookmarks).toEqual([]);

    writeProxySettings(file, store.reset());
    expect(readProxySettings(file)).toEqual(defaultProxySettings());
  });

  it('applies the HTTP scan-ms and trezord-port sanitizer to CLI-like numbers', () => {
    expect(sanitizeScanMs(Number('10'), 4000)).toBe(4000);
    expect(sanitizeScanMs(Number('4000'), 2000)).toBe(4000);
    expect(sanitizeScanMs(Number('not-a-number'), 4000)).toBe(4000);
    expect(sanitizePort(Number('80'), 21325)).toBe(21325);
    expect(sanitizePort(Number('21325'), 4000)).toBe(21325);
    expect(sanitizePort(Number('99999'), 21325)).toBe(21325);
  });
});
