import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SeedSlot } from '@cws/contracts';
import { bytesToBase64, sealSlotSecret } from '@cws/sdk';

const platform = { OS: 'ios' };
const store = new Map<string, string>();
let getHook: ((key: string, options?: unknown) => Promise<string | null> | undefined) | null = null;
let setHook: ((key: string, value: string, options?: unknown) => Promise<void> | undefined) | null = null;

const setItemAsync = vi.fn(async (key: string, value: string, options?: unknown) => {
  if (setHook) {
    const hooked = setHook(key, value, options);
    if (hooked !== undefined) {
      return hooked;
    }
  }
  store.set(key, value);
});

const getItemAsync = vi.fn(async (key: string, options?: unknown) => {
  if (getHook) {
    const hooked = getHook(key, options);
    if (hooked !== undefined) {
      return hooked;
    }
  }
  return store.get(key) ?? null;
});

const deleteItemAsync = vi.fn(async (key: string) => {
  store.delete(key);
});

vi.mock('react-native', () => ({
  Platform: platform,
}));

vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
  setItemAsync: (key: string, value: string, options?: unknown) => setItemAsync(key, value, options),
  getItemAsync: (key: string, options?: unknown) => getItemAsync(key, options),
  deleteItemAsync: (key: string) => deleteItemAsync(key),
}));

vi.mock('../passkeys/devFlag', () => ({
  isDevBuild: () => false,
}));

const SLOT_A: SeedSlot = {
  id: '11111111-1111-4111-8111-111111111111',
  label: 'Legacy v1 Seed',
  brand: 'ledger',
  modelId: 'nano-x',
  backup: 'slip39',
  wordCount: 20,
  createdAt: 100,
};

const SLOT_B: SeedSlot = {
  id: '22222222-2222-4222-8222-222222222222',
  label: 'Legacy v2 Seed',
  brand: 'trezor',
  modelId: 'safe-5',
  backup: 'bip39',
  wordCount: 24,
  createdAt: 200,
  vaultEnvelope: 2,
};

describe('Lossless Seed Migration (v1 / v2 -> cws-v3 AES-256-GCM-SIV), Self-Healing Journal & Atomic PIN', () => {
  beforeEach(async () => {
    platform.OS = 'ios';
    store.clear();
    getHook = null;
    setHook = null;
    setItemAsync.mockClear();
    getItemAsync.mockClear();
    deleteItemAsync.mockClear();
    const { lockVaultMemory } = await import('./vault');
    lockVaultMemory();
  });

  it('automatically and losslessly upgrades legacy v1 Base64 entropy and JSON shares to cws-v3 on read', async () => {
    const {
      SLOTS_KEY,
      entropyKey,
      sharesKey,
      migrationJournalKey,
      listSlots,
      loadEntropy,
      loadShares,
      lockVaultMemory,
    } = await import('./vault');

    const v1Entropy = Uint8Array.from({ length: 16 }, (_, i) => (i * 19 + 5) & 0xff);
    const v1Shares = ['academic acid beard', 'academic leaf pistol'];
    store.set(SLOTS_KEY, JSON.stringify([SLOT_A]));
    store.set(entropyKey(SLOT_A.id), bytesToBase64(v1Entropy));
    store.set(sharesKey(SLOT_A.id), JSON.stringify(v1Shares));

    const loadedEntropy = await loadEntropy(SLOT_A.id);
    expect(Array.from(loadedEntropy)).toEqual(Array.from(v1Entropy));

    const loadedShares = await loadShares(SLOT_A.id);
    expect(loadedShares).toEqual(v1Shares);

    // Storage is now upgraded in-place to cws-v3 (AES-256-GCM-SIV) and journals are cleaned up
    expect(store.get(entropyKey(SLOT_A.id))?.startsWith('cws-v3:')).toBe(true);
    expect(store.get(sharesKey(SLOT_A.id))?.startsWith('cws-v3:')).toBe(true);
    expect(store.has(migrationJournalKey('entropy', SLOT_A.id))).toBe(false);
    expect(store.has(migrationJournalKey('shares', SLOT_A.id))).toBe(false);
    expect((await listSlots())[0]?.vaultEnvelope).toBe(3);

    // Cold reload after memory lock decrypts the upgraded cws-v3 payload identically
    lockVaultMemory();
    expect(Array.from(await loadEntropy(SLOT_A.id))).toEqual(Array.from(v1Entropy));
    expect(await loadShares(SLOT_A.id)).toEqual(v1Shares);
  });

  it('automatically upgrades cws-v2 (AES-256-GCM) envelopes to cws-v3 (AES-256-GCM-SIV) preserving existing KEK', async () => {
    const { KEK_KEY } = await import('./vaultKeys');
    const { SLOTS_KEY, entropyKey, listSlots, loadEntropy, lockVaultMemory } = await import('./vault');

    const existingKek = Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 3) & 0xff);
    const ent32 = Uint8Array.from({ length: 32 }, (_, i) => (255 - i * 3) & 0xff);
    const v2Env = sealSlotSecret({
      kek32: existingKek,
      nonce12: new Uint8Array(12).fill(11),
      slotId: SLOT_B.id,
      purpose: 'entropy',
      plaintext: ent32,
      version: 2,
    });
    expect(v2Env.startsWith('cws-v2:')).toBe(true);

    store.set(KEK_KEY, bytesToBase64(existingKek));
    store.set(SLOTS_KEY, JSON.stringify([SLOT_B]));
    store.set(entropyKey(SLOT_B.id), v2Env);

    const out = await loadEntropy(SLOT_B.id);
    expect(Array.from(out)).toEqual(Array.from(ent32));
    expect(store.get(entropyKey(SLOT_B.id))?.startsWith('cws-v3:')).toBe(true);
    expect(store.get(KEK_KEY)).toBe(bytesToBase64(existingKek));
    expect((await listSlots())[0]?.vaultEnvelope).toBe(3);

    lockVaultMemory();
    expect(Array.from(await loadEntropy(SLOT_B.id))).toEqual(Array.from(ent32));
  });

  it('never overwrites KEK_KEY on transient Keystore read errors and refuses fresh KEK when sealed slots exist', async () => {
    const { KEK_KEY } = await import('./vaultKeys');
    const { saveSlot, loadEntropy, lockVaultMemory } = await import('./vault');

    const ent16 = Uint8Array.from({ length: 16 }, (_, i) => i + 10);
    await saveSlot({ ...SLOT_A, backup: 'bip39', wordCount: 12 }, ent16);
    const originalKekB64 = store.get(KEK_KEY)!;
    expect(originalKekB64).toBeTruthy();

    // Simulate transient iOS errSecInteractionNotAllowed on KEK_KEY read after lock
    lockVaultMemory();
    getHook = (key) => {
      if (key === KEK_KEY) {
        return Promise.reject(new Error('errSecInteractionNotAllowed'));
      }
      return undefined;
    };

    await expect(loadEntropy(SLOT_A.id)).rejects.toThrow('errors.vaultKeystoreBusy');
    expect(store.get(KEK_KEY)).toBe(originalKekB64);

    // Once transient error clears, existing seed still decrypts cleanly
    getHook = null;
    expect(Array.from(await loadEntropy(SLOT_A.id))).toEqual(Array.from(ent16));

    // If KEK_KEY is missing while sealed slots already exist, saving a new slot refuses to generate a divergent KEK
    lockVaultMemory();
    store.delete(KEK_KEY);
    await expect(saveSlot({ ...SLOT_B, id: '33333333-3333-4333-8333-333333333333' }, new Uint8Array(32).fill(9))).rejects.toThrow(
      'errors.vaultKekMissing',
    );
    expect(store.has(KEK_KEY)).toBe(false);
  });

  it('recovers with zero seed loss via cws.mig.* journal when delete+add is interrupted by Face ID cancel or power loss', async () => {
    const {
      SLOTS_KEY,
      entropyKey,
      migrationJournalKey,
      loadEntropy,
      lockVaultMemory,
    } = await import('./vault');

    const v1Entropy = Uint8Array.from({ length: 16 }, (_, i) => (i * 23 + 91) & 0xff);
    store.set(SLOTS_KEY, JSON.stringify([{ ...SLOT_A, backup: 'bip39', wordCount: 12 }]));
    store.set(entropyKey(SLOT_A.id), bytesToBase64(v1Entropy));

    // Simulate expo-secure-store deleting primary key then throwing UserCancel during re-add!
    setHook = (key) => {
      if (key === entropyKey(SLOT_A.id)) {
        store.delete(key);
        return Promise.reject(new Error('Authentication canceled by user'));
      }
      return undefined;
    };

    // 1. In-flight read STILL succeeds and returns the exact seed!
    const firstRead = await loadEntropy(SLOT_A.id);
    expect(Array.from(firstRead)).toEqual(Array.from(v1Entropy));

    // Primary key was wiped by simulated interrupted delete+add, while encrypted journal holds cws-v3!
    expect(store.has(entropyKey(SLOT_A.id))).toBe(false);
    expect(store.get(migrationJournalKey('entropy', SLOT_A.id))?.startsWith('cws-v3:')).toBe(true);

    // 2. Simulate app restart (wipe RAM) and clear fault: next read self-heals from journal!
    lockVaultMemory();
    setHook = null;

    const healedRead = await loadEntropy(SLOT_A.id);
    expect(Array.from(healedRead)).toEqual(Array.from(v1Entropy));
    expect(store.get(entropyKey(SLOT_A.id))?.startsWith('cws-v3:')).toBe(true);
    expect(store.has(migrationJournalKey('entropy', SLOT_A.id))).toBe(false);
  });

  it('atomically rolls back all slots and PIN_META_KEY if setVaultPin fails mid-batch, and enforces full PIN lifecycle', async () => {
    const { PIN_META_KEY } = await import('./vaultKeys');
    const {
      entropyKey,
      saveSlot,
      loadEntropy,
      setVaultPin,
      unlockVaultPin,
      clearVaultPin,
      hasVaultPin,
      lockVaultMemory,
    } = await import('./vault');

    const entA = Uint8Array.from({ length: 16 }, (_, i) => i + 1);
    const entB = Uint8Array.from({ length: 32 }, (_, i) => i + 50);
    await saveSlot({ ...SLOT_A, backup: 'bip39', wordCount: 12 }, entA);
    await saveSlot(SLOT_B, entB);

    const beforeEnvA = store.get(entropyKey(SLOT_A.id))!;
    const beforeEnvB = store.get(entropyKey(SLOT_B.id))!;

    // Inject failure when writing second slot during setVaultPin
    let failSecond = true;
    setHook = (key) => {
      if (failSecond && key === entropyKey(SLOT_B.id)) {
        return Promise.reject(new Error('Keystore write interrupted'));
      }
      return undefined;
    };

    await expect(setVaultPin('246810')).rejects.toThrow('Keystore write interrupted');
    failSecond = false;
    setHook = null;

    // Slot A was rolled back, PIN_META_KEY was never committed, and both slots still open without a PIN!
    expect(await hasVaultPin()).toBe(false);
    expect(store.has(PIN_META_KEY)).toBe(false);
    expect(store.get(entropyKey(SLOT_A.id))).toBe(beforeEnvA);
    expect(store.get(entropyKey(SLOT_B.id))).toBe(beforeEnvB);
    lockVaultMemory();
    expect(Array.from(await loadEntropy(SLOT_A.id))).toEqual(Array.from(entA));
    expect(Array.from(await loadEntropy(SLOT_B.id))).toEqual(Array.from(entB));

    // Now complete setVaultPin cleanly and test lock -> require PIN -> unlockVaultPin -> clearVaultPin
    await setVaultPin('246810');
    expect(await hasVaultPin()).toBe(true);

    lockVaultMemory();
    // Without unlocking Vault PIN, reading or saving fails safely
    await expect(loadEntropy(SLOT_A.id)).rejects.toThrow();
    await expect(saveSlot({ ...SLOT_A, id: '44444444-4444-4444-8444-444444444444', backup: 'bip39', wordCount: 12 }, entA)).rejects.toThrow(
      'errors.vaultPinRequired',
    );

    expect(await unlockVaultPin('000000')).toBe(false);
    const pinRaw = store.get(PIN_META_KEY);
    expect(pinRaw).toBeTruthy();
    const pinMeta = JSON.parse(pinRaw!) as { lockedUntil?: number };
    pinMeta.lockedUntil = Date.now() + 60_000;
    store.set(PIN_META_KEY, JSON.stringify(pinMeta));
    await expect(unlockVaultPin('246810')).rejects.toThrow('errors.vaultPinLocked');
    pinMeta.lockedUntil = 0;
    store.set(PIN_META_KEY, JSON.stringify(pinMeta));
    expect(await unlockVaultPin('246810')).toBe(true);
    expect(Array.from(await loadEntropy(SLOT_A.id))).toEqual(Array.from(entA));
    expect(Array.from(await loadEntropy(SLOT_B.id))).toEqual(Array.from(entB));

    // Changing PIN requires valid currentPin even while unlocked
    await expect(setVaultPin('999999', '111111')).rejects.toThrow('errors.vaultPinInvalid');
    await setVaultPin('999999', '246810');

    expect(await clearVaultPin('999999')).toBe(true);
    expect(await hasVaultPin()).toBe(false);
    lockVaultMemory();
    expect(Array.from(await loadEntropy(SLOT_A.id))).toEqual(Array.from(entA));
    expect(Array.from(await loadEntropy(SLOT_B.id))).toEqual(Array.from(entB));
  });
});
