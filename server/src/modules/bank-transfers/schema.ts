import { z } from 'zod';

/** Vendo's own account that customers transfer to. Comes from BANK_TRANSFER_* settings; null when switched off. */
export type BankAccount = { bank_name: string; account_number: string; account_name: string };
export const bankAccountSchema = z.object({ bank_name: z.string(), account_number: z.string(), account_name: z.string() });

/** Minutes the customer has to make the transfer and tap "I've sent it". */
export const TRANSFER_WINDOW_MINUTES = 30;
/** An order or deal waits this long for staff after the customer says they've sent the money. */
export const SENT_HOLD_HOURS = 2;

export const transferStatusSchema = z.enum(['awaiting', 'checking', 'confirmed', 'rejected', 'expired']);
export type TransferStatus = z.infer<typeof transferStatusSchema>;

/** What the customer sees. `checking`: they said they've sent it and staff haven't decided yet. */
export const bankTransferSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  status: transferStatusSchema,
  amount_kobo: z.number().int(),
  purpose: z.enum(['order', 'top_up', 'safepay']),
  order_id: z.uuid().nullable(),
  deal_ref: z.string().nullable(),
  expires_at: z.string(),
  sent_at: z.string().nullable(),
  reject_reason: z.string().nullable(),
  account: bankAccountSchema,
});
export type BankTransfer = z.infer<typeof bankTransferSchema>;

/** What staff see in the queue. */
export const adminTransferSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  status: z.enum(['awaiting', 'confirming', 'confirmed', 'rejected']),
  expired: z.boolean(),
  amount_kobo: z.number().int(),
  purpose: z.enum(['order', 'top_up', 'safepay']),
  reference: z.string(),
  order_id: z.uuid().nullable(),
  deal_ref: z.string().nullable(),
  item: z.string().nullable(),
  customer: z.object({ id: z.uuid(), name: z.string().nullable(), phone: z.string().nullable() }),
  sender_name: z.string().nullable(),
  created_at: z.string(),
  expires_at: z.string(),
  sent_at: z.string().nullable(),
  bank_reference: z.string().nullable(),
  decided_by: z.string().nullable(),
  decided_at: z.string().nullable(),
  reject_reason: z.string().nullable(),
  /** the payment was already settled another way (e.g. online): this transfer must be sent back, not confirmed */
  paid_elsewhere: z.boolean(),
});
export type AdminTransfer = z.infer<typeof adminTransferSchema>;
export const queueSchema = z.enum(['waiting', 'expired', 'confirmed', 'rejected', 'all']);
export type Queue = z.infer<typeof queueSchema>;

export type TransferRow = {
  id: string; kind: 'payment'|'safepay'; reference: string; customer_id: string; code: string; amount_kobo: number;
  status: 'awaiting'|'confirming'|'confirmed'|'rejected'; expires_at: Date; sent_at: Date|null; reject_reason: string|null;
  purpose: 'order'|'top_up'|'safepay'; order_id: string|null; deal_ref: string|null;
};

export interface BankTransferRepository {
  /** Opens (or returns the open) transfer for a payment reference. */
  open(kind: 'payment'|'safepay', reference: string, customerId: string): Promise<TransferRow>;
  get(id: string, customerId: string): Promise<TransferRow|null>;
  markSent(id: string, customerId: string, senderName: string|null): Promise<TransferRow>;
  queue(queue: Queue, limit: number): Promise<AdminTransfer[]>;
  /** Locks the transfer for confirmation; checks amount and bank reference. Returns what to settle. */
  beginConfirm(adminId: string, id: string, amountKobo: number, bankReference: string): Promise<TransferRow>;
  /** Marks it confirmed and says what happened to the order, top-up or deal. */
  finishConfirm(adminId: string, id: string): Promise<string>;
  undoConfirm(id: string): Promise<void>;
  reject(adminId: string, id: string, reason: string): Promise<void>;
  /** A cancelled order paid by transfer: staff sent the money back by hand. */
  orderRefundSent(adminId: string, refundId: string, bankReference: string): Promise<{ status: 'processed' }>;
  /** A Vendo Pay refund for a deal paid by transfer: checks it may be marked as sent by hand. */
  checkSafePayRefund(adminId: string, instructionId: string, bankReference: string): Promise<void>;
}
