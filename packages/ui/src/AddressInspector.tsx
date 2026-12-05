import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { secretInputProps } from './secretInput';
import { colors, fonts, hairline, radius, space } from './theme';

export type InspectRow = {
  id: string;
  label: string;
  path: string;
  address: string;
  xpub?: string;
  accountPath?: string;
};

type Props = {
  rows: InspectRow[];
  passphrase?: string;
  onPassphrase?: (value: string) => void;
  onCopy: (value: string) => void;
  warning?: string | null;
  hint?: string;
  title?: string;
  copyAddressLabel?: string;
  copyPathLabel?: string;
  copyXpubLabel?: string;
  copyIcon?: ReactNode;
  createIcon?: ReactNode;
  passphrasePlaceholder?: string;
  showCreateNear?: boolean;
  onCreateNear?: () => void;
};

export function AddressInspector({
  rows,
  passphrase = '',
  onPassphrase,
  onCopy,
  warning,
  hint,
  title,
  copyAddressLabel = 'Address',
  copyPathLabel = 'Path',
  copyXpubLabel = 'xpub',
  copyIcon,
  createIcon,
  passphrasePlaceholder = 'Passphrase preview (RAM only)',
  showCreateNear = false,
  onCreateNear,
}: Props) {
  return (
    <View style={styles.box}>
      {title ? <Text style={styles.title}>{title}</Text> : null}
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}
      {onPassphrase ? (
        <TextInput
          {...secretInputProps}
          value={passphrase}
          onChangeText={onPassphrase}
          placeholder={passphrasePlaceholder}
          placeholderTextColor={colors.muted}
          accessibilityLabel={passphrasePlaceholder}
          secureTextEntry
          autoCapitalize="none"
          textContentType="oneTimeCode"
          style={styles.input}
        />
      ) : null}
      {warning ? (
        <View style={styles.warningBox}>
          <Text style={styles.warning}>{warning}</Text>
        </View>
      ) : null}
      {rows.map((row) => {
        const nearCreate = row.id === 'near' && showCreateNear && onCreateNear;
        const xpubKind = row.xpub?.slice(0, 4) ?? copyXpubLabel;
        return (
          <Pressable
            key={row.id}
            testID={`inspect-${row.id}`}
            accessibilityRole="button"
            accessibilityLabel={`Copy ${row.label}`}
            onPress={() => onCopy(row.address)}
            style={styles.row}
          >
            <View style={styles.rowHead}>
              <Text style={styles.label}>{row.label}</Text>
              <View style={styles.copyHit}>
                {nearCreate ? (
                  <Pressable
                    testID="vault-near-create"
                    accessibilityRole="button"
                    accessibilityLabel="Derive NEAR account"
                    onPress={onCreateNear}
                    hitSlop={8}
                    style={styles.pillHit}
                  >
                    {createIcon ?? <Text style={styles.plus}>+ NEAR</Text>}
                  </Pressable>
                ) : null}
                <Pressable
                  accessibilityRole="button"
                  onPress={() => onCopy(row.address)}
                  hitSlop={6}
                  style={styles.pillHit}
                >
                  <Text style={styles.pillText}>{copyAddressLabel}</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => onCopy(row.path)}
                  hitSlop={6}
                  style={styles.pillHit}
                >
                  {copyIcon ?? <Text style={styles.pillTextMuted}>{copyPathLabel}</Text>}
                </Pressable>
                {row.xpub ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => onCopy(row.xpub!)}
                    hitSlop={6}
                    style={styles.pillHit}
                  >
                    <Text style={styles.pillTextAccent}>{xpubKind}</Text>
                  </Pressable>
                ) : null}
              </View>
            </View>
            <Text style={styles.path}>{row.path}</Text>
            <Text style={styles.address} selectable>
              {row.address}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    marginTop: space.sm,
    gap: space.sm,
  },
  title: {
    color: colors.muted,
    fontFamily: fonts.monoMedium,
    fontSize: 10,
    letterSpacing: 1.4,
    textTransform: 'uppercase',
  },
  hint: {
    color: colors.muted,
    fontFamily: fonts.sans,
    fontSize: 12,
    lineHeight: 18,
  },
  warningBox: {
    backgroundColor: colors.warnDim,
    borderLeftWidth: 3,
    borderLeftColor: colors.warn,
    borderRadius: radius.sm,
    paddingHorizontal: space.sm,
    paddingVertical: 6,
  },
  warning: {
    color: colors.warn,
    fontFamily: fonts.sansMedium,
    fontSize: 12,
    lineHeight: 18,
  },
  input: {
    borderWidth: hairline,
    borderColor: colors.borderStrong,
    backgroundColor: colors.bg,
    borderRadius: radius.sm,
    color: colors.text,
    fontFamily: fonts.mono,
    paddingHorizontal: space.md,
    minHeight: 42,
  },
  row: {
    borderWidth: hairline,
    borderColor: colors.border,
    borderRadius: radius.sm,
    padding: space.sm + 2,
    gap: 4,
    backgroundColor: colors.bg,
  },
  rowHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  copyHit: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  pillHit: {
    minHeight: 26,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 4,
    borderWidth: hairline,
    borderColor: colors.border,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  plus: {
    color: colors.ok,
    fontFamily: fonts.monoBold,
    fontSize: 10,
  },
  pillText: {
    color: colors.ok,
    fontFamily: fonts.monoMedium,
    fontSize: 10,
  },
  pillTextMuted: {
    color: colors.muted,
    fontFamily: fonts.monoMedium,
    fontSize: 10,
  },
  pillTextAccent: {
    color: colors.accent,
    fontFamily: fonts.monoBold,
    fontSize: 10,
  },
  label: {
    color: colors.text,
    fontFamily: fonts.sansSemi,
    fontSize: 13,
  },
  path: {
    color: colors.muted,
    fontFamily: fonts.mono,
    fontSize: 11,
  },
  address: {
    color: colors.ok,
    fontFamily: fonts.mono,
    fontSize: 12,
  },
});
