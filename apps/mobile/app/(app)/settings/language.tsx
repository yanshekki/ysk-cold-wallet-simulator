import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Button, colors, fonts, hairline, radius, space } from '@cws/ui';
import { APP_LANGUAGES, isAppLanguage, useT } from '../../../src/i18n';
import { useAppState } from '../../../src/state/AppState';
import { SettingsScreen } from '../../../src/settings/screen';

export default function LanguageSettingsScreen() {
  const t = useT();
  const { settings, patchSettings } = useAppState();
  const current = APP_LANGUAGES.find((item) => item.id === settings.language)?.label ?? settings.language;

  return (
    <SettingsScreen title={t('settings.language')}>
      <Button testID="language-open" label={current} variant="secondary" onPress={() => undefined} />
      <View style={styles.list}>
        {APP_LANGUAGES.map((item) => {
          const active = item.id === settings.language;
          return (
            <Pressable
              key={item.id}
              testID={`language-${item.id}`}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              onPress={() => {
                if (isAppLanguage(item.id)) {
                  void patchSettings({ language: item.id });
                }
              }}
              style={[styles.row, active && styles.rowOn]}
            >
              <Text style={[styles.label, active && styles.labelOn]}>{item.label}</Text>
              <Text style={[styles.code, active && styles.codeOn]}>
                {active ? '✓ ' : ''}
                {item.id.toUpperCase()}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </SettingsScreen>
  );
}

const styles = StyleSheet.create({
  list: {
    gap: space.sm,
  },
  row: {
    minHeight: 48,
    borderWidth: hairline,
    borderColor: colors.border,
    borderRadius: radius.md,
    backgroundColor: colors.card,
    paddingHorizontal: space.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  rowOn: {
    borderColor: colors.borderStrong,
    backgroundColor: colors.accentDim,
  },
  label: {
    color: colors.text,
    fontFamily: fonts.sansSemi,
    fontSize: 15,
  },
  labelOn: {
    color: colors.accent,
  },
  code: {
    color: colors.muted,
    fontFamily: fonts.monoMedium,
    fontSize: 11,
  },
  codeOn: {
    color: colors.accent,
  },
});
