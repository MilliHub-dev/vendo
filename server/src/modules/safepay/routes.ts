import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { ApiError, errorResponses } from '../../lib/errors.js';
import { authenticate } from '../auth/routes.js';
import type { AuthGateway } from '../auth/schema.js';
import { methodSchema } from '../payments/schema.js';
import { requireCompleteProfile, type ProfileService } from '../users/service.js';
import { sentSchema, adminDealSummarySchema, adminQueueSchema, payoutBankInput, payoutBankSchema, settingsSchema, createDealSchema, createdDealSchema, dealSchema, evidenceUploadSchema, riderEvidenceUploadSchema, riderJobSchema, deliveryQuoteInputSchema, deliveryQuoteSchema, disputeReasonSchema, invitePreviewSchema, paymentStartSchema, type SafePayRepository } from './schema.js';
import { hashCode, normaliseCode, type SafePayService } from './service.js';

/**
 * Vendo Pay endpoints. Registered always (so the API docs show them) but they answer 503 until
 * SAFEPAY_ENABLED=true, which env.ts only allows with a Paystack test key.
 */
export function registerSafePayRoutes(app: FastifyInstance, auth: AuthGateway, profiles: ProfileService, enabled: boolean, repository?: SafePayRepository, service?: SafePayService, setupRepository?: SafePayRepository) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const tags = { tags: ['Vendo Pay'], security: [{ bearerAuth: [] }] };
  const admin = { tags: ['Vendo Pay admin'], security: [{ bearerAuth: [] }] };
  const ready = () => {
    if (!enabled || !repository || !service) throw new ApiError(503, 'SAFEPAY_NOT_AVAILABLE', 'Vendo Pay isn’t available yet.');
    return { repository, service };
  };
  // sign-in is checked first, so an anonymous caller learns nothing about whether Vendo Pay is on
  const customer = async (request: FastifyRequest) => {
    const user = await authenticate(request, auth);
    const deps = ready();
    requireCompleteProfile(await profiles.get(user));
    return { ...deps, userId: user.id };
  };
  const staff = async (request: FastifyRequest) => {
    const user = await authenticate(request, auth);
    const deps = ready();
    const profile = await profiles.get(user);
    if (profile.role !== 'admin' || profile.status !== 'active') throw new ApiError(403, 'ADMIN_REQUIRED', 'Administrator access is required.');
    return { ...deps, userId: user.id };
  };
  // fee, limits and interstate prices: admins can prepare these while Vendo Pay is still switched off
  const setup = async (request: FastifyRequest) => {
    const user = await authenticate(request, auth);
    if (!setupRepository) throw new ApiError(503, 'SAFEPAY_NOT_AVAILABLE', 'Vendo Pay isn’t available yet.');
    const profile = await profiles.get(user);
    if (profile.role !== 'admin' || profile.status !== 'active') throw new ApiError(403, 'ADMIN_REQUIRED', 'Administrator access is required.');
    return { repository: setupRepository, userId: user.id };
  };
  const riderOnly = async (request: FastifyRequest) => {
    const user = await authenticate(request, auth);
    const deps = ready();
    const profile = await profiles.get(user);
    if (profile.role !== 'rider' || profile.status !== 'active') throw new ApiError(403, 'FORBIDDEN', 'Active rider access is required.');
    return { ...deps, userId: user.id };
  };
  const ref = z.object({ ref: z.string().regex(/^VP-[0-9]{4}-[0-9A-Z]{8}$/) });
  const code = z.object({ code: z.string().min(4).max(20).transform(normaliseCode).refine((c) => /^[A-Z0-9]{6,12}$/.test(c), 'Invalid code') });
  const key = z.object({ 'idempotency-key': z.string().min(8).max(100).regex(/^[A-Za-z0-9_-]+$/) });
  const ok = (schema: z.ZodType) => ({ 200: schema, ...errorResponses });

  api.post('/v1/safepay/deals', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } }, schema: { ...tags, summary: 'Start a deal; you accept terms version 1. The invite code is returned only here.', body: createDealSchema, response: ok(createdDealSchema) } },
    async (request) => { const c = await customer(request); return c.service.create(c.userId, request.body); });
  api.post('/v1/safepay/delivery-quote', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } }, schema: { ...tags, summary: 'Delivery price for a pickup and drop-off: by distance within one city, from the route table between cities. Recomputed when the deal is created.', body: deliveryQuoteInputSchema, response: ok(deliveryQuoteSchema) } },
    async (request) => { const c = await customer(request); return c.service.quoteDelivery(request.body.pickup, request.body.dropoff); });
  const evidenceId = z.object({ id: z.uuid() });
  const signedUrl = z.object({ url: z.string(), expires_in: z.number().int() });
  api.post('/v1/safepay/deals/:ref/evidence', { bodyLimit: 5 * 1024 * 1024, config: { rateLimit: { max: 20, timeWindow: '10 minutes' } }, schema: { ...tags, summary: 'Add a photo: the seller’s packed item (camera only), or the buyer’s photos of what arrived. The server hashes and stores the original.', params: ref, body: evidenceUploadSchema, response: ok(dealSchema) } },
    async (request) => { const c = await customer(request); return c.service.addEvidence(c.userId, request.params.ref, request.body); });
  api.post('/v1/safepay/deals/:ref/evidence/:id/view', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } }, schema: { ...tags, summary: 'A 60-second link to one photo of your deal. Every view is recorded.', params: ref.extend(evidenceId.shape), response: ok(signedUrl) } },
    async (request) => { const c = await customer(request); return c.service.viewEvidence(c.userId, request.params.id, request.params.ref); });
  api.get('/v1/safepay/settings', { schema: { ...tags, summary: 'The fee and limits for new deals, so the app can show the same numbers the server will charge.', response: ok(settingsSchema) } },
    async (request) => { const c = await customer(request); return c.repository.settings(); });
  api.get('/v1/safepay/payout-bank', { schema: { ...tags, summary: 'Where you are paid as a seller, or null.', response: ok(payoutBankSchema.nullable()) } },
    async (request) => { const c = await customer(request); return c.repository.payoutBank(c.userId); });
  api.put('/v1/safepay/payout-bank', { config: { rateLimit: { max: 5, timeWindow: '1 hour' } }, schema: { ...tags, summary: 'Add or change your payout account. Checked with the bank first. Needed before you can mark an item ready.', body: payoutBankInput, response: ok(payoutBankSchema) } },
    async (request) => { const c = await customer(request); return c.service.savePayoutBank(c.userId, request.body); });
  api.get('/v1/safepay/deals', { schema: { ...tags, response: ok(z.object({ items: z.array(dealSchema) })) } },
    async (request) => { const c = await customer(request); return { items: await c.repository.list(c.userId) }; });
  api.get('/v1/safepay/deals/:ref', { schema: { ...tags, params: ref, response: ok(dealSchema) } },
    async (request) => { const c = await customer(request); return c.repository.get(c.userId, request.params.ref); });
  api.post('/v1/safepay/deals/:ref/invite', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } }, schema: { ...tags, summary: 'Replace the invite code (the old one stops working).', params: ref, response: ok(z.object({ code: z.string(), expires_at: z.string() })) } },
    async (request) => { const c = await customer(request); return c.service.newInvite(c.userId, request.params.ref); });
  // tight limit: unknown and expired codes answer the same, and guessing is throttled
  api.get('/v1/safepay/invites/:code', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } }, schema: { ...tags, params: code, response: ok(invitePreviewSchema) } },
    async (request) => { const c = await customer(request); return c.repository.previewInvite(hashCode(request.params.code), c.userId); });
  api.post('/v1/safepay/invites/:code/accept', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } }, schema: { ...tags, params: code, body: z.strictObject({ terms_hash: z.string().regex(/^[0-9a-f]{64}$/) }), response: ok(dealSchema) } },
    async (request) => { const c = await customer(request); return c.repository.acceptInvite(hashCode(request.params.code), c.userId, request.body.terms_hash, request.ip); });
  api.post('/v1/safepay/deals/:ref/pay', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } }, schema: { ...tags, summary: 'Start the buyer’s checkout. The deal is funded only when the provider confirms.', headers: key, params: ref, body: z.strictObject({ method: methodSchema }), response: ok(paymentStartSchema) } },
    async (request) => { const c = await customer(request); return c.service.pay(c.userId, request.params.ref, request.headers['idempotency-key'], request.body.method); });
  api.post('/v1/safepay/payments/:reference/verify', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } }, schema: { ...tags, summary: 'Ask the server to check a payment with the provider now (after the payment page closes).', params: z.object({ reference: z.string().regex(/^VD-SP-[0-9a-f-]{36}$/) }), response: ok(z.object({ reference: z.string(), status: z.string() })) } },
    async (request) => { const c = await customer(request); return c.service.verifyForBuyer(c.userId, request.params.reference); });
  api.post('/v1/safepay/deals/:ref/acknowledge', { schema: { ...tags, summary: 'Seller confirms they are packing the item.', params: ref, response: ok(dealSchema) } },
    async (request) => { const c = await customer(request); return c.repository.sellerAcknowledge(c.userId, request.params.ref); });
  api.post('/v1/safepay/deals/:ref/ready', { schema: { ...tags, summary: 'Seller marks the item packed and ready for pickup.', params: ref, response: ok(dealSchema) } },
    async (request) => { const c = await customer(request); return c.service.markReady(c.userId, request.params.ref); });
  api.post('/v1/safepay/deals/:ref/sent', { schema: { ...tags, summary: 'Own delivery: the seller sent the item (courier and tracking). Needs the packed-item photo and a payout account.', params: ref, body: sentSchema, response: ok(dealSchema) } },
    async (request) => { const c = await customer(request); return c.service.markSent(c.userId, request.params.ref, request.body.courier, request.body.tracking); });
  api.post('/v1/safepay/deals/:ref/received', { schema: { ...tags, summary: 'Own delivery: the buyer confirms it arrived, which starts the checking time.', params: ref, response: ok(dealSchema) } },
    async (request) => { const c = await customer(request); return c.service.confirmReceived(c.userId, request.params.ref); });
  api.post('/v1/safepay/deals/:ref/accept-delivery', { schema: { ...tags, summary: 'Buyer accepts the item; payment is released to the seller.', params: ref, response: ok(dealSchema) } },
    async (request) => { const c = await customer(request); return c.repository.acceptDelivery(c.userId, request.params.ref); });
  api.post('/v1/safepay/deals/:ref/dispute', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } }, schema: { ...tags, params: ref, body: z.strictObject({ reason: disputeReasonSchema, details: z.string().trim().min(15).max(1000) }), response: ok(dealSchema) } },
    async (request) => { const c = await customer(request); return c.repository.openDispute(c.userId, request.params.ref, request.body.reason, request.body.details); });
  api.post('/v1/safepay/deals/:ref/cancel', { schema: { ...tags, summary: 'Cancel before payment. Nothing to refund.', params: ref, response: ok(dealSchema) } },
    async (request) => { const c = await customer(request); return c.repository.cancel(c.userId, request.params.ref); });

  const rider = { tags: ['Vendo Pay rider'], security: [{ bearerAuth: [] }] };
  const orderId = z.object({ id: z.uuid() });
  api.get('/v1/rider/safepay/jobs/:id', { schema: { ...rider, summary: 'The Vendo Pay side of your current job (shipment code and photos), or null for an ordinary delivery.', params: orderId, response: ok(riderJobSchema.nullable()) } },
    async (request) => { const r = await riderOnly(request); return r.repository.riderJob(r.userId, request.params.id); });
  api.post('/v1/rider/safepay/jobs/:id/evidence', { bodyLimit: 5 * 1024 * 1024, config: { rateLimit: { max: 20, timeWindow: '10 minutes' } }, schema: { ...rider, summary: 'The coded photo (package with the shipment code, before pickup) or the delivery photo (at the door). Camera only.', params: orderId, body: riderEvidenceUploadSchema, response: ok(riderJobSchema) } },
    async (request) => { const r = await riderOnly(request); return r.service.addRiderEvidence(r.userId, request.params.id, request.body); });

  api.get('/v1/admin/safepay/deals', { schema: { ...admin, summary: 'Work queues: open disputes, releases and refunds waiting for a second approver, holds, active deals.', querystring: z.object({ queue: adminQueueSchema.default('disputes'), limit: z.coerce.number().int().min(1).max(200).default(50) }), response: ok(z.object({ items: z.array(adminDealSummarySchema) })) } },
    async (request) => { const s = await staff(request); return { items: await s.repository.adminList(request.query.queue, request.query.limit) }; });
  api.get('/v1/admin/safepay/deals/:ref', { schema: { ...admin, params: ref, response: ok(z.record(z.string(), z.unknown())) } },
    async (request) => { const s = await staff(request); return s.repository.adminGet(request.params.ref); });
  api.post('/v1/admin/safepay/deals/:ref/logistics', { schema: { ...admin, summary: 'Record pickup or delivery until rider-app proof is linked.', params: ref, body: z.strictObject({ step: z.enum(['collected', 'delivered']) }), response: ok(dealSchema) } },
    async (request) => { const s = await staff(request); return s.repository.logistics(s.userId, request.params.ref, request.body.step); });
  api.post('/v1/admin/safepay/deals/:ref/hold', { schema: { ...admin, summary: 'Place (reason) or lift (null) a hold that blocks release.', params: ref, body: z.strictObject({ reason: z.string().trim().min(3).max(500).nullable() }), response: ok(dealSchema) } },
    async (request) => { const s = await staff(request); return s.repository.setHold(s.userId, request.params.ref, request.body.reason); });
  api.post('/v1/admin/safepay/deals/:ref/decision', { schema: { ...admin, summary: 'Decide a dispute. Creates a release or refund that a second admin must approve.', params: ref, body: z.strictObject({ decision: z.enum(['release', 'refund']), rationale: z.string().trim().min(10).max(2000) }), response: ok(dealSchema) } },
    async (request) => { const s = await staff(request); return s.repository.decideDispute(s.userId, request.params.ref, request.body.decision, request.body.rationale); });
  api.post('/v1/admin/safepay/evidence/:id/view', { schema: { ...admin, summary: 'A 60-second link to a photo. Staff views are recorded.', params: evidenceId, response: ok(signedUrl) } },
    async (request) => { const s = await staff(request); return s.service.viewEvidence(s.userId, request.params.id, null); });
  const rateItem = z.object({ id: z.uuid(), from_city: z.object({ id: z.uuid(), name: z.string() }), to_city: z.object({ id: z.uuid(), name: z.string() }), fee_kobo: z.number().int(), is_active: z.boolean(), updated_at: z.string() });
  api.get('/v1/admin/safepay/interstate-rates', { schema: { ...admin, summary: 'Interstate delivery prices (one per pair of cities, both directions).', response: ok(z.object({ items: z.array(rateItem) })) } },
    async (request) => { const s = await setup(request); return { items: await s.repository.interstateRates() }; });
  api.put('/v1/admin/safepay/interstate-rates', { schema: { ...admin, summary: 'Set or switch off the delivery price between two cities. Applies to deals started afterwards.', body: z.strictObject({ from_city_id: z.uuid(), to_city_id: z.uuid(), fee_kobo: z.number().int().min(10_000).max(10_000_000), is_active: z.boolean().default(true) }), response: ok(z.object({ items: z.array(rateItem) })) } },
    async (request) => { const s = await setup(request); const b = request.body; await s.repository.setInterstateRate(s.userId, b.from_city_id, b.to_city_id, b.fee_kobo, b.is_active); return { items: await s.repository.interstateRates() }; });
  api.get('/v1/admin/safepay/settings', { schema: { ...admin, response: ok(settingsSchema) } },
    async (request) => { const s = await setup(request); return s.repository.settings(); });
  api.put('/v1/admin/safepay/settings', { schema: { ...admin, summary: 'Change the fee and limits. Applies to deals started afterwards; agreed deals keep their fee.', body: settingsSchema, response: ok(settingsSchema) } },
    async (request) => { const s = await setup(request); return s.repository.saveSettings(s.userId, request.body); });
  api.post('/v1/admin/safepay/instructions/:id/retry', { schema: { ...admin, summary: 'Ask again for a failed payout or refund. A different admin must approve it.', params: z.object({ id: z.uuid() }), response: ok(z.object({ status: z.string() })) } },
    async (request) => { const s = await staff(request); return s.repository.retryInstruction(s.userId, request.params.id); });
  api.post('/v1/admin/safepay/instructions/:id/approve', { schema: { ...admin, summary: 'Second approval for a release or refund (not by the person who asked for it).', params: z.object({ id: z.uuid() }), response: ok(z.object({ status: z.string() })) } },
    async (request) => { const s = await staff(request); return s.repository.approveInstruction(s.userId, request.params.id); });
}
