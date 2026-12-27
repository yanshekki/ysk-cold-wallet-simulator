/**
 * LedgerHQ/app-cardano 8.1.0 `src/cvote/vote_cast_parser.c`.
 * 8.0.x does not run this parser (`sign_cvote.c`: "No range restriction on
 * payload_type_tag").
 */

export const VOTECAST_PAYLOAD_PUBLIC = 1;
export const VOTECAST_PAYLOAD_PRIVATE = 2;

const HEADER_SKIP = 33;
const CIPHERTEXT_SIZE = 64;
const PROOF_PER_BIT = 96 + 64 + 96;
const PROOF_SCALAR = 32;
const EXPIRY_SIZE = 8;
const INPUT_VALUE_SIZE = 8;
const INPUT_ACCOUNT_SIZE = 32;

type Stage =
  | 'header'
  | 'payloadType'
  | 'publicChoice'
  | 'privateCiphertextCount'
  | 'privateCiphertexts'
  | 'privateProofBits'
  | 'privateProofBody'
  | 'expiryDate'
  | 'inputCount'
  | 'outputCount'
  | 'inputType'
  | 'inputValue'
  | 'inputAccount'
  | 'done';

export type VoteCastParser = {
  stage: Stage;
  stageRemaining: number;
  payloadType: number;
  publicChoice: number;
  ciphertextCount: number;
  remainingInputCount: number;
  currentInputValue: bigint;
  totalInputValue: bigint;
};

const SKIPPED = new Set<Stage>([
  'header',
  'privateCiphertexts',
  'privateProofBody',
  'expiryDate',
  'inputType',
  'inputAccount',
]);

function enter(parser: VoteCastParser, stage: Stage, size: number): void {
  parser.stage = stage;
  parser.stageRemaining = size;
}

function expectedProofBits(ciphertextCount: number): number {
  let bits = 0;
  while (2 ** bits < ciphertextCount) {
    bits += 1;
  }
  return bits;
}

function enterNextInputOrDone(parser: VoteCastParser): void {
  if (parser.remainingInputCount === 0) {
    enter(parser, 'done', 0);
  } else {
    enter(parser, 'inputType', 1);
  }
}

function consumeByte(parser: VoteCastParser, byte: number): boolean {
  switch (parser.stage) {
    case 'payloadType':
      if (byte !== VOTECAST_PAYLOAD_PUBLIC && byte !== VOTECAST_PAYLOAD_PRIVATE) {
        return false;
      }
      parser.payloadType = byte;
      return true;
    case 'publicChoice':
      parser.publicChoice = byte;
      return true;
    case 'privateCiphertextCount':
      if (byte === 0) {
        return false;
      }
      parser.ciphertextCount = byte;
      return true;
    case 'privateProofBits':
      return byte === expectedProofBits(parser.ciphertextCount);
    case 'inputCount':
      parser.remainingInputCount = byte;
      return true;
    case 'outputCount':
      return byte === 0;
    case 'inputValue':
      parser.currentInputValue = (parser.currentInputValue << 8n) | BigInt(byte);
      return true;
    default:
      return false;
  }
}

function advance(parser: VoteCastParser): boolean {
  switch (parser.stage) {
    case 'header':
      enter(parser, 'payloadType', 1);
      return true;
    case 'payloadType':
      if (parser.payloadType === VOTECAST_PAYLOAD_PUBLIC) {
        enter(parser, 'publicChoice', 1);
      } else {
        enter(parser, 'privateCiphertextCount', 1);
      }
      return true;
    case 'publicChoice':
      enter(parser, 'expiryDate', EXPIRY_SIZE);
      return true;
    case 'privateCiphertextCount':
      enter(parser, 'privateCiphertexts', parser.ciphertextCount * CIPHERTEXT_SIZE);
      return true;
    case 'privateCiphertexts':
      enter(parser, 'privateProofBits', 1);
      return true;
    case 'privateProofBits':
      enter(
        parser,
        'privateProofBody',
        expectedProofBits(parser.ciphertextCount) * PROOF_PER_BIT + PROOF_SCALAR,
      );
      return true;
    case 'privateProofBody':
      enter(parser, 'expiryDate', EXPIRY_SIZE);
      return true;
    case 'expiryDate':
      enter(parser, 'inputCount', 1);
      return true;
    case 'inputCount':
      enter(parser, 'outputCount', 1);
      return true;
    case 'outputCount':
      enterNextInputOrDone(parser);
      return true;
    case 'inputType':
      parser.currentInputValue = 0n;
      enter(parser, 'inputValue', INPUT_VALUE_SIZE);
      return true;
    case 'inputValue':
      if (parser.currentInputValue > 0xffffffffffffffffn - parser.totalInputValue) {
        return false;
      }
      parser.totalInputValue += parser.currentInputValue;
      enter(parser, 'inputAccount', INPUT_ACCOUNT_SIZE);
      return true;
    case 'inputAccount':
      parser.remainingInputCount -= 1;
      enterNextInputOrDone(parser);
      return true;
    default:
      return false;
  }
}

export function createVoteCastParser(): VoteCastParser {
  return {
    stage: 'header',
    stageRemaining: HEADER_SKIP,
    payloadType: 0,
    publicChoice: 0,
    ciphertextCount: 0,
    remainingInputCount: 0,
    currentInputValue: 0n,
    totalInputValue: 0n,
  };
}

export function feedVoteCast(parser: VoteCastParser, data: Uint8Array): boolean {
  let offset = 0;
  while (offset < data.length) {
    if (parser.stage === 'done') {
      return false;
    }
    if (parser.stageRemaining <= 0) {
      return false;
    }
    if (SKIPPED.has(parser.stage)) {
      const skipped = Math.min(data.length - offset, parser.stageRemaining);
      offset += skipped;
      parser.stageRemaining -= skipped;
    } else {
      if (!consumeByte(parser, data[offset] ?? 0)) {
        return false;
      }
      offset += 1;
      parser.stageRemaining -= 1;
    }
    if (parser.stageRemaining === 0 && !advance(parser)) {
      return false;
    }
  }
  return true;
}

export function voteCastParserDone(parser: VoteCastParser): boolean {
  return parser.stage === 'done';
}
