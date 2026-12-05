import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { Bip39Language, SeedSlot } from '@cws/contracts';
import { mergeChainPaths } from '@cws/contracts';
import {
  DEV_TEST_VECTORS,
  FAST_INSPECT_IDS,
  SLOW_INSPECT_IDS,
  bytesToEntropyHex,
  deriveBip85Bip39,
  getModel,
  inspectAddresses,
  inspectAddressesChunked,
  mnemonicFromEntropyLocalized,
  toBip32Seed,
  type Bip39WordCount,
  type InspectRow,
} from '@cws/sdk';
import {
  AddressInspector,
  Button,
  LoadingOverlay,
  MnemonicGrid,
  Screen,
  SeedCard,
  SegmentedControl,
  Sheet,
  colors,
  fonts,
  hairline,
  radius,
  secretInputProps,
  space,
} from '@cws/ui';
import { copyText, exportText } from '../../src/lab/copy';
import { useT } from '../../src/i18n';
import { reauthBeforeReveal } from '../../src/passkeys/secretReauth';
import { newSlotId } from '../../src/seeds/generate';
import { useSecretScreenshotWarning } from '../../src/seeds/secretScreenshot';
import {
  deleteSlot,
  exportVaultBackup,
  importVaultBackup,
  listSlots,
  loadEntropy,
  loadShares,
  saveSlot,
  updateSlotMeta,
} from '../../src/seeds/vault';
import { useAppState } from '../../src/state/AppState';
import { isWalletPrepTimeout, runWalletPrep, yieldOverlayPaint } from '../../src/state/walletPrep';

function inspectKey(slot: SeedSlot, pass = ''): string {
  return `${slot.id}:${pass}:${slot.wordlist ?? 'en'}:${JSON.stringify(slot.paths ?? {})}`;
}

export default function VaultScreen() {
  const t = useT();
  const router = useRouter();
  const { seed, model, settings, selectSeed, showToast, refreshNear, runWithLoading } = useAppState();
  const [slots, setSlots] = useState<SeedSlot[]>([]);
  const [rows, setRows] = useState<InspectRow[]>([]);
  const [deriveError, setDeriveError] = useState<string | null>(null);
  const [backupWords, setBackupWords] = useState<string | null>(null);
  const [backupShares, setBackupShares] = useState<string[] | null>(null);
  const [accountsSlot, setAccountsSlot] = useState<SeedSlot | null>(null);
  const [accountsPreparing, setAccountsPreparing] = useState(false);
  const [inspectPass, setInspectPass] = useState('');
  const [slotsReady, setSlotsReady] = useState(false);

  // Pro Vault sheets: Rename, Test Vectors, BIP-85 Child Seed, Encrypted .cwsvault
  const [renameSlot, setRenameSlot] = useState<SeedSlot | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [vectorsOpen, setVectorsOpen] = useState(false);
  const [bip85Slot, setBip85Slot] = useState<SeedSlot | null>(null);
  const [bip85Words, setBip85Words] = useState<'12' | '18' | '24'>('12');
  const [bip85Index, setBip85Index] = useState('0');
  const [portableOpen, setPortableOpen] = useState(false);
  const [portableMode, setPortableMode] = useState<'export' | 'import'>('export');
  const [portablePass, setPortablePass] = useState('');
  const [portableJson, setPortableJson] = useState('');

  const cache = useRef(new Map<string, InspectRow[]>());
  const inspectSeq = useRef(0);
  useSecretScreenshotWarning();

  const refresh = useCallback(async () => {
    try {
      setSlots(await listSlots());
    } catch {
      setSlots([]);
    } finally {
      setSlotsReady(true);
    }
  }, []);

  const loadInspector = useCallback(
    async (slot: SeedSlot, passphrase = '') => {
      const ticket = ++inspectSeq.current;
      const key = inspectKey(slot, passphrase);
      const hit = cache.current.get(key);
      if (hit) {
        setRows(hit);
        setDeriveError(null);
        return true;
      }
      try {
        const merged = await runWithLoading(t('common.preparingWallet'), async (signal) => {
          const entropy = await loadEntropy(slot.id);
          try {
            if (signal.aborted || ticket !== inspectSeq.current) {
              return null;
            }
            const wl: Bip39Language = slot.wordlist ?? 'en';
            const fast = await inspectAddressesChunked(
              entropy,
              slot.backup ?? 'bip39',
              passphrase,
              slot.paths,
              FAST_INSPECT_IDS,
              {
                wordlist: wl,
                shouldAbort: () => signal.aborted || ticket !== inspectSeq.current,
              },
            );
            if (signal.aborted || ticket !== inspectSeq.current) {
              return null;
            }
            const slow =
              passphrase === '' && wl === 'en'
                ? inspectAddresses(entropy, slot.backup ?? 'bip39', '', slot.paths, SLOW_INSPECT_IDS)
                : inspectAddresses(entropy, slot.backup ?? 'bip39', passphrase, slot.paths, SLOW_INSPECT_IDS, wl);
            return [...fast.filter((row) => row.id !== 'ada'), ...slow];
          } finally {
            entropy.fill(0);
          }
        });
        if (ticket !== inspectSeq.current || !merged) {
          return false;
        }
        cache.current.set(key, merged);
        setRows(merged);
        setDeriveError(null);
        return true;
      } catch (err) {
        if (ticket !== inspectSeq.current || isWalletPrepTimeout(err)) {
          return false;
        }
        setRows([]);
        setDeriveError(err instanceof Error ? err.message : 'could not derive addresses');
        return false;
      }
    },
    [runWithLoading, t],
  );

  useFocusEffect(
    useCallback(() => {
      void refresh();
      return () => {
        setBackupWords(null);
        setBackupShares(null);
      };
    }, [refresh]),
  );

  useEffect(() => {
    if (!accountsSlot) {
      return;
    }
    const timer = setTimeout(() => {
      void loadInspector(accountsSlot, inspectPass);
    }, inspectPass ? 280 : 0);
    return () => clearTimeout(timer);
  }, [accountsSlot, inspectPass, loadInspector]);

  const closePhrase = () => {
    setBackupWords(null);
    setBackupShares(null);
  };

  const closeAccounts = () => {
    setAccountsSlot(null);
    setInspectPass('');
  };

  const onSelect = (slot: SeedSlot) => {
    selectSeed(slot);
    closePhrase();
    closeAccounts();
  };

  const onDelete = (slot: SeedSlot) => {
    Alert.alert(t('vault.delete'), t('vault.deleteConfirm', { label: slot.label }), [
      { text: t('vault.cancel'), style: 'cancel' },
      {
        text: t('vault.delete'),
        style: 'destructive',
        onPress: () => {
          void (async () => {
            await deleteSlot(slot.id);
            if (seed?.id === slot.id) {
              selectSeed(null);
              setRows([]);
            }
            closePhrase();
            closeAccounts();
            await refresh();
          })();
        },
      },
    ]);
  };

  const onBackup = async (slot: SeedSlot) => {
    selectSeed(slot);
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
        if (slot.backup === 'slip39') {
          const stored = await loadShares(slot.id);
          if (!stored || stored.length === 0) {
            Alert.alert(t('vault.backupShares'), t('vault.backupSlip39'));
            return;
          }
          setBackupShares(stored);
          return;
        }
        const entropy = await loadEntropy(slot.id);
        try {
          if (slot.backup === 'raw-seed') {
            setBackupWords(bytesToEntropyHex(entropy));
          } else {
            setBackupWords(mnemonicFromEntropyLocalized(entropy, slot.wordlist ?? 'en'));
          }
        } finally {
          entropy.fill(0);
        }
      });
      if (cancelled) {
        return;
      }
    } catch (err) {
      if (isWalletPrepTimeout(err)) {
        return;
      }
      setDeriveError(err instanceof Error ? err.message : 'backup failed');
    }
  };

  const onOpenAccounts = async (slot: SeedSlot) => {
    selectSeed(slot);
    setInspectPass('');
    const ready = await loadInspector(slot, '');
    if (ready) {
      setAccountsSlot(slot);
    }
  };

  const onCreateNear = (slot: SeedSlot) => {
    void (async () => {
      try {
        const result = await runWalletPrep({
          show: () => setAccountsPreparing(true),
          hide: () => setAccountsPreparing(false),
          work: () => refreshNear(slot),
        });
        if (result.status === 'timeout') {
          Alert.alert(t('common.error'), t('common.preparingWalletTimeout'));
          return;
        }
        cache.current.delete(inspectKey(result.value, inspectPass));
        setAccountsSlot(result.value);
        await refresh();
      } catch (err) {
        Alert.alert(t('common.error'), err instanceof Error ? err.message : 'NEAR');
      }
    })();
  };

  const onSaveRename = async () => {
    if (!renameSlot) {
      return;
    }
    const nextName = renameDraft.trim();
    if (!nextName) {
      return;
    }
    const updated = await updateSlotMeta({ ...renameSlot, label: nextName });
    if (seed?.id === updated.id) {
      selectSeed(updated);
    }
    setRenameSlot(null);
    setRenameDraft('');
    await refresh();
  };

  const onLoadTestVector = async (vecId: string) => {
    const vec = DEV_TEST_VECTORS.find((v) => v.id === vecId);
    const targetModel = model ?? getModel('nano-x');
    if (!vec || !targetModel) {
      return;
    }
    try {
      await runWithLoading(t('common.preparingWallet'), async () => {
        const { secret, shares: vecShares, xfp } = vec.materialize();
        try {
          const saved = await saveSlot(
            {
              id: newSlotId(),
              label: vec.label,
              brand: targetModel.brand,
              modelId: targetModel.id,
              backup: vec.backup,
              wordCount: vec.wordCount,
              xfp,
              shares:
                vec.backup === 'slip39' && vecShares
                  ? { threshold: vecShares.length, count: vecShares.length }
                  : undefined,
              unsafeTestVector: true,
              createdAt: Date.now(),
              paths: mergeChainPaths(settings.defaultPaths),
            },
            secret,
            vecShares,
          );
          selectSeed(saved);
        } finally {
          secret.fill(0);
        }
      });
      setVectorsOpen(false);
      await refresh();
      showToast(t('common.copied'));
    } catch (err) {
      setDeriveError(err instanceof Error ? err.message : 'vector load failed');
    }
  };

  const onDeriveBip85 = async () => {
    const parent = bip85Slot;
    const targetModel = model ?? getModel('nano-x');
    if (!parent || !targetModel) {
      return;
    }
    const idx = Math.max(0, Number.parseInt(bip85Index, 10) || 0);
    const wc = Number(bip85Words) as Bip39WordCount;
    try {
      await runWithLoading(t('common.preparingWallet'), async (signal) => {
        if (!(await reauthBeforeReveal(t('unlock.prompt')))) {
          return;
        }
        if (signal.aborted) {
          return;
        }
        const ent = await loadEntropy(parent.id);
        const seed64 = toBip32Seed(ent, parent.backup ?? 'bip39', '', parent.wordlist ?? 'en');
        ent.fill(0);
        try {
          const child = deriveBip85Bip39(seed64, {
            wordCount: wc,
            index: idx,
            wordlist: parent.wordlist ?? 'en',
          });
          try {
            const saved = await saveSlot(
              {
                id: newSlotId(),
                label: `${parent.label} · BIP85 #${idx}`,
                brand: targetModel.brand,
                modelId: targetModel.id,
                backup: 'bip39',
                wordCount: wc,
                wordlist: parent.wordlist ?? 'en',
                createdAt: Date.now(),
                paths: mergeChainPaths(settings.defaultPaths),
              },
              child.entropy,
            );
            selectSeed(saved);
          } finally {
            child.entropy.fill(0);
          }
        } finally {
          seed64.fill(0);
        }
      });
      setBip85Slot(null);
      await refresh();
    } catch (err) {
      setDeriveError(err instanceof Error ? err.message : 'BIP-85 failed');
    }
  };

  const onPortableAction = async () => {
    try {
      if (portableMode === 'export') {
        if (!(await reauthBeforeReveal(t('unlock.prompt')))) {
          return;
        }
        const json = await exportVaultBackup(portablePass);
        setPortablePass('');
        setPortableOpen(false);
        await exportText('vault-backup.cwsvault', json);
        return;
      }
      const importedCount = await importVaultBackup(portableJson, portablePass);
      setPortablePass('');
      setPortableJson('');
      setPortableOpen(false);
      await refresh();
      showToast(`${importedCount}`);
    } catch (err) {
      Alert.alert(t('common.error'), err instanceof Error ? err.message : t('common.error'));
    }
  };

  const ledgerSlip39 = accountsSlot?.backup === 'slip39' && model?.brand === 'ledger';
  const closeIcon = <Ionicons name="close" size={22} color={colors.text} />;

  return (
    <>
      <Screen kicker={t('vault.kicker')} title={t('vault.title')} edges={[]}>
        <View style={styles.postureBanner}>
          <Ionicons name="shield-checkmark-outline" size={16} color={colors.accent} />
          <Text style={styles.postureText}>{t('pro.postureNotice')}</Text>
        </View>

        <View style={styles.primaryActions}>
          <View style={styles.halfBtn}>
            <Button
              testID="vault-generate"
              label={t('vault.generate')}
              onPress={() => router.push('/seeds/new')}
            />
          </View>
          <View style={styles.halfBtn}>
            <Button
              testID="vault-import"
              label={t('vault.import')}
              variant="secondary"
              onPress={() => router.push('/seeds/import')}
            />
          </View>
        </View>

        <View style={styles.primaryActions}>
          <View style={styles.halfBtn}>
            <Button
              testID="vault-test-vectors"
              label={t('pro.testVectors')}
              variant="ghost"
              compact
              onPress={() => setVectorsOpen(true)}
            />
          </View>
          <View style={styles.halfBtn}>
            <Button
              testID="vault-portable-backup"
              label={t('pro.portableBackup')}
              variant="ghost"
              compact
              onPress={() => setPortableOpen(true)}
            />
          </View>
        </View>

        {!slotsReady ? <Text style={styles.empty}>{t('common.loading')}</Text> : null}
        {slotsReady && slots.length === 0 ? (
          <Text style={styles.empty} testID="vault-empty">
            {t('vault.empty')}
          </Text>
        ) : null}
        {deriveError ? <Text style={styles.error}>{deriveError}</Text> : null}

        {slots.map((slot) => (
          <SeedCard
            key={slot.id}
            slot={slot}
            selected={seed?.id === slot.id}
            isDefault={seed?.id === slot.id}
            defaultLabel={t('vault.default')}
            renameLabel={t('pro.renameSeed')}
            testVectorLabel={t('pro.testVectors')}
            onPress={() => onSelect(slot)}
            onDefault={() => selectSeed(slot)}
            onRename={() => {
              setRenameSlot(slot);
              setRenameDraft(slot.label);
            }}
            onDelete={() => onDelete(slot)}
            deleteIcon={<Ionicons name="trash-outline" size={18} color={colors.danger} />}
          >
            <View style={styles.actions}>
              <View style={styles.primaryActions}>
                <View style={styles.halfBtn}>
                  <Button
                    testID={
                      seed?.id === slot.id
                        ? slot.backup === 'slip39'
                          ? 'vault-shares-selected'
                          : 'vault-phrase-selected'
                        : slot.backup === 'slip39'
                          ? `vault-shares-${slot.id}`
                          : `vault-phrase-${slot.id}`
                    }
                    label={slot.backup === 'slip39' ? t('vault.backupShares') : t('vault.backup')}
                    variant="ghost"
                    compact
                    onPress={() => void onBackup(slot)}
                  />
                </View>
                <View style={styles.halfBtn}>
                  <Button
                    testID={seed?.id === slot.id ? 'vault-accounts-selected' : `vault-accounts-${slot.id}`}
                    label={t('vault.inspectTitle')}
                    variant="secondary"
                    compact
                    onPress={() => void onOpenAccounts(slot)}
                  />
                </View>
              </View>
              <Button
                testID={`vault-bip85-${slot.id}`}
                label={t('pro.bip85Title')}
                variant="ghost"
                compact
                onPress={() => {
                  setBip85Slot(slot);
                  setBip85Index('0');
                }}
              />
            </View>
          </SeedCard>
        ))}
        <View style={styles.tabInset} />
      </Screen>

      <Sheet
        visible={!!backupWords}
        title={t('vault.backup')}
        onClose={closePhrase}
        closeLabel={t('common.close')}
        closeIcon={closeIcon}
        testID="vault-phrase-sheet"
      >
        {backupWords ? (
          backupWords.includes(' ') || backupWords.includes('\u3000') ? (
            <MnemonicGrid phrase={backupWords} />
          ) : (
            <Text selectable={false} style={styles.rawHexReveal}>
              {backupWords}
            </Text>
          )
        ) : null}
      </Sheet>

      <Sheet
        visible={!!backupShares}
        title={t('vault.backupShares')}
        onClose={closePhrase}
        closeLabel={t('common.close')}
        closeIcon={closeIcon}
        testID="vault-shares-sheet"
      >
        {backupShares?.map((share, index) => (
          <View key={`${index}-${share.slice(0, 12)}`} style={styles.shareBlock}>
            <Text style={styles.shareTitle}>{t('import.shareN', { n: index + 1 })}</Text>
            <MnemonicGrid phrase={share} />
          </View>
        ))}
      </Sheet>

      <Sheet
        visible={!!accountsSlot}
        title={t('vault.inspectTitle')}
        onClose={accountsPreparing ? () => undefined : closeAccounts}
        closeLabel={t('common.close')}
        closeIcon={closeIcon}
        testID="vault-accounts-sheet"
        overlay={
          accountsPreparing ? <LoadingOverlay visible label={t('common.preparingWallet')} /> : null
        }
      >
        {deriveError ? <Text style={styles.error}>{deriveError}</Text> : null}
        {accountsSlot ? (
          <AddressInspector
            rows={rows}
            passphrase={inspectPass}
            onPassphrase={accountsSlot.backup === 'bip39' ? setInspectPass : undefined}
            passphrasePlaceholder={t('vault.inspectHint')}
            onCopy={(value) => {
              void copyText(value).then(() => showToast(t('common.copied')));
            }}
            warning={ledgerSlip39 ? t('vault.ledgerSlip39') : null}
            copyPathLabel={t('vault.copyPath')}
            copyIcon={<Ionicons name="copy-outline" size={14} color={colors.accent} />}
            createIcon={<Ionicons name="add" size={18} color={colors.ok} />}
            showCreateNear={!accountsSlot.nearAccountId}
            onCreateNear={() => onCreateNear(accountsSlot)}
          />
        ) : null}
      </Sheet>

      <Sheet
        visible={!!renameSlot}
        title={t('pro.renameSeed')}
        onClose={() => setRenameSlot(null)}
        closeLabel={t('common.close')}
        closeIcon={closeIcon}
        footer={<Button label={t('common.save')} onPress={() => void onSaveRename()} />}
      >
        <TextInput
          value={renameDraft}
          onChangeText={setRenameDraft}
          placeholder={t('generate.name')}
          placeholderTextColor={colors.muted}
          style={styles.input}
        />
      </Sheet>

      <Sheet
        visible={vectorsOpen}
        title={t('pro.testVectors')}
        onClose={() => setVectorsOpen(false)}
        closeLabel={t('common.close')}
        closeIcon={closeIcon}
      >
        {DEV_TEST_VECTORS.map((vec) => (
          <Pressable
            key={vec.id}
            testID={`vector-${vec.id}`}
            onPress={() => void onLoadTestVector(vec.id)}
            style={styles.vectorCard}
          >
            <View style={styles.vectorHead}>
              <Text style={styles.vectorTitle}>{vec.label}</Text>
              <Text style={styles.vectorXfp}>{vec.backup.toUpperCase()}</Text>
            </View>
            <Text style={styles.vectorPayload} numberOfLines={2}>
              {vec.subtitle}
            </Text>
          </Pressable>
        ))}
      </Sheet>

      <Sheet
        visible={!!bip85Slot}
        title={t('pro.bip85Title')}
        onClose={() => setBip85Slot(null)}
        closeLabel={t('common.close')}
        closeIcon={closeIcon}
        footer={<Button label={t('pro.bip85Derive')} onPress={() => void onDeriveBip85()} />}
      >
        <SegmentedControl
          size="sm"
          value={bip85Words}
          onChange={setBip85Words}
          options={[
            { id: '12', label: '12W' },
            { id: '18', label: '18W' },
            { id: '24', label: '24W' },
          ]}
        />
        <Text style={styles.shareTitle}>{t('pro.bip85Index')}</Text>
        <TextInput
          value={bip85Index}
          onChangeText={setBip85Index}
          keyboardType="number-pad"
          style={styles.input}
        />
      </Sheet>

      <Sheet
        visible={portableOpen}
        title={t('pro.portableBackup')}
        onClose={() => setPortableOpen(false)}
        closeLabel={t('common.close')}
        closeIcon={closeIcon}
        footer={
          <Button
            label={portableMode === 'export' ? t('pro.exportVault') : t('pro.importVault')}
            disabled={portablePass.length < 6}
            onPress={() => void onPortableAction()}
          />
        }
      >
        <SegmentedControl
          size="sm"
          value={portableMode}
          onChange={setPortableMode}
          options={[
            { id: 'export', label: t('pro.exportVault') },
            { id: 'import', label: t('pro.importVault') },
          ]}
        />
        <TextInput
          {...secretInputProps}
          value={portablePass}
          onChangeText={setPortablePass}
          placeholder={t('pro.backupPassword')}
          placeholderTextColor={colors.muted}
          secureTextEntry
          autoCapitalize="none"
          style={styles.input}
        />
        {portableMode === 'import' ? (
          <TextInput
            value={portableJson}
            onChangeText={setPortableJson}
            placeholder='{"cwsVault":1,…}'
            placeholderTextColor={colors.muted}
            autoCapitalize="none"
            multiline
            style={[styles.input, styles.area]}
          />
        ) : null}
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  postureBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm + 2,
    borderRadius: radius.md,
    borderWidth: hairline,
    borderColor: colors.borderStrong,
    backgroundColor: colors.accentDim,
  },
  postureText: {
    flex: 1,
    color: colors.text,
    fontFamily: fonts.sans,
    fontSize: 12,
    lineHeight: 17,
  },
  primaryActions: {
    flexDirection: 'row',
    gap: space.sm,
  },
  halfBtn: {
    flex: 1,
  },
  empty: {
    color: colors.muted,
    fontFamily: fonts.sans,
    lineHeight: 20,
  },
  error: {
    color: colors.danger,
    fontFamily: fonts.sans,
  },
  actions: {
    gap: space.sm,
  },
  shareBlock: {
    gap: space.sm,
  },
  shareTitle: {
    color: colors.muted,
    fontFamily: fonts.monoMedium,
    fontSize: 10,
    letterSpacing: 0.8,
    textTransform: 'uppercase',
  },
  rawHexReveal: {
    color: colors.accent,
    fontFamily: fonts.mono,
    fontSize: 13,
    lineHeight: 20,
  },
  input: {
    borderWidth: hairline,
    borderColor: colors.border,
    backgroundColor: colors.card,
    borderRadius: radius.sm,
    color: colors.text,
    fontFamily: fonts.mono,
    paddingHorizontal: space.md,
    minHeight: 42,
  },
  area: {
    minHeight: 110,
    textAlignVertical: 'top',
    paddingTop: space.sm,
  },
  vectorCard: {
    backgroundColor: colors.card,
    borderWidth: hairline,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: space.md,
    gap: 4,
  },
  vectorHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  vectorTitle: {
    color: colors.text,
    fontFamily: fonts.sansSemi,
    fontSize: 14,
    flex: 1,
  },
  vectorXfp: {
    color: colors.accent,
    fontFamily: fonts.monoBold,
    fontSize: 11,
  },
  vectorStd: {
    color: colors.warn,
    fontFamily: fonts.mono,
    fontSize: 10,
  },
  vectorPayload: {
    color: colors.muted,
    fontFamily: fonts.mono,
    fontSize: 11,
  },
  tabInset: {
    height: 120,
  },
});
