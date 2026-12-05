import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import type { SeedSlot } from '@cws/contracts';
import {
  base64ToBytes,
  bytesToBase64,
  deriveVaultPinKey,
  exportEncryptedVaultBundle,
  importEncryptedVaultBundle,
  isSealedEnvelope,
  masterFingerprintHex,
  openSlotSecret,
  sealSlotSecret,
  toBip32Seed,
  wordCountFromEntropy,
  type PortableVaultEntry,
} from '@cws/sdk';
import { isDevBuild } from '../passkeys/devFlag';
import { keychainRequiresAuthentication } from '../passkeys/releaseGates';
import {
  KEK_KEY,
  LEGACY_SLOTS_KEY,
  PIN_META_KEY,
  SLOTS_KEY,
  entropyKey,
  sharesKey,
} from './vaultKeys';

export { entropyKey, secureStoreKey, SLOTS_KEY } from './vaultKeys';

const BASE_OPTIONS = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
} as const;

type VaultPinMeta = {
  saltB64: string;
  verifierHex: string;
  iterations: number;
};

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

async function ensureKek32(): Promise<Uint8Array> {
  if (cachedKek32 && cachedKek32.length === 32) {
    return cachedKek32;
  }
  if (Platform.OS === 'web') {
    throw new Error('web vault refuses to store entropy');
  }
  try {
    const existing = await SecureStore.getItemAsync(KEK_KEY, BASE_OPTIONS);
    if (existing) {
      const decoded = base64ToBytes(existing);
      if (decoded.length === 32) {
        cachedKek32 = decoded;
        return decoded;
      }
      decoded.fill(0);
    }
  } catch {
    // Generate fresh KEK below if missing.
  }
  const fresh = randomBytes(32);
  await SecureStore.setItemAsync(KEK_KEY, bytesToBase64(fresh), BASE_OPTIONS);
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
    // Fallback to WHEN_UNLOCKED_THIS_DEVICE_ONLY if hardware biometrics are not enrolled on a passcode-only device.
    if ('requireAuthentication' in opts && opts.requireAuthentication) {
      await SecureStore.setItemAsync(key, value, BASE_OPTIONS);
      return;
    }
    throw err;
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
    try {
      await SecureStore.setItemAsync(key, legacy, authOptions());
    } catch {
      // Keep BASE_OPTIONS copy if biometric ACL is unsupported on this device.
    }
    return legacy;
  } catch {
    return null;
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
  const kek32 = await ensureKek32();
  const stored: SeedSlot = {
    ...slot,
    backup,
    xfp,
    vaultEnvelope: 2,
  };
  const slots = await listSlots();
  const next = [...slots.filter((item) => item.id !== stored.id), stored];
  await writeSlots(next);

  const entropyEnvelope = sealSlotSecret({
    kek32,
    nonce12: randomBytes(12),
    slotId: stored.id,
    purpose: 'entropy',
    plaintext: entropy,
    pinKey32: unlockedPinKey32,
  });
  await writeSecretRaw(entropyKey(stored.id), entropyEnvelope);
  cacheUnlockedEntropy(stored.id, entropy);

  if (shares && shares.length > 0) {
    const shareBytes = utf8.encode(JSON.stringify(shares));
    try {
      const sharesEnvelope = sealSlotSecret({
        kek32,
        nonce12: randomBytes(12),
        slotId: stored.id,
        purpose: 'shares',
        plaintext: shareBytes,
        pinKey32: unlockedPinKey32,
      });
      await writeSecretRaw(sharesKey(stored.id), sharesEnvelope);
    } finally {
      shareBytes.fill(0);
    }
  }
  return stored;
}

export async function loadShares(id: string, forceAuth = false): Promise<string[] | null> {
  const raw = await readSecretRaw(sharesKey(id), forceAuth);
  if (!raw) {
    return null;
  }
  try {
    let jsonText: string;
    if (isSealedEnvelope(raw)) {
      const kek32 = await ensureKek32();
      const plain = openSlotSecret({
        kek32,
        envelope: raw,
        slotId: id,
        purpose: 'shares',
        pinKey32: unlockedPinKey32,
      });
      try {
        jsonText = utf8Decoder.decode(plain);
      } finally {
        plain.fill(0);
      }
    } else {
      jsonText = raw;
    }
    const parsed = JSON.parse(jsonText) as unknown;
    if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== 'string')) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function loadEntropy(id: string, forceAuth = false): Promise<Uint8Array> {
  if (!forceAuth) {
    const cached = unlockedEntropy.get(id);
    if (cached) {
      return cached.slice();
    }
  }
  const raw = await readSecretRaw(entropyKey(id), forceAuth);
  if (!raw) {
    throw new Error('seed entropy not found');
  }
  const kek32 = isSealedEnvelope(raw) ? await ensureKek32() : null;
  const plain = openSlotSecret({
    kek32,
    envelope: raw,
    slotId: id,
    purpose: 'entropy',
    pinKey32: unlockedPinKey32,
  });
  cacheUnlockedEntropy(id, plain);
  return plain;
}

export async function updateSlotMeta(slot: SeedSlot): Promise<SeedSlot> {
  const stored: SeedSlot = { ...slot, backup: slot.backup ?? 'bip39' };
  const slots = await listSlots();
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
      await SecureStore.deleteItemAsync(KEK_KEY);
    } catch {
      // ignore
    }
    try {
      await SecureStore.deleteItemAsync(PIN_META_KEY);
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
}

// --- Custom Vault PIN (App-Level Second Factor) ---

async function readPinMeta(): Promise<VaultPinMeta | null> {
  if (Platform.OS === 'web') {
    return null;
  }
  try {
    const raw = await SecureStore.getItemAsync(PIN_META_KEY, BASE_OPTIONS);
    if (!raw) {
      return null;
    }
    return JSON.parse(raw) as VaultPinMeta;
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

export async function unlockVaultPin(pin: string): Promise<boolean> {
  const meta = await readPinMeta();
  if (!meta) {
    return true;
  }
  const salt = base64ToBytes(meta.saltB64);
  try {
    const { key32, verifierHex } = deriveVaultPinKey(pin, salt, meta.iterations);
    if (verifierHex !== meta.verifierHex) {
      key32.fill(0);
      return false;
    }
    if (unlockedPinKey32) {
      unlockedPinKey32.fill(0);
    }
    unlockedPinKey32 = key32;
    return true;
  } finally {
    salt.fill(0);
  }
}

export async function setVaultPin(newPin: string, currentPin?: string): Promise<void> {
  if (newPin.trim().length < 4) {
    throw new Error('Vault PIN must be at least 4 characters');
  }
  if ((await hasVaultPin()) && !unlockedPinKey32) {
    if (!currentPin || !(await unlockVaultPin(currentPin))) {
      throw new Error('errors.vaultPinInvalid');
    }
  }
  const slots = await listSlots();
  const opened: Array<{ slot: SeedSlot; entropy: Uint8Array; shares: string[] | null }> = [];
  for (const slot of slots) {
    const entropy = await loadEntropy(slot.id);
    const shares = await loadShares(slot.id);
    opened.push({ slot, entropy, shares });
  }
  const salt16 = randomBytes(16);
  const iterations = 100_000;
  const { key32, verifierHex } = deriveVaultPinKey(newPin, salt16, iterations);
  const prevKey = unlockedPinKey32;
  unlockedPinKey32 = key32;
  try {
    const meta: VaultPinMeta = {
      saltB64: bytesToBase64(salt16),
      verifierHex,
      iterations,
    };
    await SecureStore.setItemAsync(PIN_META_KEY, JSON.stringify(meta), BASE_OPTIONS);
    for (const item of opened) {
      await saveSlot(item.slot, item.entropy, item.shares ?? undefined);
    }
    prevKey?.fill(0);
  } catch (err) {
    unlockedPinKey32 = prevKey;
    key32.fill(0);
    throw err;
  } finally {
    salt16.fill(0);
    for (const item of opened) {
      item.entropy.fill(0);
    }
  }
}

export async function clearVaultPin(currentPin: string): Promise<boolean> {
  if (!(await unlockVaultPin(currentPin))) {
    return false;
  }
  const slots = await listSlots();
  const opened: Array<{ slot: SeedSlot; entropy: Uint8Array; shares: string[] | null }> = [];
  for (const slot of slots) {
    const entropy = await loadEntropy(slot.id);
    const shares = await loadShares(slot.id);
    opened.push({ slot, entropy, shares });
  }
  if (unlockedPinKey32) {
    unlockedPinKey32.fill(0);
    unlockedPinKey32 = null;
  }
  try {
    await SecureStore.deleteItemAsync(PIN_META_KEY);
    for (const item of opened) {
      await saveSlot(item.slot, item.entropy, item.shares ?? undefined);
    }
    return true;
  } finally {
    for (const item of opened) {
      item.entropy.fill(0);
    }
  }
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
