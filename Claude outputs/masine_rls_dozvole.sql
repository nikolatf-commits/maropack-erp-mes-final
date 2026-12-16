-- ============================================================================
-- MAROPACK — DOZVOLE ZA TABELU `masine` (da izmene mašina vide SVI, ne samo lokalno)
-- Uzrok problema: kad neko izmeni mašinu, upis u bazu `masine` je padao (dozvole),
-- pa je izmena ostajala samo u localStorage tog browsera. Ovim dozvoljavamo svim
-- ULOGOVANIM korisnicima da čitaju i upisuju mašine u zajedničku bazu.
-- Pokreni u: Supabase → SQL Editor → nalepi ceo fajl → RUN. Bezbedno, idempotentno.
-- ============================================================================

-- 1) Uključi RLS (ako već nije) — tako politikama kontrolišemo pristup.
do $$
begin
  execute 'alter table public.masine enable row level security';
exception when others then
  raise notice 'masine: enable RLS preskočeno (%).', sqlerrm;
end $$;

-- 2) Obriši stare politike istih imena (da RUN može više puta bez greške).
do $$
begin
  drop policy if exists masine_select_auth on public.masine;
  drop policy if exists masine_insert_auth on public.masine;
  drop policy if exists masine_update_auth on public.masine;
  drop policy if exists masine_delete_auth on public.masine;
exception when others then
  raise notice 'masine: brisanje starih politika preskočeno (%).', sqlerrm;
end $$;

-- 3) Napravi politike: svaki ULOGOVAN korisnik (authenticated) sme SELECT/INSERT/UPDATE/DELETE.
--    (Interna aplikacija — svi zaposleni koji su ulogovani smeju da održavaju park mašina.)
do $$
begin
  create policy masine_select_auth on public.masine for select to authenticated using (true);
  create policy masine_insert_auth on public.masine for insert to authenticated with check (true);
  create policy masine_update_auth on public.masine for update to authenticated using (true) with check (true);
  create policy masine_delete_auth on public.masine for delete to authenticated using (true);
exception when others then
  raise notice 'masine: kreiranje politika — %.', sqlerrm;
end $$;

-- 4) Provera: ispiši trenutne politike na tabeli masine.
select policyname, cmd, roles
from pg_policies
where schemaname = 'public' and tablename = 'masine'
order by policyname;
