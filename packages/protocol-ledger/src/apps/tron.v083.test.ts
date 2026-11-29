import { secp256k1 } from '@noble/curves/secp256k1';
import { mnemonicToEntropy } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { keccak_256 } from '@noble/hashes/sha3';
import { afterEach, describe, expect, it } from 'vitest';
import { resetLedgerVersionPicks, setLedgerVersionPicks, type ConfirmationPort } from '@cws/contracts';
import { parseApdu, SW_OK, SW_WRONG_LENGTH } from '../apdu';
import { concatBytes, writeU32BE } from '../bytes';
import { derivePrivateKey, signSecp256k1Recoverable } from '../crypto';
import { handleTronApdu, type TronSession } from './tron';

const FOUNDATION = 'test test test test test test test test test test test junk';
const TRON_PATH = [0x8000002c, 0x800000c3, 0x80000000, 0, 0];
const SW_INCORRECT_DATA = 0x6a80;
const SW_INCORRECT_P1P2 = 0x6b00;
const SIGN_BODY = Uint8Array.of(0x0a, 0x02, 0xf5, 0x94);

function entropyFromMnemonic(mnemonic: string): Uint8Array {
  return mnemonicToEntropy(mnemonic, wordlist);
}

function autoConfirm(): ConfirmationPort {
  return {
    async confirm() {
      return true;
    },
    async getPassphrase() {
      return undefined;
    },
  };
}

function encodePath(components: number[]): Uint8Array {
  const out = new Uint8Array(1 + components.length * 4);
  out[0] = components.length;
  for (let i = 0; i < components.length; i++) {
    const value = components[i]! >>> 0;
    const offset = 1 + i * 4;
    out[offset] = (value >>> 24) & 0xff;
    out[offset + 1] = (value >>> 16) & 0xff;
    out[offset + 2] = (value >>> 8) & 0xff;
    out[offset + 3] = value & 0xff;
  }
  return out;
}

function encodeApdu(cla: number, ins: number, p1: number, p2: number, data: Uint8Array): Uint8Array {
  return concatBytes(Uint8Array.of(cla, ins, p1, p2, data.length), data);
}

function statusWord(payload: Uint8Array): number {
  return (payload[payload.length - 2]! << 8) | payload[payload.length - 1]!;
}

function tronCtx() {
  return {
    confirmation: autoConfirm(),
    slotId: 'slot',
    entropy: entropyFromMnemonic(FOUNDATION),
  };
}

afterEach(() => {
  resetLedgerVersionPicks();
});

describe('Ledger Tron 0.8.3 session and P2 guards', () => {
  it('reports 0.8.3 from GET_APP_CONFIGURATION when that version is picked', async () => {
    setLedgerVersionPicks({ tron: '0.8.3' });
    const reply = await handleTronApdu(
      parseApdu(encodeApdu(0xe0, 0x06, 0x00, 0x00, new Uint8Array())),
      tronCtx(),
      {},
    );
    expect(statusWord(reply!)).toBe(SW_OK);
    expect(Array.from(reply!.subarray(0, 4))).toEqual([0x00, 0, 8, 3]);
  });

  it.each(['0.8.3', '0.7.10'] as const)(
    'rejects SIGN P2 before parsing with 6B00 when %s is picked',
    async (version) => {
      setLedgerVersionPicks({ tron: version });
      const data = concatBytes(encodePath(TRON_PATH), SIGN_BODY);
      const reply = await handleTronApdu(parseApdu(encodeApdu(0xe0, 0x04, 0x10, 0x01, data)), tronCtx(), {});
      expect(statusWord(reply!)).toBe(SW_INCORRECT_P1P2);
      expect(reply!.length).toBe(2);
    },
  );

  it.each(['0.8.3', '0.7.10'] as const)(
    'rejects SIGN_HASH P2 before parsing with 6B00 when %s is picked',
    async (version) => {
      setLedgerVersionPicks({ tron: version });
      const data = concatBytes(encodePath(TRON_PATH), new Uint8Array(32));
      const reply = await handleTronApdu(parseApdu(encodeApdu(0xe0, 0x05, 0x00, 0x01, data)), tronCtx(), {});
      expect(statusWord(reply!)).toBe(SW_INCORRECT_P1P2);
      expect(reply!.length).toBe(2);
    },
  );

  it('does not leak a SIGN payload into TIP-712 started mid-session', async () => {
    setLedgerVersionPicks({ tron: '0.8.3' });
    const session: TronSession = {};
    const ctx = tronCtx();
    const first = await handleTronApdu(
      parseApdu(encodeApdu(0xe0, 0x04, 0x00, 0x00, concatBytes(encodePath(TRON_PATH), SIGN_BODY))),
      ctx,
      session,
    );
    expect(statusWord(first!)).toBe(SW_OK);
    const domain = new Uint8Array(32).fill(0x11);
    const message = new Uint8Array(32).fill(0x22);
    const tip = await handleTronApdu(
      parseApdu(encodeApdu(0xe0, 0x0c, 0x00, 0x00, concatBytes(encodePath(TRON_PATH), domain, message))),
      ctx,
      session,
    );
    expect(statusWord(tip!)).toBe(SW_OK);
    const digest = keccak_256(concatBytes(Uint8Array.of(0x19, 0x01), domain, message));
    const expected = signSecp256k1Recoverable(
      derivePrivateKey(entropyFromMnemonic(FOUNDATION), "m/44'/195'/0'/0/0"),
      digest,
    );
    expect(Array.from(tip!.subarray(0, 65))).toEqual(Array.from(expected));
    const more = await handleTronApdu(
      parseApdu(encodeApdu(0xe0, 0x04, 0x80, 0x00, Uint8Array.of(0xaa))),
      ctx,
      session,
    );
    expect(statusWord(more!)).toBe(SW_INCORRECT_P1P2);
  });

  it('does not leak a SIGN payload into a personal-message started mid-session', async () => {
    setLedgerVersionPicks({ tron: '0.8.3' });
    const session: TronSession = {};
    const ctx = tronCtx();
    await handleTronApdu(
      parseApdu(encodeApdu(0xe0, 0x04, 0x00, 0x00, concatBytes(encodePath(TRON_PATH), SIGN_BODY))),
      ctx,
      session,
    );
    const text = new TextEncoder().encode('hello world');
    const personal = await handleTronApdu(
      parseApdu(
        encodeApdu(0xe0, 0x08, 0x10, 0x00, concatBytes(encodePath(TRON_PATH), writeU32BE(text.length), text)),
      ),
      ctx,
      session,
    );
    expect(statusWord(personal!)).toBe(SW_OK);
    const digest = keccak_256(
      concatBytes(new TextEncoder().encode('\x19TRON Signed Message:\n'), new TextEncoder().encode('11'), text),
    );
    const expected = signSecp256k1Recoverable(
      derivePrivateKey(entropyFromMnemonic(FOUNDATION), "m/44'/195'/0'/0/0"),
      digest,
    );
    expect(Array.from(personal!.subarray(0, 65))).toEqual(Array.from(expected));
    const more = await handleTronApdu(
      parseApdu(encodeApdu(0xe0, 0x04, 0x80, 0x00, Uint8Array.of(0xaa))),
      ctx,
      session,
    );
    expect(statusWord(more!)).toBe(SW_INCORRECT_P1P2);
  });

  it('rejects personal-message P2 before parsing and uses a full unsigned length counter', async () => {
    setLedgerVersionPicks({ tron: '0.8.3' });
    const session: TronSession = {};
    const ctx = tronCtx();
    const text = new TextEncoder().encode('hi');
    const badP2 = await handleTronApdu(
      parseApdu(
        encodeApdu(0xe0, 0x08, 0x10, 0x01, concatBytes(encodePath(TRON_PATH), writeU32BE(text.length), text)),
      ),
      ctx,
      session,
    );
    expect(statusWord(badP2!)).toBe(SW_INCORRECT_P1P2);
    const first = await handleTronApdu(
      parseApdu(encodeApdu(0xe0, 0x08, 0x00, 0x00, concatBytes(encodePath(TRON_PATH), writeU32BE(1)))),
      ctx,
      session,
    );
    expect(statusWord(first!)).toBe(SW_OK);
    const overflow = await handleTronApdu(
      parseApdu(encodeApdu(0xe0, 0x08, 0x80, 0x00, Uint8Array.of(0x62, 0x63))),
      ctx,
      session,
    );
    expect(statusWord(overflow!)).toBe(SW_WRONG_LENGTH);
    const leftover = await handleTronApdu(
      parseApdu(encodeApdu(0xe0, 0x08, 0x80, 0x00, Uint8Array.of(0x64))),
      ctx,
      session,
    );
    expect(statusWord(leftover!)).toBe(SW_INCORRECT_P1P2);
  });

  it.each(['0.8.3', '0.7.10'] as const)(
    'keeps the SIGN session after a rejected TRC10-name chunk when %s is picked',
    async (version) => {
      setLedgerVersionPicks({ tron: version });
      const session: TronSession = {};
      const ctx = tronCtx();
      const first = await handleTronApdu(
        parseApdu(encodeApdu(0xe0, 0x04, 0x00, 0x00, concatBytes(encodePath(TRON_PATH), SIGN_BODY))),
        ctx,
        session,
      );
      expect(statusWord(first!)).toBe(SW_OK);
      const rejected = await handleTronApdu(
        parseApdu(encodeApdu(0xe0, 0x04, 0xa0, 0x00, Uint8Array.of(0x01))),
        ctx,
        session,
      );
      expect(statusWord(rejected!)).toBe(SW_INCORRECT_DATA);
      const more = await handleTronApdu(
        parseApdu(encodeApdu(0xe0, 0x04, 0x80, 0x00, SIGN_BODY)),
        ctx,
        session,
      );
      expect(statusWord(more!)).toBe(SW_OK);
      expect(more!.length).toBe(2);
    },
  );

  it('ends the SIGN session on a stream-parser fault so the next MORE fails until FIRST', async () => {
    setLedgerVersionPicks({ tron: '0.8.3' });
    const session: TronSession = {};
    const ctx = tronCtx();
    const first = await handleTronApdu(
      parseApdu(encodeApdu(0xe0, 0x04, 0x00, 0x00, concatBytes(encodePath(TRON_PATH), SIGN_BODY))),
      ctx,
      session,
    );
    expect(statusWord(first!)).toBe(SW_OK);
    // Truncated protobuf field 1 (length 5, no payload): processTx pb_decode → USTREAM_FAULT.
    const fault = await handleTronApdu(
      parseApdu(encodeApdu(0xe0, 0x04, 0x80, 0x00, Uint8Array.of(0x0a, 0x05))),
      ctx,
      session,
    );
    expect(statusWord(fault!)).toBe(SW_INCORRECT_DATA);
    const more = await handleTronApdu(
      parseApdu(encodeApdu(0xe0, 0x04, 0x80, 0x00, SIGN_BODY)),
      ctx,
      session,
    );
    expect(statusWord(more!)).toBe(SW_INCORRECT_P1P2);
    const restart = await handleTronApdu(
      parseApdu(encodeApdu(0xe0, 0x04, 0x10, 0x00, concatBytes(encodePath(TRON_PATH), SIGN_BODY))),
      ctx,
      session,
    );
    expect(statusWord(restart!)).toBe(SW_OK);
    expect(restart!.length).toBe(67);
  });

  it('signs a valid 0.8.3 single-chunk SIGN P1 0x10', async () => {
    setLedgerVersionPicks({ tron: '0.8.3' });
    const data = concatBytes(encodePath(TRON_PATH), SIGN_BODY);
    const reply = await handleTronApdu(parseApdu(encodeApdu(0xe0, 0x04, 0x10, 0x00, data)), tronCtx(), {});
    expect(statusWord(reply!)).toBe(SW_OK);
    expect(reply!.length).toBe(67);
  });

  it('returns the uncompressed ECDH point after confirm when ≥ 0.8.3', async () => {
    setLedgerVersionPicks({ tron: '0.8.3' });
    const peer = secp256k1.getPublicKey(derivePrivateKey(entropyFromMnemonic(FOUNDATION), "m/44'/60'/0'/0/0"), false);
    const data = concatBytes(encodePath(TRON_PATH), peer);
    const reply = await handleTronApdu(parseApdu(encodeApdu(0xe0, 0x0a, 0x00, 0x01, data)), tronCtx(), {});
    expect(statusWord(reply!)).toBe(SW_OK);
    const expected = secp256k1.getSharedSecret(
      derivePrivateKey(entropyFromMnemonic(FOUNDATION), "m/44'/195'/0'/0/0"),
      peer,
      false,
    );
    expect(Array.from(reply!.subarray(0, 65))).toEqual(Array.from(expected));
  });

  it('signs keccak256(0x1901 || domain || message) for TIP-712 when ≥ 0.8.3', async () => {
    setLedgerVersionPicks({ tron: '0.8.3' });
    const domain = new Uint8Array(32).fill(0x11);
    const message = new Uint8Array(32).fill(0x22);
    const data = concatBytes(encodePath(TRON_PATH), domain, message);
    const reply = await handleTronApdu(parseApdu(encodeApdu(0xe0, 0x0c, 0x00, 0x00, data)), tronCtx(), {});
    expect(statusWord(reply!)).toBe(SW_OK);
    const digest = keccak_256(concatBytes(Uint8Array.of(0x19, 0x01), domain, message));
    const expected = signSecp256k1Recoverable(
      derivePrivateKey(entropyFromMnemonic(FOUNDATION), "m/44'/195'/0'/0/0"),
      digest,
    );
    expect(Array.from(reply!.subarray(0, 65))).toEqual(Array.from(expected));
  });
});
