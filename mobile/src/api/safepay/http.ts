/**
 * Vendo Pay over the Vendo API (server/src/modules/safepay). Turns the server's snake_case answers
 * into the app's Deal shape. Only the server decides that money moved; this client never assumes it.
 */
import { ApiError, idempotencyKey, request } from '@/api/http/request';
import { banks } from '@/lib/banks';
import { openPaymentPage } from '@/lib/pay';

import type { Place } from '@/api/types';

import type { CreateDealRequest, Deal, DealCategory, DealEvent, DealRole, DealStatus, Delivery, DeliveryMethod, DeliveryScope, DisputeReason, Evidence, EvidenceKind, FeePayer, InvitePreview, PayChannel, PayoutBank, SafePayApi } from './types';

type SSettings = { fee_bps: number; fee_min_kobo: number; fee_max_kobo: number; min_price_kobo: number; max_price_kobo: number | null; inspection_hours: number[] };
type SBank = { bank_code: string; last_four: string; account_name: string };
const toBank = (b: SBank): PayoutBank => ({ bankCode: b.bank_code, lastFour: b.last_four, accountName: b.account_name });

type SPlace = { city: string; address: string | null; note: string | null };
type SDelivery = { method?: DeliveryMethod; scope: DeliveryScope | null; courier?: { name: string; tracking: string | null } | null; fee_kobo: number; paid_by: FeePayer; distance_m: number | null; pickup: SPlace; dropoff: SPlace };
type SQuote = { scope: DeliveryScope; fee_kobo: number; distance_m: number | null; pickup_city: { name: string }; dropoff_city: { name: string } };
const toDelivery = (d: SDelivery): Delivery => ({ method: d.method ?? 'vendo', scope: d.scope, courier: d.courier ?? null, feeKobo: d.fee_kobo, paidBy: d.paid_by, distanceM: d.distance_m, pickup: d.pickup, dropoff: d.dropoff });
const toPlace = (p: Place) => ({ lat: p.lat, lng: p.lng, address: p.address.slice(0, 300), note: (p.note ?? '').slice(0, 300) });

type SEvidence = { id: string; kind: EvidenceKind; captured_at: string; received_at: string; mine: boolean; in_app_capture: boolean; check: Evidence['check'] };
const evidenceLabel: Record<EvidenceKind, string> = {
  seller_item_photo: 'Packed item', rider_coded_photo: 'Rider’s coded photo', delivery_photo: 'At delivery', buyer_unboxing: 'What arrived', other: 'Extra photo',
};

type SDeal = {
  ref: string; role: DealRole; status: DealStatus;
  item: { title: string; description: string; category: DealCategory };
  price_kobo: number; fee_kobo: number; fee_paid_by: FeePayer; buyer_pays_kobo: number; seller_gets_kobo: number;
  inspection_hours: number; inspection_ends_at: string | null;
  counterparty: { name: string; phone: string };
  pickup_area: string; dropoff_area: string;
  delivery: SDelivery;
  terms: { version: number; hash: string; accepted_by_me: boolean; accepted_by_them: boolean };
  invite: { expires_at: string } | null;
  on_hold: boolean;
  evidence: SEvidence[];
  rider_job: { order_id: string; status: string; shipment_code: string | null; rider: { name: string; phone: string } | null } | null;
  dispute: { reason: DisputeReason; details: string; status: 'under_review' | 'decided'; decision: 'release' | 'refund' | null; opened_at: string } | null;
  payment: { reference: string; method: PayChannel; status: string; authorization_url: string | null } | null;
  events: { at: string; from: string | null; to: string; source: string; reason: string }[];
  created_at: string;
};
type SInvite = Omit<SDeal, 'role' | 'status' | 'counterparty' | 'terms' | 'invite' | 'on_hold' | 'rider_job' | 'dispute' | 'payment' | 'events' | 'created_at' | 'inspection_ends_at'> & {
  your_role: DealRole; from: { name: string }; terms: { version: number; hash: string }; expires_at: string;
};
type SPayment = { reference: string; status: string; authorization_url: string | null };

/**
 * Invite codes are shown once, when the deal is made (the server keeps only a hash). Kept in memory
 * for this session; after a restart the deal screen offers a new code instead.
 */
const inviteCodes = new Map<string, { code: string; expiresAt: string }>();

/** The server's reason codes, in the words the timeline shows. */
function eventLabel(reason: string, role: DealRole, source: string): Pick<DealEvent, 'label' | 'detail'> {
  const [key, arg] = reason.split(':');
  const them = role === 'buyer' ? 'The seller' : 'The buyer';
  switch (key) {
    case 'deal_created': return { label: 'Deal created', detail: 'Terms version 1 accepted by whoever started it' };
    case 'counterparty_accepted_terms': return { label: 'Both of you accepted the terms' };
    case 'payment_started': return { label: 'Payment started', detail: 'Waiting for the payment provider to confirm' };
    case 'payment_confirmed': return { label: 'Payment confirmed', detail: 'Money is held by Vendo’s payment partner' };
    case 'payment_failed': return { label: 'Payment failed', detail: 'No money was taken' };
    case 'payment_abandoned': return { label: 'Payment not completed', detail: 'The buyer can try again' };
    case 'paid_after_cancellation': return { label: 'Payment arrived after the deal was cancelled', detail: 'It will be refunded' };
    case 'seller_acknowledged': return { label: role === 'seller' ? 'You confirmed you’re packing' : 'Seller is packing the item' };
    case 'seller_marked_ready': return { label: 'Packed and ready for pickup' };
    case 'evidence_added': return { label: arg === 'seller_item_photo' ? (role === 'seller' ? 'You added a packed-item photo' : 'Seller added a packed-item photo') : role === 'buyer' ? 'You added a photo' : `${them} added a photo` };
    case 'collected_by_rider': return { label: 'Picked up by a Vendo rider' };
    case 'seller_sent': return { label: role === 'seller' ? 'You sent the item' : 'The seller sent the item' };
    case 'buyer_confirmed_received': return { label: role === 'buyer' ? 'You received the item' : 'Buyer received the item' };
    case 'delivered': return { label: 'Delivered' };
    case 'buyer_accepted': return { label: role === 'buyer' ? 'You accepted the item' : 'Buyer accepted the item' };
    case 'inspection_window_ended': return { label: 'Inspection time ended', detail: 'No problem was reported' };
    case 'dispute_opened': return { label: role === 'buyer' ? 'You reported a problem' : `${them} reported a problem`, detail: 'Payment is on hold while Vendo reviews it' };
    case 'dispute_decided': return { label: arg === 'refund' ? 'Dispute decided: refund the buyer' : 'Dispute decided: pay the seller' };
    case 'release_confirmed': return { label: role === 'seller' ? 'Payment released to you' : 'Payment released to the seller' };
    case 'refund_confirmed': return { label: 'Refund confirmed' };
    case 'cancelled_by_customer': return { label: 'Deal cancelled', detail: 'No money moved' };
    case 'invite_expired': return { label: 'Invite expired' };
    case 'hold_placed': return { label: 'Put on hold by Vendo', detail: 'Payment can’t be released until the hold is lifted' };
    case 'hold_removed': return { label: 'Hold lifted' };
    default: return { label: source === 'provider' ? 'Payment update' : 'Deal updated' };
  }
}

function toDeal(d: SDeal): Deal {
  const code = inviteCodes.get(d.ref);
  return {
    ref: d.ref, role: d.role, item: d.item, priceKobo: d.price_kobo, feeKobo: d.fee_kobo, feePaidBy: d.fee_paid_by,
    inspectionHours: d.inspection_hours, status: d.status, counterparty: d.counterparty,
    terms: { version: d.terms.version, hash: d.terms.hash, acceptedByMe: d.terms.accepted_by_me, acceptedByThem: d.terms.accepted_by_them },
    invite: d.invite ? { expiresAt: d.invite.expires_at, ...(code && code.expiresAt === d.invite.expires_at ? { code: code.code } : {}) } : undefined,
    onHold: d.on_hold,
    pickupArea: d.pickup_area, dropoffArea: d.dropoff_area, delivery: toDelivery(d.delivery),
    shipment: d.rider_job ? { ref: d.rider_job.order_id.slice(0, 8).toUpperCase(), code: d.rider_job.shipment_code ?? '', rider: d.rider_job.rider ?? undefined } : undefined,
    evidence: d.evidence.map((e) => ({
      id: e.id, kind: e.kind, label: evidenceLabel[e.kind], mine: e.mine, capturedAt: e.captured_at, check: e.check,
      note: `${e.mine ? 'Added by you' : `Added by the ${d.role === 'buyer' ? 'seller' : 'buyer'}`}${e.in_app_capture ? ', taken in the app' : ', from the gallery'}`,
    })),
    inspectionEndsAt: d.inspection_ends_at ?? undefined,
    dispute: d.dispute ? { reason: d.dispute.reason, details: d.dispute.details, openedAt: d.dispute.opened_at, status: d.dispute.status, decision: d.dispute.decision ?? undefined } : undefined,
    payment: d.payment ? { channel: d.payment.method, reference: d.payment.reference, status: d.payment.status } : undefined,
    events: d.events.map((e) => ({ at: e.at, ...eventLabel(e.reason, d.role, e.source) })),
    createdAt: d.created_at,
  };
}

const path = (ref: string) => `/v1/safepay/deals/${encodeURIComponent(ref)}`;
/** The buyer reads their handover code from the rider job (they are its customer) while it's on its way. */
const getDeal = async (ref: string) => {
  const raw = await request<SDeal>('GET', path(ref));
  const deal = toDeal(raw);
  if (raw.role === 'buyer' && raw.rider_job && deal.shipment && ['rider_assigned', 'picked_up', 'on_the_way'].includes(raw.rider_job.status)) {
    const code = await request<{ code: string }>('GET', `/v1/orders/${raw.rider_job.order_id}/delivery-code`).catch(() => null);
    if (code) deal.shipment.deliveryCode = code.code;
  }
  return deal;
};
const action = async (ref: string, step: string, body?: unknown) => toDeal(await request<SDeal>('POST', `${path(ref)}/${step}`, body === undefined ? {} : { body }));

export const httpSafePay: SafePayApi = {
  async listDeals() {
    return (await request<{ items: SDeal[] }>('GET', '/v1/safepay/deals')).items.map(toDeal);
  },
  getDeal,
  async quoteDelivery(pickup, dropoff) {
    const q = await request<SQuote>('POST', '/v1/safepay/delivery-quote', { body: { pickup: toPlace(pickup), dropoff: toPlace(dropoff) } });
    return { scope: q.scope, feeKobo: q.fee_kobo, distanceM: q.distance_m, pickupCity: q.pickup_city.name, dropoffCity: q.dropoff_city.name };
  },
  async createDeal(input: CreateDealRequest) {
    const res = await request<{ deal: SDeal; invite: { code: string; expires_at: string } }>('POST', '/v1/safepay/deals', {
      body: {
        role: input.role, item: input.item, price_kobo: input.priceKobo, fee_paid_by: input.feePaidBy, inspection_hours: input.inspectionHours,
        counterparty: input.counterparty, pickup: toPlace(input.pickup), dropoff: toPlace(input.dropoff), delivery_paid_by: input.deliveryPaidBy, delivery_method: input.deliveryMethod,
      },
    });
    inviteCodes.set(res.deal.ref, { code: res.invite.code, expiresAt: res.invite.expires_at });
    return toDeal(res.deal);
  },
  async previewInvite(code) {
    const i = await request<SInvite>('GET', `/v1/safepay/invites/${encodeURIComponent(code.trim())}`);
    const preview: InvitePreview = {
      ref: i.ref, item: i.item, priceKobo: i.price_kobo, feeKobo: i.fee_kobo, feePaidBy: i.fee_paid_by, inspectionHours: i.inspection_hours,
      terms: { version: i.terms.version, hash: i.terms.hash, acceptedByMe: false, acceptedByThem: true },
      pickupArea: i.pickup_area, dropoffArea: i.dropoff_area, delivery: toDelivery(i.delivery), from: i.from, yourRole: i.your_role,
    };
    return preview;
  },
  async acceptInvite(code, termsHash) {
    return toDeal(await request<SDeal>('POST', `/v1/safepay/invites/${encodeURIComponent(code.trim())}/accept`, { body: { terms_hash: termsHash } }));
  },
  async newInvite(ref) {
    const res = await request<{ code: string; expires_at: string }>('POST', `${path(ref)}/invite`, { body: {} });
    const invite = { code: res.code, expiresAt: res.expires_at };
    inviteCodes.set(ref, invite);
    return invite;
  },
  /** Opens the payment provider's checkout (Whop), then asks the server to check with the provider. The deal may still be confirming afterwards; the screen keeps checking. */
  async pay(ref, channel) {
    const payment = await request<SPayment>('POST', `${path(ref)}/pay`, { body: { method: channel }, idempotent: idempotencyKey() });
    if (payment.status !== 'succeeded') {
      if (!payment.authorization_url) throw new ApiError('PAYMENT_UNAVAILABLE', 'We couldn’t start the payment. Try again in a moment.');
      await openPaymentPage(payment.authorization_url);
      await request<SPayment>('POST', `/v1/safepay/payments/${encodeURIComponent(payment.reference)}/verify`).catch(() => null);
    }
    return getDeal(ref);
  },
  sellerAcknowledge: (ref) => action(ref, 'acknowledge'),
  markReady: (ref) => action(ref, 'ready'),
  addPhoto: (ref, kind, photo) =>
    action(ref, 'evidence', {
      kind, mime: photo.mime, data_base64: photo.base64, captured_at: photo.capturedAt, in_app_capture: photo.inAppCapture, ...(photo.location ? { location: photo.location } : {}),
    }),
  async photoUrl(ref, id) {
    return (await request<{ url: string }>('POST', `${path(ref)}/evidence/${encodeURIComponent(id)}/view`, { body: {} })).url;
  },
  markSent: (ref, courier, tracking) => action(ref, 'sent', { courier, tracking }),
  confirmReceived: (ref) => action(ref, 'received'),
  acceptDelivery: (ref) => action(ref, 'accept-delivery'),
  openDispute: (ref, reason, details) => action(ref, 'dispute', { reason, details }),
  cancel: (ref) => action(ref, 'cancel'),
  async getSettings() {
    const s = await request<SSettings>('GET', '/v1/safepay/settings');
    return { feeBps: s.fee_bps, feeMinKobo: s.fee_min_kobo, feeMaxKobo: s.fee_max_kobo, minPriceKobo: s.min_price_kobo, maxPriceKobo: s.max_price_kobo, inspectionHours: s.inspection_hours };
  },
  async listBanks() {
    const live = await request<{ items: { code: string; name: string }[] }>('GET', '/v1/payout-banks').catch(() => null);
    return live?.items.length ? live.items : banks;
  },
  async getPayoutBank() {
    const b = await request<SBank | null>('GET', '/v1/safepay/payout-bank');
    return b ? toBank(b) : null;
  },
  async savePayoutBank(bankCode, accountNumber) {
    return toBank(await request<SBank>('PUT', '/v1/safepay/payout-bank', { body: { bank_code: bankCode, account_number: accountNumber } }));
  },
};
