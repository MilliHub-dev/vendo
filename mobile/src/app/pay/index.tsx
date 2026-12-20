import { useRouter } from 'expo-router';
import { ChevronRight, HandCoins, Landmark, PackageCheck, ShieldCheck, Ticket } from 'lucide-react-native';
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { useDeals, usePayoutBank } from '@/api/safepay';
import { DealCard } from '@/components/safepay';
import { Button, Input, Screen, Segmented, Sheet, Text } from '@/components/ui';
import { isDealOpen } from '@/lib/safepay';
import { palette, radius, shadows, spacing, useTheme } from '@/theme';

const steps = [
  { icon: HandCoins, title: 'Buyer pays into a hold', text: 'Vendo’s payment partner keeps the money. The seller can’t touch it yet.' },
  { icon: PackageCheck, title: 'A Vendo rider delivers', text: 'The seller photographs the packed item and our rider brings it over.' },
  { icon: ShieldCheck, title: 'Released when it’s right', text: 'The buyer checks it. Payment goes to the seller only after that.' },
];

/** Vendo Pay home: what it is, start or join a deal, and your deals. */
export default function PayHome() {
  const { colors } = useTheme();
  const router = useRouter();
  const deals = useDeals();
  const bank = usePayoutBank();
  const [tab, setTab] = useState<'open' | 'done'>('open');
  const [joining, setJoining] = useState(false);
  const [code, setCode] = useState('');

  const list = deals.data?.filter((d) => (tab === 'open' ? isDealOpen(d.status) : !isDealOpen(d.status))) ?? [];
  const join = () => {
    const c = code.trim().toUpperCase();
    if (c.length < 4) return;
    setJoining(false);
    setCode('');
    router.push({ pathname: '/pay/invite/[code]', params: { code: c } });
  };

  return (
    <Screen>
      <View style={[styles.hero, shadows.primary, { backgroundColor: palette.blue }]}>
        <View style={styles.heroIcon}>
          <ShieldCheck size={26} color="#fff" />
        </View>
        <Text variant="title" style={{ color: '#fff' }}>
          Buy and sell without the fear
        </Text>
        <Text variant="small" style={{ color: 'rgba(255,255,255,0.88)' }}>
          Deal with anyone, even a stranger from Instagram or WhatsApp. Vendo holds the money until the buyer receives the item and is happy with it.
        </Text>
        <View style={styles.heroActions}>
          <Button title="Start a deal" variant="secondary" onPress={() => router.push('/pay/new')} style={{ flex: 1, borderWidth: 0 }} />
          <Pressable accessibilityRole="button" onPress={() => setJoining(true)} style={({ pressed }) => [styles.codeBtn, pressed && { opacity: 0.7 }]}>
            <Ticket size={18} color="#fff" />
            <Text variant="bodyMedium" style={{ color: '#fff' }}>
              Enter code
            </Text>
          </Pressable>
        </View>
      </View>

      <Pressable accessibilityRole="button" onPress={() => router.push('/pay/payout')} style={({ pressed }) => [styles.step, { padding: spacing.md, borderRadius: radius.lg, backgroundColor: colors.surface }, pressed && { opacity: 0.7 }]}>
        <Landmark size={20} color={colors.primary} />
        <View style={{ flex: 1 }}>
          <Text variant="bodyMedium">Payout account</Text>
          <Text variant="small" color="muted">
            {bank.data ? `${bank.data.accountName} ••••${bank.data.lastFour}` : 'Add the bank account you’re paid into when you sell'}
          </Text>
        </View>
        <ChevronRight size={18} color={colors.muted} />
      </Pressable>

      <View style={{ gap: spacing.md }}>
        {steps.map(({ icon: Icon, title, text }) => (
          <View key={title} style={styles.step}>
            <View style={[styles.stepIcon, { backgroundColor: colors.primarySoft }]}>
              <Icon size={20} color={colors.primary} />
            </View>
            <View style={{ flex: 1 }}>
              <Text variant="bodyMedium">{title}</Text>
              <Text variant="small" color="muted">
                {text}
              </Text>
            </View>
          </View>
        ))}
      </View>

      <Text variant="heading">Your deals</Text>
      <Segmented
        options={[
          { value: 'open', label: 'Active' },
          { value: 'done', label: 'Finished' },
        ]}
        value={tab}
        onChange={setTab}
      />
      {deals.isPending ? <ActivityIndicator color={colors.primary} /> : null}
      {deals.isError ? <Text color="danger">Couldn’t load your deals. Check your connection.</Text> : null}
      {deals.data && list.length === 0 ? (
        <Text color="muted" center style={{ paddingVertical: spacing.lg }}>
          {tab === 'open' ? 'No active deals. Start one, or enter a code someone sent you.' : 'Finished deals will show here.'}
        </Text>
      ) : null}
      {list.map((d) => (
        <DealCard key={d.ref} deal={d} onPress={() => router.push({ pathname: '/pay/[ref]', params: { ref: d.ref } })} />
      ))}

      <Sheet visible={joining} onClose={() => setJoining(false)} title="Join a deal" footer={<Button title="Continue" disabled={code.trim().length < 4} onPress={join} />}>
        <Text color="muted">Enter the invite code from the person you’re buying from or selling to. You’ll see the terms before you agree to anything.</Text>
        <Input label="Invite code" placeholder="e.g. VP7K2Q" autoCapitalize="characters" autoCorrect={false} value={code} onChangeText={setCode} onSubmitEditing={join} maxLength={12} />
      </Sheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  hero: { padding: spacing.xl, borderRadius: radius.xl, gap: spacing.sm },
  heroIcon: { width: 48, height: 48, borderRadius: 24, backgroundColor: 'rgba(255,255,255,0.18)', alignItems: 'center', justifyContent: 'center', marginBottom: spacing.xs },
  heroActions: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  codeBtn: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 54, paddingHorizontal: spacing.lg, borderRadius: radius.pill, borderWidth: 1, borderColor: 'rgba(255,255,255,0.55)' },
  step: { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' },
  stepIcon: { width: 40, height: 40, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center' },
});
