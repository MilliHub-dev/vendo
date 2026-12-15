import type { DealCategory, DealRole, DealStatus, DisputeReason, FeePayer, PayChannel } from '@/api/safepay/types';
import type { Kobo } from '@/lib/money';

/**
 * PLACEHOLDER fee: the spec leaves fee levels to management (section 18). 1.5% with a ₦100 minimum
 * and ₦2,000 cap is only for the preview. The server will price deals; the app just shows its numbers.
 */
export function dealFee(priceKobo: Kobo): Kobo {
  return Math.min(200_000, Math.max(10_000, Math.round(priceKobo * 0.015)));
}

/** What the buyer pays in, and what the seller receives on release. */
const buyerPart = (amount: Kobo, paidBy: FeePayer) => (paidBy === 'buyer' ? amount : paidBy === 'split' ? Math.ceil(amount / 2) : 0);
/** Same arithmetic as the server: the buyer and seller each pay their share of the Vendo Pay fee and of delivery. */
export function dealTotals(priceKobo: Kobo, feeKobo: Kobo, feePaidBy: FeePayer, deliveryKobo: Kobo = 0, deliveryPaidBy: FeePayer = 'buyer') {
  const buyerShare = buyerPart(feeKobo, feePaidBy), sellerShare = feeKobo - buyerShare;
  const buyerDelivery = buyerPart(deliveryKobo, deliveryPaidBy), sellerDelivery = deliveryKobo - buyerDelivery;
  return { buyerPays: priceKobo + buyerShare + buyerDelivery, sellerGets: priceKobo - sellerShare - sellerDelivery, buyerShare, sellerShare, buyerDelivery, sellerDelivery };
}
/** Totals for anything shaped like a deal (a deal, an invite, a draft). */
export const totalsOf = (d: { priceKobo: Kobo; feeKobo: Kobo; feePaidBy: FeePayer; delivery?: { feeKobo: Kobo; paidBy: FeePayer } | null }) =>
  dealTotals(d.priceKobo, d.feeKobo, d.feePaidBy, d.delivery?.feeKobo ?? 0, d.delivery?.paidBy ?? 'buyer');

/** "within Abuja" or "Abuja → Lagos" */
export const routeLabel = (d: { scope: 'within_state' | 'interstate'; pickup: { city: string }; dropoff: { city: string } }) =>
  d.scope === 'interstate' ? `${d.pickup.city} → ${d.dropoff.city}` : `within ${d.pickup.city}`;

export const MIN_PRICE_KOBO = 100_000; // ₦1,000
export const MAX_PRICE_KOBO = 50_000_000; // ₦500,000 pilot limit (open decision in the spec)

export const categories: { value: DealCategory; label: string; emoji: string }[] = [
  { value: 'electronics', label: 'Phones & gadgets', emoji: '📱' },
  { value: 'fashion', label: 'Fashion', emoji: '👟' },
  { value: 'home', label: 'Home', emoji: '🛋️' },
  { value: 'beauty', label: 'Beauty', emoji: '💄' },
  { value: 'documents', label: 'Documents', emoji: '📄' },
  { value: 'other', label: 'Other', emoji: '📦' },
];
export const categoryEmoji = (c: DealCategory) => categories.find((x) => x.value === c)?.emoji ?? '📦';

export const inspectionOptions = [24, 48, 72];

export const feePayerLabels: Record<FeePayer, string> = { buyer: 'Buyer pays', seller: 'Seller pays', split: 'Split 50/50' };
export const payChannelLabels: Record<PayChannel, string> = { card: 'Debit card', transfer: 'Bank transfer', ussd: 'USSD' };

export const disputeReasons: { value: DisputeReason; label: string; hint: string }[] = [
  { value: 'not_received', label: 'I didn’t get it', hint: 'The item never arrived' },
  { value: 'not_as_described', label: 'Not as described', hint: 'It’s different from what we agreed' },
  { value: 'damaged', label: 'It’s damaged', hint: 'Broken, cracked or not working' },
  { value: 'wrong_item', label: 'Wrong item', hint: 'I received something else' },
  { value: 'other', label: 'Something else', hint: 'Tell us what happened' },
];

const labels: Record<DealStatus, string> = {
  awaiting_counterparty: 'Waiting to accept',
  awaiting_payment: 'Waiting for payment',
  payment_processing: 'Confirming payment',
  funded: 'Paid · money held',
  preparing: 'Seller is packing',
  ready_for_collection: 'Ready for pickup',
  in_transit: 'On the way',
  delivered_inspection: 'Delivered · inspecting',
  release_pending: 'Releasing payment',
  settled: 'Completed',
  disputed: 'In dispute',
  refund_pending: 'Refund in progress',
  refunded: 'Refunded',
  cancelled: 'Cancelled',
  expired: 'Expired',
};
export const dealStatusLabel = (s: DealStatus) => labels[s];

export type Tone = 'primary' | 'success' | 'muted' | 'danger' | 'warning';
export function dealTone(s: DealStatus): Tone {
  if (s === 'settled') return 'success';
  if (s === 'disputed' || s === 'refund_pending') return 'warning';
  if (s === 'cancelled' || s === 'expired' || s === 'refunded') return 'muted';
  return 'primary';
}

const finished: DealStatus[] = ['settled', 'refunded', 'cancelled', 'expired'];
export const isDealOpen = (s: DealStatus) => !finished.includes(s);
export const canCancelDeal = (s: DealStatus) => s === 'awaiting_counterparty' || s === 'awaiting_payment';

/** The six milestones shown on a deal, and how far along it is. Disputes and refunds sit outside this path. */
export const milestones = ['Agreed', 'Paid', 'Packed', 'Picked up', 'Delivered', 'Released'] as const;
const reached: Partial<Record<DealStatus, number>> = {
  awaiting_counterparty: 0,
  awaiting_payment: 1,
  payment_processing: 1,
  funded: 2,
  preparing: 2,
  ready_for_collection: 3,
  in_transit: 4,
  delivered_inspection: 5,
  release_pending: 5,
  settled: 6,
};
/** number of milestones completed, or null when the deal has left the normal path */
export const milestonesDone = (s: DealStatus): number | null => reached[s] ?? null;

/** One line telling this person what happens next, from their side of the deal. */
export function nextStep(s: DealStatus, role: DealRole, other: string): string {
  const buyer = role === 'buyer';
  switch (s) {
    case 'awaiting_counterparty':
      return `Waiting for ${other} to accept the terms. Share the invite if you haven’t yet.`;
    case 'awaiting_payment':
      return buyer ? 'Pay to start the deal. Vendo holds your money until you receive the item and accept it.' : `Waiting for ${other} to pay. You’ll be told the moment the money is held.`;
    case 'payment_processing':
      return 'We’re waiting for the payment provider to confirm. This usually takes a few seconds.';
    case 'funded':
      return buyer ? `Your money is held safely. Waiting for ${other} to start packing.` : 'The buyer’s money is held. Confirm you’re packing the item to continue.';
    case 'preparing':
      return buyer ? `${other} is packing your item.` : 'Pack and seal the item, then take a photo in the app with the deal reference visible.';
    case 'ready_for_collection':
      return 'A Vendo rider is on the way to pick it up. They’ll write a code on the package and photograph it.';
    case 'in_transit':
      return buyer ? 'Your item is on the way. Have your delivery code ready for the rider.' : 'The rider has the item and is delivering it.';
    case 'delivered_inspection':
      return buyer ? 'Check the item. Accept it to release payment, or report a problem before the time runs out.' : `Delivered. Payment is released when ${other} accepts or the inspection time ends.`;
    case 'release_pending':
      return 'Releasing payment to the seller. We wait for the payment provider to confirm.';
    case 'settled':
      return buyer ? 'Done. Payment was released to the seller.' : 'Done. Your payment has been released.';
    case 'disputed':
      return 'A Vendo dispute officer is reviewing the photos and messages. No money moves until they decide.';
    case 'refund_pending':
      return 'The buyer is being refunded. We wait for the payment provider to confirm.';
    case 'refunded':
      return buyer ? 'Your money was refunded.' : 'The buyer was refunded.';
    case 'cancelled':
      return 'This deal was cancelled. No money moved.';
    case 'expired':
      return 'This invite expired before it was accepted.';
  }
}

/** "1d 4h left", "3h 20m left", or "Time’s up" */
export function timeLeft(iso: string, now = Date.now()): string {
  const ms = new Date(iso).getTime() - now;
  if (ms <= 0) return 'Time’s up';
  const mins = Math.floor(ms / 60_000);
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  return d ? `${d}d ${h}h left` : h ? `${h}h ${m}m left` : `${m}m left`;
}
