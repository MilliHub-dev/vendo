-- Vendo Pay notifications go through the normal inbox and push outbox. The deal reference lets the app open the
-- deal when the notification is tapped (order notifications use order_id).
ALTER TABLE public.notifications ADD COLUMN safepay_ref text CHECK (safepay_ref IS NULL OR safepay_ref ~ '^VP-[0-9]{4}-[0-9A-Z]{8}$');
