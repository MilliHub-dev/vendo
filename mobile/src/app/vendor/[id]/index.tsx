import { useLocalSearchParams, useRouter } from 'expo-router';
import { ArrowLeft, Bike, Clock, Search, Star } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, TextInput, useWindowDimensions, View } from 'react-native';
import Animated, { FadeInDown, LinearTransition } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useVendor } from '@/api/queries';
import type { MenuItem } from '@/api/types';
import { ItemSheet } from '@/components/sheets';
import { BagButton, CategoryChips, DishCard, ProductCard, Basket } from '@/components/Shop';
import { Badge, Button, IconButton, Text } from '@/components/ui';
import { cartCount, cartSubtotal, lineKey } from '@/lib/cart';
import { formatNaira } from '@/lib/money';
import { fillsTrolley } from '@/lib/shop-kinds';
import { needsChoice, useAddToCart } from '@/lib/use-add-to-cart';
import { useCart } from '@/store/cart';
import { fonts, radius, shadows, spacing, useTheme } from '@/theme';

/**
 * A vendor's shop. Food and drinks: a grid of dishes, each opening the plate builder.
 * Groceries and pharmacy: a big trolley that fills as products are added.
 */
export default function VendorScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { width: screen } = useWindowDimensions();
  const { data, isPending, isError, refetch } = useVendor(id);
  const addToCart = useAddToCart();
  const allLines = useCart((s) => s.lines);
  const cartVendor = useCart((s) => s.vendorId);
  const setQuantity = useCart((s) => s.setQuantity);
  const [tab, setTab] = useState('All');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<MenuItem | null>(null);

  const menu = useMemo(() => data?.menu ?? [], [data]);
  const categories = useMemo(() => Array.from(new Set(menu.map((m) => m.category))), [menu]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return menu.filter((m) => (tab === 'All' || m.category === tab) && (!q || m.name.toLowerCase().includes(q) || m.description.toLowerCase().includes(q)));
  }, [menu, tab, query]);

  if (isPending || isError) {
    return (
      <View style={[styles.center, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
        {isPending ? <ActivityIndicator color={colors.primary} /> : <Text color="danger">Couldn’t load this vendor.</Text>}
        {isError ? (
          <View style={{ gap: spacing.sm }}>
            <Button title="Try again" onPress={() => void refetch()} />
            <Button title="Go back" variant="secondary" onPress={() => router.back()} />
          </View>
        ) : null}
      </View>
    );
  }

  const { vendor } = data;
  const trolley = fillsTrolley(vendor.category);
  const lines = cartVendor === vendor.id ? allLines : [];
  const count = cartCount(lines);
  const contentWidth = Math.min(screen, 640);
  const cardWidth = (contentWidth - spacing.lg * 2 - spacing.md) / 2;
  const pictureOf = (c: string) => {
    const first = menu.find((m) => m.category === c && m.imageUrl) ?? menu.find((m) => m.category === c);
    return { uri: first?.imageUrl, emoji: first?.emoji };
  };
  const openPlate = (item: MenuItem) => router.push({ pathname: '/vendor/[id]/item/[itemId]', params: { id: vendor.id, itemId: item.id } });
  const qtyOf = (item: MenuItem) => lines.find((l) => l.key === lineKey(item.id))?.quantity ?? 0;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={[styles.topBar, { paddingTop: insets.top + spacing.sm }]}>
        <IconButton icon={ArrowLeft} label="Back" onPress={() => router.back()} />
        <View style={{ flex: 1 }} />
        <BagButton />
      </View>

      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: insets.bottom + 120 }}>
        <View style={styles.info}>
          <View style={styles.titleRow}>
            <Text variant="display" style={{ flexShrink: 1 }}>
              {vendor.name}
            </Text>
            {!vendor.isOpen ? <Badge label="Closed" tone="danger" /> : null}
          </View>
          <View style={styles.meta}>
            <Star size={14} color={colors.warning} fill={colors.warning} />
            <Text variant="smallMedium" color="heading">
              {vendor.rating.toFixed(1)}
            </Text>
            <Text variant="small" color="subtle">
              · {vendor.cuisine} ·
            </Text>
            <Clock size={13} color={colors.subtle} />
            <Text variant="small" color="muted">
              {vendor.etaMinutes[0]}–{vendor.etaMinutes[1]} min
            </Text>
            <Bike size={14} color={colors.primary} />
          </View>
        </View>

        {trolley ? (
          <Animated.View entering={FadeInDown.springify().damping(18)} style={[styles.trolleyCard, shadows.card, { backgroundColor: colors.surface }]}>
            <Basket lines={lines} size={Math.min(contentWidth - spacing.lg * 4, 250)} />
          </Animated.View>
        ) : null}

        <View style={[styles.search, shadows.card, { backgroundColor: colors.surface }]}>
          <Search size={18} color={colors.subtle} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={trolley ? 'Search products…' : 'Search the menu…'}
            placeholderTextColor={colors.subtle}
            style={[styles.searchInput, { color: colors.text }]}
            accessibilityLabel="Search this vendor"
          />
        </View>

        {categories.length > 1 ? <CategoryChips categories={categories} value={tab} onChange={setTab} pictureOf={pictureOf} /> : null}

        {shown.length === 0 ? (
          <Text color="muted" style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.lg }}>
            {menu.length ? 'Nothing matches your search.' : 'This vendor hasn’t added anything yet.'}
          </Text>
        ) : (
          <Animated.View layout={LinearTransition} style={styles.grid}>
            {shown.map((item, i) => (
              <Animated.View key={item.id} entering={FadeInDown.delay(Math.min(i, 10) * 40).springify().damping(18)}>
                {trolley ? (
                  <ProductCard
                    item={item}
                    width={cardWidth}
                    quantity={qtyOf(item)}
                    disabled={!vendor.isOpen}
                    onPress={() => setSelected(item)}
                    onAdd={() => (needsChoice(item) ? setSelected(item) : addToCart(item, vendor.name))}
                    onRemove={() => setQuantity(lineKey(item.id), qtyOf(item) - 1)}
                  />
                ) : (
                  <DishCard item={item} width={cardWidth} disabled={!vendor.isOpen} onPress={() => openPlate(item)} />
                )}
              </Animated.View>
            ))}
          </Animated.View>
        )}
      </ScrollView>

      {count > 0 ? (
        <Animated.View entering={FadeInDown} style={[styles.footer, { paddingBottom: insets.bottom + spacing.md }]}>
          <Button title={`View cart · ${count} item${count === 1 ? '' : 's'} · ${formatNaira(cartSubtotal(lines))}`} onPress={() => router.push('/cart')} />
        </Animated.View>
      ) : null}

      <ItemSheet
        item={selected}
        onClose={() => setSelected(null)}
        onAdd={(item, choice) => {
          addToCart(item, vendor.name, choice);
          setSelected(null);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.lg, padding: spacing.xl },
  topBar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.lg, paddingBottom: spacing.sm },
  info: { paddingHorizontal: spacing.lg, paddingBottom: spacing.lg, gap: 6 },
  titleRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing.sm },
  meta: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 5 },
  trolleyCard: { marginHorizontal: spacing.lg, marginBottom: spacing.lg, paddingVertical: spacing.lg, borderRadius: radius.xl, alignItems: 'center' },
  search: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginHorizontal: spacing.lg, marginBottom: spacing.md, paddingHorizontal: spacing.lg, minHeight: 50, borderRadius: radius.pill },
  searchInput: { flex: 1, fontFamily: fonts.regular, fontSize: 16, paddingVertical: spacing.sm },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md, padding: spacing.lg },
  footer: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: spacing.lg, paddingTop: spacing.md },
});
