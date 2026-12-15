import { Camera, Check, FlaskConical } from 'lucide-react-native';
import { Pressable, StyleSheet, View } from 'react-native';

import type { Deal, DealRole, DeliveryScope, Evidence, FeePayer } from '@/api/safepay';
import { formatNaira, type Kobo } from '@/lib/money';
import { categoryEmoji, dealStatusLabel, dealTone, milestones, milestonesDone, routeLabel, totalsOf } from '@/lib/safepay';
import { radius, spacing, useTheme } from '@/theme';

import { Badge, Button, Card, Text, Thumb } from './ui';

export const localPhone = (p: string) => p.replace(/^\+234/, '0');
export const firstName = (name: string) => name.split(' ')[0];

/** Says plainly that this is a preview on sample data. The spec forbids presenting Vendo Pay as live before the legal and partner gates clear. */
export function PreviewNotice() {
  const { colors } = useTheme();
  return (
    <View style={[styles.notice, { backgroundColor: colors.surfaceAlt, borderColor: colors.line }]}>
      <FlaskConical size={16} color={colors.muted} />
      <Text variant="small" color="muted" style={{ flex: 1 }}>
        Preview with sample deals. No real money moves yet.
      </Text>
    </View>
  );
}

export function DealCard({ deal, onPress }: { deal: Deal; onPress: () => void }) {
  const { buyerPays, sellerGets } = totalsOf(deal);
  return (
    <Card onPress={onPress} accessibilityLabel={`${deal.item.title}, ${dealStatusLabel(deal.status)}`} style={styles.dealCard}>
      <Thumb emoji={categoryEmoji(deal.item.category)} size={52} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="bodyMedium" numberOfLines={1}>
          {deal.item.title}
        </Text>
        <Text variant="small" color="muted" numberOfLines={1}>
          {deal.role === 'buyer' ? 'Buying from' : 'Selling to'} {deal.counterparty.name}
        </Text>
        <Badge label={dealStatusLabel(deal.status)} tone={dealTone(deal.status)} />
      </View>
      <Text variant="bodyMedium" color="heading">
        {formatNaira(deal.role === 'buyer' ? buyerPays : sellerGets)}
      </Text>
    </Card>
  );
}

/** Agreed → Paid → Packed → Picked up → Delivered → Released, with the current one highlighted. */
export function Milestones({ deal }: { deal: Deal }) {
  const { colors } = useTheme();
  const done = milestonesDone(deal.status);
  if (done === null) return null;
  return (
    <View style={styles.milestones} accessibilityLabel={`${done} of ${milestones.length} steps done`}>
      {milestones.map((m, i) => {
        const complete = i < done;
        const current = i === done;
        return (
          <View key={m} style={styles.milestone}>
            <View style={styles.trackRow}>
              <View style={[styles.track, { backgroundColor: i === 0 ? 'transparent' : i <= done ? colors.primary : colors.line }]} />
              <View style={[styles.dot, { backgroundColor: complete ? colors.primary : colors.surface, borderColor: complete || current ? colors.primary : colors.line }]}>
                {complete ? <Check size={12} color={colors.onPrimary} strokeWidth={3} /> : current ? <View style={[styles.dotInner, { backgroundColor: colors.primary }]} /> : null}
              </View>
              <View style={[styles.track, { backgroundColor: i === milestones.length - 1 ? 'transparent' : i < done ? colors.primary : colors.line }]} />
            </View>
            <Text variant="caption" color={complete || current ? 'heading' : 'subtle'} center numberOfLines={1}>
              {m}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

/** what the money side of a deal needs; `delivery` is missing while a draft has no addresses yet */
export type MoneyTerms = {
  priceKobo: Kobo;
  feeKobo: Kobo;
  feePaidBy: FeePayer;
  delivery?: { scope: DeliveryScope; feeKobo: Kobo; paidBy: FeePayer; pickup: { city: string }; dropoff: { city: string } } | null;
};
const payerNote = (p: FeePayer) => (p === 'split' ? ' (split)' : p === 'buyer' ? ' (buyer pays)' : ' (seller pays)');

export function MoneyBreakdown({ terms, role }: { terms: MoneyTerms; role?: DealRole }) {
  const { colors } = useTheme();
  const { priceKobo, feeKobo, feePaidBy, delivery } = terms;
  const t = totalsOf(terms);
  return (
    <Card>
      <MoneyRow label="Item price" value={formatNaira(priceKobo)} />
      <MoneyRow label={`Vendo Pay fee${payerNote(feePaidBy)}`} value={formatNaira(feeKobo)} />
      {delivery ? <MoneyRow label={`Delivery, ${routeLabel(delivery)}${payerNote(delivery.paidBy)}`} value={formatNaira(delivery.feeKobo)} /> : null}
      <View style={[styles.rule, { backgroundColor: colors.line }]} />
      <MoneyRow label="Buyer pays" value={formatNaira(t.buyerPays)} strong={role !== 'seller'} />
      <MoneyRow label="Seller receives" value={formatNaira(t.sellerGets)} strong={role === 'seller'} />
    </Card>
  );
}

function MoneyRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <View style={styles.moneyRow}>
      <Text variant={strong ? 'bodyMedium' : 'small'} color={strong ? 'heading' : 'muted'} style={{ flex: 1 }}>
        {label}
      </Text>
      <Text variant={strong ? 'heading' : 'smallMedium'} color={strong ? 'primary' : 'heading'}>
        {value}
      </Text>
    </View>
  );
}

/** The agreement both people accept, in plain words. The server stores the exact version and its fingerprint. */
export function termsPoints(d: MoneyTerms & { inspectionHours: number }) {
  const { buyerPays } = totalsOf(d);
  const del = d.delivery;
  const who = del ? (del.paidBy === 'split' ? 'split between you' : `paid by the ${del.paidBy}`) : '';
  return [
    `The buyer pays ${formatNaira(buyerPays)} into a hold with Vendo’s payment partner. The seller can’t touch it yet.`,
    'The seller packs and seals the item, then photographs it in the Vendo app.',
    del
      ? `A Vendo rider picks it up in ${del.pickup.city} and delivers it ${del.scope === 'interstate' ? `to ${del.dropoff.city}` : `within ${del.dropoff.city}`}. Delivery costs ${formatNaira(del.feeKobo)}, ${who}.`
      : 'A Vendo rider picks it up and delivers it.',
    `After delivery the buyer has ${d.inspectionHours} hours to check the item, then accepts it or reports a problem.`,
    'If no problem is reported in time, payment is released to the seller.',
    `If there’s a problem, a Vendo dispute officer looks at the photos and decides whether to release or refund. A refund returns the item price (${formatNaira(d.priceKobo)}); the Vendo Pay fee and delivery aren’t refunded.`,
    'Either person can cancel for free before payment.',
  ];
}

export function TermsList({ points }: { points: string[] }) {
  const { colors } = useTheme();
  return (
    <View style={{ gap: spacing.sm }}>
      {points.map((p, i) => (
        <View key={i} style={styles.point}>
          <View style={[styles.pointNum, { backgroundColor: colors.primarySoft }]}>
            <Text variant="caption" color="primary">
              {i + 1}
            </Text>
          </View>
          <Text variant="small" style={{ flex: 1 }}>
            {p}
          </Text>
        </View>
      ))}
    </View>
  );
}

const checkLabel: Record<Evidence['check'], { label: string; tone: 'primary' | 'success' | 'warning' | 'danger' }> = {
  pending: { label: 'Received', tone: 'primary' },
  pass: { label: 'Passed', tone: 'success' },
  flag: { label: 'Being reviewed', tone: 'warning' },
  fail: { label: 'Retake needed', tone: 'danger' },
};

export function EvidenceRow({ item, onPress }: { item: Evidence; onPress?: () => void }) {
  const { colors } = useTheme();
  const c = checkLabel[item.check];
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`Open photo: ${item.label}`} disabled={!onPress} onPress={onPress} style={({ pressed }) => [styles.evidence, { backgroundColor: colors.surface, borderColor: colors.line }, pressed && { opacity: 0.7 }]}>
      <View style={[styles.photo, { backgroundColor: colors.surfaceAlt }]}>
        <Camera size={22} color={colors.subtle} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="bodyMedium">{item.label}</Text>
        {item.note ? (
          <Text variant="small" color="muted">
            {item.note}
          </Text>
        ) : null}
        <Badge label={c.label} tone={c.tone} />
      </View>
    </Pressable>
  );
}

/** Shown only in the preview: lets you act out the step someone else would take next. */
export function SimulateCard({ label, loading, onPress }: { label: string; loading?: boolean; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.simulate, { borderColor: colors.subtle }]}>
      <Text variant="eyebrow">Preview only</Text>
      <Text variant="small" color="muted">
        The next step is someone else’s. Act it out to see what you’d see.
      </Text>
      <Button title={label} variant="secondary" loading={loading} onPress={onPress} />
    </View>
  );
}

export function Pill({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable accessibilityRole="radio" accessibilityState={{ selected }} onPress={onPress} style={[styles.pill, { backgroundColor: selected ? colors.primarySoft : colors.surface, borderColor: selected ? colors.primary : colors.line }]}>
      <Text variant="smallMedium" color={selected ? 'primary' : 'heading'}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  notice: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, borderWidth: 1 },
  dealCard: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  milestones: { flexDirection: 'row' },
  milestone: { flex: 1, gap: 6 },
  trackRow: { flexDirection: 'row', alignItems: 'center' },
  track: { flex: 1, height: 2 },
  dot: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  dotInner: { width: 8, height: 8, borderRadius: 4 },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: spacing.xs },
  moneyRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  point: { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' },
  pointNum: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  evidence: { flexDirection: 'row', gap: spacing.md, padding: spacing.md, borderRadius: radius.lg, borderWidth: 1 },
  photo: { width: 64, height: 64, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  simulate: { gap: spacing.sm, padding: spacing.lg, borderRadius: radius.lg, borderWidth: 1.5, borderStyle: 'dashed' },
  pill: { minHeight: 40, paddingHorizontal: spacing.lg, borderRadius: radius.pill, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
});
