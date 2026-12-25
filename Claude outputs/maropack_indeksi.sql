-- ============================================================================
--  MAROPACK — INDEKSI ZA BRZINU (8+ korisnika: nalozi, templejti, popis)
--  Nalepi CEO ovaj tekst u Supabase → SQL Editor → RUN. Pokreni jednom.
--  OTPORNO: svaki indeks se pravi zasebno; ako neka kolona/tabela ne postoji,
--  taj indeks se PRESKOČI (vidiš NOTICE), a svi ostali se svejedno naprave.
--  Može se pokrenuti više puta bez štete (IF NOT EXISTS).
-- ============================================================================

DO $$
DECLARE
  stmts text[] := ARRAY[
    -- MAGACIN (rolne): skeniranje QR, stanje, istorija, dodela nalogu, LOT
    'CREATE INDEX IF NOT EXISTS idx_magacin_br_rolne ON public.magacin (br_rolne)',
    'CREATE INDEX IF NOT EXISTS idx_magacin_qr_code ON public.magacin (qr_code)',
    'CREATE INDEX IF NOT EXISTS idx_magacin_status ON public.magacin (status)',
    'CREATE INDEX IF NOT EXISTS idx_magacin_created_at ON public.magacin (created_at DESC)',
    'CREATE INDEX IF NOT EXISTS idx_magacin_dodeljeno ON public.magacin (dodeljeno_nalogu)',
    'CREATE INDEX IF NOT EXISTS idx_magacin_lot ON public.magacin (lot)',

    -- ISTORIJA MAGACINA: učitavanje po datumu (najnovije)
    'CREATE INDEX IF NOT EXISTS idx_magacin_istorija_created ON public.magacin_istorija (created_at DESC)',

    -- OPERATIVNI NALOZI: faze (materijal/štampa/lakiranje/rezanje)
    'CREATE INDEX IF NOT EXISTS idx_opnal_tip_status ON public.operativni_nalozi (tip_naloga, status)',
    'CREATE INDEX IF NOT EXISTS idx_opnal_glavni ON public.operativni_nalozi (glavni_nalog_id)',
    'CREATE INDEX IF NOT EXISTS idx_opnal_pmid ON public.operativni_nalozi (product_master_id)',
    'CREATE INDEX IF NOT EXISTS idx_opnal_template ON public.operativni_nalozi (template_id)',
    'CREATE INDEX IF NOT EXISTS idx_opnal_created_at ON public.operativni_nalozi (created_at DESC)',

    -- RADNI (glavni) NALOZI
    'CREATE INDEX IF NOT EXISTS idx_radninal_ponuda ON public.radni_nalozi (ponuda_id)',
    'CREATE INDEX IF NOT EXISTS idx_radninal_pmid ON public.radni_nalozi (product_master_id)',
    'CREATE INDEX IF NOT EXISTS idx_radninal_template ON public.radni_nalozi (template_id)',
    'CREATE INDEX IF NOT EXISTS idx_radninal_naziv ON public.radni_nalozi (naziv)',
    'CREATE INDEX IF NOT EXISTS idx_radninal_created_at ON public.radni_nalozi (created_at DESC)',

    -- PROIZVODI (templejti): pretraga / otvaranje templejta
    'CREATE INDEX IF NOT EXISTS idx_proizvodi_template ON public.proizvodi (template_id)',
    'CREATE INDEX IF NOT EXISTS idx_proizvodi_pmid ON public.proizvodi (product_master_id)',
    'CREATE INDEX IF NOT EXISTS idx_proizvodi_naziv ON public.proizvodi (naziv)',
    'CREATE INDEX IF NOT EXISTS idx_proizvodi_sifra ON public.proizvodi (sifra)',
    'CREATE INDEX IF NOT EXISTS idx_proizvodi_created_at ON public.proizvodi (created_at DESC)',

    -- MATERIJAL STAVKE: rezervacije/izdavanje po rolni i nalogu
    'CREATE INDEX IF NOT EXISTS idx_matstavke_rolna ON public.materijal_stavke (rolna_id)',
    'CREATE INDEX IF NOT EXISTS idx_matstavke_nalog ON public.materijal_stavke (nalog_ref)',
    'CREATE INDEX IF NOT EXISTS idx_matstavke_status ON public.materijal_stavke (status)',

    -- POPIS KAMPANJA: aktivna akcija
    'CREATE INDEX IF NOT EXISTS idx_popis_kampanja_aktivna ON public.popis_kampanja (aktivna)'
  ];
  s text;
BEGIN
  FOREACH s IN ARRAY stmts LOOP
    BEGIN
      EXECUTE s;
      RAISE NOTICE 'OK: %', s;
    EXCEPTION
      WHEN undefined_column OR undefined_table THEN
        RAISE NOTICE 'PRESKOČENO (nema kolone/tabele): %', s;
      WHEN others THEN
        RAISE NOTICE 'PRESKOČENO (% ): %', SQLERRM, s;
    END;
  END LOOP;
END $$;

-- Osveži statistiku planera upita (preskače tabelu koje nema)
DO $$
DECLARE
  t text;
  tabele text[] := ARRAY['magacin','magacin_istorija','operativni_nalozi','radni_nalozi','proizvodi','materijal_stavke'];
BEGIN
  FOREACH t IN ARRAY tabele LOOP
    BEGIN
      EXECUTE 'ANALYZE public.' || t;
    EXCEPTION WHEN others THEN
      RAISE NOTICE 'ANALYZE preskočen za %', t;
    END;
  END LOOP;
END $$;

-- Gotovo. Pogledaj poruke (NOTICE): „OK" = napravljen, „PRESKOČENO" = ta kolona
-- se zove drugačije. Ako vidiš nešto bitno preskočeno, javi mi pa ispravimo naziv.
