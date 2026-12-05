/// <reference path="./slip39-shim.d.ts" />
import Slip39 from 'slip39';
import { normalizeWords, wordCountOf } from './entropy';
import { SLIP39_WORDLIST } from './slip39Wordlist';

export type Slip39Scheme = {
  threshold: number;
  count: number;
  groupThreshold?: number;
  groups?: Array<[number, number]>;
  extendable?: boolean;
  passphrase?: string;
};

export type Slip39Backup = {
  secret: Uint8Array;
  shares: string[];
  groupedShares?: string[][];
  scheme: Slip39Scheme;
};

export type Slip39ShareHeader = {
  identifier: number;
  identifierHex: string;
  extendable: boolean;
  iterationExponent: number;
  groupIndex: number;
  groupThreshold: number;
  groupCount: number;
  memberIndex: number;
  memberThreshold: number;
  wordCount: number;
  checksumValid: boolean;
};

export type Slip39GroupProgress = {
  groupIndex: number;
  memberThreshold: number;
  memberIndices: number[];
  satisfied: boolean;
};

export type Slip39RecoveryMatrix = {
  headers: Array<Slip39ShareHeader | null>;
  identifierHex: string | null;
  extendable: boolean | null;
  groupThreshold: number | null;
  groupCount: number | null;
  groups: Slip39GroupProgress[];
  satisfiedGroups: number;
  duplicateShareIndices: number[];
  mismatchedSetIndices: number[];
  invalidShareIndices: number[];
  ready: boolean;
};

const WORD_INDEX = new Map<string, number>(SLIP39_WORDLIST.map((w, i) => [w, i]));

function asBytes(value: number[] | Uint8Array): Uint8Array {
  return value instanceof Uint8Array ? value : Uint8Array.from(value);
}

export function generateSlip39(
  secret: Uint8Array,
  scheme: Slip39Scheme = { threshold: 1, count: 1 },
): Slip39Backup {
  if (secret.length < 16 || secret.length % 2 !== 0) {
    throw new Error('SLIP-39 master secret must be an even byte length >= 16 (e.g. 16 or 32 bytes)');
  }
  const multiGroups = scheme.groups && scheme.groups.length > 0 ? scheme.groups : [[scheme.threshold, scheme.count] as [number, number]];
  const groupThreshold = scheme.groupThreshold ?? 1;
  if (groupThreshold < 1 || groupThreshold > multiGroups.length) {
    throw new Error('SLIP-39 group threshold must be between 1 and group count');
  }
  for (const [m, n] of multiGroups) {
    if (n < 1 || n > 16) {
      throw new Error('SLIP-39 share count must be 1–16');
    }
    if (m < 1 || m > n) {
      throw new Error('SLIP-39 threshold must be between 1 and share count');
    }
    if (m === 1 && n > 1) {
      throw new Error('SLIP-39 forbids 1-of-N with N > 1; use 1-of-1 or threshold >= 2');
    }
  }

  const secretArr = Array.from(secret);
  try {
    const slip = Slip39.fromArray(secretArr, {
      passphrase: scheme.passphrase ?? '',
      threshold: groupThreshold,
      groups: multiGroups,
      extendableBackupFlag: scheme.extendable === false ? 0 : 1,
    });
    const groupedShares: string[][] = multiGroups.map((_, gIdx) =>
      slip.fromPath(`r/${gIdx}`).mnemonics.map((item) => normalizeWords(item)),
    );
    const shares = groupedShares.flat();
    return {
      secret: secret.slice(),
      shares,
      groupedShares,
      scheme: {
        ...scheme,
        groupThreshold,
        groups: multiGroups,
        extendable: scheme.extendable !== false,
      },
    };
  } finally {
    secretArr.fill(0);
  }
}

export function combineSlip39(shares: string[], passphrase = ''): Uint8Array {
  const normalized = shares.map(normalizeWords).filter((item) => item.length > 0);
  if (normalized.length === 0) {
    throw new Error('enter at least one SLIP-39 share');
  }
  try {
    return asBytes(Slip39.recoverSecret(normalized, passphrase));
  } catch (err) {
    throw new Error(err instanceof Error ? err.message : 'invalid SLIP-39 shares');
  }
}

export function isSlip39Mnemonic(mnemonic: string): boolean {
  const count = wordCountOf(mnemonic);
  if (count !== 20 && count !== 33) {
    return false;
  }
  try {
    return Slip39.validateMnemonic(normalizeWords(mnemonic));
  } catch {
    return false;
  }
}

/**
 * Decodes the 4-word SLIP-0039 metadata header as soon as >= 4 valid SLIP-39 words are typed:
 * - Word 0 (10b) + Word 1 (10b) = Identifier (15b) | ExtendableFlag (1b) | IterationExponent (4b)
 * - Word 2 (10b) + Word 3 (10b) = GroupIndex (4b) | (GroupThreshold - 1) (4b) | (GroupCount - 1) (4b) | MemberIndex (4b) | (MemberThreshold - 1) (4b)
 */
export function decodeSlip39ShareHeader(rawShare: string): Slip39ShareHeader | null {
  const words = normalizeWords(rawShare).split(' ').filter(Boolean);
  if (words.length < 4) {
    return null;
  }
  const w0 = WORD_INDEX.get(words[0]!);
  const w1 = WORD_INDEX.get(words[1]!);
  const w2 = WORD_INDEX.get(words[2]!);
  const w3 = WORD_INDEX.get(words[3]!);
  if (w0 === undefined || w1 === undefined || w2 === undefined || w3 === undefined) {
    return null;
  }
  const idAndExp = (w0 << 10) | w1;
  const identifier = (idAndExp >>> 5) & 0x7fff;
  const extendable = ((idAndExp >>> 4) & 0x1) === 1;
  const iterationExponent = idAndExp & 0x0f;

  const groupAndMember = (w2 << 10) | w3;
  const groupIndex = (groupAndMember >>> 16) & 0x0f;
  const groupThreshold = ((groupAndMember >>> 12) & 0x0f) + 1;
  const groupCount = ((groupAndMember >>> 8) & 0x0f) + 1;
  const memberIndex = (groupAndMember >>> 4) & 0x0f;
  const memberThreshold = (groupAndMember & 0x0f) + 1;

  const checksumValid = words.length === 20 || words.length === 33 ? isSlip39Mnemonic(words.join(' ')) : false;

  return {
    identifier,
    identifierHex: identifier.toString(16).toUpperCase().padStart(4, '0'),
    extendable,
    iterationExponent,
    groupIndex,
    groupThreshold,
    groupCount,
    memberIndex,
    memberThreshold,
    wordCount: words.length,
    checksumValid,
  };
}

export function analyzeSlip39Recovery(rawShares: readonly string[]): Slip39RecoveryMatrix {
  const headers = rawShares.map((s) => decodeSlip39ShareHeader(s));
  const firstValid = headers.find((h): h is Slip39ShareHeader => h !== null) ?? null;
  const duplicateShareIndices: number[] = [];
  const mismatchedSetIndices: number[] = [];
  const invalidShareIndices: number[] = [];
  const groupMap = new Map<number, { memberThreshold: number; members: Set<number> }>();
  const seenKeys = new Set<string>();

  headers.forEach((h, idx) => {
    const raw = normalizeWords(rawShares[idx] ?? '');
    if (!raw) {
      return;
    }
    if (!h) {
      invalidShareIndices.push(idx);
      return;
    }
    if (firstValid && (h.identifier !== firstValid.identifier || h.extendable !== firstValid.extendable)) {
      mismatchedSetIndices.push(idx);
      return;
    }
    const key = `${h.groupIndex}:${h.memberIndex}`;
    if (seenKeys.has(key)) {
      duplicateShareIndices.push(idx);
      return;
    }
    seenKeys.add(key);
    if ((h.wordCount === 20 || h.wordCount === 33) && !h.checksumValid) {
      invalidShareIndices.push(idx);
      return;
    }
    if (h.checksumValid) {
      const existing = groupMap.get(h.groupIndex) ?? {
        memberThreshold: h.memberThreshold,
        members: new Set<number>(),
      };
      existing.members.add(h.memberIndex);
      groupMap.set(h.groupIndex, existing);
    }
  });

  const groups: Slip39GroupProgress[] = Array.from(groupMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([groupIndex, g]) => ({
      groupIndex,
      memberThreshold: g.memberThreshold,
      memberIndices: Array.from(g.members).sort((a, b) => a - b),
      satisfied: g.members.size >= g.memberThreshold,
    }));

  const satisfiedGroups = groups.filter((g) => g.satisfied).length;
  const ready =
    firstValid !== null &&
    mismatchedSetIndices.length === 0 &&
    invalidShareIndices.length === 0 &&
    satisfiedGroups >= firstValid.groupThreshold;

  return {
    headers,
    identifierHex: firstValid?.identifierHex ?? null,
    extendable: firstValid?.extendable ?? null,
    groupThreshold: firstValid?.groupThreshold ?? null,
    groupCount: firstValid?.groupCount ?? null,
    groups,
    satisfiedGroups,
    duplicateShareIndices,
    mismatchedSetIndices,
    invalidShareIndices,
    ready,
  };
}
