import { HDKey } from '@scure/bip32';
import { pbkdf2 } from '@noble/hashes/pbkdf2';
import { sha256, sha512 } from '@noble/hashes/sha2';
import type { BackupKind, Bip39Language } from '@cws/contracts';
import { getBip39Wordlist } from './wordlists';

const utf8 = new TextEncoder();
const WORD_BYTES_CACHE = new Map<Bip39Language, Uint8Array[]>();

function getNormalizedWordBytes(language: Bip39Language): Uint8Array[] {
  let cached = WORD_BYTES_CACHE.get(language);
  if (!cached) {
    cached = getBip39Wordlist(language).map((w) => utf8.encode(w.normalize('NFKD')));
    WORD_BYTES_CACHE.set(language, cached);
  }
  return cached;
}

/**
 * Derives a 64-byte BIP39 seed directly from entropy bytes without allocating an
 * immutable JS mnemonic string on the heap across all 10 official BIP-39 wordlists.
 * Temporary word-buffer and salt bytes are zeroized before returning.
 */
export function entropyToBip32SeedZeroized(
  entropy: Uint8Array,
  passphrase: string | Uint8Array = '',
  wordlist: Bip39Language = 'en',
): Uint8Array {
  const entBits = entropy.length * 8;
  if (entBits !== 128 && entBits !== 160 && entBits !== 192 && entBits !== 224 && entBits !== 256) {
    throw new Error('entropy must be 16, 20, 24, 28, or 32 bytes');
  }
  const csBits = entBits / 32;
  const totalBits = entBits + csBits;
  const wordCount = totalBits / 11;
  const checksum = sha256(entropy)[0]!;
  const wordBytesTable = getNormalizedWordBytes(wordlist);

  const indices = new Uint16Array(wordCount);
  let bitPos = 0;
  for (let w = 0; w < wordCount; w++) {
    let idx = 0;
    for (let b = 0; b < 11; b++) {
      let bit: number;
      if (bitPos < entBits) {
        const byteIdx = bitPos >>> 3;
        const shift = 7 - (bitPos & 7);
        bit = (entropy[byteIdx]! >>> shift) & 1;
      } else {
        const csIdx = bitPos - entBits;
        bit = (checksum >>> (7 - csIdx)) & 1;
      }
      idx = (idx << 1) | bit;
      bitPos++;
    }
    indices[w] = idx;
  }

  let totalLen = wordCount - 1;
  for (let w = 0; w < wordCount; w++) {
    totalLen += wordBytesTable[indices[w]!]!.length;
  }
  const mnemonicBytes = new Uint8Array(totalLen);
  let offset = 0;
  for (let w = 0; w < wordCount; w++) {
    const wb = wordBytesTable[indices[w]!]!;
    mnemonicBytes.set(wb, offset);
    offset += wb.length;
    if (w < wordCount - 1) {
      // BIP-39 NFKD normalizes ideographic space (U+3000) to ASCII space (0x20).
      mnemonicBytes[offset++] = 0x20;
    }
  }
  indices.fill(0);

  const passNorm =
    typeof passphrase === 'string'
      ? utf8.encode(passphrase.normalize('NFKD'))
      : utf8.encode(new TextDecoder().decode(passphrase).normalize('NFKD'));
  const prefix = utf8.encode('mnemonic');
  const salt = new Uint8Array(prefix.length + passNorm.length);
  salt.set(prefix, 0);
  salt.set(passNorm, prefix.length);

  try {
    return pbkdf2(sha512, mnemonicBytes, salt, { c: 2048, dkLen: 64 });
  } finally {
    mnemonicBytes.fill(0);
    passNorm.fill(0);
    salt.fill(0);
  }
}

export function toBip32Seed(
  secret: Uint8Array,
  backup: BackupKind = 'bip39',
  passphrase: string | Uint8Array = '',
  wordlist: Bip39Language = 'en',
): Uint8Array {
  if (backup !== 'bip39') {
    // Always return a fresh copy so callers wiping seed never zeroize secret in place.
    return secret.slice();
  }
  return entropyToBip32SeedZeroized(secret, passphrase, wordlist);
}

/** Official 4-byte BIP32 Master Fingerprint (HASH160(masterPubKey)[0..4]) as 8 uppercase hex chars. */
export function masterFingerprintHex(seed: Uint8Array): string {
  const master = HDKey.fromMasterSeed(seed);
  try {
    return master.fingerprint.toString(16).padStart(8, '0').toUpperCase();
  } finally {
    master.wipePrivateData();
  }
}

/** First 4 bytes of SHA-256(seed) as 8 hex chars. Not secret. */
export function seedFingerprint(seed: Uint8Array): string {
  const hash = sha256(seed);
  let out = '';
  for (let i = 0; i < 4; i++) {
    out += hash[i]!.toString(16).padStart(2, '0');
  }
  return out.toUpperCase();
}

export function wipeBytes(...buffers: Array<Uint8Array | null | undefined>): void {
  for (const buffer of buffers) {
    buffer?.fill(0);
  }
}

export function passphraseBytes(value: string): Uint8Array {
  return utf8.encode(value);
}
