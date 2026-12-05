import { Ionicons } from '@expo/vector-icons';
import { URDecoder } from '@ngraveio/bc-ur';
import { useRouter } from 'expo-router';
import { useMemo, useRef, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { mergeChainPaths } from '@cws/contracts';
import { decodeCryptoSeedUr } from '@cws/protocol-qr';
import {
  analyzeSlip39Recovery,
  combineSlip39,
  decodeSeedQr,
  entropyFromMnemonic,
  expandFourLetterToken,
  getModel,
  inspectExtendedPrivateKey,
  isKnownUnsafeMnemonic,
  parseLocalizedBip39Mnemonic,
  parseProtocolRawInput,
  parsePunchPlateIndices,
  wordCountFromEntropy,
  wordCountOf,
} from '@cws/sdk';
import {
  Button,
  Screen,
  SegmentedControl,
  colors,
  fonts,
  hairline,
  radius,
  secretInputProps,
  space,
} from '@cws/ui';
import { useT } from '../../src/i18n';
import { clearClipboard, readClipboard } from '../../src/lab/copy';
import { shouldClearConsumedClipboard } from '../../src/lab/importPaste';
import { reauthBeforeReveal } from '../../src/passkeys/secretReauth';
import { QrScanner } from '../../src/qr/QrScanner';
import { newSlotId } from '../../src/seeds/generate';
import {
  analyzeImport,
  applyLastSuggestion,
  replaceToken,
  splitShares,
  type ImportShareView,
} from '../../src/seeds/importParse';
import { useSecretScreenshotWarning } from '../../src/seeds/secretScreenshot';
import { saveSlot } from '../../src/seeds/vault';
import { useAppState } from '../../src/state/AppState';
import { isWalletPrepTimeout, yieldOverlayPaint } from '../../src/state/walletPrep';

type ImportTab = 'bip39' | 'slip39' | 'optical' | 'raw';
type RawSubMode = 'raw-seed' | 'plate' | 'xprv';

export default function ImportSeedScreen() {
  const t = useT();
  const router = useRouter();
  const { model, settings, selectSeed, runWithLoading } = useAppState();

  const [tab, setTab] = useState<ImportTab>('bip39');
  const [rawMode, setRawMode] = useState<RawSubMode>('raw-seed');
  const [label, setLabel] = useState('');
  const [draft, setDraft] = useState('');
  const [extraShares, setExtraShares] = useState<string[]>([]);
  const [slipPass, setSlipPass] = useState('');
  const [opticalInput, setOpticalInput] = useState('');
  const [scanOpen, setScanOpen] = useState(false);
  const urDecoderRef = useRef<URDecoder | null>(null);
  const [rawInput, setRawInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [known, setKnown] = useState(false);
  const [consumedClipboard, setConsumedClipboard] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useSecretScreenshotWarning();

  const analysis = useMemo(() => analyzeImport([draft, ...extraShares]), [draft, extraShares]);
  const localizedBip39 = useMemo(() => {
    if (!draft.trim()) {
      return null;
    }
    try {
      return parseLocalizedBip39Mnemonic(draft);
    } catch {
      return null;
    }
  }, [draft]);
  const slipMatrix = useMemo(
    () => analyzeSlip39Recovery([draft, ...extraShares].filter((s) => s.trim().length > 0)),
    [draft, extraShares],
  );
  const xprvInfo = useMemo(() => {
    if (tab !== 'raw' || rawMode !== 'xprv' || !rawInput.trim()) {
      return null;
    }
    try {
      return inspectExtendedPrivateKey(rawInput.trim());
    } catch {
      return null;
    }
  }, [rawInput, rawMode, tab]);

  const slipMode = tab === 'slip39' || analysis.scheme === 'slip39';

  const applyParts = (parts: string[]) => {
    setKnown(false);
    setError(null);
    setDraft(parts[0] ?? '');
    setExtraShares(parts.slice(1));
    if (parts.length > 1) {
      setTab('slip39');
    }
  };

  const onDraftChange = (value: string) => {
    setKnown(false);
    if (/\n\s*\n/.test(value) || /share\s*\d+/i.test(value)) {
      const parts = splitShares(value);
      if (parts.length > 1) {
        applyParts([...parts, ...extraShares]);
        return;
      }
    }
    setDraft(value);
  };

  const onExpandFourChar = () => {
    const tokens = draft.trim().split(/\s+/).filter(Boolean);
    const expanded = tokens.map((tok) => expandFourLetterToken(tok, 'en') ?? tok);
    setDraft(expanded.join(' '));
  };

  const readConfirmedPaste = async () => {
    try {
      const text = await readClipboard();
      if (!text.trim()) {
        setError(t('import.paste'));
        return;
      }
      setConsumedClipboard(text);
      if (tab === 'optical') {
        setOpticalInput(text.trim());
        return;
      }
      if (tab === 'raw') {
        setRawInput(text.trim());
        return;
      }
      const parts = splitShares(text);
      applyParts(parts);
    } catch {
      setError(t('import.paste'));
    }
  };

  const onPaste = () => {
    Alert.alert(t('import.pasteConfirmTitle'), t('import.pasteConfirmBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('import.pasteClipboard'), onPress: () => void readConfirmedPaste() },
    ]);
  };

  const clearConsumedClipboard = async () => {
    if (!consumedClipboard) {
      return;
    }
    try {
      const current = await readClipboard();
      if (shouldClearConsumedClipboard(consumedClipboard, current)) {
        await clearClipboard();
      }
    } catch {
      // ignore
    }
    setConsumedClipboard(null);
  };

  const onOpticalPart = (part: string) => {
    const trimmed = part.trim();
    if (/^\d{48}$|^\d{60}$|^\d{72}$|^\d{84}$|^\d{96}$/.test(trimmed)) {
      setOpticalInput(trimmed);
      setScanOpen(false);
      return;
    }
    if (trimmed.toLowerCase().startsWith('ur:crypto-seed')) {
      urDecoderRef.current ??= new URDecoder();
      urDecoderRef.current.receivePart(trimmed);
      if (urDecoderRef.current.isComplete()) {
        setScanOpen(false);
        if (urDecoderRef.current.isSuccess()) {
          setOpticalInput(trimmed);
        } else {
          setError(t('errors.qrBadUr'));
          urDecoderRef.current = null;
        }
      }
      return;
    }
    setOpticalInput(trimmed);
    setScanOpen(false);
  };

  const canSubmit = useMemo(() => {
    if (tab === 'optical') {
      return opticalInput.trim().length > 0;
    }
    if (tab === 'raw') {
      return rawMode !== 'xprv' && rawInput.trim().length > 0;
    }
    if (slipMode) {
      return analysis.ready || slipMatrix.ready;
    }
    return analysis.ready || Boolean(localizedBip39);
  }, [analysis.ready, localizedBip39, opticalInput, rawInput, rawMode, slipMatrix.ready, slipMode, tab]);

  const onImport = async () => {
    if (busy) {
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const targetModel = model ?? getModel('nano-x');
      if (!targetModel) {
        throw new Error(t('errors.selectSeed'));
      }
      const name = label.trim() || t('import.defaultName');

      // 1. Optical SeedQR / ur:crypto-seed
      if (tab === 'optical') {
        let entropy: Uint8Array;
        const clean = opticalInput.trim();
        if (clean.toLowerCase().startsWith('ur:crypto-seed')) {
          const dec = urDecoderRef.current?.isComplete() ? urDecoderRef.current : new URDecoder();
          if (!dec.isComplete()) {
            dec.receivePart(clean);
          }
          entropy = decodeCryptoSeedUr(dec.resultUR().cbor).entropy;
          urDecoderRef.current = null;
        } else {
          entropy = decodeSeedQr(clean).entropy;
        }

        let cancelled = false;
        try {
          await runWithLoading(t('common.preparingWallet'), async (signal) => {
            if (!(await reauthBeforeReveal(t('unlock.prompt')))) {
              cancelled = true;
              return;
            }
            if (signal.aborted) {
              return;
            }
            await yieldOverlayPaint();
            if (signal.aborted) {
              return;
            }
            const saved = await saveSlot(
              {
                id: newSlotId(),
                label: name,
                brand: targetModel.brand,
                modelId: targetModel.id,
                backup: 'bip39',
                wordCount: wordCountFromEntropy(entropy),
                createdAt: Date.now(),
                paths: mergeChainPaths(settings.defaultPaths),
              },
              entropy,
            );
            selectSeed(saved);
          });
        } finally {
          entropy.fill(0);
        }
        if (!cancelled) {
          await clearConsumedClipboard();
          router.canDismiss() ? router.dismiss() : router.back();
        }
        return;
      }

      // 2. Raw BIP-32 Seed Hex or Steel Punch-Plate Indices
      if (tab === 'raw') {
        if (rawMode === 'plate') {
          const plate = parsePunchPlateIndices(rawInput, 1);
          const entropy = plate.entropy;
          let cancelled = false;
          try {
            await runWithLoading(t('common.preparingWallet'), async (signal) => {
              if (!(await reauthBeforeReveal(t('unlock.prompt')))) {
                cancelled = true;
                return;
              }
              if (signal.aborted) {
                return;
              }
              await yieldOverlayPaint();
              if (signal.aborted) {
                return;
              }
              const saved = await saveSlot(
                {
                  id: newSlotId(),
                  label: name,
                  brand: targetModel.brand,
                  modelId: targetModel.id,
                  backup: 'bip39',
                  wordCount: plate.wordCount,
                  createdAt: Date.now(),
                  paths: mergeChainPaths(settings.defaultPaths),
                },
                entropy,
              );
              selectSeed(saved);
            });
          } finally {
            entropy.fill(0);
          }
          if (!cancelled) {
            await clearConsumedClipboard();
            router.canDismiss() ? router.dismiss() : router.back();
          }
          return;
        }

        const parsedRaw = parseProtocolRawInput(rawInput, 'raw-bip32-seed');
        if (parsedRaw.kind !== 'raw-seed') {
          throw new Error(t('import.invalid'));
        }
        const rawBytes = parsedRaw.seedBytes;
        let cancelled = false;
        try {
          await runWithLoading(t('common.preparingWallet'), async (signal) => {
            if (!(await reauthBeforeReveal(t('unlock.prompt')))) {
              cancelled = true;
              return;
            }
            if (signal.aborted) {
              return;
            }
            await yieldOverlayPaint();
            if (signal.aborted) {
              return;
            }
            const saved = await saveSlot(
              {
                id: newSlotId(),
                label: name,
                brand: targetModel.brand,
                modelId: targetModel.id,
                backup: 'raw-seed',
                wordCount: 64,
                xfp: parsedRaw.xfp,
                unsafeTestVector: true,
                createdAt: Date.now(),
                paths: mergeChainPaths(settings.defaultPaths),
              },
              rawBytes,
            );
            selectSeed(saved);
          });
        } finally {
          rawBytes.fill(0);
        }
        if (!cancelled) {
          await clearConsumedClipboard();
          router.canDismiss() ? router.dismiss() : router.back();
        }
        return;
      }

      // 3. BIP-39 (all 10 official wordlists) & SLIP-39
      const filled = [draft, ...extraShares].map((item) => item.replace(/\s+/g, ' ').trim()).filter(Boolean);
      const first = filled[0];
      if (!first) {
        throw new Error(t('import.paste'));
      }

      if (!slipMode && (analysis.scheme === 'bip39' || localizedBip39)) {
        const isUnsafe = isKnownUnsafeMnemonic(first);
        if (isUnsafe && !known) {
          setKnown(true);
          setError(t('generate.knownVector'));
          return;
        }
        const detectedLang = localizedBip39 ? localizedBip39.wordlist : 'en';
        const entropy = localizedBip39 ? localizedBip39.entropy.slice() : entropyFromMnemonic(first);
        let cancelled = false;
        try {
          await runWithLoading(t('common.preparingWallet'), async (signal) => {
            if (!(await reauthBeforeReveal(t('unlock.prompt')))) {
              cancelled = true;
              return;
            }
            if (signal.aborted) {
              return;
            }
            await yieldOverlayPaint();
            if (signal.aborted) {
              return;
            }
            const saved = await saveSlot(
              {
                id: newSlotId(),
                label: name,
                brand: targetModel.brand,
                modelId: targetModel.id,
                backup: 'bip39',
                wordCount: wordCountFromEntropy(entropy),
                wordlist: detectedLang,
                unsafeTestVector: isUnsafe || undefined,
                createdAt: Date.now(),
                paths: mergeChainPaths(settings.defaultPaths),
              },
              entropy,
            );
            selectSeed(saved);
          });
        } finally {
          entropy.fill(0);
        }
        if (cancelled) {
          return;
        }
        await clearConsumedClipboard();
        router.canDismiss() ? router.dismiss() : router.back();
        return;
      }

      // SLIP-39 recovery
      let cancelled = false;
      await runWithLoading(t('common.preparingWallet'), async (signal) => {
        if (!(await reauthBeforeReveal(t('unlock.prompt')))) {
          cancelled = true;
          return;
        }
        if (signal.aborted) {
          return;
        }
        await yieldOverlayPaint();
        if (signal.aborted) {
          return;
        }
        const secret = combineSlip39(filled, slipPass);
        try {
          const saved = await saveSlot(
            {
              id: newSlotId(),
              label: name,
              brand: targetModel.brand,
              modelId: targetModel.id,
              backup: 'slip39',
              wordCount: wordCountOf(first) === 33 ? 33 : 20,
              shares: { threshold: filled.length, count: filled.length },
              createdAt: Date.now(),
              paths: mergeChainPaths(settings.defaultPaths),
            },
            secret,
            filled,
          );
          selectSeed(saved);
        } finally {
          secret.fill(0);
        }
      });
      if (cancelled) {
        return;
      }
      await clearConsumedClipboard();
      router.canDismiss() ? router.dismiss() : router.back();
    } catch (err) {
      if (isWalletPrepTimeout(err)) {
        return;
      }
      setError(err instanceof Error ? err.message : t('import.invalid'));
    } finally {
      setBusy(false);
    }
  };

  const status =
    localizedBip39 && !slipMode
      ? `${t('import.checksumOk')} · ${localizedBip39.wordlist.toUpperCase()} · ${t('import.ready')}`
      : analysis.ready
        ? t('import.ready')
        : analysis.have === 0
          ? t('import.typing')
          : `${
              slipMode
                ? t('import.detectedSlip39', { count: analysis.shares.length })
                : analysis.scheme === 'bip39'
                  ? t('import.detectedBip39', { count: analysis.have })
                  : t('import.typing')
            } · ${t('import.needWords', { have: analysis.have, need: analysis.need })}`;

  return (
    <>
      <Screen
        kicker={t('import.kicker')}
        title={t('import.title')}
        onBack={() => router.back()}
        backLabel={t('common.back')}
        backIcon={<Ionicons name="chevron-back" size={22} color={colors.text} />}
      >
        <TextInput
          testID="import-label"
          value={label}
          onChangeText={setLabel}
          placeholder={t('import.defaultName')}
          placeholderTextColor={colors.muted}
          style={styles.input}
        />

        <SegmentedControl
          size="sm"
          testIDPrefix="import-tab-"
          value={tab}
          onChange={(next) => {
            setTab(next);
            setError(null);
          }}
          options={[
            { id: 'bip39', label: t('pro.importTabBip39') },
            { id: 'slip39', label: t('pro.importTabSlip39') },
            { id: 'optical', label: t('pro.importTabOptical') },
            { id: 'raw', label: t('pro.importTabRaw') },
          ]}
        />

        <View style={styles.row}>
          <View style={styles.flexBtn}>
            <Button
              testID="import-paste"
              label={t('import.pasteClipboard')}
              variant="ghost"
              compact
              onPress={() => void onPaste()}
            />
          </View>
          {tab === 'bip39' ? (
            <View style={styles.flexBtn}>
              <Button
                testID="import-expand-4char"
                label="4-Char → Full"
                variant="ghost"
                compact
                onPress={onExpandFourChar}
              />
            </View>
          ) : null}
        </View>

        {tab === 'bip39' || tab === 'slip39' ? (
          <>
            <TextInput
              {...secretInputProps}
              testID="import-draft"
              value={draft}
              onChangeText={onDraftChange}
              placeholder={t('import.paste')}
              placeholderTextColor={colors.muted}
              autoCapitalize="none"
              multiline
              style={[styles.input, styles.area]}
            />
            {analysis.shares[0] && (!localizedBip39 || localizedBip39.wordlist === 'en') ? (
              <ShareWords
                share={analysis.shares[0]}
                onReplace={(index, word) => setDraft(replaceToken(draft, index, word))}
              />
            ) : null}
            <SuggestionRow
              suggestions={analysis.lastSuggestions}
              onPick={(word) => setDraft(applyLastSuggestion(draft, word))}
            />

            {slipMode && slipMatrix.identifierHex ? (
              <View style={styles.matrixCard}>
                <View style={styles.matrixHead}>
                  <Text style={styles.shareTitle}>Set ID 0x{slipMatrix.identifierHex}</Text>
                  <Text style={styles.matrixBadge}>
                    Groups {slipMatrix.satisfiedGroups}/{slipMatrix.groupThreshold}
                  </Text>
                </View>
                {slipMatrix.groups.map((g) => (
                  <Text key={g.groupIndex} style={g.satisfied ? styles.statusOk : styles.status}>
                    Group #{g.groupIndex + 1}: {g.memberIndices.length}/{g.memberThreshold} shares
                    {g.satisfied ? ' ✓' : ''}
                  </Text>
                ))}
              </View>
            ) : null}

            {slipMode
              ? extraShares.map((share, index) => (
                  <View key={`share-${index}`} style={styles.shareCard}>
                    <Text style={styles.shareTitle}>{t('import.shareN', { n: index + 2 })}</Text>
                    <TextInput
                      {...secretInputProps}
                      testID={`import-share-${index}`}
                      value={share}
                      onChangeText={(value) => {
                        setKnown(false);
                        setExtraShares((current) =>
                          current.map((item, i) => (i === index ? value : item)),
                        );
                      }}
                      placeholder={t('import.paste')}
                      placeholderTextColor={colors.muted}
                      autoCapitalize="none"
                      multiline
                      style={[styles.input, styles.area]}
                    />
                    {analysis.shares[index + 1] ? (
                      <ShareWords
                        share={analysis.shares[index + 1] as ImportShareView}
                        onReplace={(wordIndex, word) => {
                          setExtraShares((current) =>
                            current.map((item, i) =>
                              i === index ? replaceToken(item, wordIndex, word) : item,
                            ),
                          );
                        }}
                      />
                    ) : null}
                  </View>
                ))
              : null}

            {slipMode ? (
              <>
                <Button
                  testID="import-add-share"
                  label={t('import.addShare')}
                  variant="ghost"
                  onPress={() => setExtraShares((current) => [...current, ''])}
                />
                <TextInput
                  {...secretInputProps}
                  testID="import-slip-pass"
                  value={slipPass}
                  onChangeText={setSlipPass}
                  placeholder={t('import.slip39Passphrase')}
                  placeholderTextColor={colors.muted}
                  accessibilityLabel={t('import.slip39Passphrase')}
                  secureTextEntry
                  autoCapitalize="none"
                  textContentType="oneTimeCode"
                  style={styles.input}
                />
              </>
            ) : null}

            <Text
              testID="import-status"
              style={[
                styles.status,
                (analysis.ready || Boolean(localizedBip39)) && styles.statusOk,
                analysis.checksumOk === false &&
                  !localizedBip39 &&
                  analysis.have >= analysis.need &&
                  styles.statusBad,
              ]}
            >
              {analysis.scheme === 'bip39' && analysis.have >= 12 && !localizedBip39
                ? `${t(analysis.checksumOk ? 'import.checksumOk' : 'import.checksumBad')} · ${status}`
                : status}
            </Text>
          </>
        ) : null}

        {tab === 'optical' ? (
          <View style={styles.matrixCard}>
            <Button
              testID="import-scan-optical"
              label={t('pro.scanOptical')}
              variant="secondary"
              onPress={() => {
                urDecoderRef.current = null;
                setScanOpen(true);
              }}
            />
            <TextInput
              {...secretInputProps}
              value={opticalInput}
              onChangeText={setOpticalInput}
              placeholder="SeedQR digits (48/96) or ur:crypto-seed/…"
              placeholderTextColor={colors.muted}
              autoCapitalize="none"
              multiline
              style={[styles.input, styles.area]}
            />
          </View>
        ) : null}

        {tab === 'raw' ? (
          <View style={styles.matrixCard}>
            <SegmentedControl
              size="sm"
              value={rawMode}
              onChange={setRawMode}
              options={[
                { id: 'raw-seed', label: 'BIP-32 Hex' },
                { id: 'plate', label: 'Plate 1–2048' },
                { id: 'xprv', label: 'XPRV Inspect' },
              ]}
            />
            <Text style={styles.status}>
              {rawMode === 'raw-seed'
                ? t('pro.rawSeedHex')
                : rawMode === 'plate'
                  ? t('pro.punchPlate')
                  : t('pro.xprvInspect')}
            </Text>
            <TextInput
              {...secretInputProps}
              testID="import-raw-input"
              value={rawInput}
              onChangeText={setRawInput}
              placeholder={
                rawMode === 'raw-seed'
                  ? '000102030405060708090a0b0c0d0e0f'
                  : rawMode === 'plate'
                    ? '0001 0001 0001 … 0004'
                    : 'xprv9s21ZrQH143K…'
              }
              placeholderTextColor={colors.muted}
              autoCapitalize="none"
              multiline
              style={[styles.input, styles.area]}
            />
            {xprvInfo ? (
              <View style={styles.xprvBox}>
                <Text style={styles.statusOk}>
                  Depth {xprvInfo.depth} · Fingerprint {xprvInfo.fingerprint}
                </Text>
                <Text style={styles.xpubLine} selectable numberOfLines={2}>
                  {xprvInfo.xpub}
                </Text>
                <Text style={styles.status}>ETH #0: {xprvInfo.ethAddress0}</Text>
                <Text style={styles.status}>BTC #0: {xprvInfo.btcNativeAddress0}</Text>
              </View>
            ) : null}
          </View>
        ) : null}

        {error ? (
          <Text style={styles.error} testID="import-error">
            {error}
          </Text>
        ) : null}

        {rawMode !== 'xprv' || tab !== 'raw' ? (
          <Button
            testID="import-submit"
            label={known ? t('pro.allowUnsafeVector') : t('vault.import')}
            variant={known ? 'secondary' : 'primary'}
            disabled={!canSubmit}
            busy={busy}
            onPress={() => void onImport()}
          />
        ) : null}
      </Screen>

      <QrScanner
        visible={scanOpen}
        hint={t('pro.scanOptical')}
        busy={false}
        busyLabel={t('device.qrDecoding')}
        deniedLabel={t('device.qrCameraDenied')}
        allowLabel={t('device.qrAllowCamera')}
        closeLabel={t('common.close')}
        onClose={() => setScanOpen(false)}
        onPart={onOpticalPart}
      />
    </>
  );
}

function ShareWords({
  share,
  onReplace,
}: {
  share: ImportShareView;
  onReplace: (index: number, word: string) => void;
}) {
  const t = useT();
  if (share.words.length === 0) {
    return null;
  }
  return (
    <View style={styles.grid}>
      {share.words.map((item) => (
        <Pressable
          key={`${item.index}-${item.word}`}
          disabled={item.ok || !item.suggestion}
          onPress={() => {
            if (item.suggestion) {
              onReplace(item.index, item.suggestion);
            }
          }}
          style={[styles.cell, !item.ok && styles.cellBad]}
          accessibilityLabel={
            item.ok
              ? `Word ${item.index + 1}`
              : item.suggestion
                ? t('import.suggest', { word: item.suggestion })
                : t('import.wordUnknown')
          }
        >
          <Text importantForAccessibility="no" style={styles.index}>
            {item.index + 1}
          </Text>
          <Text importantForAccessibility="no" style={[styles.word, !item.ok && styles.wordBad]}>
            {item.word}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

function SuggestionRow({
  suggestions,
  onPick,
}: {
  suggestions: string[];
  onPick: (word: string) => void;
}) {
  if (suggestions.length === 0) {
    return null;
  }
  return (
    <View style={styles.row}>
      {suggestions.map((word) => (
        <Pressable key={word} onPress={() => onPick(word)} style={styles.chip}>
          <Text style={styles.chipText}>{word}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  input: {
    borderWidth: hairline,
    borderColor: colors.border,
    backgroundColor: colors.card,
    borderRadius: radius.sm,
    color: colors.text,
    fontFamily: fonts.sans,
    paddingHorizontal: space.md,
    minHeight: 42,
  },
  area: {
    minHeight: 112,
    textAlignVertical: 'top',
    paddingTop: space.sm,
    fontFamily: fonts.mono,
    fontSize: 13,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.sm,
  },
  flexBtn: {
    flex: 1,
    minWidth: 120,
  },
  chip: {
    borderWidth: hairline,
    borderColor: colors.borderStrong,
    backgroundColor: colors.accentDim,
    borderRadius: radius.sm,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  chipText: {
    color: colors.accent,
    fontFamily: fonts.monoMedium,
    fontSize: 12,
  },
  matrixCard: {
    backgroundColor: colors.card,
    borderWidth: hairline,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: space.md,
    gap: space.sm,
  },
  matrixHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  matrixBadge: {
    color: colors.accent,
    fontFamily: fonts.monoBold,
    fontSize: 11,
  },
  xprvBox: {
    backgroundColor: colors.bg,
    borderRadius: radius.sm,
    borderWidth: hairline,
    borderColor: colors.border,
    padding: space.sm,
    gap: 4,
  },
  xpubLine: {
    color: colors.accent,
    fontFamily: fonts.mono,
    fontSize: 11,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.sm,
  },
  cell: {
    width: '31%',
    flexGrow: 0,
    flexBasis: '31%',
    borderWidth: hairline,
    borderColor: colors.border,
    borderRadius: radius.sm,
    backgroundColor: colors.card,
    paddingHorizontal: space.sm,
    paddingVertical: space.sm,
    gap: 2,
  },
  cellBad: {
    borderColor: colors.danger,
  },
  index: {
    color: colors.muted,
    fontFamily: fonts.mono,
    fontSize: 10,
    letterSpacing: 0.6,
  },
  word: {
    color: colors.text,
    fontFamily: fonts.monoMedium,
    fontSize: 13,
  },
  wordBad: {
    color: colors.danger,
  },
  shareCard: {
    gap: space.sm,
  },
  shareTitle: {
    color: colors.muted,
    fontFamily: fonts.monoMedium,
    fontSize: 10,
    letterSpacing: 0.8,
    textTransform: 'uppercase',
  },
  status: {
    color: colors.muted,
    fontFamily: fonts.sans,
    fontSize: 12,
    lineHeight: 18,
  },
  statusOk: {
    color: colors.ok,
    fontFamily: fonts.mono,
    fontSize: 12,
  },
  statusBad: {
    color: colors.danger,
  },
  error: {
    color: colors.danger,
    fontFamily: fonts.sans,
  },
});
