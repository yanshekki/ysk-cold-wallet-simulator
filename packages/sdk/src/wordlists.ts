import { entropyToMnemonic, mnemonicToEntropy, mnemonicToSeedSync, validateMnemonic } from '@scure/bip39';
import { wordlist as cs } from '@scure/bip39/wordlists/czech';
import { wordlist as en } from '@scure/bip39/wordlists/english';
import { wordlist as fr } from '@scure/bip39/wordlists/french';
import { wordlist as it } from '@scure/bip39/wordlists/italian';
import { wordlist as ja } from '@scure/bip39/wordlists/japanese';
import { wordlist as ko } from '@scure/bip39/wordlists/korean';
import { wordlist as pt } from '@scure/bip39/wordlists/portuguese';
import { wordlist as zhCN } from '@scure/bip39/wordlists/simplified-chinese';
import { wordlist as es } from '@scure/bip39/wordlists/spanish';
import { wordlist as zhHK } from '@scure/bip39/wordlists/traditional-chinese';
import { sha256 } from '@noble/hashes/sha2';
import { entropyByteLength, isBip39WordCount, type Bip39WordCount } from './entropy';

export type Bip39WordlistId =
  | 'en'
  | 'zh-HK'
  | 'zh-CN'
  | 'ja'
  | 'ko'
  | 'es'
  | 'fr'
  | 'it'
  | 'pt'
  | 'cs';

export type Bip39WordlistMeta = {
  id: Bip39WordlistId;
  label: string;
  bip85Code: number;
  latinFourCharUnique: boolean;
  words: readonly string[];
};

export const BIP39_WORDLISTS: Record<Bip39WordlistId, Bip39WordlistMeta> = {
  en: { id: 'en', label: 'English', bip85Code: 0, latinFourCharUnique: true, words: en },
  'zh-HK': { id: 'zh-HK', label: '繁體中文（香港）', bip85Code: 5, latinFourCharUnique: false, words: zhHK },
  'zh-CN': { id: 'zh-CN', label: '简体中文', bip85Code: 4, latinFourCharUnique: false, words: zhCN },
  ja: { id: 'ja', label: '日本語', bip85Code: 1, latinFourCharUnique: false, words: ja },
  ko: { id: 'ko', label: '한국어', bip85Code: 2, latinFourCharUnique: false, words: ko },
  es: { id: 'es', label: 'Español', bip85Code: 3, latinFourCharUnique: true, words: es },
  fr: { id: 'fr', label: 'Français', bip85Code: 6, latinFourCharUnique: true, words: fr },
  it: { id: 'it', label: 'Italiano', bip85Code: 7, latinFourCharUnique: true, words: it },
  pt: { id: 'pt', label: 'Português', bip85Code: 9, latinFourCharUnique: true, words: pt },
  cs: { id: 'cs', label: 'Čeština', bip85Code: 8, latinFourCharUnique: true, words: cs },
};

export const BIP39_WORDLIST_IDS: Bip39WordlistId[] = [
  'en',
  'zh-HK',
  'zh-CN',
  'ja',
  'ko',
  'es',
  'fr',
  'it',
  'pt',
  'cs',
];

const NORMALIZED_SETS: Record<Bip39WordlistId, Map<string, string>> = Object.fromEntries(
  BIP39_WORDLIST_IDS.map((id) => {
    const map = new Map<string, string>();
    for (const w of BIP39_WORDLISTS[id].words) {
      map.set(w.normalize('NFKD').toLowerCase(), w);
    }
    return [id, map];
  }),
) as Record<Bip39WordlistId, Map<string, string>>;

export function normalizeUnicodeMnemonicTokens(raw: string): string[] {
  return raw
    .normalize('NFKD')
    .replace(/\u3000/g, ' ')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

export function getBip39Wordlist(id: Bip39WordlistId = 'en'): string[] {
  return (BIP39_WORDLISTS[id] ?? BIP39_WORDLISTS.en).words as string[];
}

export function mnemonicFromEntropyLocalized(entropy: Uint8Array, lang: Bip39WordlistId = 'en'): string {
  const words = getBip39Wordlist(lang);
  const phrase = entropyToMnemonic(entropy, words);
  return lang === 'ja' ? phrase.replace(/ /g, '\u3000') : phrase;
}

export function detectBip39Wordlist(raw: string): Bip39WordlistId | null {
  const tokens = normalizeUnicodeMnemonicTokens(raw);
  if (tokens.length === 0) {
    return null;
  }
  // If Single-character CJK tokens without spaces were pasted (e.g. 12 CJK chars together), split chars:
  const expanded =
    tokens.length === 1 && /^[\u4e00-\u9fff]{12,24}$/.test(tokens[0]!)
      ? Array.from(tokens[0]!)
      : tokens;

  let bestId: Bip39WordlistId | null = null;
  let bestHits = 0;
  for (const id of BIP39_WORDLIST_IDS) {
    const map = NORMALIZED_SETS[id];
    let hits = 0;
    for (const tok of expanded) {
      if (map.has(tok)) {
        hits++;
      }
    }
    if (hits > bestHits) {
      bestHits = hits;
      bestId = id;
    }
    if (hits === expanded.length && isBip39WordCount(expanded.length)) {
      const canonical = expanded.map((t) => map.get(t)!).join(' ');
      if (validateMnemonic(canonical, getBip39Wordlist(id))) {
        return id;
      }
    }
  }
  return bestHits >= Math.ceil(expanded.length * 0.6) ? bestId : null;
}

export function parseLocalizedBip39Mnemonic(raw: string, preferredLang?: Bip39WordlistId): {
  entropy: Uint8Array;
  canonicalMnemonic: string;
  seed64: (passphrase?: string) => Uint8Array;
  wordlist: Bip39WordlistId;
  wordCount: Bip39WordCount;
} {
  let tokens = normalizeUnicodeMnemonicTokens(raw);
  if (tokens.length === 1 && /^[\u4e00-\u9fff]{12,24}$/.test(tokens[0]!)) {
    tokens = Array.from(tokens[0]!);
  }
  const lang = preferredLang ?? detectBip39Wordlist(tokens.join(' ')) ?? 'en';
  const map = NORMALIZED_SETS[lang];
  const list = getBip39Wordlist(lang);

  const canonicalWords = tokens.map((tok) => {
    const exact = map.get(tok);
    if (exact) return exact;
    const expanded = expandFourLetterToken(tok, lang);
    return expanded ?? tok;
  });

  if (!isBip39WordCount(canonicalWords.length)) {
    throw new Error('invalid BIP39 word count');
  }
  const joined = canonicalWords.join(' ');
  if (!validateMnemonic(joined, list)) {
    throw new Error('invalid BIP39 mnemonic checksum');
  }
  const entropy = mnemonicToEntropy(joined, list);
  return {
    entropy,
    canonicalMnemonic: joined,
    seed64: (passphrase = '') => mnemonicToSeedSync(joined, passphrase),
    wordlist: lang,
    wordCount: canonicalWords.length,
  };
}

/**
 * In BIP-39 Latin wordlists (English, Spanish, French, Italian, Portuguese, Czech),
 * the first 4 characters uniquely identify every word out of 2048.
 */
export function expandFourLetterToken(token: string, lang: Bip39WordlistId = 'en'): string | null {
  const meta = BIP39_WORDLISTS[lang];
  if (!meta?.latinFourCharUnique) {
    return null;
  }
  const clean = token.normalize('NFKD').trim().toLowerCase();
  if (clean.length < 3) {
    return null;
  }
  const exact = NORMALIZED_SETS[lang].get(clean);
  if (exact) {
    return exact;
  }
  if (clean.length === 4) {
    const matches = meta.words.filter((w) => w.normalize('NFKD').toLowerCase().startsWith(clean));
    if (matches.length === 1) {
      return matches[0]!;
    }
  }
  return null;
}

/**
 * Checksum Word Calculator ("Final Word Picker"):
 * Given `wordCount - 1` valid BIP-39 words (11, 14, 17, 20, or 23), computes all valid
 * final checksum words (`128` for 12w, `64` for 15w, `32` for 18w, `16` for 21w, `8` for 24w).
 */
export function computeBip39ChecksumCandidates(
  partialWords: readonly string[],
  targetCount: Bip39WordCount,
  lang: Bip39WordlistId = 'en',
): string[] {
  if (partialWords.length !== targetCount - 1) {
    throw new Error(`expected ${targetCount - 1} words, got ${partialWords.length}`);
  }
  const list = getBip39Wordlist(lang);
  const map = NORMALIZED_SETS[lang];
  const indices: number[] = [];
  for (const raw of partialWords) {
    const norm = raw.normalize('NFKD').trim().toLowerCase();
    const word = map.get(norm) ?? expandFourLetterToken(norm, lang);
    if (!word) {
      throw new Error(`unknown BIP39 word: ${raw}`);
    }
    const idx = list.indexOf(word);
    if (idx < 0) {
      throw new Error(`unknown BIP39 word: ${raw}`);
    }
    indices.push(idx);
  }

  const entBytes = entropyByteLength(targetCount);
  const entBits = entBytes * 8;
  const csBits = entBits / 32;
  const remainingEntBits = 11 - csBits; // 7 for 12w, 3 for 24w
  const candidateCount = 1 << remainingEntBits;

  // Pack the first (targetCount - 1) * 11 bits into a bit buffer
  const prefixBits: number[] = [];
  for (const idx of indices) {
    for (let b = 10; b >= 0; b--) {
      prefixBits.push((idx >>> b) & 1);
    }
  }

  const entropy = new Uint8Array(entBytes);
  const candidates: string[] = [];

  for (let tail = 0; tail < candidateCount; tail++) {
    entropy.fill(0);
    for (let i = 0; i < prefixBits.length; i++) {
      if (prefixBits[i]) {
        entropy[i >>> 3]! |= 1 << (7 - (i & 7));
      }
    }
    for (let b = 0; b < remainingEntBits; b++) {
      const bit = (tail >>> (remainingEntBits - 1 - b)) & 1;
      const pos = prefixBits.length + b;
      if (bit) {
        entropy[pos >>> 3]! |= 1 << (7 - (pos & 7));
      }
    }
    const hashByte = sha256(entropy)[0]!;
    const cs = hashByte >>> (8 - csBits);
    const finalIndex = (tail << csBits) | cs;
    candidates.push(list[finalIndex]!);
  }
  entropy.fill(0);
  return candidates;
}

/**
 * Titanium Punch-Plate Index Codec (`1..2048` standard 1-based or `0..2047` 0-based).
 */
export function parsePunchPlateIndices(
  input: string,
  base: 0 | 1 = 1,
  lang: Bip39WordlistId = 'en',
): { entropy: Uint8Array; mnemonic: string; wordCount: Bip39WordCount } {
  const nums = (input.match(/\d+/g) ?? []).map((n) => Number.parseInt(n, 10));
  if (!isBip39WordCount(nums.length)) {
    throw new Error('punch-plate must contain 12, 15, 18, 21, or 24 word numbers');
  }
  const list = getBip39Wordlist(lang);
  const words = nums.map((num) => {
    const idx = num - base;
    if (!Number.isInteger(idx) || idx < 0 || idx >= 2048) {
      throw new Error(`word index ${num} out of range (${base}..${2047 + base})`);
    }
    return list[idx]!;
  });
  const mnemonic = words.join(' ');
  if (!validateMnemonic(mnemonic, list)) {
    throw new Error('punch-plate word indices failed BIP39 checksum');
  }
  return {
    entropy: mnemonicToEntropy(mnemonic, list),
    mnemonic,
    wordCount: nums.length,
  };
}

export function encodePunchPlateIndices(
  mnemonic: string,
  base: 0 | 1 = 1,
  lang: Bip39WordlistId = 'en',
): number[] {
  const list = getBip39Wordlist(lang);
  const map = NORMALIZED_SETS[lang];
  const tokens = normalizeUnicodeMnemonicTokens(mnemonic);
  return tokens.map((tok) => {
    const w = map.get(tok);
    const idx = w ? list.indexOf(w) : -1;
    if (idx < 0) {
      throw new Error(`unknown BIP39 word: ${tok}`);
    }
    return idx + base;
  });
}
