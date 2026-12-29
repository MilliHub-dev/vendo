import { Image } from 'expo-image';
import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import { Text } from '@/components/ui';
import { shopKinds, type ShopKind } from '@/lib/shop-kinds';
import { useTheme } from '@/theme';

/**
 * The coloured backdrop behind a shop kind: a soft diagonal gradient, two
 * large rings of the kind's accent and a scatter of dots. Fills its parent.
 */
export function KindBackdrop({ kind, id }: { kind: ShopKind; id: string }) {
  const { scheme } = useTheme();
  const k = shopKinds[kind];
  const dark = scheme === 'dark';
  const base = dark ? k.tintDark : k.tint;
  const accent = dark ? k.accentDark : k.accent;
  const dots = [
    [8, 18], [16, 30], [24, 12], [34, 26], [12, 46], [44, 14], [56, 36], [28, 58], [68, 20], [48, 70],
  ];
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="xMidYMid slice">
        <Defs>
          <LinearGradient id={`g-${id}`} x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor={base} />
            <Stop offset="1" stopColor={accent} stopOpacity={dark ? 0.55 : 0.32} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100" height="100" fill={base} />
        <Rect x="0" y="0" width="100" height="100" fill={`url(#g-${id})`} />
        <Circle cx="88" cy="40" r="34" fill={accent} opacity={dark ? 0.28 : 0.18} />
        <Circle cx="88" cy="40" r="44" fill="none" stroke={accent} strokeWidth="0.8" opacity={0.35} />
        <Circle cx="6" cy="104" r="22" fill={accent} opacity={0.12} />
        {dots.map(([x, y]) => (
          <Circle key={`${x}-${y}`} cx={x} cy={y} r="0.9" fill={accent} opacity={0.4} />
        ))}
      </Svg>
    </View>
  );
}

/** The kind's picture: a cut-out photo on a white plate, or its emoji. */
export function KindArt({ kind, size }: { kind: ShopKind; size: number }) {
  const { colors } = useTheme();
  const k = shopKinds[kind];
  if (!k.image) {
    return (
      <Text style={{ fontSize: size * 0.8, lineHeight: size }} maxFontSizeMultiplier={1}>
        {k.emoji}
      </Text>
    );
  }
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <View
        style={[
          styles.plate,
          { width: size, height: size, borderRadius: size / 2, backgroundColor: colors.surface, borderColor: colors.surfaceAlt, shadowColor: colors.heading },
        ]}
      />
      <Image source={k.image} contentFit="contain" style={{ width: size * 0.84, height: size * 0.84 }} accessibilityIgnoresInvertColors />
    </View>
  );
}

const styles = StyleSheet.create({
  plate: { position: 'absolute', borderWidth: 6, shadowOpacity: 0.14, shadowRadius: 14, shadowOffset: { width: 0, height: 8 }, elevation: 6 },
});
