-- ============================================================================
-- MAROPACK — PROVERA + KREIRANJE KLJUČNIH INDEKSA (za sporo učitavanje)
-- Brojke pokazuju da upit po `created_at` traje ~10s → najverovatnije fali indeks.
-- Ovo je bezbedno (ne menja podatke), idempotentno (može više puta), i na kraju
-- ISPISUJE koji indeksi postoje na glavnim tabelama da potvrdimo stanje.
-- Pokreni: Supabase → SQL Editor → nalepi ceo fajl → RUN. Pošalji mi donji ispis.
-- ============================================================================

do $$
declare
  s text;
  stmts text[] := array[
    'create index if not exists idx_op_created    on public.operativni_nalozi (created_at desc)',
    'create index if not exists idx_op_glavni     on public.operativni_nalozi (glavni_nalog_id)',
    'create index if not exists idx_op_broj        on public.operativni_nalozi (broj_naloga)',
    'create index if not exists idx_op_status      on public.operativni_nalozi (status)',
    'create index if not exists idx_rn_created     on public.radni_nalozi (created_at desc)',
    'create index if not exists idx_rn_broj        on public.radni_nalozi (broj_naloga)',
    'create index if not exists idx_mag_created    on public.magacin (created_at desc)',
    'create index if not exists idx_mag_dodeljeno  on public.magacin (dodeljeno_nalogu)',
    'create index if not exists idx_pr_created     on public.proizvodi (created_at desc)'
  ];
begin
  foreach s in array stmts loop
    begin
      execute s;
    exception when others then
      raise notice 'Preskočeno: % — razlog: %', s, sqlerrm;
    end;
  end loop;
end $$;

-- Osveži statistiku da planer odmah koristi indekse.
do $$
declare t text; tbls text[] := array['operativni_nalozi','radni_nalozi','magacin','proizvodi'];
begin
  foreach t in array tbls loop
    begin execute 'analyze public.' || t; exception when others then null; end;
  end loop;
end $$;

-- ISPIS: koji indeksi sada postoje na glavnim tabelama (ovo mi pošalji).
select tablename, indexname
from pg_indexes
where schemaname = 'public'
  and tablename in ('operativni_nalozi','radni_nalozi','magacin','proizvodi')
order by tablename, indexname;
