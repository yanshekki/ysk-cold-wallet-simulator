import { Ionicons } from '@expo/vector-icons';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Modal, Pressable, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import type { BackupKind, Bip39Language } from '@cws/contracts';
import { mergeChainPaths } from '@cws/contracts';
import {
  BIP39_WORDLISTS,
  BIP39_WORDLIST_IDS,
  assessManualEntropyQuality,
  bytesToEntropyHex,
  computeBip39ChecksumCandidates,
  entropyBitsForWordCount,
  generateSlip39,
  getModel,
  isKnownUnsafeMnemonic,
  minCustomEntropyEvents,
  minDiceRolls,
  minHexChars,
  mnemonicFromEntropyLocalized,
  parseCustomEntropy,
  parseLocalizedBip39Mnemonic,
  type Bip39WordCount,
  type CustomEntropyKind,
  type MultiSourceEntropySession,
} from '@cws/sdk';
import {
  Button,
  MnemonicGrid,
  Screen,
  SegmentedControl,
  SelectSheet,
  colors,
  fonts,
  hairline,
  radius,
  secretInputProps,
  space,
} from '@cws/ui';
import { useT } from '../../src/i18n';
import { isDevBuild } from '../../src/passkeys/devFlag';
import { reauthBeforeReveal } from '../../src/passkeys/secretReauth';
import {
  createHardwareSeededSession,
  digestCameraSensorNoise,
  harvestMemsThermalNoise,
} from '../../src/seeds/entropyHarvester';
import { generateSecureEntropy, generateSecureSecret, newSlotId } from '../../src/seeds/generate';
import { pickVerify, type VerifyPick } from '../../src/seeds/pickVerify';
import { useSecretScreenshotWarning } from '../../src/seeds/secretScreenshot';
import { saveSlot } from '../../src/seeds/vault';
import { useAppState } from '../../src/state/AppState';
import { isWalletPrepTimeout, yieldOverlayPaint } from '../../src/state/walletPrep';

const BIP39_COUNTS: Bip39WordCount[] = [12, 15, 18, 21, 24];

type StudioTab = 'bip39' | 'slip39' | 'checksum';
type RngMode = 'hybrid' | 'manual';

type RevealMeta = {
  bits: number;
  sourceSummary: string;
  hex: string;
  commitmentHex?: string;
  cliVerify?: string;
  healthOk?: boolean;
};

export default function NewSeedScreen() {
  const t = useT();
  const router = useRouter();
  const { model, settings, selectSeed, runWithLoading } = useAppState();

  const [studioTab, setStudioTab] = useState<StudioTab>('bip39');
  const [label, setLabel] = useState('Vault Seed');
  const [wordlist, setWordlist] = useState<Bip39Language>('en');
  const [wordlistSheet, setWordlistSheet] = useState(false);
  const [wordCount, setWordCount] = useState<Bip39WordCount>(24);

  // SLIP-39 state
  const [slipBits, setSlipBits] = useState<'128' | '256'>('128');
  const [threshold, setThreshold] = useState(2);
  const [shareCount, setShareCount] = useState(3);
  const [superShamir, setSuperShamir] = useState(false);
  const [extendable, setExtendable] = useState(true);
  const [slipPass, setSlipPass] = useState('');

  // True-Random Engine state
  const [rngMode, setRngMode] = useState<RngMode>('hybrid');
  const sessionRef = useRef<MultiSourceEntropySession | null>(null);
  const [commitHex, setCommitHex] = useState<string>('');
  const [touchSamples, setTouchSamples] = useState(0);
  const [memsSamples, setMemsSamples] = useState(0);
  const [memsBusy, setMemsBusy] = useState(false);
  const [cameraFrames, setCameraFrames] = useState(0);
  const [cameraModal, setCameraModal] = useState(false);
  const cameraRef = useRef<CameraView>(null);
  const [camPerm, requestCamPerm] = useCameraPermissions();

  // Manual entropy state
  const [customKind, setCustomKind] = useState<CustomEntropyKind>('dice-sha256');
  const [customDraft, setCustomDraft] = useState('');

  // Checksum Calculator state
  const [calcTarget, setCalcTarget] = useState<'12' | '24'>('12');
  const [calcDraft, setCalcDraft] = useState('');

  // Reveal & quiz state
  const [mnemonic, setMnemonic] = useState<string | null>(null);
  const [shares, setShares] = useState<string[]>([]);
  const [secret, setSecret] = useState<Uint8Array | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verify, setVerify] = useState<VerifyPick[]>([]);
  const [guess, setGuess] = useState<Record<number, string>>({});
  const [revealMeta, setRevealMeta] = useState<RevealMeta | null>(null);
  const [hexRefused, setHexRefused] = useState(false);

  const secretRef = useRef<Uint8Array | null>(null);
  secretRef.current = secret;
  const revealing = Boolean(mnemonic || shares.length);
  useSecretScreenshotWarning();

  // Initialize hardware-seeded Commit-Reveal entropy session
  useEffect(() => {
    let active = true;
    void createHardwareSeededSession().then(({ session, commitmentHex }) => {
      if (!active) {
        session.wipe();
        return;
      }
      sessionRef.current = session;
      setCommitHex(commitmentHex);
    });
    return () => {
      active = false;
      sessionRef.current?.wipe();
      sessionRef.current = null;
      secretRef.current?.fill(0);
    };
  }, []);

  const backup: BackupKind = studioTab === 'slip39' ? 'slip39' : 'bip39';
  const slipScheme =
    backup === 'slip39'
      ? superShamir
        ? {
            threshold: 2,
            count: 5,
            groupThreshold: 2,
            groups: [
              [2, 3],
              [2, 2],
            ] as Array<[number, number]>,
            extendable,
          }
        : {
            threshold: shareCount === 1 ? 1 : Math.min(threshold, shareCount),
            count: shareCount,
            extendable,
          }
      : null;

  const manualQuality = useMemo(() => {
    if (rngMode !== 'manual' || !customDraft.trim()) {
      return null;
    }
    const mode =
      customKind === 'dice' || customKind === 'dice-sha256'
        ? 'dice'
        : customKind === 'coin'
          ? 'coin'
          : customKind === 'cards'
            ? 'cards'
            : customKind === 'binary'
              ? 'binary'
              : 'hex';
    return assessManualEntropyQuality(mode, customDraft, entropyBitsForWordCount(wordCount));
  }, [customDraft, customKind, rngMode, wordCount]);

  const checksumCandidates = useMemo(() => {
    if (studioTab !== 'checksum') {
      return { candidates: [] as string[], error: null as string | null };
    }
    const targetCount: Bip39WordCount = calcTarget === '12' ? 12 : 24;
    const needed = targetCount - 1;
    const words = calcDraft
      .trim()
      .split(/[\s\u3000]+/)
      .filter(Boolean);
    if (words.length < needed) {
      return { candidates: [], error: `${words.length} / ${needed}` };
    }
    try {
      const cands = computeBip39ChecksumCandidates(words.slice(0, needed), targetCount, wordlist);
      return { candidates: cands, error: null };
    } catch (err) {
      return { candidates: [], error: err instanceof Error ? err.message : t('import.invalid') };
    }
  }, [calcDraft, calcTarget, studioTab, t, wordlist]);

  const onHarvestMems = async () => {
    if (memsBusy || !sessionRef.current) {
      return;
    }
    setMemsBusy(true);
    try {
      const harvested = await harvestMemsThermalNoise(1500);
      sessionRef.current?.addSource('mems-imu', harvested.bytes, harvested.estimatedBits);
      harvested.bytes.fill(0);
      setMemsSamples((c) => c + harvested.sampleCount);
    } finally {
      setMemsBusy(false);
    }
  };

  const onCaptureCameraNoise = async () => {
    if (!camPerm?.granted) {
      const res = await requestCamPerm();
      if (!res.granted) {
        setError(t('errors.qrCameraDenied'));
        return;
      }
    }
    setCameraModal(true);
  };

  const snapNoiseFrame = async () => {
    try {
      const pic = await cameraRef.current?.takePictureAsync({
        base64: true,
        quality: 0.35,
        shutterSound: false,
      });
      if (pic?.base64 && sessionRef.current) {
        const { digest, estimatedBits } = digestCameraSensorNoise(pic.base64);
        sessionRef.current.addSource('cmos-camera', digest, estimatedBits);
        digest.fill(0);
        setCameraFrames((c) => c + 1);
      }
    } catch {
      // Camera unavailable on simulator; fallback gracefully.
    } finally {
      setCameraModal(false);
    }
  };

  const generate = async () => {
    setBusy(true);
    setError(null);
    secret?.fill(0);
    setSecret(null);
    setMnemonic(null);
    setShares([]);

    try {
      await runWithLoading(t('common.loading'), async () => {
        if (backup === 'bip39') {
          const byteLen = entropyBitsForWordCount(wordCount) / 8;
          let next: Uint8Array;
          let meta: RevealMeta;

          if (rngMode === 'manual') {
            next = parseCustomEntropy(customKind, customDraft, wordCount);
            if (sessionRef.current && memsSamples > 0) {
              const sensorMix = sessionRef.current.finalize(byteLen).entropy;
              for (let i = 0; i < next.length; i++) {
                next[i]! ^= sensorMix[i]!;
              }
              sensorMix.fill(0);
              const fresh = await createHardwareSeededSession();
              sessionRef.current = fresh.session;
              setCommitHex(fresh.commitmentHex);
            }
            const cleanRolls = customDraft.replace(/[^1-6]/g, '');
            meta = {
              bits: entropyBitsForWordCount(wordCount),
              sourceSummary: `${t('pro.entropyManual')} (${customKind.toUpperCase()})`,
              hex: bytesToEntropyHex(next),
              cliVerify:
                customKind === 'dice-sha256'
                  ? `printf '%s' '${cleanRolls}' | shasum -a 256`
                  : undefined,
            };
          } else if (sessionRef.current) {
            const finalized = sessionRef.current.finalize(byteLen);
            next = finalized.entropy;
            const fresh = await createHardwareSeededSession();
            sessionRef.current = fresh.session;
            setCommitHex(fresh.commitmentHex);
            meta = {
              bits: entropyBitsForWordCount(wordCount),
              sourceSummary: `${t('pro.entropyHybrid')} (${finalized.sourcesUsed.join(' + ')})`,
              hex: bytesToEntropyHex(next),
              commitmentHex: finalized.commitmentHex,
              healthOk: finalized.health.ok,
            };
          } else {
            next = await generateSecureEntropy(wordCount);
            meta = {
              bits: entropyBitsForWordCount(wordCount),
              sourceSummary: t('generate.sourceCsprng'),
              hex: bytesToEntropyHex(next),
            };
          }

          if (next.every((byte) => byte === 0)) {
            next.fill(0);
            throw new Error('rng returned all zeros');
          }
          const phrase = mnemonicFromEntropyLocalized(next, wordlist);
          if (wordlist === 'en' && isKnownUnsafeMnemonic(phrase)) {
            next.fill(0);
            throw new Error(t('generate.knownVector'));
          }
          setSecret(next);
          setMnemonic(phrase);
          setRevealMeta(meta);
          const sep = wordlist === 'ja' ? '\u3000' : ' ';
          setVerify(isDevBuild() ? [] : pickVerify(phrase.split(sep)));
          setGuess({});
          return;
        }

        // SLIP-39 128-bit (16B -> 20w) or 256-bit (32B -> 33w)
        const secretLen = slipBits === '256' ? 32 : 16;
        let master: Uint8Array;
        if (sessionRef.current) {
          master = sessionRef.current.finalize(secretLen).entropy;
          const fresh = await createHardwareSeededSession();
          sessionRef.current = fresh.session;
          setCommitHex(fresh.commitmentHex);
        } else {
          master = await generateSecureSecret(secretLen);
        }
        try {
          const created = generateSlip39(master, {
            ...(slipScheme ?? { threshold: 2, count: 3 }),
            passphrase: slipPass,
          });
          setSecret(created.secret);
          setShares(created.shares);
          setVerify([]);
          setGuess({});
        } finally {
          master.fill(0);
        }
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'generate.failed';
      if (message === 'too few events') {
        const req = minCustomEntropyEvents(customKind, wordCount);
        setError(
          customKind === 'dice' || customKind === 'dice-sha256'
            ? t('generate.customTooShortDice', { n: minDiceRolls(wordCount) })
            : customKind === 'hex'
              ? t('generate.customTooShortHex', { n: minHexChars(wordCount) })
              : `${t('import.invalid')} (min ${req})`,
        );
      } else if (message === 'rng returned all zeros') {
        setError(t('generate.failed'));
      } else {
        setError(t(message));
      }
    } finally {
      setBusy(false);
    }
  };

  const applyCalculatedWord = (lastWord: string) => {
    const targetCount: Bip39WordCount = calcTarget === '12' ? 12 : 24;
    const prefix = calcDraft
      .trim()
      .split(/[\s\u3000]+/)
      .filter(Boolean)
      .slice(0, targetCount - 1);
    const sep = wordlist === 'ja' ? '\u3000' : ' ';
    const fullPhrase = [...prefix, lastWord].join(sep);
    try {
      const parsed = parseLocalizedBip39Mnemonic(fullPhrase, wordlist);
      setStudioTab('bip39');
      setWordCount(targetCount);
      setSecret(parsed.entropy);
      setMnemonic(mnemonicFromEntropyLocalized(parsed.entropy, wordlist));
      setRevealMeta({
        bits: entropyBitsForWordCount(targetCount),
        sourceSummary: t('pro.tabChecksum'),
        hex: bytesToEntropyHex(parsed.entropy),
      });
      setVerify([]);
      setGuess({});
    } catch {
      setError(t('import.invalid'));
    }
  };

  const verified =
    verify.length === 0 ||
    verify.every((item) => (guess[item.index] ?? '').trim().normalize('NFKD').toLowerCase() === item.word.normalize('NFKD').toLowerCase());

  const confirm = async () => {
    const targetModel = model ?? getModel('nano-x');
    if (!secret || !targetModel || !verified) {
      setError(t('generate.needSeedAndModel'));
      return;
    }
    setBusy(true);
    try {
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
        const saved = await saveSlot(
          {
            id: newSlotId(),
            label: label.trim() || t('generate.defaultName'),
            brand: targetModel.brand,
            modelId: targetModel.id,
            backup,
            wordCount: backup === 'slip39' ? (slipBits === '256' ? 33 : 20) : wordCount,
            wordlist: backup === 'bip39' ? wordlist : undefined,
            shares: slipScheme ?? undefined,
            createdAt: Date.now(),
            paths: mergeChainPaths(settings.defaultPaths),
          },
          secret,
          backup === 'slip39' ? shares : undefined,
        );
        secret.fill(0);
        selectSeed(saved);
      });
      if (cancelled) {
        return;
      }
      if (router.canDismiss()) {
        router.dismiss();
      } else {
        router.back();
      }
    } catch (err) {
      if (isWalletPrepTimeout(err)) {
        return;
      }
      setError(err instanceof Error ? t(err.message) : t('generate.saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const currentWordlistLabel = BIP39_WORDLISTS[wordlist]?.label ?? wordlist.toUpperCase();

  return (
    <>
      <Screen
        kicker={t('generate.kicker')}
        title={t('generate.title')}
        onBack={() => router.back()}
        backLabel={t('common.back')}
        backIcon={<Ionicons name="chevron-back" size={22} color={colors.text} />}
      >
        {!revealing ? (
          <>
            <TextInput
              testID="generate-label"
              value={label}
              onChangeText={setLabel}
              placeholder={t('generate.name')}
              placeholderTextColor={colors.muted}
              autoComplete="off"
              style={styles.input}
            />

            <SegmentedControl
              testIDPrefix="generate-"
              value={studioTab}
              onChange={setStudioTab}
              options={[
                { id: 'bip39', label: 'BIP-39' },
                { id: 'slip39', label: 'SLIP-39' },
                { id: 'checksum', label: t('pro.tabChecksum') },
              ]}
            />

            {studioTab === 'bip39' ? (
              <>
                <SegmentedControl
                  size="sm"
                  testIDPrefix="generate-words-"
                  value={String(wordCount) as `${Bip39WordCount}`}
                  onChange={(v) => setWordCount(Number(v) as Bip39WordCount)}
                  options={BIP39_COUNTS.map((c) => ({ id: String(c) as `${Bip39WordCount}`, label: `${c}W` }))}
                />

                <Pressable
                  testID="generate-wordlist-open"
                  accessibilityRole="button"
                  onPress={() => setWordlistSheet(true)}
                  style={styles.selectorRow}
                >
                  <Text style={styles.selectorLabel}>{t('pro.wordlist')}</Text>
                  <View style={styles.selectorRight}>
                    <Text style={styles.selectorValue}>{currentWordlistLabel}</Text>
                    <Ionicons name="chevron-forward" size={16} color={colors.muted} />
                  </View>
                </Pressable>

                <View style={styles.row}>
                  <View style={styles.flexBtn}>
                    <Button
                      testID="generate-rng-hybrid"
                      label={t('pro.entropyHybrid')}
                      compact
                      variant={rngMode === 'hybrid' ? 'primary' : 'ghost'}
                      onPress={() => setRngMode('hybrid')}
                    />
                  </View>
                  <View style={styles.flexBtn}>
                    <Button
                      testID="generate-custom"
                      label={t('generate.custom')}
                      compact
                      variant={rngMode === 'manual' ? 'primary' : 'ghost'}
                      onPress={() => setRngMode((cur) => (cur === 'manual' ? 'hybrid' : 'manual'))}
                    />
                  </View>
                </View>

                {rngMode === 'hybrid' ? (
                  <View style={styles.studioCard}>
                    <View style={styles.commitBox}>
                      <Text style={styles.proofLabel}>{t('pro.commitHash')}</Text>
                      <Text style={styles.commitHex} numberOfLines={1}>
                        {commitHex || '…'}
                      </Text>
                    </View>

                    <View
                      testID="generate-chaos-pad"
                      onStartShouldSetResponder={() => true}
                      onMoveShouldSetResponder={() => true}
                      onResponderMove={(ev) => {
                        const { locationX, locationY, force, timestamp } = ev.nativeEvent;
                        const sampleBuf = new Float64Array([
                          locationX,
                          locationY,
                          force ?? 0,
                          timestamp,
                          performance.now(),
                        ]);
                        const bytes = new Uint8Array(
                          sampleBuf.buffer,
                          sampleBuf.byteOffset,
                          sampleBuf.byteLength,
                        );
                        sessionRef.current?.addSource('chaos-touch', bytes, 2);
                        sampleBuf.fill(0);
                        setTouchSamples((c) => c + 1);
                      }}
                      style={styles.chaosPad}
                    >
                      <Text style={styles.chaosTitle}>{t('pro.chaosPad')}</Text>
                      <View style={styles.progressTrack}>
                        <View
                          style={[
                            styles.progressFill,
                            { width: `${Math.min(100, Math.round((touchSamples / 64) * 100))}%` },
                          ]}
                        />
                      </View>
                      <Text style={styles.chaosStats}>
                        Touch jitter: {touchSamples} pts · MEMS: {memsSamples} · Camera: {cameraFrames}
                      </Text>
                    </View>

                    <View style={styles.row}>
                      <View style={styles.flexBtn}>
                        <Button
                          testID="generate-camera-noise"
                          label={t('pro.cameraHarvest')}
                          variant={cameraFrames > 0 ? 'secondary' : 'ghost'}
                          compact
                          onPress={() => void onCaptureCameraNoise()}
                        />
                      </View>
                    </View>
                  </View>
                ) : (
                  <View style={styles.studioCard}>
                    <View style={styles.row}>
                      {(
                        [
                          { id: 'dice-sha256', label: t('pro.diceSha256') },
                          { id: 'dice', label: t('generate.customDice') },
                          { id: 'coin', label: t('pro.coinFlip') },
                          { id: 'cards', label: t('pro.cardDeck') },
                          { id: 'binary', label: t('pro.binaryBits') },
                          { id: 'hex', label: t('generate.customHex') },
                        ] as const
                      ).map((opt) => (
                        <Pressable
                          key={opt.id}
                          testID={`generate-custom-${opt.id}`}
                          onPress={() => setCustomKind(opt.id)}
                          style={[styles.kindPill, customKind === opt.id && styles.kindPillOn]}
                        >
                          <Text
                            style={[
                              styles.kindPillText,
                              customKind === opt.id && styles.kindPillTextOn,
                            ]}
                          >
                            {opt.label}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                    <TextInput
                      {...secretInputProps}
                      testID="generate-custom-draft"
                      value={customDraft}
                      onChangeText={setCustomDraft}
                      placeholder={`Min ${minCustomEntropyEvents(customKind, wordCount)} events`}
                      placeholderTextColor={colors.muted}
                      autoCapitalize="none"
                      multiline
                      style={[styles.input, styles.area]}
                    />
                    {manualQuality ? (
                      <Text
                        style={!manualQuality.biasWarning ? styles.qualityOk : styles.qualityWarn}
                      >
                        {manualQuality.eventCount}/{manualQuality.requiredCount} events · ~
                        {manualQuality.estimatedBits} bits
                        {manualQuality.biasWarning ? ` · ${manualQuality.biasWarning}` : ''}
                      </Text>
                    ) : null}
                  </View>
                )}

                <Button
                  testID="generate-shake"
                  label={memsBusy ? t('generate.shaking') : t('pro.memsHarvest')}
                  variant={memsSamples > 0 ? 'secondary' : 'ghost'}
                  compact
                  busy={memsBusy}
                  onPress={() => void onHarvestMems()}
                />

                <Button
                  testID="generate-run"
                  label={t('vault.generate')}
                  busy={busy}
                  disabled={busy}
                  onPress={() => void generate()}
                />
              </>
            ) : null}

            {studioTab === 'slip39' ? (
              <>
                <SegmentedControl
                  size="sm"
                  value={slipBits}
                  onChange={setSlipBits}
                  options={[
                    { id: '128', label: t('pro.slipBits128') },
                    { id: '256', label: t('pro.slipBits256') },
                  ]}
                />

                <View style={styles.studioCard}>
                  <View style={styles.switchRow}>
                    <Text style={styles.selectorLabel}>{t('pro.slipSuper')}</Text>
                    <Switch value={superShamir} onValueChange={setSuperShamir} />
                  </View>

                  {!superShamir ? (
                    <>
                      <View style={styles.row}>
                        <Button
                          testID="generate-2of3"
                          label="2-of-3"
                          compact
                          variant={shareCount === 3 && threshold === 2 ? 'primary' : 'ghost'}
                          onPress={() => {
                            setShareCount(3);
                            setThreshold(2);
                          }}
                        />
                        <Button
                          testID="generate-3of5"
                          label="3-of-5"
                          compact
                          variant={shareCount === 5 && threshold === 3 ? 'primary' : 'ghost'}
                          onPress={() => {
                            setShareCount(5);
                            setThreshold(3);
                          }}
                        />
                        <Button
                          label="3-of-7"
                          compact
                          variant={shareCount === 7 && threshold === 3 ? 'primary' : 'ghost'}
                          onPress={() => {
                            setShareCount(7);
                            setThreshold(3);
                          }}
                        />
                      </View>
                      <View style={styles.stepperRow}>
                        <Text style={styles.meta}>
                          Threshold {threshold} of {shareCount}
                        </Text>
                        <View style={styles.row}>
                          <Button
                            label="M-"
                            compact
                            variant="ghost"
                            onPress={() => setThreshold((m) => Math.max(1, m - 1))}
                          />
                          <Button
                            label="M+"
                            compact
                            variant="ghost"
                            onPress={() => setThreshold((m) => Math.min(shareCount, m + 1))}
                          />
                          <Button
                            label="N-"
                            compact
                            variant="ghost"
                            onPress={() => {
                              setShareCount((n) => {
                                const next = Math.max(1, n - 1);
                                setThreshold((m) => Math.min(m, next));
                                return next;
                              });
                            }}
                          />
                          <Button
                            label="N+"
                            compact
                            variant="ghost"
                            onPress={() => setShareCount((n) => Math.min(16, n + 1))}
                          />
                        </View>
                      </View>
                    </>
                  ) : null}

                  <View style={styles.switchRow}>
                    <Text style={styles.selectorLabel}>{t('pro.slipExtendable')}</Text>
                    <Switch value={extendable} onValueChange={setExtendable} />
                  </View>

                  <TextInput
                    {...secretInputProps}
                    value={slipPass}
                    onChangeText={setSlipPass}
                    placeholder={t('import.slip39Passphrase')}
                    placeholderTextColor={colors.muted}
                    secureTextEntry
                    autoCapitalize="none"
                    style={styles.input}
                  />
                </View>

                <Button
                  testID="generate-shake"
                  label={memsBusy ? t('generate.shaking') : t('pro.memsHarvest')}
                  variant={memsSamples > 0 ? 'secondary' : 'ghost'}
                  compact
                  busy={memsBusy}
                  onPress={() => void onHarvestMems()}
                />

                <Button
                  testID="generate-run"
                  label={t('vault.generate')}
                  busy={busy}
                  disabled={busy}
                  onPress={() => void generate()}
                />
              </>
            ) : null}

            {studioTab === 'checksum' ? (
              <View style={styles.studioCard}>
                <SegmentedControl
                  size="sm"
                  value={calcTarget}
                  onChange={setCalcTarget}
                  options={[
                    { id: '12', label: '11 + 1 (12W)' },
                    { id: '24', label: '23 + 1 (24W)' },
                  ]}
                />
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setWordlistSheet(true)}
                  style={styles.selectorRow}
                >
                  <Text style={styles.selectorLabel}>{t('pro.wordlist')}</Text>
                  <Text style={styles.selectorValue}>{currentWordlistLabel}</Text>
                </Pressable>
                <Text style={styles.meta}>{t('pro.checksumDesc')}</Text>
                <TextInput
                  {...secretInputProps}
                  value={calcDraft}
                  onChangeText={setCalcDraft}
                  placeholder={calcTarget === '12' ? '11 words…' : '23 words…'}
                  placeholderTextColor={colors.muted}
                  autoCapitalize="none"
                  multiline
                  style={[styles.input, styles.area]}
                />
                {checksumCandidates.error ? (
                  <Text style={styles.meta}>{checksumCandidates.error}</Text>
                ) : null}
                {checksumCandidates.candidates.length > 0 ? (
                  <View style={styles.row}>
                    {checksumCandidates.candidates.slice(0, 32).map((cand) => (
                      <Pressable
                        key={cand}
                        onPress={() => applyCalculatedWord(cand)}
                        style={styles.kindPillOn}
                      >
                        <Text style={styles.kindPillTextOn}>{cand}</Text>
                      </Pressable>
                    ))}
                  </View>
                ) : null}
              </View>
            ) : null}
          </>
        ) : null}

        {mnemonic && revealing ? (
          <View style={styles.words} testID="generate-reveal">
            <Text style={styles.warn}>{t('generate.reveal')}</Text>
            {revealMeta ? (
              <View style={styles.proof}>
                <View style={styles.switchRow}>
                  <Text style={styles.proofLabel}>{t('generate.bits', { n: revealMeta.bits })}</Text>
                  {revealMeta.healthOk ? (
                    <Text style={styles.healthBadge}>{t('pro.healthPass')}</Text>
                  ) : null}
                </View>
                <Text style={styles.meta}>
                  {t('generate.source')}: {revealMeta.sourceSummary}
                </Text>
                {revealMeta.commitmentHex ? (
                  <>
                    <Text style={styles.proofLabel}>{t('pro.commitHash')}</Text>
                    <Text style={styles.commitHex}>{revealMeta.commitmentHex}</Text>
                  </>
                ) : null}
                {revealMeta.cliVerify ? (
                  <View style={styles.cliBox}>
                    <Text style={styles.proofLabel}>{t('pro.cliVerify')}</Text>
                    <Text selectable={false} style={styles.commitHex}>
                      {revealMeta.cliVerify}
                    </Text>
                  </View>
                ) : null}
                <Text style={styles.proofLabel}>{t('generate.hex')}</Text>
                <Text
                  accessible
                  accessibilityLabel={t('generate.hex')}
                  selectable={false}
                  style={styles.hex}
                  onPress={() => setHexRefused(true)}
                >
                  {revealMeta.hex}
                </Text>
                {hexRefused ? (
                  <Text selectable={false} style={styles.warn}>
                    {t('generate.copyTitle')}. {t('generate.copyBody')}
                  </Text>
                ) : null}
              </View>
            ) : null}

            <MnemonicGrid phrase={mnemonic} />

            {verify.length > 0 ? (
              <>
                <Text style={styles.warn} testID="generate-verify">
                  {t('generate.verify')}
                </Text>
                {verify.map((item) => (
                  <TextInput
                    {...secretInputProps}
                    key={item.index}
                    testID={`generate-verify-${item.index}`}
                    value={guess[item.index] ?? ''}
                    onChangeText={(value) => setGuess((current) => ({ ...current, [item.index]: value }))}
                    placeholder={`#${item.index + 1}`}
                    placeholderTextColor={colors.muted}
                    autoCapitalize="none"
                    style={styles.input}
                  />
                ))}
              </>
            ) : null}
            <Button
              testID="generate-confirm"
              label={t('generate.confirm')}
              disabled={!verified}
              busy={busy}
              onPress={() => void confirm()}
            />
          </View>
        ) : null}

        {shares.length > 0 ? (
          <View style={styles.words} testID="generate-shares">
            <Text style={styles.warn}>{t('generate.revealShares')}</Text>
            {shares.map((share, index) => (
              <View key={index} style={styles.studioCard}>
                <Text style={styles.proofLabel}>{t('import.shareN', { n: index + 1 })}</Text>
                <Text
                  accessible
                  accessibilityLabel={`Recovery share ${index + 1}`}
                  selectable={false}
                  style={styles.mnemonic}
                >
                  {share}
                </Text>
              </View>
            ))}
            <Button
              testID="generate-confirm-shares"
              label={t('generate.confirm')}
              busy={busy}
              onPress={() => void confirm()}
            />
          </View>
        ) : null}

        {error ? (
          <Text style={styles.error} testID="generate-error">
            {error}
          </Text>
        ) : null}
      </Screen>

      <SelectSheet
        visible={wordlistSheet}
        title={t('pro.wordlist')}
        selectedId={wordlist}
        options={BIP39_WORDLIST_IDS.map((id) => ({
          id,
          label: BIP39_WORDLISTS[id].label,
          chip: id.toUpperCase(),
        }))}
        onSelect={(id) => {
          setWordlist(id as Bip39Language);
          setWordlistSheet(false);
        }}
        onClose={() => setWordlistSheet(false)}
        cancelLabel={t('common.cancel')}
        searchPlaceholder={t('common.search')}
      />

      <Modal visible={cameraModal} transparent animationType="fade" onRequestClose={() => setCameraModal(false)}>
        <View style={styles.camBackdrop}>
          <View style={styles.camPanel}>
            <Text style={styles.selectorLabel}>{t('pro.cameraHarvest')}</Text>
            <View style={styles.camViewport}>
              <CameraView ref={cameraRef} style={styles.camFill} facing="back" />
            </View>
            <View style={styles.row}>
              <View style={styles.flexBtn}>
                <Button label={t('common.cancel')} variant="ghost" onPress={() => setCameraModal(false)} />
              </View>
              <View style={styles.flexBtn}>
                <Button label={t('common.confirm')} onPress={() => void snapNoiseFrame()} />
              </View>
            </View>
          </View>
        </View>
      </Modal>
    </>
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
    minHeight: 96,
    textAlignVertical: 'top',
    paddingTop: space.sm,
    fontFamily: fonts.mono,
    fontSize: 13,
  },
  studioCard: {
    backgroundColor: colors.card,
    borderWidth: hairline,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: space.md,
    gap: space.sm,
  },
  selectorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.card,
    borderWidth: hairline,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingHorizontal: space.md,
    minHeight: 44,
  },
  selectorLabel: {
    color: colors.text,
    fontFamily: fonts.sansSemi,
    fontSize: 14,
  },
  selectorRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  selectorValue: {
    color: colors.accent,
    fontFamily: fonts.monoMedium,
    fontSize: 12,
  },
  commitBox: {
    backgroundColor: colors.bg,
    borderRadius: radius.sm,
    borderWidth: hairline,
    borderColor: colors.border,
    padding: space.sm,
    gap: 2,
  },
  commitHex: {
    color: colors.accent,
    fontFamily: fonts.mono,
    fontSize: 11,
  },
  chaosPad: {
    minHeight: 112,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.accentDim,
    padding: space.md,
    justifyContent: 'space-between',
    gap: 8,
  },
  chaosTitle: {
    color: colors.text,
    fontFamily: fonts.sansMedium,
    fontSize: 12,
    lineHeight: 17,
  },
  progressTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.bg,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: colors.ok,
  },
  chaosStats: {
    color: colors.accent,
    fontFamily: fonts.mono,
    fontSize: 11,
  },
  row: {
    flexDirection: 'row',
    gap: space.sm,
    flexWrap: 'wrap',
  },
  flexBtn: {
    flex: 1,
    minWidth: 130,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
  },
  stepperRow: {
    gap: 6,
  },
  kindPill: {
    borderWidth: hairline,
    borderColor: colors.border,
    backgroundColor: colors.bg,
    borderRadius: radius.sm,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  kindPillOn: {
    borderWidth: hairline,
    borderColor: colors.borderStrong,
    backgroundColor: colors.accentDim,
    borderRadius: radius.sm,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  kindPillText: {
    color: colors.muted,
    fontFamily: fonts.monoMedium,
    fontSize: 11,
  },
  kindPillTextOn: {
    color: colors.accent,
    fontFamily: fonts.monoMedium,
    fontSize: 11,
  },
  qualityOk: {
    color: colors.ok,
    fontFamily: fonts.mono,
    fontSize: 11,
  },
  qualityWarn: {
    color: colors.warn,
    fontFamily: fonts.mono,
    fontSize: 11,
  },
  proof: {
    backgroundColor: colors.card,
    borderWidth: hairline,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: space.md,
    gap: 5,
  },
  proofLabel: {
    color: colors.muted,
    fontFamily: fonts.monoMedium,
    fontSize: 10,
    letterSpacing: 1.2,
    textTransform: 'uppercase',
  },
  healthBadge: {
    color: colors.ok,
    fontFamily: fonts.monoBold,
    fontSize: 10,
  },
  cliBox: {
    backgroundColor: colors.bg,
    borderRadius: radius.sm,
    padding: space.sm,
    borderWidth: hairline,
    borderColor: colors.border,
    gap: 2,
  },
  hex: {
    color: colors.ok,
    fontFamily: fonts.mono,
    fontSize: 12,
    lineHeight: 18,
  },
  words: {
    gap: space.sm,
  },
  mnemonic: {
    color: colors.text,
    fontFamily: fonts.mono,
    fontSize: 13,
    lineHeight: 20,
  },
  warn: {
    color: colors.warn,
    fontFamily: fonts.sansMedium,
    fontSize: 13,
  },
  meta: {
    color: colors.muted,
    fontFamily: fonts.sans,
    fontSize: 12,
    lineHeight: 18,
  },
  error: {
    color: colors.danger,
    fontFamily: fonts.sans,
  },
  camBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(8, 11, 16, 0.85)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.lg,
  },
  camPanel: {
    width: '100%',
    maxWidth: 340,
    backgroundColor: colors.bgElevated,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    padding: space.md,
    gap: space.md,
  },
  camViewport: {
    height: 180,
    borderRadius: radius.md,
    overflow: 'hidden',
    backgroundColor: colors.bg,
  },
  camFill: {
    flex: 1,
  },
});
