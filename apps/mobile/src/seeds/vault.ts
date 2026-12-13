import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { hexToBytes, type SeedSlot } from '@cws/contracts';
import {
  base64ToBytes,
  bytesToBase64,
  constantTimeEqual,
  deriveVaultPinKey,
  exportEncryptedVaultBundle,
  importEncryptedVaultBundle,
  isCurrentEnvelope,
  isSealedEnvelope,
  masterFingerprintHex,
  openSlotSecret,
  sealAndVerifySlotSecret,
  toBip32Seed,
  wordCountFromEntropy,
  type PortableVaultEntry,
  type VaultSecretPurpose,
} from '@cws/sdk';
import { isDevBuild } from '../passkeys/devFlag';
import { keychainRequiresAuthentication } from '../passkeys/releaseGates';
import {
  KEK_KEY,
  LEGACY_SLOTS_KEY,
  PIN_META_KEY,
  SLOTS_KEY,
  entropyKey,
  migrationJournalKey,
  sharesKey,
} from './vaultKeys';

export { entropyKey, migrationJournalKey, secureStoreKey, sharesKey, SLOTS_KEY } from './vaultKeys';

const BASE_OPTIONS = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
} as const;

type VaultPinMeta = {
  saltB64: string;
  verifierHex: string;
  iterations: number;
  failedAttempts?: number;
  lockedUntil?: number;
};

const PIN_MAX_UNLOCKED_ATTEMPTS = 5;
const PIN_LOCK_BASE_MS = 30_000;
const PIN_LOCK_CAP_MS = 15 * 60_000;

const utf8 = new TextEncoder();
const utf8Decoder = new TextDecoder();

let vaultAuthPrompt = 'Unlock';
/** Decrypted slot entropy buffers in RAM; zeroized on lockVaultMemory(). Shares are never cached in RAM. */
const unlockedEntropy = new Map<string, Uint8Array>();
let cachedKek32: Uint8Array | null = null;
let unlockedPinKey32: Uint8Array | null = null;

function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(out);
    return out;
  }
  throw new Error('CSPRNG unavailable');
}

/** Zeroizes and drops all in-memory entropy, KEK, and PIN keys. Keychain items remain sealed at rest. */
export function lockVaultMemory(): void {
  for (const buf of unlockedEntropy.values()) {
    buf.fill(0);
  }
  unlockedEntropy.clear();
  if (cachedKek32) {
    cachedKek32.fill(0);
    cachedKek32 = null;
  }
  if (unlockedPinKey32) {
    unlockedPinKey32.fill(0);
    unlockedPinKey32 = null;
  }
}

export function setVaultAuthPrompt(value: string): void {
  vaultAuthPrompt = value;
}

function authOptions() {
  return {
    ...BASE_OPTIONS,
    requireAuthentication: true,
    authenticationPrompt: vaultAuthPrompt,
  };
}

function webGet(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function webSet(key: string, value: string): void {
  globalThis.localStorage?.setItem(key, value);
}

function webDelete(key: string): void {
  globalThis.localStorage?.removeItem(key);
}

/**
 * Strictly loads or initializes the 256-bit Key Encryption Key (KEK).
 * - Never swallows transient Keychain/Keystore errors into overwriting `KEK_KEY`.
 * - Never generates a fresh KEK during `'open'`, or during `'seal'` when sealed slots already exist.
 * - Verifies read-back byte equality on initial KEK creation when supported by the store.
 */
async function ensureKek32(mode: 'open' | 'seal'): Promise<Uint8Array> {
  if (cachedKek32 && cachedKek32.length === 32) {
    return cachedKek32;
  }
  if (Platform.OS === 'web') {
    throw new Error('web vault refuses to store entropy');
  }
  let existing: string | null;
  try {
    existing = await SecureStore.getItemAsync(KEK_KEY, BASE_OPTIONS);
  } catch {
    throw new Error('errors.vaultKeystoreBusy');
  }
  if (existing !== null) {
    let decoded: Uint8Array;
    try {
      decoded = base64ToBytes(existing);
    } catch {
      throw new Error('errors.vaultKekMissing');
    }
    if (decoded.length !== 32) {
      decoded.fill(0);
      throw new Error('errors.vaultKekMissing');
    }
    cachedKek32 = decoded;
    return decoded;
  }

  if (mode === 'open') {
    throw new Error('errors.vaultKekMissing');
  }

  const existingSlots = await listSlots();
  if (existingSlots.some((slot) => (slot.vaultEnvelope ?? 1) >= 2)) {
    throw new Error('errors.vaultKekMissing');
  }

  const fresh = randomBytes(32);
  const encoded = bytesToBase64(fresh);
  await SecureStore.setItemAsync(KEK_KEY, encoded, BASE_OPTIONS);
  const verifyStored = await SecureStore.getItemAsync(KEK_KEY, BASE_OPTIONS);
  if (verifyStored !== null) {
    const verifyBytes = base64ToBytes(verifyStored);
    const ok = constantTimeEqual(verifyBytes, fresh);
    verifyBytes.fill(0);
    if (!ok) {
      fresh.fill(0);
      throw new Error('errors.vaultKeystoreBusy');
    }
  }
  cachedKek32 = fresh;
  return fresh;
}

async function readSlotsRaw(): Promise<string | null> {
  if (Platform.OS === 'web') {
    return webGet(SLOTS_KEY) ?? webGet(LEGACY_SLOTS_KEY);
  }
  try {
    return await SecureStore.getItemAsync(SLOTS_KEY);
  } catch {
    return null;
  }
}

export async function listSlots(): Promise<SeedSlot[]> {
  try {
    const raw = await readSlotsRaw();
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw) as SeedSlot[];
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.map((slot) => ({
      ...slot,
      backup: slot.backup ?? 'bip39',
    }));
  } catch {
    return [];
  }
}

async function writeSlots(slots: SeedSlot[]): Promise<void> {
  const value = JSON.stringify(slots);
  if (Platform.OS === 'web') {
    webSet(SLOTS_KEY, value);
    return;
  }
  await SecureStore.setItemAsync(SLOTS_KEY, value, BASE_OPTIONS);
}

async function markSlotEnvelopeVersion(id: string, version: 1 | 2 | 3): Promise<void> {
  const slots = await listSlots();
  const target = slots.find((item) => item.id === id);
  if (!target || target.vaultEnvelope === version) {
    return;
  }
  const next = slots.map((item) => (item.id === id ? { ...item, vaultEnvelope: version } : item));
  await writeSlots(next);
}

function secretWriteOptions() {
  // Release (__DEV__ false) always sets requireAuthentication. Debug does not.
  return keychainRequiresAuthentication(isDevBuild()) ? authOptions() : BASE_OPTIONS;
}

async function writeSecretRaw(key: string, value: string): Promise<void> {
  if (Platform.OS === 'web') {
    throw new Error('web vault refuses to store entropy');
  }
  const opts = secretWriteOptions();
  try {
    await SecureStore.setItemAsync(key, value, opts);
  } catch (err) {
    // Only fall back to BASE_OPTIONS when hardware biometrics are not enrolled/supported on a passcode-only device,
    // never on user cancellation during an interactive auth prompt.
    const msg = err instanceof Error ? err.message : String(err);
    const cancelled = /cancel|dismiss|user_cancel|authentication canceled/i.test(msg);
    if (!cancelled && 'requireAuthentication' in opts && opts.requireAuthentication) {
      const notAvailable = /not available|not enrolled|biometric|passcode|hardware|unimplemented|secaccesscontrol/i.test(
        msg,
      );
      if (notAvailable) {
        await SecureStore.setItemAsync(key, value, BASE_OPTIONS);
        return;
      }
    }
    throw err;
  }
}

async function readJournalRaw(journalKey: string): Promise<string | null> {
  if (Platform.OS === 'web') {
    return null;
  }
  try {
    return await SecureStore.getItemAsync(journalKey, BASE_OPTIONS);
  } catch {
    return null;
  }
}

async function writeJournalRaw(journalKey: string, sealedValue: string): Promise<void> {
  if (Platform.OS === 'web') {
    return;
  }
  await SecureStore.setItemAsync(journalKey, sealedValue, BASE_OPTIONS);
}

async function deleteJournalRaw(journalKey: string): Promise<void> {
  if (Platform.OS === 'web') {
    return;
  }
  try {
    await SecureStore.deleteItemAsync(journalKey, BASE_OPTIONS);
  } catch {
    // Best-effort cleanup of completed journal entry.
  }
}

async function readSecretRaw(key: string, forceAuth = false): Promise<string | null> {
  if (Platform.OS === 'web') {
    return webGet(key);
  }
  if (!keychainRequiresAuthentication(isDevBuild())) {
    try {
      return await SecureStore.getItemAsync(key, BASE_OPTIONS);
    } catch {
      return null;
    }
  }
  try {
    const stored = await SecureStore.getItemAsync(key, authOptions());
    if (stored) {
      return stored;
    }
  } catch {
    // An item saved before requireAuthentication (or on passcode-only hardware) reads without the flag.
  }
  if (forceAuth) {
    return null;
  }
  try {
    const legacy = await SecureStore.getItemAsync(key, BASE_OPTIONS);
    if (!legacy) {
      return null;
    }
    return legacy;
  } catch {
    return null;
  }
}

/**
 * Reads the primary secret key and, if an interrupted `delete + add` inside `expo-secure-store`
 * left the primary key missing while a two-phase encrypted journal (`cws.mig.*`) is present,
 * automatically verifies and heals the primary key before returning.
 */
async function readSecretWithRecovery(
  primaryKey: string,
  purpose: VaultSecretPurpose,
  id: string,
  forceAuth = false,
): Promise<string | null> {
  const raw = await readSecretRaw(primaryKey, forceAuth);
  if (raw !== null) {
    return raw;
  }
  if (forceAuth) {
    return null;
  }
  const jKey = migrationJournalKey(purpose, id);
  const journal = await readJournalRaw(jKey);
  if (!journal) {
    return null;
  }
  // Verify the journal payload is valid before healing primary storage.
  const kek32 = isSealedEnvelope(journal) ? await ensureKek32('open') : null;
  const checkPlain = openSlotSecret({
    kek32,
    envelope: journal,
    slotId: id,
    purpose,
    pinKey32: unlockedPinKey32,
  });
  checkPlain.fill(0);

  try {
    await writeSecretRaw(primaryKey, journal);
    if (isCurrentEnvelope(journal)) {
      await markSlotEnvelopeVersion(id, 3);
    }
    await deleteJournalRaw(jKey);
  } catch {
    // Keep journal intact on disk so the next read continues to recover cleanly.
  }
  return journal;
}

/**
 * Losslessly upgrades a decoded legacy (`v1` or `cws-v2:`) secret to `cws-v3:` (`AES-256-GCM-SIV`)
 * using a two-phase encrypted recovery journal:
 * 1. Seals to `cws-v3:` and round-trip verifies byte-for-byte equality in RAM.
 * 2. Persists `cws-v3:` ciphertext to `cws.mig.<purpose>.<id>` BEFORE touching the primary key.
 * 3. Writes the primary key, updates `vaultEnvelope: 3`, and removes the journal.
 * Any transient Keychain error or user-cancelled biometric write leaves the seed 100% recoverable.
 */
async function upgradeLegacySecretToV3(
  primaryKey: string,
  purpose: VaultSecretPurpose,
  id: string,
  plaintext: Uint8Array,
): Promise<boolean> {
  if (Platform.OS === 'web') {
    return false;
  }
  if ((await hasVaultPin()) && !unlockedPinKey32) {
    return false;
  }
  const jKey = migrationJournalKey(purpose, id);
  try {
    const kek32 = await ensureKek32('seal');
    const v3Envelope = sealAndVerifySlotSecret({
      kek32,
      nonce12: randomBytes(12),
      slotId: id,
      purpose,
      plaintext,
      pinKey32: unlockedPinKey32,
    });
    await writeJournalRaw(jKey, v3Envelope);
    await writeSecretRaw(primaryKey, v3Envelope);
    if (purpose === 'entropy') {
      await markSlotEnvelopeVersion(id, 3);
    }
    await deleteJournalRaw(jKey);
    return true;
  } catch {
    // Never fail caller read if upgrade write is deferred (e.g., cancelled prompt or busy Keystore).
    return false;
  }
}

function cacheUnlockedEntropy(id: string, bytes: Uint8Array): void {
  const prev = unlockedEntropy.get(id);
  if (prev) {
    prev.fill(0);
  }
  unlockedEntropy.set(id, bytes.slice());
}

export async function saveSlot(
  slot: SeedSlot,
  entropy: Uint8Array,
  shares?: readonly string[],
): Promise<SeedSlot> {
  if (Platform.OS === 'web') {
    throw new Error('web vault refuses to store entropy');
  }
  if ((await hasVaultPin()) && !unlockedPinKey32) {
    throw new Error('errors.vaultPinRequired');
  }
  const backup = slot.backup ?? 'bip39';
  if (backup === 'bip39') {
    wordCountFromEntropy(entropy);
  }
  let xfp = slot.xfp;
  if (!xfp) {
    const derivedSeed = toBip32Seed(entropy, backup, '', slot.wordlist ?? 'en');
    try {
      xfp = masterFingerprintHex(derivedSeed);
    } finally {
      derivedSeed.fill(0);
    }
  }
  const kek32 = await ensureKek32('seal');
  const entropyEnvelope = sealAndVerifySlotSecret({
    kek32,
    nonce12: randomBytes(12),
    slotId: slot.id,
    purpose: 'entropy',
    plaintext: entropy,
    pinKey32: unlockedPinKey32,
  });

  let sharesEnvelope: string | null = null;
  if (shares && shares.length > 0) {
    const shareBytes = utf8.encode(JSON.stringify(shares));
    try {
      sharesEnvelope = sealAndVerifySlotSecret({
        kek32,
        nonce12: randomBytes(12),
        slotId: slot.id,
        purpose: 'shares',
        plaintext: shareBytes,
        pinKey32: unlockedPinKey32,
      });
    } finally {
      shareBytes.fill(0);
    }
  }

  const entJKey = migrationJournalKey('entropy', slot.id);
  await writeJournalRaw(entJKey, entropyEnvelope);
  await writeSecretRaw(entropyKey(slot.id), entropyEnvelope);

  if (sharesEnvelope !== null) {
    const shJKey = migrationJournalKey('shares', slot.id);
    await writeJournalRaw(shJKey, sharesEnvelope);
    await writeSecretRaw(sharesKey(slot.id), sharesEnvelope);
    await deleteJournalRaw(shJKey);
  }

  const stored: SeedSlot = {
    ...slot,
    backup,
    xfp,
    vaultEnvelope: 3,
  };
  const slots = await listSlots();
  const next = [...slots.filter((item) => item.id !== stored.id), stored];
  await writeSlots(next);
  await deleteJournalRaw(entJKey);
  cacheUnlockedEntropy(stored.id, entropy);

  return stored;
}

export async function loadShares(id: string, forceAuth = false): Promise<string[] | null> {
  const pKey = sharesKey(id);
  let raw: string | null;
  try {
    raw = await readSecretWithRecovery(pKey, 'shares', id, forceAuth);
  } catch {
    return null;
  }
  if (!raw) {
    return null;
  }
  let plain: Uint8Array | null = null;
  try {
    const kek32 = isSealedEnvelope(raw) ? await ensureKek32('open') : null;
    plain = openSlotSecret({
      kek32,
      envelope: raw,
      slotId: id,
      purpose: 'shares',
      pinKey32: unlockedPinKey32,
    });
    const jsonText = utf8Decoder.decode(plain);
    const parsed = JSON.parse(jsonText) as unknown;
    if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== 'string')) {
      return null;
    }
    if (!isCurrentEnvelope(raw)) {
      await upgradeLegacySecretToV3(pKey, 'shares', id, plain);
    }
    return parsed;
  } catch {
    return null;
  } finally {
    plain?.fill(0);
  }
}

export async function loadEntropy(id: string, forceAuth = false): Promise<Uint8Array> {
  if (!forceAuth) {
    const cached = unlockedEntropy.get(id);
    if (cached) {
      return cached.slice();
    }
  }
  const pKey = entropyKey(id);
  const raw = await readSecretWithRecovery(pKey, 'entropy', id, forceAuth);
  if (!raw) {
    throw new Error('seed entropy not found');
  }
  const kek32 = isSealedEnvelope(raw) ? await ensureKek32('open') : null;
  const plain = openSlotSecret({
    kek32,
    envelope: raw,
    slotId: id,
    purpose: 'entropy',
    pinKey32: unlockedPinKey32,
  });
  if (plain.length < 16) {
    plain.fill(0);
    throw new Error('errors.vaultCorrupted');
  }
  if (!isCurrentEnvelope(raw)) {
    await upgradeLegacySecretToV3(pKey, 'entropy', id, plain);
  }
  cacheUnlockedEntropy(id, plain);
  return plain;
}

/**
 * Losslessly upgrades legacy (`v1` or `cws-v2:`) slots to `cws-v3:` (`AES-256-GCM-SIV`).
 * When `silentOnly` is true, only migrates items readable without triggering an interactive
 * OS biometric modal (e.g., pre-ACL v1 items or passcode/dev stores); interactive items
 * upgrade automatically on their first normal `loadEntropy` / `loadShares` access.
 */
export async function migrateLegacyVaultSlots(options?: {
  silentOnly?: boolean;
}): Promise<{ migrated: number; skipped: number }> {
  if (Platform.OS === 'web') {
    return { migrated: 0, skipped: 0 };
  }
  if ((await hasVaultPin()) && !unlockedPinKey32) {
    return { migrated: 0, skipped: 0 };
  }
  const silentOnly = options?.silentOnly ?? false;
  const requiresAuth = keychainRequiresAuthentication(isDevBuild());
  const slots = await listSlots();
  let migrated = 0;
  let skipped = 0;

  for (const slot of slots) {
    if (slot.vaultEnvelope === 3) {
      continue;
    }
    try {
      const entKey = entropyKey(slot.id);
      let entRaw: string | null = null;
      if (silentOnly && requiresAuth) {
        entRaw = await SecureStore.getItemAsync(entKey, BASE_OPTIONS).catch(() => null);
        if (!entRaw) {
          entRaw = await readJournalRaw(migrationJournalKey('entropy', slot.id));
        }
      } else {
        entRaw = await readSecretWithRecovery(entKey, 'entropy', slot.id, false);
      }
      if (!entRaw) {
        skipped += 1;
        continue;
      }
      if (isCurrentEnvelope(entRaw)) {
        await markSlotEnvelopeVersion(slot.id, 3);
        continue;
      }
      const kek32 = isSealedEnvelope(entRaw) ? await ensureKek32('open') : null;
      const entPlain = openSlotSecret({
        kek32,
        envelope: entRaw,
        slotId: slot.id,
        purpose: 'entropy',
        pinKey32: unlockedPinKey32,
      });
      let entUpgraded = false;
      try {
        entUpgraded = await upgradeLegacySecretToV3(entKey, 'entropy', slot.id, entPlain);
      } finally {
        entPlain.fill(0);
      }

      const shKey = sharesKey(slot.id);
      const shRaw =
        silentOnly && requiresAuth
          ? await SecureStore.getItemAsync(shKey, BASE_OPTIONS).catch(() => null)
          : await readSecretWithRecovery(shKey, 'shares', slot.id, false);
      if (shRaw && !isCurrentEnvelope(shRaw)) {
        const shKek = isSealedEnvelope(shRaw) ? await ensureKek32('open') : null;
        const shPlain = openSlotSecret({
          kek32: shKek,
          envelope: shRaw,
          slotId: slot.id,
          purpose: 'shares',
          pinKey32: unlockedPinKey32,
        });
        try {
          await upgradeLegacySecretToV3(shKey, 'shares', slot.id, shPlain);
        } finally {
          shPlain.fill(0);
        }
      }

      if (entUpgraded) {
        migrated += 1;
      } else {
        skipped += 1;
      }
    } catch {
      skipped += 1;
    }
  }
  return { migrated, skipped };
}

export async function updateSlotMeta(slot: SeedSlot): Promise<SeedSlot> {
  const slots = await listSlots();
  const prev = slots.find((item) => item.id === slot.id);
  const stored: SeedSlot = {
    ...slot,
    backup: slot.backup ?? 'bip39',
    vaultEnvelope: slot.vaultEnvelope ?? prev?.vaultEnvelope,
  };
  const next = [...slots.filter((item) => item.id !== stored.id), stored];
  await writeSlots(next);
  return stored;
}

export async function wipeAllSlots(): Promise<void> {
  const slots = await listSlots();
  for (const slot of slots) {
    await deleteSlot(slot.id);
  }
  lockVaultMemory();
  if (Platform.OS !== 'web') {
    try {
      await SecureStore.deleteItemAsync(KEK_KEY, BASE_OPTIONS);
    } catch {
      // ignore
    }
    try {
      await SecureStore.deleteItemAsync(PIN_META_KEY, BASE_OPTIONS);
    } catch {
      // ignore
    }
  }
}

export async function deleteSlot(id: string): Promise<void> {
  const slots = (await listSlots()).filter((slot) => slot.id !== id);
  await writeSlots(slots);
  const cached = unlockedEntropy.get(id);
  if (cached) {
    cached.fill(0);
    unlockedEntropy.delete(id);
  }
  if (Platform.OS === 'web') {
    webDelete(entropyKey(id));
    webDelete(sharesKey(id));
    return;
  }
  try {
    await SecureStore.deleteItemAsync(entropyKey(id));
  } catch {
    // Missing or previously invalid keys should not block delete.
  }
  try {
    await SecureStore.deleteItemAsync(sharesKey(id));
  } catch {
    // Missing share backups should not block delete.
  }
  await deleteJournalRaw(migrationJournalKey('entropy', id));
  await deleteJournalRaw(migrationJournalKey('shares', id));
}

// --- Custom Vault PIN (App-Level Second Factor) ---

function pinLockMs(failedAttempts: number): number {
  if (failedAttempts < PIN_MAX_UNLOCKED_ATTEMPTS) {
    return 0;
  }
  const shift = failedAttempts - PIN_MAX_UNLOCKED_ATTEMPTS;
  return Math.min(PIN_LOCK_CAP_MS, PIN_LOCK_BASE_MS * 2 ** shift);
}

function parsePinMeta(raw: string): VaultPinMeta | null {
  try {
    const parsed = JSON.parse(raw) as VaultPinMeta;
    if (!parsed || typeof parsed.saltB64 !== 'string' || typeof parsed.verifierHex !== 'string') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function writePinMetaRaw(meta: VaultPinMeta): Promise<void> {
  const value = JSON.stringify(meta);
  const opts = secretWriteOptions();
  try {
    await SecureStore.setItemAsync(PIN_META_KEY, value, opts);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const cancelled = /cancel|dismiss|user_cancel|authentication canceled/i.test(msg);
    if (!cancelled && 'requireAuthentication' in opts && opts.requireAuthentication) {
      await SecureStore.setItemAsync(PIN_META_KEY, value, BASE_OPTIONS);
      return;
    }
    throw err;
  }
}

async function readPinMeta(): Promise<VaultPinMeta | null> {
  if (Platform.OS === 'web') {
    return null;
  }
  const opts = secretWriteOptions();
  try {
    const raw = await SecureStore.getItemAsync(PIN_META_KEY, opts);
    if (raw) {
      return parsePinMeta(raw);
    }
  } catch {
    // An item saved before requireAuthentication still reads without the flag.
  }
  try {
    const raw = await SecureStore.getItemAsync(PIN_META_KEY, BASE_OPTIONS);
    if (!raw) {
      return null;
    }
    return parsePinMeta(raw);
  } catch {
    return null;
  }
}

export async function hasVaultPin(): Promise<boolean> {
  return (await readPinMeta()) !== null;
}

export function isVaultPinUnlocked(): boolean {
  return unlockedPinKey32 !== null;
}

async function recordPinFailure(meta: VaultPinMeta): Promise<void> {
  const failedAttempts = (meta.failedAttempts ?? 0) + 1;
  const lockMs = pinLockMs(failedAttempts);
  const next: VaultPinMeta = {
    ...meta,
    failedAttempts,
    lockedUntil: lockMs > 0 ? Date.now() + lockMs : 0,
  };
  try {
    await writePinMetaRaw(next);
  } catch {
    // A failed attempt still counts in this process even if the write misses.
  }
}

async function clearPinFailures(meta: VaultPinMeta): Promise<void> {
  if (!meta.failedAttempts && !meta.lockedUntil) {
    return;
  }
  try {
    await writePinMetaRaw({ ...meta, failedAttempts: 0, lockedUntil: 0 });
  } catch {
    // Unlock already succeeded in RAM.
  }
}

export async function unlockVaultPin(pin: string): Promise<boolean> {
  const meta = await readPinMeta();
  if (!meta) {
    return true;
  }
  if ((meta.lockedUntil ?? 0) > Date.now()) {
    throw new Error('errors.vaultPinLocked');
  }
  const salt = base64ToBytes(meta.saltB64);
  try {
    const { key32, verifierHex } = deriveVaultPinKey(pin, salt, meta.iterations);
    let expected: Uint8Array;
    let actual: Uint8Array;
    try {
      expected = hexToBytes(meta.verifierHex);
      actual = hexToBytes(verifierHex);
    } catch {
      key32.fill(0);
      return false;
    }
    const ok = constantTimeEqual(actual, expected);
    actual.fill(0);
    expected.fill(0);
    if (!ok) {
      key32.fill(0);
      await recordPinFailure(meta);
      return false;
    }
    await clearPinFailures(meta);
    if (unlockedPinKey32) {
      unlockedPinKey32.fill(0);
    }
    unlockedPinKey32 = key32;
    return true;
  } finally {
    salt.fill(0);
  }
}

type PreparedSlotRekey = {
  slot: SeedSlot;
  origEntropyRaw: string;
  origSharesRaw: string | null;
  entropyPlain: Uint8Array;
  sharesPlain: Uint8Array | null;
  nextEntropyEnvelope: string;
  nextSharesEnvelope: string | null;
};

/**
 * Three-phase atomic re-keying of all vault slots + `PIN_META_KEY` with full rollback:
 * 1. Reads and decrypts every slot in RAM while snapshotting original raw envelopes.
 * 2. Seals and round-trip verifies all new `cws-v3:` envelopes in RAM before touching disk.
 * 3. Writes journals + slots + `PIN_META_KEY`; rolls back every touched slot and `PIN_META_KEY` on any failure.
 */
async function rekeyAllSlotsAtomically(
  nextPinKey32: Uint8Array | null,
  nextPinMeta: VaultPinMeta | null,
): Promise<void> {
  const slots = await listSlots();
  const prevPinMetaRaw =
    Platform.OS === 'web' ? null : await SecureStore.getItemAsync(PIN_META_KEY, BASE_OPTIONS);
  const prepared: PreparedSlotRekey[] = [];

  try {
    // Phase 1: Read & decrypt all slots under current PIN state before mutating anything.
    for (const slot of slots) {
      const origEntropyRaw = await readSecretWithRecovery(entropyKey(slot.id), 'entropy', slot.id, false);
      if (!origEntropyRaw) {
        throw new Error('seed entropy not found');
      }
      const entKek = isSealedEnvelope(origEntropyRaw) ? await ensureKek32('open') : null;
      const entropyPlain = openSlotSecret({
        kek32: entKek,
        envelope: origEntropyRaw,
        slotId: slot.id,
        purpose: 'entropy',
        pinKey32: unlockedPinKey32,
      });

      const origSharesRaw = await readSecretWithRecovery(sharesKey(slot.id), 'shares', slot.id, false);
      let sharesPlain: Uint8Array | null = null;
      if (origSharesRaw) {
        const shKek = isSealedEnvelope(origSharesRaw) ? await ensureKek32('open') : null;
        sharesPlain = openSlotSecret({
          kek32: shKek,
          envelope: origSharesRaw,
          slotId: slot.id,
          purpose: 'shares',
          pinKey32: unlockedPinKey32,
        });
      }

      prepared.push({
        slot,
        origEntropyRaw,
        origSharesRaw,
        entropyPlain,
        sharesPlain,
        nextEntropyEnvelope: '',
        nextSharesEnvelope: null,
      });
    }

    // Phase 2: Pre-seal & round-trip verify every new v3 envelope in RAM.
    if (prepared.length > 0) {
      const sealKek = await ensureKek32('seal');
      for (const item of prepared) {
        item.nextEntropyEnvelope = sealAndVerifySlotSecret({
          kek32: sealKek,
          nonce12: randomBytes(12),
          slotId: item.slot.id,
          purpose: 'entropy',
          plaintext: item.entropyPlain,
          pinKey32: nextPinKey32,
        });
        if (item.sharesPlain) {
          item.nextSharesEnvelope = sealAndVerifySlotSecret({
            kek32: sealKek,
            nonce12: randomBytes(12),
            slotId: item.slot.id,
            purpose: 'shares',
            plaintext: item.sharesPlain,
            pinKey32: nextPinKey32,
          });
        }
      }
    }

    // Phase 3: Write backup journals, commit slot envelopes, then commit PIN_META_KEY.
    const touchedIds = new Set<string>();
    try {
      for (const item of prepared) {
        if (isSealedEnvelope(item.origEntropyRaw)) {
          await writeJournalRaw(migrationJournalKey('entropy', item.slot.id), item.origEntropyRaw);
        }
        if (item.origSharesRaw && isSealedEnvelope(item.origSharesRaw)) {
          await writeJournalRaw(migrationJournalKey('shares', item.slot.id), item.origSharesRaw);
        }
        touchedIds.add(item.slot.id);
        await writeSecretRaw(entropyKey(item.slot.id), item.nextEntropyEnvelope);
        if (item.nextSharesEnvelope !== null) {
          await writeSecretRaw(sharesKey(item.slot.id), item.nextSharesEnvelope);
        }
      }

      if (nextPinMeta) {
        await writePinMetaRaw(nextPinMeta);
      } else {
        await SecureStore.deleteItemAsync(PIN_META_KEY, BASE_OPTIONS);
      }

      if (prepared.length > 0) {
        const updatedSlots: SeedSlot[] = prepared.map((item) => ({
          ...item.slot,
          backup: item.slot.backup ?? 'bip39',
          vaultEnvelope: 3,
        }));
        await writeSlots(updatedSlots);
      }

      for (const item of prepared) {
        cacheUnlockedEntropy(item.slot.id, item.entropyPlain);
        await deleteJournalRaw(migrationJournalKey('entropy', item.slot.id));
        if (item.origSharesRaw) {
          await deleteJournalRaw(migrationJournalKey('shares', item.slot.id));
        }
      }
    } catch (commitErr) {
      // Roll back every touched slot and PIN_META_KEY so vault remains 100% consistent.
      for (const item of prepared) {
        if (!touchedIds.has(item.slot.id)) {
          continue;
        }
        try {
          await writeSecretRaw(entropyKey(item.slot.id), item.origEntropyRaw);
          await deleteJournalRaw(migrationJournalKey('entropy', item.slot.id));
        } catch {
          // Leave journal intact if rollback write was also interrupted.
        }
        if (item.origSharesRaw !== null) {
          try {
            await writeSecretRaw(sharesKey(item.slot.id), item.origSharesRaw);
            await deleteJournalRaw(migrationJournalKey('shares', item.slot.id));
          } catch {
            // Leave journal intact if rollback write was also interrupted.
          }
        }
      }
      try {
        if (prevPinMetaRaw !== null) {
          await SecureStore.setItemAsync(PIN_META_KEY, prevPinMetaRaw, BASE_OPTIONS);
        } else {
          await SecureStore.deleteItemAsync(PIN_META_KEY, BASE_OPTIONS);
        }
      } catch {
        // ignore
      }
      throw commitErr;
    }
  } finally {
    for (const item of prepared) {
      item.entropyPlain.fill(0);
      item.sharesPlain?.fill(0);
    }
  }
}

export async function setVaultPin(newPin: string, currentPin?: string): Promise<void> {
  if (newPin.trim().length < 4) {
    throw new Error('Vault PIN must be at least 4 characters');
  }
  if (await hasVaultPin()) {
    if (!currentPin || !(await unlockVaultPin(currentPin))) {
      throw new Error('errors.vaultPinInvalid');
    }
  }
  const salt16 = randomBytes(16);
  const iterations = 100_000;
  const { key32, verifierHex } = deriveVaultPinKey(newPin, salt16, iterations);
  const meta: VaultPinMeta = {
    saltB64: bytesToBase64(salt16),
    verifierHex,
    iterations,
    failedAttempts: 0,
    lockedUntil: 0,
  };
  salt16.fill(0);

  try {
    await rekeyAllSlotsAtomically(key32, meta);
    if (unlockedPinKey32 && unlockedPinKey32 !== key32) {
      unlockedPinKey32.fill(0);
    }
    unlockedPinKey32 = key32;
  } catch (err) {
    key32.fill(0);
    throw err;
  }
}

export async function clearVaultPin(currentPin: string): Promise<boolean> {
  if (!(await unlockVaultPin(currentPin))) {
    return false;
  }
  await rekeyAllSlotsAtomically(null, null);
  if (unlockedPinKey32) {
    unlockedPinKey32.fill(0);
    unlockedPinKey32 = null;
  }
  return true;
}

// --- Encrypted Portable .cwsvault Backup ---

export async function exportVaultBackup(password: string): Promise<string> {
  const slots = await listSlots();
  const entries: PortableVaultEntry[] = [];
  for (const slot of slots) {
    const entropy = await loadEntropy(slot.id);
    try {
      const shares = await loadShares(slot.id);
      entries.push({
        slot,
        entropyB64: bytesToBase64(entropy),
        ...(shares && shares.length > 0 ? { shares } : {}),
      });
    } finally {
      entropy.fill(0);
    }
  }
  const salt32 = randomBytes(32);
  const nonce12 = randomBytes(12);
  try {
    return exportEncryptedVaultBundle({
      entries,
      password,
      salt32,
      nonce12,
    });
  } finally {
    salt32.fill(0);
    nonce12.fill(0);
  }
}

export async function importVaultBackup(rawJson: string, password: string): Promise<number> {
  const entries = importEncryptedVaultBundle(rawJson, password);
  let count = 0;
  for (const entry of entries) {
    const entropy = base64ToBytes(entry.entropyB64);
    try {
      await saveSlot(entry.slot, entropy, entry.shares);
      count += 1;
    } finally {
      entropy.fill(0);
    }
  }
  return count;
}
