import { createHash, randomInt, randomUUID } from 'node:crypto';
import type { ObjectStorage } from '../media/schema.js';
import { z } from 'zod';
import { ApiError } from '../../lib/errors.js';
import { isSimplePolygon } from '../../lib/geo.js';
import type { PaymentGateway, PaymentMethod, Intent } from '../payments/schema.js';
import { deliveryFee, insidePolygon } from '../food/pricing.js';
import { pointSchema, type Routing } from '../food/schema.js';
import { DeliveryCodes } from '../dispatch/codes.js';
import type { TransferGateway } from '../finance/schema.js';
import { EVIDENCE_MAX_BYTES, dealFee, dealTotals, paymentStartSchema, type EvidenceUpload, type RiderEvidenceUpload, type CreateDeal, type DealDelivery, type DeliveryCity, type DeliveryQuote, type Place, type ProviderResult, type SafePayProvider, type SafePayRepository } from './schema.js';
import { photoHash } from './photo-hash.js';

/** how far outside a city's service area an address still counts as that city's state (straight line) */
export const NEAREST_CITY_KM = 100;
const kmBetween = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
  const rad = Math.PI / 180, dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 12_742 * Math.asin(Math.sqrt(h));
};
/** A short area for an address outside Vendo's cities, shown to the other person instead of the exact address. */
export function areaOf(address: string) {
  const parts = address.split(',').map((p) => p.trim()).filter((p) => p && !/^nigeria$/i.test(p) && !/^\d+$/.test(p));
  return (parts.slice(-2).join(', ') || 'Nigeria').slice(0, 60);
}
const CODE_CHARS = 'ACDEFGHJKMNPQRTWXY34679'; // no 0/O, 1/I/L, 5/S, 8/B look-alikes
const INVITE_HOURS = 72;
export const normaliseCode = (code: string) => code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
export const hashCode = (code: string) => createHash('sha256').update(`vendo-pay-invite:${normaliseCode(code)}`).digest('hex');
const newCode = () => Array.from({ length: 8 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('');

function imageBytes(base64: string, mime: string) {
  const data = Buffer.from(base64, 'base64');
  const ok = data.length > 0 && data.length <= EVIDENCE_MAX_BYTES && data.toString('base64') === base64 // rejects anything that isn't plain base64
    && (mime === 'image/jpeg' ? data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))
      : mime === 'image/png' ? data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP');
  if (!ok) throw new ApiError(400, 'INVALID_PHOTO', 'Send a JPEG, PNG or WebP photo up to 3 MB.');
  return data;
}

export class SafePayService {
  private readonly codes: DeliveryCodes;
  private readonly routing: Routing | undefined;
  private readonly storage: ObjectStorage | undefined;
  private readonly photoRetentionDays: number | undefined;
  private readonly transfers: TransferGateway | undefined;
  /**
   * - `codeSecret`: the dispatch handover-code secret; within-state deals get a normal rider job with its code.
   * - `photoRetentionDays`: photo files are deleted that long after a deal closes; unset keeps everything.
   * - `transfers`: Paystack bank verification, used when a seller adds their payout account.
   */
  constructor(private readonly repository: SafePayRepository, private readonly provider: SafePayProvider,
    options: { routing?: Routing | undefined; storage?: ObjectStorage | undefined; codeSecret?: string | undefined; photoRetentionDays?: number | undefined; transfers?: TransferGateway | undefined } = {}) {
    this.routing = options.routing; this.storage = options.storage; this.photoRetentionDays = options.photoRetentionDays; this.transfers = options.transfers;
    this.codes = new DeliveryCodes(options.codeSecret);
  }

  /** Checks the account with the bank (Paystack resolves the name) and creates the transfer recipient. */
  async savePayoutBank(userId: string, input: { bank_code: string; account_number: string }) {
    if (!this.transfers?.configured) throw new ApiError(503, 'TRANSFERS_NOT_CONFIGURED', 'Bank verification isn’t available right now.');
    const resolved = await this.transfers.resolve(input);
    const recipient = await this.transfers.recipient(input, resolved.account_name);
    return this.repository.savePayoutBank(userId, { bank_code: input.bank_code, last_four: input.account_number.slice(-4), account_name: resolved.account_name, recipient_code: recipient });
  }

  markSent(userId: string, ref: string, courier: string, tracking: string) { return this.repository.sellerSent(userId, ref, courier, tracking || null); }
  confirmReceived(userId: string, ref: string) { return this.repository.buyerReceived(userId, ref); }

  markReady(userId: string, ref: string) { return this.repository.sellerReady(userId, ref, (orderId) => this.codes.generate(orderId)); }

  /** checks the bytes, the capture time, hashes and stores the file privately; returns what the repository needs */
  private async store(ref: string, input: EvidenceUpload | RiderEvidenceUpload) {
    const data = imageBytes(input.data_base64, input.mime);
    const captured = Date.parse(input.captured_at), now = Date.now();
    if (captured > now + 5 * 60_000) throw new ApiError(400, 'CAPTURE_TIME_INVALID', 'The photo’s time is in the future. Check your phone’s clock.');
    if (input.in_app_capture && captured < now - 15 * 60_000) throw new ApiError(400, 'PHOTO_TOO_OLD', 'Take a new photo now; this one is too old.');
    // decodes the photo (anything that isn't a real image is refused) and takes its visual fingerprint
    const phash = await photoHash(data).catch(() => { throw new ApiError(400, 'INVALID_PHOTO', 'This photo couldn’t be opened. Take a new one.'); });
    const id = randomUUID(), sha256 = createHash('sha256').update(data).digest('hex');
    const path = `safepay/${ref}/${id}.${input.mime === 'image/png' ? 'png' : input.mime === 'image/webp' ? 'webp' : 'jpg'}`;
    await this.storage!.put(path, data, input.mime, true);
    return { id, kind: input.kind, storage_path: path, mime: input.mime, bytes: data.length, sha256, phash, captured_at: new Date(captured).toISOString(),
      location: input.location, device_id: input.device_id, in_app_capture: input.in_app_capture };
  }

  /** The rider's coded photo (before pickup) or delivery photo (at the door). */
  async addRiderEvidence(riderId: string, orderId: string, input: RiderEvidenceUpload) {
    if (!this.storage?.configured) throw new ApiError(503, 'STORAGE_NOT_CONFIGURED', 'Photo uploads aren’t available right now.');
    const ref = await this.repository.riderEvidenceAllowed(riderId, orderId, input.kind);
    return this.repository.addRiderEvidence(riderId, orderId, await this.store(ref, input));
  }

  /** Deletes stored photo files past the retention period. Off until SAFEPAY_PHOTO_RETENTION_DAYS is set. */
  async purgePhotos(limit = 50, now = new Date()) {
    const days = this.photoRetentionDays;
    if (!days || !this.storage?.configured || !this.storage.remove) return 0;
    let purged = 0;
    for (const photo of await this.repository.photosToPurge(days, limit, now)) {
      try { await this.storage.remove(photo.storage_path); await this.repository.photoPurged(photo.id, days); purged++; } catch { /* retried next run */ }
    }
    return purged;
  }

  /**
   * Spec 9.2: the server gets the original bytes, checks they really are an image, hashes them (SHA-256) and stores
   * them privately. The same photo can't be used twice. Camera photos must be fresh: taken within the last 15 minutes.
   */
  async addEvidence(userId: string, ref: string, input: EvidenceUpload) {
    if (!this.storage?.configured) throw new ApiError(503, 'STORAGE_NOT_CONFIGURED', 'Photo uploads aren’t available right now.');
    await this.repository.evidenceAllowed(userId, ref, input.kind);
    return this.repository.addEvidence(userId, ref, await this.store(ref, input));
  }

  /** A link to one photo that works for 60 seconds. `ref` null = staff, whose views are logged as such. */
  async viewEvidence(viewerId: string, evidenceId: string, ref: string | null) {
    if (!this.storage?.configured) throw new ApiError(503, 'STORAGE_NOT_CONFIGURED', 'Photos aren’t available right now.');
    const { storage_path } = await this.repository.evidenceForViewer(viewerId, evidenceId, ref);
    return { url: await this.storage.signed(storage_path), expires_in: 60 };
  }

  /**
   * The Vendo city a place belongs to: the city whose service area contains it, otherwise the nearest city whose
   * area is within NEAREST_CITY_KM. Vendo has no state boundaries, so "nearest city" stands in for "same state":
   * an address on the edge of Abuja still prices as within the state, by distance, with Abuja's rates.
   */
  private cityOf(cities: DeliveryCity[], point: Place) {
    let nearest: { city: DeliveryCity; km: number } | undefined;
    for (const city of cities) {
      const polygon = z.array(pointSchema).min(3).max(500).refine(isSimplePolygon).safeParse(city.service_polygon);
      if (!polygon.success) continue;
      if (insidePolygon(point, polygon.data)) return city;
      const km = Math.min(...polygon.data.map((corner) => kmBetween(point, corner)));
      if (!nearest || km < nearest.km) nearest = { city, km };
    }
    return nearest && nearest.km <= NEAREST_CITY_KM ? nearest.city : undefined;
  }

  /**
   * Delivery price for a deal. Both points inside one city's service area: road distance priced with that
   * city's dispatch rates (no surge: the delivery happens later). Different cities: the admin-set interstate price.
   */
  async quoteDelivery(pickup: Place, dropoff: Place): Promise<DeliveryQuote> {
    const cities = await this.repository.deliveryCities();
    const from = this.cityOf(cities, pickup), to = this.cityOf(cities, dropoff);
    if (!from || !to) throw new ApiError(400, 'OUTSIDE_SERVICE_AREA', `Vendo doesn’t deliver ${!from ? 'from the pickup' : 'to the drop-off'} address yet.`);
    const cityRef = (c: DeliveryCity) => ({ id: c.id, name: c.name });
    if (from.id !== to.id) {
      const fee = await this.repository.interstateRate(from.id, to.id);
      if (fee === null) throw new ApiError(409, 'INTERSTATE_ROUTE_UNAVAILABLE', `Vendo Pay doesn’t deliver between ${from.name} and ${to.name} yet.`);
      return { scope: 'interstate', fee_kobo: fee, distance_m: null, pickup_city: cityRef(from), dropoff_city: cityRef(to) };
    }
    if (pickup.lat === dropoff.lat && pickup.lng === dropoff.lng) throw new ApiError(400, 'SAME_LOCATION', 'Choose different pickup and drop-off addresses.');
    if (!this.routing) throw new ApiError(503, 'ROUTING_UNAVAILABLE', 'Delivery pricing is unavailable right now.');
    const route = await this.routing.route(pickup, dropoff);
    return { scope: 'within_state', fee_kobo: deliveryFee(from, route.distance_m), distance_m: route.distance_m, pickup_city: cityRef(from), dropoff_city: cityRef(to) };
  }

  private invite() {
    const code = newCode(), expiresAt = new Date(Date.now() + INVITE_HOURS * 3_600_000);
    return { code, codeHash: hashCode(code), expiresAt };
  }

  /**
   * How the deal is delivered. Vendo delivery needs a price (it fails where Vendo doesn't deliver). Own delivery has
   * no Vendo fee and works anywhere; its areas are the Vendo city when there is one, otherwise from the address.
   */
  private async dealDelivery(input: CreateDeal): Promise<DealDelivery> {
    if (input.delivery_method === 'vendo') {
      const q = await this.quoteDelivery(input.pickup, input.dropoff);
      return { method: 'vendo', scope: q.scope, fee_kobo: q.fee_kobo, distance_m: q.distance_m, pickup_city_id: q.pickup_city.id, dropoff_city_id: q.dropoff_city.id,
        pickup_area: q.pickup_city.name, dropoff_area: q.dropoff_city.name };
    }
    const cities = await this.repository.deliveryCities();
    const from = this.cityOf(cities, input.pickup), to = this.cityOf(cities, input.dropoff);
    return { method: 'own', scope: null, fee_kobo: 0, distance_m: null, pickup_city_id: from?.id ?? null, dropoff_city_id: to?.id ?? null,
      pickup_area: from?.name ?? areaOf(input.pickup.address), dropoff_area: to?.name ?? areaOf(input.dropoff.address) };
  }

  /** The invite code is returned once, here. Only its hash is stored. */
  async create(userId: string, input: CreateDeal) {
    const delivery = await this.dealDelivery(input);
    if (dealTotals(input.price_kobo, dealFee(input.price_kobo, await this.repository.settings()), input.fee_paid_by, delivery.fee_kobo, input.delivery_paid_by).seller_gets_kobo <= 0)
      throw new ApiError(400, 'DELIVERY_EXCEEDS_PRICE', 'The seller’s share of the fees is more than the price. Let the buyer pay delivery or raise the price.');
    const invite = this.invite();
    const deal = await this.repository.create(userId, input, delivery, invite);
    return { deal, invite: { code: invite.code, expires_at: invite.expiresAt.toISOString() } };
  }

  async newInvite(userId: string, ref: string) {
    const invite = this.invite();
    await this.repository.regenerateInvite(userId, ref, invite);
    return { code: invite.code, expires_at: invite.expiresAt.toISOString() };
  }

  async pay(userId: string, ref: string, key: string, method: PaymentMethod) {
    const prepared = await this.repository.preparePayment(userId, ref, key, method);
    let intent = prepared.intent;
    if (prepared.fresh) {
      try { intent = await this.repository.paymentStarted(intent.id, await this.provider.createIntent(intent)); }
      catch (error) { await this.repository.paymentReview(intent.id, 'initialization_unknown'); throw error; }
    }
    return paymentStartSchema.parse({ reference: intent.reference, status: intent.status, authorization_url: intent.authorization_url, access_code: intent.access_code, amount_kobo: intent.amount_kobo });
  }

  /** The buyer's app calls this when the payment page closes. Same check as the worker; the deal moves only if the provider confirms. */
  async verifyForBuyer(userId: string, reference: string) {
    const saved = await this.repository.findPayment(reference);
    if (!saved || saved.buyer_id !== userId) throw new ApiError(404, 'PAYMENT_NOT_FOUND', 'Payment not found.');
    let status: string = saved.status;
    try { status = (await this.verify(reference)).status; } catch { /* provider unreachable: the worker keeps checking */ }
    return { reference, status };
  }

  /** Asks the provider directly. A webhook only tells us to look sooner; it never moves a deal on its own. */
  async verify(reference: string) {
    const saved = await this.repository.findPayment(reference);
    if (!saved) throw new ApiError(404, 'PAYMENT_NOT_FOUND', 'Payment not found.');
    if (saved.status === 'succeeded' || saved.status === 'review') return saved;
    return this.repository.applyCharge(reference, await this.provider.verifyCharge(reference));
  }

  /** Worker loop: provider confirmations, expiry and auto-release, then release and refund instructions. */
  async process(limit = 50, now = new Date()) {
    let verified = 0, failed = 0, confirmed = 0, sent = 0, unknown = 0;
    for (const reference of await this.repository.duePayments(limit)) {
      try { if ((await this.verify(reference)).status === 'succeeded') verified++; } catch { failed++; }
    }
    const swept = await this.repository.sweep(now, limit);
    const riders = await this.repository.syncRiderJobs(limit);
    const photosDeleted = await this.purgePhotos(limit, now);
    for (const ins of await this.repository.claimInstructions(limit)) {
      try {
        // retried with the same idempotency key; a timed-out call stays "unknown" until the provider answers
        const result = ins.provider_ref && ins.status !== 'approved'
          ? { provider_ref: ins.provider_ref, status: await this.provider.fetchStatus(ins.kind, ins.provider_ref) }
          : ins.kind === 'release'
            ? await this.provider.release({ deal_ref: ins.deal_ref, amount_kobo: ins.amount_kobo, recipient_code: ins.recipient_code! }, ins.idempotency_key)
            : await this.provider.refund({ deal_ref: ins.deal_ref, payment_provider_id: ins.payment_provider_id, amount_kobo: ins.amount_kobo }, ins.idempotency_key);
        await this.repository.instructionSent(ins.id, result);
        if (result.status === 'confirmed') confirmed++; else sent++;
      } catch {
        await this.repository.instructionSent(ins.id, 'unknown'); unknown++;
      }
    }
    return { payments_verified: verified, payment_checks_failed: failed, ...swept, rider_jobs_collected: riders.collected, rider_jobs_delivered: riders.delivered, rider_jobs_held: riders.held, photos_deleted: photosDeleted, instructions_confirmed: confirmed, instructions_pending: sent, instructions_unknown: unknown };
  }
}

/**
 * Vendo Pay on Paystack. Buyers pay into Vendo's Paystack balance; sellers are paid by Paystack Transfer to their
 * verified account; buyers are refunded with Paystack refunds against the original charge.
 * Every call is safe to repeat: a transfer's reference is the instruction's idempotency key (Paystack refuses a second
 * transfer with the same reference), and before refunding we look for a refund already made on that charge.
 */
export function createSafePayProvider(gateway: PaymentGateway, transfers: TransferGateway, secret: string): SafePayProvider {
  const call = async (path: string, body?: unknown) => {
    const res = await fetch(`https://api.paystack.co${path}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}), redirect: 'error', signal: AbortSignal.timeout(8000) });
    const json = await res.json().catch(() => null) as { status?: boolean; data?: unknown } | null;
    if (!res.ok || !json?.status) throw new ApiError(503, 'PAYMENT_PROVIDER_UNAVAILABLE', 'The payment provider is temporarily unavailable.');
    return json.data;
  };
  const refundRow = z.object({ id: z.union([z.number(), z.string()]).transform(String), amount: z.number().int(), status: z.string() });
  const refundStatus = (s: string): ProviderResult['status'] => s === 'processed' ? 'confirmed' : ['failed', 'needs-attention'].includes(s) ? 'failed' : 'pending';
  const transferStatus = (s: string): ProviderResult['status'] => s === 'success' ? 'confirmed' : ['failed', 'reversed', 'abandoned', 'rejected', 'blocked'].includes(s) ? 'failed' : 'pending';
  return {
    name: 'paystack',
    async createIntent(intent) {
      if (gateway.configured === false) throw new ApiError(503, 'PAYMENTS_NOT_CONFIGURED', 'Payments are not configured.');
      // the shared gateway reads these fields; purpose 'safepay' travels in the metadata and is checked on verify
      const asIntent = { id: intent.id, reference: intent.reference, email: intent.email, amount_kobo: intent.amount_kobo, method: intent.method,
        customer_id: intent.buyer_id, order_id: null, purpose: 'safepay' } as unknown as Intent;
      return gateway.initialize(asIntent);
    },
    async verifyCharge(reference) {
      const t = await gateway.verify(reference);
      return { id: t.id, reference: t.reference, status: t.status, amount: t.amount, currency: t.currency, metadata: { payment_id: t.metadata.payment_id, customer_id: t.metadata.customer_id, purpose: t.metadata.purpose } };
    },
    async release(input, key) {
      if (!transfers.configured) throw new ApiError(503, 'TRANSFERS_NOT_CONFIGURED', 'Payouts are not configured.');
      // a retry after a timeout: if Paystack already has this reference, report it instead of sending again
      try { const sent = await transfers.verify(key); return { provider_ref: key, status: transferStatus(sent.status) }; } catch { /* not sent yet */ }
      await transfers.submit({ amount_kobo: input.amount_kobo, recipient_code: input.recipient_code, reference: key } as unknown as Parameters<TransferGateway['submit']>[0]);
      return { provider_ref: key, status: 'pending' };
    },
    async refund(input, key) {
      const existing = z.array(refundRow).safeParse(await call(`/refund?transaction=${encodeURIComponent(input.payment_provider_id)}`));
      const earlier = existing.success ? existing.data.find((r) => r.amount === input.amount_kobo && r.status !== 'failed') : undefined;
      if (earlier) return { provider_ref: earlier.id, status: refundStatus(earlier.status) };
      const made = refundRow.parse(await call('/refund', { transaction: input.payment_provider_id, amount: input.amount_kobo, merchant_note: `Vendo Pay ${input.deal_ref} (${key})` }));
      return { provider_ref: made.id, status: refundStatus(made.status) };
    },
    async fetchStatus(kind, providerRef) {
      if (kind === 'release') return transferStatus((await transfers.verify(providerRef)).status);
      return refundStatus(refundRow.parse(await call(`/refund/${encodeURIComponent(providerRef)}`)).status);
    },
  };
}
