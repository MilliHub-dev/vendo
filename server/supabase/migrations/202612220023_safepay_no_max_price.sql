-- Vendo Pay has no largest deal by default: max_price_kobo NULL means no limit (admins can still set one).
-- The remaining ceilings (₦1bn a deal) only catch typing mistakes.
-- Old checks are found by what they check, since Postgres named some of them itself.
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT conrelid::regclass AS t, conname FROM pg_constraint
    WHERE contype = 'c' AND (
      (conrelid = 'vendo_internal.safepay_settings'::regclass AND pg_get_constraintdef(oid) LIKE '%max_price_kobo%')
      OR (conrelid = 'vendo_internal.safepay_deals'::regclass AND pg_get_constraintdef(oid) LIKE '%price_kobo%' AND pg_get_constraintdef(oid) NOT LIKE '%fee_kobo%')
      OR (conrelid = 'vendo_internal.safepay_payments'::regclass AND pg_get_constraintdef(oid) LIKE '%amount_kobo%'))
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', c.t, c.conname);
  END LOOP;
END $$;

ALTER TABLE vendo_internal.safepay_settings
  ALTER COLUMN max_price_kobo DROP NOT NULL,
  ADD CONSTRAINT safepay_settings_max_price_kobo_check CHECK (max_price_kobo IS NULL OR (max_price_kobo >= min_price_kobo AND max_price_kobo <= 100000000000));
UPDATE vendo_internal.safepay_settings SET max_price_kobo = NULL, updated_at = now();

ALTER TABLE vendo_internal.safepay_deals ADD CONSTRAINT safepay_deals_price_kobo_check CHECK (price_kobo BETWEEN 10000 AND 100000000000);

-- what the buyer pays is the price plus their share of the fee and delivery
ALTER TABLE vendo_internal.safepay_payments ADD CONSTRAINT safepay_payments_amount_kobo_check CHECK (amount_kobo BETWEEN 1 AND 200000000000);
