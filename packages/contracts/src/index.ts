import type { SigningRequest } from './signing';
import type { ChainPathId, ChainPathMap } from './derivation';
import type { UsbHidIdentity } from './usb';
import type { LedgerApp } from './ledgerApps';

export type Brand = 'ledger' | 'trezor' | 'onekey';

export interface DeviceModel {
  id: string;
  brand: Brand;
  name: string;
  serviceUUID: string;
  writeCharUUID: string;
  notifyCharUUID: string;
  writeCmdCharUUID?: string;
  protocol: 'ledger-apdu' | 'thp' | 'onekey-v1' | 'onekey-v2';
  usb: UsbHidIdentity;
}

export type BackupKind = 'bip39' | 'slip39' | 'raw-seed';

export type Bip39Language =
  | 'en'
  | 'zh-HK'
  | 'zh-CN'
  | 'ja'
  | 'ko'
  | 'es'
  | 'fr'
  | 'it'
  | 'pt'
  | 'cs';

export type WordCount = 12 | 15 | 18 | 21 | 24 | 20 | 33 | 64;

export interface SeedSlot {
  id: string;
  label: string;
  brand: Brand;
  modelId: string;
  backup?: BackupKind;
  wordCount: WordCount;
  wordlist?: Bip39Language;
  xfp?: string;
  vaultEnvelope?: 1 | 2 | 3;
  shares?: { threshold: number; count: number; groupThreshold?: number; groups?: Array<[number, number]>; extendable?: boolean };
  createdAt: number;
  color?: string;
  paths?: ChainPathMap;
  nearAccountId?: string;
  nearPublicKey?: string;
  nearCreatedAt?: number;
  nearPath?: string;
  unsafeTestVector?: boolean;
  // seed itself is never in this object — only in SecureStore
}

export type {
  PassphraseSource,
  SigningKind,
  SigningRequest,
} from './signing';
export {
  HOLD_CONFIRM_DEFAULT_SECONDS,
  HOLD_CONFIRM_MAX_SECONDS,
  HOLD_CONFIRM_MIN_SECONDS,
  HOLD_CONFIRM_SECONDS,
  clampHoldDuration,
  holdDurationMs,
  holdProgress,
  shouldCommitHold,
  signingHoldLabel,
  signingNeedsPassphrase,
} from './signing';
export { bytesToHex, concatBytes, hexToBytes } from './bytes';
export { hashTypedData, parseEip712, type Eip712TypedData } from './eip712';
export type { EthTxInput, SigningDetail, SigningField, SigningStyle } from './signingPreview';
export {
  BTC_ZERO_HMAC_WARNING,
  describeBtcPsbt,
  sighashLabel,
  describeHostSuppliedDigest,
  describeHostSuppliedHash,
  HOST_SUPPLIED_HASH_WARNING,
  OPAQUE_CALLDATA_NOTE,
  describeEthMessage,
  describeEthTransaction,
  describeEthTypedData,
  describeNearDelegate,
  describeNearMessage,
  describeSigning,
  formatSatsBtc,
  formatWeiAmount,
  formatWeiEth,
  hex0x,
  parseEthTx,
} from './signingPreview';
export type { EvmHostNetwork, EvmNativeGas } from './evmNativeGas';
export {
  EVM_UNKNOWN_GAS_SYMBOL,
  HOST_NETWORK_TICKER_WARNING,
  evmChainId,
  evmSignTitle,
  resolveEvmNativeGas,
} from './evmNativeGas';

export interface ProtocolHandler {
  brand: Brand;
  models: string[];
  handleWrite(data: Uint8Array): Promise<Uint8Array | null>;
  getServiceUUID(): string;
  getCharacteristics(): { write: string; notify: string; writeCmd?: string };
  replaceSeed?(seed: Uint8Array, icarusRoot?: Uint8Array): void;
  setApp?(app: LedgerApp): void;
  requestOpenApp?(app: LedgerApp): Promise<boolean>;
  getApp?(): LedgerApp;
  resetLink?(): void;
  wipe?(): void;
  setFaultCode?(sw: number | null): void;
}

export interface ConfirmationPort {
  confirm(request: SigningRequest): Promise<boolean>;
  getPassphrase(slotId: string): Promise<string | undefined>;
  getSeed?(slotId: string): Promise<Uint8Array | undefined>;
  getIcarusRoot?(slotId: string): Promise<Uint8Array | undefined>;
  onPairingCode?(code: string | null): void;
  resolvePath?(apduPath: string, chains: readonly ChainPathId[]): string;
}

export type {
  LedgerApp,
  LedgerAppFamily,
  LedgerInstalledApp,
  LedgerInstalledAppId,
} from './ledgerApps';
export {
  LEDGER_APPS,
  LEDGER_INSTALLED_APPS,
  catalogVersion,
  fromManagerRow,
  inferLedgerFamily,
  isLedgerEthereumPlugin,
  ledgerAppChip,
  ledgerAppFamily,
  ledgerAppLabel,
  ledgerCatalog,
  ledgerCatalogBase,
  ledgerCatalogModelId,
  ledgerInstalledApp,
  ledgerPickerApps,
  ledgerPickerRank,
  ledgerVersionPicks,
  matchLedgerApp,
  resetLedgerCatalogOverlay,
  resetLedgerVersionPicks,
  setLedgerCatalogOverlay,
  setLedgerVersionPicks,
  slugLedgerApp,
} from './ledgerApps';
export type { StoredLedgerCatalog } from './ledgerAppVersions';
export {
  applyVersionCatalog,
  bundledLedgerVersions,
  isReportableLedgerVersion,
  keepVersionPicks,
  nextVersionPicks,
  parseStoredCatalog,
  parseVersionPicks,
  sameVersionPicks,
  stableVersionList,
  versionsForApp,
} from './ledgerAppVersions';
export type { ChainPathId, ChainPathMap, SessionPathOverlay } from './derivation';
export {
  CHAIN_PATH_IDS,
  CHAIN_PATH_LABELS,
  DEFAULT_CHAIN_PATHS,
  componentsToPath,
  isValidDerivationPath,
  mergeChainPaths,
  applyConfirmationPath,
  overlayDerivationPath,
  pathFor,
  pathToComponents,
} from './derivation';

export type LogChannel = 'ble' | 'apdu' | 'app' | 'sign' | 'pair' | 'near' | 'manager' | 'error';

export interface ApduLogEntry {
  id: string;
  at: number;
  direction: 'in' | 'out';
  hex: string;
  note?: string;
  channel?: LogChannel;
}

export {
  ALL_MODELS,
  LEDGER_MODELS,
  TREZOR_MODELS,
  ONEKEY_MODELS,
  bleAdvertiseName,
  bleGapLocalName,
  bleGapNameMatches,
} from './models';
export {
  CWS_PERIPHERAL_ID,
  LEDGER_BLE_SEGMENT,
  ONEKEY_BLE,
  TREZOR_BLE,
  bleCharacteristicsMatchService,
  foldBlePeripheralIdWrite,
  formatBleIdentityToken,
  ledgerBleUuid,
  ledgerGatt,
  ledgerServicesAreDistinct,
  parseBlePeripheralId,
  peripheralIdFromBytes,
} from './bleIdentity';
export type { UsbHidIdentity } from './usb';
export {
  USB_HID_PREFIX,
  collectPrefixedHid,
  unwrapPrefixedHid,
  wrapPrefixedHid,
} from './usbHid';
export {
  HID_PACKET_SIZE,
  LEDGER_HID_USAGE,
  LEDGER_HID_USAGE_PAGE,
  LEDGER_USB_MODEL,
  LEDGER_USB_VID,
  ONEKEY_USB_VID,
  TREZOR_HID_PID,
  TREZOR_USB_VID,
  USB_HID_REPORT_SIZE,
  VENDOR_HID_USAGE,
  VENDOR_HID_USAGE_PAGE,
  hidDescriptorFor,
  ledgerGenericHidProductId,
  ledgerUsbIdentity,
  onekeyUsbProductId,
  vendorHidDescriptor,
  vendorUsbIdentity,
} from './usb';
export {
  CWS_USB_HEADER_BYTES,
  CWS_USB_MAGIC,
  CWS_USB_MAX_PAYLOAD_BYTES,
  CWS_USB_PORT,
  CWS_USB_VERSION,
  USB_FRAME_APP_STATE,
  USB_FRAME_HELLO,
  USB_FRAME_HID_REPORT,
  USB_FRAME_PING,
  USB_FRAME_PONG,
  UsbTunnelStreamDecoder,
  buildUsbHello,
  decodeUsbAppState,
  decodeUsbHello,
  encodeUsbAppState,
  encodeUsbHello,
  encodeUsbHidReport,
  encodeUsbPing,
  encodeUsbPong,
  encodeUsbTunnelFrame,
  normalizeUsbHidReport64,
  type UsbAppStatePayload,
  type UsbHelloPayload,
  type UsbPhonePlatform,
  type UsbTunnelFrame,
  type UsbTunnelFrameType,
} from './usbTunnel';

export {
  LEDGER_OS,
  ONEKEY_FIRMWARE,
  TREZOR_FIRMWARE,
  formatVersion,
  ledgerOsFor,
  onekeyFirmwareFor,
  type LedgerOsVersion,
  type OneKeyFirmware,
  type VersionTriple,
} from './versions';
