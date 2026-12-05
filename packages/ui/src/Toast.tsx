import { StyleSheet, Text, View } from 'react-native';
import { colors, fonts, hairline, radius, space } from './theme';

export function Toast({ message }: { message: string | null }) {
  if (!message) {
    return null;
  }
  return (
    <View pointerEvents="none" style={styles.wrap}>
      <View style={styles.pill}>
        <Text style={styles.text}>{message}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: space.lg,
    right: space.lg,
    bottom: 96,
    alignItems: 'center',
    zIndex: 999,
  },
  pill: {
    backgroundColor: colors.bgElevated,
    borderColor: colors.borderStrong,
    borderWidth: hairline,
    borderRadius: radius.pill,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm + 2,
  },
  text: {
    color: colors.text,
    fontFamily: fonts.monoMedium,
    fontSize: 12,
    letterSpacing: 0.4,
    textAlign: 'center',
  },
});
