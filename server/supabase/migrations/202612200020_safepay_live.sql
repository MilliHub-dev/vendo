-- Vendo Pay goes live on Paystack: sellers are paid by Paystack Transfer to a verified bank account, buyers are
-- refunded through Paystack refunds, and the fee and limits are set by admins instead of being fixed in code.

-- Where a seller is paid. Verified with Paystack (account name resolved, transfer recipient created) when saved.
CREATE TABLE vendo_internal.safepay_payout_banks (
  profile_id uuid PRIMARY KEY REFERENCES public.profiles(id),
  bank_code text NOT NULL CHECK (bank_code ~ '^[0-9]{3,12}$'),
  last_four text NOT NULL CHECK (last_four ~ '^[0-9]{4}$'),
  account_name text NOT NULL CHECK (char_length(account_name) BETWEEN 1 AND 200),
  recipient_code text NOT NULL CHECK (recipient_code ~ '^RCP_[A-Za-z0-9]+$'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- One row: the fee and limits new deals use. A deal keeps the fee it was agreed with.
CREATE TABLE vendo_internal.safepay_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  fee_bps int NOT NULL CHECK (fee_bps BETWEEN 0 AND 2000),
  fee_min_kobo bigint NOT NULL CHECK (fee_min_kobo >= 0),
  fee_max_kobo bigint NOT NULL CHECK (fee_max_kobo >= fee_min_kobo),
  min_price_kobo bigint NOT NULL CHECK (min_price_kobo >= 10000),
  max_price_kobo bigint NOT NULL CHECK (max_price_kobo >= min_price_kobo AND max_price_kobo <= 10000000000),
  inspection_hours int[] NOT NULL CHECK (cardinality(inspection_hours) BETWEEN 1 AND 5 AND 1 <= ALL(inspection_hours) AND 336 >= ALL(inspection_hours)),
  updated_by uuid REFERENCES public.profiles(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO vendo_internal.safepay_settings(fee_bps,fee_min_kobo,fee_max_kobo,min_price_kobo,max_price_kobo,inspection_hours)
  VALUES (150, 10000, 200000, 100000, 50000000, ARRAY[24,48,72]);

-- the limits now come from safepay_settings, so the table only keeps sane outer bounds
ALTER TABLE vendo_internal.safepay_deals DROP CONSTRAINT safepay_deals_price_kobo_check;
ALTER TABLE vendo_internal.safepay_deals ADD CONSTRAINT safepay_deals_price_kobo_check CHECK (price_kobo BETWEEN 10000 AND 10000000000);
ALTER TABLE vendo_internal.safepay_deals DROP CONSTRAINT safepay_deals_inspection_hours_check;
ALTER TABLE vendo_internal.safepay_deals ADD CONSTRAINT safepay_deals_inspection_hours_check CHECK (inspection_hours BETWEEN 1 AND 336);

ALTER TABLE vendo_internal.safepay_payout_banks ENABLE ROW LEVEL SECURITY;
ALTER TABLE vendo_internal.safepay_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON vendo_internal.safepay_payout_banks, vendo_internal.safepay_settings FROM PUBLIC, anon, authenticated;
GRANT ALL ON vendo_internal.safepay_payout_banks, vendo_internal.safepay_settings TO service_role;
