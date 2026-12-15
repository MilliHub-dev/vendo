-- Vendo Pay (SafePay in the engineering spec): held payments between a buyer and a seller.
-- Server-only tables. Status changes go through the state machine in src/modules/safepay and
-- every change writes a safepay_events row in the same transaction. Money is integer kobo.

CREATE TABLE vendo_internal.safepay_deals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref text NOT NULL UNIQUE CHECK (ref ~ '^VP-[0-9]{4}-[0-9A-Z]{8}$'),
  created_by uuid NOT NULL REFERENCES public.profiles(id),
  buyer_id uuid REFERENCES public.profiles(id),
  seller_id uuid REFERENCES public.profiles(id),
  -- who the creator invited, as they typed it; replaced by the real profile once accepted
  counterparty_name text NOT NULL CHECK (char_length(counterparty_name) BETWEEN 2 AND 60),
  counterparty_phone text NOT NULL CHECK (counterparty_phone ~ '^\+234[789][0-9]{9}$'),
  title text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 80),
  description text NOT NULL CHECK (char_length(description) BETWEEN 10 AND 500),
  category text NOT NULL CHECK (category IN ('electronics','fashion','home','beauty','documents','other')),
  price_kobo bigint NOT NULL CHECK (price_kobo BETWEEN 100000 AND 50000000),
  fee_kobo bigint NOT NULL CHECK (fee_kobo BETWEEN 0 AND price_kobo),
  fee_paid_by text NOT NULL CHECK (fee_paid_by IN ('buyer','seller','split')),
  inspection_hours int NOT NULL CHECK (inspection_hours IN (24,48,72)),
  -- the city names are what the other person sees; exact places go to the rider and the person they belong to
  pickup_area text NOT NULL CHECK (char_length(pickup_area) BETWEEN 2 AND 80),
  dropoff_area text NOT NULL CHECK (char_length(dropoff_area) BETWEEN 2 AND 80),
  pickup jsonb NOT NULL CHECK (jsonb_typeof(pickup) = 'object' AND pickup ? 'lat' AND pickup ? 'lng' AND pickup ? 'address'),
  dropoff jsonb NOT NULL CHECK (jsonb_typeof(dropoff) = 'object' AND dropoff ? 'lat' AND dropoff ? 'lng' AND dropoff ? 'address'),
  pickup_city_id uuid NOT NULL REFERENCES public.cities(id),
  dropoff_city_id uuid NOT NULL REFERENCES public.cities(id),
  -- within_state: both points inside one city's service area, priced by road distance with that city's dispatch rates.
  -- interstate: different cities, priced from safepay_interstate_rates.
  delivery_scope text NOT NULL CHECK (delivery_scope IN ('within_state','interstate')),
  distance_m int CHECK (distance_m IS NULL OR distance_m >= 0),
  delivery_fee_kobo bigint NOT NULL CHECK (delivery_fee_kobo BETWEEN 0 AND 10000000),
  delivery_paid_by text NOT NULL CHECK (delivery_paid_by IN ('buyer','seller','split')),
  status text NOT NULL CHECK (status IN ('awaiting_counterparty','awaiting_payment','payment_processing','funded','preparing',
    'ready_for_collection','in_transit','delivered_inspection','release_pending','settled','disputed','refund_pending','refunded','cancelled','expired')),
  terms_version int NOT NULL DEFAULT 1 CHECK (terms_version >= 1),
  inspection_ends_at timestamptz,
  -- an operational or compliance hold blocks release without touching the money
  hold_reason text CHECK (hold_reason IS NULL OR char_length(hold_reason) BETWEEN 3 AND 500),
  -- set when the seller marks a within-state deal ready; the rider writes it on the package for the coded photo
  shipment_code text UNIQUE CHECK (shipment_code IS NULL OR shipment_code ~ '^[0-9A-HJ-NP-Z]{6}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (buyer_id IS NULL OR seller_id IS NULL OR buyer_id <> seller_id),
  CHECK ((delivery_scope = 'within_state') = (pickup_city_id = dropoff_city_id)),
  CHECK (delivery_scope = 'interstate' OR distance_m IS NOT NULL),
  CHECK (created_by = buyer_id OR created_by = seller_id),
  CHECK (status IN ('awaiting_counterparty','cancelled','expired') OR (buyer_id IS NOT NULL AND seller_id IS NOT NULL))
);
CREATE INDEX safepay_deals_buyer_idx ON vendo_internal.safepay_deals(buyer_id, created_at DESC);
CREATE INDEX safepay_deals_seller_idx ON vendo_internal.safepay_deals(seller_id, created_at DESC);
CREATE INDEX safepay_deals_due_idx ON vendo_internal.safepay_deals(status, inspection_ends_at);

-- Each version of the agreement, and its SHA-256 fingerprint. Both people must accept the same hash.
CREATE TABLE vendo_internal.safepay_terms (
  deal_id uuid NOT NULL REFERENCES vendo_internal.safepay_deals(id),
  version int NOT NULL CHECK (version >= 1),
  body jsonb NOT NULL,
  hash text NOT NULL CHECK (hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (deal_id, version)
);
CREATE TABLE vendo_internal.safepay_acceptances (
  deal_id uuid NOT NULL,
  version int NOT NULL,
  user_id uuid NOT NULL REFERENCES public.profiles(id),
  hash text NOT NULL,
  ip text,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (deal_id, version, user_id),
  FOREIGN KEY (deal_id, version) REFERENCES vendo_internal.safepay_terms(deal_id, version)
);

-- Only a hash of the invite code is stored. One live invite per deal.
CREATE TABLE vendo_internal.safepay_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deal_id uuid NOT NULL REFERENCES vendo_internal.safepay_deals(id),
  code_hash text NOT NULL UNIQUE CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  accepted_at timestamptz,
  accepted_by uuid REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX safepay_invites_live_idx ON vendo_internal.safepay_invites(deal_id) WHERE revoked_at IS NULL AND accepted_at IS NULL;

-- Audit trail of every status change: who, from where, from what, to what, why.
CREATE TABLE vendo_internal.safepay_events (
  id bigserial PRIMARY KEY,
  deal_id uuid NOT NULL REFERENCES vendo_internal.safepay_deals(id),
  from_status text,
  to_status text NOT NULL,
  actor_id uuid REFERENCES public.profiles(id),
  source text NOT NULL CHECK (source IN ('customer','admin','provider','system','rider')),
  reason text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX safepay_events_deal_idx ON vendo_internal.safepay_events(deal_id, id);

CREATE TABLE vendo_internal.safepay_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deal_id uuid NOT NULL REFERENCES vendo_internal.safepay_deals(id),
  buyer_id uuid NOT NULL REFERENCES public.profiles(id),
  reference text NOT NULL UNIQUE CHECK (reference ~ '^VD-SP-[0-9a-f-]{36}$'),
  idempotency_key text NOT NULL,
  method text NOT NULL CHECK (method IN ('card','transfer','ussd')),
  amount_kobo bigint NOT NULL CHECK (amount_kobo BETWEEN 1 AND 1000000000),
  currency text NOT NULL DEFAULT 'NGN' CHECK (currency = 'NGN'),
  email text NOT NULL,
  status text NOT NULL DEFAULT 'initializing' CHECK (status IN ('initializing','pending','succeeded','failed','review')),
  authorization_url text, access_code text,
  provider_id text UNIQUE,
  review_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  verified_at timestamptz,
  last_checked_at timestamptz,
  UNIQUE (buyer_id, idempotency_key),
  CHECK (status <> 'succeeded' OR (provider_id IS NOT NULL AND verified_at IS NOT NULL))
);
-- at most one payment per deal can succeed
CREATE UNIQUE INDEX safepay_payments_one_success_idx ON vendo_internal.safepay_payments(deal_id) WHERE status = 'succeeded';

-- Signed provider events, saved before processing. The digest makes a replay a no-op.
CREATE TABLE vendo_internal.safepay_webhooks (
  digest text PRIMARY KEY,
  event text NOT NULL,
  reference text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);

-- Double-entry, append-only. Every journal balances (checked by the server before insert and by a deferred trigger).
CREATE TABLE vendo_internal.safepay_ledger (
  id bigserial PRIMARY KEY,
  journal_id uuid NOT NULL,
  deal_id uuid NOT NULL REFERENCES vendo_internal.safepay_deals(id),
  account text NOT NULL CHECK (account IN ('provider_clearing','customer_funds_held','vendo_fee_revenue','delivery_revenue')),
  direction text NOT NULL CHECK (direction IN ('debit','credit')),
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  currency text NOT NULL DEFAULT 'NGN' CHECK (currency = 'NGN'),
  source text NOT NULL CHECK (source IN ('funding','release','refund','reversal')),
  reversal_of uuid,
  posted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX safepay_ledger_deal_idx ON vendo_internal.safepay_ledger(deal_id, id);
-- each money event posts once per deal (a reversal has its own source)
CREATE UNIQUE INDEX safepay_ledger_once_idx ON vendo_internal.safepay_ledger(deal_id, source, account, direction) WHERE source <> 'reversal';

-- Release and refund instructions. A refund (or any instruction a person asked for) needs a
-- different person to approve it; the automatic release after a clean inspection is system-made.
CREATE TABLE vendo_internal.safepay_instructions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deal_id uuid NOT NULL REFERENCES vendo_internal.safepay_deals(id),
  kind text NOT NULL CHECK (kind IN ('release','refund')),
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  idempotency_key text NOT NULL UNIQUE,
  status text NOT NULL CHECK (status IN ('awaiting_approval','approved','sent','unknown','confirmed','failed','cancelled')),
  reason text NOT NULL,
  requested_by uuid REFERENCES public.profiles(id),
  approved_by uuid REFERENCES public.profiles(id),
  provider_ref text,
  attempts int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  approved_at timestamptz, sent_at timestamptz, confirmed_at timestamptz,
  CHECK (requested_by IS NULL OR approved_by IS NULL OR requested_by <> approved_by),
  CHECK (requested_by IS NULL OR status IN ('awaiting_approval','cancelled') OR approved_by IS NOT NULL)
);
-- one open instruction per deal at a time
CREATE UNIQUE INDEX safepay_instructions_open_idx ON vendo_internal.safepay_instructions(deal_id) WHERE status NOT IN ('confirmed','failed','cancelled');

CREATE TABLE vendo_internal.safepay_disputes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deal_id uuid NOT NULL UNIQUE REFERENCES vendo_internal.safepay_deals(id),
  opened_by uuid NOT NULL REFERENCES public.profiles(id),
  reason text NOT NULL CHECK (reason IN ('not_received','not_as_described','damaged','wrong_item','other')),
  details text NOT NULL CHECK (char_length(details) BETWEEN 15 AND 1000),
  status text NOT NULL DEFAULT 'under_review' CHECK (status IN ('under_review','decided')),
  decision text CHECK (decision IN ('release','refund')),
  rationale text CHECK (rationale IS NULL OR char_length(rationale) BETWEEN 10 AND 2000),
  decided_by uuid REFERENCES public.profiles(id),
  opened_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  CHECK ((status = 'decided') = (decision IS NOT NULL AND rationale IS NOT NULL AND decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (decided_by IS NULL OR decided_by <> opened_by)
);

-- Nothing in the ledger, the audit trail, terms or acceptances is ever changed or deleted.
CREATE FUNCTION vendo_internal.safepay_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN RAISE EXCEPTION 'Vendo Pay records are append-only'; END;
$$;
CREATE TRIGGER safepay_ledger_append_only BEFORE UPDATE OR DELETE ON vendo_internal.safepay_ledger FOR EACH ROW EXECUTE FUNCTION vendo_internal.safepay_append_only();
CREATE TRIGGER safepay_events_append_only BEFORE UPDATE OR DELETE ON vendo_internal.safepay_events FOR EACH ROW EXECUTE FUNCTION vendo_internal.safepay_append_only();
CREATE TRIGGER safepay_terms_append_only BEFORE UPDATE OR DELETE ON vendo_internal.safepay_terms FOR EACH ROW EXECUTE FUNCTION vendo_internal.safepay_append_only();
CREATE TRIGGER safepay_acceptances_append_only BEFORE UPDATE OR DELETE ON vendo_internal.safepay_acceptances FOR EACH ROW EXECUTE FUNCTION vendo_internal.safepay_append_only();

-- A journal whose debits and credits differ is rejected at commit.
CREATE FUNCTION vendo_internal.safepay_journal_balanced() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF (SELECT coalesce(sum(CASE WHEN direction = 'debit' THEN amount_kobo ELSE -amount_kobo END), 0)
      FROM vendo_internal.safepay_ledger WHERE journal_id = NEW.journal_id) <> 0 THEN
    RAISE EXCEPTION 'Vendo Pay journal % does not balance', NEW.journal_id;
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER safepay_ledger_balanced AFTER INSERT ON vendo_internal.safepay_ledger
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION vendo_internal.safepay_journal_balanced();

-- Photo evidence (spec section 9). The server receives the bytes, checks the file type, hashes them and stores the
-- original in the private bucket. Rows never change: a better photo is a new row. Location and device are for staff only.
CREATE TABLE vendo_internal.safepay_evidence (
  id uuid PRIMARY KEY,
  deal_id uuid NOT NULL REFERENCES vendo_internal.safepay_deals(id),
  kind text NOT NULL CHECK (kind IN ('seller_item_photo','rider_coded_photo','delivery_photo','buyer_unboxing','other')),
  uploader_id uuid NOT NULL REFERENCES public.profiles(id),
  storage_path text NOT NULL UNIQUE,
  mime text NOT NULL CHECK (mime IN ('image/jpeg','image/png','image/webp')),
  bytes int NOT NULL CHECK (bytes BETWEEN 1 AND 4194304),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  captured_at timestamptz NOT NULL,          -- device clock
  received_at timestamptz NOT NULL DEFAULT now(), -- server clock
  capture_lat double precision CHECK (capture_lat BETWEEN -90 AND 90),
  capture_lng double precision CHECK (capture_lng BETWEEN -180 AND 180),
  device_id text CHECK (device_id IS NULL OR char_length(device_id) <= 200),
  in_app_capture boolean NOT NULL,
  retention_class text NOT NULL DEFAULT 'deal_evidence' CHECK (retention_class IN ('deal_evidence')),
  CHECK ((capture_lat IS NULL) = (capture_lng IS NULL))
);
CREATE INDEX safepay_evidence_deal_idx ON vendo_internal.safepay_evidence(deal_id, received_at);
-- the same photo can't be evidence twice, on any deal
CREATE UNIQUE INDEX safepay_evidence_sha_idx ON vendo_internal.safepay_evidence(sha256);
CREATE TRIGGER safepay_evidence_append_only BEFORE UPDATE OR DELETE ON vendo_internal.safepay_evidence FOR EACH ROW EXECUTE FUNCTION vendo_internal.safepay_append_only();
-- every time anyone opens a photo (spec: log all staff views)
CREATE TABLE vendo_internal.safepay_evidence_views (
  id bigserial PRIMARY KEY,
  evidence_id uuid NOT NULL REFERENCES vendo_internal.safepay_evidence(id),
  viewer_id uuid NOT NULL REFERENCES public.profiles(id),
  as_staff boolean NOT NULL,
  viewed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER safepay_evidence_views_append_only BEFORE UPDATE OR DELETE ON vendo_internal.safepay_evidence_views FOR EACH ROW EXECUTE FUNCTION vendo_internal.safepay_append_only();

-- Within-state deals are delivered by a normal Vendo rider job: a dispatch order linked to the deal. The buyer is the
-- order's customer (so only they can read the handover code) and the order is already paid (the buyer paid delivery
-- inside the deal). Linked orders never get an order refund: any refund goes through the deal.
ALTER TABLE public.orders ADD COLUMN safepay_deal_id uuid UNIQUE REFERENCES vendo_internal.safepay_deals(id);

-- Photo retention. Evidence rows never change, so a deleted file is recorded here; the row and its hash stay as the
-- record that the photo existed. The worker deletes files only when SAFEPAY_PHOTO_RETENTION_DAYS is set.
CREATE TABLE vendo_internal.safepay_evidence_purges (
  evidence_id uuid PRIMARY KEY REFERENCES vendo_internal.safepay_evidence(id),
  retention_days int NOT NULL CHECK (retention_days >= 1),
  purged_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER safepay_evidence_purges_append_only BEFORE UPDATE OR DELETE ON vendo_internal.safepay_evidence_purges FOR EACH ROW EXECUTE FUNCTION vendo_internal.safepay_append_only();

-- Interstate delivery prices, set by admins. One price per pair of cities, the same in both directions.
-- No rows ship with the migration: until a route has a price, interstate deals on it can't be started.
CREATE TABLE vendo_internal.safepay_interstate_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  from_city_id uuid NOT NULL REFERENCES public.cities(id),
  to_city_id uuid NOT NULL REFERENCES public.cities(id),
  fee_kobo bigint NOT NULL CHECK (fee_kobo BETWEEN 10000 AND 10000000),
  is_active boolean NOT NULL DEFAULT true,
  updated_by uuid NOT NULL REFERENCES public.profiles(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (from_city_id <> to_city_id)
);
CREATE UNIQUE INDEX safepay_interstate_rates_pair_idx ON vendo_internal.safepay_interstate_rates(least(from_city_id, to_city_id), greatest(from_city_id, to_city_id));

ALTER TABLE vendo_internal.safepay_interstate_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE vendo_internal.safepay_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE vendo_internal.safepay_evidence_views ENABLE ROW LEVEL SECURITY;
ALTER TABLE vendo_internal.safepay_evidence_purges ENABLE ROW LEVEL SECURITY;
ALTER TABLE vendo_internal.safepay_deals ENABLE ROW LEVEL SECURITY;
ALTER TABLE vendo_internal.safepay_terms ENABLE ROW LEVEL SECURITY;
ALTER TABLE vendo_internal.safepay_acceptances ENABLE ROW LEVEL SECURITY;
ALTER TABLE vendo_internal.safepay_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE vendo_internal.safepay_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE vendo_internal.safepay_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE vendo_internal.safepay_webhooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE vendo_internal.safepay_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE vendo_internal.safepay_instructions ENABLE ROW LEVEL SECURITY;
ALTER TABLE vendo_internal.safepay_disputes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON vendo_internal.safepay_deals, vendo_internal.safepay_terms, vendo_internal.safepay_acceptances, vendo_internal.safepay_invites,
  vendo_internal.safepay_events, vendo_internal.safepay_payments, vendo_internal.safepay_webhooks, vendo_internal.safepay_ledger,
  vendo_internal.safepay_instructions, vendo_internal.safepay_disputes, vendo_internal.safepay_interstate_rates,
  vendo_internal.safepay_evidence, vendo_internal.safepay_evidence_views, vendo_internal.safepay_evidence_purges FROM PUBLIC, anon, authenticated;
GRANT ALL ON vendo_internal.safepay_deals, vendo_internal.safepay_terms, vendo_internal.safepay_acceptances, vendo_internal.safepay_invites,
  vendo_internal.safepay_events, vendo_internal.safepay_payments, vendo_internal.safepay_webhooks, vendo_internal.safepay_ledger,
  vendo_internal.safepay_instructions, vendo_internal.safepay_disputes, vendo_internal.safepay_interstate_rates,
  vendo_internal.safepay_evidence, vendo_internal.safepay_evidence_views, vendo_internal.safepay_evidence_purges TO service_role;
GRANT USAGE ON SEQUENCE vendo_internal.safepay_events_id_seq, vendo_internal.safepay_ledger_id_seq, vendo_internal.safepay_evidence_views_id_seq TO service_role;
-- the ledger can be added to, never changed, even by the server's own role
REVOKE UPDATE, DELETE, TRUNCATE ON vendo_internal.safepay_ledger FROM service_role;
REVOKE ALL ON FUNCTION vendo_internal.safepay_append_only(), vendo_internal.safepay_journal_balanced() FROM PUBLIC, anon, authenticated;
