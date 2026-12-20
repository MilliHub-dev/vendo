import { useRouter } from 'expo-router';
import { CircleDot, MapPin } from 'lucide-react-native';
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { useCreateDeal, useSafePaySettings, useDeliveryQuote, type DealCategory, type DealRole, type FeePayer } from '@/api/safepay';
import type { Place } from '@/api/types';
import { MoneyBreakdown, Pill, TermsList, termsPoints, type MoneyTerms } from '@/components/safepay';
import { AddressSheet } from '@/components/sheets';
import { Button, Card, Chip, Input, Screen, Segmented, Sheet, Text } from '@/components/ui';
import { formatNaira } from '@/lib/money';
import { normalisePhone } from '@/lib/phone';
import { categories, dealFee, feePayerLabels, totalsOf } from '@/lib/safepay';
import { spacing, useTheme } from '@/theme';

/** Start a deal: what it is, the price, who the other person is, delivery, then review and agree to the terms. */
export default function NewDealScreen() {
  const { colors } = useTheme();
  const router = useRouter();
  const create = useCreateDeal();
  const settings = useSafePaySettings();
  const rules = settings.data;

  const [role, setRole] = useState<DealRole>('seller');
  const [category, setCategory] = useState<DealCategory>('electronics');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [price, setPrice] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [pickup, setPickup] = useState<Place | null>(null);
  const [dropoff, setDropoff] = useState<Place | null>(null);
  const [addressSheet, setAddressSheet] = useState<'pickup' | 'dropoff' | null>(null);
  const [deliveryPaidBy, setDeliveryPaidBy] = useState<FeePayer>('buyer');
  const [pickedHours, setInspectionHours] = useState<number | null>(null);
  // Vendo sets the choices; 48 hours if offered, otherwise the first one
  const hoursOffered = rules?.inspectionHours ?? [];
  const inspectionHours = pickedHours && hoursOffered.includes(pickedHours) ? pickedHours : hoursOffered.includes(48) ? 48 : (hoursOffered[0] ?? 48);
  const [feePaidBy, setFeePaidBy] = useState<FeePayer>('buyer');
  const [touched, setTouched] = useState(false);
  const [reviewing, setReviewing] = useState(false);

  const priceKobo = (Number(price.replace(/\D/g, '')) || 0) * 100;
  const feeKobo = rules ? dealFee(priceKobo, rules) : 0;
  const otherPhone = normalisePhone(phone);
  const other = role === 'seller' ? 'buyer' : 'seller';
  const quote = useDeliveryQuote(pickup, dropoff);
  const q = quote.data;
  const money: MoneyTerms = {
    priceKobo,
    feeKobo,
    feePaidBy,
    delivery: q ? { scope: q.scope, feeKobo: q.feeKobo, paidBy: deliveryPaidBy, pickup: { city: q.pickupCity }, dropoff: { city: q.dropoffCity } } : null,
  };
  const errors = {
    title: title.trim().length < 3 ? 'Say what the item is' : null,
    description: description.trim().length < 10 ? 'Describe it so you both agree on what’s being sold (condition, size, colour…)' : null,
    rules: !rules ? (settings.isError ? settings.error.message : 'Loading the Vendo Pay fee…') : null,
    price: !rules ? null : priceKobo < rules.minPriceKobo ? `The lowest price is ${formatNaira(rules.minPriceKobo)}` : priceKobo > rules.maxPriceKobo ? `The highest price is ${formatNaira(rules.maxPriceKobo)}` : null,
    name: name.trim().length < 2 ? `Enter the ${other}’s name` : null,
    phone: !otherPhone ? 'Enter a valid Nigerian phone number' : null,
    pickup: !pickup ? 'Where should the rider pick it up?' : null,
    dropoff: !dropoff ? 'Where should it be delivered?' : null,
    delivery: pickup && dropoff && !q ? (quote.isError ? quote.error.message : 'Working out the delivery price…') : null,
    sellerShare: q && totalsOf(money).sellerGets <= 0 ? 'The seller’s share of the fees is more than the price. Let the buyer pay delivery or raise the price.' : null,
  };
  const valid = !Object.values(errors).some(Boolean);
  const err = (k: keyof typeof errors) => (touched ? errors[k] : null);

  const review = () => {
    setTouched(true);
    if (valid) setReviewing(true);
  };
  const submit = () =>
    create.mutate(
      { role, item: { title: title.trim(), description: description.trim(), category }, priceKobo, feePaidBy, inspectionHours, counterparty: { name: name.trim(), phone: otherPhone! }, pickup: pickup!, dropoff: dropoff!, deliveryPaidBy },
      {
        onSuccess: (deal) => {
          setReviewing(false);
          router.replace({ pathname: '/pay/[ref]', params: { ref: deal.ref } });
        },
      },
    );

  // the seller's address is the pickup and the buyer's is the drop-off, so "your" side depends on the role
  const placeRow = (kind: 'pickup' | 'dropoff', value: Place | null) => {
    const mine = (kind === 'pickup') === (role === 'seller');
    const label = kind === 'pickup' ? `Pick up from (${mine ? 'your' : 'the seller’s'} address)` : `Deliver to (${mine ? 'your' : 'the buyer’s'} address)`;
    return (
      <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={() => setAddressSheet(kind)} style={styles.place}>
        {kind === 'pickup' ? <CircleDot size={20} color={colors.primary} /> : <MapPin size={20} color={colors.primary} />}
        <View style={{ flex: 1 }}>
          <Text variant="caption" color="subtle">
            {label}
          </Text>
          <Text variant="bodyMedium" color={value ? 'heading' : 'subtle'} numberOfLines={2}>
            {value?.address ?? 'Choose on the map or search'}
          </Text>
        </View>
      </Pressable>
    );
  };

  return (
    <Screen footer={<Button title="Review terms" onPress={review} />}>
      <Text variant="heading">I’m…</Text>
      <Segmented
        options={[
          { value: 'seller', label: 'Selling' },
          { value: 'buyer', label: 'Buying' },
        ]}
        value={role}
        onChange={setRole}
      />

      <Text variant="heading">The item</Text>
      <View style={styles.wrap}>
        {categories.map((c) => (
          <Chip key={c.value} label={`${c.emoji} ${c.label}`} selected={c.value === category} onPress={() => setCategory(c.value)} />
        ))}
      </View>
      <Input label="What is it?" placeholder="e.g. iPhone 13 Pro, 256GB" value={title} onChangeText={setTitle} maxLength={80} error={err('title')} />
      <Input label="Description" placeholder="Condition, size, colour, what’s included" value={description} onChangeText={setDescription} multiline maxLength={500} error={err('description')} />
      <Input
        label="Price"
        placeholder="0"
        keyboardType="number-pad"
        value={price ? Number(price.replace(/\D/g, '') || 0).toLocaleString('en-NG') : ''}
        onChangeText={(t) => setPrice(t.replace(/\D/g, '').slice(0, 9))}
        left={<Text variant="bodyMedium" color="muted">₦</Text>}
        error={err('price')}
      />

      <Text variant="heading">The {other}</Text>
      <Input label="Name" placeholder="Their full name" value={name} onChangeText={setName} maxLength={60} autoCapitalize="words" error={err('name')} />
      <Input label="Phone number" placeholder="0803 000 0000" keyboardType="phone-pad" value={phone} onChangeText={setPhone} maxLength={16} error={err('phone')} />
      <Text variant="small" color="subtle">
        You send them the invite code. They see the same terms and have to accept them before anyone pays.
      </Text>

      <Text variant="heading">Delivery by a Vendo rider</Text>
      <Card style={{ paddingVertical: 0 }}>
        {placeRow('pickup', pickup)}
        <View style={[styles.rule, { backgroundColor: colors.line }]} />
        {placeRow('dropoff', dropoff)}
      </Card>
      {err('pickup') || err('dropoff') ? <Text variant="small" color="danger">{err('pickup') ?? err('dropoff')}</Text> : null}
      {quote.isFetching ? (
        <View style={styles.inline}>
          <ActivityIndicator size="small" color={colors.primary} />
          <Text variant="small" color="muted">Working out the delivery price…</Text>
        </View>
      ) : quote.isError ? (
        <Text variant="small" color="danger">{quote.error.message}</Text>
      ) : q ? (
        <Text variant="small" color="muted">
          {q.scope === 'interstate'
            ? `Interstate delivery, ${q.pickupCity} to ${q.dropoffCity}: ${formatNaira(q.feeKobo)}.`
            : `Delivery within ${q.pickupCity}${q.distanceM ? `, about ${Math.max(1, Math.round(q.distanceM / 1000))} km` : ''}: ${formatNaira(q.feeKobo)}.`}
        </Text>
      ) : null}
      <Text variant="small" color="subtle">
        The {other} only sees the city, never your exact address. They see their own address so they can check it. The rider gets both after payment.
      </Text>

      <Text variant="heading">Who pays delivery?</Text>
      <Segmented options={(['buyer', 'seller', 'split'] as FeePayer[]).map((v) => ({ value: v, label: feePayerLabels[v] }))} value={deliveryPaidBy} onChange={setDeliveryPaidBy} />

      {err('sellerShare') ? <Text variant="small" color="danger">{err('sellerShare')}</Text> : null}

      <Text variant="heading">Time for the buyer to check it</Text>
      <View style={styles.wrap} accessibilityRole="radiogroup">
        {hoursOffered.map((h) => (
          <Pill key={h} label={`${h} hours`} selected={h === inspectionHours} onPress={() => setInspectionHours(h)} />
        ))}
      </View>

      <Text variant="heading">Who pays the Vendo Pay fee?</Text>
      <Segmented options={(['buyer', 'seller', 'split'] as FeePayer[]).map((v) => ({ value: v, label: feePayerLabels[v] }))} value={feePaidBy} onChange={setFeePaidBy} />
      {rules && priceKobo >= rules.minPriceKobo ? <MoneyBreakdown terms={money} role={role} /> : null}
      {err('rules') ? <Text variant="small" color="danger">{err('rules')}</Text> : null}

      <Sheet
        visible={reviewing}
        onClose={() => setReviewing(false)}
        title="Review the terms"
        footer={
          <View style={{ gap: spacing.sm }}>
            {create.isError ? <Text color="danger">{create.error.message}</Text> : null}
            <Button title="Agree and send invite" loading={create.isPending} onPress={submit} />
          </View>
        }>
        <Text color="muted">
          {name.trim() || `The ${other}`} gets exactly these terms. If anything changes later, you both have to agree again.
        </Text>
        <View style={[styles.summary, { backgroundColor: colors.surfaceAlt }]}>
          <Text variant="bodyMedium">{title.trim()}</Text>
          <Text variant="small" color="muted">
            {description.trim()}
          </Text>
        </View>
        <TermsList points={termsPoints({ ...money, inspectionHours })} />
      </Sheet>

      <AddressSheet
        visible={addressSheet !== null}
        title={addressSheet === 'pickup' ? 'Pick up from' : 'Deliver to'}
        onClose={() => setAddressSheet(null)}
        onSelect={(p) => (addressSheet === 'pickup' ? setPickup(p) : setDropoff(p))}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  summary: { padding: spacing.md, borderRadius: 14, gap: 2 },
  place: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 68, paddingVertical: spacing.md },
  rule: { height: StyleSheet.hairlineWidth },
  inline: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
});
