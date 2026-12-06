import type { Brand } from '@cws/contracts';
import type { NearbyDevice } from './bleLock';
import { decodeLogLine, type LogChannel } from './decoder';

export type ProxyPhase = 'idle' | 'scanning' | 'connecting' | 'gatt' | 'hid' | 'error';
export type HidState = 'idle' | 'up' | 'skipped' | 'failed';
export type RadioMode = 'IDLE' | 'SCAN' | 'GATT' | 'HID';

export type LogLine = {
  id: string;
  at: number;
  line: string;
  channel?: LogChannel;
  decoded?: string | null;
  deltaMs?: number | null;
};

export type ProxyStatus = {
  running: boolean;
  startedAt: number | null;
  phase: ProxyPhase;
  radio: RadioMode;
  phoneName: string;
  brand: Brand | null;
  modelId: string | null;
  modelName: string | null;
  protocol: string | null;
  serviceUUID: string | null;
  vendorId: number | null;
  productId: number | null;
  mtu: number | null;
  openAppName: string | null;
  txCount: number;
  rxCount: number;
  lastRttMs: number | null;
  logCap: number;
  hid: HidState;
  hidError: string | null;
  labReady: boolean;
  trezord: string | null;
  error: string | null;
  pairing: boolean;
  nativeOk: boolean;
  /** Compatible advertisers from the latest scan. Empty when the proxy is idle. */
  nearby: NearbyDevice[];
  /** OS Bluetooth id the user locked, or null when the picker is waiting. */
  targetId: string | null;
  targetName: string;
  locked: boolean;
  logs: LogLine[];
};

export type StatusPatch = Partial<Omit<ProxyStatus, 'radio' | 'logs'>>;

const DEFAULT_LOG_CAP = 1000;

/**
 * Proxy is transport-only. It does not store a seed. Logs must not keep a
 * mnemonic, BIP-32 extended private key, or long hex secret if passed by mistake.
 */
export function redactSecrets(line: string): string {
  const trimmed = line.trim();
  const words = trimmed.split(/[\s\u3000]+/).filter(Boolean);
  const latinMnemonic = words.length >= 12 && words.every((word) => /^[a-z\u00c0-\u024f]+$/i.test(word));
  const cjkMnemonic =
    words.length >= 12 &&
    words.every((word) => /^[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]{1,6}$/.test(word));
  if (latinMnemonic || cjkMnemonic) {
    return '[redacted]';
  }
  const inlineMnemonic = /(?:\b[a-z]{3,8}\b\s+){11,}\b[a-z]{3,8}\b/gi;
  const inlineCjkMnemonic = /(?:[\u4e00-\u9fff][\s\u3000]+){11,}[\u4e00-\u9fff]/g;
  const extendedPrivKey = /\b[xyztuv]prv[1-9A-HJ-NP-Za-km-z]{60,}\b/g;
  return line
    .replace(inlineMnemonic, '[redacted]')
    .replace(inlineCjkMnemonic, '[redacted]')
    .replace(extendedPrivKey, '[redacted]')
    .replace(/\b[0-9a-f]{64,}\b/gi, '[redacted]');
}

function radioFor(state: Omit<ProxyStatus, 'radio' | 'logs'>): RadioMode {
  if (!state.running) {
    return 'IDLE';
  }
  if (state.hid === 'up') {
    return 'HID';
  }
  if (state.phase === 'scanning' || state.phase === 'connecting') {
    return 'SCAN';
  }
  if (
    state.phase === 'gatt' ||
    state.phase === 'hid' ||
    state.hid === 'failed' ||
    state.hid === 'skipped'
  ) {
    return 'GATT';
  }
  return 'IDLE';
}

function emptyState(nativeOk = true, logCap = DEFAULT_LOG_CAP): Omit<ProxyStatus, 'radio' | 'logs'> {
  return {
    running: false,
    startedAt: null,
    phase: 'idle',
    phoneName: '',
    brand: null,
    modelId: null,
    modelName: null,
    protocol: null,
    serviceUUID: null,
    vendorId: null,
    productId: null,
    mtu: null,
    openAppName: null,
    txCount: 0,
    rxCount: 0,
    lastRttMs: null,
    logCap,
    hid: 'idle',
    hidError: null,
    labReady: false,
    trezord: null,
    error: null,
    pairing: false,
    nativeOk,
    nearby: [],
    targetId: null,
    targetName: '',
    locked: false,
  };
}

export type StatusSink = {
  patch(partial: StatusPatch): void;
  log(line: string): void;
};

export type StatusBus = StatusSink & {
  snapshot(): ProxyStatus;
  idle(): void;
  clearLogs(): void;
  setLogCap(cap: number): void;
  subscribe(listener: (status: ProxyStatus) => void): () => void;
};

export function createStatusBus(nativeOk = true, initialLogCap = DEFAULT_LOG_CAP): StatusBus {
  let logCap = Math.min(5000, Math.max(50, Math.round(initialLogCap)));
  let state = emptyState(nativeOk, logCap);
  const logs: LogLine[] = [];
  const listeners = new Set<(status: ProxyStatus) => void>();
  let seq = 0;
  let lastBleTxAt: number | null = null;

  function emit(): void {
    const status = snapshot();
    for (const listener of listeners) {
      listener(status);
    }
  }

  function snapshot(): ProxyStatus {
    return {
      ...state,
      logCap,
      radio: radioFor(state),
      logs: logs.slice(),
    };
  }

  function updateTelemetryFromLog(clean: string, now: number): number | null {
    let deltaMs: number | null = null;
    if (/^ble\s*=>\s*\d+b\s+/i.test(clean)) {
      state = { ...state, txCount: state.txCount + 1 };
      lastBleTxAt = now;
    } else if (/^ble\s*<=\s*\d+b\s+/i.test(clean)) {
      const rtt = lastBleTxAt !== null ? Math.max(0, now - lastBleTxAt) : null;
      if (rtt !== null && rtt < 180_000) {
        deltaMs = rtt;
        lastBleTxAt = null;
        state = { ...state, rxCount: state.rxCount + 1, lastRttMs: rtt };
      } else {
        state = { ...state, rxCount: state.rxCount + 1 };
      }
      const mtuMatch = clean.match(/^ble\s*<=\s*\d+b\s+0800000001([0-9a-f]{2})/i);
      if (mtuMatch) {
        const negotiated = Number.parseInt(mtuMatch[1], 16);
        if (negotiated >= 20) {
          state = { ...state, mtu: negotiated };
        }
      }
    }
    const appCacheMatch = clean.match(/^app cache =>\s*(.+)$/i);
    if (appCacheMatch) {
      state = { ...state, openAppName: appCacheMatch[1].trim() || null };
    } else {
      const localAppMatch = clean.match(/^hid\s*=>\s*local GET_APP_AND_VERSION\s+(\S+)/i);
      if (localAppMatch) {
        state = { ...state, openAppName: localAppMatch[1] };
      } else {
        const patchedMatch = clean.match(/^hid\s*=>\s*patched GET_APP_AND_VERSION\s+[0-9a-f]+->(\S+)/i);
        if (patchedMatch && patchedMatch[1] !== '?') {
          state = { ...state, openAppName: patchedMatch[1] };
        }
      }
    }
    return deltaMs;
  }

  return {
    snapshot,
    patch(partial) {
      const next = { ...state, ...partial };
      if (partial.running === true && !state.running && partial.startedAt === undefined) {
        next.startedAt = Date.now();
      } else if (partial.running === false && partial.startedAt === undefined) {
        next.startedAt = null;
      }
      state = next;
      emit();
    },
    log(line) {
      seq += 1;
      const now = Date.now();
      const clean = redactSecrets(line);
      const deltaMs = updateTelemetryFromLog(clean, now);
      const meta = decodeLogLine(clean);
      logs.unshift({
        id: String(seq),
        at: now,
        line: clean,
        channel: meta.channel,
        decoded: meta.decoded,
        deltaMs,
      });
      if (logs.length > logCap) {
        logs.length = logCap;
      }
      emit();
    },
    idle() {
      const keepNative = state.nativeOk;
      lastBleTxAt = null;
      const keepHid =
        state.hid === 'up'
          ? {
              hid: 'up' as const,
              hidError: null,
              vendorId: state.vendorId,
              productId: state.productId,
              brand: state.brand,
              modelId: state.modelId,
              modelName: state.modelName,
            }
          : undefined;
      state = { ...emptyState(keepNative, logCap), ...keepHid };
      emit();
    },
    clearLogs() {
      logs.length = 0;
      emit();
    },
    setLogCap(cap) {
      logCap = Math.min(5000, Math.max(50, Math.round(cap)));
      state = { ...state, logCap };
      if (logs.length > logCap) {
        logs.length = logCap;
      }
      emit();
    },
    subscribe(listener) {
      listeners.add(listener);
      listener(snapshot());
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
