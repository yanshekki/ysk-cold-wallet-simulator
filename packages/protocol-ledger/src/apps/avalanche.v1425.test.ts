import { mnemonicToEntropy } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { sha256 } from '@noble/hashes/sha2';
import { afterEach, describe, expect, it } from 'vitest';
import { resetLedgerVersionPicks, setLedgerVersionPicks, type ConfirmationPort } from '@cws/contracts';
import { parseApdu, SW_OK, SW_WRONG_LENGTH } from '../apdu';
import { concatBytes } from '../bytes';
import { deriveHdNode, signSecp256k1Recoverable } from '../crypto';
import { handleAvalancheApdu, type AvaxSession } from './avalanche';
import { targetIdFor } from './dashboard';

const FOUNDATION = 'test test test test test test test test test test test junk';
const SW_DATA_INVALID = 0x6a80;
const PURPOSE = 0x8000002c;
const COIN_XP = 0x80002328;
const COIN_ETH = 0x8000003c;
const ACCOUNT = 0x80000000;
const ROOT_XP = [PURPOSE, COIN_XP, ACCOUNT];
const ROOT_ETH = [PURPOSE, COIN_ETH, ACCOUNT];
const HASH = new Uint8Array(32).fill(0x42);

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

function avaxCtx(session: AvaxSession = {}) {
  return {
    confirmation: autoConfirm(),
    slotId: 'slot',
    entropy: entropyFromMnemonic(FOUNDATION),
    session,
    targetId: targetIdFor('nano-x'),
  };
}

function hashFirst(root: number[], hash = HASH): Uint8Array {
  return concatBytes(encodePath(root), hash);
}

afterEach(() => {
  resetLedgerVersionPicks();
});

describe('Ledger Avalanche 1.4.25 sign-hash blind signing and SIGN_MSG root', () => {
  it('reports 1.4.25 from GET_VERSION when that version is picked', async () => {
    setLedgerVersionPicks({ avalanche: '1.4.25' });
    const reply = await handleAvalancheApdu(parseApdu(encodeApdu(0x80, 0x00, 0x00, 0x00, new Uint8Array())), avaxCtx());
    expect(statusWord(reply)).toBe(SW_OK);
    expect(Array.from(reply.subarray(0, 5))).toEqual([0, 1, 4, 25, 0]);
  });

  it('refuses SIGN_HASH FIRST 44\'/60\' with 6A80 and no signature when ≥ 1.4.25', async () => {
    setLedgerVersionPicks({ avalanche: '1.4.25' });
    const session: AvaxSession = {};
    const ctx = avaxCtx(session);
    const first = await handleAvalancheApdu(parseApdu(encodeApdu(0x80, 0x04, 0x01, 0x00, hashFirst(ROOT_ETH))), ctx);
    expect(statusWord(first)).toBe(SW_DATA_INVALID);
    expect(first.length).toBe(2);
    expect(session.hashConfirmed).toBeFalsy();
    expect(session.pendingHash).toBeUndefined();
    const signed = await handleAvalancheApdu(parseApdu(encodeApdu(0x80, 0x04, 0x02, 0x00, Uint8Array.of(0x00))), ctx);
    expect(statusWord(signed)).not.toBe(SW_OK);
    expect(signed.length).toBe(2);
  });

  it('still signs SIGN_HASH FIRST 44\'/9000\' when ≥ 1.4.25', async () => {
    setLedgerVersionPicks({ avalanche: '1.4.25' });
    const session: AvaxSession = {};
    const ctx = avaxCtx(session);
    const first = await handleAvalancheApdu(parseApdu(encodeApdu(0x80, 0x04, 0x01, 0x00, hashFirst(ROOT_XP))), ctx);
    expect(statusWord(first)).toBe(SW_OK);
    expect(session.hashConfirmed).toBe(true);
    const signed = await handleAvalancheApdu(parseApdu(encodeApdu(0x80, 0x04, 0x02, 0x00, Uint8Array.of(0x00))), ctx);
    expect(statusWord(signed)).toBe(SW_OK);
    const expected = signSecp256k1Recoverable(
      deriveHdNode(entropyFromMnemonic(FOUNDATION), "m/44'/9000'/0'").privateKey,
      HASH,
    );
    expect(Array.from(signed.subarray(0, 65))).toEqual(Array.from(expected));
  });

  it('accepts SIGN_MSG INIT 44\'/60\' then refuses LAST with 6A80 when ≥ 1.4.25', async () => {
    setLedgerVersionPicks({ avalanche: '1.4.25' });
    const session: AvaxSession = {};
    const ctx = avaxCtx(session);
    const init = await handleAvalancheApdu(parseApdu(encodeApdu(0x80, 0x06, 0x00, 0x00, encodePath(ROOT_ETH))), ctx);
    expect(statusWord(init)).toBe(SW_OK);
    expect(session.rootPath).toBe("m/44'/60'/0'");
    const add = await handleAvalancheApdu(
      parseApdu(encodeApdu(0x80, 0x06, 0x01, 0x00, Uint8Array.of(0xbb))),
      ctx,
    );
    expect(statusWord(add)).toBe(SW_OK);
    expect(session.rootPath).toBe("m/44'/60'/0'");
    const last = await handleAvalancheApdu(
      parseApdu(encodeApdu(0x80, 0x06, 0x02, 0x00, Uint8Array.of(0xaa))),
      ctx,
    );
    expect(statusWord(last)).toBe(SW_DATA_INVALID);
    expect(last.length).toBe(2);
    expect(session.hashConfirmed).toBeFalsy();
    expect(session.pendingHash).toBeUndefined();
    expect(session.rootPath).toBeUndefined();
  });

  it('still signs SIGN_MSG 44\'/9000\' when ≥ 1.4.25', async () => {
    setLedgerVersionPicks({ avalanche: '1.4.25' });
    const session: AvaxSession = {};
    const ctx = avaxCtx(session);
    const msg = new TextEncoder().encode('fuji lab');
    const init = await handleAvalancheApdu(
      parseApdu(encodeApdu(0x80, 0x06, 0x00, 0x00, concatBytes(encodePath(ROOT_XP), msg))),
      ctx,
    );
    expect(statusWord(init)).toBe(SW_OK);
    const last = await handleAvalancheApdu(parseApdu(encodeApdu(0x80, 0x06, 0x02, 0x00, new Uint8Array())), ctx);
    expect(statusWord(last)).toBe(SW_OK);
    expect(session.hashConfirmed).toBe(true);
    expect(Array.from(session.pendingHash ?? [])).toEqual(Array.from(sha256(msg)));
    const signed = await handleAvalancheApdu(
      parseApdu(encodeApdu(0x80, 0x04, 0x02, 0x00, Uint8Array.of(0x02, 0, 0, 0, 0, 0, 0, 0, 0))),
      ctx,
    );
    expect(statusWord(signed)).toBe(SW_OK);
    const expected = signSecp256k1Recoverable(
      deriveHdNode(entropyFromMnemonic(FOUNDATION), "m/44'/9000'/0'/0/0").privateKey,
      sha256(msg),
    );
    expect(Array.from(signed.subarray(0, 65))).toEqual(Array.from(expected));
  });

  it('still allows SIGN tx 44\'/60\' when ≥ 1.4.25', async () => {
    setLedgerVersionPicks({ avalanche: '1.4.25' });
    const session: AvaxSession = {};
    const ctx = avaxCtx(session);
    const body = Uint8Array.of(0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77);
    const init = await handleAvalancheApdu(parseApdu(encodeApdu(0x80, 0x05, 0x00, 0x00, encodePath(ROOT_ETH))), ctx);
    expect(statusWord(init)).toBe(SW_OK);
    const last = await handleAvalancheApdu(
      parseApdu(encodeApdu(0x80, 0x05, 0x02, 0x00, concatBytes(Uint8Array.of(0x00), body))),
      ctx,
    );
    expect(statusWord(last)).toBe(SW_OK);
    expect(session.hashConfirmed).toBe(true);
    expect(Array.from(session.pendingHash ?? [])).toEqual(Array.from(sha256(body)));
  });

  it('clears a confirmed hash session when a later FIRST fails on ≥ 1.4.25', async () => {
    setLedgerVersionPicks({ avalanche: '1.4.25' });
    const session: AvaxSession = {};
    const ctx = avaxCtx(session);
    const first = await handleAvalancheApdu(parseApdu(encodeApdu(0x80, 0x04, 0x01, 0x00, hashFirst(ROOT_XP))), ctx);
    expect(statusWord(first)).toBe(SW_OK);
    expect(session.hashConfirmed).toBe(true);
    const short = concatBytes(encodePath(ROOT_XP), HASH.subarray(0, 31));
    const failed = await handleAvalancheApdu(parseApdu(encodeApdu(0x80, 0x04, 0x01, 0x00, short)), ctx);
    expect(statusWord(failed)).toBe(SW_WRONG_LENGTH);
    expect(session.hashConfirmed).toBeFalsy();
    expect(session.pendingHash).toBeUndefined();
    const signed = await handleAvalancheApdu(parseApdu(encodeApdu(0x80, 0x04, 0x02, 0x00, Uint8Array.of(0x00))), ctx);
    expect(statusWord(signed)).not.toBe(SW_OK);
    expect(signed.length).toBe(2);
  });

  it('clears a confirmed hash session when a later FIRST is a refused 44\'/60\' root', async () => {
    setLedgerVersionPicks({ avalanche: '1.4.25' });
    const session: AvaxSession = {};
    const ctx = avaxCtx(session);
    const first = await handleAvalancheApdu(parseApdu(encodeApdu(0x80, 0x04, 0x01, 0x00, hashFirst(ROOT_XP))), ctx);
    expect(statusWord(first)).toBe(SW_OK);
    const refused = await handleAvalancheApdu(parseApdu(encodeApdu(0x80, 0x04, 0x01, 0x00, hashFirst(ROOT_ETH))), ctx);
    expect(statusWord(refused)).toBe(SW_DATA_INVALID);
    expect(session.hashConfirmed).toBeFalsy();
    const signed = await handleAvalancheApdu(parseApdu(encodeApdu(0x80, 0x04, 0x02, 0x00, Uint8Array.of(0x00))), ctx);
    expect(statusWord(signed)).not.toBe(SW_OK);
  });

  it('keeps path/length status words ahead of the 44\'/60\' blind-sign refusal', async () => {
    setLedgerVersionPicks({ avalanche: '1.4.25' });
    const short = concatBytes(encodePath(ROOT_ETH), HASH.subarray(0, 31));
    const length = await handleAvalancheApdu(parseApdu(encodeApdu(0x80, 0x04, 0x01, 0x00, short)), avaxCtx());
    expect(statusWord(length)).toBe(SW_WRONG_LENGTH);
    const shallow = concatBytes(encodePath([PURPOSE, COIN_ETH]), HASH);
    const depth = await handleAvalancheApdu(parseApdu(encodeApdu(0x80, 0x04, 0x01, 0x00, shallow)), avaxCtx());
    expect(statusWord(depth)).toBe(SW_WRONG_LENGTH);
  });

  it('re-checks the SIGN_MSG root on the last chunk so 44\'/60\' cannot sign', async () => {
    setLedgerVersionPicks({ avalanche: '1.4.25' });
    const session: AvaxSession = { rootPath: "m/44'/60'/0'", signChunks: new Uint8Array() };
    const last = await handleAvalancheApdu(
      parseApdu(encodeApdu(0x80, 0x06, 0x02, 0x00, Uint8Array.of(0xaa))),
      avaxCtx(session),
    );
    expect(statusWord(last)).toBe(SW_DATA_INVALID);
    expect(session.hashConfirmed).toBeFalsy();
    expect(session.rootPath).toBeUndefined();
  });

  it('SIGN_HASH FIRST requires exactly 32 hash bytes on every modeled version', async () => {
    for (const version of ['1.4.22', '1.4.24', '1.4.25'] as const) {
      setLedgerVersionPicks({ avalanche: version });
      const extra = concatBytes(encodePath(ROOT_XP), HASH, Uint8Array.of(0xff));
      const reply = await handleAvalancheApdu(parseApdu(encodeApdu(0x80, 0x04, 0x01, 0x00, extra)), avaxCtx());
      expect(statusWord(reply)).toBe(SW_WRONG_LENGTH);
      expect(reply.length).toBe(2);
    }
  });

  it('still accepts SIGN_HASH 44\'/60\' on 1.4.24', async () => {
    setLedgerVersionPicks({ avalanche: '1.4.24' });
    const session: AvaxSession = {};
    const ctx = avaxCtx(session);
    const first = await handleAvalancheApdu(parseApdu(encodeApdu(0x80, 0x04, 0x01, 0x00, hashFirst(ROOT_ETH))), ctx);
    expect(statusWord(first)).toBe(SW_OK);
    const signed = await handleAvalancheApdu(parseApdu(encodeApdu(0x80, 0x04, 0x02, 0x00, Uint8Array.of(0x00))), ctx);
    expect(statusWord(signed)).toBe(SW_OK);
    const expected = signSecp256k1Recoverable(
      deriveHdNode(entropyFromMnemonic(FOUNDATION), "m/44'/60'/0'").privateKey,
      HASH,
    );
    expect(Array.from(signed.subarray(0, 65))).toEqual(Array.from(expected));
  });

  it('still accepts SIGN_MSG 44\'/60\' on 1.4.24', async () => {
    setLedgerVersionPicks({ avalanche: '1.4.24' });
    const session: AvaxSession = {};
    const ctx = avaxCtx(session);
    const init = await handleAvalancheApdu(parseApdu(encodeApdu(0x80, 0x06, 0x00, 0x00, encodePath(ROOT_ETH))), ctx);
    expect(statusWord(init)).toBe(SW_OK);
    expect(session.rootPath).toBe("m/44'/60'/0'");
  });

  it('leaves an earlier hash session live after a failed FIRST on 1.4.24', async () => {
    setLedgerVersionPicks({ avalanche: '1.4.24' });
    const session: AvaxSession = {};
    const ctx = avaxCtx(session);
    const first = await handleAvalancheApdu(parseApdu(encodeApdu(0x80, 0x04, 0x01, 0x00, hashFirst(ROOT_XP))), ctx);
    expect(statusWord(first)).toBe(SW_OK);
    const short = concatBytes(encodePath(ROOT_XP), HASH.subarray(0, 31));
    const failed = await handleAvalancheApdu(parseApdu(encodeApdu(0x80, 0x04, 0x01, 0x00, short)), ctx);
    expect(statusWord(failed)).toBe(SW_WRONG_LENGTH);
    expect(session.hashConfirmed).toBe(true);
    const signed = await handleAvalancheApdu(parseApdu(encodeApdu(0x80, 0x04, 0x02, 0x00, Uint8Array.of(0x00))), ctx);
    expect(statusWord(signed)).toBe(SW_OK);
    const expected = signSecp256k1Recoverable(
      deriveHdNode(entropyFromMnemonic(FOUNDATION), "m/44'/9000'/0'").privateKey,
      HASH,
    );
    expect(Array.from(signed.subarray(0, 65))).toEqual(Array.from(expected));
  });
});
