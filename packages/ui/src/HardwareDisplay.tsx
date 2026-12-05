import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { describeSigning, type Brand, type SigningRequest } from '@cws/contracts';
import { BRAND_LABEL, brandColor, colors, fonts, hairline, hardwarePalette, radius, space } from './theme';

export type ScreenKind = 'eink' | 'oled' | 'color-touch';

export function resolveHardwareScreenKind(brand?: Brand, modelId?: string): ScreenKind {
  const id = (modelId ?? '').toLowerCase();
  if (id.includes('stax') || id.includes('flex')) {
    return 'eink';
  }
  if (
    id.includes('safe-7') ||
    id.includes('safe-5') ||
    id.includes('model-t') ||
    id.includes('pro') ||
    id.includes('touch')
  ) {
    return 'color-touch';
  }
  if (brand === 'trezor' && !id.includes('safe-3') && !id.includes('one')) {
    return 'color-touch';
  }
  return 'oled';
}

type IdleProps = {
  mode: 'idle';
  brand: Brand;
  modelId: string;
  modelName: string;
  transportLabel: string;
  statusLabel: string;
  live?: boolean;
  appName?: string;
  seedLabel?: string;
  seedXfp?: string;
  passphraseActive?: boolean;
  faultBadge?: string | null;
};

type SigningProps = {
  mode: 'signing';
  brand?: Brand;
  modelId?: string;
  modelName?: string;
  request: SigningRequest;
  passphraseActive?: boolean;
  prevLabel?: string;
  nextLabel?: string;
};

type Props = IdleProps | SigningProps;

type ScreenPage = {
  kicker: string;
  headline: string;
  value?: string;
  warning?: boolean;
};

function buildSigningPages(request: SigningRequest): ScreenPage[] {
  const detail = describeSigning(request);
  const pages: ScreenPage[] = [
    {
      kicker: request.kind.toUpperCase(),
      headline: detail.headline || request.title,
      value: request.path ? `Path: ${request.path}` : undefined,
      warning: Boolean(detail.warning),
    },
  ];
  if (detail.warning) {
    pages.push({
      kicker: 'CAUTION',
      headline: detail.warning,
      warning: true,
    });
  }
  for (const field of detail.fields) {
    pages.push({
      kicker: field.label,
      headline: field.value.length > 96 ? `${field.value.slice(0, 48)}…${field.value.slice(-36)}` : field.value,
    });
  }
  if (pages.length === 1 && request.message) {
    pages.push({
      kicker: 'PAYLOAD',
      headline: request.message.slice(0, 120),
    });
  }
  return pages;
}

export function HardwareDisplay(props: Props) {
  const brand = props.brand ?? 'ledger';
  const modelId = props.modelId ?? (brand === 'trezor' ? 'safe-7' : brand === 'onekey' ? 'pro' : 'stax');
  const screenKind = resolveHardwareScreenKind(brand, modelId);
  const railColor = brandColor(brand);

  const pages = useMemo<ScreenPage[]>(() => {
    if (props.mode === 'signing') {
      return buildSigningPages(props.request);
    }
    return [];
  }, [props]);

  const [pageIdx, setPageIdx] = useState(0);
  useEffect(() => {
    setPageIdx(0);
  }, [pages.length, props.mode === 'signing' ? props.request.message : '']);

  if (screenKind === 'eink') {
    return (
      <View style={styles.einkChassis} testID="hardware-display-eink">
        <View style={styles.einkPaper}>
          <View style={styles.einkHeader}>
            <Text style={styles.einkBrand}>
              {BRAND_LABEL[brand]} · {(props.modelName ?? modelId).toUpperCase()}
            </Text>
            {props.mode === 'idle' && props.live ? (
              <View style={styles.einkLivePill}>
                <Text style={styles.einkLiveText}>{props.statusLabel}</Text>
              </View>
            ) : (
              <Text style={styles.einkMeta}>
                {props.mode === 'idle' ? props.statusLabel : `${pageIdx + 1}/${pages.length}`}
              </Text>
            )}
          </View>

          {props.mode === 'idle' ? (
            <View style={styles.einkBody}>
              <Text style={styles.einkTitle}>{props.appName ? props.appName : props.modelName}</Text>
              <Text style={styles.einkSub}>{props.transportLabel}</Text>
              <View style={styles.einkDivider} />
              <View style={styles.einkFooterRow}>
                <Text style={styles.einkSeed} numberOfLines={1}>
                  {props.seedLabel ?? '—'}
                </Text>
                {props.seedXfp ? <Text style={styles.einkXfp}>[{props.seedXfp}]</Text> : null}
                {props.passphraseActive ? <Text style={styles.einkPp}>+PP</Text> : null}
                {props.faultBadge ? <Text style={styles.einkFault}>{props.faultBadge}</Text> : null}
              </View>
            </View>
          ) : (
            <View style={styles.einkBody}>
              <Text style={[styles.einkKicker, pages[pageIdx]?.warning && styles.einkWarn]}>
                {pages[pageIdx]?.kicker}
              </Text>
              <Text style={styles.einkSignValue} selectable={props.request.kind !== 'export-seed'}>
                {pages[pageIdx]?.headline}
              </Text>
              {pages[pageIdx]?.value ? (
                <Text style={styles.einkSub}>{pages[pageIdx]?.value}</Text>
              ) : null}
              {pages.length > 1 ? (
                <View style={styles.pagerRow}>
                  <Pressable
                    testID="hw-page-prev"
                    accessibilityRole="button"
                    disabled={pageIdx === 0}
                    onPress={() => setPageIdx((p) => Math.max(0, p - 1))}
                    style={[styles.einkBtn, pageIdx === 0 && styles.btnOff]}
                  >
                    <Text style={styles.einkBtnText}>{props.prevLabel ?? '◀ Prev'}</Text>
                  </Pressable>
                  <Text style={styles.einkMeta}>{`${pageIdx + 1} / ${pages.length}`}</Text>
                  <Pressable
                    testID="hw-page-next"
                    accessibilityRole="button"
                    disabled={pageIdx >= pages.length - 1}
                    onPress={() => setPageIdx((p) => Math.min(pages.length - 1, p + 1))}
                    style={[styles.einkBtn, pageIdx >= pages.length - 1 && styles.btnOff]}
                  >
                    <Text style={styles.einkBtnText}>{props.nextLabel ?? 'Next ▶'}</Text>
                  </Pressable>
                </View>
              ) : null}
            </View>
          )}
        </View>
        <View style={[styles.einkSpine, { borderLeftColor: railColor }]}>
          <Text style={styles.einkSpineText}>E-INK</Text>
        </View>
      </View>
    );
  }

  if (screenKind === 'oled') {
    return (
      <View style={styles.oledChassis} testID="hardware-display-oled">
        <View style={styles.oledTopBar}>
          <View style={styles.oledHwButton} />
          <Text style={styles.oledChassisLabel}>
            {BRAND_LABEL[brand].toUpperCase()} · {(props.modelName ?? modelId).toUpperCase()} · 128×64 OLED
          </Text>
          <View style={styles.oledHwButton} />
        </View>
        <View style={styles.oledScreen}>
          {props.mode === 'idle' ? (
            <>
              <View style={styles.oledRowBetween}>
                <Text style={styles.oledAccentText}>
                  {props.appName ? `■ ${props.appName.toUpperCase()}` : '■ DASHBOARD'}
                </Text>
                <Text style={[styles.oledStatus, props.live && { color: colors.ok }]}>
                  {props.statusLabel}
                </Text>
              </View>
              <Text style={styles.oledMain} numberOfLines={1}>
                {props.transportLabel}
              </Text>
              <View style={styles.oledRowBetween}>
                <Text style={styles.oledMuted} numberOfLines={1}>
                  {props.seedLabel ?? 'NO SEED'} {props.seedXfp ? `[${props.seedXfp}]` : ''}
                </Text>
                <View style={styles.badgeCluster}>
                  {props.passphraseActive ? <Text style={styles.oledPp}>+PP</Text> : null}
                  {props.faultBadge ? <Text style={styles.oledFault}>{props.faultBadge}</Text> : null}
                </View>
              </View>
            </>
          ) : (
            <>
              <View style={styles.oledRowBetween}>
                <Text style={[styles.oledAccentText, pages[pageIdx]?.warning && { color: colors.warn }]}>
                  {pages[pageIdx]?.kicker}
                </Text>
                <Text style={styles.oledMuted}>{`< ${pageIdx + 1}/${pages.length} >`}</Text>
              </View>
              <Text style={styles.oledSignBody} selectable={props.request.kind !== 'export-seed'}>
                {pages[pageIdx]?.headline}
              </Text>
              {pages[pageIdx]?.value ? (
                <Text style={styles.oledMuted} numberOfLines={1}>
                  {pages[pageIdx]?.value}
                </Text>
              ) : null}
              {pages.length > 1 ? (
                <View style={styles.pagerRow}>
                  <Pressable
                    testID="hw-page-prev"
                    accessibilityRole="button"
                    disabled={pageIdx === 0}
                    onPress={() => setPageIdx((p) => Math.max(0, p - 1))}
                    style={[styles.oledNavBtn, pageIdx === 0 && styles.btnOff]}
                  >
                    <Text style={styles.oledNavText}>{props.prevLabel ?? '[ ◄ ]'}</Text>
                  </Pressable>
                  <Pressable
                    testID="hw-page-next"
                    accessibilityRole="button"
                    disabled={pageIdx >= pages.length - 1}
                    onPress={() => setPageIdx((p) => Math.min(pages.length - 1, p + 1))}
                    style={[styles.oledNavBtn, pageIdx >= pages.length - 1 && styles.btnOff]}
                  >
                    <Text style={styles.oledNavText}>{props.nextLabel ?? '[ ► ]'}</Text>
                  </Pressable>
                </View>
              ) : null}
            </>
          )}
        </View>
      </View>
    );
  }

  // Color Touchscreen (Trezor Safe 7 / Safe 5 / OneKey Pro)
  return (
    <View style={[styles.touchChassis, { borderColor: railColor }]} testID="hardware-display-touch">
      <View style={[styles.touchHeader, { borderBottomColor: hardwarePalette.oledBorder }]}>
        <View style={styles.badgeCluster}>
          <View style={[styles.ledDot, { backgroundColor: props.mode === 'idle' && !props.live ? colors.muted : railColor }]} />
          <Text style={[styles.touchBrand, { color: railColor }]}>
            {BRAND_LABEL[brand]} {props.modelName ?? modelId}
          </Text>
        </View>
        <Text style={styles.touchMeta}>
          {props.mode === 'idle' ? props.statusLabel : `${pageIdx + 1} / ${pages.length}`}
        </Text>
      </View>
      {props.mode === 'idle' ? (
        <View style={styles.touchBody}>
          <Text style={styles.touchTitle}>{props.transportLabel}</Text>
          <View style={styles.oledRowBetween}>
            <Text style={styles.touchMeta} numberOfLines={1}>
              {props.seedLabel ?? '—'} {props.seedXfp ? `· ${props.seedXfp}` : ''}
            </Text>
            <View style={styles.badgeCluster}>
              {props.passphraseActive ? <Text style={styles.oledPp}>+PP</Text> : null}
              {props.faultBadge ? <Text style={styles.oledFault}>{props.faultBadge}</Text> : null}
            </View>
          </View>
        </View>
      ) : (
        <View style={styles.touchBody}>
          <Text style={[styles.touchKicker, pages[pageIdx]?.warning && { color: colors.warn }]}>
            {pages[pageIdx]?.kicker}
          </Text>
          <Text style={styles.touchValue} selectable={props.request.kind !== 'export-seed'}>
            {pages[pageIdx]?.headline}
          </Text>
          {pages[pageIdx]?.value ? (
            <Text style={styles.touchMeta}>{pages[pageIdx]?.value}</Text>
          ) : null}
          {pages.length > 1 ? (
            <View style={styles.pagerRow}>
              <Pressable
                testID="hw-page-prev"
                accessibilityRole="button"
                disabled={pageIdx === 0}
                onPress={() => setPageIdx((p) => Math.max(0, p - 1))}
                style={[styles.oledNavBtn, pageIdx === 0 && styles.btnOff]}
              >
                <Text style={styles.oledNavText}>{props.prevLabel ?? '◀ Prev'}</Text>
              </Pressable>
              <Pressable
                testID="hw-page-next"
                accessibilityRole="button"
                disabled={pageIdx >= pages.length - 1}
                onPress={() => setPageIdx((p) => Math.min(pages.length - 1, p + 1))}
                style={[styles.oledNavBtn, pageIdx >= pages.length - 1 && styles.btnOff]}
              >
                <Text style={styles.oledNavText}>{props.nextLabel ?? 'Next ▶'}</Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  // E-Ink (Stax / Flex)
  einkChassis: {
    flexDirection: 'row',
    backgroundColor: hardwarePalette.einkChassis,
    borderRadius: radius.lg,
    padding: 6,
    borderWidth: 1,
    borderColor: colors.border,
  },
  einkPaper: {
    flex: 1,
    backgroundColor: hardwarePalette.einkBg,
    borderTopLeftRadius: radius.md,
    borderBottomLeftRadius: radius.md,
    borderTopRightRadius: 4,
    borderBottomRightRadius: 4,
    padding: space.md,
    gap: 8,
  },
  einkSpine: {
    width: 22,
    alignItems: 'center',
    justifyContent: 'center',
    borderLeftWidth: 2,
    marginLeft: 4,
  },
  einkSpineText: {
    fontFamily: fonts.monoBold,
    fontSize: 8,
    letterSpacing: 1.2,
    color: colors.muted,
    transform: [{ rotate: '90deg' }],
    width: 44,
    textAlign: 'center',
  },
  einkHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  einkBrand: {
    fontFamily: fonts.monoBold,
    fontSize: 10,
    letterSpacing: 1,
    color: hardwarePalette.einkMuted,
  },
  einkLivePill: {
    backgroundColor: hardwarePalette.einkText,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: radius.pill,
  },
  einkLiveText: {
    fontFamily: fonts.monoBold,
    fontSize: 9,
    color: hardwarePalette.einkBg,
    letterSpacing: 0.6,
  },
  einkMeta: {
    fontFamily: fonts.monoMedium,
    fontSize: 10,
    color: hardwarePalette.einkMuted,
  },
  einkBody: {
    gap: 6,
  },
  einkKicker: {
    fontFamily: fonts.monoBold,
    fontSize: 10,
    letterSpacing: 1.2,
    color: hardwarePalette.einkMuted,
    textTransform: 'uppercase',
  },
  einkWarn: {
    color: '#9A3412',
  },
  einkTitle: {
    fontFamily: fonts.sansBold,
    fontSize: 18,
    color: hardwarePalette.einkText,
  },
  einkSignValue: {
    fontFamily: fonts.monoMedium,
    fontSize: 13,
    lineHeight: 19,
    color: hardwarePalette.einkText,
  },
  einkSub: {
    fontFamily: fonts.mono,
    fontSize: 11,
    color: hardwarePalette.einkMuted,
  },
  einkDivider: {
    height: hairline,
    backgroundColor: hardwarePalette.einkBorder,
    marginVertical: 2,
  },
  einkFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  einkSeed: {
    fontFamily: fonts.sansSemi,
    fontSize: 12,
    color: hardwarePalette.einkText,
    flexShrink: 1,
  },
  einkXfp: {
    fontFamily: fonts.monoBold,
    fontSize: 11,
    color: hardwarePalette.einkMuted,
  },
  einkPp: {
    fontFamily: fonts.monoBold,
    fontSize: 10,
    color: '#92400E',
    backgroundColor: '#FDE68A',
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
    overflow: 'hidden',
  },
  einkFault: {
    fontFamily: fonts.monoBold,
    fontSize: 10,
    color: '#9F1239',
    backgroundColor: '#FECDD3',
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
    overflow: 'hidden',
  },
  einkBtn: {
    borderWidth: 1,
    borderColor: hardwarePalette.einkBorder,
    backgroundColor: hardwarePalette.einkSurface,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.sm,
  },
  einkBtnText: {
    fontFamily: fonts.monoBold,
    fontSize: 11,
    color: hardwarePalette.einkText,
  },

  // OLED (Nano X / S Plus / Gen5 / Classic)
  oledChassis: {
    backgroundColor: hardwarePalette.oledChassis,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 8,
    gap: 6,
  },
  oledTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
  },
  oledHwButton: {
    width: 24,
    height: 5,
    borderRadius: 3,
    backgroundColor: colors.border,
  },
  oledChassisLabel: {
    fontFamily: fonts.mono,
    fontSize: 9,
    letterSpacing: 1,
    color: colors.muted,
  },
  oledScreen: {
    backgroundColor: hardwarePalette.oledBg,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: hardwarePalette.oledBorder,
    padding: space.md,
    gap: 6,
  },
  oledRowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  oledAccentText: {
    fontFamily: fonts.monoBold,
    fontSize: 10,
    letterSpacing: 1,
    color: hardwarePalette.oledAccent,
  },
  oledStatus: {
    fontFamily: fonts.monoBold,
    fontSize: 10,
    color: hardwarePalette.oledMuted,
  },
  oledMain: {
    fontFamily: fonts.monoBold,
    fontSize: 14,
    color: hardwarePalette.oledText,
  },
  oledSignBody: {
    fontFamily: fonts.mono,
    fontSize: 13,
    lineHeight: 19,
    color: hardwarePalette.oledText,
  },
  oledMuted: {
    fontFamily: fonts.mono,
    fontSize: 11,
    color: hardwarePalette.oledMuted,
    flexShrink: 1,
  },
  oledPp: {
    fontFamily: fonts.monoBold,
    fontSize: 10,
    color: colors.warn,
    borderWidth: hairline,
    borderColor: colors.warn,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
  },
  oledFault: {
    fontFamily: fonts.monoBold,
    fontSize: 10,
    color: colors.danger,
    borderWidth: hairline,
    borderColor: colors.danger,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
  },
  oledNavBtn: {
    borderWidth: hairline,
    borderColor: colors.border,
    backgroundColor: colors.card,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.sm,
  },
  oledNavText: {
    fontFamily: fonts.monoBold,
    fontSize: 11,
    color: colors.accent,
  },

  // Color Touch (Safe 7 / Safe 5 / OneKey Pro)
  touchChassis: {
    backgroundColor: hardwarePalette.touchBg,
    borderRadius: radius.lg,
    borderWidth: 1,
    overflow: 'hidden',
  },
  touchHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.md,
    paddingVertical: 8,
    backgroundColor: hardwarePalette.touchSurface,
    borderBottomWidth: hairline,
  },
  ledDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  touchBrand: {
    fontFamily: fonts.monoBold,
    fontSize: 11,
    letterSpacing: 0.8,
    textTransform: 'uppercase',
  },
  touchMeta: {
    fontFamily: fonts.mono,
    fontSize: 11,
    color: hardwarePalette.touchMuted,
    flexShrink: 1,
  },
  touchBody: {
    padding: space.md,
    gap: 8,
  },
  touchTitle: {
    fontFamily: fonts.sansSemi,
    fontSize: 15,
    color: hardwarePalette.touchText,
  },
  touchKicker: {
    fontFamily: fonts.monoBold,
    fontSize: 10,
    letterSpacing: 1.2,
    color: colors.accent,
    textTransform: 'uppercase',
  },
  touchValue: {
    fontFamily: fonts.mono,
    fontSize: 13,
    lineHeight: 19,
    color: hardwarePalette.touchText,
  },
  badgeCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  pagerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
    gap: 8,
  },
  btnOff: {
    opacity: 0.35,
  },
});
