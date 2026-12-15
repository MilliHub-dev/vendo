/** Vendo Pay data hooks. The screens only use these, so the mock can be swapped for the server later. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { Place } from '@/api/types';
import type { CapturedPhoto } from '@/lib/photo';
import { useEffect } from 'react';

import { httpSafePay } from './http';
import { mockSafePay, SAMPLE_INVITE_CODE, simulateLabel } from './mock';
import type { CreateDealRequest, CustomerPhotoKind, Deal, DisputeReason, PayChannel, SafePayApi } from './types';

/**
 * EXPO_PUBLIC_SAFEPAY=live talks to the Vendo API (the server must have SAFEPAY_ENABLED=true).
 * Anything else runs the in-memory preview on sample deals, which is the default so the store
 * app never shows a half-switched-on Vendo Pay.
 */
export const SAFEPAY_PREVIEW = process.env.EXPO_PUBLIC_SAFEPAY !== 'live';
export const safepay: SafePayApi = SAFEPAY_PREVIEW ? mockSafePay : httpSafePay;
/** Preview helpers: the step someone else takes next, and a sample invite code to try. */
export { SAMPLE_INVITE_CODE, simulateLabel };

const keys = {
  all: ['safepay'] as const,
  deals: ['safepay', 'deals'] as const,
  deal: (ref: string) => ['safepay', 'deal', ref] as const,
  invite: (code: string) => ['safepay', 'invite', code] as const,
};

/** Refetches when a deal changes outside a request (provider confirmed, photo checked, rider update). */
export function useSafePayLive() {
  const qc = useQueryClient();
  useEffect(() => safepay.subscribe(() => void qc.invalidateQueries({ queryKey: keys.all })), [qc]);
}

export const useDeals = () => useQuery({ queryKey: keys.deals, queryFn: () => safepay.listDeals() });
/** while the deal waits on the payment provider, check again every few seconds */
const waiting: Deal['status'][] = ['payment_processing', 'release_pending', 'refund_pending'];
export const useDeal = (ref: string) =>
  useQuery({ queryKey: keys.deal(ref), queryFn: () => safepay.getDeal(ref), enabled: !!ref, refetchInterval: (q) => (q.state.data && waiting.includes(q.state.data.status) ? 4000 : false) });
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
export const useAcceptDelivery = () => useDealMutation((ref: string) => safepay.acceptDelivery(ref));
export const useOpenDispute = () => useDealMutation(({ ref, reason, details }: { ref: string; reason: DisputeReason; details: string }) => safepay.openDispute(ref, reason, details));
export function useNewInvite() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (ref: string) => safepay.newInvite(ref), onSuccess: (_r, ref) => void qc.invalidateQueries({ queryKey: keys.deal(ref) }) });
}
export const useCancelDeal = () => useDealMutation((ref: string) => safepay.cancel(ref));
export const useSimulateNext = () => useDealMutation((ref: string) => safepay.simulateNext(ref));

export type * from './types';
