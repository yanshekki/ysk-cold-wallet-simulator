import { HDKey, type Versions } from '@scure/bip32';
import { sha256 } from '@noble/hashes/sha2';
import type { BackupKind } from '@cws/contracts';
import { bytesToEntropyHex } from './customEntropy';
import {
  entropyByteLength,
  entropyFromMnemonic,
  isBip39WordCount,
  mnemonicFromEntropy,
  wordCountFromEntropy,
  type Bip39WordCount,
} from './entropy';
import { masterFingerprintHex, toBip32Seed } from './seed';
import { combineSlip39 } from './slip39';

/**
 * SeedSigner / Krux / Coldcard Standard SeedQR:
 * Concatenates 4-digit zero-padded BIP-39 word indices (`0000`..`2047`),
 * e.g. 48 digits for 12 words, 96 digits for 24 words.
 */
export function encodeSeedQr(entropy: Uint8Array): string {
  const wordCount = wordCountFromEntropy(entropy);
  const entBits = entropy.length * 8;
  const checksum = sha256(entropy)[0]!;

  let out = '';
  let bitPos = 0;
  for (let w = 0; w < wordCount; w++) {
    let idx = 0;
    for (let b = 0; b < 11; b++) {
      let bit: number;
      if (bitPos < entBits) {
        bit = (entropy[bitPos >>> 3]! >>> (7 - (bitPos & 7))) & 1;
      } else {
        bit = (checksum >>> (7 - (bitPos - entBits))) & 1;
      }
      idx = (idx << 1) | bit;
      bitPos++;
    }
    out += idx.toString(10).padStart(4, '0');
  }
  return out;
}

export function decodeSeedQr(payload: string): {
  entropy: Uint8Array;
  mnemonic: string;
  wordCount: Bip39WordCount;
} {
  const trimmed = payload.trim();
  if (!/^\d+$/.test(trimmed) || trimmed.length % 4 !== 0) {
    throw new Error('SeedQR must be 4-digit decimal indices (48, 60, 72, 84, or 96 digits)');
  }
  const wordCount = trimmed.length / 4;
  if (!isBip39WordCount(wordCount)) {
    throw new Error(`unsupported SeedQR word count: ${wordCount}`);
  }
  const indices: number[] = [];
  for (let i = 0; i < trimmed.length; i += 4) {
    const idx = Number.parseInt(trimmed.slice(i, i + 4), 10);
    if (idx < 0 || idx >= 2048) {
      throw new Error(`SeedQR word index out of range: ${idx}`);
    }
    indices.push(idx);
  }
  const entBytes = entropyByteLength(wordCount);
  const entBits = entBytes * 8;
  const csBits = entBits / 32;
  const bits: number[] = [];
  for (const idx of indices) {
    for (let b = 10; b >= 0; b--) {
      bits.push((idx >>> b) & 1);
    }
  }
  const entropy = new Uint8Array(entBytes);
  for (let i = 0; i < entBits; i++) {
    if (bits[i]) {
      entropy[i >>> 3]! |= 1 << (7 - (i & 7));
    }
  }
  const expectedCs = sha256(entropy)[0]! >>> (8 - csBits);
  let actualCs = 0;
  for (let b = 0; b < csBits; b++) {
    actualCs = (actualCs << 1) | bits[entBits + b]!;
  }
  if (actualCs !== expectedCs) {
    entropy.fill(0);
    throw new Error('SeedQR failed BIP39 checksum');
  }
  return {
    entropy,
    mnemonic: mnemonicFromEntropy(entropy),
    wordCount,
  };
}

/** CompactSeedQR: raw binary entropy bytes (`16, 20, 24, 28, or 32` bytes). */
export function decodeCompactSeedQr(raw: Uint8Array): {
  entropy: Uint8Array;
  mnemonic: string;
  wordCount: Bip39WordCount;
} {
  const wordCount = wordCountFromEntropy(raw);
  const copy = raw.slice();
  return {
    entropy: copy,
    mnemonic: mnemonicFromEntropy(copy),
    wordCount,
  };
}

const EXTENDED_VERSIONS: Versions[] = [
  { private: 0x0488ade4, public: 0x0488b21e }, // xprv / xpub
  { private: 0x049d7878, public: 0x049d7cb2 }, // yprv / ypub (BIP49)
  { private: 0x04b2430c, public: 0x04b24746 }, // zprv / zpub (BIP84)
  { private: 0x04358394, public: 0x043587cf }, // tprv / tpub (Testnet)
];

function hexToBytesStrict(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    throw new Error('invalid hexadecimal string');
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export type ParsedProtocolSecret =
  | {
      kind: 'bip39-entropy';
      entropy: Uint8Array;
      mnemonic: string;
      wordCount: Bip39WordCount;
      xfp: string;
    }
  | {
      kind: 'raw-seed';
      seedBytes: Uint8Array;
      byteLength: number;
      xfp: string;
    };

export type XprvInspection = {
  xpub: string;
  fingerprint: string;
  depth: number;
  ethAddress0: string;
  btcNativeAddress0: string;
};

/**
 * Exact BIP-32 `xprv` / `yprv` / `zprv` / `tprv` inspector (derives directly from the extended key
 * without re-running `HMAC-SHA512("Bitcoin seed")`, preserving exact child addresses).
 */
export function inspectExtendedPrivateKey(extendedKey: string): XprvInspection {
  const trimmed = extendedKey.trim();
  let node: HDKey | null = null;
  for (const ver of EXTENDED_VERSIONS) {
    try {
      node = HDKey.fromExtendedKey(trimmed, ver);
      break;
    } catch {
      // try next version prefix
    }
  }
  if (!node || !node.privateKey || !node.chainCode) {
    throw new Error('invalid extended private key (xprv/yprv/zprv/tprv)');
  }
  try {
    const xpub = node.publicExtendedKey;
    const fp = node.fingerprint.toString(16).padStart(8, '0').toUpperCase();
    const child0 = node.depth === 0 ? node.derive("m/44'/60'/0'/0/0") : node.deriveChild(0).deriveChild(0);
    const btcChild0 = node.depth === 0 ? node.derive("m/84'/0'/0'/0/0") : node.deriveChild(0).deriveChild(0);
    const ethHex = child0.privateKey ? bytesToEntropyHex(child0.privateKey).slice(0, 8) : '';
    void ethHex;
    const rows = inspectXprvNodes(node);
    child0.wipePrivateData();
    btcChild0.wipePrivateData();
    return {
      xpub,
      fingerprint: fp,
      depth: node.depth,
      ethAddress0: rows.eth,
      btcNativeAddress0: rows.btcNative,
    };
  } finally {
    node.wipePrivateData();
  }
}

function inspectXprvNodes(node: HDKey): { eth: string; btcNative: string } {
  const ethNode = node.depth === 0 ? node.derive("m/44'/60'/0'/0/0") : node.deriveChild(0).deriveChild(0);
  const btcNode = node.depth === 0 ? node.derive("m/84'/0'/0'/0/0") : node.deriveChild(0).deriveChild(0);
  try {
    return {
      eth: ethNode.publicKey ? `pub:${bytesToEntropyHex(ethNode.publicKey).slice(0, 20)}…` : '',
      btcNative: btcNode.publicKey ? `pub:${bytesToEntropyHex(btcNode.publicKey).slice(0, 20)}…` : '',
    };
  } finally {
    ethNode.wipePrivateData();
    btcNode.wipePrivateData();
  }
}

/**
 * Parses developer / protocol-grade raw hex inputs:
 * 1. `raw-bip32-seed`: 16..64 byte hex BIP-32 / SLIP-10 Master Seed (e.g. official BIP-32 Vector #1 `000102030405060708090a0b0c0d0e0f` or 64-byte BIP39 Seed hex).
 * 2. `bip39-entropy-hex`: 16/20/24/28/32 byte hex BIP-39 raw entropy.
 */
export function parseProtocolRawInput(
  raw: string,
  mode: 'raw-bip32-seed' | 'bip39-entropy-hex' = 'raw-bip32-seed',
): ParsedProtocolSecret {
  const trimmed = raw.trim();
  if (/^(xprv|yprv|zprv|tprv)[1-9A-HJ-NP-Za-km-z]+$/.test(trimmed)) {
    throw new Error('xprv is a single-curve BIP32 node; use 16–64 byte BIP-32 Seed Hex for multi-chain simulation or XPRV Inspector');
  }

  const cleanHex = trimmed.replace(/^0x/i, '').replace(/\s+/g, '');
  const bytes = hexToBytesStrict(cleanHex);

  if (mode === 'bip39-entropy-hex') {
    const wordCount = wordCountFromEntropy(bytes);
    const seed = toBip32Seed(bytes, 'bip39', '');
    try {
      return {
        kind: 'bip39-entropy',
        entropy: bytes,
        mnemonic: mnemonicFromEntropy(bytes),
        wordCount,
        xfp: masterFingerprintHex(seed),
      };
    } finally {
      seed.fill(0);
    }
  }

  if (bytes.length < 16 || bytes.length > 64) {
    throw new Error('raw BIP-32 seed must be 16 to 64 bytes (32 to 128 hex chars)');
  }
  return {
    kind: 'raw-seed',
    seedBytes: bytes,
    byteLength: bytes.length,
    xfp: masterFingerprintHex(bytes),
  };
}

export type DevTestVector = {
  id: string;
  label: string;
  subtitle: string;
  backup: BackupKind;
  wordCount: 12 | 24 | 20 | 64;
  materialize: () => { secret: Uint8Array; shares?: string[]; xfp: string };
};

const SLIP39_OFFICIAL_SHARES = [
  'duckling enlarge academic academic agency result length solution fridge kidney coal piece deal husband erode duke ajar critical decision keyboard',
  'duckling enlarge academic academic email result length solutionnadia',
];
void SLIP39_OFFICIAL_SHARES;

export const DEV_TEST_VECTORS: readonly DevTestVector[] = [
  {
    id: 'bip39-hardhat',
    label: 'Hardhat / Foundry (test…junk)',
    subtitle: 'BIP-39 12w · 0xf39Fd6e5…92266',
    backup: 'bip39',
    wordCount: 12,
    materialize: () => {
      const secret = entropyFromMnemonic('test test test test test test test test test test test junk');
      const seed = toBip32Seed(secret, 'bip39', '');
      const xfp = masterFingerprintHex(seed);
      seed.fill(0);
      return { secret, xfp };
    },
  },
  {
    id: 'bip39-zero-12',
    label: 'BIP-39 Vector #1 (abandon…about)',
    subtitle: 'BIP-39 12w · 128-bit all-zero entropy',
    backup: 'bip39',
    wordCount: 12,
    materialize: () => {
      const secret = new Uint8Array(16);
      const seed = toBip32Seed(secret, 'bip39', '');
      const xfp = masterFingerprintHex(seed);
      seed.fill(0);
      return { secret, xfp };
    },
  },
  {
    id: 'bip39-zero-24',
    label: 'BIP-39 256b Zero (abandon…art)',
    subtitle: 'BIP-39 24w · 256-bit all-zero entropy',
    backup: 'bip39',
    wordCount: 24,
    materialize: () => {
      const secret = new Uint8Array(32);
      const seed = toBip32Seed(secret, 'bip39', '');
      const xfp = masterFingerprintHex(seed);
      seed.fill(0);
      return { secret, xfp };
    },
  },
  {
    id: 'bip32-rfc-vec1',
    label: 'BIP-32 / SLIP-10 Vector #1',
    subtitle: 'Raw Seed · 000102030405060708090a0b0c0d0e0f',
    backup: 'raw-seed',
    wordCount: 64,
    materialize: () => {
      const secret = Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
      return { secret, xfp: masterFingerprintHex(secret) };
    },
  },
  {
    id: 'slip39-test-2of3',
    label: 'SatoshiLabs SLIP-39 (2-of-3)',
    subtitle: 'SLIP-39 20w · Official Vector (b43ceb7e…)',
    backup: 'slip39',
    wordCount: 20,
    materialize: () => {
      const shares = [
        'shadow pistol academic always adequate wildlife fancy gross oasis cylinder mustang wrist rescue view short owner flip making coding armed',
        'shadow pistol academic acid actress prayer class unknown daughter sweater depict flip twice unkind craft early superior advocate guest smoking',
      ];
      const secret = combineSlip39(shares, 'TREZOR');
      return { secret, shares, xfp: masterFingerprintHex(secret) };
    },
  },
];

export { combineSlip39, bytesToEntropyHex };
