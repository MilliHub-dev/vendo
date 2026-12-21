-- Vendo Pay delivery choice. 'vendo': Vendo delivers (a rider job within the state, or an admin-priced interstate
-- route), as before. 'own': the seller sends it another way (a courier, a park waybill, or by hand); there's no
-- Vendo delivery fee, the addresses may be outside Vendo's cities, and the buyer confirms when it arrives.
ALTER TABLE vendo_internal.safepay_deals
  ADD COLUMN delivery_method text NOT NULL DEFAULT 'vendo' CHECK (delivery_method IN ('vendo','own')),
  ADD COLUMN own_courier text CHECK (own_courier IS NULL OR length(own_courier) BETWEEN 2 AND 60),
  ADD COLUMN own_tracking text CHECK (own_tracking IS NULL OR length(own_tracking) <= 100),
  ALTER COLUMN delivery_scope DROP NOT NULL,
  ALTER COLUMN pickup_city_id DROP NOT NULL,
  ALTER COLUMN dropoff_city_id DROP NOT NULL,
  ADD CONSTRAINT safepay_deals_delivery_method_shape CHECK (
    (delivery_method = 'vendo' AND delivery_scope IS NOT NULL AND pickup_city_id IS NOT NULL AND dropoff_city_id IS NOT NULL
      AND own_courier IS NULL AND own_tracking IS NULL)
    OR (delivery_method = 'own' AND delivery_fee_kobo = 0 AND shipment_code IS NULL)
  );
