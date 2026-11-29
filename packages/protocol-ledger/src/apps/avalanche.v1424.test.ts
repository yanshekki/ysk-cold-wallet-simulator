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
const FULL_XP = [PURPOSE, COIN_XP, ACCOUNT, 0, 0];
const SIX = [PURPOSE, COIN_XP, ACCOUNT, 0, 0, 0];
const WRONG_COIN = [PURPOSE, 0x8000003d, ACCOUNT];
const UNHARDENED_ACCOUNT = [PURPOSE, COIN_XP, 0];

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

function addrPayload(components: number[]): Uint8Array {
  return concatBytes(Uint8Array.of(0, 0), encodePath(components));
}

afterEach(() => {
  resetLedgerVersionPicks();
});

describe('Ledger Avalanche 1.4.24 path roots', () => {
  it('reports 1.4.24 from GET_VERSION when that version is picked', async () => {
    setLedgerVersionPicks({ avalanche: '1.4.24' });
    const reply = await handleAvalancheApdu(parseApdu(encodeApdu(0x80, 0x00, 0x00, 0x00, new Uint8Array())), avaxCtx());
    expect(statusWord(reply)).toBe(SW_OK);
    expect(Array.from(reply.subarray(0, 5))).toEqual([0, 1, 4, 24, 0]);
  });

  it('rejects a 6-component GET_ADDR path with 6700 when ≥ 1.4.24', async () => {
    setLedgerVersionPicks({ avalanche: '1.4.24' });
    const reply = await handleAvalancheApdu(
      parseApdu(encodeApdu(0x80, 0x02, 0x00, 0x00, addrPayload(SIX))),
      avaxCtx(),
    );
    expect(statusWord(reply)).toBe(SW_WRONG_LENGTH);
  });

  it('still accepts a 6-component GET_ADDR path before 1.4.24', async () => {
    const reply = await handleAvalancheApdu(
      parseApdu(encodeApdu(0x80, 0x02, 0x00, 0x00, addrPayload(SIX))),
      avaxCtx(),
    );
    expect(statusWord(reply)).toBe(SW_OK);
  });

  it('rejects a wrong coin type with 6A80 when ≥ 1.4.24', async () => {
    setLedgerVersionPicks({ avalanche: '1.4.24' });
    const addr = await handleAvalancheApdu(
      parseApdu(encodeApdu(0x80, 0x02, 0x00, 0x00, addrPayload([...WRONG_COIN, 0, 0]))),
      avaxCtx(),
    );
    expect(statusWord(addr)).toBe(SW_DATA_INVALID);
    const sign = await handleAvalancheApdu(
      parseApdu(encodeApdu(0x80, 0x05, 0x00, 0x00, encodePath(WRONG_COIN))),
      avaxCtx(),
    );
    expect(statusWord(sign)).toBe(SW_DATA_INVALID);
  });

  it('accepts 44\'/9000\' and 44\'/60\' roots when ≥ 1.4.24', async () => {
    setLedgerVersionPicks({ avalanche: '1.4.24' });
    for (const root of [ROOT_XP, ROOT_ETH]) {
      const reply = await handleAvalancheApdu(
        parseApdu(encodeApdu(0x80, 0x05, 0x00, 0x00, encodePath(root))),
        avaxCtx(),
      );
      expect(statusWord(reply)).toBe(SW_OK);
    }
  });

  it('accepts a 5-component full path on GET_ADDR when ≥ 1.4.24', async () => {
    setLedgerVersionPicks({ avalanche: '1.4.24' });
    const reply = await handleAvalancheApdu(
      parseApdu(encodeApdu(0x80, 0x02, 0x00, 0x00, addrPayload(FULL_XP))),
      avaxCtx(),
    );
    expect(statusWord(reply)).toBe(SW_OK);
  });

  it('rejects an unhardened root with 6A80 when ≥ 1.4.24', async () => {
    setLedgerVersionPicks({ avalanche: '1.4.24' });
    const reply = await handleAvalancheApdu(
      parseApdu(encodeApdu(0x80, 0x05, 0x00, 0x00, encodePath(UNHARDENED_ACCOUNT))),
      avaxCtx(),
    );
    expect(statusWord(reply)).toBe(SW_DATA_INVALID);
  });

  it('still signs a canonical payload when ≥ 1.4.24', async () => {
    setLedgerVersionPicks({ avalanche: '1.4.24' });
    const session: AvaxSession = {};
    const ctx = avaxCtx(session);
    const body = Uint8Array.of(0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77);
    const init = await handleAvalancheApdu(
      parseApdu(encodeApdu(0x80, 0x05, 0x00, 0x00, encodePath(ROOT_XP))),
      ctx,
    );
    expect(statusWord(init)).toBe(SW_OK);
    const last = await handleAvalancheApdu(
      parseApdu(encodeApdu(0x80, 0x05, 0x02, 0x00, concatBytes(Uint8Array.of(0x00), body))),
      ctx,
    );
    expect(statusWord(last)).toBe(SW_OK);
    expect(session.hashConfirmed).toBe(true);
    expect(Array.from(session.pendingHash ?? [])).toEqual(Array.from(sha256(body)));
    const signed = await handleAvalancheApdu(
      parseApdu(encodeApdu(0x80, 0x04, 0x02, 0x00, Uint8Array.of(0x00))),
      ctx,
    );
    expect(statusWord(signed)).toBe(SW_OK);
    const expected = signSecp256k1Recoverable(
      deriveHdNode(entropyFromMnemonic(FOUNDATION), "m/44'/9000'/0'").privateKey,
      sha256(body),
    );
    expect(Array.from(signed.subarray(0, 65))).toEqual(Array.from(expected));
  });
});
