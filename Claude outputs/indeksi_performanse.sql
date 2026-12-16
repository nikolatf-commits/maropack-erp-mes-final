-- ============================================================================
-- MAROPACK — INDEKSI ZA BRZINU (bezbedno: ne menja podatke, ne dira aplikaciju)
-- Pokreni u: Supabase → SQL Editor → nalepi ceo fajl → RUN.
-- Može se pokretati više puta (IF NOT EXISTS). Ako neka kolona/tabela ne postoji
-- u tvojoj šemi, taj indeks se tiho preskoči (vidiš NOTICE), ostali se naprave.
-- Posle ovoga: učitavanje naloga/magacina/dashboarda je konstantno brzo,
-- nema više „nekad brzo nekad sporo".
-- ============================================================================

-- pg_trgm: za brzu "ilike" pretragu (vrsta, broj_naloga, dodeljeno_nalogu)
do $$
begin
  create extension if not exists pg_trgm;
exception when others then
  raise notice 'pg_trgm nije uključen (%). Trigram indeksi će biti preskočeni.', sqlerrm;
end $$;

-- Svi indeksi idu kroz jedan blok sa hvatanjem greške po redu —
-- jedna nepostojeća kolona ne zaustavlja ostale.
do $$
declare
  s text;
  stmts text[] := array[
    -- ── operativni_nalozi (najteža tabela: lista, dashboard, rezanje) ──
    'create index if not exists idx_op_created        on public.operativni_nalozi (created_at desc)',
    'create index if not exists idx_op_glavni         on public.operativni_nalozi (glavni_nalog_id)',
    'create index if not exists idx_op_status         on public.operativni_nalozi (status)',
    'create index if not exists idx_op_broj           on public.operativni_nalozi (broj_naloga)',
    'create index if not exists idx_op_stop           on public.operativni_nalozi (stop_ts)',
    'create index if not exists idx_op_broj_trgm      on public.operativni_nalozi using gin (broj_naloga gin_trgm_ops)',

    -- ── radni_nalozi (glavni/master nalozi) ──
    'create index if not exists idx_rn_created        on public.radni_nalozi (created_at desc)',
    'create index if not exists idx_rn_broj           on public.radni_nalozi (broj_naloga)',
    'create index if not exists idx_rn_ponuda         on public.radni_nalozi (ponuda_id)',

    -- ── proizvodi (baza proizvoda / templejti) ──
    'create index if not exists idx_pr_created        on public.proizvodi (created_at desc)',

    -- ── ponude ──
    'create index if not exists idx_pon_created       on public.ponude (created_at desc)',

    -- ── magacin (rolne) ──
    'create index if not exists idx_mag_created       on public.magacin (created_at desc)',
    'create index if not exists idx_mag_status        on public.magacin (status)',
    'create index if not exists idx_mag_dodeljeno     on public.magacin (dodeljeno_nalogu)',
    'create index if not exists idx_mag_datumproiz    on public.magacin (datum_proizvodnje)',
    'create index if not exists idx_mag_vrsta_trgm    on public.magacin using gin (vrsta gin_trgm_ops)',
    'create index if not exists idx_mag_dodeljeno_trgm on public.magacin using gin (dodeljeno_nalogu gin_trgm_ops)',

    -- ── materijal_stavke (potrošnja/rezervacije po nalogu) ──
    'create index if not exists idx_ms_rolna          on public.materijal_stavke (rolna_id)',
    'create index if not exists idx_ms_nalogref       on public.materijal_stavke (nalog_ref)',
    'create index if not exists idx_ms_status         on public.materijal_stavke (status)',
    'create index if not exists idx_ms_nalogref_trgm  on public.materijal_stavke using gin (nalog_ref gin_trgm_ops)',

    -- ── zastoji / sesije / aktivnosti (dashboard period) ──
    'create index if not exists idx_zast_start        on public.nalog_zastoji (start_ts)',
    'create index if not exists idx_zast_nalog        on public.nalog_zastoji (nalog_id)',
    'create index if not exists idx_rs_start          on public.rad_sesije (start_ts)',
    'create index if not exists idx_akt_created       on public.nalog_aktivnosti (created_at desc)',

    -- ── povrati_magacin ──
    'create index if not exists idx_pov_rolna         on public.povrati_magacin (rolna_id)',
    'create index if not exists idx_pov_nalogref      on public.povrati_magacin (nalog_ref)',

    -- ── magacin_istorija (istorija rolni) ──
    'create index if not exists idx_mi_rolna          on public.magacin_istorija (rolna_id)',
    'create index if not exists idx_mi_created        on public.magacin_istorija (created_at desc)'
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

-- Osveži statistiku da planer odmah koristi nove indekse.
do $$
declare t text; tbls text[] := array[
  'operativni_nalozi','radni_nalozi','proizvodi','ponude','magacin',
  'materijal_stavke','nalog_zastoji','rad_sesije','nalog_aktivnosti',
  'povrati_magacin','magacin_istorija'];
begin
  foreach t in array tbls loop
    begin execute 'analyze public.' || t; exception when others then null; end;
  end loop;
end $$;
