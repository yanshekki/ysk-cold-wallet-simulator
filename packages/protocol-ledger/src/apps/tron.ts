import { secp256k1 } from '@noble/curves/secp256k1';
import { catalogVersion } from '@cws/contracts';
import { keccak_256 } from '@noble/hashes/sha3';
import {
  handleFamilyApdu,
  previewTronTransfer,
  versionTriple,
  type FamilyContext,
  type FamilySession,
  type FamilySpec,
} from './generic';
import { encodePubAndAddress, tronBase58 } from './addresses';
import { concatBytes, readU32BE } from '../bytes';
import { derivePrivateKeyFromSeed, seedFor, signSecp256k1Recoverable } from '../crypto';
import { encodeResponse, pathToString, SW_DENY, SW_OK, SW_WRONG_LENGTH, type Apdu } from '../apdu';

export type TronSession = FamilySession;

/**
 * CLA/INS from @ledgerhq/hw-app-trx `Trx.ts` (Ledger Live develop).
 * SIGN chunking uses P1 startBytes (0x10/0x00/0x80/0x90), not P2 bit 0x02.
 */
const TRON_APP_0_8_3 = '0.8.3';

function reportedTronVersion(): string {
  return catalogVersion('tron', '0.8.3');
}

function compareAppVersion(a: string, b: string): number {
  const av = a.split('.').map((part) => Number.parseInt(part, 10) || 0);
  const bv = b.split('.').map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    const diff = (av[i] ?? 0) - (bv[i] ?? 0);
    if (diff !== 0) {
      return diff;
    }
  }
  return 0;
}

function tronAppAtLeast(min: string): boolean {
  return compareAppVersion(reportedTronVersion(), min) >= 0;
}

function spec(): FamilySpec {
  return {
    name: 'Tron',
    clas: [0xe0],
    versionIns: [0x06],
    pubkeyIns: [0x02],
    // ADDRESS 02, SIGN 04, SIGN_HASH 05, SIGN_MESSAGE 08.
    // ECDH 0A and TIP-712 0C are handled below. ≥ 0.8.3 personal-message is
    // handled in this file so it does not share pendingSign with SIGN.
    // SIGN / SIGN_HASH P2 is checked for every modeled version (not 0.8.3-only).
    signIns: tronAppAtLeast(TRON_APP_0_8_3) ? [0x04, 0x05] : [0x04, 0x05, 0x08],
    curve: 'secp256k1',
    versionBytes: () => {
      const version = versionTriple(reportedTronVersion());
      return Uint8Array.of(0x00, version[0]!, version[1]!, version[2]!);
    },
    encodePubkey: (publicKey) => encodePubAndAddress(publicKey, tronBase58(publicKey)),
    hashForSign: (message) => keccak_256(message),
    preview: previewTronTransfer,
    chunkMode: 'p1-tron',
    strictTronChunkStart: tronAppAtLeast(TRON_APP_0_8_3),
  };
}

const SW_INCORRECT_DATA = 0x6a80;
const SW_INCORRECT_P1P2 = 0x6b00;
const SW_INCORRECT_BIP32_PATH = 0x6a8a;
const SW_SECURITY_STATUS = 0x6982;
/** app-tron `helpers.h`: BIP44 `44'/195'`. */
const TRON_PURPOSE = 0x8000002c;
const TRON_COIN_TYPE = 0x800000c3;
const TIP712_MAGIC = Uint8Array.of(0x19, 0x01);
/** `sign_personal_message.c` SIGN_MAGIC, not including the C NUL. */
const TRON_PERSONAL_MAGIC = new TextEncoder().encode('\x19TRON Signed Message:\n');
const INS_SIGN = 0x04;
const INS_SIGN_HASH = 0x05;
const INS_PERSONAL = 0x08;
const INS_ECDH = 0x0a;
const INS_TIP712 = 0x0c;
const P1_FIRST = 0x00;
const P1_SIGN = 0x10;
const P1_MORE = 0x80;
const P1_LAST = 0x90;
const P1_TRC10_NAME = 0xa0;

function isTronSigningIns(ins: number): boolean {
  return ins === INS_SIGN || ins === INS_SIGN_HASH || ins === INS_PERSONAL || ins === INS_ECDH || ins === INS_TIP712;
}

/**
 * 0.8.3 `dispatcher.c`: a signing INS aborts any multi-APDU session of another
 * signing command (`terminate_signing_session` / `reset_personal_message_session`).
 */
function abortOtherTronSessions(ins: number, session: TronSession): void {
  if (!isTronSigningIns(ins)) {
    return;
  }
  if (ins !== INS_SIGN) {
    session.pendingSign = undefined;
  }
  if (ins !== INS_PERSONAL) {
    session.tronPersonal = undefined;
  }
}

export function handleTronApdu(apdu: Apdu, ctx: FamilyContext, session: TronSession) {
  if (tronAppAtLeast(TRON_APP_0_8_3)) {
    abortOtherTronSessions(apdu.ins, session);
    if (apdu.ins === INS_PERSONAL) {
      return handleTronPersonalMessage(apdu, ctx, session);
    }
  }
  // `handleSign` / `handleSignByHash` (`sign.c`, `sign_txn_hash.c`): P2 must be
  // 0x00 before parsing. Present on firmware tags from
  // `stax_1.11.0_0.7.10_sdk_v27.1.1` through `stax_1.11.0_0.8.3_sdk_v27.2.0`.
  if ((apdu.ins === INS_SIGN || apdu.ins === INS_SIGN_HASH) && apdu.p2 !== 0x00) {
    return encodeResponse(new Uint8Array(), SW_INCORRECT_P1P2);
  }
  if (apdu.ins === INS_SIGN_HASH && apdu.p1 !== 0x00) {
    return encodeResponse(new Uint8Array(), SW_INCORRECT_P1P2);
  }
  if (apdu.ins === INS_SIGN && (apdu.p1 & 0xf0) === P1_TRC10_NAME) {
    // `sign.c` P1_TRC10_NAME: parseTokenName / parseExchange failure and the
    // default contractType branch return E_INCORRECT_DATA and do not call
    // terminate_signing_session. CWS has no TRC10 token catalog, so unmatched
    // 0xA0 is 6A80 and pendingSign stays.
    return encodeResponse(new Uint8Array(), SW_INCORRECT_DATA);
  }
  if (tronAppAtLeast(TRON_APP_0_8_3)) {
    if (apdu.ins === INS_SIGN && apdu.p1 !== P1_FIRST && apdu.p1 !== P1_SIGN && !session.pendingSign) {
      return encodeResponse(new Uint8Array(), SW_INCORRECT_P1P2);
    }
    if (apdu.ins === INS_SIGN && tronSignChunkIsStreamFault(apdu)) {
      // 0.8.3 post-hash stream-parser switch: USTREAM_FAULT calls
      // terminate_signing_session. Truncated protobuf wire is the host-visible
      // processTx decode failure CWS can model without a token catalog.
      session.pendingSign = undefined;
      return encodeResponse(new Uint8Array(), SW_INCORRECT_DATA);
    }
  }
  if (apdu.ins === INS_ECDH) {
    return handleTronEcdh(apdu, ctx);
  }
  if (apdu.ins === INS_TIP712) {
    return handleTronTip712(apdu, ctx);
  }
  if (spec().pubkeyIns.includes(apdu.ins)) {
    return handleFamilyApdu({ ...apdu, p1: 0x00 }, spec(), ctx, session);
  }
  // SIGN_HASH (05): path||32-byte hash — treat payload as already hashed (identity).
  if (apdu.ins === INS_SIGN_HASH) {
    const hashSpec: FamilySpec = {
      ...spec(),
      hashForSign: (message) => (message.length === 32 ? message : keccak_256(message)),
      chunkMode: 'p1-tron',
    };
    return handleFamilyApdu(apdu, hashSpec, ctx, session);
  }
  return handleFamilyApdu(apdu, spec(), ctx, session);
}

/**
 * INS `08` ≥ 0.8.3. `sign_personal_message.c`: P2 first (`E_INCORRECT_P1_P2`);
 * own unsigned `remaining` counter; `%u` ASCII length in the keccak prefix;
 * overflow / leftover session cleanup. Path is committed only after the length
 * field is present.
 */
async function handleTronPersonalMessage(
  apdu: Apdu,
  ctx: FamilyContext,
  session: TronSession,
): Promise<Uint8Array> {
  if (apdu.p2 !== 0x00) {
    return encodeResponse(new Uint8Array(), SW_INCORRECT_P1P2);
  }
  if (apdu.p1 === P1_FIRST || apdu.p1 === P1_SIGN) {
    const parsed = readTronPath(apdu.data);
    if (!parsed) {
      session.tronPersonal = undefined;
      return encodeResponse(new Uint8Array(), SW_INCORRECT_BIP32_PATH);
    }
    if (parsed.rest.length < 4) {
      session.tronPersonal = undefined;
      return encodeResponse(new Uint8Array(), SW_WRONG_LENGTH);
    }
    const remaining = readU32BE(parsed.rest, 0);
    const chunk = parsed.rest.subarray(4);
    session.tronPersonal = {
      path: pathToString(parsed.components),
      remaining,
      declared: remaining,
      payload: new Uint8Array(),
    };
    return appendTronPersonal(ctx, session, chunk);
  }
  if (apdu.p1 !== P1_MORE || !session.tronPersonal) {
    return encodeResponse(new Uint8Array(), SW_INCORRECT_P1P2);
  }
  return appendTronPersonal(ctx, session, apdu.data);
}

async function appendTronPersonal(
  ctx: FamilyContext,
  session: TronSession,
  chunk: Uint8Array,
): Promise<Uint8Array> {
  const pending = session.tronPersonal;
  if (!pending) {
    return encodeResponse(new Uint8Array(), SW_INCORRECT_P1P2);
  }
  if (chunk.length > pending.remaining) {
    session.tronPersonal = undefined;
    return encodeResponse(new Uint8Array(), SW_WRONG_LENGTH);
  }
  pending.payload = concatBytes(pending.payload, chunk);
  pending.remaining -= chunk.length;
  if (pending.remaining !== 0) {
    return encodeResponse(new Uint8Array(), SW_OK);
  }
  const path = pending.path;
  const message = pending.payload;
  const declared = pending.declared >>> 0;
  session.tronPersonal = undefined;
  const ok = await ctx.confirmation.confirm({
    brand: 'ledger',
    kind: 'sign',
    title: 'Sign Tron message',
    path,
    message: `Sign Tron message\n${path}`,
    rawPayload: message,
  });
  if (!ok) {
    return encodeResponse(new Uint8Array(), SW_DENY);
  }
  const digest = keccak_256(
    concatBytes(TRON_PERSONAL_MAGIC, new TextEncoder().encode(String(declared)), message),
  );
  const seed = await seedFor(ctx.confirmation, ctx.slotId, ctx.entropy, ctx.backup ?? 'bip39');
  const signature = signSecp256k1Recoverable(derivePrivateKeyFromSeed(seed, path), digest);
  return encodeResponse(signature, SW_OK);
}

type TronPath = { components: number[]; rest: Uint8Array };

function readTronPath(data: Uint8Array): TronPath | undefined {
  if (data.length < 1) {
    return undefined;
  }
  const count = data[0]!;
  if (count < 1 || count > 10 || data.length < 1 + count * 4) {
    return undefined;
  }
  const components: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const offset = 1 + index * 4;
    components.push(
      ((data[offset]! << 24) | (data[offset + 1]! << 16) | (data[offset + 2]! << 8) | data[offset + 3]!) >>> 0,
    );
  }
  return { components, rest: data.subarray(1 + count * 4) };
}

function tronSignWorkBuffer(apdu: Apdu): Uint8Array | undefined {
  if (apdu.p1 === P1_FIRST || apdu.p1 === P1_SIGN) {
    return readTronPath(apdu.data)?.rest;
  }
  if (apdu.p1 === P1_MORE || apdu.p1 === P1_LAST) {
    return apdu.data;
  }
  return undefined;
}

/**
 * `processTx` (`parse.c`) runs `pb_decode` on each SIGN chunk. A truncated or
 * illegal protobuf wire encoding is `USTREAM_FAULT` (`E_INCORRECT_DATA`). Empty
 * is `USTREAM_FINISHED`, not a fault.
 */
function tronSignChunkIsStreamFault(apdu: Apdu): boolean {
  const body = tronSignWorkBuffer(apdu);
  if (!body || body.length === 0) {
    return false;
  }
  return !protobufWireComplete(body);
}

function protobufWireComplete(data: Uint8Array): boolean {
  let offset = 0;
  while (offset < data.length) {
    const key = readProtobufVarint(data, offset);
    if (!key) {
      return false;
    }
    offset = key.next;
    switch (key.value & 7) {
      case 0: {
        const value = readProtobufVarint(data, offset);
        if (!value) {
          return false;
        }
        offset = value.next;
        break;
      }
      case 1:
        if (offset + 8 > data.length) {
          return false;
        }
        offset += 8;
        break;
      case 2: {
        const length = readProtobufVarint(data, offset);
        if (!length) {
          return false;
        }
        offset = length.next;
        if (offset + length.value > data.length) {
          return false;
        }
        offset += length.value;
        break;
      }
      case 5:
        if (offset + 4 > data.length) {
          return false;
        }
        offset += 4;
        break;
      default:
        return false;
    }
  }
  return true;
}

function readProtobufVarint(data: Uint8Array, offset: number): { value: number; next: number } | undefined {
  let value = 0;
  let shift = 0;
  while (offset < data.length) {
    const byte = data[offset]!;
    offset += 1;
    value += (byte & 0x7f) * 2 ** shift;
    if (!Number.isSafeInteger(value)) {
      return undefined;
    }
    if ((byte & 0x80) === 0) {
      return { value, next: offset };
    }
    shift += 7;
    if (shift > 63) {
      return undefined;
    }
  }
  return undefined;
}

/**
 * INS `0A`. `get_ecdh_secret.c` requires P1 `00` and P2 `01`, then a BIP32 path
 * and a 65-byte peer key. `ui_callback_ecdh_ok` returns `cx_ecdh` `CX_ECDH_POINT`
 * (uncompressed, 65 bytes) after the sheet. Deny is `6985`.
 */
async function handleTronEcdh(apdu: Apdu, ctx: FamilyContext): Promise<Uint8Array> {
  if (apdu.p1 !== 0x00 || apdu.p2 !== 0x01) {
    return encodeResponse(new Uint8Array(), SW_INCORRECT_P1P2);
  }
  const parsed = readTronPath(apdu.data);
  if (!parsed) {
    return encodeResponse(new Uint8Array(), SW_INCORRECT_BIP32_PATH);
  }
  if (parsed.rest.length !== 65) {
    return encodeResponse(new Uint8Array(), SW_WRONG_LENGTH);
  }
  try {
    secp256k1.ProjectivePoint.fromHex(parsed.rest);
  } catch {
    return encodeResponse(new Uint8Array(), SW_SECURITY_STATUS);
  }
  const path = pathToString(parsed.components);
  const ok = await ctx.confirmation.confirm({
    brand: 'ledger',
    kind: 'sign',
    title: 'Share Tron ECDH secret',
    path,
    message: `Share Tron ECDH secret\n${path}`,
    rawPayload: parsed.rest,
  });
  if (!ok) {
    return encodeResponse(new Uint8Array(), SW_DENY);
  }
  const seed = await seedFor(ctx.confirmation, ctx.slotId, ctx.entropy, ctx.backup ?? 'bip39');
  const shared = secp256k1.getSharedSecret(derivePrivateKeyFromSeed(seed, path), parsed.rest, false);
  return encodeResponse(shared, SW_OK);
}

/**
 * INS `0C`. `sign_tip712_message.c` takes `44'/195'/…`, a 32-byte domain hash,
 * and a 32-byte message hash. The signed digest is keccak256(`0x1901` ‖ domain ‖ message).
 * `format_signature_out` is `r‖s‖v` with `v` in {0, 1}.
 * Firmware returns `6A8C` when sign-by-hash is off. CWS has no separate setting;
 * the sheet is the gate, so that word is not returned.
 */
async function handleTronTip712(apdu: Apdu, ctx: FamilyContext): Promise<Uint8Array> {
  if (apdu.p1 !== 0x00 || apdu.p2 !== 0x00) {
    return encodeResponse(new Uint8Array(), SW_INCORRECT_P1P2);
  }
  const parsed = readTronPath(apdu.data);
  if (!parsed || parsed.components.length < 2 || parsed.rest.length < 64) {
    return encodeResponse(new Uint8Array(), SW_INCORRECT_DATA);
  }
  if (parsed.components[0] !== TRON_PURPOSE || parsed.components[1] !== TRON_COIN_TYPE) {
    return encodeResponse(new Uint8Array(), SW_INCORRECT_DATA);
  }
  const domain = parsed.rest.subarray(0, 32);
  const message = parsed.rest.subarray(32, 64);
  const path = pathToString(parsed.components);
  const ok = await ctx.confirmation.confirm({
    brand: 'ledger',
    kind: 'sign',
    title: 'Sign Tron TIP-712',
    path,
    message: `Sign Tron TIP-712\n${path}`,
    rawPayload: concatBytes(domain, message),
  });
  if (!ok) {
    return encodeResponse(new Uint8Array(), SW_DENY);
  }
  const digest = keccak_256(concatBytes(TIP712_MAGIC, domain, message));
  const seed = await seedFor(ctx.confirmation, ctx.slotId, ctx.entropy, ctx.backup ?? 'bip39');
  const signature = signSecp256k1Recoverable(derivePrivateKeyFromSeed(seed, path), digest);
  return encodeResponse(signature, SW_OK);
}
