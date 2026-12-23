import type { Pool } from 'pg';
import type { PaymentMethod } from '../modules/payments/schema.js';
import type { WhopLookup } from './whop.js';

/** Our side of a Whop payment: order and top-up payments, and Vendo Pay payments, by reference. */
export function whopStore(pool: Pool) {
  return {
    async lookup(reference: string): Promise<WhopLookup | null> {
      const row = (await pool.query<{ id: string; reference: string; customer_id: string; order_id: string | null; purpose: string; email: string; method: PaymentMethod; amount_kobo: string; access_code: string | null; created_at: Date; hint: string | null }>(
        `SELECT p.*, h.provider_payment_id AS hint FROM (
           SELECT id,reference,customer_id,order_id,purpose,email,method,amount_kobo,access_code,created_at FROM vendo_internal.payment_intents WHERE reference=$1
           UNION ALL
           SELECT id,reference,buyer_id,NULL,'safepay',email,method,amount_kobo,access_code,created_at FROM vendo_internal.safepay_payments WHERE reference=$1
         ) p LEFT JOIN vendo_internal.payment_provider_hints h ON h.reference=p.reference LIMIT 1`, [reference])).rows[0];
      if (!row) return null;
      return { id: row.id, reference: row.reference, customer_id: row.customer_id, order_id: row.order_id, purpose: row.purpose, email: row.email, method: row.method,
        amount_kobo: Number(row.amount_kobo), checkout_id: row.access_code?.startsWith('ch_') ? row.access_code : null, created_at: row.created_at, payment_hint: row.hint };
    },
    /** Saves the webhook's payment id for a reference we issued. A successful attempt replaces an earlier failed one, never the reverse. */
    async hint(reference: string, paymentId: string, succeeded: boolean) {
      const r = await pool.query(`INSERT INTO vendo_internal.payment_provider_hints(reference,provider_payment_id)
        SELECT $1,$2 WHERE EXISTS (SELECT 1 FROM vendo_internal.payment_intents WHERE reference=$1) OR EXISTS (SELECT 1 FROM vendo_internal.safepay_payments WHERE reference=$1)
        ON CONFLICT (reference) DO ${succeeded ? 'UPDATE SET provider_payment_id=EXCLUDED.provider_payment_id, updated_at=now()' : 'NOTHING'}`, [reference, paymentId]);
      return (r.rowCount ?? 0) > 0;
    },
  };
}
export type WhopStore = ReturnType<typeof whopStore>;
