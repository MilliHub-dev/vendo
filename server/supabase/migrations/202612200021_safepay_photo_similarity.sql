-- Vendo Pay: near-duplicate photo detection.
-- Each photo gets a 64-bit visual fingerprint (a difference hash of the image shrunk to 9x8 grey pixels),
-- which stays almost the same when a photo is resized, re-saved, slightly cropped (about 5%) or brightened.
-- A new photo close to one on another deal is flagged for staff, not refused: similar products on
-- plain backgrounds can look alike. Photos in the same deal aren't compared (they're meant to look alike).
-- Set once at insert, like the rest of the row (the table is append-only).
ALTER TABLE vendo_internal.safepay_evidence
  ADD COLUMN phash bigint,
  ADD COLUMN similar_to uuid REFERENCES vendo_internal.safepay_evidence(id),
  ADD COLUMN similar_distance smallint CHECK (similar_distance BETWEEN 0 AND 64),
  ADD CONSTRAINT safepay_evidence_similar_check CHECK ((similar_to IS NULL) = (similar_distance IS NULL));
CREATE INDEX safepay_evidence_similar_idx ON vendo_internal.safepay_evidence(deal_id) WHERE similar_to IS NOT NULL;
