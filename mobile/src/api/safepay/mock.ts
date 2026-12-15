/**
 * In-memory Vendo Pay for building the screens before the server exists. Nothing here moves money.
 * It acts out the server's side of the spec: the payment provider confirming a few seconds after
 * "Pay", the photo checker passing a packed-item photo, and (through simulateNext) the other person,
 * the rider and the dispute officer. Swap it for an HTTP client with the same SafePayApi shape.
 */
import { dealFee } from '@/lib/safepay';

import type { Place } from '@/api/types';

import type { CreateDealRequest, Deal, DealStatus, Delivery, DeliveryQuote, Evidence, InvitePreview, SafePayApi } from './types';

const HOUR = 3_600_000;
const iso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();
const wait = (ms = 450) => new Promise((r) => setTimeout(r, ms));
const rand = (chars: string, n: number) => Array.from({ length: n }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
const fakeHash = () => rand('0123456789abcdef', 64);
let seq = 4830;
const nextRef = () => `VP-2026-${String(++seq).padStart(6, '0')}`;
const evidence = (kind: Evidence['kind'], label: string, check: Evidence['check'], at: string, note?: string): Evidence => ({ id: rand('abcdef0123456789', 12), kind, label, capturedAt: at, check, note });

/**
 * PLACEHOLDER delivery pricing for the preview. The server uses each city's real dispatch rates and the
 * interstate prices admins set; these numbers only make the screens look plausible.
 */
const CITIES = [
  { name: 'Abuja', lat: 9.06, lng: 7.49 },
  { name: 'Kaduna', lat: 10.52, lng: 7.44 },
  { name: 'Kano', lat: 12.0, lng: 8.52 },
  { name: 'Lagos', lat: 6.52, lng: 3.38 },
];
const INTERSTATE_KOBO: Record<string, number> = { 'Abuja|Kaduna': 500_000, 'Abuja|Kano': 750_000, 'Abuja|Lagos': 950_000, 'Kaduna|Kano': 450_000, 'Kaduna|Lagos': 1_050_000, 'Kano|Lagos': 1_200_000 };
const km = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
  const rad = Math.PI / 180, dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 12_742 * Math.asin(Math.sqrt(h));
};
// nearest Vendo city within 100 km counts as that city's state, like the server
const cityOf = (p: { lat: number; lng: number }) => [...CITIES].sort((a, b) => km(a, p) - km(b, p)).find((c) => km(c, p) < 100);
function quote(pickup: Place, dropoff: Place): DeliveryQuote {
  const from = cityOf(pickup), to = cityOf(dropoff);
  if (!from || !to) throw new Error(`Vendo doesn’t deliver ${!from ? 'from the pickup' : 'to the drop-off'} address yet.`);
  if (from !== to) {
    const fee = INTERSTATE_KOBO[[from.name, to.name].sort().join('|')];
    return { scope: 'interstate', feeKobo: fee, distanceM: null, pickupCity: from.name, dropoffCity: to.name };
  }
  const roadKm = km(pickup, dropoff) * 1.3;
  const fee = Math.ceil(Math.max(100_000, 50_000 + roadKm * 15_000) / 1000) * 1000;
  return { scope: 'within_state', feeKobo: fee, distanceM: Math.round(roadKm * 1000), pickupCity: from.name, dropoffCity: to.name };
}
const sampleDelivery = (scope: Delivery['scope'], feeKobo: number, paidBy: Delivery['paidBy'], pickup: [string, string | null], dropoff: [string, string | null], distanceM: number | null = null): Delivery => ({
  scope, feeKobo, paidBy, distanceM, pickup: { city: pickup[0], address: pickup[1] }, dropoff: { city: dropoff[0], address: dropoff[1] },
});

function seed(): Record<string, Deal> {
  const phone: Deal = {
    ref: 'VP-2026-004821',
    role: 'buyer',
    item: { title: 'iPhone 13 Pro, 256GB', description: 'Graphite, battery health 89%, no scratches on the screen. Comes with box and cable.', category: 'electronics' },
    priceKobo: 42_000_000,
    feeKobo: dealFee(42_000_000),
    feePaidBy: 'buyer',
    inspectionHours: 48,
    status: 'delivered_inspection',
    counterparty: { name: 'Chidi Okafor', phone: '+2348031234567' },
    terms: { version: 1, hash: fakeHash(), acceptedByMe: true, acceptedByThem: true },
    pickupArea: 'Abuja',
    dropoffArea: 'Abuja',
    delivery: sampleDelivery('within_state', 240_000, 'buyer', ['Abuja', null], ['Abuja', '14 3rd Avenue, Gwarinpa'], 11_400),
    shipment: { ref: 'VND-SH-2026-001932', code: 'K7M2', rider: { name: 'Ibrahim S.', plate: 'ABJ-412-KX' }, deliveryCode: '4821' },
    evidence: [
      evidence('seller_item_photo', 'Packed item', 'pass', iso(-30 * HOUR), 'Phone visible, package sealed, deal reference readable.'),
      evidence('rider_coded_photo', 'Rider’s coded photo', 'pass', iso(-9 * HOUR), 'Code K7M2 readable and matches. Package matches the seller’s photo.'),
      evidence('delivery_photo', 'At delivery', 'pass', iso(-7 * HOUR), 'Code still visible at the door.'),
    ],
    inspectionEndsAt: iso(41 * HOUR),
    payment: { channel: 'transfer', providerRef: 'PSK_8f2k1a' },
    events: [
      { at: iso(-50 * HOUR), label: 'Deal created by Chidi' },
      { at: iso(-49 * HOUR), label: 'You accepted the terms' },
      { at: iso(-48 * HOUR), label: 'Payment confirmed', detail: 'Money is held by Vendo’s payment partner' },
      { at: iso(-30 * HOUR), label: 'Seller’s photo checked', detail: 'Passed' },
      { at: iso(-9 * HOUR), label: 'Picked up by Ibrahim S.' },
      { at: iso(-7 * HOUR), label: 'Delivered', detail: 'Confirmed with your delivery code' },
    ],
    createdAt: iso(-50 * HOUR),
  };
  const outfit: Deal = {
    ref: 'VP-2026-004790',
    role: 'seller',
    item: { title: 'Ankara two-piece set', description: 'Size 12, custom tailored. Blue and orange print.', category: 'fashion' },
    priceKobo: 3_800_000,
    feeKobo: dealFee(3_800_000),
    feePaidBy: 'split',
    inspectionHours: 24,
    status: 'awaiting_payment',
    counterparty: { name: 'Hauwa Bello', phone: '+2348059876543' },
    terms: { version: 1, hash: fakeHash(), acceptedByMe: true, acceptedByThem: true },
    pickupArea: 'Abuja',
    dropoffArea: 'Lagos',
    delivery: sampleDelivery('interstate', 950_000, 'buyer', ['Abuja', '7 Ahmadu Bello Way, Garki'], ['Lagos', '22 Admiralty Way, Lekki']),
    evidence: [],
    events: [
      { at: iso(-5 * HOUR), label: 'You created the deal' },
      { at: iso(-3 * HOUR), label: 'Hauwa accepted the terms' },
    ],
    createdAt: iso(-5 * HOUR),
  };
  const headphones: Deal = {
    ref: 'VP-2026-004702',
    role: 'buyer',
    item: { title: 'Sony WH-1000XM4 headphones', description: 'Black, used for 6 months, with case.', category: 'electronics' },
    priceKobo: 18_500_000,
    feeKobo: dealFee(18_500_000),
    feePaidBy: 'buyer',
    inspectionHours: 24,
    status: 'settled',
    counterparty: { name: 'Amaka Eze', phone: '+2348025551212' },
    terms: { version: 1, hash: fakeHash(), acceptedByMe: true, acceptedByThem: true },
    pickupArea: 'Abuja',
    dropoffArea: 'Abuja',
    delivery: sampleDelivery('within_state', 180_000, 'split', ['Abuja', '2 Jabi Lake Road, Jabi'], ['Abuja', '14 3rd Avenue, Gwarinpa'], 7_800),
    shipment: { ref: 'VND-SH-2026-001811', code: 'R4QW', rider: { name: 'Musa A.', plate: 'ABJ-207-LT' }, deliveryCode: '7350' },
    evidence: [
      evidence('seller_item_photo', 'Packed item', 'pass', iso(-140 * HOUR)),
      evidence('rider_coded_photo', 'Rider’s coded photo', 'pass', iso(-130 * HOUR)),
      evidence('delivery_photo', 'At delivery', 'pass', iso(-128 * HOUR)),
    ],
    payment: { channel: 'card', providerRef: 'PSK_2m9d7c' },
    events: [
      { at: iso(-150 * HOUR), label: 'You created the deal' },
      { at: iso(-128 * HOUR), label: 'Delivered' },
      { at: iso(-126 * HOUR), label: 'You accepted the item' },
      { at: iso(-125 * HOUR), label: 'Payment released to Amaka' },
    ],
    createdAt: iso(-150 * HOUR),
  };
  return { [phone.ref]: phone, [outfit.ref]: outfit, [headphones.ref]: headphones };
}

/** A sample invite to try "Have an invite code?" with. */
export const SAMPLE_INVITE_CODE = 'VP7K2Q';

function seedInvites(): Record<string, InvitePreview & { from: { name: string; phone: string } }> {
  const price = 6_500_000;
  return {
    [SAMPLE_INVITE_CODE]: {
      ref: 'VP-2026-004833',
      item: { title: 'PS5 DualSense controller', description: 'White, barely used, both triggers work perfectly.', category: 'electronics' },
      priceKobo: price,
      feeKobo: dealFee(price),
      feePaidBy: 'buyer',
      inspectionHours: 24,
      terms: { version: 1, hash: fakeHash(), acceptedByMe: false, acceptedByThem: true },
      pickupArea: 'Abuja',
      dropoffArea: 'Abuja',
      delivery: sampleDelivery('within_state', 210_000, 'buyer', ['Abuja', null], ['Abuja', '14 3rd Avenue, Gwarinpa'], 9_300),
      from: { name: 'Tunde Adeyemi', phone: '+2348091112233' },
      yourRole: 'buyer',
    },
  };
}

const deals = seed();
/** photos taken in the preview, kept in memory so they can be opened again */
const photos = new Map<string, string>();
const invites = seedInvites();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function get(ref: string): Deal {
  const d = deals[ref];
  if (!d) throw new Error('We couldn’t find that deal.');
  return d;
}

/** Applies a change and records it on the deal's timeline, as the server's state machine would. */
function move(d: Deal, status: DealStatus, label: string, detail?: string, patch: Partial<Deal> = {}) {
  Object.assign(d, patch, { status });
  d.events = [...d.events, { at: iso(), label, detail }];
  deals[d.ref] = { ...d };
}

function expect(d: Deal, ...allowed: DealStatus[]) {
  if (!allowed.includes(d.status)) throw new Error('This deal has moved on. Pull down to refresh.');
}

/** After a delay, as if a provider webhook or the photo checker came back. */
function later(ms: number, fn: () => void) {
  setTimeout(() => {
    fn();
    emit();
  }, ms);
}

function confirmPayment(ref: string, ms = 2500) {
  later(ms, () => {
    const d = get(ref);
    if (d.status !== 'payment_processing') return;
    move(d, 'funded', 'Payment confirmed', 'Money is held by Vendo’s payment partner', { payment: { channel: d.payment?.channel ?? 'card', providerRef: `PSK_${rand('abcdefghjkmnpqrstuvwxyz23456789', 6)}` } });
  });
}

function sellerPhoto(d: Deal) {
  const photo = evidence('seller_item_photo', 'Packed item', 'pending', iso());
  d.evidence = [...d.evidence, photo];
  move(d, 'preparing', d.role === 'seller' ? 'You added the packed-item photo' : 'Seller added the packed-item photo', 'Checking the photo');
  later(2200, () => {
    const cur = get(d.ref);
    cur.evidence = cur.evidence.map((e) => (e.id === photo.id ? { ...e, check: 'pass', note: 'Item visible, package sealed, deal reference readable.' } : e));
    move(cur, 'ready_for_collection', 'Packed-item photo passed', 'A rider is being assigned', { shipment: { ref: `VND-SH-2026-${rand('0123456789', 6)}`, code: rand('ACDEFGHJKMNPQRTWXY34679', 4) } });
  });
}

function release(ref: string, label: string) {
  const d = get(ref);
  move(d, 'release_pending', label, 'Releasing payment to the seller');
  later(2500, () => {
    const cur = get(ref);
    move(cur, 'settled', cur.role === 'seller' ? 'Payment released to you' : `Payment released to ${cur.counterparty.name.split(' ')[0]}`);
  });
}

/** What simulateNext will do for this deal, or null when the next step is the signed-in person's. */
export function simulateLabel(d: Deal): string | null {
  const other = d.counterparty.name.split(' ')[0];
  switch (d.status) {
    case 'awaiting_counterparty':
      return `${other} accepts the terms`;
    case 'awaiting_payment':
      return d.role === 'seller' ? `${other} pays` : null;
    case 'funded':
      return d.role === 'buyer' ? `${other} confirms they’re packing` : null;
    case 'preparing':
      return d.role === 'buyer' ? `${other} adds the packed-item photo` : null;
    case 'ready_for_collection':
      return 'Rider picks it up';
    case 'in_transit':
      return 'Rider delivers it';
    case 'delivered_inspection':
      return d.role === 'seller' ? `${other} accepts the item` : 'Inspection time runs out';
    case 'disputed':
      return 'Officer decides: refund';
    default:
      return null;
  }
}

export const mockSafePay: SafePayApi = {
  async listDeals() {
    await wait(300);
    return Object.values(deals).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  async getDeal(ref) {
    await wait(200);
    return get(ref);
  },

  async quoteDelivery(pickup, dropoff) {
    await wait(300);
    return quote(pickup, dropoff);
  },

  async createDeal(input: CreateDealRequest) {
    await wait();
    const fee = dealFee(input.priceKobo);
    const q = quote(input.pickup, input.dropoff);
    const d: Deal = {
      ref: nextRef(),
      role: input.role,
      item: input.item,
      priceKobo: input.priceKobo,
      feeKobo: fee,
      feePaidBy: input.feePaidBy,
      inspectionHours: input.inspectionHours,
      status: 'awaiting_counterparty',
      counterparty: input.counterparty,
      terms: { version: 1, hash: fakeHash(), acceptedByMe: true, acceptedByThem: false },
      invite: { code: rand('ACDEFGHJKMNPQRTWXY34679', 6), expiresAt: iso(72 * HOUR) },
      pickupArea: q.pickupCity,
      dropoffArea: q.dropoffCity,
      delivery: {
        scope: q.scope, feeKobo: q.feeKobo, paidBy: input.deliveryPaidBy, distanceM: q.distanceM,
        pickup: { city: q.pickupCity, address: input.pickup.address, note: input.pickup.note },
        dropoff: { city: q.dropoffCity, address: input.dropoff.address, note: input.dropoff.note },
      },
      evidence: [],
      events: [{ at: iso(), label: 'You created the deal', detail: 'You accepted terms version 1' }],
      createdAt: iso(),
    };
    deals[d.ref] = d;
    emit();
    return d;
  },

  async previewInvite(code) {
    await wait();
    const inv = invites[code.trim().toUpperCase()];
    // same answer for unknown and expired codes, so codes can't be guessed
    if (!inv) throw new Error('That invite code isn’t valid or has expired. Check it with the person who sent it.');
    return inv;
  },

  async acceptInvite(code, termsHash) {
    await wait();
    const key = code.trim().toUpperCase();
    const inv = invites[key];
    if (!inv) throw new Error('That invite code isn’t valid or has expired.');
    if (inv.terms.hash !== termsHash) throw new Error('The terms changed while you were reading. Open the invite again.');
    const d: Deal = {
      ref: inv.ref,
      role: inv.yourRole,
      item: inv.item,
      priceKobo: inv.priceKobo,
      feeKobo: inv.feeKobo,
      feePaidBy: inv.feePaidBy,
      inspectionHours: inv.inspectionHours,
      status: 'awaiting_payment',
      counterparty: inv.from,
      terms: { ...inv.terms, acceptedByMe: true },
      pickupArea: inv.pickupArea,
      dropoffArea: inv.dropoffArea,
      delivery: inv.delivery,
      evidence: [],
      events: [
        { at: iso(-HOUR), label: `Deal created by ${inv.from.name.split(' ')[0]}` },
        { at: iso(), label: 'You accepted the terms', detail: `Version ${inv.terms.version}` },
      ],
      createdAt: iso(-HOUR),
    };
    deals[d.ref] = d;
    delete invites[key];
    emit();
    return d;
  },

  async newInvite(ref) {
    await wait();
    const d = get(ref);
    expect(d, 'awaiting_counterparty');
    const invite = { code: rand('ACDEFGHJKMNPQRTWXY34679', 6), expiresAt: iso(72 * HOUR) };
    deals[ref] = { ...d, invite };
    emit();
    return invite;
  },

  async pay(ref, channel) {
    await wait(700);
    const d = get(ref);
    expect(d, 'awaiting_payment');
    if (d.role !== 'buyer') throw new Error('Only the buyer pays.');
    move(d, 'payment_processing', 'Payment started', 'Waiting for the payment provider to confirm', { payment: { channel } });
    confirmPayment(ref);
    return get(ref);
  },

  async sellerAcknowledge(ref) {
    await wait();
    const d = get(ref);
    expect(d, 'funded');
    move(d, 'preparing', 'You confirmed you’re packing the item');
    return get(ref);
  },

  async addPhoto(ref, kind, photo) {
    await wait(700);
    const d = get(ref);
    if (kind === 'seller_item_photo') expect(d, 'preparing');
    const e = { ...evidence(kind, kind === 'seller_item_photo' ? 'Packed item' : kind === 'buyer_unboxing' ? 'What arrived' : 'Extra photo', 'pending', photo.capturedAt, 'Added by you'), mine: true };
    photos.set(e.id, `data:${photo.mime};base64,${photo.base64}`);
    d.evidence = [...d.evidence, e];
    emit();
    // acts out the photo checker, which isn't built yet
    later(1800, () => {
      const cur = get(ref);
      cur.evidence = cur.evidence.map((x) => (x.id === e.id ? { ...x, check: 'pass', note: 'Added by you · Item visible, package sealed' } : x));
    });
    return get(ref);
  },

  async photoUrl(_ref, id) {
    await wait(200);
    return photos.get(id) ?? null;
  },

  async markReady(ref) {
    await wait();
    const d = get(ref);
    expect(d, 'preparing');
    if (!d.evidence.some((e) => e.kind === 'seller_item_photo')) throw new Error('Take a photo of the packed item first.');
    move(d, 'ready_for_collection', 'Packed and ready for pickup', 'A rider is being assigned', { shipment: { ref: `VND-SH-2026-${rand('0123456789', 6)}`, code: rand('ACDEFGHJKMNPQRTWXY34679', 4) } });
    return get(ref);
  },

  async acceptDelivery(ref) {
    await wait();
    const d = get(ref);
    expect(d, 'delivered_inspection');
    release(ref, 'You accepted the item');
    return get(ref);
  },

  async openDispute(ref, reason, details) {
    await wait(600);
    const d = get(ref);
    expect(d, 'delivered_inspection');
    move(d, 'disputed', 'You reported a problem', 'Payment is on hold while Vendo reviews it', { dispute: { reason, details, openedAt: iso(), status: 'under_review' } });
    return get(ref);
  },

  async cancel(ref) {
    await wait();
    const d = get(ref);
    expect(d, 'awaiting_counterparty', 'awaiting_payment');
    move(d, 'cancelled', 'You cancelled the deal', 'No money moved', { invite: undefined });
    return get(ref);
  },

  async simulateNext(ref) {
    await wait(300);
    const d = get(ref);
    const other = d.counterparty.name.split(' ')[0];
    switch (d.status) {
      case 'awaiting_counterparty':
        move(d, 'awaiting_payment', `${other} accepted the terms`, `Version ${d.terms.version}`, { invite: undefined, terms: { ...d.terms, acceptedByThem: true } });
        break;
      case 'awaiting_payment':
        if (d.role !== 'seller') break;
        move(d, 'payment_processing', `${other} started paying`, 'Waiting for the payment provider to confirm', { payment: { channel: 'transfer' } });
        confirmPayment(ref, 1800);
        break;
      case 'funded':
        if (d.role !== 'buyer') break;
        move(d, 'preparing', `${other} is packing the item`);
        break;
      case 'preparing':
        if (d.role !== 'buyer') break;
        sellerPhoto(d);
        break;
      case 'ready_for_collection': {
        const code = d.shipment?.code ?? 'K7M2';
        d.evidence = [...d.evidence, evidence('rider_coded_photo', 'Rider’s coded photo', 'pass', iso(), `Code ${code} readable and matches. Package matches the seller’s photo.`)];
        move(d, 'in_transit', 'Picked up by Ibrahim S.', 'Coded photo checked and passed', { shipment: { ref: d.shipment?.ref ?? 'VND-SH-2026-000000', code, rider: { name: 'Ibrahim S.', plate: 'ABJ-412-KX' }, deliveryCode: String(1000 + Math.floor(Math.random() * 9000)) } });
        break;
      }
      case 'in_transit':
        d.evidence = [...d.evidence, evidence('delivery_photo', 'At delivery', 'pass', iso(), 'Code still visible at the door.')];
        move(d, 'delivered_inspection', 'Delivered', 'Confirmed with the buyer’s delivery code', { inspectionEndsAt: iso(d.inspectionHours * HOUR) });
        break;
      case 'delivered_inspection':
        release(ref, d.role === 'seller' ? `${other} accepted the item` : 'Inspection time ended with no problem reported');
        break;
      case 'disputed':
        move(d, 'refund_pending', 'Dispute decided: refund the buyer', 'Waiting for the payment provider to confirm', { dispute: d.dispute && { ...d.dispute, status: 'decided', decision: 'refund' } });
        later(2500, () => move(get(ref), 'refunded', 'Refund confirmed'));
        break;
    }
    emit();
    return get(ref);
  },

  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
