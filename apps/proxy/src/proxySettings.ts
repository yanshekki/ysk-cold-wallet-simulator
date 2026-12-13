import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Brand } from '@cws/contracts';

export type ScanWindowMs = 2000 | 4000 | 8000;
export type LogCapOption = 200 | 500 | 1000 | 2000;

export type SavedBookmark = {
  id: string;
  alias: string;
  name: string;
  brand: Brand | null;
  modelId: string | null;
  lastSeenAt: number;
};

export type ProxySettings = {
  autoStart: boolean;
  scanMs: ScanWindowMs;
  skipHid: boolean;
  trezordPort: number;
  logCap: LogCapOption;
  decodeLogs: boolean;
  keepInMenuBar: boolean;
  bookmarks: SavedBookmark[];
};

export type ProxySettingsPatch = Partial<Omit<ProxySettings, 'bookmarks'>>;

const BOOKMARK_CAP = 16;
const SCAN_OPTIONS: readonly ScanWindowMs[] = [2000, 4000, 8000];
const LOG_CAP_OPTIONS: readonly LogCapOption[] = [200, 500, 1000, 2000];
const VALID_BRANDS: readonly Brand[] = ['ledger', 'onekey', 'trezor'];

export function defaultProxySettings(): ProxySettings {
  return {
    autoStart: false,
    scanMs: 4000,
    skipHid: false,
    trezordPort: 21325,
    logCap: 1000,
    decodeLogs: true,
    keepInMenuBar: true,
    bookmarks: [],
  };
}

export function defaultProxySettingsPath(
  env: NodeJS.ProcessEnv = process.env,
  home = os.homedir(),
): string {
  const override = env.CWS_PROXY_SETTINGS_PATH?.trim();
  if (override) {
    return override;
  }
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'CWS Proxy', 'proxy-settings.json');
  }
  if (process.platform === 'win32') {
    const base = env.APPDATA?.trim() || path.join(home, 'AppData', 'Roaming');
    return path.join(base, 'CWS Proxy', 'proxy-settings.json');
  }
  const base = env.XDG_CONFIG_HOME?.trim() || path.join(home, '.config');
  return path.join(base, 'cws-proxy', 'proxy-settings.json');
}

export function sanitizePort(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return fallback;
  }
  if (value < 1024 || value > 65535) {
    return fallback;
  }
  return value;
}

export function sanitizeScanMs(value: unknown, fallback: ScanWindowMs): ScanWindowMs {
  return SCAN_OPTIONS.includes(value as ScanWindowMs) ? (value as ScanWindowMs) : fallback;
}

function sanitizeLogCap(value: unknown, fallback: LogCapOption): LogCapOption {
  return LOG_CAP_OPTIONS.includes(value as LogCapOption) ? (value as LogCapOption) : fallback;
}

function sanitizeBrand(value: unknown): Brand | null {
  return VALID_BRANDS.includes(value as Brand) ? (value as Brand) : null;
}

function sanitizeBookmark(raw: unknown): SavedBookmark | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const item = raw as Record<string, unknown>;
  const id = typeof item.id === 'string' ? item.id.trim().slice(0, 128) : '';
  if (!id) {
    return null;
  }
  const name =
    typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 80) : id;
  const alias =
    typeof item.alias === 'string' && item.alias.trim() ? item.alias.trim().slice(0, 64) : name;
  const modelId =
    typeof item.modelId === 'string' && item.modelId.trim()
      ? item.modelId.trim().slice(0, 48)
      : null;
  const lastSeenAt =
    typeof item.lastSeenAt === 'number' && Number.isFinite(item.lastSeenAt) && item.lastSeenAt > 0
      ? Math.round(item.lastSeenAt)
      : 0;
  return {
    id,
    alias,
    name,
    brand: sanitizeBrand(item.brand),
    modelId,
    lastSeenAt,
  };
}

export function sanitizeProxySettings(
  raw: unknown,
  fallback: ProxySettings = defaultProxySettings(),
): ProxySettings {
  if (!raw || typeof raw !== 'object') {
    return { ...fallback, bookmarks: fallback.bookmarks.slice() };
  }
  const input = raw as Record<string, unknown>;
  const bookmarksRaw = Array.isArray(input.bookmarks) ? input.bookmarks : fallback.bookmarks;
  const seen = new Set<string>();
  const bookmarks: SavedBookmark[] = [];
  for (const entry of bookmarksRaw) {
    const clean = sanitizeBookmark(entry);
    if (!clean || seen.has(clean.id)) {
      continue;
    }
    seen.add(clean.id);
    bookmarks.push(clean);
    if (bookmarks.length >= BOOKMARK_CAP) {
      break;
    }
  }
  return {
    autoStart: typeof input.autoStart === 'boolean' ? input.autoStart : fallback.autoStart,
    scanMs: sanitizeScanMs(input.scanMs, fallback.scanMs),
    skipHid: typeof input.skipHid === 'boolean' ? input.skipHid : fallback.skipHid,
    trezordPort: sanitizePort(input.trezordPort, fallback.trezordPort),
    logCap: sanitizeLogCap(input.logCap, fallback.logCap),
    decodeLogs: typeof input.decodeLogs === 'boolean' ? input.decodeLogs : fallback.decodeLogs,
    keepInMenuBar:
      typeof input.keepInMenuBar === 'boolean' ? input.keepInMenuBar : fallback.keepInMenuBar,
    bookmarks,
  };
}

export function readProxySettings(file: string): ProxySettings {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    return sanitizeProxySettings(parsed);
  } catch {
    return defaultProxySettings();
  }
}

export function writeProxySettings(file: string, settings: ProxySettings): void {
  const clean = sanitizeProxySettings(settings);
  const body = { version: 1, ...clean };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
}

export function upsertBookmark(
  bookmarks: SavedBookmark[],
  input: {
    id: string;
    alias?: string;
    name?: string;
    brand?: Brand | null;
    modelId?: string | null;
    now?: number;
  },
): SavedBookmark[] {
  const id = input.id.trim().slice(0, 128);
  if (!id) {
    return bookmarks.slice();
  }
  const existing = bookmarks.find((item) => item.id === id);
  const name = input.name?.trim() || existing?.name || id;
  const alias = input.alias?.trim() || existing?.alias || name;
  const next: SavedBookmark = {
    id,
    alias: alias.slice(0, 64),
    name: name.slice(0, 80),
    brand: input.brand !== undefined ? sanitizeBrand(input.brand) : (existing?.brand ?? null),
    modelId:
      input.modelId !== undefined
        ? input.modelId?.trim() || null
        : (existing?.modelId ?? null),
    lastSeenAt: input.now ?? Date.now(),
  };
  const rest = bookmarks.filter((item) => item.id !== id);
  return [next, ...rest].slice(0, BOOKMARK_CAP);
}

export function removeBookmark(bookmarks: SavedBookmark[], id: string): SavedBookmark[] {
  const trimmed = id.trim();
  return bookmarks.filter((item) => item.id !== trimmed);
}

export type ProxySettingsStore = {
  snapshot(): ProxySettings;
  update(patch: ProxySettingsPatch): ProxySettings;
  saveBookmark(input: {
    id: string;
    alias?: string;
    name?: string;
    brand?: Brand | null;
    modelId?: string | null;
  }): ProxySettings;
  deleteBookmark(id: string): ProxySettings;
  reset(): ProxySettings;
  subscribe(listener: (settings: ProxySettings) => void): () => void;
};

export function createSettingsStore(opts?: {
  file?: string;
  initial?: ProxySettings;
}): ProxySettingsStore {
  const file = opts?.file;
  let current = opts?.initial
    ? sanitizeProxySettings(opts.initial)
    : file
      ? readProxySettings(file)
      : defaultProxySettings();
  const listeners = new Set<(settings: ProxySettings) => void>();

  function persistAndEmit(): ProxySettings {
    if (file) {
      try {
        writeProxySettings(file, current);
      } catch {
        // Read-only config directory must not crash the proxy.
      }
    }
    const snap = { ...current, bookmarks: current.bookmarks.map((item) => ({ ...item })) };
    for (const listener of listeners) {
      listener(snap);
    }
    return snap;
  }

  return {
    snapshot() {
      return { ...current, bookmarks: current.bookmarks.map((item) => ({ ...item })) };
    },
    update(patch) {
      current = sanitizeProxySettings({ ...current, ...patch, bookmarks: current.bookmarks }, current);
      return persistAndEmit();
    },
    saveBookmark(input) {
      current = {
        ...current,
        bookmarks: upsertBookmark(current.bookmarks, input),
      };
      return persistAndEmit();
    },
    deleteBookmark(id) {
      current = {
        ...current,
        bookmarks: removeBookmark(current.bookmarks, id),
      };
      return persistAndEmit();
    },
    reset() {
      current = defaultProxySettings();
      return persistAndEmit();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
