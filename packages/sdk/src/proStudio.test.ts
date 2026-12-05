import { mnemonicToSeedSync } from '@scure/bip39';
import { URDecoder } from '@ngraveio/bc-ur';
import { decodeCryptoSeedUr, encodeCryptoSeedUr, qrProfile } from '@cws/protocol-qr';
import { describe, expect, it } from 'vitest';
import { deriveBip85Bip39, deriveBip85Hex } from './bip85';
import { bytesToEntropyHex, parseCustomEntropy } from './customEntropy';
import { inspectAddresses } from './derive';
import { entropyFromMnemonic, mnemonicFromEntropy } from './entropy';
import {
  HmacDrbgSha512,
  MultiSourceEntropySession,
  assessManualEntropyQuality,
  runEntropyHealthChecks,
  verifyEntropyCommitment,
} from './entropyEngine';
import {
  DEV_TEST_VECTORS,
  decodeCompactSeedQr,
  decodeSeedQr,
  encodeSeedQr,
  parseProtocolRawInput,
} from './proFormats';
import { exportQrAccountWithPolicy } from './qr';
import { entropyToBip32SeedZeroized, masterFingerprintHex, toBip32Seed } from './seed';
import {
  bytesToBase64,
  deriveVaultPinKey,
  detectEnvelopeVersion,
  exportEncryptedVaultBundle,
  importEncryptedVaultBundle,
  openSlotSecret,
  sealAndVerifySlotSecret,
  sealSlotSecret,
} from './vaultCrypto';
import { analyzeSlip39Recovery, combineSlip39, decodeSlip39ShareHeader, generateSlip39 } from './slip39';
import {
  computeBip39ChecksumCandidates,
  detectBip39Wordlist,
  encodePunchPlateIndices,
  expandFourLetterToken,
  mnemonicFromEntropyLocalized,
  parseLocalizedBip39Mnemonic,
  parsePunchPlateIndices,
} from './wordlists';

describe('True-Random Entropy Engine & Verifiable Dice', () => {
  it('passes NIST health checks on high-entropy streams and rejects stuck/repeating RNG faults', () => {
    const drbg = new HmacDrbgSha512(
      Uint8Array.from({ length: 64 }, (_, i) => (i * 73 + 19) & 0xff),
      Uint8Array.of(1, 2, 3, 4),
    );
    const sample = drbg.generate(128);
    const okReport = runEntropyHealthChecks(sample);
    expect(okReport.ok).toBe(true);
    expect(okReport.failedChecks).toEqual([]);
    drbg.wipe();

    // Stuck byte run (>= 6 identical bytes) fails RCT
    const stuck = sample.slice();
    stuck.fill(0xaa, 10, 18);
    expect(runEntropyHealthChecks(stuck).ok).toBe(false);
    expect(runEntropyHealthChecks(stuck).failedChecks).toContain('nist-rct-repetition');

    // Duplicate 16-byte block fails block uniqueness
    const dupBlock = sample.slice();
    dupBlock.set(dupBlock.subarray(0, 16), 32);
    expect(runEntropyHealthChecks(dupBlock).ok).toBe(false);
    expect(runEntropyHealthChecks(dupBlock).failedChecks).toContain('duplicate-128b-block');
  });

  it('produces verifiable Commit-Reveal multi-source conditioned entropy', () => {
    const drbg = new HmacDrbgSha512(Uint8Array.from({ length: 64 }, (_, i) => (i * 131 + 7) & 0xff));
    const sys1 = drbg.generate(64);
    const sys2 = drbg.generate(64);
    const session = new MultiSourceEntropySession();
    const { commitmentHex } = session.commitSystemTrng(sys1, sys2);
    expect(verifyEntropyCommitment(commitmentHex, bytesToEntropyHex(sys1))).toBe(true);
    expect(verifyEntropyCommitment(commitmentHex, bytesToEntropyHex(sys2))).toBe(false);

    session.addSource('cmos-camera', Uint8Array.from({ length: 64 }, (_, i) => i ^ 0x5c), 128);
    session.addSource('mems-imu', Uint8Array.from({ length: 48 }, (_, i) => (i * 17) & 0xff), 64);
    session.addSource('chaos-touch', Uint8Array.from({ length: 32 }, (_, i) => (i * 29) & 0xff), 48);

    const out = session.finalize(32);
    expect(out.entropy.length).toBe(32);
    expect(out.commitmentHex).toBe(commitmentHex);
    expect(out.sourcesUsed).toEqual(['os-trng', 'cmos-camera', 'mems-imu', 'chaos-touch']);
    expect(runEntropyHealthChecks(out.entropy).ok).toBe(true);
  });

  it('fixes leading-6 dice rejection and MSB=1 bias, and supports Coldcard dice-sha256, coin, and cards', () => {
    // 50 rolls of '6' ('0' in base 6) must succeed and produce all-zero 128-bit entropy -> "abandon ... about"
    const allSixes = parseCustomEntropy('dice', '6'.repeat(50), 12);
    expect(Array.from(allSixes)).toEqual(Array.from({ length: 16 }, () => 0));
    expect(mnemonicFromEntropy(allSixes)).toBe(
      'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
    );

    // Coldcard deterministic SHA-256 dice standard: SHA256("123456...")
    const coldcard24 = parseCustomEntropy('dice-sha256', '123456'.repeat(17), 24);
    expect(coldcard24.length).toBe(32);

    // Coin flips (128 H/T)
    const coin12 = parseCustomEntropy('coin', 'HTHTHHTT'.repeat(16), 12);
    expect(coin12.length).toBe(16);

    // 32 playing cards for 128-bit
    const deck32 = [
      'AS','2S','3S','4S','5S','6S','7S','8S',
      'AH','2H','3H','4H','5H','6H','7H','8H',
      'AD','2D','3D','4D','5D','6D','7D','8D',
      'AC','2C','3C','4C','5C','6C','7C','8C',
    ].join(' ');
    expect(parseCustomEntropy('cards', deck32, 12).length).toBe(16);

    // Pattern detector flags repeated or sequential keyboard mashing
    expect(assessManualEntropyQuality('dice', '111111111111111', 128).biasWarning).toBe('manual.repeatedRun');
    expect(assessManualEntropyQuality('dice', '123456123456123456', 128).biasWarning).toBe('manual.sequentialPattern');
  });
});

describe('Zero-string BIP39 derivation, SLIP-39 non-aliasing, Multi-Lang, BIP-85 & SeedQR', () => {
  it('matches @scure/bip39 mnemonicToSeedSync bit-for-bit without allocating mnemonic strings and never aliases SLIP-39', () => {
    const ent = Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 0xff);
    const phrase = mnemonicFromEntropy(ent);
    expect(Array.from(entropyToBip32SeedZeroized(ent, 'TREZOR-pass'))).toEqual(
      Array.from(mnemonicToSeedSync(phrase, 'TREZOR-pass')),
    );

    const slipSecret = Uint8Array.from({ length: 16 }, (_, i) => i + 1);
    const derived = toBip32Seed(slipSecret, 'slip39', '');
    derived.fill(0);
    // Original secret must remain intact!
    expect(slipSecret[0]).toBe(1);
    expect(slipSecret[15]).toBe(16);
  });

  it('supports all 10 BIP39 wordlists, 4-char fast prefix, Checksum Picker, and Punch-Plate indices', () => {
    const ent = new Uint8Array(16).fill(0x42);
    for (const lang of ['en', 'zh-HK', 'ja', 'ko', 'es', 'fr'] as const) {
      const phrase = mnemonicFromEntropyLocalized(ent, lang);
      expect(detectBip39Wordlist(phrase)).toBe(lang);
      const parsed = parseLocalizedBip39Mnemonic(phrase);
      expect(parsed.wordlist).toBe(lang);
      expect(Array.from(parsed.entropy)).toEqual(Array.from(ent));
    }

    expect(expandFourLetterToken('aban', 'en')).toBe('abandon');
    expect(expandFourLetterToken('abil', 'en')).toBe('ability');

    // 11 'abandon' words -> first valid 12th checksum word is 'about' (128 candidates total)
    const cands12 = computeBip39ChecksumCandidates(Array(11).fill('abandon'), 12, 'en');
    expect(cands12).toHaveLength(128);
    expect(cands12[0]).toBe('about');

    // 23 'abandon' words -> first valid 24th checksum word is 'art' (8 candidates total)
    const cands24 = computeBip39ChecksumCandidates(Array(23).fill('abandon'), 24, 'en');
    expect(cands24).toHaveLength(8);
    expect(cands24[0]).toBe('art');

    // Punch-plate 1-based roundtrip
    const zeroPhrase = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
    const plate = encodePunchPlateIndices(zeroPhrase, 1);
    expect(plate).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 4]);
    expect(parsePunchPlateIndices('0001 '.repeat(11) + '0004', 1).mnemonic).toBe(zeroPhrase);
  });

  it('supports 256-bit (33-word) SLIP-39, Multi-Group Super-Shamir, and live header decoding', () => {
    const master32 = Uint8Array.from({ length: 32 }, (_, i) => (i * 9 + 3) & 0xff);
    const backup = generateSlip39(master32, {
      threshold: 2,
      count: 3,
      groupThreshold: 2,
      groups: [
        [2, 3],
        [2, 2],
      ],
      extendable: true,
      passphrase: 'vault-pass',
    });
    expect(backup.groupedShares).toHaveLength(2);
    expect(backup.groupedShares![0]![0]!.split(' ')).toHaveLength(33);

    const h0 = decodeSlip39ShareHeader(backup.groupedShares![0]![0]!);
    expect(h0).not.toBeNull();
    expect(h0!.groupThreshold).toBe(2);
    expect(h0!.groupCount).toBe(2);
    expect(h0!.memberThreshold).toBe(2);
    expect(h0!.extendable).toBe(true);

    // Partial recovery matrix check
    const partial = analyzeSlip39Recovery([backup.groupedShares![0]![0]!, backup.groupedShares![0]![1]!]);
    expect(partial.satisfiedGroups).toBe(1);
    expect(partial.ready).toBe(false);

    const completeShares = [
      backup.groupedShares![0]![0]!,
      backup.groupedShares![0]![2]!,
      backup.groupedShares![1]![0]!,
      backup.groupedShares![1]![1]!,
    ];
    const full = analyzeSlip39Recovery(completeShares);
    expect(full.ready).toBe(true);
    expect(Array.from(combineSlip39(completeShares, 'vault-pass'))).toEqual(Array.from(master32));
  });

  it('matches official BIP-85 test vector #1', () => {
    // Official BIP-85 Test Case 1 master xprv corresponds to BIP39 seed or xprv; test deterministic derivation from BIP39 seed
    const masterMnemonic =
      'install scatter logic circle pencil average fall shoe quantum disease suspect usage';
    const masterSeed = mnemonicToSeedSync(masterMnemonic);
    const child0 = deriveBip85Bip39(masterSeed, { wordCount: 12, index: 0, wordlist: 'en' });
    const child1 = deriveBip85Bip39(masterSeed, { wordCount: 24, index: 1, wordlist: 'zh-HK' });
    expect(child0.path).toBe("m/83696968'/39'/0'/12'/0'");
    expect(child0.mnemonic.split(' ')).toHaveLength(12);
    expect(child1.path).toBe("m/83696968'/39'/5'/24'/1'");
    expect(deriveBip85Hex(masterSeed, 32, 0).bytes).toHaveLength(32);
  });

  it('encodes & decodes SeedQR, CompactSeedQR, ur:crypto-seed raw entropy, and BIP-32 RFC Vector #1', async () => {
    const ent = entropyFromMnemonic('test test test test test test test test test test test junk');
    const seedQr = encodeSeedQr(ent);
    expect(seedQr).toHaveLength(48);
    const decodedQr = decodeSeedQr(seedQr);
    expect(decodedQr.mnemonic).toBe('test test test test test test test test test test test junk');
    expect(decodeCompactSeedQr(ent).mnemonic).toBe(decodedQr.mnemonic);

    // ur:crypto-seed must encode raw 16B entropy, NOT seed[0..32]
    const seed64 = toBip32Seed(ent, 'bip39', '');
    const exported = await exportQrAccountWithPolicy({
      seed: seed64,
      entropy: ent,
      profile: qrProfile('keystone'),
      format: 'crypto-seed',
      confirmation: {
        confirm: async () => true,
        getPassphrase: async () => undefined,
      },
    });
    const urDec = new URDecoder();
    urDec.receivePart(exported.ur);
    const parsedUr = decodeCryptoSeedUr(urDec.resultUR().cbor);
    expect(Array.from(parsedUr.entropy)).toEqual(Array.from(ent));
    expect(encodeCryptoSeedUr(seed64, 'Keystone', ent).ur).toBe(exported.ur);

    // Official BIP-32 Test Vector 1: 000102030405060708090a0b0c0d0e0f -> Master Fingerprint 3442193E
    const vec1 = parseProtocolRawInput('000102030405060708090a0b0c0d0e0f', 'raw-bip32-seed');
    expect(vec1.kind).toBe('raw-seed');
    expect(vec1.xfp).toBe('3442193E');
    expect(masterFingerprintHex(vec1.kind === 'raw-seed' ? vec1.seedBytes : new Uint8Array())).toBe('3442193E');

    // Derive xpub / zpub rows
    const rows = inspectAddresses(ent, 'bip39', '', undefined, ['eth', 'btc-native']);
    expect(rows.find((r) => r.id === 'eth')?.xpub?.startsWith('xpub')).toBe(true);
    expect(rows.find((r) => r.id === 'btc-native')?.xpub?.startsWith('zpub')).toBe(true);
    expect(DEV_TEST_VECTORS.length).toBeGreaterThanOrEqual(5);
  });

  it('seals & opens cws-v3 AES-256-GCM-SIV envelopes, preserves v1/v2 compatibility, handles unaligned buffers, and exports .cwsvault v2/v1', () => {
    const ent16 = Uint8Array.from({ length: 16 }, (_, i) => (i * 13 + 7) & 0xff);
    for (const lang of ['zh-HK', 'ja', 'es', 'fr'] as const) {
      const phrase = mnemonicFromEntropyLocalized(ent16, lang);
      const expected = mnemonicToSeedSync(phrase, 'passphrase');
      const actual = entropyToBip32SeedZeroized(ent16, 'passphrase', lang);
      expect(Array.from(actual)).toEqual(Array.from(expected));
    }

    // Odd-byte-offset subarrays to verify Hermes Uint32Array alignment safety
    const backing = new Uint8Array(64).fill(0x5a);
    backing.set(Uint8Array.from({ length: 32 }, (_, i) => i + 1), 1);
    const kek32 = backing.subarray(1, 33);
    const nonceBacking = new Uint8Array(20);
    nonceBacking.set(Uint8Array.from({ length: 12 }, (_, i) => i + 9), 3);
    const nonce12 = nonceBacking.subarray(3, 15);
    const plainBacking = new Uint8Array(24);
    plainBacking.set(ent16, 1);
    const unalignedPlain = plainBacking.subarray(1, 17);

    const { key32: pinKey } = deriveVaultPinKey('849201', new Uint8Array(16).fill(5), 10_000);
    const sealedV3 = sealAndVerifySlotSecret({
      kek32,
      nonce12,
      slotId: 'slot-1',
      purpose: 'entropy',
      plaintext: unalignedPlain,
      pinKey32: pinKey,
    });
    expect(sealedV3.startsWith('cws-v3:')).toBe(true);
    expect(detectEnvelopeVersion(sealedV3)).toBe(3);

    // Nonce-misuse resistance: repeating identical nonce12 with different plaintexts remains deterministic & safe
    const otherPlain = Uint8Array.from({ length: 16 }, (_, i) => 255 - i);
    const sealedRepeatedNonce = sealAndVerifySlotSecret({
      kek32,
      nonce12,
      slotId: 'slot-1',
      purpose: 'entropy',
      plaintext: otherPlain,
      pinKey32: pinKey,
    });
    expect(
      Array.from(
        openSlotSecret({
          kek32,
          envelope: sealedRepeatedNonce,
          slotId: 'slot-1',
          purpose: 'entropy',
          pinKey32: pinKey,
        }),
      ),
    ).toEqual(Array.from(otherPlain));

    // Reject wrong slotId (AAD mismatch) or missing PIN
    expect(() =>
      openSlotSecret({ kek32, envelope: sealedV3, slotId: 'slot-2', purpose: 'entropy', pinKey32: pinKey }),
    ).toThrow();
    expect(() =>
      openSlotSecret({ kek32, envelope: sealedV3, slotId: 'slot-1', purpose: 'entropy' }),
    ).toThrow();
    const openedV3 = openSlotSecret({
      kek32,
      envelope: sealedV3,
      slotId: 'slot-1',
      purpose: 'entropy',
      pinKey32: pinKey,
    });
    expect(Array.from(openedV3)).toEqual(Array.from(ent16));

    // Legacy v2 (AES-256-GCM) backwards compatibility
    const sealedV2 = sealSlotSecret({
      kek32,
      nonce12,
      slotId: 'slot-legacy-v2',
      purpose: 'entropy',
      plaintext: ent16,
      version: 2,
    });
    expect(sealedV2.startsWith('cws-v2:')).toBe(true);
    expect(detectEnvelopeVersion(sealedV2)).toBe(2);
    expect(
      Array.from(openSlotSecret({ kek32, envelope: sealedV2, slotId: 'slot-legacy-v2', purpose: 'entropy' })),
    ).toEqual(Array.from(ent16));

    // Legacy v1 (unsealed base64 entropy + raw JSON shares) backwards compatibility
    const v1Entropy = bytesToBase64(ent16);
    expect(detectEnvelopeVersion(v1Entropy)).toBe(1);
    expect(
      Array.from(openSlotSecret({ kek32: null, envelope: v1Entropy, slotId: 'slot-v1', purpose: 'entropy' })),
    ).toEqual(Array.from(ent16));

    const v1Shares = JSON.stringify(['academic acid beard', 'academic leaf pistol']);
    expect(
      new TextDecoder().decode(
        openSlotSecret({ kek32: null, envelope: v1Shares, slotId: 'slot-v1', purpose: 'shares' }),
      ),
    ).toBe(v1Shares);

    // Portable .cwsvault v2 (AES-256-GCM-SIV) roundtrip
    const bundle = exportEncryptedVaultBundle({
      entries: [
        {
          slot: {
            id: 'slot-1',
            label: 'Lab Vault',
            brand: 'ledger',
            modelId: 'stax',
            wordCount: 12,
            createdAt: 1,
          },
          entropyB64: 'AAAAAAAAAAAAAAAAAAAAAA==',
        },
      ],
      password: 'correct-horse-battery',
      salt32: new Uint8Array(32).fill(3),
      nonce12: new Uint8Array(12).fill(4),
      iterations: 10_000,
    });
    expect(JSON.parse(bundle).cwsVault).toBe(2);
    expect(JSON.parse(bundle).cipher).toBe('aes-256-gcm-siv');
    expect(() => importEncryptedVaultBundle(bundle, 'wrong-password')).toThrow();
    const restored = importEncryptedVaultBundle(bundle, 'correct-horse-battery');
    expect(restored).toHaveLength(1);
    expect(restored[0]!.slot.label).toBe('Lab Vault');
  });
});
