-- ============================================================================
-- MAROPACK — AUTO-JEDINSTVEN QR pri snimanju proizvoda (rešava grešku
-- "duplicate key value violates unique constraint ux_proizvodi_qr").
-- Radi na nivou BAZE, pa važi ODMAH za sve korisnike, bez obzira na verziju app-a
-- i bez deploya. Bezbedno, idempotentno (može više puta).
-- Pokreni: Supabase → SQL Editor → nalepi ceo fajl → RUN.
-- ============================================================================

create or replace function public.proizvodi_qr_unique()
returns trigger
language plpgsql
as $$
declare
  nov text;
begin
  -- Ako nov qr_token već postoji na NEKOM DRUGOM redu → napravi svež jedinstven.
  if NEW.qr_token is not null then
    while exists (
      select 1 from public.proizvodi p
      where p.qr_token = NEW.qr_token
        and p.id is distinct from NEW.id
    ) loop
      nov := 'PROD-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8));
      NEW.qr_token := nov;
      -- app drži qr_token i product_master_id jednakima — održimo to i ovde
      if NEW.product_master_id is not null then
        NEW.product_master_id := nov;
      end if;
    end loop;
  end if;
  return NEW;
end;
$$;

drop trigger if exists trg_proizvodi_qr_unique on public.proizvodi;

create trigger trg_proizvodi_qr_unique
before insert or update on public.proizvodi
for each row execute function public.proizvodi_qr_unique();

-- Provera: da li trigger postoji.
select tgname as trigger_na_proizvodi
from pg_trigger
where tgrelid = 'public.proizvodi'::regclass and not tgisinternal;
