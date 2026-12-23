-- Whop can't find a payment by our reference. Its signed webhook tells us which Whop payment belongs to which of our
-- references; the server still fetches that payment from Whop and checks it before anything is credited.
CREATE TABLE vendo_internal.payment_provider_hints (
  reference text PRIMARY KEY CHECK (length(reference) BETWEEN 1 AND 100),
  provider_payment_id text NOT NULL CHECK (provider_payment_id ~ '^pay_[A-Za-z0-9]{1,64}$'),
  updated_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON vendo_internal.payment_provider_hints FROM PUBLIC, anon, authenticated;
