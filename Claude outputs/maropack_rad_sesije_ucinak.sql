-- MAROPACK — učinak po smeni/radniku na radnim sesijama
-- Dodaje kolone u tabelu rad_sesije: koliko je baš taj radnik uradio u svojoj smeni + njegov otpad.
-- Bezbedno je pokrenuti više puta (IF NOT EXISTS). Ne menja postojeće podatke.

alter table if exists rad_sesije add column if not exists uradjeno  numeric;
alter table if exists rad_sesije add column if not exists skart     numeric;
alter table if exists rad_sesije add column if not exists skart_jed text;

-- (opciono) brži upit učinka po operaciji / radniku
create index if not exists idx_rad_sesije_opid   on rad_sesije (opid);
create index if not exists idx_rad_sesije_radnik on rad_sesije (radnik);
