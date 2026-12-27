import { mnemonicToEntropy } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { blake2b } from '@noble/hashes/blake2b';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LEDGER_MODELS,
  catalogVersion,
  resetLedgerVersionPicks,
  setLedgerVersionPicks,
  type ConfirmationPort,
} from '@cws/contracts';
import { SW_OK } from '../apdu';
import { concatBytes } from '../bytes';
import { BleReassembler, DEFAULT_MTU, framePayload, splitFramedPackets, TAG_APDU } from '../framing';
import { LedgerProtocolHandler } from '../handler';
import { deriveIcarus, signIcarus } from './icarus';
import { cardanoCanonicalTxHash, parseCardanoTxInit } from './cardanoTxHash';

const FOUNDATION = 'test test test test test test test test test test test junk';
const SW_SECURITY = 0x6982;
const SW_INVALID_MODE = 0x6b3c;
const SW_AMBIGUOUS = 0x6b3d;
const SW_CVOTE_TAG = 0x6b53;
const SW_CVOTE_TRAILING = 0x6b54;
const CVOTE_PATH = [0x8000069e, 0x80000717, 0x80000000, 0, 0];
const PAYMENT_PATH = [0x8000073c, 0x80000717, 0x80000000, 0, 0];
const STAKE_PATH = [0x8000073c, 0x80000717, 0x80000000, 2, 0];
const BYRON_PAYMENT = [0x8000002c, 0x80000717, 0x80000000, 0, 0];

function entropy(): Uint8Array {
  return mnemonicToEntropy(FOUNDATION, wordlist);
}

function handler(confirm?: ConfirmationPort['confirm']): {
  device: LedgerProtocolHandler;
  confirms: () => number;
} {
  let seen = 0;
  const device = new LedgerProtocolHandler({
    model: LEDGER_MODELS.find((model) => model.id === 'nano-x')!,
    confirmation: {
      async confirm(request) {
        seen += 1;
        if (confirm) {
          return confirm(request);
        }
        return true;
      },
      async getPassphrase() {
        return undefined;
      },
    },
    slotId: 'slot',
    entropy: entropy(),
  });
  return { device, confirms: () => seen };
}

function apdu(bytes: number[]): Uint8Array {
  return framePayload(TAG_APDU, Uint8Array.from(bytes), DEFAULT_MTU);
}

async function exchange(device: LedgerProtocolHandler, framed: Uint8Array): Promise<Uint8Array> {
  const incoming = splitFramedPackets(framed, DEFAULT_MTU);
  let outgoing: Uint8Array | null = null;
  for (const packet of incoming) {
    outgoing = await device.handleWrite(packet);
  }
  const assembler = new BleReassembler();
  let assembled = null;
  for (const packet of splitFramedPackets(outgoing!, DEFAULT_MTU)) {
    assembled = assembler.push(packet);
  }
  return assembled!.payload;
}

function statusOf(payload: Uint8Array): number {
  return (payload[payload.length - 2]! << 8) | payload[payload.length - 1]!;
}

function bodyOf(payload: Uint8Array): Uint8Array {
  return payload.subarray(0, payload.length - 2);
}

function encodePath(components: number[]): number[] {
  const out = [components.length];
  for (const component of components) {
    out.push((component >>> 24) & 0xff, (component >>> 16) & 0xff, (component >>> 8) & 0xff, component & 0xff);
  }
  return out;
}

function u16(value: number): Uint8Array {
  return Uint8Array.of((value >> 8) & 0xff, value & 0xff);
}

function u32(value: number): Uint8Array {
  return Uint8Array.of((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
}

function u64(value: bigint): Uint8Array {
  const out = new Uint8Array(8);
  let rest = value;
  for (let index = 7; index >= 0; index -= 1) {
    out[index] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  return out;
}

function signTx(p1: number, data: Uint8Array): Uint8Array {
  return apdu([0xd7, 0x21, p1, 0x00, data.length, ...data]);
}

function cvote(p1: number, data: Uint8Array): Uint8Array {
  return apdu([0xd7, 0x23, p1, 0x00, data.length, ...data]);
}

function withMode(init: Uint8Array, mode: number): Uint8Array {
  const next = init.slice();
  next[13] = mode;
  return next;
}

function paymentInit(mode = 3, certificates = 0): Uint8Array {
  const aux = new Uint8Array(32).fill(0xab);
  const address = concatBytes(Uint8Array.of(0x61), new Uint8Array(28).fill(0x22));
  const output = concatBytes(
    Uint8Array.of(1),
    u16(address.length),
    address,
    u64(1_000_000n),
    Uint8Array.of(1, 0x01, 0x01),
    u16(0),
  );
  const raw = concatBytes(new Uint8Array(32).fill(0x11), u32(0), u16(output.length), output, u64(170_000n), u64(1_000n));
  return concatBytes(
    u64(1n),
    Uint8Array.of(1),
    u32(1),
    Uint8Array.of(mode),
    u16(1),
    u16(1),
    Uint8Array.of(0x02),
    u16(certificates),
    u16(0),
    Uint8Array.of(0x02, 0),
    aux,
    Uint8Array.of(0x01),
    u16(0),
    Uint8Array.of(0x01),
    u16(0),
    u16(0),
    Uint8Array.of(0x02, 0x01, 0x01),
    u16(0),
    u16(0),
    Uint8Array.of(0x01, 0x01),
    u16(1),
    u16(raw.length),
  );
}

function poolRegistrationWire(mode: number): { init: Uint8Array; raw: Uint8Array } {
  const txHash = new Uint8Array(32).fill(0x11);
  const address = concatBytes(Uint8Array.of(0x61), new Uint8Array(28).fill(0x22));
  const output = concatBytes(
    Uint8Array.of(1),
    u16(address.length),
    address,
    u64(1_000_000n),
    Uint8Array.of(1, 0x01, 0x01),
    u16(0),
  );
  const poolId = new Uint8Array(28).fill(0xaa);
  const vrf = new Uint8Array(32).fill(0xbb);
  const reward = concatBytes(Uint8Array.of(0xe1), new Uint8Array(28).fill(0xcc));
  const owner = new Uint8Array(28).fill(0xdd);
  const url = new TextEncoder().encode('https://pool.example');
  const metaHash = new Uint8Array(32).fill(0xee);
  const payload = concatBytes(
    Uint8Array.of(0),
    poolId,
    vrf,
    u64(1_000_000n),
    u64(340_000_000n),
    u64(1n),
    u64(10n),
    Uint8Array.of(0),
    reward,
    u16(1),
    u16(1),
    Uint8Array.of(0x02),
    Uint8Array.of(0),
    owner,
    Uint8Array.of(0),
    Uint8Array.of(0x02),
    u16(3001),
    Uint8Array.of(0x02),
    Uint8Array.of(1, 2, 3, 4),
    Uint8Array.of(0x01),
    u16(url.length),
    url,
    metaHash,
  );
  const cert = concatBytes(Uint8Array.of(3), u16(payload.length), payload);
  const raw = concatBytes(txHash, u32(0), u16(output.length), output, u64(170_000n), u64(1_000n), cert);
  const init = concatBytes(
    u64(1n),
    Uint8Array.of(1),
    u32(1),
    Uint8Array.of(mode),
    u16(1),
    u16(1),
    Uint8Array.of(0x02),
    u16(1),
    u16(0),
    Uint8Array.of(0x01),
    Uint8Array.of(0x01),
    u16(0),
    Uint8Array.of(0x01),
    u16(0),
    u16(0),
    Uint8Array.of(0x02, 0x01, 0x01),
    u16(0),
    u16(0),
    Uint8Array.of(0x01, 0x01),
    u16(1),
    u16(raw.length),
  );
  return { init, raw };
}

function retirementWire(mode: number): { init: Uint8Array; raw: Uint8Array } {
  const txHash = new Uint8Array(32).fill(0x11);
  const address = concatBytes(Uint8Array.of(0x61), new Uint8Array(28).fill(0x22));
  const output = concatBytes(
    Uint8Array.of(1),
    u16(address.length),
    address,
    u64(1_000_000n),
    Uint8Array.of(1, 0x01, 0x01),
    u16(0),
  );
  const pool = new Uint8Array(28).fill(0xaa);
  const cert = concatBytes(Uint8Array.of(4), Uint8Array.of(0), pool, u64(100n));
  const raw = concatBytes(txHash, u32(0), u16(output.length), output, u64(170_000n), u64(1_000n), cert);
  const aux = new Uint8Array(32).fill(0xab);
  const init = concatBytes(
    u64(1n),
    Uint8Array.of(1),
    u32(1),
    Uint8Array.of(mode),
    u16(1),
    u16(1),
    Uint8Array.of(0x02),
    u16(1),
    u16(0),
    Uint8Array.of(0x02, 0),
    aux,
    Uint8Array.of(0x01),
    u16(0),
    Uint8Array.of(0x01),
    u16(0),
    u16(0),
    Uint8Array.of(0x02, 0x01, 0x01),
    u16(0),
    u16(0),
    Uint8Array.of(0x01, 0x01),
    u16(1),
    u16(raw.length),
  );
  return { init, raw };
}

async function sendBody(
  device: LedgerProtocolHandler,
  init: Uint8Array,
  raw: Uint8Array,
): Promise<Uint8Array> {
  const started = await exchange(device, signTx(0x10, init));
  expect(statusOf(started)).toBe(SW_OK);
  let offset = 0;
  while (offset < raw.length) {
    const last = raw.length - offset <= 250;
    const piece = raw.subarray(offset, last ? raw.length : offset + 250);
    const reply = await exchange(device, signTx(last ? 0x12 : 0x11, piece));
    offset += piece.length;
    if (last) {
      return reply;
    }
    expect(statusOf(reply)).toBe(SW_OK);
  }
  throw new Error('empty raw');
}

function publicVote(options: { tag?: number; outputs?: number; extra?: number; inputs?: number } = {}): Uint8Array {
  const inputs = options.inputs ?? 0;
  const extra = options.extra ?? 0;
  const body = new Uint8Array(45 + inputs * 41 + extra);
  body[33] = options.tag ?? 1;
  body[43] = inputs;
  body[44] = options.outputs ?? 0;
  return body;
}

function u32be(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

afterEach(() => {
  resetLedgerVersionPicks();
});

describe('Cardano 8.1.0 SIGN_TX signing modes', () => {
  it('keeps 8.0.8 as the reported default', () => {
    expect(catalogVersion('cardano', '0')).toBe('8.0.8');
  });

  it('reports 8.1.0 from GET_VERSION when that version is picked', async () => {
    setLedgerVersionPicks({ cardano: '8.1.0' });
    const { device } = handler();
    device.setApp('cardano');
    const reply = await exchange(device, apdu([0xd7, 0x00, 0x00, 0x00, 0x00]));
    expect(statusOf(reply)).toBe(SW_OK);
    expect(Array.from(bodyOf(reply))).toEqual([8, 1, 0, 0]);
  });

  it('parseCardanoTxInit keeps the signing mode byte', () => {
    const parsed = parseCardanoTxInit(paymentInit(0x0a, 1));
    expect(parsed?.signingMode).toBe(0x0a);
  });

  it('8.0.x INIT rejects payer modes 0x0A/0x0B with 6B3C', async () => {
    const { device, confirms } = handler();
    device.setApp('cardano');
    for (const mode of [0x0a, 0x0b]) {
      const { init } = poolRegistrationWire(mode);
      expect(statusOf(await exchange(device, signTx(0x10, init)))).toBe(SW_INVALID_MODE);
    }
    expect(statusOf(await exchange(device, signTx(0x10, withMode(paymentInit(), 0x0c))))).toBe(
      SW_INVALID_MODE,
    );
    expect(confirms()).toBe(0);
  });

  it('8.1.0 INIT rejects an unknown mode with 6B3C', async () => {
    setLedgerVersionPicks({ cardano: '8.1.0' });
    const { device, confirms } = handler();
    device.setApp('cardano');
    expect(statusOf(await exchange(device, signTx(0x10, withMode(paymentInit(), 0x0c))))).toBe(
      SW_INVALID_MODE,
    );
    expect(confirms()).toBe(0);
  });

  it('8.1.0 AUTO without a Plutus indicator is 6B3D', async () => {
    setLedgerVersionPicks({ cardano: '8.1.0' });
    const { device } = handler();
    device.setApp('cardano');
    expect(statusOf(await exchange(device, signTx(0x10, withMode(paymentInit(), 0x08))))).toBe(
      SW_AMBIGUOUS,
    );
  });

  it('8.1.0 payer INIT with zero certificates is 6982', async () => {
    setLedgerVersionPicks({ cardano: '8.1.0' });
    const { device, confirms } = handler();
    device.setApp('cardano');
    expect(statusOf(await exchange(device, signTx(0x10, withMode(paymentInit(), 0x0a))))).toBe(
      SW_SECURITY,
    );
    expect(statusOf(await exchange(device, signTx(0x10, withMode(paymentInit(), 0x0b))))).toBe(
      SW_SECURITY,
    );
    expect(confirms()).toBe(0);
  });

  it('8.1.0 POOL_REGISTRATION_PAYER signs the canonical body with a payment witness', async () => {
    setLedgerVersionPicks({ cardano: '8.1.0' });
    const { init, raw } = poolRegistrationWire(0x0a);
    const expected = await cardanoCanonicalTxHash(init, raw, {
      confirmation: {
        async confirm() {
          return true;
        },
        async getPassphrase() {
          return undefined;
        },
      },
      slotId: 'slot',
      entropy: entropy(),
    });
    expect(expected).not.toBeNull();
    const { device, confirms } = handler();
    device.setApp('cardano');
    const confirmed = await sendBody(device, init, raw);
    expect(statusOf(confirmed)).toBe(SW_OK);
    expect(Array.from(bodyOf(confirmed))).toEqual(Array.from(expected!));
    expect(Array.from(bodyOf(confirmed))).not.toEqual(Array.from(blake2b(raw, { dkLen: 32 })));
    const denied = await exchange(device, signTx(0x0f, Uint8Array.from(encodePath(STAKE_PATH))));
    expect(statusOf(denied)).toBe(SW_SECURITY);
    expect(confirms()).toBe(1);
    const byron = await exchange(device, signTx(0x0f, Uint8Array.from(encodePath(BYRON_PAYMENT))));
    expect(statusOf(byron)).toBe(SW_OK);
    const payment = await exchange(device, signTx(0x0f, Uint8Array.from(encodePath(PAYMENT_PATH))));
    expect(statusOf(payment)).toBe(SW_OK);
    const node = deriveIcarus(entropy(), "m/1852'/1815'/0'/0/0");
    expect(Array.from(bodyOf(payment))).toEqual(Array.from(signIcarus(node, expected!)));
  });

  it('8.1.0 POOL_RETIREMENT_PAYER signs the canonical retirement body', async () => {
    setLedgerVersionPicks({ cardano: '8.1.0' });
    const { init, raw } = retirementWire(0x0b);
    const expected = await cardanoCanonicalTxHash(init, raw, {
      confirmation: {
        async confirm() {
          return true;
        },
        async getPassphrase() {
          return undefined;
        },
      },
      slotId: 'slot',
      entropy: entropy(),
    });
    expect(expected).not.toBeNull();
    const { device } = handler();
    device.setApp('cardano');
    const confirmed = await sendBody(device, init, raw);
    expect(statusOf(confirmed)).toBe(SW_OK);
    expect(Array.from(bodyOf(confirmed))).toEqual(Array.from(expected!));
    const stake = await exchange(device, signTx(0x0f, Uint8Array.from(encodePath(STAKE_PATH))));
    expect(statusOf(stake)).toBe(SW_SECURITY);
    const payment = await exchange(device, signTx(0x0f, Uint8Array.from(encodePath(PAYMENT_PATH))));
    expect(statusOf(payment)).toBe(SW_OK);
  });
});

describe('Cardano 8.1.0 SIGN_CVOTE CIP-36 structure', () => {
  it('8.0.8 still accepts a 34-byte payload whose tag is not 1 or 2', async () => {
    const { device } = handler();
    device.setApp('cardano');
    const body = new Uint8Array(34).fill(0x5a);
    const init = await exchange(device, cvote(0x50, Uint8Array.from([...u32be(34), ...body])));
    expect(statusOf(init)).toBe(SW_OK);
    const reply = await exchange(device, cvote(0x52, Uint8Array.from(encodePath(CVOTE_PATH))));
    expect(statusOf(reply)).toBe(SW_OK);
    expect(Array.from(bodyOf(reply).subarray(0, 32))).toEqual(Array.from(blake2b(body, { dkLen: 32 })));
  });

  it('8.1.0 rejects payload_type_tag outside {1,2} with 6B53', async () => {
    setLedgerVersionPicks({ cardano: '8.1.0' });
    const { device, confirms } = handler();
    device.setApp('cardano');
    const tagged = publicVote({ tag: 0x5a });
    expect(statusOf(await exchange(device, cvote(0x50, Uint8Array.from([...u32be(tagged.length), ...tagged]))))).toBe(
      SW_CVOTE_TAG,
    );
    expect(statusOf(await exchange(device, cvote(0x50, Uint8Array.from([...u32be(45), ...publicVote({ tag: 0 })]))))).toBe(
      SW_CVOTE_TAG,
    );
    expect(statusOf(await exchange(device, cvote(0x50, Uint8Array.from([...u32be(45), ...publicVote({ tag: 3 })]))))).toBe(
      SW_CVOTE_TAG,
    );
    expect(confirms()).toBe(0);
  });

  it('8.1.0 rejects trailing bytes, outputs, and a truncated public vote with 6B54', async () => {
    setLedgerVersionPicks({ cardano: '8.1.0' });
    const { device, confirms } = handler();
    device.setApp('cardano');
    const trailing = publicVote({ extra: 1 });
    expect(
      statusOf(await exchange(device, cvote(0x50, Uint8Array.from([...u32be(trailing.length), ...trailing])))),
    ).toBe(SW_CVOTE_TRAILING);
    const outputs = publicVote({ outputs: 1 });
    expect(
      statusOf(await exchange(device, cvote(0x50, Uint8Array.from([...u32be(outputs.length), ...outputs])))),
    ).toBe(SW_CVOTE_TRAILING);
    const short = publicVote().subarray(0, 34);
    expect(statusOf(await exchange(device, cvote(0x50, Uint8Array.from([...u32be(34), ...short]))))).toBe(
      SW_CVOTE_TRAILING,
    );
    expect(confirms()).toBe(0);
  });

  it('8.1.0 signs a canonical public votecast', async () => {
    setLedgerVersionPicks({ cardano: '8.1.0' });
    const { device, confirms } = handler();
    device.setApp('cardano');
    const body = publicVote();
    expect(body.length).toBe(45);
    const init = await exchange(device, cvote(0x50, Uint8Array.from([...u32be(45), ...body])));
    expect(statusOf(init)).toBe(SW_OK);
    expect(confirms()).toBe(0);
    const reply = await exchange(device, cvote(0x52, Uint8Array.from(encodePath(CVOTE_PATH))));
    expect(statusOf(reply)).toBe(SW_OK);
    expect(confirms()).toBe(1);
    const hash = blake2b(body, { dkLen: 32 });
    expect(Array.from(bodyOf(reply).subarray(0, 32))).toEqual(Array.from(hash));
    const node = deriveIcarus(entropy(), "m/1694'/1815'/0'/0/0");
    expect(Array.from(bodyOf(reply).subarray(32))).toEqual(Array.from(signIcarus(node, hash)));
  });

  it('8.1.0 streams a public votecast longer than 250 bytes', async () => {
    setLedgerVersionPicks({ cardano: '8.1.0' });
    const { device } = handler();
    device.setApp('cardano');
    const body = publicVote({ inputs: 6 });
    expect(body.length).toBe(291);
    const init = await exchange(device, cvote(0x50, Uint8Array.from([...u32be(291), ...body.subarray(0, 250)])));
    expect(statusOf(init)).toBe(SW_OK);
    const chunk = await exchange(device, cvote(0x51, body.subarray(250)));
    expect(statusOf(chunk)).toBe(SW_OK);
    const reply = await exchange(device, cvote(0x52, Uint8Array.from(encodePath(CVOTE_PATH))));
    expect(statusOf(reply)).toBe(SW_OK);
    expect(Array.from(bodyOf(reply).subarray(0, 32))).toEqual(Array.from(blake2b(body, { dkLen: 32 })));
  });
});
