import { ApiError } from '@/api/http/request';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { Building2, CalendarClock, CreditCard, LocateFixed, MapPin, Minus, Plus, Search, Star, Wallet, Zap } from 'lucide-react-native';
import { useEffect, useState } from 'react';
// Sheets with their own form state render an inner component only while open, so the
// state starts fresh each time without resetting it in an effect.
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { api } from '@/api/client';
import { useBankAccount } from '@/api/bankTransfer';
import { useWallet } from '@/api/queries';
import type { MenuItem, PaymentMethod, Place, PlaceSuggestion } from '@/api/types';
import { dayLabel, earliestSchedule, formatDateTime, formatTime, scheduleSlots } from '@/lib/dates';
import { currentCoords } from '@/lib/location';
import { formatNaira } from '@/lib/money';
import { useAddresses } from '@/store/addresses';
import { useCity } from '@/store/city';
import type { ItemChoice } from '@/store/cart';
import { radius, spacing, useTheme } from '@/theme';

import { Button, Chip, IconButton, Input, OptionRow, Sheet, Stepper, Text, Thumb } from './ui';

// ---------------------------------------------------------------- item

/** Dish details with options (e.g. choice of protein), quantity and a note, as in the reference's "Add to cart" bar. */
type ItemSheetProps = { onClose: () => void; onAdd: (item: MenuItem, choice: ItemChoice) => void };

export function ItemSheet({ item, ...rest }: ItemSheetProps & { item: MenuItem | null }) {
  return item ? <ItemSheetOpen key={item.id} item={item} {...rest} /> : null;
}

function ItemSheetOpen({ item, onClose, onAdd }: ItemSheetProps & { item: MenuItem }) {
  const groups = item.optionGroups ?? [];
  const [quantity, setQuantity] = useState(1);
  const [note, setNote] = useState('');
  const [picked, setPicked] = useState<string[]>([]);

  const toggle = (group: (typeof groups)[number], id: string) =>
    setPicked((now) => {
      const inGroup = group.options.map((o) => o.id);
      const mine = now.filter((x) => inGroup.includes(x));
      const others = now.filter((x) => !inGroup.includes(x));
      if (group.max === 1) return mine.includes(id) && group.min === 0 ? others : [...others, id]; // pick one: tapping another swaps
      if (mine.includes(id)) return now.filter((x) => x !== id);
      return mine.length >= group.max ? now : [...now, id];
    });
  const missing = groups.find((g) => g.options.filter((o) => picked.includes(o.id)).length < g.min);
  const unit = item.priceKobo + groups.flatMap((g) => g.options).reduce((sum, o) => sum + (picked.includes(o.id) ? o.priceKobo : 0), 0);

  return (
    <Sheet
      visible
      onClose={onClose}
      footer={
        <View style={styles.addBar}>
          <Stepper value={quantity} min={1} onChange={setQuantity} label={item.name} />
          <Button title={missing ? missing.name : `Add · ${formatNaira(unit * quantity)}`} disabled={!!missing} style={{ flex: 1 }} onPress={() => onAdd(item, { quantity, note: note.trim() || undefined, optionIds: picked })} />
        </View>
      }>
      <Thumb uri={item.imageUrl} emoji={item.emoji} size={120} emojiSize={72} rounded={radius.lg} style={{ alignSelf: 'center', width: '100%', height: item.imageUrl ? 190 : 150 }} />
      <Text variant="title">{item.name}</Text>
      <Text color="muted">{item.description}</Text>
      <Text variant="heading" color="primary">
        {formatNaira(item.priceKobo)}
      </Text>
      {groups.map((group) => (
        <View key={group.id} accessibilityRole="radiogroup" accessibilityLabel={group.name} style={{ gap: spacing.sm }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm }}>
            <Text variant="bodyMedium" color="heading">
              {group.name}
            </Text>
            <Text variant="small" color="muted">
              {group.min > 0 ? (group.max === 1 ? 'Required' : `Choose ${group.min}–${group.max}`) : group.max === 1 ? 'Optional' : `Up to ${group.max}`}
            </Text>
          </View>
          {group.options.map((o) => (
            <OptionRow key={o.id} title={o.name} subtitle={o.priceKobo > 0 ? `+ ${formatNaira(o.priceKobo)}` : 'No extra cost'} selected={picked.includes(o.id)} onPress={() => toggle(group, o.id)} />
          ))}
        </View>
      ))}
      <Input label="Note for the kitchen (optional)" placeholder="e.g. no pepper, extra sauce" value={note} onChangeText={setNote} maxLength={120} />
    </Sheet>
  );
}

// ---------------------------------------------------------------- payment

export const paymentLabels: Record<PaymentMethod, string> = { wallet: 'Vendo Wallet', card: 'Debit card', transfer: 'Bank transfer' };

type PaymentSheetProps = { value: PaymentMethod; totalKobo?: number; onClose: () => void; onChange: (m: PaymentMethod) => void };

export function PaymentSheet({ visible, ...rest }: PaymentSheetProps & { visible: boolean }) {
  return visible ? <PaymentSheetOpen {...rest} /> : null;
}

function PaymentSheetOpen({ value, totalKobo, onClose, onChange }: PaymentSheetProps) {
  const { colors } = useTheme();
  const router = useRouter();
  const wallet = useWallet();
  const bank = useBankAccount();
  const [choice, setChoice] = useState(value);
  const balance = wallet.data?.balanceKobo ?? 0;
  const short = totalKobo !== undefined && balance < totalKobo;
  const icon = (Icon: typeof Wallet) => (
    <View style={[styles.payIcon, { backgroundColor: colors.primarySoft }]}>
      <Icon size={18} color={colors.primary} />
    </View>
  );

  return (
    <Sheet
      visible
      onClose={onClose}
      title="Payment method"
      footer={
        <Button
          title="Confirm"
          onPress={() => {
            onChange(choice);
            onClose();
          }}
        />
      }>
      <View accessibilityRole="radiogroup" style={{ gap: spacing.sm }}>
        {bank.data ? (
          <OptionRow
            title="Bank transfer to Vendo"
            subtitle={`Send it to Vendo’s ${bank.data.bankName} account; we confirm it, usually within 30 minutes`}
            selected={choice === 'transfer'}
            onPress={() => setChoice('transfer')}
            left={icon(Building2)}
          />
        ) : null}
        <OptionRow title="Vendo Wallet" subtitle={`Balance ${formatNaira(balance)}${short ? ' — not enough for this order' : ''}`} selected={choice === 'wallet'} onPress={() => setChoice('wallet')} left={icon(Wallet)} />
        <OptionRow
          title="Pay online"
          subtitle="Card, bank transfer or OPay on Whop’s secure checkout"
          selected={choice === 'card' || (choice === 'transfer' && !bank.data)}
          onPress={() => setChoice('card')}
          left={icon(CreditCard)}
        />
      </View>
      {short && choice === 'wallet' ? (
        <Button
          title="Top up wallet"
          variant="secondary"
          onPress={() => {
            onClose();
            router.push('/wallet/top-up');
          }}
        />
      ) : null}
    </Sheet>
  );
}

// ---------------------------------------------------------------- address

/** Pick a place: saved addresses first, or search the city. */
type AddressSheetProps = { title: string; onClose: () => void; onSelect: (place: Place) => void };

export function AddressSheet({ visible, ...rest }: AddressSheetProps & { visible: boolean }) {
  return visible ? <AddressSheetOpen {...rest} /> : null;
}

function AddressSheetOpen({ title, onClose, onSelect }: AddressSheetProps) {
  const { colors } = useTheme();
  const saved = useAddresses((s) => s.addresses);
  const [query, setQuery] = useState('');
  const results = usePlaceSearch(query);

  const choose = (place: Place) => {
    onSelect(place);
    onClose();
  };
  // asks for the phone's position, then for the address there; a spot outside the city is refused by the server with a clear message
  const here = useMutation({ mutationFn: async () => { const at = await currentCoords(); return api.reversePlace(at.lat, at.lng); }, onSuccess: choose });

  return (
    <Sheet visible onClose={onClose} title={title}>
      <Input placeholder="Search street, area or landmark" value={query} onChangeText={setQuery} autoCorrect={false} left={<Search size={18} color={colors.subtle} />} />
      <Pressable accessibilityRole="button" disabled={here.isPending} onPress={() => here.mutate()} style={({ pressed }) => [styles.place, { borderColor: colors.line }, pressed && { opacity: 0.7 }]}>
        <View style={[styles.payIcon, { backgroundColor: colors.primarySoft }]}>{here.isPending ? <ActivityIndicator color={colors.primary} /> : <LocateFixed size={18} color={colors.primary} />}</View>
        <View style={{ flex: 1 }}>
          <Text variant="bodyMedium" color="primary">
            Use my current location
          </Text>
          <Text variant="small" color={here.isError ? 'danger' : 'muted'}>
            {here.isError ? here.error.message : here.isPending ? 'Finding where you are…' : 'We’ll fill in the address where you are now'}
          </Text>
        </View>
      </Pressable>
      {query.trim().length >= 3 ? (
        <PlaceResults {...results} onSelect={choose} />
      ) : (
        <>
          <Text variant="eyebrow">Saved addresses</Text>
          {saved.length === 0 ? <Text color="muted">No saved addresses yet. Search above to find a place.</Text> : null}
          {saved.map((a) => (
            <PlaceRow key={a.id} title={a.label} subtitle={a.address} onPress={() => choose(a)} />
          ))}
        </>
      )}
    </Sheet>
  );
}

const newSession = () => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

/**
 * Type-ahead address search in the customer's city (Google Places, through our server). One "session"
 * covers the typing and the place chosen, which is how Google prices it; a new one starts after each pick.
 */
export function usePlaceSearch(query: string) {
  const [debounced, setDebounced] = useState(query);
  const [session, setSession] = useState(newSession);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query]);
  const cityId = useCity((c) => c.city?.id);
  const results = useQuery({ queryKey: ['places', cityId, debounced, session], queryFn: () => api.suggestPlaces(debounced, session), enabled: debounced.length >= 3 && !!cityId, staleTime: 300_000 });
  const chosen = useMutation({ mutationFn: (s: PlaceSuggestion) => (s.place ? Promise.resolve(s.place) : api.placeDetails(s.id, session)), onSuccess: () => setSession(newSession()) });
  return { ...results, chosen };
}

export function PlaceResults({ data, isFetching, isError, error, chosen, onSelect }: ReturnType<typeof usePlaceSearch> & { onSelect: (p: Place) => void }) {
  const { colors } = useTheme();
  // say what the server said: "no connection" and "search isn't set up for this city" need different fixes
  if (isError) return <Text color="danger">{error instanceof ApiError && error.status ? `Address search isn’t available right now. ${error.message}` : 'Address search isn’t available right now. Check your connection and try again.'}</Text>;
  if (!data && isFetching) return <ActivityIndicator color={colors.primary} style={{ marginVertical: spacing.lg }} />;
  if (data && data.length === 0) return <Text color="muted">No places found. Try a nearby landmark or a main road.</Text>;
  const google = data?.some((s) => !s.place);
  return (
    <>
      {data?.map((s) => (
        <PlaceRow key={s.id} title={s.title} subtitle={s.subtitle} loading={chosen.isPending && chosen.variables?.id === s.id} onPress={() => !chosen.isPending && chosen.mutate(s, { onSuccess: onSelect })} />
      ))}
      {chosen.isError ? <Text color="danger">{chosen.error.message}</Text> : null}
      {/* Google's terms: suggestions shown without a Google map carry its attribution */}
      {google ? (
        <Text variant="caption" color="subtle" style={{ textAlign: 'right' }}>
          Powered by Google
        </Text>
      ) : null}
    </>
  );
}

function PlaceRow({ title, subtitle, loading, onPress }: { title: string; subtitle?: string; loading?: boolean; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.place, { borderColor: colors.line }, pressed && { opacity: 0.7 }]}>
      <View style={[styles.payIcon, { backgroundColor: colors.primarySoft }]}>
        {loading ? <ActivityIndicator color={colors.primary} /> : <MapPin size={18} color={colors.primary} />}
      </View>
      <View style={{ flex: 1 }}>
        <Text variant="bodyMedium">{title}</Text>
        {subtitle ? (
          <Text variant="small" color="muted" numberOfLines={2}>
            {subtitle}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

// ---------------------------------------------------------------- schedule

/** "Now" or "Schedule" option cards plus the sheet for choosing a day and time. */
export function WhenPicker({ value, onChange, nowLabel, nowHint }: { value: string | null; onChange: (iso: string | null) => void; nowLabel: string; nowHint: string }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const days = scheduleSlots();
  const [day, setDay] = useState(0);
  // a time of the customer's own choosing, in 15-minute steps, at least an hour from now
  const [custom, setCustom] = useState<Date | null>(null);
  const startCustom = () => {
    const first = days[day]?.slots[0] ?? earliestSchedule();
    setCustom(new Date(Math.max(first.getTime(), earliestSchedule().getTime())));
  };
  const nudge = (minutes: number) => setCustom((c) => (c ? new Date(Math.max(earliestSchedule().getTime(), c.getTime() + minutes * 60_000)) : c));
  const icon = (Icon: typeof Zap) => (
    <View style={[styles.payIcon, { backgroundColor: colors.primarySoft }]}>
      <Icon size={18} color={colors.primary} />
    </View>
  );
  return (
    <View accessibilityRole="radiogroup" style={{ gap: spacing.sm }}>
      <OptionRow title={nowLabel} subtitle={nowHint} selected={value === null} onPress={() => onChange(null)} left={icon(Zap)} />
      <OptionRow title="Schedule" subtitle={value ? formatDateTime(value) : 'Pick a day and time'} selected={value !== null} onPress={() => setOpen(true)} left={icon(CalendarClock)} />
      <Sheet visible={open} onClose={() => setOpen(false)} title="Schedule for later">
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.sm }}>
          {days.map((d, i) => (
            <Chip
              key={d.day}
              label={d.day}
              selected={i === day}
              onPress={() => {
                setDay(i);
                // keep the chosen clock time, on the new day
                if (custom) setCustom(new Date(Math.max(earliestSchedule().getTime(), new Date(d.slots[0].getFullYear(), d.slots[0].getMonth(), d.slots[0].getDate(), custom.getHours(), custom.getMinutes()).getTime())));
              }}
            />
          ))}
        </ScrollView>
        <View style={styles.slots}>
          {days[day]?.slots.map((slot) => {
            const iso = slot.toISOString();
            return (
              <Chip
                key={iso}
                label={formatTime(slot)}
                selected={value === iso}
                onPress={() => {
                  onChange(iso);
                  setOpen(false);
                }}
              />
            );
          })}
          <Chip label="Custom time" selected={custom !== null} onPress={() => (custom ? setCustom(null) : startCustom())} />
        </View>
        {custom ? (
          <View style={[styles.custom, { backgroundColor: colors.surfaceAlt }]}>
            <Text variant="small" color="muted" center>
              {dayLabel(custom)}
            </Text>
            <View style={styles.customRow}>
              <IconButton icon={Minus} label="15 minutes earlier" onPress={() => nudge(-15)} />
              <Text variant="title" style={{ minWidth: 130 }} center accessibilityLiveRegion="polite">
                {formatTime(custom)}
              </Text>
              <IconButton icon={Plus} label="15 minutes later" onPress={() => nudge(15)} />
            </View>
            <View style={styles.customRow}>
              <Chip label="− 1 hour" onPress={() => nudge(-60)} />
              <Chip label="+ 1 hour" onPress={() => nudge(60)} />
            </View>
            <Button
              title={`Set ${formatDateTime(custom.toISOString())}`}
              onPress={() => {
                onChange(custom.toISOString());
                setOpen(false);
              }}
            />
          </View>
        ) : null}
        <Text variant="small" color="subtle">
          We start finding a rider about 15 minutes before {days[day] ? dayLabel(days[day].slots[0]).toLowerCase() : 'the'} pickup time.
        </Text>
      </Sheet>
    </View>
  );
}

// ---------------------------------------------------------------- rating

export function RatingSheet({ visible, riderName, loading, onClose, onSubmit }: { visible: boolean; riderName?: string; loading?: boolean; onClose: () => void; onSubmit: (rating: number, comment: string) => void }) {
  const { colors } = useTheme();
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState('');
  return (
    <Sheet visible={visible} onClose={onClose} title="Rate your delivery" footer={<Button title="Submit rating" disabled={rating === 0} loading={loading} onPress={() => onSubmit(rating, comment.trim())} />}>
      <Text color="muted">How was {riderName ?? 'your rider'}?</Text>
      <View accessibilityRole="radiogroup" style={styles.stars}>
        {[1, 2, 3, 4, 5].map((n) => (
          <Pressable key={n} accessibilityRole="radio" accessibilityLabel={`${n} star${n === 1 ? '' : 's'}`} accessibilityState={{ selected: rating === n }} onPress={() => setRating(n)} hitSlop={6}>
            <Star size={40} color={colors.warning} fill={n <= rating ? colors.warning : 'transparent'} />
          </Pressable>
        ))}
      </View>
      <Input label="Anything to add? (optional)" placeholder="Tell us what went well or what didn’t" value={comment} onChangeText={setComment} multiline maxLength={300} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  addBar: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  payIcon: { width: 40, height: 40, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  place: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.md, borderBottomWidth: StyleSheet.hairlineWidth },
  slots: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  custom: { gap: spacing.md, padding: spacing.lg, borderRadius: radius.lg },
  customRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.md },
  stars: { flexDirection: 'row', justifyContent: 'center', gap: spacing.sm, paddingVertical: spacing.sm },
});
