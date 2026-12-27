import { Image } from 'expo-image';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Bike, Camera, Clock, Copy, Fingerprint, Lock, Phone, Share2, Truck } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Linking, Share, StyleSheet, View } from 'react-native';

import { useAcceptDelivery, useCancelDeal, useConfirmReceived, useMarkSent, useDeal, useNewInvite, usePayDeal, usePayoutBank, useSellerAcknowledge, useAddPhoto, useMarkReady, usePhotoUrl, type Deal, type PayChannel } from '@/api/safepay';
import { useBankAccount } from '@/api/bankTransfer';
import { EvidenceRow, firstName, localPhone, Milestones, MoneyBreakdown } from '@/components/safepay';
import { Badge, Button, Card, IconButton, Input, Row, Screen, SectionHeader, Sheet, Text, Thumb } from '@/components/ui';
import { formatDateTime } from '@/lib/dates';
import { formatNaira } from '@/lib/money';
import { canCancelDeal, categoryEmoji, dealStatusLabel, dealTone, totalsOf, disputeReasons, nextStep, payChannelLabels, timeLeft } from '@/lib/safepay';
import { takePhoto } from '@/lib/photo';
import { confirm } from '@/store/confirm';
import { palette, radius, spacing, useTheme } from '@/theme';

const HELD: Deal['status'][] = ['funded', 'preparing', 'ready_for_collection', 'in_transit', 'delivered_inspection', 'disputed'];

/** One deal: where it is, what happens next, the money, the photos and the history, with the action that's yours to take. */
export default function DealScreen() {
  const { ref } = useLocalSearchParams<{ ref: string }>();
  const { colors } = useTheme();
  const router = useRouter();
  const { data: deal, isPending, isError } = useDeal(ref);
  const pay = usePayDeal();
  const bank = useBankAccount();
  const ack = useSellerAcknowledge();
  const addPhoto = useAddPhoto();
  const markReady = useMarkReady();
  const payoutBank = usePayoutBank();
  const [capturing, setCapturing] = useState(false);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const accept = useAcceptDelivery();
  const cancel = useCancelDeal();
  const reinvite = useNewInvite();
  const [paying, setPaying] = useState(false);
  // Whop's checkout offers card, transfer and OPay itself
  const channel: PayChannel = 'card';
  const [camera, setCamera] = useState(false);
  const markSent = useMarkSent();
  const received = useConfirmReceived();
  const [sending, setSending] = useState(false);
  const [courier, setCourier] = useState('');
  const [tracking, setTracking] = useState('');
  const now = useNow(deal?.status === 'delivered_inspection');

  if (isPending || !deal)
    return <Screen scroll={false}>{isPending ? <ActivityIndicator color={colors.primary} style={{ marginTop: spacing.xxl }} /> : <Text color={isError ? 'danger' : 'muted'}>We couldn’t find that deal.</Text>}</Screen>;

  const buyer = deal.role === 'buyer';
  const other = firstName(deal.counterparty.name);
  const totals = totalsOf(deal);
  const error = captureError ?? [pay, ack, markReady, markSent, received, accept, cancel, reinvite].find((m) => m.isError)?.error?.message;
  const sellerPhotos = deal.evidence.filter((e) => e.kind === 'seller_item_photo').length;
  const own = deal.delivery.method === 'own';
  const report = () => router.push({ pathname: '/pay/[ref]/dispute', params: { ref: deal.ref } });
  const shoot = async () => {
    setCaptureError(null);
    setCapturing(true);
    try {
      const shot = await takePhoto('camera');
      if (shot) await addPhoto.mutateAsync({ ref: deal.ref, kind: 'seller_item_photo', photo: shot });
      setCamera(false);
    } catch (e) {
      setCaptureError(e instanceof Error ? e.message : 'We couldn’t take the photo. Try again.');
    } finally {
      setCapturing(false);
    }
  };

  const footer = (() => {
    if (buyer && deal.status === 'awaiting_payment') return <Button title={`Pay ${formatNaira(totals.buyerPays)}`} onPress={() => setPaying(true)} />;
    if (!buyer && deal.status === 'funded') return <Button title="I’m packing the item" loading={ack.isPending} onPress={() => ack.mutate(deal.ref)} />;
    if (!buyer && deal.status === 'preparing' && !sellerPhotos)
      return <Button title="Take packed-item photo" icon={<Camera size={18} color={colors.onPrimary} />} onPress={() => setCamera(true)} />;
    // Vendo needs somewhere to pay the seller before the item goes out
    if (!buyer && deal.status === 'preparing' && payoutBank.isSuccess && !payoutBank.data)
      return <Button title="Add your payout account" onPress={() => router.push('/pay/payout')} />;
    if (!buyer && deal.status === 'preparing')
      return (
        <View style={styles.footerRow}>
          {sellerPhotos < 4 ? <Button title="Another photo" variant="secondary" icon={<Camera size={18} color={colors.heading} />} onPress={() => setCamera(true)} style={{ flex: 1 }} /> : null}
          {own ? (
            <Button title="I’ve sent it" style={{ flex: 1 }} onPress={() => setSending(true)} />
          ) : (
          <Button
            title="Ready for pickup"
            loading={markReady.isPending}
            style={{ flex: 1 }}
            onPress={() =>
              confirm({
                title: 'Is it packed and sealed?',
                message: 'A Vendo rider will be sent to pick it up. Make sure the item matches what you agreed and what your photo shows.',
                confirmLabel: 'Yes, it’s ready',
                cancelLabel: 'Not yet',
                onConfirm: () => markReady.mutate(deal.ref),
              })
            }
          />
          )}
        </View>
      );
    // own delivery: the buyer says when it arrives, or reports it if it never does
    if (buyer && own && deal.status === 'in_transit')
      return (
        <View style={styles.footerRow}>
          <Button title="Report a problem" variant="secondary" onPress={report} style={{ flex: 1 }} />
          <Button
            title="I’ve received it"
            loading={received.isPending}
            style={{ flex: 1 }}
            onPress={() =>
              confirm({
                title: 'Has it arrived?',
                message: `Your ${deal.inspectionHours} hours to check the item start now. If you don’t accept it or report a problem in that time, payment goes to ${other}.`,
                confirmLabel: 'Yes, I have it',
                cancelLabel: 'Not yet',
                onConfirm: () => received.mutate(deal.ref),
              })
            }
          />
        </View>
      );
    if (buyer && deal.status === 'delivered_inspection')
      return (
        <View style={styles.footerRow}>
          <Button title="Report a problem" variant="secondary" onPress={report} style={{ flex: 1 }} />
          <Button
            title="Accept item"
            loading={accept.isPending}
            style={{ flex: 1 }}
            onPress={() =>
              confirm({
                title: 'Accept the item?',
                message: `${formatNaira(totals.sellerGets)} will be released to ${other}. You can’t report a problem after this.`,
                confirmLabel: 'Accept and release',
                cancelLabel: 'Not yet',
                onConfirm: () => accept.mutate(deal.ref),
              })
            }
          />
        </View>
      );
    return undefined;
  })();

  return (
    <Screen footer={footer}>
      <View style={styles.head}>
        <Thumb emoji={categoryEmoji(deal.item.category)} size={60} />
        <View style={{ flex: 1, gap: 4 }}>
          <Text variant="heading">{deal.item.title}</Text>
          <Badge label={dealStatusLabel(deal.status)} tone={dealTone(deal.status)} />
          <Text variant="caption" color="subtle">
            {deal.ref} · {buyer ? 'Buying from' : 'Selling to'} {deal.counterparty.name}
          </Text>
        </View>
      </View>

      <Milestones deal={deal} />

      <View style={[styles.next, { backgroundColor: colors.primarySoft }]}>
        <Text variant="smallMedium" color="primary">
          What happens next
        </Text>
        <Text>{nextStep(deal.status, deal.role, other, deal.delivery.method)}</Text>
        {deal.status === 'delivered_inspection' && deal.inspectionEndsAt ? (
          <View style={styles.inline}>
            <Clock size={16} color={colors.primary} />
            <Text variant="smallMedium" color="primary">
              {timeLeft(deal.inspectionEndsAt, now)} to check the item
            </Text>
          </View>
        ) : null}
        {deal.onHold ? (
          <Text variant="smallMedium" color="warning">
            Vendo has put this deal on hold. Payment can’t be released until the hold is lifted.
          </Text>
        ) : null}
        {deal.status === 'payment_processing' || deal.status === 'release_pending' || deal.status === 'refund_pending' ? <ActivityIndicator color={colors.primary} style={{ alignSelf: 'flex-start' }} /> : null}
      </View>

      {error ? <Text color="danger">{error}</Text> : null}

      {deal.status === 'awaiting_counterparty' && deal.invite ? (
        <Card>
          <Text variant="caption" color="subtle">
            Invite code
          </Text>
          {deal.invite.code ? (
            <>
              <Text variant="display" style={{ letterSpacing: 4 }} selectable>
                {deal.invite.code}
              </Text>
              <Text variant="small" color="muted">
                Send it to {deal.counterparty.name} ({localPhone(deal.counterparty.phone)}). It expires {formatDateTime(deal.invite.expiresAt)}.
              </Text>
              <Button
                title="Share invite"
                variant="secondary"
                icon={<Share2 size={18} color={colors.heading} />}
                onPress={() => void Share.share({ message: `${firstName(deal.counterparty.name)}, let’s use Vendo Pay for the ${deal.item.title}. The money is held until the item is delivered. Open the Vendo app, tap Vendo Pay → Enter code, and use ${deal.invite!.code}.` })}
              />
            </>
          ) : (
            <>
              <Text variant="small" color="muted">
                For your safety the code is only shown once. If you didn’t send it to {firstName(deal.counterparty.name)}, get a new one; the old code stops working.
              </Text>
              <Button title="Get a new code" variant="secondary" loading={reinvite.isPending} onPress={() => reinvite.mutate(deal.ref)} />
            </>
          )}
        </Card>
      ) : null}

      {deal.shipment && ['ready_for_collection', 'in_transit', 'delivered_inspection'].includes(deal.status) ? (
        <Card>
          <View style={styles.inline}>
            <Bike size={18} color={colors.primary} />
            <Text variant="bodyMedium" style={{ flex: 1 }}>
              {deal.shipment.rider ? [deal.shipment.rider.name, deal.shipment.rider.plate].filter(Boolean).join(' · ') : 'Finding a rider…'}
            </Text>
            {deal.shipment.rider?.phone ? <IconButton icon={Phone} label={`Call ${deal.shipment.rider.name}`} tone="soft" onPress={() => Linking.openURL(`tel:${deal.shipment!.rider!.phone}`)} /> : null}
          </View>
          {!buyer && deal.status === 'ready_for_collection' ? (
            <Text variant="small" color="muted">
              The rider will write <Text variant="smallMedium">{deal.shipment.code}</Text> on your package and photograph it. Check the code matches before you hand it over.
            </Text>
          ) : null}
          {buyer && deal.shipment.deliveryCode ? (
            <Text variant="small" color="muted">
              Give the rider your delivery code only when you have the package in your hands: <Text variant="smallMedium">{deal.shipment.deliveryCode}</Text>
            </Text>
          ) : null}
          {buyer && deal.shipment.code && deal.status === 'in_transit' ? (
            <Text variant="small" color="muted">
              The package should have <Text variant="smallMedium">{deal.shipment.code}</Text> written on it.
            </Text>
          ) : null}
          <Text variant="caption" color="subtle">
            Delivery {deal.shipment.ref}
          </Text>
        </Card>
      ) : null}

      {own && ['preparing', 'in_transit', 'delivered_inspection', 'disputed', 'release_pending', 'settled'].includes(deal.status) ? (
        <Card>
          <View style={styles.inline}>
            <Truck size={18} color={colors.primary} />
            <Text variant="bodyMedium" style={{ flex: 1 }}>
              {deal.delivery.courier ? `Sent with ${deal.delivery.courier.name}` : 'The seller arranges delivery'}
            </Text>
          </View>
          {deal.delivery.courier?.tracking ? (
            <Text variant="small" color="muted" selectable>
              Tracking or waybill number: <Text variant="smallMedium">{deal.delivery.courier.tracking}</Text>
            </Text>
          ) : null}
          {!buyer && deal.delivery.dropoff.address ? (
            <Text variant="small" color="muted" selectable>
              Send it to {deal.counterparty.name}, {deal.delivery.dropoff.address}
              {deal.delivery.dropoff.note ? ` (${deal.delivery.dropoff.note})` : ''}. Phone: {localPhone(deal.counterparty.phone)}
            </Text>
          ) : null}
        </Card>
      ) : null}

      {deal.dispute ? (
        <Card>
          <Text variant="bodyMedium">{disputeReasons.find((r) => r.value === deal.dispute!.reason)?.label}</Text>
          <Text variant="small" color="muted">
            {deal.dispute.details}
          </Text>
          <Text variant="caption" color="subtle">
            Reported {formatDateTime(deal.dispute.openedAt)}
            {deal.dispute.decision ? ` · Decision: ${deal.dispute.decision === 'refund' ? `refund the buyer ${formatNaira(deal.priceKobo)} (fees aren’t refunded)` : 'release to the seller'}` : ' · Under review'}
          </Text>
        </Card>
      ) : null}

      <SectionHeader title="Money" />
      {HELD.includes(deal.status) ? (
        <View style={styles.inline}>
          <Lock size={16} color={colors.success} />
          <Text variant="smallMedium" color="success">
            {formatNaira(totals.buyerPays)} held by Vendo’s payment partner
          </Text>
        </View>
      ) : null}
      <MoneyBreakdown terms={deal} role={deal.role} />

      <SectionHeader title="Details" />
      <Card>
        <Text variant="small" color="muted">
          {deal.item.description}
        </Text>
        <View style={[styles.rule, { backgroundColor: colors.line }]} />
        <Row label={buyer ? 'Seller' : 'Buyer'} value={`${deal.counterparty.name} · ${localPhone(deal.counterparty.phone)}`} />
        <Row label="Pick up" value={deal.delivery.pickup.address ?? deal.delivery.pickup.city} />
        <Row label="Deliver to" value={deal.delivery.dropoff.address ?? deal.delivery.dropoff.city} />
        <Row
          label="Delivery"
          value={`${deal.delivery.method === 'own' ? 'Arranged by the seller' : deal.delivery.scope === 'interstate' ? 'Vendo, interstate' : 'Vendo, within the state'}${deal.delivery.distanceM ? ` · about ${Math.max(1, Math.round(deal.delivery.distanceM / 1000))} km` : ''}`}
        />
        <Row label="Time to check" value={`${deal.inspectionHours} hours after delivery`} />
        {deal.payment ? <Row label="Paid by" value={payChannelLabels[deal.payment.channel]} /> : null}
        <View style={[styles.rule, { backgroundColor: colors.line }]} />
        <View style={styles.inline}>
          <Fingerprint size={16} color={colors.subtle} />
          <Text variant="caption" color="subtle" style={{ flex: 1 }}>
            Terms version {deal.terms.version} · {deal.terms.hash.slice(0, 8)}…{deal.terms.hash.slice(-6)} · {deal.terms.acceptedByThem ? 'accepted by both of you' : `waiting for ${other}`}
          </Text>
        </View>
      </Card>

      {deal.evidence.length ? (
        <>
          <SectionHeader title="Photos" />
          <Text variant="small" color="subtle">
            Each photo is stored with a fingerprint, so it can’t be changed or swapped later. If there’s a problem, a Vendo officer looks at them. Tap one to see it.
          </Text>
          {deal.evidence.map((e) => (
            <EvidenceRow key={e.id} item={e} onPress={() => setViewing(e.id)} />
          ))}
        </>
      ) : null}

      <SectionHeader title="History" />
      <View style={{ gap: spacing.md }}>
        {[...deal.events].reverse().map((e, i) => (
          <View key={`${e.at}-${i}`} style={styles.event}>
            <View style={[styles.eventDot, { backgroundColor: i === 0 ? colors.primary : colors.line }]} />
            <View style={{ flex: 1 }}>
              <Text variant="smallMedium" color="heading">
                {e.label}
              </Text>
              {e.detail ? (
                <Text variant="small" color="muted">
                  {e.detail}
                </Text>
              ) : null}
              <Text variant="caption" color="subtle">
                {formatDateTime(e.at)}
              </Text>
            </View>
          </View>
        ))}
      </View>

      {canCancelDeal(deal.status) ? (
        <Button
          title="Cancel deal"
          variant="ghost"
          loading={cancel.isPending}
          onPress={() =>
            confirm({
              title: 'Cancel this deal?',
              message: `${other} will be told. No money has moved, so there’s nothing to refund.`,
              confirmLabel: 'Cancel deal',
              cancelLabel: 'Keep it',
              destructive: true,
              onConfirm: () => cancel.mutate(deal.ref),
            })
          }
        />
      ) : null}

      <Sheet
        visible={paying}
        onClose={() => setPaying(false)}
        title={`Pay ${formatNaira(totals.buyerPays)}`}
        footer={
          <View style={{ gap: spacing.sm }}>
            {bank.data ? (
              <Button
                title="Pay by bank transfer"
                onPress={() => {
                  setPaying(false);
                  router.push({ pathname: '/bank-transfer', params: { dealRef: deal.ref } });
                }}
              />
            ) : null}
            <Button
              title={bank.data ? 'Pay online instead' : 'Continue to payment'}
              variant={bank.data ? 'secondary' : 'primary'}
              loading={pay.isPending}
              onPress={() => pay.mutate({ ref: deal.ref, channel }, { onSuccess: () => setPaying(false) })}
            />
          </View>
        }>
        <Text color="muted">The money goes into a hold, not to {other}. It’s released only after you accept the item or the {deal.inspectionHours}-hour check time ends.</Text>
        {bank.data ? <Text color="muted">Send it straight to Vendo’s {bank.data.bankName} account; we confirm it once we see the money, usually within 30 minutes.</Text> : null}
        <Text color="muted">{bank.data ? 'Or pay' : 'You’ll pay'} by card, bank transfer or OPay on Whop’s secure checkout.</Text>
        <Text variant="small" color="subtle">
          Your deal only moves on when Vendo confirms the money arrived, not from a screenshot or receipt.
        </Text>
      </Sheet>

      <Sheet
        visible={sending}
        onClose={() => setSending(false)}
        title="How did you send it?"
        footer={
          <Button
            title="Confirm it’s sent"
            loading={markSent.isPending}
            onPress={() => {
              if (courier.trim().length < 2) return;
              markSent.mutate({ ref: deal.ref, courier: courier.trim(), tracking: tracking.trim() }, { onSuccess: () => setSending(false) });
            }}
          />
        }>
        <Text color="muted">The buyer sees these details so they can follow the package. Only confirm once it has left your hands.</Text>
        <Input label="Courier or how you sent it" placeholder="e.g. GIG Logistics, a park waybill, by hand" value={courier} onChangeText={setCourier} maxLength={60} error={markSent.isError ? markSent.error.message : null} />
        <Input label="Tracking or waybill number (optional)" placeholder="e.g. GIG-55012" value={tracking} onChangeText={setTracking} maxLength={100} autoCapitalize="characters" />
      </Sheet>

      <Sheet
        visible={camera}
        onClose={() => setCamera(false)}
        title="Packed-item photo"
        footer={<Button title={addPhoto.isPending ? 'Uploading…' : 'Open camera'} icon={<Camera size={18} color={colors.onPrimary} />} loading={capturing} onPress={() => void shoot()} />}>
        <View style={[styles.viewfinder, { backgroundColor: palette.navy }]}>
          <View style={styles.frame} />
          <View style={styles.refTag}>
            <Copy size={14} color="#fff" />
            <Text variant="caption" style={{ color: '#fff' }}>
              Show “{deal.ref}” in the photo
            </Text>
          </View>
        </View>
        <Text variant="small">• The item is inside and the package is sealed</Text>
        <Text variant="small">• Write the deal reference on the package, or put a note on top</Text>
        <Text variant="small">• Good light, the whole package in the frame</Text>
        <Text variant="small" color="subtle">
          Take it now with the camera. Photos from your gallery can’t be used for this.
        </Text>
        {captureError ? <Text color="danger">{captureError}</Text> : null}
      </Sheet>

      <PhotoSheet dealRef={deal.ref} evidenceId={viewing} onClose={() => setViewing(null)} />
    </Screen>
  );
}

/** One photo, opened through a link that expires after a minute. */
function PhotoSheet({ dealRef, evidenceId, onClose }: { dealRef: string; evidenceId: string | null; onClose: () => void }) {
  const { colors } = useTheme();
  const url = usePhotoUrl(dealRef, evidenceId);
  return (
    <Sheet visible={!!evidenceId} onClose={onClose} title="Photo">
      {url.isPending ? (
        <ActivityIndicator color={colors.primary} />
      ) : url.isError ? (
        <Text color="danger">{url.error.message}</Text>
      ) : url.data ? (
        <Image source={{ uri: url.data }} style={{ width: '100%', aspectRatio: 3 / 4, borderRadius: 12, backgroundColor: colors.surfaceAlt }} contentFit="contain" accessibilityLabel="Deal photo" />
      ) : (
        <Text color="muted">This photo isn’t available.</Text>
      )}
    </Sheet>
  );
}


/** Re-renders every 30 s while a countdown is on screen. */
function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [active]);
  return now;
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', gap: spacing.md, alignItems: 'center' },
  next: { padding: spacing.lg, borderRadius: radius.lg, gap: spacing.xs },
  inline: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  footerRow: { flexDirection: 'row', gap: spacing.sm },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: spacing.xs },
  event: { flexDirection: 'row', gap: spacing.md },
  eventDot: { width: 10, height: 10, borderRadius: 5, marginTop: 6 },
  viewfinder: { height: 220, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  frame: { width: '70%', height: '62%', borderRadius: radius.md, borderWidth: 2, borderColor: 'rgba(255,255,255,0.7)', borderStyle: 'dashed' },
  refTag: { position: 'absolute', bottom: spacing.md, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: spacing.md, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: 'rgba(255,255,255,0.18)' },
});
