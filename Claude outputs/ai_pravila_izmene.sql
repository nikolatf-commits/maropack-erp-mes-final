-- MAROPACK: upis poslednjih izmena u ai_pravila da ih „Pitaj AI" zna u svakom razgovoru.
-- Sistem ova pravila šalje AI-ju na početak svakog razgovora.
-- Bezbedno za ponovno pokretanje — svako pravilo se upisuje samo ako već ne postoji.

INSERT INTO ai_pravila (oblast, pravilo, izvor, aktivno)
SELECT 'magacin',
  'Popis rolni ide u DVA KORAKA: kad se na magacin ekranu klikne „Skeniraj / popiši", PRVO se bira magacin / opseg popisa i klikne „Započni popis", pa TEK ONDA se otvara kamera za skeniranje QR kodova. Skeniranje se ne otvara odmah.',
  'sistem', true
WHERE NOT EXISTS (SELECT 1 FROM ai_pravila WHERE pravilo LIKE 'Popis rolni ide u DVA KORAKA%');

INSERT INTO ai_pravila (oblast, pravilo, izvor, aktivno)
SELECT 'magacin',
  'Povrat u magacin NE oduzima potrošeno od stare metraže — ponovo izmeri rolnu (spoljašnji prečnik + hilzna), izračuna preostale metre i kg i PREPIŠE metražu/kg rolne na tu novu vrednost, pa je vrati na stanje („Na stanju"). Tačnost zavisi od ispravno unetog spoljašnjeg prečnika (veći od hilzne).',
  'sistem', true
WHERE NOT EXISTS (SELECT 1 FROM ai_pravila WHERE pravilo LIKE 'Povrat u magacin NE oduzima%');

INSERT INTO ai_pravila (oblast, pravilo, izvor, aktivno)
SELECT 'magacin',
  'Svaki Povrat u magacin beleži koliko je potrošeno NA TOM NALOGU = stara metraža minus nova izmerena (kolone potroseno_m i potroseno_kg u tabeli povrati_magacin, zajedno sa materijalom i nalog_ref). Jedna rolna se može koristiti više puta dok se ne potroši.',
  'sistem', true
WHERE NOT EXISTS (SELECT 1 FROM ai_pravila WHERE pravilo LIKE 'Svaki Povrat u magacin beleži%');

INSERT INTO ai_pravila (oblast, pravilo, izvor, aktivno)
SELECT 'magacin',
  'Analiza materijala sada sabira delimičnu potrošnju iz povrata (potroseno_m/kg iz povrati_magacin) ZAJEDNO sa iskorišćeno rolnama iz magacina. Nema duplog brojanja: povrat prepisuje kg rolne na ostatak, pa finalno iskorišćeno broji samo preostali deo. Zbir svih povrata + finalni ostatak = cela rolna.',
  'sistem', true
WHERE NOT EXISTS (SELECT 1 FROM ai_pravila WHERE pravilo LIKE 'Analiza materijala sada sabira delimičnu%');

INSERT INTO ai_pravila (oblast, pravilo, izvor, aktivno)
SELECT 'magacin',
  'Zbog delimične potrošnje iz povrata, ukupan kg u Analizi materijala više NIJE identičan magacinskom broju „Iskorišćeno" — veći je jer uključuje i potrošnju koja još nije do kraja zatvorena (namerno, tačnija ukupna potrošnja). Broj „rolni" u analizi i dalje broji samo do kraja zatvorene (iskorišćene) rolne; povrati ne naduvavaju broj rolni. Potrošnja se hvata kroz akciju povrata i kroz finalni klik „iskorišćeno"; rasecanje matične i ručna izmena metraže se ne vode automatski kao potrošnja na nalog.',
  'sistem', true
WHERE NOT EXISTS (SELECT 1 FROM ai_pravila WHERE pravilo LIKE 'Zbog delimične potrošnje iz povrata%');

INSERT INTO ai_pravila (oblast, pravilo, izvor, aktivno)
SELECT 'magacin',
  'Korisnik magacin2@maropack.rs (Mirza) ima pravo da briše rolne sa stanja (kao Đorđe), preko dugmeta „Admin" u magacinu — samo brisanje pojedinačnih rolni, ne reset ni masovne operacije.',
  'sistem', true
WHERE NOT EXISTS (SELECT 1 FROM ai_pravila WHERE pravilo LIKE 'Korisnik magacin2@maropack.rs%');

INSERT INTO ai_pravila (oblast, pravilo, izvor, aktivno)
SELECT 'proizvodnja',
  'Pantone karta boja je proširena: pored postojećih, sada ima metalik (GOLD/SILVER/BRONZE/COPPER), sive prečice CG1–CG11 i WG1–WG11 (npr. „CG7" se prepozna kao Cool Gray 7), boju 726, nizove 663–699 i 700–732, fluorescentne 801–814, Black 2–7 i celu 3000-seriju (3005–3435). Hex vrednosti su približne (za prikaz na nalogu, ne za zvaničnu probu boje).',
  'sistem', true
WHERE NOT EXISTS (SELECT 1 FROM ai_pravila WHERE pravilo LIKE 'Pantone karta boja je proširena%');
