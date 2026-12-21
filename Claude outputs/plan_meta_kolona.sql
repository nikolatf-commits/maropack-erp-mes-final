-- KORAK 1: dodaj kolonu plan_meta (keš izračunatog rezimea naloga za brz plan proizvodnje)
-- Bezbedno: samo DODAJE kolonu, ne dira postojeće podatke ni druge kolone.
-- Ako već postoji, ništa se ne dešava.

ALTER TABLE public.operativni_nalozi
  ADD COLUMN IF NOT EXISTS plan_meta jsonb;
