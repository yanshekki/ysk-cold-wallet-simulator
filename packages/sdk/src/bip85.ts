import { HDKey } from '@scure/bip32';
import { hmac } from '@noble/hashes/hmac';
import { sha512 } from '@noble/hashes/sha2';
import { bytesToEntropyHex } from './customEntropy';
import { entropyByteLength, type Bip39WordCount } from './entropy';
import { BIP39_WORDLISTS, mnemonicFromEntropyLocalized, type Bip39WordlistId } from './wordlists';

const BIP85_HMAC_KEY = new TextEncoder().encode('bip-entropy-from-k');

/**
 * BIP-85: Deterministic Entropy From BIP32 Keychains (`m/83696968'/...`).
 * Spec: https://github.com/bitcoin/bips/blob/master/bip-0085.mediawiki
 */
export function deriveBip85RawEntropy(masterSeed: Uint8Array, path: string): Uint8Array {
  if (!/^m\/83696968'(\/\d+')+$/.test(path)) {
    throw new Error(`BIP-85 path must be all-hardened under m/83696968' (got ${path})`);
  }
  const master = HDKey.fromMasterSeed(masterSeed);
  const child = master.derive(path);
  try {
    if (!child.privateKey || child.privateKey.length !== 32) {
      throw new Error('BIP-85 child private key missing');
    }
    return hmac(sha512, BIP85_HMAC_KEY, child.privateKey);
  } finally {
    child.wipePrivateData();
    master.wipePrivateData();
  }
}

export type Bip85Bip39Result = {
  path: string;
  entropy: Uint8Array;
  mnemonic: string;
  wordCount: Bip39WordCount;
  wordlist: Bip39WordlistId;
  index: number;
};

export function deriveBip85Bip39(
  masterSeed: Uint8Array,
  options: {
    wordCount?: Bip39WordCount;
    index?: number;
    wordlist?: Bip39WordlistId;
  } = {},
): Bip85Bip39Result {
  const wordCount = options.wordCount ?? 24;
  const index = options.index ?? 0;
  const wordlist = options.wordlist ?? 'en';
  if (!Number.isInteger(index) || index < 0 || index >= 0x80000000) {
    throw new Error('BIP-85 index must be a non-negative 31-bit integer');
  }
  const langCode = BIP39_WORDLISTS[wordlist].bip85Code;
  const path = `m/83696968'/39'/${langCode}'/${wordCount}'/${index}'`;
  const raw64 = deriveBip85RawEntropy(masterSeed, path);
  const size = entropyByteLength(wordCount);
  const entropy = raw64.slice(0, size);
  raw64.fill(0);
  const mnemonic = mnemonicFromEntropyLocalized(entropy, wordlist);
  return {
    path,
    entropy,
    mnemonic,
    wordCount,
    wordlist,
    index,
  };
}

export function deriveBip85Hex(
  masterSeed: Uint8Array,
  numBytes = 32,
  index = 0,
): { path: string; bytes: Uint8Array; hex: string } {
  if (!Number.isInteger(numBytes) || numBytes < 16 || numBytes > 64) {
    throw new Error('BIP-85 hex byte length must be between 16 and 64');
  }
  if (!Number.isInteger(index) || index < 0 || index >= 0x80000000) {
    throw new Error('BIP-85 index must be a non-negative 31-bit integer');
  }
  const path = `m/83696968'/128169'/${numBytes}'/${index}'`;
  const raw64 = deriveBip85RawEntropy(masterSeed, path);
  const bytes = raw64.slice(0, numBytes);
  raw64.fill(0);
  return {
    path,
    bytes,
    hex: bytesToEntropyHex(bytes),
  };
}
