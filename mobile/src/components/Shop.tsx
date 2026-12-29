import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { Minus, Plus, ShoppingBag } from 'lucide-react-native';
import { Platform, Pressable, ScrollView, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { Keyframe, LinearTransition } from 'react-native-reanimated';

import type { MenuItem } from '@/api/types';
import { Text } from '@/components/ui';
import { cartCount, cartSubtotal, type CartLine } from '@/lib/cart';
import { formatNaira } from '@/lib/money';
import { useCart } from '@/store/cart';
import { radius, shadows, spacing, useTheme } from '@/theme';

/** A product photo with its background cut out, or the emoji placeholder when there's no photo yet. */
export function FoodImage({ uri, emoji, size, style }: { uri?: string; emoji?: string; size: number; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }, style]}>
      {uri ? (
        <Image source={{ uri }} style={StyleSheet.absoluteFill} contentFit="contain" transition={150} recyclingKey={uri} accessible={false} />
      ) : (
        <Text style={{ fontSize: size * 0.62, lineHeight: size * 0.8 }} maxFontSizeMultiplier={1}>
          {emoji ?? '🍽️'}
        </Text>
      )}
    </View>
  );
}

/** The bag button in the top bar, with the number of items in the cart. */
export function BagButton() {
  const { colors } = useTheme();
  const router = useRouter();
  const count = useCart((s) => cartCount(s.lines));
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`Cart, ${count} items`} onPress={() => router.push('/cart')} style={[styles.round, { backgroundColor: colors.surface }]}>
      <ShoppingBag size={20} color={colors.heading} />
      {count > 0 ? (
        <Animated.View key={count} entering={pop} style={[styles.bagBadge, { backgroundColor: colors.heading }]}>
          <Text variant="caption" style={{ color: colors.bg, fontSize: 10, lineHeight: 13 }} maxFontSizeMultiplier={1}>
            {count}
          </Text>
        </Animated.View>
      ) : null}
    </Pressable>
  );
}

const pop = new Keyframe({ 0: { transform: [{ scale: 0.3 }] }, 60: { transform: [{ scale: 1.25 }] }, 100: { transform: [{ scale: 1 }] } }).duration(380);

/** Round category chips with a picture, like "Grill · Burgers · Wraps". */
export function CategoryChips({ categories, value, onChange, pictureOf }: { categories: string[]; value: string; onChange: (c: string) => void; pictureOf: (c: string) => { uri?: string; emoji?: string } }) {
  const { colors } = useTheme();
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
      {['All', ...categories].map((c) => {
        const on = c === value;
        const pic = c === 'All' ? { emoji: '✨' } : pictureOf(c);
        return (
          <Pressable key={c} accessibilityRole="tab" accessibilityState={{ selected: on }} onPress={() => onChange(c)} style={styles.chip}>
            <View style={[styles.chipPic, { backgroundColor: on ? colors.heading : colors.surface }, !on && shadows.card]}>
              <FoodImage uri={pic.uri} emoji={pic.emoji} size={38} />
            </View>
            <Text variant="caption" color={on ? 'heading' : 'muted'} numberOfLines={1} style={{ maxWidth: 72 }}>
              {c}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

/** A dish in the 2-column menu grid. Tapping opens the plate. */
export function DishCard({ item, width, disabled, onPress }: { item: MenuItem; width: number; disabled?: boolean; onPress: () => void }) {
  const { colors } = useTheme();
  const off = disabled || !item.isAvailable;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${item.name}, ${formatNaira(item.priceKobo)}${item.isAvailable ? '' : ', sold out'}`}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => [styles.card, shadows.card, { width, backgroundColor: colors.surface }, off && { opacity: 0.5 }, pressed && { transform: [{ scale: 0.97 }] }]}>
      <FoodImage uri={item.imageUrl} emoji={item.emoji} size={width - spacing.lg * 2} style={{ alignSelf: 'center', height: (width - spacing.lg * 2) * 0.78 }} />
      <View style={{ gap: 2 }}>
        <Text variant="bodyMedium" color="heading" numberOfLines={1}>
          {item.name}
        </Text>
        <Text variant="caption" color="subtle" numberOfLines={1}>
          {item.isAvailable ? item.category : 'Sold out'}
        </Text>
      </View>
      <Text variant="bodyMedium" color="heading">
        {(item.optionGroups ?? []).some((g) => g.min > 0 && g.options.some((o) => o.priceKobo > 0)) ? 'From ' : ''}
        {formatNaira(item.priceKobo)}
      </Text>
    </Pressable>
  );
}

/** A product in a grocery or pharmacy grid, with add and quantity buttons. */
export function ProductCard({ item, width, quantity, disabled, onAdd, onRemove, onPress }: { item: MenuItem; width: number; quantity: number; disabled?: boolean; onAdd: () => void; onRemove: () => void; onPress: () => void }) {
  const { colors } = useTheme();
  const off = disabled || !item.isAvailable;
  return (
    <View style={[styles.card, shadows.card, { width, backgroundColor: colors.surface }, off && { opacity: 0.5 }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={`${item.name} details`} disabled={off} onPress={onPress} style={{ gap: spacing.sm }}>
        <FoodImage uri={item.imageUrl} emoji={item.emoji} size={width - spacing.lg * 2} style={{ alignSelf: 'center', height: (width - spacing.lg * 2) * 0.72 }} />
        <Text variant="bodyMedium" color="heading" numberOfLines={2} style={{ minHeight: 40 }}>
          {item.name}
        </Text>
      </Pressable>
      <View style={styles.rowBetween}>
        <Text variant="bodyMedium" color="heading">
          {formatNaira(item.priceKobo)}
        </Text>
        {quantity > 0 ? (
          <Animated.View layout={LinearTransition} style={[styles.stepper, { backgroundColor: colors.heading }]}>
            <Pressable accessibilityRole="button" accessibilityLabel={`Remove one ${item.name}`} onPress={onRemove} hitSlop={6} style={styles.stepBtn}>
              <Minus size={14} color={colors.bg} />
            </Pressable>
            <Text variant="smallMedium" style={{ color: colors.bg, minWidth: 14, textAlign: 'center' }}>
              {quantity}
            </Text>
            <Pressable accessibilityRole="button" accessibilityLabel={`Add another ${item.name}`} onPress={onAdd} hitSlop={6} style={styles.stepBtn}>
              <Plus size={14} color={colors.bg} />
            </Pressable>
          </Animated.View>
        ) : (
          <Pressable accessibilityRole="button" accessibilityLabel={`Add ${item.name}`} disabled={off} onPress={onAdd} hitSlop={6} style={[styles.add, { backgroundColor: colors.heading }]}>
            <Plus size={18} color={colors.bg} />
          </Pressable>
        )}
      </View>
    </View>
  );
}

// where products sit inside the basket, as fractions of the trolley size (back row first)
// where products sit, as fractions of the basket's width and height:
// the back row first, so the front row is drawn over it
const basketSlots = [
  { x: 0.33, y: 0.41, r: -8 },
  { x: 0.53, y: 0.38, r: 5 },
  { x: 0.72, y: 0.42, r: 9 },
  { x: 0.42, y: 0.49, r: 4 },
  { x: 0.63, y: 0.5, r: -7 },
  { x: 0.25, y: 0.5, r: -4 },
]
/** the basket picture is 520 × 498; its front rim is just over halfway down */
const BASKET_RATIO = 498 / 520;
const RIM = 0.555;
const basket = require('../../assets/images/basket.webp');

const drop = new Keyframe({
  0: { opacity: 0, transform: [{ translateY: -180 }, { scale: 0.7 }, { rotate: '0deg' }] },
  55: { opacity: 1, transform: [{ translateY: 10 }, { scale: 1.05 }, { rotate: '0deg' }] },
  80: { opacity: 1, transform: [{ translateY: -6 }, { scale: 1 }, { rotate: '0deg' }] },
  100: { opacity: 1, transform: [{ translateY: 0 }, { scale: 1 }, { rotate: '0deg' }] },
}).duration(650);

/**
 * The open basket at the top of a grocery or pharmacy. Products drop in as
 * they're added: the basket is drawn behind them and its front wall again
 * in front, so they sit inside it.
 */
export function Basket({ lines, size }: { lines: CartLine[]; size: number }) {
  const { colors } = useTheme();
  const height = size * BASKET_RATIO;
  const thumb = size * 0.3;
  // the most recent products, one picture per line
  const shown = lines.slice(-basketSlots.length);
  const count = cartCount(lines);
  const at = (i: number) => {
    const slot = basketSlots[i];
    return { left: slot.x * size - thumb / 2, top: slot.y * height - thumb / 2, transform: [{ rotate: `${slot.r}deg` }] };
  };
  return (
    <View style={{ alignItems: 'center', gap: spacing.sm }}>
      <View style={{ width: size, height }}>
        <Image source={basket} contentFit="contain" style={StyleSheet.absoluteFill} accessibilityIgnoresInvertColors />
        {shown.map((line, i) => (
          <View key={line.key} pointerEvents="none" style={[styles.slot, at(i)]}>
            {/* the web build freezes a drop that starts while the page is scrolled, so phones only */}
            <Animated.View entering={Platform.OS === 'web' ? undefined : drop}>
              <FoodImage uri={line.imageUrl} emoji={line.emoji} size={thumb} />
            </Animated.View>
          </View>
        ))}
        {/* the front wall, over the products */}
        <View pointerEvents="none" style={[styles.front, { top: height * RIM, height: height * (1 - RIM) }]}>
          <Image source={basket} contentFit="contain" style={{ position: 'absolute', left: 0, top: -height * RIM, width: size, height }} accessibilityIgnoresInvertColors />
        </View>
        {shown.map((line, i) =>
          line.quantity > 1 ? (
            <View key={line.key} pointerEvents="none" style={[styles.slot, at(i), { width: thumb, height: thumb, transform: [] }]}>
              <View style={[styles.qty, { backgroundColor: colors.heading }]}>
                <Text variant="caption" style={{ color: colors.bg, fontSize: 10, lineHeight: 13 }} maxFontSizeMultiplier={1}>
                  ×{line.quantity}
                </Text>
              </View>
            </View>
          ) : null,
        )}
      </View>
      <Text variant="smallMedium" color={count ? 'heading' : 'subtle'}>
        {count ? `${count} item${count === 1 ? '' : 's'} · ${formatNaira(cartSubtotal(lines))}` : 'Your basket is empty. Tap + to add products.'}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  round: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  bagBadge: { position: 'absolute', top: 4, right: 4, minWidth: 17, height: 17, paddingHorizontal: 3, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  chips: { paddingHorizontal: spacing.lg, gap: spacing.md, paddingVertical: spacing.xs },
  chip: { alignItems: 'center', gap: 4 },
  chipPic: { width: 58, height: 58, borderRadius: 29, alignItems: 'center', justifyContent: 'center' },
  card: { borderRadius: radius.lg, padding: spacing.lg, gap: spacing.sm },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  add: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  stepper: { flexDirection: 'row', alignItems: 'center', borderRadius: radius.pill, paddingHorizontal: 4, height: 34 },
  stepBtn: { width: 26, height: 26, alignItems: 'center', justifyContent: 'center' },
  qty: { position: 'absolute', right: -4, top: '42%', borderRadius: 8, paddingHorizontal: 4 },
  slot: { position: 'absolute' },
  front: { position: 'absolute', left: 0, right: 0, overflow: 'hidden' },
});
