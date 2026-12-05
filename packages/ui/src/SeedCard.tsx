import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { SeedSlot } from '@cws/contracts';
import { colors, fonts, hairline, radius, space } from './theme';

type Props = {
  slot: SeedSlot;
  selected?: boolean;
  isDefault?: boolean;
  badge?: string;
  testVectorLabel?: string;
  onPress?: () => void;
  onDelete?: () => void;
  onDefault?: () => void;
  onRename?: () => void;
  defaultLabel?: string;
  renameLabel?: string;
  deleteIcon?: ReactNode;
  children?: ReactNode;
};

export function backupBadge(slot: SeedSlot): string {
  if (slot.backup === 'raw-seed') {
    return 'RAW BIP-32';
  }
  const kind = (slot.backup ?? 'bip39').toUpperCase();
  if (slot.backup === 'slip39' && slot.shares) {
    if (slot.shares.groupThreshold && slot.shares.groups && slot.shares.groups.length > 1) {
      return `${kind} ${slot.shares.groupThreshold}/${slot.shares.groups.length}G · ${slot.wordCount}W`;
    }
    return `${kind} ${slot.shares.threshold}-of-${slot.shares.count} · ${slot.wordCount}W`;
  }
  const lang = slot.wordlist && slot.wordlist !== 'en' ? ` · ${slot.wordlist.toUpperCase()}` : '';
  return `${kind} ${slot.wordCount}W${lang}`;
}

export function SeedCard({
  slot,
  selected,
  isDefault,
  badge,
  testVectorLabel = 'PUBLIC TEST VECTOR',
  onPress,
  onDelete,
  onDefault,
  onRename,
  defaultLabel = 'Default',
  renameLabel = 'Rename',
  deleteIcon,
  children,
}: Props) {
  const meta = badge ?? backupBadge(slot);
  return (
    <View style={[styles.card, selected && styles.selected]}>
      <View style={styles.row}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${slot.label}, ${meta}`}
          accessibilityState={{ selected: !!selected }}
          onPress={onPress}
          style={styles.copy}
        >
          <View style={styles.labelRow}>
            {slot.color?.startsWith('#') ? (
              <View style={[styles.swatch, { backgroundColor: slot.color }]} />
            ) : null}
            {slot.color && !slot.color.startsWith('#') ? (
              <Text style={styles.emoji}>{slot.color}</Text>
            ) : null}
            <Text style={styles.label} numberOfLines={1}>
              {slot.label}
            </Text>
            {isDefault ? (
              <View style={styles.defaultPill}>
                <Text style={styles.defaultPillText}>{defaultLabel}</Text>
              </View>
            ) : null}
          </View>
          <View style={styles.metaRow}>
            <Text style={styles.meta}>{meta}</Text>
            {slot.xfp ? <Text style={styles.xfp}>XFP {slot.xfp}</Text> : null}
            {slot.vaultEnvelope === 2 ? <Text style={styles.sealed}>AES-GCM</Text> : null}
            {slot.unsafeTestVector ? (
              <Text style={styles.unsafeBadge}>{testVectorLabel}</Text>
            ) : null}
          </View>
        </Pressable>

        <View style={styles.actions}>
          {onRename ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${renameLabel} ${slot.label}`}
              onPress={onRename}
              hitSlop={8}
              style={styles.iconBtn}
            >
              <Text style={styles.rename}>✎</Text>
            </Pressable>
          ) : null}
          {onDefault ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={defaultLabel}
              onPress={onDefault}
              hitSlop={8}
              style={styles.iconBtn}
            >
              <Text style={[styles.star, isDefault && styles.starOn]}>{isDefault ? '★' : '☆'}</Text>
            </Pressable>
          ) : null}
          {onDelete ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Delete ${slot.label}`}
              onPress={onDelete}
              hitSlop={8}
              style={styles.iconBtn}
            >
              {deleteIcon ?? <Text style={styles.delete}>Delete</Text>}
            </Pressable>
          ) : null}
        </View>
      </View>
      {selected && children ? <View style={styles.inspector}>{children}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderWidth: hairline,
    borderRadius: radius.md,
    padding: space.md,
  },
  selected: {
    borderColor: colors.borderStrong,
    backgroundColor: colors.bgElevated,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
  },
  copy: {
    flex: 1,
    gap: 5,
  },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  swatch: {
    width: 9,
    height: 9,
    borderRadius: 3,
    backgroundColor: colors.ok,
  },
  emoji: {
    fontSize: 14,
  },
  label: {
    color: colors.text,
    fontFamily: fonts.sansSemi,
    fontSize: 15,
    flexShrink: 1,
  },
  defaultPill: {
    backgroundColor: colors.okDim,
    borderWidth: hairline,
    borderColor: colors.ok,
    borderRadius: radius.pill,
    paddingHorizontal: 7,
    paddingVertical: 1,
  },
  defaultPillText: {
    color: colors.ok,
    fontFamily: fonts.monoMedium,
    fontSize: 9,
    letterSpacing: 0.5,
    textTransform: 'uppercase',
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  meta: {
    color: colors.muted,
    fontFamily: fonts.mono,
    fontSize: 11,
  },
  xfp: {
    color: colors.accent,
    fontFamily: fonts.monoMedium,
    fontSize: 10,
    backgroundColor: colors.accentDim,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
    overflow: 'hidden',
  },
  sealed: {
    color: colors.ok,
    fontFamily: fonts.mono,
    fontSize: 9,
    borderWidth: hairline,
    borderColor: colors.border,
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 4,
  },
  unsafeBadge: {
    color: colors.warn,
    fontFamily: fonts.monoBold,
    fontSize: 9,
    backgroundColor: colors.warnDim,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
    overflow: 'hidden',
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  iconBtn: {
    minWidth: 32,
    minHeight: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rename: {
    color: colors.muted,
    fontSize: 15,
  },
  delete: {
    color: colors.danger,
    fontFamily: fonts.monoMedium,
    fontSize: 11,
  },
  star: {
    color: colors.muted,
    fontSize: 17,
  },
  starOn: {
    color: colors.warn,
  },
  inspector: {
    marginTop: space.md,
    paddingTop: space.md,
    borderTopWidth: hairline,
    borderTopColor: colors.border,
  },
});
