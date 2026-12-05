import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Dimensions, Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import {
  HOLD_CONFIRM_DEFAULT_SECONDS,
  describeSigning,
  signingNeedsPassphrase,
  type SigningRequest,
} from '@cws/contracts';
import { Button } from './Button';
import { HardwareDisplay } from './HardwareDisplay';
import { HoldToConfirm } from './HoldToConfirm';
import { SegmentedControl } from './SegmentedControl';
import { SigningDetailView, type SigningCopy, type SigningHexCopy } from './SigningDetail';
import { BRAND_LABEL, brandColor, colors, fonts, hairline, radius, space } from './theme';
import { userActivityViewProps } from './userActivity';

type Props = {
  visible: boolean;
  request: SigningRequest | null;
  modelId?: string;
  modelName?: string;
  onConfirm: () => void | Promise<void>;
  onReject: () => void;
  holdLabel?: string;
  rejectLabel?: string;
  confirmTitle?: string;
  holdDurationSeconds?: number;
  sessionPassphraseApplied?: boolean;
  passphraseAppliedLabel?: string;
  passphraseIdleLabel?: string;
  passphraseHostLabel?: string;
  verifyingLabel?: string;
  copy?: SigningCopy;
  onCopyHex?: SigningHexCopy;
  /** Draw inside an already-presented modal. A second iOS Modal stays behind the first. */
  embedded?: boolean;
};

export function SigningModal({
  visible,
  request,
  modelId,
  modelName,
  onConfirm,
  onReject,
  holdLabel = 'Hold to sign',
  rejectLabel = 'Reject',
  confirmTitle = 'Confirm on device',
  holdDurationSeconds = HOLD_CONFIRM_DEFAULT_SECONDS,
  sessionPassphraseApplied = false,
  passphraseAppliedLabel = 'Passphrase on',
  passphraseIdleLabel = 'No passphrase',
  passphraseHostLabel = 'Host passphrase',
  verifyingLabel = 'Verifying…',
  copy,
  onCopyHex,
  embedded = false,
}: Props) {
  const [verifying, setVerifying] = useState(false);
  const [viewMode, setViewMode] = useState<'summary' | 'hardware'>('summary');
  const seqRef = useRef(0);
  const prevReqRef = useRef<SigningRequest | null>(null);
  if (request !== prevReqRef.current) {
    prevReqRef.current = request;
    if (request) {
      seqRef.current += 1;
    }
  }

  const brand = request?.brand;
  const kind = request?.kind ?? 'sign';
  const sheetMax = Math.round(Dimensions.get('window').height * 0.84);
  const previewMax = Math.round(Dimensions.get('window').height * 0.44);
  const showChip = request ? signingNeedsPassphrase(kind) : false;
  const source = request?.passphraseSource;
  const chipOn = source === 'host' || source === 'device' || sessionPassphraseApplied;
  const chipLabel =
    source === 'host' ? passphraseHostLabel : chipOn ? passphraseAppliedLabel : passphraseIdleLabel;
  const resetKey = request
    ? `${seqRef.current}:${request.kind}:${request.path}:${request.title}:${describeSigning(request).headline}`
    : '';

  useEffect(() => {
    if (!visible) {
      setVerifying(false);
      setViewMode('summary');
    }
  }, [visible]);

  const handleConfirm = () => {
    if (verifying) {
      return;
    }
    setVerifying(true);
    void Promise.resolve(onConfirm()).finally(() => {
      setVerifying(false);
    });
  };

  if (embedded && !visible) {
    return null;
  }

  const sheet = (
    <View style={styles.backdrop}>
      <View style={[styles.sheet, { maxHeight: sheetMax }]}>
        <View style={styles.headerRow}>
          <View style={styles.headerText}>
            <Text style={styles.kicker}>{request?.title ?? confirmTitle}</Text>
            {brand ? (
              <Text style={[styles.brand, { color: brandColor(brand) }]}>
                {BRAND_LABEL[brand]} {modelName ? `· ${modelName}` : ''}
              </Text>
            ) : null}
          </View>
          {showChip ? (
            <View style={[styles.chipPill, chipOn && styles.chipPillOn]}>
              <Text style={chipOn ? styles.chipOn : styles.chipOff}>{chipLabel}</Text>
            </View>
          ) : null}
        </View>

        {request ? (
          <SegmentedControl
            size="sm"
            testIDPrefix="signing-mode-"
            value={viewMode}
            onChange={setViewMode}
            options={[
              { id: 'summary', label: copy?.modeSummary ?? 'Structured Review' },
              { id: 'hardware', label: copy?.modeHardware ?? 'Hardware Screen' },
            ]}
          />
        ) : null}

        {request ? (
          <ScrollView
            style={[styles.preview, { maxHeight: previewMax }]}
            contentContainerStyle={styles.previewInner}
            nestedScrollEnabled
          >
            {viewMode === 'hardware' ? (
              <HardwareDisplay
                mode="signing"
                brand={brand}
                modelId={modelId}
                modelName={modelName}
                request={request}
                passphraseActive={chipOn}
              />
            ) : (
              <SigningDetailView key={resetKey} request={request} copy={copy} onCopyHex={onCopyHex} />
            )}
          </ScrollView>
        ) : null}

        {verifying ? (
          <View style={styles.verifying} testID="signing-verifying">
            <ActivityIndicator color={colors.accent} />
            <Text style={styles.verifyingLabel}>{verifyingLabel}</Text>
          </View>
        ) : (
          <HoldToConfirm
            label={holdLabel}
            onConfirm={handleConfirm}
            resetKey={resetKey}
            durationSeconds={holdDurationSeconds}
          />
        )}
        <View style={styles.actions}>
          <Button
            testID="signing-reject"
            label={rejectLabel}
            variant="danger"
            onPress={onReject}
            disabled={verifying}
          />
        </View>
      </View>
    </View>
  );

  if (embedded) {
    return (
      <View style={styles.embeddedHost} testID="signing-embedded" {...userActivityViewProps()}>
        {sheet}
      </View>
    );
  }

  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent>
      <GestureHandlerRootView style={styles.flex} {...userActivityViewProps()}>
        {sheet}
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  embeddedHost: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 30,
  },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(8, 11, 16, 0.80)',
    justifyContent: 'flex-end',
    padding: space.md,
  },
  sheet: {
    backgroundColor: colors.bgElevated,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    padding: space.lg,
    gap: space.sm + 2,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: space.sm,
  },
  headerText: {
    flex: 1,
    gap: 2,
  },
  kicker: {
    color: colors.muted,
    fontFamily: fonts.monoMedium,
    textTransform: 'uppercase',
    letterSpacing: 1.4,
    fontSize: 10,
  },
  brand: {
    fontFamily: fonts.monoBold,
    fontSize: 11,
    letterSpacing: 0.8,
    textTransform: 'uppercase',
  },
  preview: {
    flexGrow: 0,
  },
  previewInner: {
    gap: space.sm,
    paddingBottom: space.xs,
  },
  chipPill: {
    borderWidth: hairline,
    borderColor: colors.border,
    backgroundColor: colors.bg,
    borderRadius: radius.pill,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  chipPillOn: {
    borderColor: colors.warn,
    backgroundColor: colors.warnDim,
  },
  chipOn: {
    color: colors.warn,
    fontFamily: fonts.monoBold,
    fontSize: 10,
    letterSpacing: 0.5,
  },
  chipOff: {
    color: colors.muted,
    fontFamily: fonts.monoMedium,
    fontSize: 10,
    letterSpacing: 0.5,
  },
  verifying: {
    height: 54,
    borderRadius: radius.md,
    backgroundColor: colors.bg,
    borderWidth: hairline,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: space.sm,
  },
  verifyingLabel: {
    color: colors.text,
    fontFamily: fonts.monoMedium,
    fontSize: 12,
    letterSpacing: 1.2,
  },
  actions: {
    marginTop: 2,
    gap: space.sm,
  },
});
