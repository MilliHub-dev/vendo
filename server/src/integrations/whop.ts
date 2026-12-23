import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { ApiError } from '../lib/errors.js';
import { channels, type PaymentGateway, type PaymentMethod, type RefundResult, type VerifiedTransaction } from '../modules/payments/schema.js';

/**
 * Whop takes customer payments (orders, wallet top-ups, Vendo Pay) on its hosted checkout and refunds them.
 * Payouts stay on Paystack Transfers.
 *
 * Whop can't look a payment up by our reference, so each checkout's id is saved as the payment's access_code,
 * and the signed webhook saves the Whop payment id as a hint. Neither is trusted on its own: every payment is
 * fetched from Whop and must carry our reference in its metadata and belong to our checkout before it counts.
 */
export type WhopLookup = {
  id: string; reference: string; customer_id: string; order_id: string | null; purpose: string; email: string;
  method: PaymentMethod; amount_kobo: number; checkout_id: string | null; created_at: Date; payment_hint: string | null;
};
export type WhopConfig = { apiKey: string; accountId: string; productId?: string; sandbox: boolean; redirectUrl?: string; lookup: (reference: string) => Promise<WhopLookup | null> };

// Whop sends amounts in major units: a number, a decimal string, or a Money object { amount: "10.00" }
const money = z.union([z.number(), z.string(), z.object({ amount: z.union([z.string(), z.number()]) }).transform((m) => m.amount)])
  .transform((v) => Math.round(Number(v) * 100)).refine((v) => Number.isSafeInteger(v) && v >= 0);
const paymentSchema = z.object({
  id: z.string().regex(/^pay_[A-Za-z0-9]+$/),
  status: z.string().nullable().optional(),
  substatus: z.string().nullable().optional(),
  currency: z.string().nullable().optional(),
  total: money.nullable().optional(),
  refunded_amount: money.nullable().optional(),
  checkout_configuration_id: z.string().nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).nullable().optional(),
});
type WhopPayment = z.infer<typeof paymentSchema>;
const listSchema = z.object({ data: z.array(z.unknown()), page_info: z.object({ end_cursor: z.string().nullable().optional(), has_next_page: z.boolean().optional() }).optional() });

export const paymentState = (p: WhopPayment): 'success' | 'failed' | 'pending' => {
  const status = p.status ?? '', sub = p.substatus ?? '';
  if (sub === 'auto_refunded' || ['void', 'uncollectible', 'canceled', 'failed'].includes(status) || ['failed', 'canceled', 'blocked'].includes(sub)) return 'failed';
  if (status === 'paid' || status === 'succeeded' || sub === 'succeeded' || sub === 'refunded' || sub === 'partially_refunded') return 'success';
  return 'pending';
};

export function createWhopGateway(config: WhopConfig): PaymentGateway {
  const base = config.sandbox ? 'https://sandbox-api.whop.com/api/v1' : 'https://api.whop.com/api/v1';
  const request = async (path: string, init: { body?: unknown; key?: string } = {}): Promise<unknown> => {
    let response: Response;
    try {
      response = await fetch(`${base}${path}`, {
        method: init.body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(10_000),
        headers: { authorization: `Bearer ${config.apiKey}`, 'content-type': 'application/json', ...(init.key ? { 'idempotency-key': init.key.slice(0, 255) } : {}) },
        ...(init.body ? { body: JSON.stringify(init.body) } : {}),
      });
    } catch { throw new ApiError(503, 'PAYMENT_PROVIDER_UNAVAILABLE', 'The payment provider is temporarily unavailable. Try again shortly.'); }
    if (response.status === 404) return null;
    if (!response.ok) throw new ApiError(503, 'PAYMENT_PROVIDER_UNAVAILABLE', 'The payment provider is temporarily unavailable. Try again shortly.');
    return response.json().catch(() => { throw new ApiError(503, 'INVALID_PAYMENT_RESPONSE', 'The payment provider returned an invalid response.'); });
  };
  const fetchPayment = async (id: string) => {
    const parsed = paymentSchema.safeParse(await request(`/payments/${encodeURIComponent(id)}`));
    return parsed.success ? parsed.data : null;
  };
  const ours = (p: WhopPayment, saved: WhopLookup) => p.metadata?.reference === saved.reference && (!saved.checkout_id || p.checkout_configuration_id === saved.checkout_id);
  /** The Whop payment for one of our references: the webhook's hint first, else a scan of payments made since the checkout opened. */
  const findPayment = async (saved: WhopLookup) => {
    if (saved.payment_hint) { const hinted = await fetchPayment(saved.payment_hint); if (hinted && ours(hinted, saved)) return hinted; }
    if (!saved.checkout_id) return null;
    const since = new Date(saved.created_at.getTime() - 5 * 60_000).toISOString();
    let after: string | null | undefined, best: WhopPayment | null = null;
    for (let page = 0; page < 10; page++) {
      const q = new URLSearchParams({ account_id: config.accountId, created_after: since, first: '100', ...(after ? { after } : {}) });
      const list = listSchema.safeParse(await request(`/payments?${q}`));
      if (!list.success) break;
      for (const item of list.data.data) {
        const p = paymentSchema.safeParse(item);
        if (!p.success || !ours(p.data, saved)) continue;
        // a customer can try more than once on the same checkout; a successful attempt wins
        if (!best || paymentState(p.data) === 'success') best = p.data;
      }
      if (best && paymentState(best) === 'success') break;
      if (!list.data.page_info?.has_next_page || !list.data.page_info.end_cursor) break;
      after = list.data.page_info.end_cursor;
    }
    return best;
  };
  // our refund reference is "<whop payment id>:<amount in kobo>": Whop's refund call returns the payment, not a refund id
  const refundRef = (paymentId: string, amount: number) => `${paymentId}:${amount}`;
  const refundState = async (paymentId: string, amount: number, before = 0): Promise<RefundResult['status']> => {
    const p = await fetchPayment(paymentId);
    if (!p) return 'pending';
    return (p.refunded_amount ?? 0) - before >= amount || (before === 0 && p.substatus === 'refunded') ? 'confirmed' : 'pending';
  };

  return {
    name: 'whop',
    async initialize(intent) {
      const title = intent.purpose === 'top_up' ? 'Vendo wallet top-up' : (intent.purpose as string) === 'safepay' ? 'Vendo Pay' : 'Vendo order';
      const result = await request('/checkout_configurations', {
        key: `vendo-${intent.reference}`,
        body: {
          account_id: config.accountId, mode: 'payment',
          variant: { currency: 'ngn', initial_price: intent.amount_kobo / 100, billing_type: 'one_time', title, ...(config.productId ? { product_id: config.productId } : {}) },
          metadata: { reference: intent.reference, payment_id: intent.id, customer_id: intent.customer_id, order_id: intent.order_id ?? '', purpose: intent.purpose },
          ...(config.redirectUrl ? { redirect_url: config.redirectUrl } : {}),
        },
      });
      const parsed = z.object({ id: z.string().regex(/^ch_[A-Za-z0-9]+$/), purchase_url: z.url().refine((url) => new URL(url).protocol === 'https:') }).safeParse(result);
      if (!parsed.success) throw new ApiError(503, 'INVALID_PAYMENT_RESPONSE', 'The provider returned an invalid checkout. Verify the existing reference before retrying.');
      return { reference: intent.reference, authorization_url: parsed.data.purchase_url, access_code: parsed.data.id };
    },
    async verify(reference) {
      const saved = await config.lookup(reference);
      if (!saved) throw new ApiError(404, 'PAYMENT_NOT_FOUND', 'Payment not found.');
      const found = await findPayment(saved);
      // Whop chooses the payment method on its own page and asks for its own email, so those are matched through our
      // checkout and reference instead; the amount, currency and metadata still come from Whop and are checked by the caller.
      const metadata = { payment_id: saved.id, customer_id: saved.customer_id, order_id: saved.order_id, purpose: saved.purpose };
      if (!found) {
        // nothing paid on this checkout yet: report it as not paid, like an abandoned Paystack transaction
        return { id: '', reference, status: 'pending', amount: saved.amount_kobo, currency: 'NGN', domain: config.sandbox ? 'test' : 'live', channel: channels[saved.method], customer: { email: saved.email }, metadata } satisfies VerifiedTransaction;
      }
      const meta = found.metadata ?? {};
      return {
        id: found.id, reference, status: paymentState(found), amount: found.total ?? -1, currency: (found.currency ?? '').toUpperCase(),
        domain: config.sandbox ? 'test' : 'live', channel: channels[saved.method], customer: { email: saved.email },
        metadata: {
          payment_id: String(meta.payment_id ?? ''), customer_id: String(meta.customer_id ?? ''),
          order_id: meta.order_id ? String(meta.order_id) : null, purpose: String(meta.purpose ?? ''),
        },
      } satisfies VerifiedTransaction;
    },
    async verifyRefund(refundId) {
      const parsed = z.object({
        id: z.string(), status: z.string(), amount: money, currency: z.string().optional(),
        payment_id: z.string().optional(), payment: z.object({ id: z.string() }).optional(),
      }).safeParse(await request(`/refunds/${encodeURIComponent(refundId)}`));
      if (!parsed.success || parsed.data.id !== refundId) throw new ApiError(503, 'INVALID_REFUND_RESPONSE', 'The provider returned an invalid refund response.');
      const r = parsed.data;
      return { id: r.id, transaction: r.payment_id ?? r.payment?.id ?? '', amount: r.amount, currency: (r.currency ?? 'NGN').toUpperCase(), domain: config.sandbox ? 'test' : 'live', status: r.status === 'succeeded' ? 'processed' : r.status };
    },
    async refund(input, key) {
      const before = await fetchPayment(input.payment_provider_id);
      if (!before) throw new ApiError(503, 'PAYMENT_PROVIDER_UNAVAILABLE', 'The payment couldn’t be found at the provider.');
      const ref = refundRef(input.payment_provider_id, input.amount_kobo);
      // the idempotency key makes a retry after a timeout return the first refund instead of a second one
      if ((before.refunded_amount ?? 0) >= input.amount_kobo) return { provider_ref: ref, status: 'confirmed' };
      const full = before.total !== undefined && before.total !== null && input.amount_kobo >= before.total;
      await request(`/payments/${encodeURIComponent(input.payment_provider_id)}/refund`, {
        key, body: { ...(full ? {} : { partial_amount: input.amount_kobo / 100 }), metadata: { note: input.note.slice(0, 500), key: key.slice(0, 500) } },
      });
      return { provider_ref: ref, status: await refundState(input.payment_provider_id, input.amount_kobo) };
    },
    async refundStatus(providerRef) {
      const [paymentId, amount] = providerRef.split(':');
      if (!paymentId || !amount) return 'pending';
      return refundState(paymentId, Number(amount));
    },
  };
}

/** Whop signs webhooks the Standard Webhooks way, but with the whole "ws_…" secret as the key (not base64-decoded). */
export function verifyWhopSignature(secret: string, headers: Record<string, string | string[] | undefined>, raw: Buffer, now = Date.now()) {
  const id = headers['webhook-id'], timestamp = headers['webhook-timestamp'], signature = headers['webhook-signature'];
  if (typeof id !== 'string' || typeof timestamp !== 'string' || typeof signature !== 'string' || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
  const expected = createHmac('sha256', Buffer.from(secret, 'utf8')).update(`${id}.${timestamp}.`).update(raw).digest();
  return signature.split(' ').some((part) => {
    const [version, value] = part.split(',');
    if (version !== 'v1' || !value) return false;
    const given = Buffer.from(value, 'base64');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}
