import { useLocalSearchParams, useRouter } from 'expo-router';
import { ArrowLeft, Check } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { FadeIn, FadeInDown, Keyframe, useAnimatedStyle, useSharedValue, withSpring, withTiming, ZoomIn, ZoomOut } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useVendor } from '@/api/queries';
import type { OptionGroup } from '@/api/types';
import { BagButton, FoodImage } from '@/components/Shop';
import { Button, IconButton, Text } from '@/components/ui';
import { formatNaira } from '@/lib/money';
import { useAddToCart } from '@/lib/use-add-to-cart';
import { useCart } from '@/store/cart';
import { toast } from '@/store/toast';
import { radius, shadows, spacing, useTheme } from '@/theme';

type Option = OptionGroup['options'][number];

// where extras land on the plate, as fractions of the plate size from its centre
const plateSlots = [
  { x: -0.22, y: -0.17 },
  { x: -0.25, y: 0.15 },
  { x: 0.03, y: 0.27 },
  { x: 0.29, y: 0.19 },
  { x: -0.02, y: -0.29 },
  { x: 0.3, y: -0.22 },
  { x: -0.33, y: -0.01 },
  { x: 0.33, y: 0.0 },
];
// drinks stand beside the plate
const sideSlots = [
  { x: 0.46, y: 0.12 },
  { x: 0.5, y: -0.16 },
  { x: -0.48, y: 0.18 },
];
const isDrinkGroup = (g: OptionGroup) => /drink|beverage|soda|juice/i.test(g.name);

const land = new Keyframe({
  0: { opacity: 0, transform: [{ translateY: -140 }, { scale: 1.3 }] },
  60: { opacity: 1, transform: [{ translateY: 6 }, { scale: 0.95 }] },
  100: { opacity: 1, transform: [{ translateY: 0 }, { scale: 1 }] },
}).duration(520);

/** The plate: pick a size, add sides, drinks and sauces, and watch them land on the plate. */
export default function PlateScreen() {
  const { id, itemId } = useLocalSearchParams<{ id: string; itemId: string }>();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { width } = useWindowDimensions();
  const { data, isPending, isError } = useVendor(id);
  const addToCart = useAddToCart();
  const item = data?.menu.find((m) => m.id === itemId);

  const groups = useMemo(() => item?.optionGroups ?? [], [item]);
  // a required pick-one group (e.g. Quarter / Half / Whole) is shown as the size picker
  const sizeGroup = groups.find((g) => g.min === 1 && g.max === 1);
  const extraGroups = groups.filter((g) => g !== sizeGroup);
  const [pickedSize, setSizeId] = useState<string | undefined>(undefined);
  // start on the portion with no extra charge, or the first one
  const sizeId = pickedSize ?? (sizeGroup ? (sizeGroup.options.find((o) => o.priceKobo === 0) ?? sizeGroup.options[0]).id : undefined);
  const [chosen, setChosen] = useState<Record<string, string[]>>({});
  const [tab, setTab] = useState(0);
  const [hint, setHint] = useState('');
  const [boxing, setBoxing] = useState(false);

  const D = Math.min(width - 96, 300);
  const size = sizeGroup?.options.find((o) => o.id === sizeId);
  const sizeIndex = sizeGroup ? Math.max(0, sizeGroup.options.findIndex((o) => o.id === sizeId)) : 0;
  const extras = extraGroups.flatMap((g) => g.options.filter((o) => chosen[g.id]?.includes(o.id)).map((o) => ({ option: o, drink: isDrinkGroup(g) })));
  const onPlate = extras.filter((e) => !e.drink).slice(0, plateSlots.length);
  const beside = extras.filter((e) => e.drink).slice(0, sideSlots.length);
  const total = (item?.priceKobo ?? 0) + (size?.priceKobo ?? 0) + extras.reduce((sum, e) => sum + e.option.priceKobo, 0);
  const missing = extraGroups.find((g) => (chosen[g.id]?.length ?? 0) < g.min);

  // the main dish moves aside and shrinks a little when extras join it; smaller portions look smaller
  const portion = sizeGroup && sizeGroup.options.length > 1 && !size?.imageUrl ? 0.72 + (0.28 * sizeIndex) / (sizeGroup.options.length - 1) : 1;
  const crowded = onPlate.length > 0;
  const main = useAnimatedStyle(() => ({
    transform: [{ translateX: withSpring(crowded ? D * 0.12 : 0, { damping: 15 }) }, { translateY: withSpring(crowded ? -D * 0.06 : 0, { damping: 15 }) }, { scale: withSpring((crowded ? 0.8 : 1) * portion, { damping: 13 }) }],
  }));
  const packed = useSharedValue(0);
  const plate = useAnimatedStyle(() => ({
    opacity: 1 - packed.value,
    transform: [{ translateY: packed.value * D * 0.45 }, { scale: 1 - packed.value * 0.6 }],
  }));

  if (isPending || isError || !item || !data) {
    return (
      <View style={[styles.center, { backgroundColor: colors.bg }]}>
        {isPending ? <ActivityIndicator color={colors.primary} /> : <Text color="danger">Couldn’t load this dish.</Text>}
        {!isPending ? <Button title="Go back" variant="secondary" onPress={() => router.back()} /> : null}
      </View>
    );
  }
  const { vendor } = data;

  const toggle = (g: OptionGroup, o: Option) => {
    setHint('');
    setChosen((prev) => {
      const now = prev[g.id] ?? [];
      if (now.includes(o.id)) return { ...prev, [g.id]: now.filter((x) => x !== o.id) };
      if (g.max === 1) return { ...prev, [g.id]: [o.id] };
      if (now.length >= g.max) {
        setHint(`You can add up to ${g.max} ${g.name.toLowerCase()}.`);
        return prev;
      }
      return { ...prev, [g.id]: [...now, o.id] };
    });
  };

  const add = () => {
    if (missing) {
      setTab(extraGroups.indexOf(missing));
      setHint(`Choose at least ${missing.min} from ${missing.name}.`);
      return;
    }
    const optionIds = [...(sizeId ? [sizeId] : []), ...extras.map((e) => e.option.id)];
    // another vendor's cart: ask first, without the animation
    if (useCart.getState().wouldReplace(item.vendorId)) return addToCart(item, vendor.name, { optionIds });
    setBoxing(true);
    packed.value = withTiming(1, { duration: 520 });
    setTimeout(() => {
      addToCart(item, vendor.name, { optionIds });
      toast({ title: 'Added to your bag', message: `${size ? `${size.name} ` : ''}${item.name}${extras.length ? ` + ${extras.length} extra${extras.length === 1 ? '' : 's'}` : ''}`, emoji: '🥡' });
      router.back();
    }, 1100);
  };

  const group = extraGroups[tab];
  const pickedCount = extras.length;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={[styles.topBar, { paddingTop: insets.top + spacing.sm }]}>
        <IconButton icon={ArrowLeft} label="Back" onPress={() => router.back()} />
        <Text variant="bodyMedium" color="heading" numberOfLines={1} style={{ flex: 1, textAlign: 'center' }}>
          {item.name}
        </Text>
        <BagButton />
      </View>

      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: insets.bottom + 110 }}>
        {/* the plate */}
        <View style={[styles.stage, { height: D + spacing.xxl }]}>
          <Animated.View style={[{ width: D, height: D }, plate]}>
            <View style={[styles.plate, shadows.raised, { width: D, height: D, borderRadius: D / 2, backgroundColor: colors.surface }]}>
              <View style={{ width: D * 0.74, height: D * 0.74, borderRadius: D * 0.37, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.bg }} />
            </View>
            <Animated.View style={[styles.layer, main]} pointerEvents="none">
              <Animated.View key={size?.imageUrl ?? 'main'} entering={land}>
                <FoodImage uri={size?.imageUrl ?? item.imageUrl} emoji={item.emoji} size={D * 0.62} />
              </Animated.View>
            </Animated.View>
            {onPlate.map((e, i) => (
              <Animated.View key={e.option.id} entering={land} exiting={ZoomOut.duration(180)} pointerEvents="none" style={[styles.extra, { width: D * 0.3, height: D * 0.3, left: D / 2 + plateSlots[i].x * D - D * 0.15, top: D / 2 + plateSlots[i].y * D - D * 0.15 }]}>
                <ExtraPicture option={e.option} size={D * 0.3} />
              </Animated.View>
            ))}
            {beside.map((e, i) => (
              <Animated.View key={e.option.id} entering={land} exiting={ZoomOut.duration(180)} pointerEvents="none" style={[styles.extra, { width: D * 0.36, height: D * 0.36, left: D / 2 + sideSlots[i].x * D - D * 0.18, top: D / 2 + sideSlots[i].y * D - D * 0.18 }]}>
                <ExtraPicture option={e.option} size={D * 0.36} />
              </Animated.View>
            ))}
          </Animated.View>
          {boxing ? (
            <Animated.View entering={ZoomIn.delay(250).springify().damping(12)} style={[styles.boxWrap, { top: D * 0.32 }]}>
              <View style={[styles.boxLid, { width: D * 0.62, backgroundColor: '#B98A56' }]} />
              <View style={[styles.box, { width: D * 0.56, height: D * 0.36, backgroundColor: '#D2A56F' }]}>
                <Text style={{ fontSize: D * 0.12, lineHeight: D * 0.16 }} maxFontSizeMultiplier={1}>
                  🥡
                </Text>
              </View>
            </Animated.View>
          ) : null}
        </View>

        {/* price and portion */}
        <View style={styles.priceBlock}>
          <Animated.View key={total} entering={FadeInDown.duration(220)}>
            <Text style={styles.price}>{formatNaira(total)}</Text>
          </Animated.View>
          {item.description ? (
            <Text variant="small" color="muted" center numberOfLines={2}>
              {item.description}
            </Text>
          ) : null}
        </View>

        {sizeGroup ? (
          <View style={styles.sizes}>
            {sizeGroup.options.map((o, i) => {
              const on = o.id === sizeId;
              return (
                <Pressable key={o.id} accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={`${o.name}${o.priceKobo ? `, plus ${formatNaira(o.priceKobo)}` : ''}`} onPress={() => setSizeId(o.id)} style={styles.size}>
                  <View style={[styles.sizePic, { borderColor: on ? colors.heading : 'transparent', backgroundColor: colors.surface }, shadows.card]}>
                    {o.imageUrl ? <FoodImage uri={o.imageUrl} size={44} /> : <FoodImage uri={item.imageUrl} emoji={item.emoji} size={26 + (18 * i) / Math.max(1, sizeGroup.options.length - 1)} />}
                  </View>
                  <Text variant="caption" color={on ? 'heading' : 'muted'}>
                    {o.name}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}

        {/* sides, drinks, sauces */}
        {extraGroups.length ? (
          <View style={{ gap: spacing.md, paddingTop: spacing.md }}>
            <View style={styles.tabsRow}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.xs }}>
                {extraGroups.map((g, i) => {
                  const on = i === tab;
                  return (
                    <Pressable key={g.id} accessibilityRole="tab" accessibilityState={{ selected: on }} onPress={() => setTab(i)} style={[styles.tab, on && { backgroundColor: colors.heading }]}>
                      <Text variant="smallMedium" style={{ color: on ? colors.bg : colors.muted }}>
                        {g.name}
                        {g.min > 0 ? ' *' : ''}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
              <Text variant="caption" color="subtle">
                {pickedCount ? `${pickedCount} added` : 'Tap to add'}
              </Text>
            </View>
            {group ? (
              <ScrollView key={group.id} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.options}>
                {group.options.map((o, i) => {
                  const on = chosen[group.id]?.includes(o.id) ?? false;
                  return (
                    <Animated.View key={o.id} entering={FadeIn.delay(i * 30)}>
                      <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={`${o.name}, ${o.priceKobo ? formatNaira(o.priceKobo) : 'free'}`} onPress={() => toggle(group, o)} style={styles.option}>
                        <View style={[styles.optionPic, { backgroundColor: colors.surface, borderColor: on ? colors.heading : 'transparent' }, shadows.card]}>
                          <ExtraPicture option={o} size={48} />
                          {on ? (
                            <Animated.View entering={ZoomIn.springify()} style={[styles.tick, { backgroundColor: colors.heading }]}>
                              <Check size={11} color={colors.bg} strokeWidth={3} />
                            </Animated.View>
                          ) : null}
                        </View>
                        <Text variant="caption" color="heading" numberOfLines={1} style={{ maxWidth: 72 }}>
                          {o.name}
                        </Text>
                        <Text variant="caption" color="subtle">
                          {o.priceKobo ? `+${formatNaira(o.priceKobo)}` : 'Free'}
                        </Text>
                      </Pressable>
                    </Animated.View>
                  );
                })}
              </ScrollView>
            ) : null}
          </View>
        ) : null}
        {hint ? (
          <Text variant="small" color="danger" center style={{ paddingTop: spacing.md }}>
            {hint}
          </Text>
        ) : null}
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: insets.bottom + spacing.md, backgroundColor: colors.bg }]}>
        <Button title={vendor.isOpen ? `Add to cart · ${formatNaira(total)}` : `${vendor.name} is closed`} disabled={!vendor.isOpen || !item.isAvailable || boxing} onPress={add} />
      </View>
    </View>
  );
}

/** An extra's cut-out photo, or its name in a small round label until it has one. */
function ExtraPicture({ option, size }: { option: Option; size: number }) {
  const { colors } = useTheme();
  if (option.imageUrl) return <FoodImage uri={option.imageUrl} size={size} />;
  return (
    <View style={{ width: size * 0.8, height: size * 0.8, borderRadius: size, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primarySoft }}>
      <Text variant="caption" color="primary" center numberOfLines={2} style={{ fontSize: Math.max(9, size * 0.16), lineHeight: Math.max(11, size * 0.2), paddingHorizontal: 2 }} maxFontSizeMultiplier={1}>
        {option.name}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.lg, padding: spacing.xl },
  topBar: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.lg, paddingBottom: spacing.sm },
  stage: { alignItems: 'center', justifyContent: 'center' },
  plate: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
  layer: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  extra: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
  boxWrap: { position: 'absolute', alignItems: 'center' },
  boxLid: { height: 14, borderTopLeftRadius: 6, borderTopRightRadius: 6 },
  box: { borderBottomLeftRadius: 10, borderBottomRightRadius: 10, alignItems: 'center', justifyContent: 'center' },
  priceBlock: { alignItems: 'center', gap: 4, paddingHorizontal: spacing.xl },
  price: { fontFamily: 'Outfit_600SemiBold', fontSize: 40, lineHeight: 48, letterSpacing: -1 },
  sizes: { flexDirection: 'row', justifyContent: 'center', gap: spacing.xl, paddingTop: spacing.lg },
  size: { alignItems: 'center', gap: 4 },
  sizePic: { width: 60, height: 60, borderRadius: radius.md, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  tabsRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, paddingHorizontal: spacing.lg },
  tab: { paddingHorizontal: spacing.md, paddingVertical: 6, borderRadius: radius.pill },
  options: { paddingHorizontal: spacing.lg, gap: spacing.md, paddingVertical: spacing.xs },
  option: { alignItems: 'center', gap: 2 },
  optionPic: { width: 64, height: 64, borderRadius: 32, borderWidth: 2, alignItems: 'center', justifyContent: 'center', marginBottom: 2 },
  tick: { position: 'absolute', top: -2, right: -2, width: 18, height: 18, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  footer: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: spacing.lg, paddingTop: spacing.md },
});
