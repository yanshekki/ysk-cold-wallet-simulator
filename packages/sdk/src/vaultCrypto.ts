import { gcm } from '@noble/ciphers/aes';
import { hkdf } from '@noble/hashes/hkdf';
import { pbkdf2 } from '@noble/hashes/pbkdf2';
import { sha256, sha512 } from '@noble/hashes/sha2';
import type { SeedSlot } from '@cws/contracts';
import { bytesToEntropyHex } from './customEntropy';

const utf8 = new TextEncoder();
const ENVELOPE_PREFIX = 'cws-v2:';

export type VaultSecretPurpose = 'entropy' | 'shares';

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return globalThis.btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array {
  const binary = globalThis.atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  const total = arrays.reduce((acc, a) => acc + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const arr of arrays) {
    out.set(arr, offset);
    offset += arr.length;
  }
  return out;
}

function deriveSlotAeadKey(
  kek32: Uint8Array,
  nonce12: Uint8Array,
  slotId: string,
  purpose: VaultSecretPurpose,
  pinKey32?: Uint8Array | null,
): Uint8Array {
  const ikm = pinKey32 && pinKey32.length === 32 ? concatBytes(kek32, pinKey32) : kek32.slice();
  const info = utf8.encode(`cws-vault-slot-v2|${slotId}|${purpose}`);
  try {
    return hkdf(sha512, ikm, nonce12, info, 32);
  } finally {
    ikm.fill(0);
  }
}

export function isSealedEnvelope(raw: string): boolean {
  return raw.startsWith(ENVELOPE_PREFIX);
}

/**
 * Wraps slot secret bytes in an authenticated AES-256-GCM envelope (`cws-v2:<base64(nonce12 || ct || tag16)>`)
 * with `slotId` and `purpose` bound in GCM AAD to prevent cross-slot substitution or tampering.
 */
export function sealSlotSecret(options: {
  kek32: Uint8Array;
  nonce12: Uint8Array;
  slotId: string;
  purpose: VaultSecretPurpose;
  plaintext: Uint8Array;
  pinKey32?: Uint8Array | null;
}): string {
  const { kek32, nonce12, slotId, purpose, plaintext, pinKey32 } = options;
  if (kek32.length !== 32) {
    throw new Error('vault KEK must be 32 bytes');
  }
  if (nonce12.length !== 12) {
    throw new Error('AES-GCM nonce must be 12 bytes');
  }
  const key = deriveSlotAeadKey(kek32, nonce12, slotId, purpose, pinKey32);
  const aad = utf8.encode(`cws-aad-v2|${slotId}|${purpose}|${pinKey32 ? 'pin' : 'nopin'}`);
  try {
    const sealed = gcm(key, nonce12, aad).encrypt(plaintext);
    const packed = concatBytes(nonce12, sealed);
    const encoded = `${ENVELOPE_PREFIX}${bytesToBase64(packed)}`;
    packed.fill(0);
    sealed.fill(0);
    return encoded;
  } finally {
    key.fill(0);
  }
}

export function openSlotSecret(options: {
  kek32?: Uint8Array | null;
  envelope: string;
  slotId: string;
  purpose: VaultSecretPurpose;
  pinKey32?: Uint8Array | null;
}): Uint8Array {
  const { kek32, envelope, slotId, purpose, pinKey32 } = options;
  if (!isSealedEnvelope(envelope)) {
    // Legacy v1 unsealed base64 fallback for seamless backwards migration
    return base64ToBytes(envelope);
  }
  if (!kek32 || kek32.length !== 32) {
    throw new Error('vault KEK missing for v2 envelope');
  }
  const packed = base64ToBytes(envelope.slice(ENVELOPE_PREFIX.length));
  if (packed.length < 12 + 16) {
    throw new Error('corrupted vault envelope');
  }
  const nonce12 = packed.subarray(0, 12);
  const ct = packed.subarray(12);
  const key = deriveSlotAeadKey(kek32, nonce12, slotId, purpose, pinKey32);
  const aad = utf8.encode(`cws-aad-v2|${slotId}|${purpose}|${pinKey32 ? 'pin' : 'nopin'}`);
  try {
    return gcm(key, nonce12, aad).decrypt(ct);
  } catch {
    throw new Error(pinKey32 ? 'errors.vaultPinInvalid' : 'errors.vaultCorrupted');
  } finally {
    key.fill(0);
    packed.fill(0);
  }
}

export function deriveVaultPinKey(
  pin: string,
  salt16: Uint8Array,
  iterations = 100_000,
): { key32: Uint8Array; verifierHex: string } {
  const normalized = utf8.encode(pin.normalize('NFKC'));
  const derived = pbkdf2(sha512, normalized, salt16, { c: iterations, dkLen: 64 });
  normalized.fill(0);
  const key32 = derived.slice(0, 32);
  const verifierHex = bytesToEntropyHex(sha256(derived.subarray(32, 64)));
  derived.fill(0);
  return { key32, verifierHex };
}

export type PortableVaultEntry = {
  slot: SeedSlot;
  entropyB64: string;
  shares?: string[];
};

export type EncryptedVaultBundle = {
  cwsVault: 1;
  kdf: 'pbkdf2-sha512';
  iterations: number;
  salt: string;
  nonce: string;
  ct: string;
};

export function exportEncryptedVaultBundle(options: {
  entries: PortableVaultEntry[];
  password: string;
  salt32: Uint8Array;
  nonce12: Uint8Array;
  iterations?: number;
}): string {
  const { entries, password, salt32, nonce12 } = options;
  const iterations = options.iterations ?? 120_000;
  if (password.length < 6) {
    throw new Error('backup password must be at least 6 characters');
  }
  const passBytes = utf8.encode(password.normalize('NFKC'));
  const key = pbkdf2(sha512, passBytes, salt32, { c: iterations, dkLen: 32 });
  passBytes.fill(0);
  const plainBytes = utf8.encode(
    JSON.stringify({
      version: 1,
      exportedAt: Date.now(),
      entries,
    }),
  );
  const aad = utf8.encode(`cws-portable-vault-v1|${iterations}`);
  try {
    const ct = gcm(key, nonce12, aad).encrypt(plainBytes);
    const bundle: EncryptedVaultBundle = {
      cwsVault: 1,
      kdf: 'pbkdf2-sha512',
      iterations,
      salt: bytesToBase64(salt32),
      nonce: bytesToBase64(nonce12),
      ct: bytesToBase64(ct),
    };
    ct.fill(0);
    return JSON.stringify(bundle, null, 2);
  } finally {
    key.fill(0);
    plainBytes.fill(0);
  }
}

export function importEncryptedVaultBundle(rawJson: string, password: string): PortableVaultEntry[] {
  let parsed: Partial<EncryptedVaultBundle>;
  try {
    parsed = JSON.parse(rawJson) as Partial<EncryptedVaultBundle>;
  } catch {
    throw new Error('invalid .cwsvault JSON');
  }
  if (
    parsed.cwsVault !== 1 ||
    parsed.kdf !== 'pbkdf2-sha512' ||
    typeof parsed.iterations !== 'number' ||
    parsed.iterations < 10_000 ||
    parsed.iterations > 2_000_000 ||
    typeof parsed.salt !== 'string' ||
    typeof parsed.nonce !== 'string' ||
    typeof parsed.ct !== 'string'
  ) {
    throw new Error('unsupported .cwsvault header');
  }
  const salt = base64ToBytes(parsed.salt);
  const nonce = base64ToBytes(parsed.nonce);
  const ct = base64ToBytes(parsed.ct);
  const passBytes = utf8.encode(password.normalize('NFKC'));
  const key = pbkdf2(sha512, passBytes, salt, { c: parsed.iterations, dkLen: 32 });
  passBytes.fill(0);
  const aad = utf8.encode(`cws-portable-vault-v1|${parsed.iterations}`);
  try {
    const plain = gcm(key, nonce, aad).decrypt(ct);
    const decoded = JSON.parse(new TextDecoder().decode(plain)) as { entries?: PortableVaultEntry[] };
    plain.fill(0);
    if (!Array.isArray(decoded.entries)) {
      throw new Error('corrupted .cwsvault payload');
    }
    return decoded.entries;
  } catch {
    throw new Error('invalid .cwsvault password or tampered file');
  } finally {
    key.fill(0);
    salt.fill(0);
    nonce.fill(0);
    ct.fill(0);
  }
}
