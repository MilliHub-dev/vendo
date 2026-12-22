/**
 * Vendo Pay (SafePay in the engineering spec): a buyer pays into a hold, the seller packs the item,
 * a Vendo rider delivers it, and the money is released to the seller only after the buyer accepts
 * or the inspection window ends. Money is always integer kobo.
 */
import type { Place } from '@/api/types';
import type { CapturedPhoto } from '@/lib/photo';
import type { Kobo } from '@/lib/money';

/** Mirrors the server state machine in the spec (section 6.1). Clients never set these; the server does. */
export type DealStatus =
  | 'awaiting_counterparty'
  | 'awaiting_payment'
  | 'payment_processing'
  | 'funded'
  | 'preparing'
  | 'ready_for_collection'
  | 'in_transit'
  | 'delivered_inspection'
  | 'release_pending'
  | 'settled'
  | 'disputed'
  | 'refund_pending'
  | 'refunded'
  | 'cancelled'
  | 'expired';

export type DealRole = 'buyer' | 'seller';
export type FeePayer = 'buyer' | 'seller' | 'split';
export type DealCategory = 'electronics' | 'fashion' | 'home' | 'beauty' | 'documents' | 'other';
export type PayChannel = 'card' | 'transfer' | 'ussd';

export type Party = { name: string; phone: string };

/** Result of the photo check. The checker never moves money; a flag or fail goes to a person. */
export type CheckResult = 'pending' | 'pass' | 'flag' | 'fail';

export type EvidenceKind = 'seller_item_photo' | 'rider_coded_photo' | 'delivery_photo' | 'buyer_unboxing' | 'other';
/** photos a customer can add: the seller's packed item (camera only) and the buyer's photos of what arrived */
export type CustomerPhotoKind = 'seller_item_photo' | 'buyer_unboxing' | 'other';

export type Evidence = {
  id: string;
  kind: EvidenceKind;
  label: string;
  /** added by the signed-in person */
  mine?: boolean;
  capturedAt: string;
  check: CheckResult;
  /** why the check passed, flagged or failed, in plain words */
  note?: string;
};

/**
 * `vendo`: Vendo delivers, where it's available. Within one city's service area it's priced by road distance (the
 * dispatch rates); between cities from a route price Vendo sets. Delivery has its own payer, like the Vendo Pay fee.
 * `own`: the seller sends it another way (a courier, a park waybill, by hand), with no Vendo delivery fee; the buyer
 * confirms when it arrives.
 */
export type DeliveryMethod = 'vendo' | 'own';
export type DeliveryScope = 'within_state' | 'interstate';
/** `address` is null when it isn't yours: each person sees their own exact address, the other only sees the city. */
export type DeliveryPlace = { city: string; address: string | null; note?: string | null };
export type Delivery = {
  method: DeliveryMethod; scope: DeliveryScope | null;
  /** own delivery, once the seller has sent it */
  courier: { name: string; tracking: string | null } | null;
  feeKobo: Kobo; paidBy: FeePayer; distanceM: number | null; pickup: DeliveryPlace; dropoff: DeliveryPlace };
export type DeliveryQuote = { scope: DeliveryScope; feeKobo: Kobo; distanceM: number | null; pickupCity: string; dropoffCity: string };

export type DealEvent = { at: string; label: string; detail?: string };

export type DisputeReason = 'not_received' | 'not_as_described' | 'damaged' | 'wrong_item' | 'other';

export type Dispute = {
  reason: DisputeReason;
  details: string;
  openedAt: string;
  status: 'opened' | 'under_review' | 'decided';
  decision?: 'release' | 'refund';
};

export type Deal = {
  /** public reference shown to people, e.g. VP-2026-004821 */
  ref: string;
  /** which side of the deal the signed-in person is on */
  role: DealRole;
  item: { title: string; description: string; category: DealCategory };
  priceKobo: Kobo;
  feeKobo: Kobo;
  feePaidBy: FeePayer;
  inspectionHours: number;
  status: DealStatus;
  counterparty: Party;
  /** both sides must accept the same version; a change bumps it and clears acceptances */
  terms: { version: number; hash: string; acceptedByMe: boolean; acceptedByThem: boolean };
  /** the code is only known to the device that created it (the server keeps a hash); expiresAt always */
  invite?: { code?: string; expiresAt: string };
  /** Vendo has paused the deal; payment can't be released until it's lifted */
  onHold?: boolean;
  /** city names */
  pickupArea?: string;
  dropoffArea?: string;
  delivery: Delivery;
  /** the rider job delivering the item (within-state deals). `code` is written on the package by the rider. */
  shipment?: { ref: string; code: string; rider?: { name: string; plate?: string; phone?: string }; deliveryCode?: string };
  evidence: Evidence[];
  inspectionEndsAt?: string;
  dispute?: Dispute;
  payment?: { channel: PayChannel; providerRef?: string; reference?: string; status?: string };
  events: DealEvent[];
  createdAt: string;
};

export type CreateDealRequest = {
  role: DealRole;
  item: Deal['item'];
  priceKobo: Kobo;
  feePaidBy: FeePayer;
  inspectionHours: number;
  counterparty: Party;
  /** exact places from the map; the delivery fee is worked out from them */
  pickup: Place;
  dropoff: Place;
  deliveryPaidBy: FeePayer;
  deliveryMethod: DeliveryMethod;
};

/** What someone sees when they open an invite, before accepting. */
export type InvitePreview = Pick<Deal, 'ref' | 'item' | 'priceKobo' | 'feeKobo' | 'feePaidBy' | 'inspectionHours' | 'terms' | 'pickupArea' | 'dropoffArea' | 'delivery'> & {
  from: { name: string };
  /** the role the person opening the invite will take */
  yourRole: DealRole;
};

export interface SafePayApi {
  listDeals(): Promise<Deal[]>;
  getDeal(ref: string): Promise<Deal>;
  /** delivery price for two places; the server works it out again when the deal is created */
  quoteDelivery(pickup: Place, dropoff: Place): Promise<DeliveryQuote>;
  createDeal(input: CreateDealRequest): Promise<Deal>;
  previewInvite(code: string): Promise<InvitePreview>;
  acceptInvite(code: string, termsHash: string): Promise<Deal>;
  /** replaces the invite code (the old one stops working) and returns the new one */
  newInvite(ref: string): Promise<{ code: string; expiresAt: string }>;
  /** opens the payment page (live) and returns the deal once the page closes; it may still be confirming */
  pay(ref: string, channel: PayChannel): Promise<Deal>;
  sellerAcknowledge(ref: string): Promise<Deal>;
  /** uploads a photo; the server checks it, fingerprints it (SHA-256) and stores the original privately */
  addPhoto(ref: string, kind: CustomerPhotoKind, photo: CapturedPhoto): Promise<Deal>;
  /** a short-lived link to one photo */
  photoUrl(ref: string, evidenceId: string): Promise<string | null>;
  /** seller: packed, sealed and photographed */
  markReady(ref: string): Promise<Deal>;
  /** own delivery, seller: sent with this courier (tracking optional) */
  markSent(ref: string, courier: string, tracking: string): Promise<Deal>;
  /** own delivery, buyer: it arrived; the checking time starts */
  confirmReceived(ref: string): Promise<Deal>;
  acceptDelivery(ref: string): Promise<Deal>;
  openDispute(ref: string, reason: DisputeReason, details: string): Promise<Deal>;
  cancel(ref: string): Promise<Deal>;
  getSettings(): Promise<SafePaySettings>;
  /** banks a payout account can be at: Paystack's list through the server, or the bundled one */
  listBanks(): Promise<{ code: string; name: string }[]>;
  getPayoutBank(): Promise<PayoutBank | null>;
  /** checked with the bank: the account name comes back from it */
  savePayoutBank(bankCode: string, accountNumber: string): Promise<PayoutBank>;
}

/** The fee and limits Vendo sets for new deals. */
export type SafePaySettings = { feeBps: number; feeMinKobo: Kobo; feeMaxKobo: Kobo; minPriceKobo: Kobo; /** null: no largest deal */ maxPriceKobo: Kobo | null; inspectionHours: number[] };
/** Where a seller is paid. Only the last four digits are kept. */
export type PayoutBank = { bankCode: string; lastFour: string; accountName: string };
