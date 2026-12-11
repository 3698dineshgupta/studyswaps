-- ============================================================
-- StudySwaps — two more ways to prove who you are
--
-- The marketplace is not students-only, so a seller may verify with a driving licence or a passport
-- as well as a citizenship certificate, national ID, or a college/school ID. `verification_method`
-- predates those two, and PostgREST rejects an enum value the type does not hold (22P02).
--
-- Until this runs, `/api/verification/submit` stores the nearest value the old enum does hold
-- (NATIONAL_ID) and records the real document in the audit log, so verification never fails on a
-- pending migration. After it runs, the real value is stored. Nothing needs backfilling: no row
-- could ever have held these values.
--
-- Safe to run more than once. ALTER TYPE ... ADD VALUE cannot run inside a transaction block on
-- PostgreSQL below 12, so run these as two plain statements (the Supabase SQL editor does).
-- ============================================================

ALTER TYPE verification_method ADD VALUE IF NOT EXISTS 'DRIVING_LICENCE';
ALTER TYPE verification_method ADD VALUE IF NOT EXISTS 'PASSPORT';
