import { useLocalSearchParams, useRouter } from 'expo-router';
import { Fingerprint } from 'lucide-react-native';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { useAcceptInvite, useInvite } from '@/api/safepay';
import { firstName, MoneyBreakdown, TermsList, termsPoints } from '@/components/safepay';
import { Button, Card, Screen, Text, Thumb } from '@/components/ui';
import { categoryEmoji } from '@/lib/safepay';
import { spacing, useTheme } from '@/theme';

/** Someone sent an invite code: show the exact terms, then accept (or walk away). */
export default function InviteScreen() {
  const { code } = useLocalSearchParams<{ code: string }>();
  const { colors } = useTheme();
  const router = useRouter();
  const invite = useInvite(code);
  const accept = useAcceptInvite();

  if (invite.isPending) return <Screen scroll={false}><ActivityIndicator color={colors.primary} style={{ marginTop: spacing.xxl }} /></Screen>;
  if (invite.isError || !invite.data)
    return (
      <Screen>
        <Text variant="heading">Invite not found</Text>
        <Text color="muted">{invite.error?.message ?? 'That invite code isn’t valid or has expired.'}</Text>
        <Button title="Back" variant="secondary" onPress={() => router.back()} />
      </Screen>
    );

  const inv = invite.data;
  const from = firstName(inv.from.name);

  return (
    <Screen
      footer={
        <View style={{ gap: spacing.sm }}>
          {accept.isError ? <Text color="danger">{accept.error.message}</Text> : null}
          <Button title="Accept terms" loading={accept.isPending} onPress={() => accept.mutate({ code, hash: inv.terms.hash }, { onSuccess: (d) => router.replace({ pathname: '/pay/[ref]', params: { ref: d.ref } }) })} />
        </View>
      }>
      <Text variant="title">
        {inv.from.name} wants to {inv.yourRole === 'buyer' ? 'sell you' : 'buy'} this with Vendo Pay
      </Text>
      <Card style={styles.item}>
        <Thumb emoji={categoryEmoji(inv.item.category)} size={56} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text variant="bodyMedium">{inv.item.title}</Text>
          <Text variant="small" color="muted">
            {inv.item.description}
          </Text>
        </View>
      </Card>

      <MoneyBreakdown terms={inv} role={inv.yourRole} />

      <Card style={{ gap: spacing.xs }}>
        <Text variant="caption" color="subtle">
          {inv.yourRole === 'buyer' ? 'Delivered to you at' : inv.delivery.method === 'own' ? 'Sent from your address' : 'Picked up from you at'}
        </Text>
        <Text variant="bodyMedium">{(inv.yourRole === 'buyer' ? inv.delivery.dropoff : inv.delivery.pickup).address ?? '—'}</Text>
        <Text variant="small" color="muted">
          {inv.delivery.method === 'own'
            ? `The seller sends it from ${inv.delivery.pickup.city} to ${inv.delivery.dropoff.city} their own way (a courier, a park waybill or by hand). There’s no Vendo delivery fee.`
            : inv.delivery.scope === 'interstate'
            ? `Interstate delivery, ${inv.delivery.pickup.city} to ${inv.delivery.dropoff.city}.`
            : `Delivery within ${inv.delivery.pickup.city}.`}{' '}
          If this address is wrong, don’t accept: ask {inv.from.name.split(' ')[0]} to start a new deal.
        </Text>
      </Card>

      <Text variant="heading">The terms</Text>
      <TermsList points={termsPoints(inv)} />
      <View style={styles.inline}>
        <Fingerprint size={16} color={colors.subtle} />
        <Text variant="caption" color="subtle" style={{ flex: 1 }}>
          Version {inv.terms.version} · {inv.terms.hash.slice(0, 8)}…{inv.terms.hash.slice(-6)} · already accepted by {from}
        </Text>
      </View>
      <Text variant="small" color="muted">
        Accepting doesn’t charge you. {inv.yourRole === 'buyer' ? 'You pay on the next screen, and you can still cancel before paying.' : `${from} pays next, and either of you can cancel before then.`}
      </Text>
      <Button title="Not now" variant="ghost" onPress={() => router.back()} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  item: { flexDirection: 'row', gap: spacing.md, alignItems: 'center' },
  inline: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
});
