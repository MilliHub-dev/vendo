import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { PaymentMethod } from '../payments/schema.js';

/** Section 6.1 of the SafePay spec. Every status change must be listed here; anything else is refused. */
export const statuses = ['awaiting_counterparty','awaiting_payment','payment_processing','funded','preparing','ready_for_collection','in_transit',
  'delivered_inspection','release_pending','settled','disputed','refund_pending','refunded','cancelled','expired'] as const;
export type DealStatus = typeof statuses[number];

export const transitions: Record<DealStatus, readonly DealStatus[]> = {
  awaiting_counterparty: ['awaiting_payment','cancelled','expired'],
  // a late provider success after the buyer gave up still funds the deal (or is refunded if cancelled)
  awaiting_payment: ['payment_processing','funded','cancelled'],
  payment_processing: ['funded','awaiting_payment'],
  funded: ['preparing','disputed'],
  // own delivery skips collection: the seller sends it and it's on its way
  preparing: ['ready_for_collection','in_transit','disputed'],
  ready_for_collection: ['in_transit','disputed'],
  in_transit: ['delivered_inspection','disputed'],
  delivered_inspection: ['release_pending','disputed'],
  disputed: ['release_pending','refund_pending'],
  release_pending: ['settled'],
  refund_pending: ['refunded'],
  settled: [], refunded: [], cancelled: ['refund_pending'], expired: [],
};
export const canMove = (from: DealStatus, to: DealStatus) => transitions[from].includes(to);
/** states in which the buyer's money is with the payment partner */
export const fundedStatuses: readonly DealStatus[] = ['funded','preparing','ready_for_collection','in_transit','delivered_inspection','disputed','release_pending','refund_pending'];

export const categorySchema = z.enum(['electronics','fashion','home','beauty','documents','other']);
export const feePayerSchema = z.enum(['buyer','seller','split']);
export const roleSchema = z.enum(['buyer','seller']);
export const disputeReasonSchema = z.enum(['not_received','not_as_described','damaged','wrong_item','other']);
export type FeePayer = z.infer<typeof feePayerSchema>;

/** Spec 9.1. Rider kinds come with the rider app; customers upload the seller and buyer kinds. */
export const evidenceKindSchema = z.enum(['seller_item_photo','rider_coded_photo','delivery_photo','buyer_unboxing','other']);
export type EvidenceKind = z.infer<typeof evidenceKindSchema>;
export const customerEvidenceKinds = ['seller_item_photo','buyer_unboxing','other'] as const;
/** kinds that must come straight from the app's camera (spec 9.2: no gallery uploads) */
export const cameraOnlyKinds: readonly EvidenceKind[] = ['seller_item_photo','rider_coded_photo','delivery_photo'];
export const EVIDENCE_MAX_BYTES = 3 * 1024 * 1024;
export const evidenceUploadSchema = z.strictObject({
  kind: z.enum(customerEvidenceKinds),
  mime: z.enum(['image/jpeg','image/png','image/webp']),
  data_base64: z.string().min(8).max(Math.ceil(EVIDENCE_MAX_BYTES / 3) * 4 + 4),
  captured_at: z.iso.datetime({ offset: true }),
  location: z.strictObject({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).optional(),
  device_id: z.string().trim().min(1).max(200).optional(),
  in_app_capture: z.boolean(),
});
export type EvidenceUpload = z.infer<typeof evidenceUploadSchema>;
/** the rider's photos: the package with the shipment code written on it, and the handover. Camera only. */
export const riderEvidenceUploadSchema = evidenceUploadSchema.extend({ kind: z.enum(['rider_coded_photo','delivery_photo']), in_app_capture: z.literal(true) });
export type RiderEvidenceUpload = z.infer<typeof riderEvidenceUploadSchema>;
/** what the rider app shows on a Vendo Pay job; null for an ordinary delivery */
export const riderJobSchema = z.object({
  ref: z.string(), shipment_code: z.string(), item: z.string(),
  photos: z.object({ coded: z.number().int(), delivery: z.number().int() }),
  // the photo the rider must take before their next step, if any
  needs: z.enum(['rider_coded_photo','delivery_photo']).nullable(),
});
export type RiderJob = z.infer<typeof riderJobSchema>;
export const evidenceViewSchema = z.object({
  id: z.uuid(), kind: evidenceKindSchema, captured_at: z.string(), received_at: z.string(), mine: z.boolean(), in_app_capture: z.boolean(),
  // the AI checker isn't built yet; every photo stays "pending" until it is (or a person reviews it in a dispute)
  check: z.enum(['pending','pass','flag','fail']),
});
export type DealRole = z.infer<typeof roleSchema>;

/** The fee and limits for new deals. Admins change them (`safepay_settings`); a deal keeps the fee it was agreed with. */
export const settingsSchema = z.strictObject({
  fee_bps: z.number().int().min(0).max(2000),
  fee_min_kobo: z.number().int().min(0).max(100_000_000),
  fee_max_kobo: z.number().int().min(0).max(100_000_000),
  min_price_kobo: z.number().int().min(10_000).max(10_000_000_000),
  /** null: no largest deal */
  max_price_kobo: z.number().int().min(10_000).max(100_000_000_000).nullable(),
  inspection_hours: z.array(z.number().int().min(1).max(336)).min(1).max(5),
}).refine((v) => v.fee_min_kobo <= v.fee_max_kobo, { message: 'The minimum fee can’t be more than the maximum.', path: ['fee_min_kobo'] })
  .refine((v) => v.max_price_kobo === null || v.min_price_kobo <= v.max_price_kobo, { message: 'The smallest deal can’t be more than the largest.', path: ['min_price_kobo'] })
  .refine((v) => new Set(v.inspection_hours).size === v.inspection_hours.length, { message: 'Each checking time once.', path: ['inspection_hours'] });
export type SafePaySettings = z.infer<typeof settingsSchema>;
export const DEFAULT_SETTINGS: SafePaySettings = { fee_bps: 150, fee_min_kobo: 10_000, fee_max_kobo: 200_000, min_price_kobo: 100_000, max_price_kobo: null, inspection_hours: [24, 48, 72] };
/** The Vendo Pay fee for a price: `fee_bps` of it, kept between the minimum and maximum fee. */
export function dealFee(priceKobo: number, s: Pick<SafePaySettings, 'fee_bps' | 'fee_min_kobo' | 'fee_max_kobo'> = DEFAULT_SETTINGS) {
  return Math.min(s.fee_max_kobo, Math.max(s.fee_min_kobo, Math.round(priceKobo * s.fee_bps / 10_000)));
}
/** Where a seller is paid, as they see it. */
export const payoutBankSchema = z.object({ bank_code: z.string(), last_four: z.string(), account_name: z.string(), updated_at: z.string() });
export const payoutBankInput = z.strictObject({ bank_code: z.string().regex(/^\d{3,12}$/), account_number: z.string().regex(/^\d{10}$/) });
export const buyerShare = (amount: number, paidBy: FeePayer) => paidBy === 'buyer' ? amount : paidBy === 'split' ? Math.ceil(amount / 2) : 0;
/** What the buyer pays and the seller receives. Vendo keeps the rest: the Vendo Pay fee plus the delivery fee. */
export function dealTotals(priceKobo: number, feeKobo: number, feePaidBy: FeePayer, deliveryKobo = 0, deliveryPaidBy: FeePayer = 'buyer') {
  const fee = buyerShare(feeKobo, feePaidBy), delivery = buyerShare(deliveryKobo, deliveryPaidBy);
  return { buyer_pays_kobo: priceKobo + fee + delivery, seller_gets_kobo: priceKobo - (feeKobo - fee) - (deliveryKobo - delivery) };
}

const phone = z.string().transform((value, ctx) => {
  const digits = value.replace(/\D/g, '');
  const local = digits.startsWith('234') ? digits.slice(3) : digits.startsWith('0') ? digits.slice(1) : digits;
  if (!/^[789]\d{9}$/.test(local)) { ctx.addIssue({ code: 'custom', message: 'Enter a valid Nigerian mobile number' }); return z.NEVER; }
  return `+234${local}`;
});
const text = (min: number, max: number) => z.string().trim().min(min).max(max);
/** An exact place picked on the map: the rider needs it, the other person only sees its city. */
export const placeSchema = z.strictObject({
  lat: z.number().min(4).max(14), lng: z.number().min(2.5).max(15), // Nigeria
  address: text(3, 300), note: z.string().trim().max(300).default(''),
});
export type Place = z.infer<typeof placeSchema>;
export const deliveryScopeSchema = z.enum(['within_state','interstate']);
/** vendo: Vendo delivers (where it's available). own: the seller sends it another way, with no Vendo delivery fee. */
export const deliveryMethodSchema = z.enum(['vendo','own']);
export type DeliveryMethod = z.infer<typeof deliveryMethodSchema>;
export const deliveryQuoteInputSchema = z.strictObject({ pickup: placeSchema, dropoff: placeSchema });
export const deliveryQuoteSchema = z.object({
  scope: deliveryScopeSchema, fee_kobo: z.number().int(), distance_m: z.number().int().nullable(),
  pickup_city: z.object({ id: z.uuid(), name: z.string() }), dropoff_city: z.object({ id: z.uuid(), name: z.string() }),
});
export type DeliveryQuote = z.infer<typeof deliveryQuoteSchema>;
/** What a new deal stores about delivery. Own delivery may be outside Vendo's cities, so cities and scope can be null. */
export type DealDelivery = {
  method: DeliveryMethod; scope: DeliveryQuote['scope'] | null; fee_kobo: number; distance_m: number | null;
  pickup_city_id: string | null; dropoff_city_id: string | null; pickup_area: string; dropoff_area: string;
};

export const createDealSchema = z.strictObject({
  role: roleSchema,
  item: z.strictObject({ title: text(3, 80), description: text(10, 500), category: categorySchema }),
  // checked against the admin-set limits when the deal is created
  price_kobo: z.number().int().min(10_000).max(100_000_000_000), // ₦1bn: a sanity ceiling, not a deal limit
  fee_paid_by: feePayerSchema,
  inspection_hours: z.number().int().min(1).max(336),
  counterparty: z.strictObject({ name: text(2, 60), phone }),
  pickup: placeSchema,
  dropoff: placeSchema,
  delivery_paid_by: feePayerSchema,
  delivery_method: deliveryMethodSchema.default('vendo'),
});
export type CreateDeal = z.infer<typeof createDealSchema>;

/** The agreement as both people see it. Its SHA-256 over this exact JSON is what they accept. */
export type TermsBody = {
  version: number; policy: 'safepay-terms-2026-12'; ref: string;
  item: { title: string; description: string; category: string };
  price_kobo: number; fee_kobo: number; fee_paid_by: FeePayer; buyer_pays_kobo: number; seller_gets_kobo: number;
  inspection_hours: number; pickup_area: string; dropoff_area: string;
  // method is only present for own delivery, so the terms of Vendo-delivered deals hash exactly as before
  delivery: { scope: DeliveryQuote['scope'] | null; fee_kobo: number; paid_by: FeePayer; distance_m: number | null; pickup: Place; dropoff: Place; method?: 'own' };
};
export function termsHash(body: TermsBody) {
  return createHash('sha256').update(JSON.stringify(body)).digest('hex');
}

const iso = z.string();
/** Exact addresses are null for the person they don't belong to. */
const placeView = z.object({ city: z.string(), address: z.string().nullable(), note: z.string().nullable() });
export const deliveryViewSchema = z.object({
  method: deliveryMethodSchema, scope: deliveryScopeSchema.nullable(), fee_kobo: z.number().int(), paid_by: feePayerSchema, distance_m: z.number().int().nullable(),
  pickup: placeView, dropoff: placeView,
  /** own delivery, once the seller has sent it */
  courier: z.object({ name: z.string(), tracking: z.string().nullable() }).nullable(),
});
export const partySchema = z.object({ name: z.string(), phone: z.string() });
export const dealSchema = z.object({
  ref: z.string(),
  role: roleSchema,
  status: z.enum(statuses),
  item: z.object({ title: z.string(), description: z.string(), category: categorySchema }),
  price_kobo: z.number().int(), fee_kobo: z.number().int(), fee_paid_by: feePayerSchema,
  buyer_pays_kobo: z.number().int(), seller_gets_kobo: z.number().int(),
  inspection_hours: z.number().int(), inspection_ends_at: iso.nullable(),
  counterparty: partySchema,
  pickup_area: z.string(), dropoff_area: z.string(),
  delivery: deliveryViewSchema,
  terms: z.object({ version: z.number().int(), hash: z.string(), accepted_by_me: z.boolean(), accepted_by_them: z.boolean() }),
  invite: z.object({ expires_at: iso }).nullable(),
  on_hold: z.boolean(),
  evidence: z.array(evidenceViewSchema),
  // within-state deals: the Vendo rider job delivering the item. The buyer reads the handover code with the order id.
  rider_job: z.object({
    order_id: z.uuid(), status: z.string(), shipment_code: z.string().nullable(),
    rider: z.object({ name: z.string(), phone: z.string() }).nullable(),
  }).nullable(),
  dispute: z.object({ reason: disputeReasonSchema, details: z.string(), status: z.enum(['under_review','decided']), decision: z.enum(['release','refund']).nullable(), opened_at: iso }).nullable(),
  payment: z.object({ reference: z.string(), method: z.enum(['card','transfer','ussd']), status: z.string(), authorization_url: z.string().nullable() }).nullable(),
  events: z.array(z.object({ at: iso, from: z.string().nullable(), to: z.string(), source: z.string(), reason: z.string() })),
  created_at: iso,
});
export type Deal = z.infer<typeof dealSchema>;

export const invitePreviewSchema = z.object({
  ref: z.string(), your_role: roleSchema, from: z.object({ name: z.string() }),
  item: dealSchema.shape.item, price_kobo: z.number().int(), fee_kobo: z.number().int(), fee_paid_by: feePayerSchema,
  buyer_pays_kobo: z.number().int(), seller_gets_kobo: z.number().int(), inspection_hours: z.number().int(),
  pickup_area: z.string(), dropoff_area: z.string(), delivery: deliveryViewSchema,
  terms: z.object({ version: z.number().int(), hash: z.string() }), expires_at: iso,
});
export type InvitePreview = z.infer<typeof invitePreviewSchema>;

export const sentSchema = z.strictObject({ courier: text(2, 60), tracking: z.string().trim().max(100).default('') });

export const createdDealSchema = z.object({ deal: dealSchema, invite: z.object({ code: z.string(), expires_at: iso }) });

export const paymentStartSchema = z.object({ reference: z.string(), status: z.string(), authorization_url: z.string().nullable(), access_code: z.string().nullable(), amount_kobo: z.number().int() });

/** A payment row as the repository keeps it, with what the provider needs to start a checkout. */
export type SafePayIntent = {
  id: string; deal_id: string; buyer_id: string; reference: string; method: PaymentMethod; amount_kobo: number; email: string;
  status: 'initializing'|'pending'|'succeeded'|'failed'|'review'; authorization_url: string|null; access_code: string|null;
};
export type ProviderCharge = { id: string; reference: string; status: string; amount: number; currency: string; metadata: { payment_id: string; customer_id: string; purpose: string } };
export type ProviderResult = { provider_ref: string; status: 'pending'|'confirmed'|'failed' };

/**
 * Section 8: one interface per payment partner, so the partner can change. Funding uses Paystack today;
 * release and refund go to whoever ends up holding the money (legal and partner decision pending).
 */
export interface SafePayProvider {
  readonly name: string;
  createIntent(intent: SafePayIntent): Promise<{ reference: string; authorization_url: string; access_code: string }>;
  verifyCharge(reference: string): Promise<ProviderCharge>;
  release(input: { deal_ref: string; amount_kobo: number; recipient_code: string }, idempotencyKey: string): Promise<ProviderResult>;
  refund(input: { deal_ref: string; payment_provider_id: string; amount_kobo: number }, idempotencyKey: string): Promise<ProviderResult>;
  fetchStatus(kind: 'release'|'refund', providerRef: string): Promise<ProviderResult['status']>;
}

export type DeliveryCity = { id: string; name: string; service_polygon: unknown; base_fare_kobo: string | null; per_km_rate_kobo: string | null; minimum_delivery_fee_kobo: string };

export type Actor = { id: string | null; source: 'customer'|'admin'|'provider'|'system'|'rider' };

export const adminQueueSchema = z.enum(['disputes','approvals','holds','active','all']);
export type AdminQueue = z.infer<typeof adminQueueSchema>;
export const adminDealSummarySchema = z.object({
  ref: z.string(), status: z.enum(statuses), title: z.string(), price_kobo: z.number().int(), buyer_pays_kobo: z.number().int(),
  buyer: z.string().nullable(), seller: z.string().nullable(), on_hold: z.boolean(), delivery_scope: deliveryScopeSchema.nullable(), delivery_method: deliveryMethodSchema,
  dispute: z.object({ reason: z.string(), opened_at: z.string(), status: z.string() }).nullable(),
  awaiting_approval: z.number().int(), photos: z.number().int(),
  /** photos that look like one on another deal */
  similar_photos: z.number().int(), updated_at: z.string(),
});
export type AdminDealSummary = z.infer<typeof adminDealSummarySchema>;

export interface SafePayRepository {
  create(userId: string, input: CreateDeal, delivery: DealDelivery, invite: { codeHash: string; expiresAt: Date }): Promise<Deal>;
  settings(): Promise<SafePaySettings>;
  saveSettings(adminId: string, settings: SafePaySettings): Promise<SafePaySettings>;
  payoutBank(userId: string): Promise<z.infer<typeof payoutBankSchema> | null>;
  savePayoutBank(userId: string, bank: { bank_code: string; last_four: string; account_name: string; recipient_code: string }): Promise<z.infer<typeof payoutBankSchema>>;
  /** a failed release or refund goes back to a second admin as a new instruction */
  retryInstruction(adminId: string, id: string): Promise<{ status: string }>;
  /** active cities with what delivery pricing needs */
  deliveryCities(): Promise<DeliveryCity[]>;
  interstateRate(a: string, b: string): Promise<number | null>;
  interstateRates(): Promise<{ id: string; from_city: { id: string; name: string }; to_city: { id: string; name: string }; fee_kobo: number; is_active: boolean; updated_at: string }[]>;
  /** checks the deal state, role and limits before any bytes are stored */
  evidenceAllowed(userId: string, ref: string, kind: EvidenceKind): Promise<void>;
  addEvidence(userId: string, ref: string, row: { id: string; kind: EvidenceKind; storage_path: string; mime: string; bytes: number; sha256: string; phash?: string | null; captured_at: string; location?: { lat: number; lng: number } | undefined; device_id?: string | undefined; in_app_capture: boolean }): Promise<Deal>;
  /** the storage path to sign, after checking the viewer may see it; records the view */
  evidenceForViewer(viewerId: string, evidenceId: string, ref: string | null): Promise<{ storage_path: string }>;
  setInterstateRate(adminId: string, fromCityId: string, toCityId: string, feeKobo: number, active: boolean): Promise<void>;
  list(userId: string): Promise<Deal[]>;
  get(userId: string, ref: string): Promise<Deal>;
  adminGet(ref: string): Promise<Deal & { buyer_id: string|null; seller_id: string|null; instructions: unknown[]; ledger: unknown[] }>;
  regenerateInvite(userId: string, ref: string, invite: { codeHash: string; expiresAt: Date }): Promise<void>;
  previewInvite(codeHash: string, userId: string): Promise<InvitePreview>;
  acceptInvite(codeHash: string, userId: string, hash: string, ip: string): Promise<Deal>;
  preparePayment(userId: string, ref: string, key: string, method: PaymentMethod): Promise<{ intent: SafePayIntent; fresh: boolean }>;
  paymentStarted(paymentId: string, checkout: { reference: string; authorization_url: string; access_code: string }): Promise<SafePayIntent>;
  paymentReview(paymentId: string, reason: string): Promise<void>;
  findPayment(reference: string): Promise<SafePayIntent | null>;
  applyCharge(reference: string, charge: ProviderCharge): Promise<SafePayIntent>;
  enqueueWebhook(digest: string, event: string, reference: string): Promise<void>;
  duePayments(limit: number): Promise<string[]>;
  sellerAcknowledge(userId: string, ref: string): Promise<Deal>;
  /** within-state deals also get their rider job here, so `deliveryCode` makes the order's handover code */
  sellerReady(userId: string, ref: string, deliveryCode: (orderId: string) => { encrypted: string; hash: string }): Promise<Deal>;
  /** own delivery: the seller sent it (courier and tracking), so it's on its way */
  sellerSent(userId: string, ref: string, courier: string, tracking: string | null): Promise<Deal>;
  /** own delivery: the buyer says it arrived, which starts the checking time */
  buyerReceived(userId: string, ref: string): Promise<Deal>;
  riderJob(riderId: string, orderId: string): Promise<RiderJob | null>;
  /** checks the rider and the job's stage before any bytes are stored; returns the deal ref */
  riderEvidenceAllowed(riderId: string, orderId: string, kind: RiderEvidenceUpload['kind']): Promise<string>;
  addRiderEvidence(riderId: string, orderId: string, row: { id: string; kind: EvidenceKind; storage_path: string; mime: string; bytes: number; sha256: string; phash?: string | null; captured_at: string; location?: { lat: number; lng: number } | undefined; device_id?: string | undefined; in_app_capture: boolean }): Promise<RiderJob>;
  /** worker: move deals along as their rider job is picked up and delivered; hold them if the job fails */
  syncRiderJobs(limit: number): Promise<{ collected: number; delivered: number; held: number; assigned: number }>;
  /** worker: photos whose deal closed more than `days` ago and whose file is still stored */
  photosToPurge(days: number, limit: number, now: Date): Promise<{ id: string; storage_path: string }[]>;
  photoPurged(id: string, days: number): Promise<void>;
  adminList(queue: AdminQueue, limit: number): Promise<AdminDealSummary[]>;
  acceptDelivery(userId: string, ref: string): Promise<Deal>;
  openDispute(userId: string, ref: string, reason: z.infer<typeof disputeReasonSchema>, details: string): Promise<Deal>;
  cancel(userId: string, ref: string): Promise<Deal>;
  logistics(adminId: string, ref: string, step: 'collected'|'delivered'): Promise<Deal>;
  setHold(adminId: string, ref: string, reason: string | null): Promise<Deal>;
  decideDispute(adminId: string, ref: string, decision: 'release'|'refund', rationale: string): Promise<Deal>;
  approveInstruction(adminId: string, id: string): Promise<{ status: string }>;
  /** worker: expire invites, auto-release after inspection, and revert abandoned payments */
  sweep(now: Date, limit: number): Promise<{ expired: number; auto_released: number; payments_reverted: number }>;
  claimInstructions(limit: number): Promise<{ id: string; kind: 'release'|'refund'; deal_ref: string; amount_kobo: number; idempotency_key: string; status: string; provider_ref: string|null; payment_provider_id: string; recipient_code: string | null }[]>;
  instructionSent(id: string, result: ProviderResult | 'unknown'): Promise<void>;
}
