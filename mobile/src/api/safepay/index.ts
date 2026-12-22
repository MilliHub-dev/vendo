/** Vendo Pay data hooks. The screens only use these. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { Place } from '@/api/types';
import type { CapturedPhoto } from '@/lib/photo';

import { httpSafePay } from './http';
import type { CreateDealRequest, CustomerPhotoKind, Deal, DisputeReason, PayChannel, SafePayApi } from './types';

export const safepay: SafePayApi = httpSafePay;

const keys = {
  deals: ['safepay', 'deals'] as const,
  deal: (ref: string) => ['safepay', 'deal', ref] as const,
  invite: (code: string) => ['safepay', 'invite', code] as const,
};

/** The fee and limits for new deals, set by Vendo; the server charges exactly these. */
export const useSafePaySettings = () => useQuery({ queryKey: ['safepay', 'settings'], queryFn: () => safepay.getSettings(), staleTime: 10 * 60_000 });
/** Where the seller is paid; needed before an item can go out. */
export const useBanks = () => useQuery({ queryKey: ['banks'], queryFn: () => safepay.listBanks(), staleTime: Infinity });
export const usePayoutBank = () => useQuery({ queryKey: ['safepay', 'payout-bank'], queryFn: () => safepay.getPayoutBank() });
export function useSavePayoutBank() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (v: { bankCode: string; accountNumber: string }) => safepay.savePayoutBank(v.bankCode, v.accountNumber), onSuccess: (bank) => qc.setQueryData(['safepay', 'payout-bank'], bank) });
}

export const useDeals = () => useQuery({ queryKey: keys.deals, queryFn: () => safepay.listDeals() });
/** while the deal waits on the payment provider, check again every few seconds */
const waiting: Deal['status'][] = ['payment_processing', 'release_pending', 'refund_pending'];
// a rider can be found or assigned, collect and deliver at any moment, so these refresh while the screen is open
const moving: Deal['status'][] = ['ready_for_collection', 'in_transit'];
export const useDeal = (ref: string) =>
  useQuery({
    queryKey: keys.deal(ref),
    queryFn: () => safepay.getDeal(ref),
    enabled: !!ref,
    refetchInterval: (q) => (!q.state.data ? false : waiting.includes(q.state.data.status) ? 4000 : moving.includes(q.state.data.status) ? 15_000 : false),
  });
/** Delivery price for two places; refetched when either changes. */
export const useDeliveryQuote = (pickup: Place | null, dropoff: Place | null) =>
  useQuery({
    queryKey: ['safepay', 'delivery-quote', pickup?.lat, pickup?.lng, dropoff?.lat, dropoff?.lng],
    queryFn: () => safepay.quoteDelivery(pickup!, dropoff!),
    enabled: !!pickup && !!dropoff,
    retry: false,
    staleTime: 5 * 60_000,
  });
export const useInvite = (code: string) => useQuery({ queryKey: keys.invite(code), queryFn: () => safepay.previewInvite(code), enabled: !!code, retry: false });

function useDealMutation<V>(fn: (v: V) => Promise<Deal>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (deal) => {
      qc.setQueryData(keys.deal(deal.ref), deal);
      void qc.invalidateQueries({ queryKey: keys.deals });
    },
  });
}

export const useCreateDeal = () => useDealMutation((input: CreateDealRequest) => safepay.createDeal(input));
export const useAcceptInvite = () => useDealMutation(({ code, hash }: { code: string; hash: string }) => safepay.acceptInvite(code, hash));
export const usePayDeal = () => useDealMutation(({ ref, channel }: { ref: string; channel: PayChannel }) => safepay.pay(ref, channel));
export const useSellerAcknowledge = () => useDealMutation((ref: string) => safepay.sellerAcknowledge(ref));
export const useAddPhoto = () => useDealMutation(({ ref, kind, photo }: { ref: string; kind: CustomerPhotoKind; photo: CapturedPhoto }) => safepay.addPhoto(ref, kind, photo));
export const useMarkReady = () => useDealMutation((ref: string) => safepay.markReady(ref));
/** fetched when opened, never cached: the link expires after a minute */
export const usePhotoUrl = (ref: string, evidenceId: string | null) =>
  useQuery({ queryKey: ['safepay', 'photo', ref, evidenceId], queryFn: () => safepay.photoUrl(ref, evidenceId!), enabled: !!evidenceId, gcTime: 0, staleTime: 0, retry: false });
export const useMarkSent = () => useDealMutation(({ ref, courier, tracking }: { ref: string; courier: string; tracking: string }) => safepay.markSent(ref, courier, tracking));
export const useConfirmReceived = () => useDealMutation((ref: string) => safepay.confirmReceived(ref));
export const useAcceptDelivery = () => useDealMutation((ref: string) => safepay.acceptDelivery(ref));
export const useOpenDispute = () => useDealMutation(({ ref, reason, details }: { ref: string; reason: DisputeReason; details: string }) => safepay.openDispute(ref, reason, details));
export function useNewInvite() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (ref: string) => safepay.newInvite(ref), onSuccess: (_r, ref) => void qc.invalidateQueries({ queryKey: keys.deal(ref) }) });
}
export const useCancelDeal = () => useDealMutation((ref: string) => safepay.cancel(ref));

export type * from './types';
