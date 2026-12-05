import { sha256 } from '@noble/hashes/sha2';
import { entropyByteLength, type Bip39WordCount } from './entropy';

export type CustomEntropyKind = 'hex' | 'dice' | 'dice-sha256' | 'coin' | 'cards' | 'binary';

const utf8 = new TextEncoder();

export function entropyBitsForWordCount(wordCount: Bip39WordCount): number {
  return entropyByteLength(wordCount) * 8;
}

export function minHexChars(wordCount: Bip39WordCount): number {
  return entropyByteLength(wordCount) * 2;
}

/** Minimum 6-sided dice rolls: ceil(ENT / log2(6)) => 50 for 12w, 99/100 for 24w. */
export function minDiceRolls(wordCount: Bip39WordCount): number {
  return Math.ceil(entropyBitsForWordCount(wordCount) / Math.log2(6));
}

export function minCoinFlips(wordCount: Bip39WordCount): number {
  return entropyBitsForWordCount(wordCount);
}

export function minCustomEntropyEvents(kind: CustomEntropyKind, wordCount: Bip39WordCount): number {
  switch (kind) {
    case 'hex':
      return minHexChars(wordCount);
    case 'dice':
    case 'dice-sha256':
      return minDiceRolls(wordCount);
    case 'coin':
    case 'binary':
      return minCoinFlips(wordCount);
    case 'cards':
      return wordCount <= 12 ? 32 : 52;
  }
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bitsToBytes(bits: string): Uint8Array {
  const out = new Uint8Array(bits.length / 8);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  }
  return out;
}

const CARD_RANKS = 'A23456789TJQK';
const CARD_SUITS = 'CDHS';

export function normalizeCardDraws(input: string): string[] {
  const normalized = input
    .toUpperCase()
    .replace(/10/g, 'T')
    .replace(/♠/g, 'S')
    .replace(/♥/g, 'H')
    .replace(/♦/g, 'D')
    .replace(/♣/g, 'C');
  const tokens = normalized.match(/[A2-9TJQK][CDHS]/g) ?? [];
  return tokens.filter((tok) => CARD_RANKS.includes(tok[0]!) && CARD_SUITS.includes(tok[1]!));
}

/**
 * Custom physical randomness parser:
 * - `hex`: raw hexadecimal bytes (takes first ENT bits)
 * - `binary`: raw '0'/'1' bits (takes first ENT bits)
 * - `dice-sha256`: Coldcard / SeedSigner verifiable standard (`SHA256(utf8(rolls))[0..size]`)
 * - `dice`: zero-padded base-6 least-significant ENT bits (fixes leading-'6' rejection & MSB=1 bias)
 * - `coin`: 'H'/'T' or '1'/'0' coin flips conditioned via SHA-256 (`SHA256(utf8(flips))[0..size]`)
 * - `cards`: playing card draws (`AS KH TD...`, >= 32 cards for 128b, >= 52 cards for 256b) conditioned via SHA-256
 */
export function parseCustomEntropy(kind: CustomEntropyKind, input: string, wordCount: Bip39WordCount): Uint8Array {
  const size = entropyByteLength(wordCount);
  const bits = size * 8;
  if (kind === 'hex') {
    let hex = input.toLowerCase().replace(/[^0-9a-f]/g, '');
    if (hex.length % 2 === 1) {
      hex = hex.slice(0, -1);
    }
    if (hex.length < size * 2) {
      throw new Error('too few events');
    }
    return hexToBytes(hex.slice(0, size * 2));
  }
  if (kind === 'binary') {
    const bin = input.replace(/[^01]/g, '');
    if (bin.length < bits) {
      throw new Error('too few events');
    }
    return bitsToBytes(bin.slice(0, bits));
  }
  if (kind === 'coin') {
    const flips = input
      .toUpperCase()
      .replace(/HEADS?/g, 'H')
      .replace(/TAILS?/g, 'T')
      .replace(/1/g, 'H')
      .replace(/0/g, 'T')
      .replace(/[^HT]/g, '');
    if (flips.length < bits) {
      throw new Error('too few events');
    }
    return sha256(utf8.encode(flips)).slice(0, size);
  }
  if (kind === 'cards') {
    const cards = normalizeCardDraws(input);
    const minCards = bits <= 128 ? 32 : 52;
    if (cards.length < minCards) {
      throw new Error('too few events');
    }
    return sha256(utf8.encode(cards.join(' '))).slice(0, size);
  }
  if (kind === 'dice-sha256') {
    const rolls = input.replace(/[^1-6]/g, '');
    const minRolls = wordCount === 24 ? 99 : minDiceRolls(wordCount);
    if (rolls.length < minRolls) {
      throw new Error('too few events');
    }
    return sha256(utf8.encode(rolls)).slice(0, size);
  }
  const rawRolls = input.replace(/[^1-6]/g, '');
  if (rawRolls.length < minDiceRolls(wordCount)) {
    throw new Error('too few events');
  }
  const dice = rawRolls.replace(/6/g, '0');
  let value = 0n;
  for (const digit of dice) {
    value = value * 6n + BigInt(digit);
  }
  // Pad to full available bit capacity and take the least-significant `bits`
  // so leading '6' ('0') rolls never fail and MSB bit 0 is unbiased (0 or 1).
  const availableBits = Math.max(bits, Math.floor(dice.length * Math.log2(6)));
  const binary = value.toString(2).padStart(availableBits, '0');
  return bitsToBytes(binary.slice(-bits));
}

export function bytesToEntropyHex(bytes: Uint8Array): string {
  let hex = '';
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}
