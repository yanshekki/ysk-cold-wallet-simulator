import { hkdf } from '@noble/hashes/hkdf';
import { hmac } from '@noble/hashes/hmac';
import { sha256, sha512 } from '@noble/hashes/sha2';
import { bytesToEntropyHex } from './customEntropy';
import { wipeBytes } from './seed';

const utf8 = new TextEncoder();

export type EntropySourceId =
  | 'os-trng'
  | 'cmos-camera'
  | 'mems-imu'
  | 'chaos-touch'
  | 'manual-user';

export type EntropyHealthReport = {
  ok: boolean;
  byteLength: number;
  onesRatio: number;
  maxRepetitionRun: number;
  maxWindowFrequency: number;
  shannonBitsPerByte: number;
  failedChecks: string[];
};

function popcount8(byte: number): number {
  let x = byte & 0xff;
  x = x - ((x >>> 1) & 0x55);
  x = (x & 0x33) + ((x >>> 2) & 0x33);
  return (((x + (x >>> 4)) & 0x0f) * 0x01) & 0x0f;
}

/**
 * NIST SP 800-90B inspired continuous health checks on raw RNG byte streams:
 * 1. Non-empty & minimum 16 bytes
 * 2. Non-zero & non-constant check
 * 3. Repetition Count Test (RCT): rejects >= 6 identical consecutive bytes (alpha ~ 2^-40 for uniform 8-bit)
 * 4. Adaptive Proportion Test (APT): rejects if a single byte value appears >= 22 times in a 64-byte window
 * 5. Bit balance check: ones ratio in [0.28, 0.72]
 * 6. 16-byte block distinctness (catches stuck block-RNGs when >= 32 bytes sampled)
 */
export function runEntropyHealthChecks(bytes: Uint8Array): EntropyHealthReport {
  const failedChecks: string[] = [];
  if (bytes.length < 16) {
    return {
      ok: false,
      byteLength: bytes.length,
      onesRatio: 0,
      maxRepetitionRun: bytes.length,
      maxWindowFrequency: bytes.length,
      shannonBitsPerByte: 0,
      failedChecks: ['insufficient-length'],
    };
  }

  let ones = 0;
  let maxRun = 1;
  let curRun = 1;
  const counts = new Uint32Array(256);

  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    ones += popcount8(b);
    counts[b]++;
    if (i > 0) {
      if (b === bytes[i - 1]) {
        curRun++;
        if (curRun > maxRun) {
          maxRun = curRun;
        }
      } else {
        curRun = 1;
      }
    }
  }

  const totalBits = bytes.length * 8;
  const onesRatio = ones / totalBits;
  if (maxRun >= bytes.length) {
    failedChecks.push('constant-bytes');
  } else if (maxRun >= 6) {
    failedChecks.push('nist-rct-repetition');
  }

  if (onesRatio < 0.28 || onesRatio > 0.72) {
    failedChecks.push('bit-balance-skew');
  }

  // Sliding / chunked 64-byte window APT
  const windowSize = Math.min(64, bytes.length);
  let maxWindowFreq = 0;
  for (let start = 0; start + windowSize <= bytes.length; start += windowSize) {
    const winCounts = new Uint16Array(256);
    for (let j = 0; j < windowSize; j++) {
      const b = bytes[start + j]!;
      const next = ++winCounts[b]!;
      if (next > maxWindowFreq) {
        maxWindowFreq = next;
      }
    }
  }
  const aptCutoff = windowSize >= 64 ? 22 : Math.ceil(windowSize * 0.45);
  if (maxWindowFreq >= aptCutoff) {
    failedChecks.push('nist-apt-proportion');
  }

  if (bytes.length >= 32) {
    const seenBlocks = new Set<string>();
    for (let off = 0; off + 16 <= bytes.length; off += 16) {
      const hex = bytesToEntropyHex(bytes.subarray(off, off + 16));
      if (seenBlocks.has(hex)) {
        failedChecks.push('duplicate-128b-block');
        break;
      }
      seenBlocks.add(hex);
    }
  }

  let shannon = 0;
  for (let i = 0; i < 256; i++) {
    const c = counts[i]!;
    if (c > 0) {
      const p = c / bytes.length;
      shannon -= p * Math.log2(p);
    }
  }

  return {
    ok: failedChecks.length === 0,
    byteLength: bytes.length,
    onesRatio,
    maxRepetitionRun: maxRun,
    maxWindowFrequency: maxWindowFreq,
    shannonBitsPerByte: shannon,
    failedChecks,
  };
}

/**
 * NIST SP 800-90A §10.1.2 HMAC_DRBG (SHA-512) with backtracking resistance and explicit wipe.
 */
export class HmacDrbgSha512 {
  private K: Uint8Array = new Uint8Array(64);
  private V: Uint8Array = new Uint8Array(64).fill(0x01);
  private reseedCounter = 1;

  constructor(entropyInput: Uint8Array, nonce?: Uint8Array, personalization?: Uint8Array) {
    const seedMaterial = concatDomainParts(entropyInput, nonce ?? new Uint8Array(), personalization ?? utf8.encode('cws-hmac-drbg-v1'));
    this.update(seedMaterial);
    seedMaterial.fill(0);
    this.reseedCounter = 1;
  }

  private update(providedData?: Uint8Array): void {
    const m0 = new Uint8Array(this.V.length + 1 + (providedData?.length ?? 0));
    m0.set(this.V, 0);
    m0[this.V.length] = 0x00;
    if (providedData && providedData.length > 0) {
      m0.set(providedData, this.V.length + 1);
    }
    const nextK0 = hmac(sha512, this.K, m0);
    m0.fill(0);
    this.K.fill(0);
    this.K = nextK0;
    const nextV0 = hmac(sha512, this.K, this.V);
    this.V.fill(0);
    this.V = nextV0;

    if (providedData && providedData.length > 0) {
      const m1 = new Uint8Array(this.V.length + 1 + providedData.length);
      m1.set(this.V, 0);
      m1[this.V.length] = 0x01;
      m1.set(providedData, this.V.length + 1);
      const nextK1 = hmac(sha512, this.K, m1);
      m1.fill(0);
      this.K.fill(0);
      this.K = nextK1;
      const nextV1 = hmac(sha512, this.K, this.V);
      this.V.fill(0);
      this.V = nextV1;
    }
  }

  reseed(entropyInput: Uint8Array, additionalInput?: Uint8Array): void {
    const material = concatDomainParts(entropyInput, additionalInput ?? new Uint8Array());
    this.update(material);
    material.fill(0);
    this.reseedCounter = 1;
  }

  generate(numBytes: number, additionalInput?: Uint8Array): Uint8Array {
    if (numBytes <= 0 || numBytes > 4096) {
      throw new Error('invalid DRBG output length');
    }
    if (this.reseedCounter > 10_000) {
      throw new Error('DRBG reseed required');
    }
    if (additionalInput && additionalInput.length > 0) {
      this.update(additionalInput);
    }
    const out = new Uint8Array(numBytes);
    let offset = 0;
    while (offset < numBytes) {
      const nextV = hmac(sha512, this.K, this.V);
      this.V.fill(0);
      this.V = nextV;
      const take = Math.min(64, numBytes - offset);
      out.set(this.V.subarray(0, take), offset);
      offset += take;
    }
    this.update(additionalInput);
    this.reseedCounter += 1;
    return out;
  }

  wipe(): void {
    this.K.fill(0);
    this.V.fill(0);
    this.reseedCounter = 10_001;
  }
}

function u32be(n: number): Uint8Array {
  return Uint8Array.of((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
}

function concatDomainParts(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + 4 + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(u32be(part.length), offset);
    offset += 4;
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

const COMMIT_PREFIX = utf8.encode('cws-entropy-commit-v1:');

export function computeEntropyCommitment(systemBytes: Uint8Array): string {
  const buf = new Uint8Array(COMMIT_PREFIX.length + systemBytes.length);
  buf.set(COMMIT_PREFIX, 0);
  buf.set(systemBytes, COMMIT_PREFIX.length);
  try {
    return bytesToEntropyHex(sha256(buf));
  } finally {
    buf.fill(0);
  }
}

export function verifyEntropyCommitment(commitmentHex: string, systemRevealHex: string): boolean {
  if (!/^[0-9a-f]{64}$/i.test(commitmentHex) || systemRevealHex.length < 32 || systemRevealHex.length % 2 !== 0) {
    return false;
  }
  const sys = new Uint8Array(systemRevealHex.length / 2);
  for (let i = 0; i < sys.length; i++) {
    sys[i] = Number.parseInt(systemRevealHex.slice(i * 2, i * 2 + 2), 16);
  }
  try {
    return computeEntropyCommitment(sys).toLowerCase() === commitmentHex.toLowerCase();
  } finally {
    sys.fill(0);
  }
}

export type EntropyFinalizeResult = {
  entropy: Uint8Array;
  commitmentHex: string;
  sourcesUsed: EntropySourceId[];
  estimatedBits: number;
  health: EntropyHealthReport;
  /** Non-secret SHA-256 audit fingerprint of the combined user/sensor contributions. */
  contributionDigestHex: string;
};

/**
 * Multi-source orthogonal entropy session with Commit-Reveal anti-bias guarantee:
 * 1. `commitSystemTrng(bytes)` health-checks & locks OS CSPRNG bytes and returns `SHA256("cws-entropy-commit-v1:" || sys)` BEFORE user inputs touch/dice/camera noise.
 * 2. `addSource(sourceId, rawBytes, estimatedMinBits)` absorbs physical/manual entropy with domain separation.
 * 3. `finalize(byteLength)` extracts with HKDF-SHA512 + expands with HMAC-DRBG(SHA-512), then wipes internal buffers.
 */
export class MultiSourceEntropySession {
  private sysPrimary: Uint8Array | null = null;
  private sysSecondary: Uint8Array | null = null;
  private commitment = '';
  private sysHealth: EntropyHealthReport | null = null;
  private readonly contributions = new Map<EntropySourceId, { digest: Uint8Array; rawSampleLen: number; bits: number }>();

  commitSystemTrng(primary64B: Uint8Array, secondary64B?: Uint8Array): {
    commitmentHex: string;
    health: EntropyHealthReport;
  } {
    const combined = new Uint8Array(primary64B.length + (secondary64B?.length ?? 0));
    combined.set(primary64B, 0);
    if (secondary64B) {
      combined.set(secondary64B, primary64B.length);
    }
    const health = runEntropyHealthChecks(combined);
    combined.fill(0);
    if (!health.ok) {
      throw new Error(`OS TRNG health check failed: ${health.failedChecks.join(', ')}`);
    }
    wipeBytes(this.sysPrimary, this.sysSecondary);
    this.sysPrimary = primary64B.slice();
    this.sysSecondary = secondary64B ? secondary64B.slice() : null;
    this.sysHealth = health;
    this.commitment = computeEntropyCommitment(this.sysPrimary);
    return { commitmentHex: this.commitment, health };
  }

  get commitmentHex(): string {
    return this.commitment;
  }

  addSource(source: EntropySourceId, rawBytes: Uint8Array, estimatedBits: number): void {
    if (rawBytes.length === 0) {
      return;
    }
    const label = utf8.encode(`cws-source:${source}:`);
    const prev = this.contributions.get(source);
    const frame = concatDomainParts(label, prev?.digest ?? new Uint8Array(), rawBytes);
    const digest = sha512(frame);
    frame.fill(0);
    prev?.digest.fill(0);
    this.contributions.set(source, {
      digest,
      rawSampleLen: (prev?.rawSampleLen ?? 0) + rawBytes.length,
      bits: Math.min(512, (prev?.bits ?? 0) + Math.max(0, estimatedBits)),
    });
  }

  sources(): EntropySourceId[] {
    const out: EntropySourceId[] = [];
    if (this.sysPrimary) {
      out.push('os-trng');
    }
    for (const key of this.contributions.keys()) {
      if (key !== 'os-trng') {
        out.push(key);
      }
    }
    return out;
  }

  estimatedBits(): number {
    let total = this.sysPrimary ? Math.min(256, this.sysPrimary.length * 8) : 0;
    for (const [id, entry] of this.contributions.entries()) {
      if (id !== 'os-trng') {
        total += entry.bits;
      }
    }
    return Math.min(512, Math.round(total));
  }

  finalize(byteLength: number): EntropyFinalizeResult {
    if (!this.sysPrimary || !this.sysHealth) {
      throw new Error('system TRNG must be committed before finalize');
    }
    const orderedSources: EntropySourceId[] = ['cmos-camera', 'mems-imu', 'chaos-touch', 'manual-user'];
    const parts: Uint8Array[] = [this.sysSecondary ?? new Uint8Array()];
    const auditParts: Uint8Array[] = [];

    for (const id of orderedSources) {
      const item = this.contributions.get(id);
      if (item) {
        const tag = utf8.encode(id);
        const tagged = concatDomainParts(tag, item.digest);
        parts.push(tagged);
        auditParts.push(sha256(tagged));
      }
    }

    const ikm = concatDomainParts(...parts);
    const contributionDigestHex = bytesToEntropyHex(sha256(concatDomainParts(...auditParts))).slice(0, 32);
    const info = utf8.encode(`cws-multi-entropy-v2:${byteLength}:${this.commitment}`);
    const prk = hkdf(sha512, ikm, this.sysPrimary, info, 64);
    const drbg = new HmacDrbgSha512(prk, this.sysSecondary ?? undefined, info);

    try {
      const entropy = drbg.generate(byteLength);
      const sourcesUsed = this.sources();
      const bits = this.estimatedBits();
      const health = this.sysHealth;
      const commitmentHex = this.commitment;
      return {
        entropy,
        commitmentHex,
        sourcesUsed,
        estimatedBits: bits,
        health,
        contributionDigestHex,
      };
    } finally {
      drbg.wipe();
      prk.fill(0);
      ikm.fill(0);
      for (const p of parts) {
        p.fill(0);
      }
      this.wipe();
    }
  }

  wipe(): void {
    wipeBytes(this.sysPrimary, this.sysSecondary);
    this.sysPrimary = null;
    this.sysSecondary = null;
    for (const item of this.contributions.values()) {
      item.digest.fill(0);
    }
    this.contributions.clear();
  }
}

export type ManualQualityAssessment = {
  eventCount: number;
  requiredCount: number;
  estimatedBits: number;
  shannonRatio: number;
  biasWarning: string | null;
};

/**
 * Detects human keyboard mashing / patterned dice or coin sequences so users know when
 * manual rolls appear statistically non-uniform.
 */
export function assessManualEntropyQuality(
  kind: 'dice' | 'coin' | 'hex' | 'binary' | 'cards',
  rawInput: string,
  requiredBits: number,
): ManualQualityAssessment {
  if (kind === 'cards') {
    const cards = rawInput
      .toUpperCase()
      .replace(/10/g, 'T')
      .match(/[A2-9TJQK][CDHS♠♥♦♣]/g) ?? [];
    const unique = new Set(cards).size;
    const req = requiredBits <= 128 ? 32 : 52;
    const est = Math.round(unique * 4.34);
    const dupWarning = cards.length >= 8 && unique < cards.length * 0.75 ? 'manual.duplicateCards' : null;
    return {
      eventCount: cards.length,
      requiredCount: req,
      estimatedBits: est,
      shannonRatio: cards.length > 0 ? unique / cards.length : 1,
      biasWarning: dupWarning,
    };
  }

  let symbols = '';
  let alphabet = 6;
  let req = Math.ceil(requiredBits / Math.log2(6));

  if (kind === 'dice') {
    symbols = rawInput.replace(/[^1-6]/g, '');
    alphabet = 6;
    req = requiredBits === 256 ? 99 : Math.ceil(requiredBits / Math.log2(6));
  } else if (kind === 'coin') {
    symbols = rawInput.toUpperCase().replace(/1/g, 'H').replace(/0/g, 'T').replace(/[^HT]/g, '');
    alphabet = 2;
    req = requiredBits;
  } else if (kind === 'binary') {
    symbols = rawInput.replace(/[^01]/g, '');
    alphabet = 2;
    req = requiredBits;
  } else {
    symbols = rawInput.toLowerCase().replace(/[^0-9a-f]/g, '');
    alphabet = 16;
    req = requiredBits / 4;
  }

  const n = symbols.length;
  if (n < 12) {
    return {
      eventCount: n,
      requiredCount: req,
      estimatedBits: Math.floor(n * Math.log2(alphabet)),
      shannonRatio: 1,
      biasWarning: null,
    };
  }

  const freq = new Map<string, number>();
  let maxRun = 1;
  let curRun = 1;
  let stepPattern = 0;
  for (let i = 0; i < n; i++) {
    const ch = symbols[i]!;
    freq.set(ch, (freq.get(ch) ?? 0) + 1);
    if (i > 0) {
      if (ch === symbols[i - 1]) {
        curRun++;
        if (curRun > maxRun) maxRun = curRun;
      } else {
        curRun = 1;
      }
      const prevCode = symbols.charCodeAt(i - 1);
      const curCode = symbols.charCodeAt(i);
      if (curCode - prevCode === 1 || prevCode - curCode === alphabet - 1) {
        stepPattern++;
      }
    }
  }

  let h = 0;
  for (const count of freq.values()) {
    const p = count / n;
    h -= p * Math.log2(p);
  }
  const maxH = Math.log2(alphabet);
  const ratio = h / maxH;
  let biasWarning: string | null = null;
  const runLimit = alphabet === 2 ? 14 : 7;
  if (maxRun >= runLimit) {
    biasWarning = 'manual.repeatedRun';
  } else if (stepPattern > n * 0.55) {
    biasWarning = 'manual.sequentialPattern';
  } else if (n >= 24 && ratio < 0.72) {
    biasWarning = 'manual.lowDistribution';
  }

  return {
    eventCount: n,
    requiredCount: req,
    estimatedBits: Math.floor(n * Math.log2(alphabet) * Math.min(1, ratio)),
    shannonRatio: ratio,
    biasWarning,
  };
}
