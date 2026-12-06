import type { Brand } from '@cws/contracts';
import {
  BleReassembler,
  DEFAULT_MTU as LEDGER_MTU,
  framePayload,
  splitFramedPackets,
  TAG_APDU,
} from '@cws/protocol-ledger';
import {
  DEFAULT_MTU as ONEKEY_MTU,
  FailureType as OneKeyFailureType,
  MessageType as OneKeyMessageType,
  V1Reassembler,
  V2FrameAssembler,
  V2MessageType,
  decodeFailure as decodeOneKeyFailure,
  decodeFrame as decodeV2Frame,
  encodeAck as encodeV2Ack,
  encodeProtobufFrame,
  frameV1,
  isAckFrame as isV2AckFrame,
  splitOneKeyV1,
} from '@cws/protocol-onekey';
import {
  FailureType as TrezorFailureType,
  MessageType as TrezorMessageType,
  decodeFailure as decodeTrezorFailure,
} from '@cws/protocol-trezor';
import {
  LAB_ACTIONS,
  listLabCatalog,
  type LabAction,
  type LabCatalogSection,
  type LabDraft,
} from './catalog/cases';
import { assertOk, bytesToHex, encodeApdu, hexToBytes, responseBody, statusWord } from './catalog/apdu';
import { NEAR_FAUCET } from './catalog/rpc';
import type { LabHostLike } from './catalog/types';
import type { TrezorAppLike } from './adapters/trezor';
import { formatStatusWord } from './decoder';
import type { LogFn } from './log';
import { PacketQueue } from './packets';
import type { AdapterHandle, BlePort, ExclusiveLock, NotifyRouter } from './ports';

const SIGN_TIMEOUT_MS = 180_000;
const MAX_INTERACTIVE_PROMPTS = 8;
const PASSPHRASE_REQUEST_TYPE = 41;
const PASSPHRASE_ACK_TYPE = 42;
const EMPTY_PASSPHRASE_ACK = Uint8Array.of(0x0a, 0x00);

export type LabCatalog = {
  ready: boolean;
  brand: Brand;
  connectedBrand: Brand | null;
  sections: LabCatalogSection[];
  nearFaucet: string;
};

const BRANDS: Brand[] = ['ledger', 'onekey', 'trezor'];

export function parseLabBrand(value: string | null | undefined): Brand | undefined {
  return BRANDS.find((brand) => brand === value);
}

export type LabDraftInput = {
  path?: string;
  utf8?: string;
  hex?: string;
};

export type LabHandle = {
  run(actionId: string, draft?: LabDraftInput): Promise<string>;
  runRawApdu(hexInput: string): Promise<string>;
  close(): void;
};

export function labCatalogFor(
  brand: Brand | null,
  ready: boolean,
  connectedBrand: Brand | null = brand,
): LabCatalog {
  const selected = brand ?? connectedBrand ?? 'ledger';
  return {
    ready: ready && connectedBrand === selected,
    brand: selected,
    connectedBrand,
    sections: listLabCatalog(selected),
    nearFaucet: NEAR_FAUCET,
  };
}

export function parseRawApduInput(hexInput: string): Uint8Array {
  const cleaned = hexInput
    .replace(/0x/gi, '')
    .replace(/[\s,:-]+/g, '')
    .trim();
  if (!cleaned) {
    throw new Error('APDU hex required (e.g. E0 01 00 00 00)');
  }
  if (cleaned.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(cleaned)) {
    throw new Error('APDU must be valid even-length hexadecimal');
  }
  const bytes = hexToBytes(cleaned);
  if (bytes.length < 4) {
    throw new Error('APDU requires at least 4 bytes: CLA INS P1 P2');
  }
  if (bytes.length === 4) {
    return encodeApdu(bytes[0], bytes[1], bytes[2], bytes[3]);
  }
  const declaredLc = bytes[4];
  const rest = bytes.subarray(5);
  if (declaredLc === rest.length) {
    return bytes;
  }
  const impliedData = bytes.subarray(4);
  if (impliedData.length <= 255) {
    return encodeApdu(bytes[0], bytes[1], bytes[2], bytes[3], impliedData);
  }
  throw new Error(`APDU Lc mismatch: byte[4]=${declaredLc}, trailing=${rest.length}`);
}

export function createLabHandle(opts: {
  brand: Brand;
  protocol?: string | null;
  ble: BlePort;
  router: NotifyRouter;
  exclusive: ExclusiveLock;
  log: LogFn;
  adapter: () => AdapterHandle | undefined;
  thp?: TrezorAppLike;
}): LabHandle {
  let closed = false;
  let lastApp: string | null = null;
  let v2Seq = 1;
  const ledgerMtu = LEDGER_MTU;

  function takeV2Seq(): number {
    const seq = v2Seq;
    v2Seq = seq >= 255 ? 1 : seq + 1;
    return seq;
  }

  const host: LabHostLike = {
    requireLedger() {
      if (opts.brand !== 'ledger') {
        throw new Error('Connect a Ledger model first');
      }
      return {
        send: (cla, ins, p1, p2, data, timeout) => sendLedger(cla, ins, p1, p2, data, timeout),
        sendOk: async (cla, ins, p1, p2, data, note) =>
          assertOk(await sendLedger(cla, ins, p1, p2, data), note),
        openApp: async (name, force = false) => {
          if (!force && lastApp === name) {
            return;
          }
          await assertOk(
            await sendLedger(0xe0, 0xd8, 0x00, 0x00, ascii(name)),
            `OPEN_APP ${name}`,
          );
          lastApp = name;
          opts.adapter()?.setOpenAppName(name);
        },
        quitApp: async () => {
          await assertOk(await sendLedger(0xb0, 0xa7, 0x00, 0x00), 'QUIT_APP');
          lastApp = 'BOLOS';
          opts.adapter()?.setOpenAppName('BOLOS');
        },
      };
    },
    requireOneKey() {
      if (opts.brand !== 'onekey') {
        throw new Error('Connect a OneKey model first');
      }
      return {
        call: (type, payload) => callOneKey(type, payload),
      };
    },
    requireTrezor() {
      if (opts.brand !== 'trezor') {
        throw new Error('Connect a Trezor Safe 7 first');
      }
      return {
        call: (type, payload) => callTrezor(type, payload),
        app: (type, payload) => rawTrezor(type, payload),
      };
    },
  };

  async function withLabExclusive<T>(
    useHijack: boolean,
    task: (queue: PacketQueue) => Promise<T>,
  ): Promise<T> {
    return opts.exclusive.run(async () => {
      const adapter = opts.adapter();
      adapter?.setLabAwaiting(true);
      const queue = new PacketQueue();
      const release = useHijack
        ? opts.router.hijack((packet) => queue.push(packet))
        : () => undefined;
      try {
        return await task(queue);
      } finally {
        release();
        queue.reset();
        adapter?.setLabAwaiting(false);
      }
    });
  }

  async function sendLedgerApduBytes(
    apdu: Uint8Array,
    timeout = SIGN_TIMEOUT_MS,
  ): Promise<Uint8Array> {
    const framed = framePayload(TAG_APDU, apdu, ledgerMtu);
    const packets = splitFramedPackets(framed, ledgerMtu);
    const assembler = new BleReassembler();
    return withLabExclusive(true, async (queue) => {
      for (const packet of packets) {
        opts.log(`ble => ${preview(packet)}`);
        await opts.ble.write(packet);
      }
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        const packet = await queue.next(deadline - Date.now());
        opts.log(`ble <= ${preview(packet)}`);
        const frame = assembler.push(packet);
        if (frame) {
          return frame.payload;
        }
      }
      throw new Error('BLE timeout waiting for notify');
    });
  }

  async function sendLedger(
    cla: number,
    ins: number,
    p1: number,
    p2: number,
    data: Uint8Array = new Uint8Array(),
    timeout = SIGN_TIMEOUT_MS,
  ): Promise<Uint8Array> {
    return sendLedgerApduBytes(encodeApdu(cla, ins, p1, p2, data), timeout);
  }

  async function rpcOneKeyV2(
    type: number,
    payload: Uint8Array,
    timeout = SIGN_TIMEOUT_MS,
  ): Promise<{ type: number; payload: Uint8Array }> {
    const framed = encodeProtobufFrame(type, payload, 0, 0, takeV2Seq());
    const packets = splitChunks(framed, ONEKEY_MTU);
    const assembler = new V2FrameAssembler();
    return withLabExclusive(true, async (queue) => {
      for (const packet of packets) {
        opts.log(`ble => ${preview(packet)}`);
        await opts.ble.write(packet);
      }
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        const packet = await queue.next(deadline - Date.now());
        opts.log(`ble <= ${preview(packet)}`);
        const frames = assembler.drain(packet);
        for (const frame of frames) {
          if (isV2AckFrame(frame)) {
            continue;
          }
          const decoded = decodeV2Frame(frame);
          const ack = encodeV2Ack(decoded.seq, decoded.packetSrc, decoded.router);
          opts.log(`ble => ${preview(ack)}`);
          await opts.ble.write(ack);
          return { type: decoded.messageTypeId, payload: decoded.pbPayload };
        }
      }
      throw new Error('BLE timeout waiting for notify');
    });
  }

  async function rpcOneKey(
    type: number,
    payload: Uint8Array,
    timeout = SIGN_TIMEOUT_MS,
  ): Promise<{ type: number; payload: Uint8Array }> {
    if (opts.protocol === 'onekey-v2') {
      return rpcOneKeyV2(type, payload, timeout);
    }
    const framed = frameV1(type, payload);
    const assembler = new V1Reassembler();
    return withLabExclusive(true, async (queue) => {
      for (const packet of splitOneKeyV1(framed, ONEKEY_MTU)) {
        opts.log(`ble => ${preview(packet)}`);
        await opts.ble.write(packet);
      }
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        const packet = await queue.next(deadline - Date.now());
        opts.log(`ble <= ${preview(packet)}`);
        const message = assembler.push(packet);
        if (message) {
          return message;
        }
      }
      throw new Error('BLE timeout waiting for notify');
    });
  }

  async function callOneKey(
    type: number,
    payload: Uint8Array,
  ): Promise<{ type: number; payload: Uint8Array }> {
    let reply = await rpcOneKey(type, payload);
    for (let step = 0; step < MAX_INTERACTIVE_PROMPTS; step += 1) {
      if (reply.type === OneKeyMessageType.ButtonRequest) {
        reply = await rpcOneKey(OneKeyMessageType.ButtonAck, new Uint8Array());
        continue;
      }
      if (reply.type === PASSPHRASE_REQUEST_TYPE) {
        reply = await rpcOneKey(PASSPHRASE_ACK_TYPE, EMPTY_PASSPHRASE_ACK);
        continue;
      }
      break;
    }
    if (reply.type === OneKeyMessageType.Failure || reply.type === V2MessageType.Failure) {
      throw oneKeyFailure(reply.payload);
    }
    return reply;
  }

  async function rawTrezor(
    type: number,
    payload: Uint8Array,
  ): Promise<{ type: number; payload: Uint8Array }> {
    const thp = opts.thp;
    if (!thp) {
      throw new Error('THP handshake not ready');
    }
    return withLabExclusive(false, () => thp.app(type, payload));
  }

  async function callTrezor(
    type: number,
    payload: Uint8Array,
  ): Promise<{ type: number; payload: Uint8Array }> {
    const thp = opts.thp;
    if (!thp) {
      throw new Error('THP handshake not ready');
    }
    return withLabExclusive(false, async () => {
      let reply = await thp.app(type, payload);
      for (let step = 0; step < MAX_INTERACTIVE_PROMPTS; step += 1) {
        if (reply.type === TrezorMessageType.ButtonRequest) {
          reply = await thp.app(TrezorMessageType.ButtonAck, new Uint8Array());
          continue;
        }
        if (reply.type === PASSPHRASE_REQUEST_TYPE) {
          reply = await thp.app(PASSPHRASE_ACK_TYPE, EMPTY_PASSPHRASE_ACK);
          continue;
        }
        break;
      }
      if (reply.type === TrezorMessageType.Failure) {
        throw trezorFailure(reply.payload);
      }
      return reply;
    });
  }

  return {
    async run(actionId, draft) {
      if (closed) {
        throw new Error('lab session closed');
      }
      const action = LAB_ACTIONS.find((item) => item.id === actionId && item.brand === opts.brand);
      if (!action) {
        throw new Error(`unknown lab action ${actionId}`);
      }
      return action.run(host, mergeDraft(action, draft));
    },
    async runRawApdu(hexInput) {
      if (closed) {
        throw new Error('lab session closed');
      }
      if (opts.brand !== 'ledger') {
        throw new Error('Raw APDU requires a connected Ledger model');
      }
      const apdu = parseRawApduInput(hexInput);
      const reply = await sendLedgerApduBytes(apdu);
      const sw = statusWord(reply);
      const body = responseBody(reply);
      const lines = [
        `Request: 0x${bytesToHex(apdu)} (${apdu.length}B)`,
        `Status : ${formatStatusWord(sw)}`,
        `Payload: ${body.length > 0 ? `0x${bytesToHex(body)} (${body.length}B)` : '(empty)'}`,
      ];
      const printable = printablePreview(body);
      if (printable) {
        lines.push(`ASCII  : ${printable}`);
      }
      return lines.join('\n');
    },
    close() {
      closed = true;
    },
  };
}

function splitChunks(bytes: Uint8Array, size: number): Uint8Array[] {
  if (bytes.length === 0) {
    return [];
  }
  const chunks: Uint8Array[] = [];
  for (let i = 0; i < bytes.length; i += size) {
    chunks.push(bytes.subarray(i, Math.min(bytes.length, i + size)));
  }
  return chunks;
}

function printablePreview(bytes: Uint8Array): string | null {
  if (bytes.length === 0) {
    return null;
  }
  let printableCount = 0;
  let out = '';
  for (let i = 0; i < Math.min(bytes.length, 96); i += 1) {
    const b = bytes[i];
    if (b >= 0x20 && b <= 0x7e) {
      printableCount += 1;
      out += String.fromCharCode(b);
    } else {
      out += '·';
    }
  }
  return printableCount >= 3 ? out : null;
}

function mergeDraft(action: LabAction, draft?: LabDraftInput): LabDraft {
  return {
    path: draft?.path ?? action.editor?.path ?? '',
    utf8: draft?.utf8 ?? action.editor?.utf8 ?? '',
    hex: draft?.hex ?? action.editor?.hex ?? '',
  };
}

function ascii(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) {
    out[i] = text.charCodeAt(i) & 0xff;
  }
  return out;
}

function preview(bytes: Uint8Array): string {
  const take = Math.min(bytes.length, 16);
  let hex = '';
  for (let i = 0; i < take; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return `${bytes.length}b ${hex}`;
}

function oneKeyFailure(payload: Uint8Array): Error {
  const decoded = decodeOneKeyFailure(payload);
  const label =
    decoded.code === OneKeyFailureType.UnexpectedMessage ? 'Unsupported' : decoded.message;
  return new Error(label || `OneKey failure ${decoded.code}`);
}

function trezorFailure(payload: Uint8Array): Error {
  const decoded = decodeTrezorFailure(payload);
  const label =
    decoded.code === TrezorFailureType.UnexpectedMessage
      ? decoded.message || 'Unsupported'
      : decoded.message;
  return new Error(label || `Trezor failure ${decoded.code}`);
}
