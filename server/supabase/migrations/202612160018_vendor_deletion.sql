-- Admins can delete a store. Orders, settlements and payouts keep pointing at it, so the row stays as a record:
-- a deleted store is hidden from admins and customers, can't be switched back on, and loses its staff access.
ALTER TABLE public.vendors ADD COLUMN deleted_at timestamptz, ADD COLUMN deleted_by uuid REFERENCES public.profiles(id);
ALTER TABLE public.vendors ADD CONSTRAINT vendors_deleted_closed CHECK (deleted_at IS NULL OR (NOT is_active AND NOT is_open));
