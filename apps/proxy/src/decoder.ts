export type LogChannel = 'BLE' | 'HID' | 'GATT' | 'ERR' | 'APP';

export type DecodedLogMeta = {
  channel: LogChannel;
  decoded: string | null;
};

const LEDGER_APDU_NAMES: Record<string, string> = {
  'b0:01': 'BOLOS · GET_APP_AND_VERSION',
  'b0:a7': 'BOLOS · QUIT_APP',
  'e0:01': 'BOLOS · GET_VERSION',
  'e0:d8': 'BOLOS · OPEN_APP',
  'e0:02': 'APP · GET_ADDRESS / PUBKEY',
  'e0:04': 'EVM · SIGN_TX',
  'e0:05': 'SOL · SIGN_TX',
  'e0:06': 'SOL · SIGN_OFFCHAIN_MSG',
  'e0:08': 'EVM · SIGN_PERSONAL_MSG',
  'e0:0a': 'EVM · PROVIDE_ERC20_INFO',
  'e0:0c': 'EVM · SIGN_EIP712_HASH',
  'e0:10': 'EVM · SET_PLUGIN',
  'e0:12': 'EVM · PROVIDE_NFT_INFO',
  'e1:00': 'BTC · GET_EXTENDED_PUBKEY',
  'e1:02': 'BTC · REGISTER_WALLET',
  'e1:04': 'BTC · SIGN_PSBT',
  'e1:10': 'BTC · SIGN_MESSAGE',
  'd4:10': 'ADA · GET_EXTENDED_PUBKEY',
  'd4:21': 'ADA · SIGN_TX',
  '80:02': 'CHAIN · GET_PUBLIC_KEY',
  '80:04': 'CHAIN · SIGN_TX',
  '90:01': 'DOT · GET_ADDR',
  '90:02': 'DOT · SIGN',
};

const LEDGER_SW_NAMES: Record<number, string> = {
  0x9000: 'OK',
  0x6985: 'User Rejected',
  0x5515: 'Device Locked',
  0x6d00: 'INS Not Supported',
  0x6e00: 'CLA Not Supported',
  0x6a80: 'Invalid Data',
  0x6a82: 'App Not Found',
  0x6b00: 'Invalid P1/P2',
  0x6982: 'Security Not Satisfied',
  0x6700: 'Wrong Length',
  0x6804: 'Execution Error',
};

const PROTOBUF_MSG_NAMES: Record<number, string> = {
  0: 'Initialize',
  1: 'Ping',
  2: 'Success',
  3: 'Failure',
  11: 'GetPublicKey',
  12: 'PublicKey',
  17: 'Features',
  20: 'Cancel',
  26: 'ButtonRequest',
  27: 'ButtonAck',
  29: 'GetAddress',
  30: 'Address',
  38: 'SignMessage',
  40: 'MessageSignature',
  41: 'PassphraseRequest',
  42: 'PassphraseAck',
  55: 'GetFeatures',
  56: 'EthereumGetAddress',
  57: 'EthereumAddress',
  58: 'EthereumSignTx',
  59: 'EthereumTxRequest',
  64: 'EthereumSignMessage',
  66: 'EthereumMessageSignature',
  83: 'EndSession',
  307: 'CardanoGetAddress',
  308: 'CardanoAddress',
  319: 'CardanoSignTxFinished',
  320: 'CardanoSignTxInit',
  400: 'RippleGetAddress',
  402: 'RippleSignTx',
  450: 'EthereumGetPublicKey',
  451: 'EthereumPublicKey',
  452: 'EthereumSignTxEIP1559',
  464: 'EthereumSignTypedData',
  469: 'EthereumTypedDataSignature',
  470: 'EthereumSignTypedHash',
  1000: 'ThpPairingRequest',
  1001: 'ThpPairingRequestApproved',
  1002: 'ThpSelectMethod',
  1008: 'ThpEndRequest',
  10100: 'SolanaGetAddress',
  10101: 'SolanaAddress',
  10102: 'SolanaSignTx',
  10103: 'SolanaSignedTx',
  10501: 'TronGetAddress',
  10503: 'TronSignTx',
  10600: 'AptosGetAddress',
  10602: 'AptosSignTx',
  10701: 'NearGetAddress',
  10703: 'NearSignTx',
  10800: 'CosmosGetAddress',
  60200: 'V2.ProtocolInfoRequest',
  60201: 'V2.ProtocolInfo',
  60206: 'V2.Ping',
  60207: 'V2.Success',
  60208: 'V2.Failure',
  60600: 'V2.DeviceInfoGet',
  60601: 'V2.DeviceInfo',
  60602: 'V2.DeviceStatusGet',
  60603: 'V2.DeviceStatus',
};

function hexBytes(hex: string): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < hex.length; i += 2) {
    const val = Number.parseInt(hex.slice(i, i + 2), 16);
    if (Number.isNaN(val)) {
      break;
    }
    out.push(val);
  }
  return out;
}

function hex2(value: number): string {
  return value.toString(16).padStart(2, '0').toUpperCase();
}

function hex4(value: number): string {
  return value.toString(16).padStart(4, '0').toUpperCase();
}

export function classifyChannel(line: string): LogChannel {
  if (/\b(fail|failed|error|timed out|rejected|denied|dropped|not privileged|aborted)\b/i.test(line)) {
    return 'ERR';
  }
  if (/^hid\b/i.test(line)) {
    return 'HID';
  }
  if (/^(gatt\b|THP\b|features\b)/i.test(line)) {
    return 'GATT';
  }
  if (/^(ble\b|scan|found\b|probe\b|connecting\b|locked\b|skip\b)/i.test(line)) {
    return 'BLE';
  }
  return 'APP';
}

function decodeApduInstruction(cla: number, ins: number, p1?: number, p2?: number): string {
  const key = `${cla.toString(16).padStart(2, '0')}:${ins.toString(16).padStart(2, '0')}`;
  const known = LEDGER_APDU_NAMES[key] ?? `APDU 0x${hex2(cla)} 0x${hex2(ins)}`;
  if (p1 === undefined || p2 === undefined) {
    return known;
  }
  const chunk = p1 === 0x80 ? ' [CONT]' : p1 === 0x00 ? '' : ` [P1=0x${hex2(p1)}]`;
  return `${known}${chunk}`;
}

export function formatStatusWord(sw: number): string {
  const label = LEDGER_SW_NAMES[sw];
  return label ? `SW 0x${hex4(sw)} (${label})` : `SW 0x${hex4(sw)}`;
}

function decodeBlePacket(direction: 'tx' | 'rx', totalLen: number, bytes: number[]): string | null {
  if (bytes.length === 0) {
    return null;
  }
  // OneKey V1 magic: 3F 23 23 [type:2 BE] [len:4 BE]
  if (bytes.length >= 5 && bytes[0] === 0x3f && bytes[1] === 0x23 && bytes[2] === 0x23) {
    const msgType = (bytes[3] << 8) | bytes[4];
    const name = PROTOBUF_MSG_NAMES[msgType] ?? `Msg#${msgType}`;
    return `OneKey V1 ${direction === 'tx' ? '→' : '←'} ${name} (${totalLen}B)`;
  }
  // OneKey V2 SOF: 5A [len:2 LE] [crc] [router] [src|dtype] [seq] [msgId:2 LE]
  if (bytes.length >= 7 && bytes[0] === 0x5a) {
    const dtype = bytes[5] & 0x03;
    const seq = bytes[6];
    if (dtype === 1) {
      return `OneKey V2 ${direction === 'tx' ? '→' : '←'} ACK #${seq}`;
    }
    if (bytes.length >= 9) {
      const msgType = bytes[7] | (bytes[8] << 8);
      const name = PROTOBUF_MSG_NAMES[msgType] ?? `Msg#${msgType}`;
      return `OneKey V2 ${direction === 'tx' ? '→' : '←'} #${seq} ${name}`;
    }
    return `OneKey V2 ${direction === 'tx' ? '→' : '←'} Frame #${seq}`;
  }
  // Ledger BLE Tag 0x08: MTU negotiation
  if (bytes[0] === 0x08) {
    if (direction === 'rx' && bytes.length >= 6) {
      return `Ledger BLE ← MTU Negotiated (${bytes[5]}B)`;
    }
    return `Ledger BLE ${direction === 'tx' ? '→' : '←'} GET_MTU`;
  }
  // Ledger BLE Tag 0x02: Protocol version ping
  if (bytes[0] === 0x02) {
    return `Ledger BLE ${direction === 'tx' ? '→' : '←'} PROTOCOL_PING`;
  }
  // Ledger BLE Tag 0x05: APDU frame
  if (bytes[0] === 0x05 && bytes.length >= 3) {
    const seq = (bytes[1] << 8) | bytes[2];
    if (seq > 0) {
      return `Ledger BLE ${direction === 'tx' ? '→' : '←'} Continuation Seq #${seq}`;
    }
    if (bytes.length >= 5) {
      const payloadLen = (bytes[3] << 8) | bytes[4];
      if (direction === 'tx' && bytes.length >= 9) {
        return `Ledger BLE → ${decodeApduInstruction(bytes[5], bytes[6], bytes[7], bytes[8])} (${payloadLen}B)`;
      }
      if (direction === 'rx' && payloadLen >= 2) {
        const endIdx = 5 + payloadLen;
        if (bytes.length >= endIdx) {
          const sw = (bytes[endIdx - 2] << 8) | bytes[endIdx - 1];
          const dataBytes = payloadLen - 2;
          return `Ledger BLE ← ${formatStatusWord(sw)}${dataBytes > 0 ? ` + ${dataBytes}B data` : ''}`;
        }
        return `Ledger BLE ← Response (${payloadLen}B)`;
      }
    }
  }
  return null;
}

export function decodeLogLine(line: string): DecodedLogMeta {
  const channel = classifyChannel(line);

  // Skip verbose duplicate "ble => sent ..." confirmation lines in semantic summary
  if (/^ble => sent /i.test(line)) {
    return { channel, decoded: null };
  }

  const bleMatch = line.match(/^ble\s*(=>|<=)\s*(\d+)b\s+([0-9a-f]+)/i);
  if (bleMatch) {
    const dir = bleMatch[1] === '=>' ? 'tx' : 'rx';
    const len = Number.parseInt(bleMatch[2], 10);
    const bytes = hexBytes(bleMatch[3]);
    return { channel, decoded: decodeBlePacket(dir, len, bytes) };
  }

  const hidApduMatch = line.match(/^hid\s*<=\s*apdu\s+cla=([0-9a-f]{2})\s+ins=([0-9a-f]{2})/i);
  if (hidApduMatch) {
    const cla = Number.parseInt(hidApduMatch[1], 16);
    const ins = Number.parseInt(hidApduMatch[2], 16);
    return { channel, decoded: `USB HID ← ${decodeApduInstruction(cla, ins)}` };
  }

  const hidFwdMatch = line.match(/^hid\s*=>\s*(?:forwarded|holding)\s+0x([0-9a-f]{4})/i);
  if (hidFwdMatch) {
    const sw = Number.parseInt(hidFwdMatch[1], 16);
    return { channel, decoded: `USB HID → ${formatStatusWord(sw)}` };
  }

  const hidLocalApp = line.match(/^hid\s*=>\s*local GET_APP_AND_VERSION\s+(\S+)/i);
  if (hidLocalApp) {
    return { channel, decoded: `USB HID → Cached App (${hidLocalApp[1]})` };
  }

  if (/^THP cid\s+(\d+)/i.test(line)) {
    return { channel: 'GATT', decoded: `Trezor THP · Channel Allocated` };
  }

  const featMatch = line.match(/^features\s+(.+)$/i);
  if (featMatch) {
    return { channel: 'GATT', decoded: `Device Handshake · ${featMatch[1]}` };
  }

  return { channel, decoded: null };
}
