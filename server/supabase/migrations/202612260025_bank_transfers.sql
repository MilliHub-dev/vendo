-- Pay by bank transfer to Vendo's own account. The customer sends money with a short code in the narration;
-- staff see the money in the bank app and confirm it here. Nothing is confirmed by the customer's word or a screenshot.
CREATE TABLE vendo_internal.bank_transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- the payment it settles: a payment_intents reference (VD-P-…) or a Vendo Pay payment reference (VD-SP-…)
  kind text NOT NULL CHECK (kind IN ('payment','safepay')),
  reference text NOT NULL,
  customer_id uuid NOT NULL REFERENCES public.profiles(id),
  code text NOT NULL UNIQUE CHECK (code ~ '^VD[A-Z0-9]{6}$'),
  amount_kobo bigint NOT NULL CHECK (amount_kobo BETWEEN 1 AND 200000000000),
  status text NOT NULL DEFAULT 'awaiting' CHECK (status IN ('awaiting','confirming','confirmed','rejected')),
  expires_at timestamptz NOT NULL,
  sent_at timestamptz,
  sender_name text CHECK (sender_name IS NULL OR length(sender_name) BETWEEN 2 AND 100),
  -- the bank's transaction/session reference staff copy from the bank app; one transfer can't settle two payments
  bank_reference text UNIQUE CHECK (bank_reference IS NULL OR length(bank_reference) BETWEEN 4 AND 100),
  decided_by uuid REFERENCES public.profiles(id),
  decided_at timestamptz,
  reject_reason text CHECK (reject_reason IS NULL OR length(reject_reason) BETWEEN 5 AND 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'payment') = (reference ~ '^VD-P-')),
  CHECK (status NOT IN ('confirming','confirmed') OR (bank_reference IS NOT NULL AND decided_by IS NOT NULL)),
  CHECK (status <> 'rejected' OR reject_reason IS NOT NULL)
);
-- one open transfer and one confirmed transfer per payment
CREATE UNIQUE INDEX bank_transfers_open_idx ON vendo_internal.bank_transfers(reference) WHERE status IN ('awaiting','confirming');
CREATE UNIQUE INDEX bank_transfers_confirmed_idx ON vendo_internal.bank_transfers(reference) WHERE status = 'confirmed';
CREATE INDEX bank_transfers_queue_idx ON vendo_internal.bank_transfers(status, sent_at DESC NULLS LAST, created_at DESC);
ALTER TABLE vendo_internal.bank_transfers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON vendo_internal.bank_transfers FROM PUBLIC, anon, authenticated;
