import { ALL_MODELS, type DeviceModel } from '@cws/contracts';

export {
  entropyByteLength,
  entropyFromMnemonic,
  generateEntropy,
  isBip39WordCount,
  isValidBip39Mnemonic,
  mnemonicFromEntropy,
  normalizeWords,
  wordCountFromEntropy,
  wordCountOf,
  type Bip39WordCount,
  type WordCount,
} from './entropy';

export {
  analyzeSlip39Recovery,
  combineSlip39,
  decodeSlip39ShareHeader,
  generateSlip39,
  isSlip39Mnemonic,
  type Slip39Backup,
  type Slip39GroupProgress,
  type Slip39RecoveryMatrix,
  type Slip39Scheme,
  type Slip39ShareHeader,
} from './slip39';
export { SLIP39_WORDLIST, isSlip39Word, type Slip39Word } from './slip39Wordlist';

export {
  entropyToBip32SeedZeroized,
  masterFingerprintHex,
  passphraseBytes,
  seedFingerprint,
  toBip32Seed,
  wipeBytes,
} from './seed';

export {
  BIP39_WORDLISTS,
  BIP39_WORDLIST_IDS,
  computeBip39ChecksumCandidates,
  detectBip39Wordlist,
  encodePunchPlateIndices,
  expandFourLetterToken,
  getBip39Wordlist,
  mnemonicFromEntropyLocalized,
  normalizeUnicodeMnemonicTokens,
  parseLocalizedBip39Mnemonic,
  parsePunchPlateIndices,
  type Bip39WordlistId,
  type Bip39WordlistMeta,
} from './wordlists';

export {
  HmacDrbgSha512,
  MultiSourceEntropySession,
  assessManualEntropyQuality,
  computeEntropyCommitment,
  runEntropyHealthChecks,
  verifyEntropyCommitment,
  type EntropyFinalizeResult,
  type EntropyHealthReport,
  type EntropySourceId,
  type ManualQualityAssessment,
} from './entropyEngine';

export {
  deriveBip85Bip39,
  deriveBip85Hex,
  deriveBip85RawEntropy,
  type Bip85Bip39Result,
} from './bip85';

export {
  DEV_TEST_VECTORS,
  decodeCompactSeedQr,
  decodeSeedQr,
  encodeSeedQr,
  inspectExtendedPrivateKey,
  parseProtocolRawInput,
  type DevTestVector,
  type ParsedProtocolSecret,
  type XprvInspection,
} from './proFormats';

export {
  base64ToBytes,
  bytesToBase64,
  constantTimeEqual,
  deriveVaultPinKey,
  detectEnvelopeVersion,
  exportEncryptedVaultBundle,
  importEncryptedVaultBundle,
  isCurrentEnvelope,
  isSealedEnvelope,
  openSlotSecret,
  sealAndVerifySlotSecret,
  sealSlotSecret,
  type EncryptedVaultBundle,
  type PortableVaultEntry,
  type VaultEnvelopeVersion,
  type VaultSecretPurpose,
} from './vaultCrypto';

export {
  inspectAddresses,
  inspectAddressesChunked,
  FAST_INSPECT_IDS,
  SLOW_INSPECT_IDS,
  PREVIEW_INSPECT_IDS,
  INSPECT_CHUNK_SIZE,
  type InspectRow,
} from './derive';
export { isKnownUnsafeMnemonic, KNOWN_UNSAFE_MNEMONICS } from './knownMnemonics';
export { mixExtraEntropy } from './mixEntropy';
export {
  bytesToEntropyHex,
  entropyBitsForWordCount,
  minCoinFlips,
  minCustomEntropyEvents,
  minDiceRolls,
  minHexChars,
  normalizeCardDraws,
  parseCustomEntropy,
  type CustomEntropyKind,
} from './customEntropy';
export {
  applicationsCatalogUrl,
  deviceVersionUrl,
  fetchManagerCatalog,
  managerCatalogUrl,
  parseDeviceVersionId,
  parseManagerApps,
} from './ledgerManager';
export { scanApplicationVersions } from './ledgerCatalogScan';

export {
  createHandler,
  createLedgerHandler,
  isSimulatable,
  splitNotify,
  DEFAULT_MTU,
  type CreateHandlerOptions,
} from './handler';
export {
  createUsbDeviceSession,
  type UsbDeviceSession,
} from './usbDevice';
export {
  QrAirgapSession,
  btcMessageToSigningRequest,
  cosmosSignToSigningRequest,
  ethSignToSigningRequest,
  exportQrAccountWithPolicy,
  needsConfirmForQrExport,
  psbtToSigningRequest,
  qrSeedExportRequest,
  solSignToSigningRequest,
  type QrScanStatus,
} from './qr';

export function getModel(id: string): DeviceModel | undefined {
  return ALL_MODELS.find((model) => model.id === id);
}

export function listModels(): DeviceModel[] {
  return ALL_MODELS;
}
