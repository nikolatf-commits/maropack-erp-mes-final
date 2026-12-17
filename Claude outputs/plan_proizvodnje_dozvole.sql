-- ============================================================================
-- MAROPACK — DOZVOLE ZA TABELU `plan_proizvodnje` (da plan vide SVI, ko god menja)
-- Plan se čuva u bazi (jedan red, id=1) uz realtime, ALI ako baza odbije upis zbog
-- dozvola (RLS), aplikacija se tiho vrati na lokalno i plan ostane samo u tom browseru.
-- Ovim dozvoljavamo svim ULOGOVANIM korisnicima da čitaju i upisuju plan.
-- Pokreni u: Supabase → SQL Editor → nalepi ceo fajl → RUN. Bezbedno, idempotentno.
-- ============================================================================

-- 1) Uključi RLS (ako već nije).
do $$
begin
  execute 'alter table public.plan_proizvodnje enable row level security';
exception when others then
  raise notice 'plan_proizvodnje: enable RLS preskočeno (%).', sqlerrm;
end $$;

-- 2) Obriši stare politike istih imena (da RUN može više puta bez greške).
do $$
begin
  drop policy if exists plan_select_auth on public.plan_proizvodnje;
  drop policy if exists plan_insert_auth on public.plan_proizvodnje;
  drop policy if exists plan_update_auth on public.plan_proizvodnje;
  drop policy if exists plan_delete_auth on public.plan_proizvodnje;
exception when others then
  raise notice 'plan_proizvodnje: brisanje starih politika preskočeno (%).', sqlerrm;
end $$;

-- 3) Politike: svaki ULOGOVAN korisnik (authenticated) sme SELECT/INSERT/UPDATE/DELETE.
do $$
begin
  create policy plan_select_auth on public.plan_proizvodnje for select to authenticated using (true);
  create policy plan_insert_auth on public.plan_proizvodnje for insert to authenticated with check (true);
  create policy plan_update_auth on public.plan_proizvodnje for update to authenticated using (true) with check (true);
  create policy plan_delete_auth on public.plan_proizvodnje for delete to authenticated using (true);
exception when others then
  raise notice 'plan_proizvodnje: kreiranje politika — %.', sqlerrm;
end $$;

-- 4) Osiguraj da red id=1 postoji (aplikacija piše UPDATE na id=1; bez reda upis ne uhvati ništa).
do $$
begin
  insert into public.plan_proizvodnje (id, plan, version) values (1, '{}'::jsonb, 0)
  on conflict (id) do nothing;
exception when others then
  raise notice 'plan_proizvodnje: ubacivanje reda id=1 preskočeno (%). Verovatno već postoji ili se kolone zovu drugačije.', sqlerrm;
end $$;

-- 5) Provera: trenutne politike na tabeli.
select policyname, cmd, roles
from pg_policies
where schemaname = 'public' and tablename = 'plan_proizvodnje'
order by policyname;
