import { randomInt } from 'node:crypto';
import type pg from 'pg';
import { ApiError } from '../../lib/errors.js';
import { SENT_HOLD_HOURS, TRANSFER_WINDOW_MINUTES, type AdminTransfer, type BankTransferRepository, type Queue, type TransferRow } from './schema.js';

type Client = pg.PoolClient;
// no 0/O, 1/I/L: the customer types this into a bank app narration
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const newCode = () => 'VD' + Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
const naira = (kobo: number) => `₦${(kobo / 100).toLocaleString('en-NG', { maximumFractionDigits: 2 })}`;

/** The transfer with what it pays for. */
const SELECT = `SELECT b.*, CASE WHEN b.kind='safepay' THEN 'safepay' ELSE p.purpose END AS purpose, p.order_id, d.ref AS deal_ref, d.title AS deal_title
  FROM vendo_internal.bank_transfers b
  LEFT JOIN vendo_internal.payment_intents p ON b.kind='payment' AND p.reference=b.reference
  LEFT JOIN vendo_internal.safepay_payments sp ON b.kind='safepay' AND sp.reference=b.reference
  LEFT JOIN vendo_internal.safepay_deals d ON d.id=sp.deal_id`;
/** Already settled some other way (online checkout, or another transfer): this money has to go back. */
const PAID_ELSEWHERE = `(CASE WHEN b.kind='payment'
    THEN EXISTS (SELECT 1 FROM vendo_internal.payment_intents x WHERE x.reference=b.reference AND x.status='succeeded' AND x.provider_id IS DISTINCT FROM 'manual:'||b.id::text)
    ELSE EXISTS (SELECT 1 FROM vendo_internal.safepay_payments x WHERE x.deal_id=sp.deal_id AND x.status='succeeded' AND x.provider_id IS DISTINCT FROM 'manual:'||b.id::text) END)`;

const toRow = (r: Record<string, unknown>): TransferRow => ({
  id: r.id as string, kind: r.kind as TransferRow['kind'], reference: r.reference as string, customer_id: r.customer_id as string, code: r.code as string,
  amount_kobo: Number(r.amount_kobo), status: r.status as TransferRow['status'], expires_at: r.expires_at as Date, sent_at: (r.sent_at as Date | null) ?? null,
  reject_reason: (r.reject_reason as string | null) ?? null, purpose: r.purpose as TransferRow['purpose'], order_id: (r.order_id as string | null) ?? null,
  deal_ref: (r.deal_ref as string | null) ?? null,
});

export class PostgresBankTransferRepository implements BankTransferRepository {
  constructor(private readonly pool: pg.Pool) {}

  private async tx<T>(run: (client: Client) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try { await client.query('BEGIN'); const result = await run(client); await client.query('COMMIT'); return result; }
    catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  }

  private async admin(client: Client, id: string) {
    if (!(await client.query("SELECT 1 FROM public.profiles WHERE id=$1 AND role='admin' AND status='active' FOR SHARE", [id])).rows[0])
      throw new ApiError(403, 'ADMIN_REQUIRED', 'Administrator access is required.');
  }

  private async audit(client: Client, adminId: string, action: string, targetId: string, reason: string) {
    await client.query('INSERT INTO vendo_internal.admin_actions(actor_id,action,target_id,reason) VALUES($1,$2,$3,$4)', [adminId, action, targetId, reason.padEnd(10, '.').slice(0, 1000)]);
  }

  private async load(client: Client | pg.Pool, id: string, lock = false) {
    const row = (await client.query(`${SELECT} WHERE b.id=$1${lock ? ' FOR UPDATE OF b' : ''}`, [id])).rows[0];
    return row ? toRow(row) : null;
  }

  async open(kind: 'payment'|'safepay', reference: string, customerId: string) {
    return this.tx(async (client) => {
      const table = kind === 'payment' ? 'vendo_internal.payment_intents' : 'vendo_internal.safepay_payments';
      const owner = kind === 'payment' ? 'customer_id' : 'buyer_id';
      const pay = (await client.query<{ status: string; amount_kobo: string }>(`SELECT status,amount_kobo FROM ${table} WHERE reference=$1 AND ${owner}=$2 FOR UPDATE`, [reference, customerId])).rows[0];
      if (!pay) throw new ApiError(404, 'PAYMENT_NOT_FOUND', 'Payment not found.');
      if (pay.status === 'succeeded') throw new ApiError(409, 'ALREADY_PAID', 'This is already paid.');
      // a transfer-only payment has no checkout to wait for
      await client.query(`UPDATE ${table} SET status='pending' WHERE reference=$1 AND status='initializing'`, [reference]);
      const open = (await client.query<{ id: string; status: string; sent_at: Date | null; expires_at: Date }>(
        "SELECT id,status,sent_at,expires_at FROM vendo_internal.bank_transfers WHERE reference=$1 AND status IN ('awaiting','confirming') FOR UPDATE", [reference])).rows[0];
      if (open) {
        // coming back after the time ran out (and nothing sent): same code, fresh time
        if (open.status === 'awaiting' && !open.sent_at && open.expires_at <= new Date())
          await client.query(`UPDATE vendo_internal.bank_transfers SET expires_at=now()+make_interval(mins=>${TRANSFER_WINDOW_MINUTES}) WHERE id=$1`, [open.id]);
        return (await this.load(client, open.id))!;
      }
      for (let attempt = 0; attempt < 8; attempt++) {
        const code = newCode();
        if ((await client.query('SELECT 1 FROM vendo_internal.bank_transfers WHERE code=$1', [code])).rows[0]) continue;
        const id = (await client.query<{ id: string }>(`INSERT INTO vendo_internal.bank_transfers(kind,reference,customer_id,code,amount_kobo,expires_at)
          VALUES($1,$2,$3,$4,$5,now()+make_interval(mins=>${TRANSFER_WINDOW_MINUTES})) RETURNING id`, [kind, reference, customerId, code, Number(pay.amount_kobo)])).rows[0]!.id;
        return (await this.load(client, id))!;
      }
      throw new ApiError(503, 'TRY_AGAIN', 'Please try again.');
    });
  }

  async get(id: string, customerId: string) {
    const row = await this.load(this.pool, id);
    return row && row.customer_id === customerId ? row : null;
  }

  async markSent(id: string, customerId: string, senderName: string | null) {
    return this.tx(async (client) => {
      const row = await this.load(client, id, true);
      if (!row || row.customer_id !== customerId) throw new ApiError(404, 'TRANSFER_NOT_FOUND', 'Transfer not found.');
      if (row.status === 'rejected') throw new ApiError(409, 'TRANSFER_REJECTED', 'This transfer was closed. Start a new one.');
      if (row.status === 'awaiting') await client.query('UPDATE vendo_internal.bank_transfers SET sent_at=COALESCE(sent_at,now()), sender_name=COALESCE($2,sender_name) WHERE id=$1', [id, senderName]);
      return (await this.load(client, id))!;
    });
  }

  async queue(queue: Queue, limit: number): Promise<AdminTransfer[]> {
    const where: Record<Queue, string> = {
      waiting: "b.status IN ('awaiting','confirming') AND (b.sent_at IS NOT NULL OR b.expires_at>now())",
      expired: "b.status='awaiting' AND b.sent_at IS NULL AND b.expires_at<=now()",
      confirmed: "b.status='confirmed'",
      rejected: "b.status='rejected'",
      all: 'true',
    };
    const order: Record<Queue, string> = {
      waiting: 'b.sent_at IS NULL, b.sent_at, b.created_at', expired: 'b.created_at DESC', confirmed: 'b.decided_at DESC', rejected: 'b.decided_at DESC', all: 'b.created_at DESC',
    };
    const { rows } = await this.pool.query(`SELECT q.*, c.name AS customer_name, c.phone AS customer_phone, a.name AS decided_by_name FROM (
        SELECT b.*, CASE WHEN b.kind='safepay' THEN 'safepay' ELSE p.purpose END AS purpose, p.order_id, d.ref AS deal_ref, d.title AS deal_title,
          o.code AS order_code, o.type AS order_type, ${PAID_ELSEWHERE} AS paid_elsewhere
        FROM vendo_internal.bank_transfers b
        LEFT JOIN vendo_internal.payment_intents p ON b.kind='payment' AND p.reference=b.reference
        LEFT JOIN public.orders o ON o.id=p.order_id
        LEFT JOIN vendo_internal.safepay_payments sp ON b.kind='safepay' AND sp.reference=b.reference
        LEFT JOIN vendo_internal.safepay_deals d ON d.id=sp.deal_id
        WHERE ${where[queue]} ORDER BY ${order[queue]} LIMIT $1) q
      JOIN public.profiles c ON c.id=q.customer_id LEFT JOIN public.profiles a ON a.id=q.decided_by`, [limit]);
    const iso = (d: unknown) => (d ? (d as Date).toISOString() : null);
    return rows.map((r) => ({
      id: r.id, code: r.code, status: r.status, expired: r.status === 'awaiting' && !r.sent_at && (r.expires_at as Date) <= new Date(),
      amount_kobo: Number(r.amount_kobo), purpose: r.purpose, reference: r.reference, order_id: r.order_id ?? null, deal_ref: r.deal_ref ?? null,
      item: r.purpose === 'safepay' ? r.deal_title : r.purpose === 'order' ? `${r.order_type === 'food' ? 'Food order' : 'Delivery'}${r.order_code ? ` ${r.order_code}` : ''}` : 'Wallet top-up',
      customer: { id: r.customer_id, name: r.customer_name ?? null, phone: r.customer_phone ?? null }, sender_name: r.sender_name ?? null,
      created_at: iso(r.created_at)!, expires_at: iso(r.expires_at)!, sent_at: iso(r.sent_at), bank_reference: r.bank_reference ?? null,
      decided_by: r.decided_by_name ?? null, decided_at: iso(r.decided_at), reject_reason: r.reject_reason ?? null, paid_elsewhere: Boolean(r.paid_elsewhere),
    }));
  }

  async beginConfirm(adminId: string, id: string, amountKobo: number, bankReference: string) {
    return this.tx(async (client) => {
      await this.admin(client, adminId);
      const row = await this.load(client, id, true);
      if (!row) throw new ApiError(404, 'TRANSFER_NOT_FOUND', 'Transfer not found.');
      if (row.status === 'confirmed') throw new ApiError(409, 'ALREADY_CONFIRMED', 'This transfer is already confirmed.');
      if (amountKobo !== row.amount_kobo)
        throw new ApiError(409, 'AMOUNT_MISMATCH', `The customer had to send ${naira(row.amount_kobo)}, not ${naira(amountKobo)}. Don’t confirm it: contact the customer, and send a wrong amount back.`);
      const used = (await client.query<{ code: string }>('SELECT code FROM vendo_internal.bank_transfers WHERE bank_reference=$1 AND id<>$2', [bankReference, id])).rows[0];
      if (used) throw new ApiError(409, 'BANK_REFERENCE_USED', `That bank reference was already used to confirm transfer ${used.code}. One bank transfer can only pay for one thing.`);
      const elsewhere = (await client.query<{ paid: boolean }>(`SELECT ${PAID_ELSEWHERE} AS paid FROM vendo_internal.bank_transfers b
        LEFT JOIN vendo_internal.safepay_payments sp ON b.kind='safepay' AND sp.reference=b.reference WHERE b.id=$1`, [id])).rows[0]!;
      if (elsewhere.paid) throw new ApiError(409, 'PAID_ELSEWHERE', 'This was already paid another way. Don’t confirm it: send this transfer back to the customer.');
      if (row.status === 'rejected' && (await client.query("SELECT 1 FROM vendo_internal.bank_transfers WHERE reference=$1 AND status IN ('awaiting','confirming') AND id<>$2", [row.reference, id])).rows[0])
        throw new ApiError(409, 'NEWER_TRANSFER', 'The customer started a newer transfer for this payment. Confirm that one instead.');
      await client.query("UPDATE vendo_internal.bank_transfers SET status='confirming', bank_reference=$2, decided_by=$3, decided_at=now(), reject_reason=NULL WHERE id=$1", [id, bankReference, adminId]);
      return row;
    });
  }

  async finishConfirm(adminId: string, id: string) {
    return this.tx(async (client) => {
      const row = (await this.load(client, id, true))!;
      await client.query("UPDATE vendo_internal.bank_transfers SET status='confirmed' WHERE id=$1 AND status='confirming'", [id]);
      let outcome = 'Paid.';
      if (row.purpose === 'top_up') outcome = 'The customer’s wallet was credited.';
      if (row.order_id) {
        const order = (await client.query<{ status: string }>('SELECT status FROM public.orders WHERE id=$1', [row.order_id])).rows[0];
        outcome = order?.status === 'cancelled'
          ? 'The order had already closed, so it was cancelled. Send the money back to the customer, then mark the refund as sent on the Refunds page.'
          : 'The order was paid and sent on.';
      }
      if (row.kind === 'safepay') {
        const deal = (await client.query<{ status: string }>('SELECT d.status FROM vendo_internal.safepay_deals d JOIN vendo_internal.safepay_payments p ON p.deal_id=d.id WHERE p.reference=$1', [row.reference])).rows[0];
        const review = (await client.query<{ status: string }>('SELECT status FROM vendo_internal.safepay_payments WHERE reference=$1', [row.reference])).rows[0];
        outcome = review?.status === 'review' ? 'The deal was already paid, so this payment is marked for review. Send the money back to the buyer.'
          : deal?.status === 'refund_pending' ? 'The deal had been cancelled, so a refund was set up. After a second admin approves it, send the money back and mark it as sent.'
          : 'The deal is paid. The seller was told to get the item ready.';
      }
      await this.audit(client, adminId, 'bank_transfer_confirmed', id, `Transfer ${row.code} of ${naira(row.amount_kobo)} confirmed. ${outcome}`);
      return outcome;
    });
  }

  async undoConfirm(id: string) {
    await this.pool.query("UPDATE vendo_internal.bank_transfers SET status='awaiting', bank_reference=NULL, decided_by=NULL, decided_at=NULL WHERE id=$1 AND status='confirming'", [id]);
  }

  async reject(adminId: string, id: string, reason: string) {
    await this.tx(async (client) => {
      await this.admin(client, adminId);
      const row = await this.load(client, id, true);
      if (!row) throw new ApiError(404, 'TRANSFER_NOT_FOUND', 'Transfer not found.');
      if (row.status !== 'awaiting') throw new ApiError(409, 'TRANSFER_STATE_CHANGED', row.status === 'rejected' ? 'This transfer is already rejected.' : 'This transfer is already confirmed or being confirmed.');
      await client.query("UPDATE vendo_internal.bank_transfers SET status='rejected', reject_reason=$2, decided_by=$3, decided_at=now() WHERE id=$1", [id, reason, adminId]);
      await this.audit(client, adminId, 'bank_transfer_rejected', id, `Transfer ${row.code} of ${naira(row.amount_kobo)} rejected: ${reason}`);
      await client.query('SELECT vendo_internal.notify($1,$2,$3,$4,$5,$6)', [row.customer_id, `bank-transfer-rejected:${id}`, 'payment', 'We couldn’t find your transfer',
        `We couldn’t confirm your bank transfer (code ${row.code}): ${reason} If you sent the money, contact Vendo support with your receipt.`, row.order_id]);
    });
  }

  async orderRefundSent(adminId: string, refundId: string, bankReference: string) {
    return this.tx(async (client) => {
      await this.admin(client, adminId);
      const refund = (await client.query<{ order_id: string; status: string; amount_kobo: string }>('SELECT order_id,status,amount_kobo FROM vendo_internal.order_refunds WHERE id=$1 FOR UPDATE', [refundId])).rows[0];
      if (!refund) throw new ApiError(404, 'REFUND_NOT_FOUND', 'Refund not found.');
      const order = (await client.query<{ status: string; payment_status: string; code: string | null }>('SELECT status,payment_status,code FROM public.orders WHERE id=$1 FOR UPDATE', [refund.order_id])).rows[0]!;
      const paid = (await client.query<{ provider_id: string }>("SELECT provider_id FROM vendo_internal.payment_intents WHERE order_id=$1 AND status='succeeded'", [refund.order_id])).rows[0];
      if (!paid?.provider_id.startsWith('manual:')) throw new ApiError(409, 'NOT_A_TRANSFER_PAYMENT', 'This order wasn’t paid by bank transfer. Refund it through the payment provider instead.');
      if (refund.status === 'processed') return { status: 'processed' as const };
      if (order.status !== 'cancelled' || order.payment_status !== 'paid') throw new ApiError(409, 'REFUND_MISMATCH', 'This order isn’t a cancelled, paid order.');
      if ((await client.query('SELECT 1 FROM vendo_internal.order_refunds WHERE provider_refund_id=$1', [`manual:${bankReference}`])).rows[0])
        throw new ApiError(409, 'BANK_REFERENCE_USED', 'That bank reference was already used for another refund.');
      await client.query("UPDATE vendo_internal.order_refunds SET status='processed', processed_at=now(), provider_refund_id=$2 WHERE id=$1", [refundId, `manual:${bankReference}`]);
      await client.query("UPDATE public.orders SET refund_status='refunded' WHERE id=$1", [refund.order_id]);
      await this.audit(client, adminId, 'refund_sent_by_transfer', refundId, `Refund of ${naira(Number(refund.amount_kobo))} for order ${order.code ?? refund.order_id} sent by bank transfer (${bankReference}).`);
      return { status: 'processed' as const };
    });
  }

  async checkSafePayRefund(adminId: string, instructionId: string, bankReference: string) {
    await this.tx(async (client) => {
      await this.admin(client, adminId);
      const ins = (await client.query<{ deal_id: string; kind: string; status: string; amount_kobo: string; ref: string }>(`SELECT i.deal_id,i.kind,i.status,i.amount_kobo,d.ref FROM vendo_internal.safepay_instructions i
        JOIN vendo_internal.safepay_deals d ON d.id=i.deal_id WHERE i.id=$1 FOR UPDATE OF i`, [instructionId])).rows[0];
      if (!ins) throw new ApiError(404, 'INSTRUCTION_NOT_FOUND', 'Instruction not found.');
      if (ins.kind !== 'refund') throw new ApiError(409, 'NOT_A_REFUND', 'Only refunds are sent back by hand.');
      if (!(await client.query("SELECT 1 FROM vendo_internal.safepay_payments WHERE deal_id=$1 AND status='succeeded' AND provider_id LIKE 'manual:%'", [ins.deal_id])).rows[0])
        throw new ApiError(409, 'NOT_A_TRANSFER_PAYMENT', 'This deal wasn’t paid by bank transfer, so its refund goes through the payment provider.');
      if (ins.status !== 'approved') throw new ApiError(409, 'INSTRUCTION_NOT_APPROVED', ins.status === 'awaiting_approval' ? 'A second admin has to approve this refund first.' : 'This refund isn’t waiting to be sent.');
      if ((await client.query('SELECT 1 FROM vendo_internal.safepay_instructions WHERE provider_ref=$1', [`manual:${bankReference}`])).rows[0])
        throw new ApiError(409, 'BANK_REFERENCE_USED', 'That bank reference was already used for another refund.');
      await this.audit(client, adminId, 'safepay_refund_sent_by_transfer', instructionId, `Vendo Pay refund of ${naira(Number(ins.amount_kobo))} for ${ins.ref} sent by bank transfer (${bankReference}).`);
    });
  }
}

/** SQL: true while an order's payment has a transfer the customer says they've sent, so it doesn't expire under staff. */
export const transferHoldSql = (orderIdSql: string) => `EXISTS (SELECT 1 FROM vendo_internal.payment_intents hp JOIN vendo_internal.bank_transfers hb ON hb.reference=hp.reference
  WHERE hp.order_id=${orderIdSql} AND hb.status IN ('awaiting','confirming') AND hb.sent_at>now()-interval '${SENT_HOLD_HOURS} hours')`;
