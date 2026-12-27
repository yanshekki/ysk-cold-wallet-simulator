import type { SigningRequest } from '@cws/contracts';
import { catalogVersion } from '@cws/contracts';
import { blake2b } from '@noble/hashes/blake2b';
import { concatBytes, readU32BE } from '../bytes';
import {
  encodeResponse,
  parseBip32Path,
  SW_CLA_NOT_SUPPORTED,
  SW_DENY,
  SW_INS_NOT_SUPPORTED,
  SW_OK,
  SW_WRONG_LENGTH,
  SW_WRONG_P1P2,
  type Apdu,
} from '../apdu';
import { versionTriple, type CardanoTxWire, type FamilyContext, type FamilySession } from './generic';
import { icarusRootFor } from '../crypto';
import { deriveIcarus, deriveIcarusFromRoot, signIcarus } from './icarus';
import { handleCardanoDeriveAddress } from './cardanoAddress';
import { handleCardanoNativeScript } from './cardanoNativeScript';
import { handleCardanoSignMsg } from './cardanoSignMsg';
import { cardanoCanonicalTxHash, parseCardanoTxInit, type CardanoTxInit } from './cardanoTxHash';
import { CardanoV7Tx } from './cardanoTxV7';
import { finalizeCip36, parseV8Cip36Delegation, parseV8Cip36Init } from './cardanoAux';
import {
  createVoteCastParser,
  feedVoteCast,
  voteCastParserDone,
  type VoteCastParser,
} from './cardanoCvoteParse';

export type CardanoSession = FamilySession;

/**
 * Ledger `os_serial()` is 7 bytes (`doc/apdu_reference.md` §3.2). A simulator
 * has no MCU serial, so Eternl gets a stable device id.
 */
const CARDANO_SERIAL = Uint8Array.of(0x43, 0x57, 0x53, 0x00, 0x00, 0x00, 0x01);
/** `Makefile` `APPNAME`, returned by GET_APP_NAME with no length prefix. */
const CARDANO_APP_NAME = new TextEncoder().encode('Cardano ADA');

function emptyQuery(apdu: Apdu, body: Uint8Array): Uint8Array {
  if (apdu.p1 !== 0x00 || apdu.p2 !== 0x00) {
    return encodeResponse(new Uint8Array(), SW_WRONG_P1P2);
  }
  if (apdu.data.length !== 0) {
    return encodeResponse(new Uint8Array(), SW_WRONG_LENGTH);
  }
  return encodeResponse(body, SW_OK);
}

function cardanoSerial(apdu: Apdu): Uint8Array {
  return emptyQuery(apdu, CARDANO_SERIAL);
}

function cardanoAppName(apdu: Apdu): Uint8Array {
  return emptyQuery(apdu, CARDANO_APP_NAME);
}

function versionBytes(): Uint8Array {
  const version = versionTriple(catalogVersion('cardano', '7.2.1'));
  // hw-app-cardano GET_VERSION expects major || minor || patch || flags.
  // Release flags are 0. Bit 0x01 marks a devel build and bit 0x04 marks the XS app.
  return Uint8Array.of(version[0], version[1], version[2], 0x00);
}

export async function handleCardanoApdu(
  apdu: Apdu,
  ctx: FamilyContext,
  session: CardanoSession,
): Promise<Uint8Array | null> {
  if (apdu.cla !== 0xd7 && apdu.cla !== 0xe0) {
    return encodeResponse(new Uint8Array(), SW_CLA_NOT_SUPPORTED);
  }
  if (apdu.ins === 0x00) {
    return encodeResponse(versionBytes(), SW_OK);
  }
  if (apdu.ins === 0x01) {
    return cardanoSerial(apdu);
  }
  if (apdu.ins === 0x04) {
    return cardanoAppName(apdu);
  }
  if (apdu.ins === 0x10) {
    return exportExtPubkey(apdu, ctx);
  }
  if (apdu.ins === 0x11) {
    return handleCardanoDeriveAddress(apdu, ctx);
  }
  if (apdu.ins === 0x12) {
    return handleCardanoNativeScript(apdu, ctx, session);
  }
  if (apdu.ins === 0x21) {
    return signTransaction(apdu, ctx, session);
  }
  if (apdu.ins === 0x22) {
    return signOpCert(apdu, ctx);
  }
  if (apdu.ins === 0x23) {
    return signCvote(apdu, ctx, session);
  }
  if (apdu.ins === 0x24) {
    return handleCardanoSignMsg(apdu, ctx, session);
  }
  return encodeResponse(new Uint8Array(), SW_INS_NOT_SUPPORTED);
}

/**
 * @cardano-foundation/ledgerjs-hw-app-cardano `isV8App`: major >= 8.
 * major <= 7 uses the v7 stage map, including 7.0 through 7.2.1.
 */
export function cardanoWireProtocol(version = catalogVersion('cardano', '8.0.8')): 'v7' | 'v8' {
  const major = Number.parseInt(version.split('.')[0] ?? '', 10);
  return Number.isFinite(major) && major >= 8 ? 'v8' : 'v7';
}

const V8_WITNESS = 0x0f;
const V8_INIT = 0x10;
const V8_CHUNK = 0x11;
const V8_CONFIRM = 0x12;
const V8_AUX = 0x13;
const V8_AUX_INIT = 0x36;
const V8_AUX_DELEGATION = 0x37;
const SW_CVOTE_AUX_PARSE = 0x6b50;

const V7_INIT = 0x01;
const V7_CONFIRM = 0x0a;
const V7_WITNESS = 0x0f;
/** CIP-36 registration confirm. Host expects 32-byte hash || 64-byte signature. */
const V7_AUX_CONFIRM_P2 = 0x34;

/**
 * v7 SIGN_TX stages that return an empty body. 0x10/0x11/0x12 are total
 * collateral, reference inputs, and collateral output — not the v8 stream.
 */
const V7_EMPTY_P1 = new Set([
  V7_INIT,
  0x02,
  0x03,
  0x04,
  0x05,
  0x06,
  0x07,
  0x08,
  0x09,
  0x0b,
  0x0c,
  0x0d,
  0x0e,
  0x10,
  0x11,
  0x12,
  0x13,
  0x15,
  0x16,
]);

function emptyOk(): Uint8Array {
  return encodeResponse(new Uint8Array(), SW_OK);
}

/** Unparsed SIGN_TX body. Do not hash the raw APDU stream. */
const SW_TX_BODY = 0x6a80;

const v7Machines = new WeakMap<CardanoTxWire, CardanoV7Tx>();
const cvoteParsers = new WeakMap<NonNullable<CardanoSession['cardanoCvote']>, VoteCastParser>();

const CARDANO_APP_8_1_0 = '8.1.0';
const SIGN_MODE_ORDINARY = 0x03;
const SIGN_MODE_PLUTUS = 0x07;
const SIGN_MODE_AUTO = 0x08;
const SIGN_MODE_UNRESTRICTED = 0x09;
const SIGN_MODE_POOL_REGISTRATION_PAYER = 0x0a;
const SIGN_MODE_POOL_RETIREMENT_PAYER = 0x0b;
const SW_SECURITY_CONDITION = 0x6982;
const SW_INVALID_TX_SIGNING_MODE = 0x6b3c;
const SW_AMBIGUOUS_TX_SIGNING_MODE = 0x6b3d;

function reportedCardanoVersion(): string {
  return catalogVersion('cardano', '8.0.8');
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

function cardanoAppAtLeast(min: string): boolean {
  return compareAppVersion(reportedCardanoVersion(), min) >= 0;
}

function isValidTxSigningMode(mode: number): boolean {
  switch (mode) {
    case SIGN_MODE_ORDINARY:
    case 0x04:
    case 0x05:
    case 0x06:
    case SIGN_MODE_PLUTUS:
    case SIGN_MODE_AUTO:
    case SIGN_MODE_UNRESTRICTED:
      return true;
    case SIGN_MODE_POOL_REGISTRATION_PAYER:
    case SIGN_MODE_POOL_RETIREMENT_PAYER:
      return cardanoAppAtLeast(CARDANO_APP_8_1_0);
    default:
      return false;
  }
}

function hasPlutusIndicator(header: CardanoTxInit): boolean {
  return (
    header.collateralInputs > 0 ||
    header.includeCollateralOutput ||
    header.includeTotalCollateral ||
    header.referenceInputs > 0 ||
    header.includeScriptDataHash
  );
}

function payerInitDenied(header: CardanoTxInit, mode: number): boolean {
  if (header.inputs === 0) {
    return true;
  }
  const forbidden =
    header.withdrawals !== 0 ||
    header.mintGroups > 0 ||
    header.includeScriptDataHash ||
    header.collateralInputs > 0 ||
    header.requiredSigners > 0 ||
    header.includeCollateralOutput ||
    header.includeTotalCollateral ||
    header.referenceInputs > 0 ||
    header.voters > 0 ||
    header.includeTreasury ||
    header.includeDonation ||
    header.aux?.type === 1;
  if (mode === SIGN_MODE_POOL_REGISTRATION_PAYER) {
    return forbidden || header.certificates !== 1;
  }
  if (mode === SIGN_MODE_POOL_RETIREMENT_PAYER) {
    return forbidden || header.certificates === 0;
  }
  return false;
}

/** `bip44_classifyPath` PATH_ORDINARY_PAYMENT_KEY: 1852'/44' + 1815' + hardened account + chain 0/1. */
function isOrdinaryPaymentKeyPath(path: string): boolean {
  return /^m\/(1852|44)'\/1815'\/\d+'\/[01]\/\d+'?$/.test(path);
}

/**
 * v7 INIT is P1 0x01. v8 INIT is P1 0x10. A host that only speaks 7.2.1,
 * including Minswap, sends 0x01 even when the catalog default is 8.x.
 */
function signingV7(apdu: Apdu, session: CardanoSession): boolean {
  if (apdu.p1 === V7_INIT) return true;
  const tx = session.cardanoTx;
  if (tx?.protocol === 'v7' && tx.v7Open) return true;
  if (tx?.protocol === 'v7' && tx.hash && apdu.p1 === V7_WITNESS) return true;
  return cardanoWireProtocol() === 'v7';
}

function openTx(session: CardanoSession, protocol: 'v7' | 'v8', reset: boolean): CardanoTxWire {
  if (reset || !session.cardanoTx || session.cardanoTx.protocol !== protocol) {
    session.cardanoTx = { protocol, body: new Uint8Array() };
  }
  return session.cardanoTx;
}

function remember(tx: CardanoTxWire, data: Uint8Array): void {
  if (data.length > 0) {
    tx.body = concatBytes(tx.body, data);
    tx.hash = undefined;
  }
}

async function signTransaction(
  apdu: Apdu,
  ctx: FamilyContext,
  session: CardanoSession,
): Promise<Uint8Array> {
  return signingV7(apdu, session)
    ? signTransactionV7(apdu, ctx, session)
    : signTransactionV8(apdu, ctx, session);
}

async function signTransactionV8(
  apdu: Apdu,
  ctx: FamilyContext,
  session: CardanoSession,
): Promise<Uint8Array> {
  if (apdu.p1 === V8_INIT) {
    const header = parseCardanoTxInit(apdu.data);
    if (header) {
      if (!isValidTxSigningMode(header.signingMode)) {
        session.cardanoTx = undefined;
        return encodeResponse(new Uint8Array(), SW_INVALID_TX_SIGNING_MODE);
      }
      let signingMode = header.signingMode;
      if (signingMode === SIGN_MODE_AUTO) {
        if (!hasPlutusIndicator(header)) {
          session.cardanoTx = undefined;
          return encodeResponse(new Uint8Array(), SW_AMBIGUOUS_TX_SIGNING_MODE);
        }
        signingMode = SIGN_MODE_PLUTUS;
      }
      if (
        (signingMode === SIGN_MODE_POOL_REGISTRATION_PAYER ||
          signingMode === SIGN_MODE_POOL_RETIREMENT_PAYER) &&
        payerInitDenied(header, signingMode)
      ) {
        session.cardanoTx = undefined;
        return encodeResponse(new Uint8Array(), SW_SECURITY_CONDITION);
      }
      session.cardanoTx = { protocol: 'v8', body: new Uint8Array(), init: apdu.data, signingMode };
      return emptyOk();
    }
    session.cardanoTx = { protocol: 'v8', body: new Uint8Array(), init: apdu.data };
    return emptyOk();
  }
  if (apdu.p1 === V8_CHUNK) {
    remember(openTx(session, 'v8', false), apdu.data);
    return emptyOk();
  }
  if (apdu.p1 === V8_CONFIRM) {
    const tx = openTx(session, 'v8', false);
    remember(tx, apdu.data);
    if (!tx.init || tx.body.length === 0) {
      return encodeResponse(new Uint8Array(), SW_WRONG_LENGTH);
    }
    const hash = await cardanoCanonicalTxHash(tx.init, tx.body, ctx, tx.auxHash);
    if (!hash) {
      return encodeResponse(new Uint8Array(), SW_TX_BODY);
    }
    const ok = await confirmTx(ctx, tx.body);
    if (!ok) {
      return encodeResponse(new Uint8Array(), SW_DENY);
    }
    tx.hash = hash;
    return encodeResponse(hash, SW_OK);
  }
  if (apdu.p1 === V8_WITNESS) {
    return signWitness(apdu, ctx, session, 'v8');
  }
  if (apdu.p1 === V8_AUX) {
    return signTxAuxV8(apdu, ctx, session);
  }
  return encodeResponse(new Uint8Array(), SW_WRONG_P1P2);
}

async function signTxAuxV8(
  apdu: Apdu,
  ctx: FamilyContext,
  session: CardanoSession,
): Promise<Uint8Array> {
  const tx = session.cardanoTx;
  if (!tx || tx.protocol !== 'v8' || !tx.init || tx.hash || tx.body.length > 0) {
    return encodeResponse(new Uint8Array(), SW_NOT_ALLOWED);
  }
  const header = parseCardanoTxInit(tx.init);
  if (!header || header.aux?.type !== 1) {
    return encodeResponse(new Uint8Array(), SW_NOT_ALLOWED);
  }
  if (tx.auxHash) {
    return encodeResponse(new Uint8Array(), SW_NOT_ALLOWED);
  }
  if (apdu.p2 === V8_AUX_INIT) {
    if (tx.cip36) {
      return encodeResponse(new Uint8Array(), SW_NOT_ALLOWED);
    }
    const parsed = await parseV8Cip36Init(apdu.data, ctx);
    if (!parsed) {
      return encodeResponse(new Uint8Array(), SW_CVOTE_AUX_PARSE);
    }
    tx.cip36 = parsed;
    if (parsed.remaining > 0) {
      return emptyOk();
    }
    return finishCip36(ctx, tx);
  }
  if (apdu.p2 === V8_AUX_DELEGATION) {
    const open = tx.cip36;
    if (!open || open.remaining < 1) {
      return encodeResponse(new Uint8Array(), SW_NOT_ALLOWED);
    }
    const delegation = await parseV8Cip36Delegation(apdu.data, ctx);
    if (!delegation) {
      return encodeResponse(new Uint8Array(), SW_CVOTE_AUX_PARSE);
    }
    open.delegations.push(delegation);
    open.remaining -= 1;
    if (open.remaining > 0) {
      return emptyOk();
    }
    return finishCip36(ctx, tx);
  }
  return encodeResponse(new Uint8Array(), SW_WRONG_P1P2);
}

async function finishCip36(ctx: FamilyContext, tx: CardanoTxWire): Promise<Uint8Array> {
  const open = tx.cip36;
  if (!open) {
    return encodeResponse(new Uint8Array(), SW_CVOTE_AUX_PARSE);
  }
  const ok = await confirm(ctx, {
    kind: 'sign',
    title: 'Sign Cardano CIP-36',
    path: open.stakingPath,
    message: `Sign Cardano CIP-36 registration\n${open.stakingPath}`,
    rawPayload: open.payment,
  });
  if (!ok) {
    tx.cip36 = undefined;
    return encodeResponse(new Uint8Array(), SW_DENY);
  }
  const result = await finalizeCip36(open, ctx);
  tx.cip36 = undefined;
  if (!result) {
    return encodeResponse(new Uint8Array(), SW_CVOTE_AUX_PARSE);
  }
  tx.auxHash = result.hash;
  return encodeResponse(concatBytes(result.hash, result.signature), SW_OK);
}

async function signTransactionV7(
  apdu: Apdu,
  ctx: FamilyContext,
  session: CardanoSession,
): Promise<Uint8Array> {
  if (apdu.p1 === V7_INIT) {
    const tx: CardanoTxWire = { protocol: 'v7', body: new Uint8Array(), v7Open: true };
    const machine = new CardanoV7Tx(catalogVersion('cardano', '7.2.1'));
    await machine.stage(apdu.p1, apdu.p2, apdu.data, ctx);
    session.cardanoTx = tx;
    v7Machines.set(tx, machine);
    return emptyOk();
  }
  if (!V7_EMPTY_P1.has(apdu.p1) && apdu.p1 !== V7_CONFIRM && apdu.p1 !== V7_WITNESS) {
    return encodeResponse(new Uint8Array(), SW_WRONG_P1P2);
  }
  const tx = session.cardanoTx;
  const machine = tx ? v7Machines.get(tx) : undefined;
  if (!tx || tx.protocol !== 'v7' || !machine) {
    return encodeResponse(new Uint8Array(), SW_WRONG_P1P2);
  }
  if (apdu.p1 === V7_CONFIRM) {
    tx.v7Open = false;
    const built = machine.body();
    if (!built) return encodeResponse(new Uint8Array(), SW_TX_BODY);
    const ok = await confirmTx(ctx, built);
    if (!ok) return encodeResponse(new Uint8Array(), SW_DENY);
    tx.hash = blake2b(built, { dkLen: 32 });
    return encodeResponse(tx.hash, SW_OK);
  }
  if (apdu.p1 === V7_WITNESS) {
    return signWitness(apdu, ctx, session, 'v7');
  }
  if (apdu.p1 === P1_AUX_STAGE && apdu.p2 === V7_AUX_CONFIRM_P2) {
    await machine.stage(apdu.p1, apdu.p2, apdu.data, ctx);
    const pending = machine.cip36Pending();
    if (!pending) return encodeResponse(new Uint8Array(), SW_TX_BODY);
    const ok = await confirm(ctx, {
      kind: 'sign',
      title: 'Sign Cardano CIP-36',
      path: pending.stakingPath,
      message: `Sign Cardano CIP-36 registration\n${pending.stakingPath}`,
      rawPayload: pending.payment,
    });
    if (!ok) return encodeResponse(new Uint8Array(), SW_DENY);
    const result = await machine.finalizeCip36(ctx);
    if (!result) return encodeResponse(new Uint8Array(), SW_TX_BODY);
    return encodeResponse(concatBytes(result.hash, result.signature), SW_OK);
  }
  await machine.stage(apdu.p1, apdu.p2, apdu.data, ctx);
  return emptyOk();
}

const P1_AUX_STAGE = 0x08;

async function confirmTx(ctx: FamilyContext, body: Uint8Array): Promise<boolean> {
  return confirm(ctx, {
    kind: 'sign',
    title: 'Sign Cardano',
    path: 'cardano-tx',
    message: 'Sign Cardano transaction',
    rawPayload: body,
  });
}

/**
 * LedgerHQ/app-cardano `doc/apdu_reference.md` §8.1 and `src/handler/sign_opcert.c`.
 * APDU order is KES ‖ KES period ‖ issue counter ‖ path. The signed body is
 * KES ‖ issue counter ‖ KES period. `signRawMessageWithPath` signs those bytes.
 * `MAX_OPCERT_LENGTH` is 32 + 8 + 8 + sizeof(bip44_path_t). That struct is 24 bytes.
 */
const MAX_OPCERT_LENGTH = 72;
const SW_OPCERT_KES = 0x6b10;
const SW_OPCERT_PERIOD = 0x6b11;
const SW_OPCERT_COUNTER = 0x6b12;
const SW_OPCERT_PATH = 0x6b13;
const SW_OPCERT_LENGTH = 0x6b14;
/** `bip44_isPoolColdKeyPath`: m/1853'/1815'/0'/index' and the index is hardened. */
const POOL_COLD_KEY_PATH = /^m\/1853'\/1815'\/0'\/\d+'$/;

async function signOpCert(apdu: Apdu, ctx: FamilyContext): Promise<Uint8Array> {
  if (apdu.p1 !== 0x00 || apdu.p2 !== 0x00) {
    return encodeResponse(new Uint8Array(), SW_WRONG_P1P2);
  }
  const data = apdu.data;
  if (data.length > MAX_OPCERT_LENGTH) {
    return encodeResponse(new Uint8Array(), SW_OPCERT_LENGTH);
  }
  if (data.length < 32) {
    return encodeResponse(new Uint8Array(), SW_OPCERT_KES);
  }
  if (data.length < 40) {
    return encodeResponse(new Uint8Array(), SW_OPCERT_PERIOD);
  }
  if (data.length < 48) {
    return encodeResponse(new Uint8Array(), SW_OPCERT_COUNTER);
  }
  let parsed: { path: string; rest: Uint8Array };
  try {
    parsed = parseBip32Path(data.subarray(48));
  } catch {
    return encodeResponse(new Uint8Array(), SW_OPCERT_PATH);
  }
  if (parsed.rest.length !== 0) {
    return encodeResponse(new Uint8Array(), SW_OPCERT_LENGTH);
  }
  if (!POOL_COLD_KEY_PATH.test(parsed.path)) {
    return encodeResponse(new Uint8Array(), SW_SECURITY_CONDITION);
  }
  const path = ctx.confirmation.resolvePath?.(parsed.path, ['ada']) ?? parsed.path;
  const signedBody = concatBytes(
    data.subarray(0, 32),
    data.subarray(40, 48),
    data.subarray(32, 40),
  );
  const ok = await confirm(ctx, {
    kind: 'sign',
    title: 'Sign Cardano op cert',
    path,
    message: `Sign Cardano operational certificate\n${path}`,
    rawPayload: signedBody,
  });
  if (!ok) {
    return encodeResponse(new Uint8Array(), SW_DENY);
  }
  const node = await icarusAt(ctx, path);
  return encodeResponse(signIcarus(node, signedBody), SW_OK);
}

/**
 * LedgerHQ/app-cardano §9.1, `src/handler/sign_cvote.c`, and
 * `src/cvote/vote_cast_hash_builder.c`. The hash is blake2b-256 of the raw
 * votecast bytes. The 4-byte length prefix is not hashed.
 */
const CVOTE_CHUNK = 250;
const SW_WRONG_DATA = 0x6a87;
const SW_NOT_ALLOWED = 0x6980;
const SW_CVOTE_PLAN = 0x6b51;
const SW_CVOTE_INDEX = 0x6b52;
const SW_CVOTE_TAG = 0x6b53;
const SW_CVOTE_LENGTH = 0x6b54;
const SW_BIP44_PATH = 0x6b05;
/** `bip44_isCVoteKeyPath`: m/1694'/1815'/account'/0/address, address not hardened. */
const CVOTE_WITNESS_PATH = /^m\/1694'\/1815'\/\d+'\/0\/\d+$/;

function cvoteFail(session: CardanoSession, sw: number): Uint8Array {
  session.cardanoCvote = undefined;
  return encodeResponse(new Uint8Array(), sw);
}

async function signCvote(
  apdu: Apdu,
  ctx: FamilyContext,
  session: CardanoSession,
): Promise<Uint8Array> {
  const p1 = apdu.p1;
  if (apdu.p2 !== 0x00 || (p1 !== 0x50 && p1 !== 0x51 && p1 !== 0x52)) {
    return cvoteFail(session, SW_WRONG_P1P2);
  }
  if (p1 === 0x50) {
    return cvoteInit(apdu, session);
  }
  if (p1 === 0x51) {
    return cvoteChunk(apdu, session);
  }
  return cvoteConfirm(apdu, ctx, session);
}

function cvoteInit(apdu: Apdu, session: CardanoSession): Uint8Array {
  if (session.cardanoCvote) {
    return cvoteFail(session, SW_NOT_ALLOWED);
  }
  if (apdu.data.length < 4) {
    return encodeResponse(new Uint8Array(), SW_CVOTE_LENGTH);
  }
  const total = readU32BE(apdu.data, 0);
  if (total === 0) {
    return encodeResponse(new Uint8Array(), SW_WRONG_DATA);
  }
  const chunk = apdu.data.subarray(4);
  if (chunk.length > total || chunk.length !== Math.min(total, CVOTE_CHUNK)) {
    return encodeResponse(new Uint8Array(), SW_WRONG_DATA);
  }
  if (chunk.length < 32) {
    return encodeResponse(new Uint8Array(), SW_CVOTE_PLAN);
  }
  if (chunk.length < 33) {
    return encodeResponse(new Uint8Array(), SW_CVOTE_INDEX);
  }
  if (chunk.length < 34) {
    return encodeResponse(new Uint8Array(), SW_CVOTE_TAG);
  }
  const remaining = total - chunk.length;
  session.cardanoCvote = {
    state: remaining === 0 ? 'confirm' : 'chunk',
    remaining,
    body: chunk.slice(),
  };
  if (cardanoAppAtLeast(CARDANO_APP_8_1_0)) {
    const tag = chunk[33] ?? 0;
    if (tag !== 1 && tag !== 2) {
      return cvoteFail(session, SW_CVOTE_TAG);
    }
    const parser = createVoteCastParser();
    if (!feedVoteCast(parser, chunk) || (remaining === 0 && !voteCastParserDone(parser))) {
      return cvoteFail(session, SW_CVOTE_LENGTH);
    }
    cvoteParsers.set(session.cardanoCvote, parser);
  }
  return emptyOk();
}

function cvoteChunk(apdu: Apdu, session: CardanoSession): Uint8Array {
  const vote = session.cardanoCvote;
  if (!vote || vote.state !== 'chunk') {
    return cvoteFail(session, SW_NOT_ALLOWED);
  }
  const expected = Math.min(vote.remaining, CVOTE_CHUNK);
  if (apdu.data.length !== expected) {
    return cvoteFail(session, SW_WRONG_DATA);
  }
  const remaining = vote.remaining - apdu.data.length;
  vote.body = concatBytes(vote.body, apdu.data);
  vote.remaining = remaining;
  vote.state = remaining === 0 ? 'confirm' : 'chunk';
  if (cardanoAppAtLeast(CARDANO_APP_8_1_0)) {
    const parser = cvoteParsers.get(vote);
    if (!parser || !feedVoteCast(parser, apdu.data) || (remaining === 0 && !voteCastParserDone(parser))) {
      return cvoteFail(session, SW_CVOTE_LENGTH);
    }
  }
  return emptyOk();
}

async function cvoteConfirm(
  apdu: Apdu,
  ctx: FamilyContext,
  session: CardanoSession,
): Promise<Uint8Array> {
  const vote = session.cardanoCvote;
  if (!vote || vote.state !== 'confirm') {
    return cvoteFail(session, SW_NOT_ALLOWED);
  }
  let parsed: { path: string; rest: Uint8Array };
  if (apdu.data.length < 1 || apdu.data[0] === 0 || apdu.data[0] > 5) {
    return cvoteFail(session, SW_BIP44_PATH);
  }
  try {
    parsed = parseBip32Path(apdu.data);
  } catch {
    return cvoteFail(session, SW_BIP44_PATH);
  }
  if (parsed.rest.length !== 0) {
    return cvoteFail(session, SW_WRONG_DATA);
  }
  if (!CVOTE_WITNESS_PATH.test(parsed.path)) {
    return cvoteFail(session, SW_SECURITY_CONDITION);
  }
  const path = ctx.confirmation.resolvePath?.(parsed.path, ['ada']) ?? parsed.path;
  const ok = await confirm(ctx, {
    kind: 'sign',
    title: 'Sign Cardano vote',
    path,
    message: `Sign Cardano CIP-36 vote\n${path}`,
    rawPayload: vote.body,
  });
  if (!ok) {
    return cvoteFail(session, SW_DENY);
  }
  const hash = blake2b(vote.body, { dkLen: 32 });
  const node = await icarusAt(ctx, path);
  session.cardanoCvote = undefined;
  return encodeResponse(concatBytes(hash, signIcarus(node, hash)), SW_OK);
}

async function signWitness(
  apdu: Apdu,
  ctx: FamilyContext,
  session: CardanoSession,
  protocol: 'v7' | 'v8',
): Promise<Uint8Array> {
  const tx = session.cardanoTx;
  if (!tx || tx.protocol !== protocol || !tx.hash) {
    return encodeResponse(new Uint8Array(), SW_WRONG_P1P2);
  }
  let path: string;
  try {
    path = parseBip32Path(apdu.data).path;
  } catch {
    return encodeResponse(new Uint8Array(), SW_WRONG_LENGTH);
  }
  path = ctx.confirmation.resolvePath?.(path, ['ada']) ?? path;
  if (
    (tx.signingMode === SIGN_MODE_POOL_REGISTRATION_PAYER ||
      tx.signingMode === SIGN_MODE_POOL_RETIREMENT_PAYER) &&
    !isOrdinaryPaymentKeyPath(path)
  ) {
    return encodeResponse(new Uint8Array(), SW_SECURITY_CONDITION);
  }
  const ok = await confirm(ctx, {
    kind: 'sign',
    title: 'Sign Cardano witness',
    path,
    message: `Sign Cardano witness\n${path}`,
    rawPayload: tx.hash,
  });
  if (!ok) {
    return encodeResponse(new Uint8Array(), SW_DENY);
  }
  const node = await icarusAt(ctx, path);
  return encodeResponse(signIcarus(node, tx.hash), SW_OK);
}

async function exportExtPubkey(apdu: Apdu, ctx: FamilyContext): Promise<Uint8Array> {
  const path = parsePath(apdu, ctx);
  const ok = await confirm(ctx, {
    kind: 'address',
    title: 'Export Cardano key',
    path,
    message: `Export Cardano extended public key (CIP-3 Icarus)\n${path}`,
    rawPayload: apdu.data,
  });
  if (!ok) {
    return encodeResponse(new Uint8Array(), SW_DENY);
  }
  const node = await icarusAt(ctx, path);
  return encodeResponse(concatBytes(node.publicKey, node.chainCode), SW_OK);
}

function parsePath(apdu: Apdu, ctx: FamilyContext): string {
  const path = parseBip32PathSafe(apdu.data).path;
  return ctx.confirmation.resolvePath?.(path, ['ada']) ?? path;
}

function parseBip32PathSafe(data: Uint8Array): { path: string; rest: Uint8Array } {
  try {
    return parseBip32Path(data);
  } catch {
    return { path: "m/1852'/1815'/0'/0/0", rest: data };
  }
}

async function icarusAt(ctx: FamilyContext, path: string) {
  const root = await icarusRootFor(ctx.confirmation, ctx.slotId, ctx.entropy, ctx.backup ?? 'bip39');
  if (root) {
    return deriveIcarusFromRoot(root, path);
  }
  return deriveIcarus(ctx.entropy, path, undefined, ctx.backup);
}

async function confirm(
  ctx: FamilyContext,
  request: Omit<SigningRequest, 'brand'>,
): Promise<boolean> {
  return ctx.confirmation.confirm({ brand: 'ledger', ...request });
}
