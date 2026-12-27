/**
 * Pay by bank transfer to Vendo's own account. The customer sends the money with a code in the narration and taps
 * "I've sent it"; Vendo staff confirm it once they see it in the bank. Nothing is paid by the customer's word.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useIsSignedIn } from '@/store/session';
import { request } from '@/api/http/request';

export type BankAccount = { bankName: string; accountNumber: string; accountName: string };
export type TransferStatus = 'awaiting' | 'checking' | 'confirmed' | 'rejected' | 'expired';
export type BankTransfer = {
  id: string;
  code: string;
  status: TransferStatus;
  amountKobo: number;
  purpose: 'order' | 'top_up' | 'safepay';
  orderId: string | null;
  dealRef: string | null;
  expiresAt: string;
  sentAt: string | null;
  rejectReason: string | null;
  account: BankAccount;
};
/** What the transfer is for. A top-up's key makes retries return the same transfer. */
export type TransferFor = { orderId: string } | { topUpKobo: number; key: string } | { dealRef: string; key: string };

type SAccount = { bank_name: string; account_number: string; account_name: string };
type STransfer = {
  id: string; code: string; status: TransferStatus; amount_kobo: number; purpose: BankTransfer['purpose']; order_id: string | null; deal_ref: string | null;
  expires_at: string; sent_at: string | null; reject_reason: string | null; account: SAccount;
};
const toAccount = (a: SAccount): BankAccount => ({ bankName: a.bank_name, accountNumber: a.account_number, accountName: a.account_name });
const toTransfer = (t: STransfer): BankTransfer => ({
  id: t.id, code: t.code, status: t.status, amountKobo: t.amount_kobo, purpose: t.purpose, orderId: t.order_id, dealRef: t.deal_ref,
  expiresAt: t.expires_at, sentAt: t.sent_at, rejectReason: t.reject_reason, account: toAccount(t.account),
});

export const bankTransfers = {
  /** null when paying by transfer is switched off */
  async account(): Promise<BankAccount | null> {
    const r = await request<{ enabled: boolean; account: SAccount | null }>('GET', '/v1/bank-transfers/account').catch(() => null);
    return r?.enabled && r.account ? toAccount(r.account) : null;
  },
  async open(target: TransferFor): Promise<BankTransfer> {
    if ('orderId' in target) return toTransfer(await request<STransfer>('POST', '/v1/payments/bank-transfers', { body: { order_id: target.orderId }, idempotent: `bank-${target.orderId}` }));
    if ('topUpKobo' in target) return toTransfer(await request<STransfer>('POST', '/v1/payments/bank-transfers', { body: { amount_kobo: target.topUpKobo }, idempotent: target.key }));
    return toTransfer(await request<STransfer>('POST', `/v1/safepay/deals/${target.dealRef}/bank-transfer`, { idempotent: target.key }));
  },
  async get(id: string) { return toTransfer(await request<STransfer>('GET', `/v1/bank-transfers/${id}`)); },
  async sent(id: string, senderName?: string) {
    return toTransfer(await request<STransfer>('POST', `/v1/bank-transfers/${id}/sent`, { body: senderName ? { sender_name: senderName } : {} }));
  },
};

/** Vendo's account, or null if paying by transfer is off. Screens hide the option when it's null. */
export const useBankAccount = () => useQuery({ queryKey: ['bank-transfer', 'account'], queryFn: () => bankTransfers.account(), staleTime: 10 * 60_000, enabled: useIsSignedIn() });

export const useOpenTransfer = () => {
  const client = useQueryClient();
  return useMutation({ mutationFn: (target: TransferFor) => bankTransfers.open(target), onSuccess: (t) => client.setQueryData(['bank-transfer', t.id], t) });
};

/** Checked every 10 seconds while staff haven't decided. */
export const useTransfer = (id: string | null) =>
  useQuery({
    queryKey: ['bank-transfer', id],
    queryFn: () => bankTransfers.get(id!),
    enabled: Boolean(id),
    refetchInterval: (q) => (q.state.data && ['confirmed', 'rejected'].includes(q.state.data.status) ? false : 10_000),
  });

export const useMarkSent = () => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; senderName?: string }) => bankTransfers.sent(v.id, v.senderName),
    onSuccess: (t) => client.setQueryData(['bank-transfer', t.id], t),
  });
};
