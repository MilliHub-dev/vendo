import { useLocalSearchParams, useRouter } from 'expo-router';
import { ArrowLeft } from 'lucide-react-native';
import { ActivityIndicator, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useVendorsIn } from '@/api/queries';
import { KindArt, KindBackdrop } from '@/components/KindArt';
import { VendorTile } from '@/components/Tiles';
import { Button, IconButton, Text } from '@/components/ui';
import { isShopKind, shopKinds } from '@/lib/shop-kinds';
import { radius, spacing, useTheme } from '@/theme';

/** Vendors behind one of the four Home tiles (Food, Drinks, Groceries, Pharmacy). */
export default function BrowseScreen() {
  const { kind } = useLocalSearchParams<{ kind: string }>();
  const kindKey = isShopKind(kind) ? kind : 'food';
  const k = shopKinds[kindKey];
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { width } = useWindowDimensions();
  const vendors = useVendorsIn(k.categories);
  const cardWidth = Math.min(width, 560) - spacing.lg * 2;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xxl }}>
        <View style={[styles.hero, { paddingTop: insets.top + spacing.sm }]}>
          <KindBackdrop kind={kindKey} id="hero" />
          <IconButton icon={ArrowLeft} label="Back" onPress={() => router.back()} />
          <View style={styles.heroRow}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text variant="display">{k.label}</Text>
              <Text color="muted">{k.blurb}</Text>
            </View>
            <KindArt kind={kindKey} size={k.image ? 128 : 96} />
          </View>
        </View>

        <View style={styles.list}>
          {vendors.isPending ? (
            <ActivityIndicator color={colors.primary} style={{ height: 220 }} />
          ) : vendors.isError || !vendors.data ? (
            <View style={{ gap: spacing.md }}>
              <Text color="danger">Couldn’t load vendors. Check your connection.</Text>
              <Button title="Try again" variant="secondary" onPress={() => void vendors.refetch()} />
            </View>
          ) : vendors.data.length === 0 ? (
            <Text color="muted">No {k.label.toLowerCase()} vendors in your city yet. More are joining soon.</Text>
          ) : (
            <>
              <Text variant="small" color="subtle">
                {vendors.data.length} {vendors.data.length === 1 ? 'vendor' : 'vendors'} near you
              </Text>
              {vendors.data.map((v, i) => (
                <Animated.View key={v.id} entering={FadeInDown.delay(Math.min(i, 8) * 50).springify().damping(18)}>
                  <VendorTile vendor={v} width={cardWidth} onPress={() => router.push({ pathname: '/vendor/[id]', params: { id: v.id } })} />
                </Animated.View>
              ))}
            </>
          )}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  hero: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xl, gap: spacing.md, borderBottomLeftRadius: radius.xl, borderBottomRightRadius: radius.xl, overflow: 'hidden' },
  heroRow: { flexDirection: 'row', alignItems: 'center' },
  list: { padding: spacing.lg, gap: spacing.lg, alignItems: 'center' },
});
