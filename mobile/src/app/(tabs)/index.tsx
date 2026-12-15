import { useRouter } from 'expo-router';
import { Bell, ChevronDown, ChevronRight, Handshake, MapPin, Search, SlidersHorizontal } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { useMe, usePicks, useVendors } from '@/api/queries';
import type { VendorCategory } from '@/api/types';
import { CityPicker } from '@/components/CityPicker';
import { PromoCarousel } from '@/components/PromoCarousel';
import { ItemTile, VendorTile } from '@/components/Tiles';
import { IconButton, Screen, SectionHeader, Text } from '@/components/ui';
import { useRequireAccount } from '@/lib/require-account';
import { needsChoice, useAddToCart } from '@/lib/use-add-to-cart';
import { useAddresses } from '@/store/addresses';
import { useCity } from '@/store/city';
import { useIsSignedIn } from '@/store/session';
import { radius, shadows, spacing, useTheme } from '@/theme';

const categories: { value: VendorCategory | undefined; label: string; emoji: string }[] = [
  { value: undefined, label: 'All', emoji: '🍽️' },
  { value: 'restaurant', label: 'Restaurants', emoji: '🍛' },
  { value: 'fast_food', label: 'Fast food', emoji: '🍢' },
  { value: 'drinks', label: 'Drinks', emoji: '🥤' },
  { value: 'groceries', label: 'Groceries', emoji: '🛒' },
  { value: 'pharmacy', label: 'Pharmacy', emoji: '💊' },
];

export default function HomeScreen() {
  const { colors } = useTheme();
  const router = useRouter();
  const me = useMe();
  const [category, setCategory] = useState<VendorCategory | undefined>(undefined);
  const vendors = useVendors(category);
  const picks = usePicks();
  const addToCart = useAddToCart();
  const home = useAddresses((s) => s.addresses[0]);
  const loadAddresses = useAddresses((s) => s.load);
  const signedIn = useIsSignedIn();
  const requireAccount = useRequireAccount();
  useEffect(() => {
    if (!signedIn) return; // guests have no saved addresses
    void loadAddresses().catch(() => {}); // the saved copy on the device is shown until this succeeds
  }, [loadAddresses, signedIn]);
  const city = useCity((s) => s.city);
  const [choosingCity, setChoosingCity] = useState(false);
  // nothing can be listed until the city is known
  const mustChooseCity = !city;
  const openVendor = (id: string) => router.push({ pathname: '/vendor/[id]', params: { id } });

  return (
    <Screen safeTop bleed contentStyle={{ gap: spacing.xl }}>
      <View style={styles.pad}>
        <View style={styles.header}>
          <Pressable accessibilityRole="button" accessibilityLabel="Delivery address" onPress={() => requireAccount('Save your delivery address to your account.', () => router.push('/addresses'))} style={{ flex: 1 }}>
            <Text variant="caption" color="subtle">
              Deliver to
            </Text>
            <View style={styles.location}>
              <MapPin size={16} color={colors.primary} />
              <Text variant="bodyMedium" color="heading" numberOfLines={1} style={{ flexShrink: 1 }}>
                {home ? home.address : 'Set your address'}
              </Text>
              <ChevronDown size={16} color={colors.heading} />
            </View>
          </Pressable>
          {city ? (
            <Pressable accessibilityRole="button" accessibilityLabel={`City: ${city.name}. Change city`} onPress={() => setChoosingCity(true)} style={[styles.city, { backgroundColor: colors.surface, borderColor: colors.line }]}>
              <Text variant="smallMedium" color="heading">
                {city.name}
              </Text>
              <ChevronDown size={14} color={colors.heading} />
            </Pressable>
          ) : null}
          <IconButton icon={Bell} label="Notifications" onPress={() => requireAccount('Notifications are tied to your account.', () => router.push('/notifications'))} />
        </View>

        <Text variant="title">Hi {me.data?.name.split(' ')[0] ?? 'there'} 👋</Text>

        <View style={styles.searchRow}>
          <Pressable accessibilityRole="search" onPress={() => router.push('/search')} style={[styles.search, shadows.card, { backgroundColor: colors.surface }]}>
            <Search size={20} color={colors.subtle} />
            <Text color="subtle">Search food, vendors…</Text>
          </Pressable>
          <IconButton icon={SlidersHorizontal} label="Filters" size={52} onPress={() => router.push('/search')} />
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Vendo Pay: buy and sell safely"
          onPress={() => requireAccount('Vendo Pay deals are tied to your account.', () => router.push('/pay'))}
          style={({ pressed }) => [styles.pay, { backgroundColor: colors.surface, borderColor: colors.line }, pressed && { opacity: 0.85 }]}>
          <View style={[styles.payIcon, { backgroundColor: colors.primarySoft }]}>
            <Handshake size={20} color={colors.primary} />
          </View>
          <View style={{ flex: 1 }}>
            <Text variant="bodyMedium">Vendo Pay</Text>
            <Text variant="small" color="muted">
              Buying from a stranger? We hold the money until it arrives.
            </Text>
          </View>
          <ChevronRight size={18} color={colors.subtle} />
        </Pressable>
      </View>

      <PromoCarousel />

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hscroll}>
        {categories.map((c) => {
          const on = c.value === category;
          return (
            <Pressable
              key={c.label}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              onPress={() => setCategory(c.value)}
              style={[styles.cat, { backgroundColor: on ? colors.primary : colors.surface, borderColor: on ? colors.primary : colors.line }]}>
              <View style={[styles.catIcon, { backgroundColor: on ? 'rgba(255,255,255,0.22)' : colors.surfaceAlt }]}>
                <Text style={{ fontSize: 18, lineHeight: 24 }} maxFontSizeMultiplier={1}>
                  {c.emoji}
                </Text>
              </View>
              <Text variant="smallMedium" color={on ? 'onPrimary' : 'heading'}>
                {c.label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      <View style={{ gap: spacing.md }}>
        <View style={styles.pad}>
          <SectionHeader title="Popular near you" action="See all" onAction={() => router.push('/search')} />
        </View>
        {vendors.isPending ? (
          <ActivityIndicator color={colors.primary} style={{ height: 220 }} />
        ) : vendors.isError ? (
          <Text color="danger" style={styles.pad}>
            Couldn’t load vendors. Check your connection.
          </Text>
        ) : vendors.data.length === 0 ? (
          <Text color="muted" style={styles.pad}>
            No vendors in this category yet — more are joining soon.
          </Text>
        ) : (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hscroll}>
            {vendors.data.map((v) => (
              <VendorTile key={v.id} vendor={v} onPress={() => openVendor(v.id)} />
            ))}
          </ScrollView>
        )}
      </View>

      <View style={{ gap: spacing.md }}>
        <View style={styles.pad}>
          <SectionHeader title="Picks for you" />
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hscroll}>
          {picks.data?.map((item) => (
            <ItemTile key={item.id} item={item} vendorName={item.vendorName} onPress={() => openVendor(item.vendorId)} onAdd={() => (needsChoice(item) ? openVendor(item.vendorId) : addToCart(item, item.vendorName))} />
          ))}
        </ScrollView>
      </View>
      <CityPicker visible={choosingCity || mustChooseCity} required={mustChooseCity} onClose={() => setChoosingCity(false)} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  pay: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md, borderRadius: radius.lg, borderWidth: 1 },
  payIcon: { width: 40, height: 40, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center' },
  city: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 40, paddingHorizontal: spacing.md, borderRadius: radius.pill, borderWidth: 1 },
  pad: { paddingHorizontal: spacing.lg, gap: spacing.lg },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  location: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  search: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 52, paddingHorizontal: spacing.lg, borderRadius: radius.pill },
  hscroll: { paddingHorizontal: spacing.lg, gap: spacing.md, paddingBottom: spacing.sm },
  cat: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingLeft: 6, paddingRight: spacing.lg, paddingVertical: 6, borderRadius: radius.pill, borderWidth: 1 },
  catIcon: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
});
