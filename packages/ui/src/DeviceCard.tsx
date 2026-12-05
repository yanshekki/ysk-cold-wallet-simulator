import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { bleAdvertiseName, type DeviceModel } from '@cws/contracts';
import { BRAND_LABEL, brandColor, colors, fonts, hairline, radius, space } from './theme';

type Props = {
  model: DeviceModel;
  selected?: boolean;
  enabled?: boolean;
  badge?: string;
  onSelect: () => void;
  onCopyUuid?: () => void;
  onCopyName?: () => void;
  onCopyPeripheralId?: () => void;
  localName?: string;
  localNameLabel?: string;
  serviceUuidLabel?: string;
  copyNameLabel?: string;
  copyUuidLabel?: string;
  peripheralId?: string;
  peripheralIdLabel?: string;
  peripheralIdHint?: string;
  copyPeripheralIdLabel?: string;
  children?: ReactNode;
};

export function DeviceCard({
  model,
  selected,
  enabled = true,
  badge,
  onSelect,
  onCopyUuid,
  onCopyName,
  onCopyPeripheralId,
  localName,
  localNameLabel = 'Local name',
  serviceUuidLabel = 'Service UUID',
  copyNameLabel = 'Copy name',
  copyUuidLabel = 'Copy UUID',
  peripheralId,
  peripheralIdLabel = 'Device id',
  peripheralIdHint,
  copyPeripheralIdLabel = 'Copy device id',
  children,
}: Props) {
  const rail = brandColor(model.brand);

  return (
    <View
      style={[
        styles.card,
        selected && styles.selected,
        selected && { borderLeftColor: rail, borderLeftWidth: 3 },
        !enabled && styles.disabled,
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={model.name}
        accessibilityState={{ disabled: !enabled, selected: !!selected }}
        testID={`device-model-${model.id}`}
        disabled={!enabled}
        onPress={onSelect}
        style={styles.hit}
      >
        <View style={styles.head}>
          <View style={styles.brandRow}>
            <View style={[styles.brandDot, { backgroundColor: rail }]} />
            <Text style={[styles.brand, { color: rail }]}>{BRAND_LABEL[model.brand]}</Text>
          </View>
          <Text style={styles.protocol}>{model.protocol}</Text>
        </View>
        <Text style={styles.name}>{model.name}</Text>
        {badge ? <Text style={styles.badge}>{badge}</Text> : null}
      </Pressable>
      {selected && enabled ? (
        <View style={styles.bezel}>
          <View style={styles.metaGrid}>
            <View style={styles.metaCell}>
              <Text style={styles.meta}>{localNameLabel}</Text>
              <Text style={styles.mono}>{localName ?? bleAdvertiseName(model)}</Text>
            </View>
            <View style={styles.metaCell}>
              <Text style={styles.meta}>{peripheralIdLabel}</Text>
              <Text style={styles.mono} selectable testID="device-peripheral-id">
                {peripheralId || '—'}
              </Text>
            </View>
          </View>
          <Text style={styles.meta}>{serviceUuidLabel}</Text>
          <Text style={styles.mono} selectable>
            {model.serviceUUID}
          </Text>
          {!peripheralId && peripheralIdHint ? (
            <Text style={styles.hint} testID="device-peripheral-id-hint">
              {peripheralIdHint}
            </Text>
          ) : null}
          <View style={styles.copies}>
            {onCopyName ? (
              <Pressable
                testID="device-copy-name"
                accessibilityRole="button"
                onPress={onCopyName}
                hitSlop={6}
                style={styles.copyPill}
              >
                <Text style={styles.copy}>{copyNameLabel}</Text>
              </Pressable>
            ) : null}
            {onCopyUuid ? (
              <Pressable
                testID="device-copy-uuid"
                accessibilityRole="button"
                onPress={onCopyUuid}
                hitSlop={6}
                style={styles.copyPill}
              >
                <Text style={styles.copy}>{copyUuidLabel}</Text>
              </Pressable>
            ) : null}
            {peripheralId && onCopyPeripheralId ? (
              <Pressable
                testID="device-copy-peripheral-id"
                accessibilityRole="button"
                accessibilityLabel={copyPeripheralIdLabel}
                onPress={onCopyPeripheralId}
                hitSlop={6}
                style={styles.copyPill}
              >
                <Text style={styles.copy}>{copyPeripheralIdLabel}</Text>
              </Pressable>
            ) : null}
          </View>
          {children}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderWidth: hairline,
    borderRadius: radius.md,
    overflow: 'hidden',
  },
  selected: {
    borderColor: colors.borderStrong,
    backgroundColor: colors.bgElevated,
  },
  disabled: {
    opacity: 0.45,
  },
  hit: {
    padding: space.md,
    gap: 4,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  brandDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  brand: {
    fontFamily: fonts.monoMedium,
    fontSize: 10,
    letterSpacing: 1.2,
    textTransform: 'uppercase',
  },
  name: {
    color: colors.text,
    fontFamily: fonts.sansSemi,
    fontSize: 16,
  },
  protocol: {
    color: colors.muted,
    fontFamily: fonts.mono,
    fontSize: 10,
    backgroundColor: colors.bg,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: radius.sm,
    overflow: 'hidden',
  },
  badge: {
    marginTop: 2,
    color: colors.warn,
    fontFamily: fonts.monoMedium,
    fontSize: 10,
  },
  bezel: {
    borderTopWidth: hairline,
    borderTopColor: colors.border,
    padding: space.md,
    gap: 8,
  },
  metaGrid: {
    flexDirection: 'row',
    gap: space.md,
    flexWrap: 'wrap',
  },
  metaCell: {
    flex: 1,
    minWidth: 130,
    gap: 2,
  },
  meta: {
    color: colors.muted,
    fontFamily: fonts.mono,
    fontSize: 10,
    letterSpacing: 1,
    textTransform: 'uppercase',
  },
  mono: {
    color: colors.text,
    fontFamily: fonts.mono,
    fontSize: 12,
  },
  hint: {
    color: colors.muted,
    fontFamily: fonts.sans,
    fontSize: 12,
    lineHeight: 17,
  },
  copies: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 2,
  },
  copyPill: {
    borderWidth: hairline,
    borderColor: colors.border,
    backgroundColor: colors.bg,
    borderRadius: radius.sm,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  copy: {
    color: colors.accent,
    fontFamily: fonts.monoMedium,
    fontSize: 11,
  },
});
