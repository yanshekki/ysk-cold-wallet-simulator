import { gcm, gcmsiv } from '@noble/ciphers/aes';
import { hkdf } from '@noble/hashes/hkdf';
import { pbkdf2 } from '@noble/hashes/pbkdf2';
import { sha256, sha512 } from '@noble/hashes/sha2';
import type { SeedSlot } from '@cws/contracts';
import { bytesToEntropyHex } from './customEntropy';

const utf8 = new TextEncoder();
const ENVELOPE_V2_PREFIX = 'cws-v2:';
const ENVELOPE_V3_PREFIX = 'cws-v3:';

export type VaultSecretPurpose = 'entropy' | 'shares';
export type VaultEnvelopeVersion = 1 | 2 | 3;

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

export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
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
  version: 2 | 3,
  pinKey32?: Uint8Array | null,
): Uint8Array {
  const ikm = pinKey32 && pinKey32.length === 32 ? concatBytes(kek32, pinKey32) : kek32.slice();
  const info = utf8.encode(`cws-vault-slot-v${version}|${slotId}|${purpose}`);
  try {
    return hkdf(sha512, ikm, nonce12, info, 32);
  } finally {
    ikm.fill(0);
  }
}

export function detectEnvelopeVersion(raw: string): VaultEnvelopeVersion {
  if (raw.startsWith(ENVELOPE_V3_PREFIX)) {
    return 3;
  }
  if (raw.startsWith(ENVELOPE_V2_PREFIX)) {
    return 2;
  }
  return 1;
}

export function isSealedEnvelope(raw: string): boolean {
  return detectEnvelopeVersion(raw) >= 2;
}

export function isCurrentEnvelope(raw: string): boolean {
  return detectEnvelopeVersion(raw) === 3;
}

/**
 * Wraps slot secret bytes in an authenticated envelope:
 * - v3 (default): `cws-v3:<base64(nonce12 || gcmsiv_ct || tag16)>` using RFC 8452 AES-256-GCM-SIV (nonce-misuse resistant)
 * - v2 (legacy test/compat): `cws-v2:<base64(nonce12 || gcm_ct || tag16)>` using AES-256-GCM
 * `slotId`, `purpose`, and PIN state are bound in both HKDF info and AEAD AAD to prevent cross-slot substitution.
 */
export function sealSlotSecret(options: {
  kek32: Uint8Array;
  nonce12: Uint8Array;
  slotId: string;
  purpose: VaultSecretPurpose;
  plaintext: Uint8Array;
  pinKey32?: Uint8Array | null;
  version?: 2 | 3;
}): string {
  const { kek32, nonce12, slotId, purpose, plaintext, pinKey32 } = options;
  const version = options.version ?? 3;
  if (kek32.length !== 32) {
    throw new Error('vault KEK must be 32 bytes');
  }
  if (nonce12.length !== 12) {
    throw new Error('AEAD nonce must be 12 bytes');
  }
  const alignedNonce = nonce12.slice();
  const alignedPlain = plaintext.slice();
  const key = deriveSlotAeadKey(kek32, alignedNonce, slotId, purpose, version, pinKey32);
  const aad = utf8.encode(`cws-aad-v${version}|${slotId}|${purpose}|${pinKey32 ? 'pin' : 'nopin'}`);
  const prefix = version === 3 ? ENVELOPE_V3_PREFIX : ENVELOPE_V2_PREFIX;
  try {
    const cipher = version === 3 ? gcmsiv(key, alignedNonce, aad) : gcm(key, alignedNonce, aad);
    const sealed = cipher.encrypt(alignedPlain);
    const packed = concatBytes(alignedNonce, sealed);
    const encoded = `${prefix}${bytesToBase64(packed)}`;
    packed.fill(0);
    sealed.fill(0);
    return encoded;
  } finally {
    key.fill(0);
    alignedNonce.fill(0);
    alignedPlain.fill(0);
  }
}

/**
 * Seals secret bytes into a `cws-v3:` AES-256-GCM-SIV envelope and immediately performs
 * an in-memory round-trip decrypt + constant-time byte comparison before returning.
 * Guarantees a newly sealed envelope is 100% decryptable before touching persistent storage.
 */
export function sealAndVerifySlotSecret(options: {
  kek32: Uint8Array;
  nonce12: Uint8Array;
  slotId: string;
  purpose: VaultSecretPurpose;
  plaintext: Uint8Array;
  pinKey32?: Uint8Array | null;
}): string {
  const envelope = sealSlotSecret({ ...options, version: 3 });
  const reopened = openSlotSecret({
    kek32: options.kek32,
    envelope,
    slotId: options.slotId,
    purpose: options.purpose,
    pinKey32: options.pinKey32,
  });
  try {
    if (!constantTimeEqual(reopened, options.plaintext)) {
      throw new Error('vault round-trip verification mismatch');
    }
    return envelope;
  } finally {
    reopened.fill(0);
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
  const version = detectEnvelopeVersion(envelope);
  if (version === 1) {
    // Legacy v1 unsealed fallback: raw JSON array for shares, raw base64 for entropy
    return purpose === 'shares' ? utf8.encode(envelope) : base64ToBytes(envelope);
  }
  if (!kek32 || kek32.length !== 32) {
    throw new Error('errors.vaultKekMissing');
  }
  const prefix = version === 3 ? ENVELOPE_V3_PREFIX : ENVELOPE_V2_PREFIX;
  const packed = base64ToBytes(envelope.slice(prefix.length));
  if (packed.length < 12 + 16) {
    packed.fill(0);
    throw new Error('errors.vaultCorrupted');
  }
  const nonce12 = packed.slice(0, 12);
  const ct = packed.slice(12);
  const key = deriveSlotAeadKey(kek32, nonce12, slotId, purpose, version, pinKey32);
  const aad = utf8.encode(`cws-aad-v${version}|${slotId}|${purpose}|${pinKey32 ? 'pin' : 'nopin'}`);
  try {
    const cipher = version === 3 ? gcmsiv(key, nonce12, aad) : gcm(key, nonce12, aad);
    return cipher.decrypt(ct);
  } catch {
    throw new Error(pinKey32 ? 'errors.vaultPinInvalid' : 'errors.vaultCorrupted');
  } finally {
    key.fill(0);
    nonce12.fill(0);
    ct.fill(0);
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
  cwsVault: 1 | 2;
  cipher?: 'aes-256-gcm' | 'aes-256-gcm-siv';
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
  const alignedSalt = salt32.slice();
  const alignedNonce = nonce12.slice();
  const key = pbkdf2(sha512, passBytes, alignedSalt, { c: iterations, dkLen: 32 });
  passBytes.fill(0);
  const plainBytes = utf8.encode(
    JSON.stringify({
      version: 2,
      exportedAt: Date.now(),
      entries,
    }),
  );
  const aad = utf8.encode(`cws-portable-vault-v2|aes-256-gcm-siv|${iterations}`);
  try {
    const ct = gcmsiv(key, alignedNonce, aad).encrypt(plainBytes);
    const verifyPlain = gcmsiv(key, alignedNonce, aad).decrypt(ct);
    const verified = constantTimeEqual(verifyPlain, plainBytes);
    verifyPlain.fill(0);
    if (!verified) {
      ct.fill(0);
      throw new Error('portable vault verification failed');
    }
    const bundle: EncryptedVaultBundle = {
      cwsVault: 2,
      cipher: 'aes-256-gcm-siv',
      kdf: 'pbkdf2-sha512',
      iterations,
      salt: bytesToBase64(alignedSalt),
      nonce: bytesToBase64(alignedNonce),
      ct: bytesToBase64(ct),
    };
    ct.fill(0);
    return JSON.stringify(bundle, null, 2);
  } finally {
    key.fill(0);
    alignedSalt.fill(0);
    alignedNonce.fill(0);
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
    (parsed.cwsVault !== 1 && parsed.cwsVault !== 2) ||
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
  const isV2 = parsed.cwsVault === 2;
  const aad = utf8.encode(
    isV2
      ? `cws-portable-vault-v2|aes-256-gcm-siv|${parsed.iterations}`
      : `cws-portable-vault-v1|${parsed.iterations}`,
  );
  try {
    const plain = isV2 ? gcmsiv(key, nonce, aad).decrypt(ct) : gcm(key, nonce, aad).decrypt(ct);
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
