import { ApiError } from '../../lib/errors.js';
import { channels, type PaymentRepository } from '../payments/schema.js';
import type { SafePayRepository } from '../safepay/schema.js';
import { bankTransferSchema, type BankAccount, type BankTransferRepository, type Queue, type TransferRow } from './schema.js';

/**
 * Pay by bank transfer to Vendo's own account. The customer transfers with a short code in the narration and taps
 * "I've sent it"; staff check the bank app and confirm. Confirming settles the payment through the same path as an
 * online payment the server verified, so orders, wallets and deals move exactly as they would after a card payment.
 */
export class BankTransferService {
  constructor(
    private readonly repository: BankTransferRepository,
    private readonly payments: PaymentRepository,
    private readonly safepay: SafePayRepository | undefined,
    private readonly bank: BankAccount | null,
  ) {}

  account() { return this.bank ? { enabled: true, account: this.bank } : { enabled: false, account: null }; }

  private need() {
    if (!this.bank) throw new ApiError(503, 'BANK_TRANSFER_NOT_AVAILABLE', 'Paying by bank transfer isn’t available right now.');
    return this.bank;
  }

  private view(row: TransferRow) {
    const bank = this.need();
    const status = row.status === 'confirmed' || row.status === 'rejected' ? row.status
      : row.status === 'confirming' || row.sent_at ? 'checking'
      : row.expires_at <= new Date() ? 'expired' : 'awaiting';
    return bankTransferSchema.parse({ id: row.id, code: row.code, status, amount_kobo: row.amount_kobo, purpose: row.purpose, order_id: row.order_id, deal_ref: row.deal_ref,
      expires_at: row.expires_at.toISOString(), sent_at: row.sent_at?.toISOString() ?? null, reject_reason: row.reject_reason, account: bank });
  }

  /** An order (its own payment) or a wallet top-up. */
  async forPayment(userId: string, key: string, input: { order_id: string } | { amount_kobo: number }) {
    this.need();
    const prepared = await this.payments.prepare(userId, key, 'order_id' in input ? input : { amount_kobo: input.amount_kobo, method: 'transfer' });
    return this.view(await this.repository.open('payment', prepared.intent.reference, userId));
  }

  async forDeal(userId: string, ref: string, key: string) {
    this.need();
    if (!this.safepay) throw new ApiError(503, 'SAFEPAY_NOT_AVAILABLE', 'Vendo Pay isn’t available yet.');
    const prepared = await this.safepay.preparePayment(userId, ref, key, 'transfer');
    return this.view(await this.repository.open('safepay', prepared.intent.reference, userId));
  }

  async get(userId: string, id: string) {
    const row = await this.repository.get(id, userId);
    if (!row) throw new ApiError(404, 'TRANSFER_NOT_FOUND', 'Transfer not found.');
    return this.view(row);
  }

  async sent(userId: string, id: string, senderName: string | null) { return this.view(await this.repository.markSent(id, userId, senderName)); }

  queue(queue: Queue, limit: number) { return this.repository.queue(queue, limit); }

  async confirm(adminId: string, id: string, amountKobo: number, bankReference: string) {
    const row = await this.repository.beginConfirm(adminId, id, amountKobo, bankReference);
    const providerId = `manual:${row.id}`;
    try {
      let settled: boolean;
      if (row.kind === 'payment') {
        const intent = await this.payments.find(row.reference);
        if (!intent) throw new ApiError(404, 'PAYMENT_NOT_FOUND', 'Payment not found.');
        const result = await this.payments.apply(row.reference, {
          id: providerId, reference: intent.reference, status: 'success', amount: row.amount_kobo, currency: 'NGN', domain: 'live', channel: channels[intent.method],
          customer: { email: intent.email }, metadata: { payment_id: intent.id, customer_id: intent.customer_id, order_id: intent.order_id, purpose: intent.purpose },
        });
        settled = result.status === 'succeeded';
      } else {
        if (!this.safepay) throw new ApiError(503, 'SAFEPAY_NOT_AVAILABLE', 'Vendo Pay isn’t available yet.');
        const intent = await this.safepay.findPayment(row.reference);
        if (!intent) throw new ApiError(404, 'PAYMENT_NOT_FOUND', 'Payment not found.');
        const result = await this.safepay.applyCharge(row.reference, { id: providerId, reference: intent.reference, status: 'success', amount: row.amount_kobo, currency: 'NGN',
          metadata: { payment_id: intent.id, customer_id: intent.buyer_id, purpose: 'safepay' } });
        // 'review': the money arrived for a deal that was paid meanwhile; it's recorded and has to go back
        settled = result.status === 'succeeded' || result.status === 'review';
      }
      if (!settled) throw new ApiError(409, 'NOT_SETTLED', 'The payment couldn’t be marked as paid. Nothing was confirmed; check the order or deal.');
    } catch (error) {
      await this.repository.undoConfirm(row.id);
      throw error;
    }
    return { status: 'confirmed' as const, outcome: await this.repository.finishConfirm(adminId, row.id) };
  }

  reject(adminId: string, id: string, reason: string) { return this.repository.reject(adminId, id, reason); }

  orderRefundSent(adminId: string, refundId: string, bankReference: string) { return this.repository.orderRefundSent(adminId, refundId, bankReference); }

  async safepayRefundSent(adminId: string, instructionId: string, bankReference: string) {
    if (!this.safepay) throw new ApiError(503, 'SAFEPAY_NOT_AVAILABLE', 'Vendo Pay isn’t available yet.');
    await this.repository.checkSafePayRefund(adminId, instructionId, bankReference);
    await this.safepay.instructionSent(instructionId, { provider_ref: `manual:${bankReference}`, status: 'confirmed' });
    return { status: 'confirmed' as const };
  }
}
