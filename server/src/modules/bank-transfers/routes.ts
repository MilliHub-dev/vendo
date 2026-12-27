import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { ApiError, errorResponses } from '../../lib/errors.js';
import { authenticate } from '../auth/routes.js';
import type { AuthGateway } from '../auth/schema.js';
import { requireCompleteProfile, type ProfileService } from '../users/service.js';
import { adminTransferSchema, bankAccountSchema, bankTransferSchema, queueSchema } from './schema.js';
import type { BankTransferService } from './service.js';

export function registerBankTransferRoutes(app: FastifyInstance, auth: AuthGateway, profiles: ProfileService, service: BankTransferService | undefined) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const secured = { tags: ['Bank transfer'], security: [{ bearerAuth: [] }] };
  const staffTags = { tags: ['Bank transfer admin'], security: [{ bearerAuth: [] }] };
  const ready = () => { if (!service) throw new ApiError(503, 'BANK_TRANSFER_NOT_AVAILABLE', 'Paying by bank transfer isn’t available right now.'); return service; };
  const customer = async (request: FastifyRequest) => { const user = await authenticate(request, auth); requireCompleteProfile(await profiles.get(user)); return { service: ready(), userId: user.id }; };
  const staff = async (request: FastifyRequest) => {
    const user = await authenticate(request, auth);
    const profile = await profiles.get(user);
    if (profile.role !== 'admin' || profile.status !== 'active') throw new ApiError(403, 'ADMIN_REQUIRED', 'Administrator access is required.');
    return { service: ready(), userId: user.id };
  };
  const key = z.object({ 'idempotency-key': z.string().min(8).max(100).regex(/^[A-Za-z0-9_-]+$/) });
  const id = z.object({ id: z.uuid() });
  const bankReference = z.string().trim().min(4).max(100);

  api.get('/v1/bank-transfers/account', { schema: { ...secured, summary: 'Vendo’s account for bank transfers, if paying by transfer is on.', response: { 200: z.object({ enabled: z.boolean(), account: bankAccountSchema.nullable() }), ...errorResponses } } },
    async (request) => { await authenticate(request, auth); return service ? service.account() : { enabled: false, account: null }; });
  api.post('/v1/payments/bank-transfers', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } }, schema: { ...secured, summary: 'Pay for an order, or top up the wallet, by bank transfer.', headers: key,
    body: z.union([z.strictObject({ order_id: z.uuid() }), z.strictObject({ amount_kobo: z.number().int().min(10_000).max(1_000_000_000) })]), response: { 200: bankTransferSchema, ...errorResponses } } },
  async (request) => { const c = await customer(request); return c.service.forPayment(c.userId, request.headers['idempotency-key'], request.body); });
  api.post('/v1/safepay/deals/:ref/bank-transfer', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } }, schema: { ...secured, summary: 'Pay for a Vendo Pay deal by bank transfer (buyer).', headers: key,
    params: z.object({ ref: z.string().regex(/^VP-[0-9]{4}-[0-9A-Z]{8}$/) }), response: { 200: bankTransferSchema, ...errorResponses } } },
  async (request) => { const c = await customer(request); return c.service.forDeal(c.userId, request.params.ref, request.headers['idempotency-key']); });
  api.get('/v1/bank-transfers/:id', { schema: { ...secured, params: id, response: { 200: bankTransferSchema, ...errorResponses } } },
    async (request) => { const c = await customer(request); return c.service.get(c.userId, request.params.id); });
  api.post('/v1/bank-transfers/:id/sent', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } }, schema: { ...secured, summary: 'The customer says they’ve sent the money. Staff still check the bank.', params: id,
    body: z.strictObject({ sender_name: z.string().trim().min(2).max(100).optional() }), response: { 200: bankTransferSchema, ...errorResponses } } },
  async (request) => { const c = await customer(request); return c.service.sent(c.userId, request.params.id, request.body.sender_name ?? null); });

  api.get('/v1/admin/bank-transfers', { schema: { ...staffTags, querystring: z.strictObject({ queue: queueSchema.default('waiting'), limit: z.coerce.number().int().min(1).max(200).default(100) }),
    response: { 200: z.object({ items: z.array(adminTransferSchema) }), ...errorResponses } } },
  async (request) => { const s = await staff(request); return { items: await s.service.queue(request.query.queue, request.query.limit) }; });
  api.post('/v1/admin/bank-transfers/:id/confirm', { schema: { ...staffTags, summary: 'Confirm a transfer you can see in Vendo’s bank account.', params: id,
    body: z.strictObject({ amount_kobo: z.number().int().min(1).max(200_000_000_000), bank_reference: bankReference }), response: { 200: z.object({ status: z.literal('confirmed'), outcome: z.string() }), ...errorResponses } } },
  async (request) => { const s = await staff(request); return s.service.confirm(s.userId, request.params.id, request.body.amount_kobo, request.body.bank_reference); });
  api.post('/v1/admin/bank-transfers/:id/reject', { schema: { ...staffTags, summary: 'No matching money arrived. The customer is told.', params: id,
    body: z.strictObject({ reason: z.string().trim().min(5).max(500) }), response: { 200: z.object({ status: z.literal('rejected') }), ...errorResponses } } },
  async (request) => { const s = await staff(request); await s.service.reject(s.userId, request.params.id, request.body.reason); return { status: 'rejected' as const }; });
  api.post('/v1/admin/refunds/:id/bank-transfer', { schema: { ...staffTags, summary: 'Record a refund sent back by bank transfer, for an order paid by transfer.', params: id,
    body: z.strictObject({ bank_reference: bankReference }), response: { 200: z.object({ status: z.literal('processed') }), ...errorResponses } } },
  async (request) => { const s = await staff(request); return s.service.orderRefundSent(s.userId, request.params.id, request.body.bank_reference); });
  api.post('/v1/admin/safepay/instructions/:id/bank-transfer', { schema: { ...staffTags, summary: 'Record an approved Vendo Pay refund sent back by bank transfer, for a deal paid by transfer.', params: id,
    body: z.strictObject({ bank_reference: bankReference }), response: { 200: z.object({ status: z.literal('confirmed') }), ...errorResponses } } },
  async (request) => { const s = await staff(request); return s.service.safepayRefundSent(s.userId, request.params.id, request.body.bank_reference); });
}
