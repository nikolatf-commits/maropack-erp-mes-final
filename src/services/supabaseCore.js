import { supabase } from "../supabase.js";

export function isUuid(value) {
    return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export function normalizeTip(tip) {
    const t = String(tip || "folija").toLowerCase();
    if (t.includes("spul") || t.includes("špul")) return "spulna";
    if (t.includes("kes")) return "kesa";
    if (t.includes("fol")) return "folija";
    return "folija";
}

export function mapDbPonuda(p) {
    if (!p) return p;
    const podaci = p.podaci || {};
    return {
        ...podaci,
        ...p,
        broj: p.broj || podaci.broj,
        ponBr: p.broj || podaci.ponBr || podaci.broj,
        naziv: p.naziv || podaci.naziv || podaci.prod || podaci.proizvod,
        prod: podaci.prod || podaci.proizvod || p.naziv,
        proizvod: podaci.proizvod || podaci.prod || p.naziv,
        tip: normalizeTip(p.tip || podaci.tip || podaci.tip_proizvoda),
        tip_proizvoda: normalizeTip(p.tip || podaci.tip || podaci.tip_proizvoda),
        kol: p.kolicina ?? podaci.kol ?? podaci.kolicina,
        kolicina: p.kolicina ?? podaci.kolicina ?? podaci.kol,
        uk: p.cena_ukupno ?? podaci.uk,
        kupac: podaci.kupac || podaci.klijent || p.kupac || "",
        mats: podaci.mats || podaci.struktura || podaci.specifikacija || [],
        res: podaci.res || podaci.rezultat || null,
        nap: p.napomena || podaci.nap || podaci.napomena || "",
    };
}

// Rekonstrukcija „lakih" parametara iz alias polja (p_*) kad se lista učita BEZ teškog
// `parametri` (ceo templejt se vuče tek pri otvaranju naloga). Zadržava samo polja koja
// lista koristi (čeka materijal, slojevi, izvor, broj ponude, datum isporuke).
function reconLakiParametri(n) {
    if (!n) return null;
    if (n.p_delimican === undefined && n.p_nedodeljeni === undefined && n.p_izvor === undefined
        && n.p_ponuda_broj === undefined && n.p_datum_isporuke === undefined
        && n.p_kreirao_ime === undefined && n.p_kreirao === undefined
        && n.p_napravio === undefined && n.p_kreirao_korisnik === undefined) return null;
    const lp = {};
    if (n.p_delimican != null) lp.delimican_materijal = n.p_delimican;
    if (n.p_nedodeljeni != null) lp.nedodeljeni_slojevi = n.p_nedodeljeni;
    if (n.p_izvor != null) lp.izvor = n.p_izvor;
    if (n.p_ponuda_broj != null) lp.ponuda_broj = n.p_ponuda_broj;
    if (n.p_datum_isporuke != null) lp.datum_isporuke = n.p_datum_isporuke;
    // KO JE KREIRAO NALOG — ime se čuvalo u `parametri`, pa mora i u laka polja (inače „nestane").
    if (n.p_kreirao_ime != null) lp.kreirao_ime = n.p_kreirao_ime;
    if (n.p_kreirao != null) lp.kreirao = n.p_kreirao;
    if (n.p_napravio != null) lp.napravio = n.p_napravio;
    if (n.p_kreirao_korisnik != null) lp.kreirao_korisnik = n.p_kreirao_korisnik;
    return lp;
}

export function mapDbNalog(n) {
    if (!n) return n;
    const parametri = n.parametri || n.podaci || reconLakiParametri(n) || {};
    const opParams = n.parametri_operacije || {};
    const podaci = { ...parametri, ...opParams };
    const master = n.master_nalog || podaci.master_nalog || null;
    return {
        ...podaci,
        ...n,
        parametri: n.parametri || parametri,  // izloži (laka ili puna) parametre da ih lista čita (kreator, čeka materijal, slojevi…)
        broj_naloga: n.broj_naloga || n.broj || podaci.broj_naloga || podaci.ponBr,
        ponBr: n.broj_naloga || n.pon_br || podaci.ponBr || n.broj,
        pon_br: n.pon_br || podaci.ponBr || n.broj_naloga,
        glavni_nalog_id: n.glavni_nalog_id || podaci.glavni_nalog_id,
        master_nalog_id: n.glavni_nalog_id || n.master_nalog_id || podaci.master_nalog_id,
        master_broj: master?.broj || podaci.master_broj || podaci.ponBr || n.broj_naloga || n.broj,
        naziv: n.naziv || podaci.naziv || podaci.operacija,
        operacija: podaci.operacija || n.tip_naloga || n.naziv,
        tip: normalizeTip(n.tip_proizvoda || n.tip || podaci.tip || podaci.tip_proizvoda),
        tip_proizvoda: normalizeTip(n.tip_proizvoda || n.tip || podaci.tip || podaci.tip_proizvoda),
        tip_naloga: n.tip_naloga || podaci.tip_naloga || podaci.vrsta || podaci.operacija,
        vrsta: n.tip_naloga || podaci.vrsta || podaci.operacija,
        status: n.status || podaci.status || "ceka",
        redosled: n.redosled ?? podaci.redosled,
        kol: n.kolicina ?? podaci.kol ?? podaci.kolicina,
        kolicina: n.kolicina ?? podaci.kolicina ?? podaci.kol,
        prod: n.proizvod || podaci.prod || podaci.proizvod || podaci.naziv || n.naziv || "",
        proizvod: n.proizvod || podaci.proizvod || podaci.prod || podaci.naziv || n.naziv || "",
        kupac: n.kupac || podaci.kupac || podaci.klijent || "",
        mats: podaci.mats || n.materijali_struktura || podaci.struktura || podaci.specifikacija || [],
        struktura: podaci.struktura || podaci.mats || n.materijali_struktura || [],
        res: podaci.res || podaci.rezultat || n.rezultati || null,
        qr_kod: n.qr_code || n.qr_kod || podaci.qr_kod || podaci.qr_code,
        product_master_id: n.product_master_id || podaci.product_master_id,
        template_id: n.template_id || podaci.template_id,
        template_version: n.template_version || podaci.template_version,
        kalkulacija_id: n.kalkulacija_id || podaci.kalkulacija_id,
        ponuda_id: n.ponuda_id || podaci.ponuda_id,
        master_nalog: master,
    };
}

export function mapDbMaster(m, nalozi = []) {
    if (!m) return m;
    const podaci = m.parametri || m.podaci || reconLakiParametri(m) || {};
    const mappedNalozi = nalozi.filter((n) => String(n.glavni_nalog_id || n.master_nalog_id) === String(m.id));
    return {
        ...podaci,
        ...m,
        parametri: m.parametri || podaci,  // izloži (laka ili puna) parametre da ih lista čita (kreator, čeka materijal…)
        id: m.id,
        broj: m.broj || m.broj_naloga || podaci.broj || podaci.ponBr,
        broj_naloga: m.broj_naloga || m.broj || podaci.broj_naloga || podaci.ponBr,
        ponBr: m.broj_naloga || m.broj || podaci.ponBr,
        master_nalog_id: m.id,
        master_broj: m.broj_naloga || m.broj || podaci.master_broj,
        naziv: m.naziv || podaci.naziv || podaci.prod || podaci.proizvod,
        prod: m.proizvod || podaci.prod || podaci.proizvod || m.naziv,
        proizvod: m.proizvod || podaci.proizvod || podaci.prod || m.naziv,
        tip: normalizeTip(m.tip_proizvoda || m.tip || podaci.tip || podaci.tip_proizvoda),
        tip_proizvoda: normalizeTip(m.tip_proizvoda || m.tip || podaci.tip || podaci.tip_proizvoda),
        kol: m.kolicina ?? podaci.kol ?? podaci.kolicina,
        kolicina: m.kolicina ?? podaci.kolicina ?? podaci.kol,
        kupac: m.kupac || podaci.kupac || podaci.klijent || "",
        mats: podaci.mats || m.materijali_struktura || podaci.struktura || [],
        struktura: podaci.struktura || podaci.mats || m.materijali_struktura || [],
        res: m.rezultati || podaci.res || podaci.rezultat || null,
        product_master_id: m.product_master_id || podaci.product_master_id,
        template_id: m.template_id || podaci.template_id,
        template_version: m.template_version || podaci.template_version,
        ponuda_id: m.ponuda_id || podaci.ponuda_id,
        nalozi: mappedNalozi,
    };
}

export function mapDbRolna(r) {
    if (!r) return r;
    const vrsta = r.vrsta || r.tip || r.materijal || '';
    const oznaka = r.oznaka_materijala || r.oznaka || '';
    return {
        ...r,
        qr: r.qr_code || r.br_rolne || r.broj_rolne || String(r.id || ''),
        br_rolne: r.br_rolne || r.qr_code || String(r.id || ''),
        vrsta,
        pod_vrsta: r.pod_vrsta || '',
        oznaka_materijala: oznaka,
        komercijalnaOznaka: oznaka,
        materijal: vrsta,
        proizvodjac: r.proizvodjac || r.dobavljac || '',
        debljina: r.deb ?? r.debljina ?? 0,
        duzina: r.metraza_ost ?? r.metraza ?? r.duzina ?? 0,
        kg: r.kg_neto ?? r.kg_bruto ?? r.kg ?? 0,
        datum: r.datum_prijema || r.datum || r.created_at || '',
        datum_ulaza: r.datum_prijema || r.datum || r.created_at || '',
        datum_proizvodnje: r.datum_proizvodnje || '',
    };
}

// Otporno čitanje jedne tabele: ako tabela/kolona fali, vraća [] umesto da sruši sve.
// PAGINACIJA: PostgREST vraća najviše 1000 redova po upitu. Bez ovoga je `magacin`
// (1151 reda) tiho sečen na 1000 — isti bag koji je u prikazu rolni davao 725 umesto 835.
async function safeSelect(table, orderCol = "created_at") {
    const PAGE = 1000;
    const svi = [];
    let redosled = true; // prvo probamo sa order-om, pa bez njega ako kolona ne postoji

    for (let od = 0; ; od += PAGE) {
        let q = supabase.from(table).select("*");
        if (redosled && orderCol) q = q.order(orderCol, { ascending: false });

        let { data, error } = await q.range(od, od + PAGE - 1);

        if (error && redosled) {
            // Verovatno tabela nema tu kolonu za sortiranje — probaj bez order-a.
            redosled = false;
            const retry = await supabase.from(table).select("*").range(od, od + PAGE - 1);
            data = retry.data; error = retry.error;
        }
        if (error) {
            console.warn(`fetchCoreData: tabela "${table}" — ${error.message}`);
            return svi;
        }
        if (!data || data.length === 0) break;

        svi.push(...data);
        if (data.length < PAGE) break;
        if (od > 100000) break; // sigurnosna kočnica
    }
    return svi;
}

// BRZO ČITANJE: samo redovi noviji od `months` meseci (po created_at). Koristi se za
// nalog-tabele (radni_nalozi, operativni_nalozi) na početnom učitavanju, da se ne vuče
// cela istorija. VAŽNO: skraćuje po DATUMU KREIRANJA — sve operacije jednog naloga su
// kreirane zajedno, pa se nalog povlači ceo (napredak „x/y" ostaje tačan), a aktivni
// nalog iz prošle godine ostaje (mlađi je od prozora). Ako kolona/filter ne radi ili
// upit padne, BEZBEDNO se vraća na pun safeSelect (ništa se ne gubi).
async function safeSelectRecent(table, months, cols = "*") {
    const cutoff = new Date();
    cutoff.setMonth(cutoff.getMonth() - (Number(months) || 18));
    const cutoffIso = cutoff.toISOString();
    const PAGE = 1000;
    const svi = [];
    for (let od = 0; ; od += PAGE) {
        const { data, error } = await supabase.from(table).select(cols)
            .gte("created_at", cutoffIso).order("created_at", { ascending: false })
            .range(od, od + PAGE - 1);
        if (error) {
            console.warn(`fetchCoreData: skraćeno čitanje "${table}" (lake kolone) nije uspelo (${error.message}) → pun select.`);
            return await safeSelect(table); // fallback: pun skup, nikad prazno zbog greške
        }
        if (!data || data.length === 0) break;
        svi.push(...data);
        if (data.length < PAGE) break;
        if (od > 100000) break;
    }
    return svi;
}

// LAKO ČITANJE SAMO ODREĐENIH KOLONA (bez datumskog filtera): učita CELU tabelu,
// ali samo navedene (lake) kolone — da se NE vuče teški JSON (npr. ceo templejt proizvoda).
// Ako upit padne (npr. kolona ne postoji), BEZBEDNO se vraća na pun safeSelect — ništa se ne gubi.
async function safeSelectLight(table, cols) {
    const PAGE = 1000;
    const svi = [];
    for (let od = 0; ; od += PAGE) {
        const { data, error } = await supabase.from(table).select(cols)
            .order("created_at", { ascending: false })
            .range(od, od + PAGE - 1);
        if (error) {
            console.warn(`fetchCoreData: lako čitanje "${table}" (lake kolone) nije uspelo (${error.message}) → pun select.`);
            return await safeSelect(table); // fallback: pun skup, nikad prazno zbog greške
        }
        if (!data || data.length === 0) break;
        svi.push(...data);
        if (data.length < PAGE) break;
        if (od > 100000) break;
    }
    return svi;
}

export async function fetchCoreData(opts = {}) {
    // Izvor istine = živa baza (RolneWarehouseEngine šema).
    // opts.recentMonths (npr. 18) → nalog-tabele se učitavaju SAMO za skorašnji prozor
    // (brzo prvo učitavanje). Bez njega → pun skup (istorija/finansije/arhiva).
    const rm = opts && opts.recentMonths ? opts.recentMonths : null;
    // LAKE KOLONE: lista/plan ne vuku teški `parametri`/`rezultati` (ceo templejt), nego samo polja
    // koja lista koristi + par „lakih" delova parametara (čeka materijal, slojevi, izvor, ponuda, rok).
    // Ceo templejt se čita tek kad otvoriš nalog (PregledNalogaPRO sam dovuče pune podatke).
    const OPER_LIGHT = "id, glavni_nalog_id, broj_naloga, tip_proizvoda, tip_naloga, naziv, kupac, proizvod, status, redosled, created_by, start_time, end_time, radnik, napomena, created_at, updated_at, product_master_id, template_id, template_version, kalkulacija_id, ponuda_id, masina, start_ts, stop_ts, pauza_ts, uradjeno, skart, materijal_poslat, materijal_poslat_ts, materijal_poslat_ko, kreirao_ime, kreirao_user_id, rok_isporuke, skart_jed, uradjeno_jed, p_delimican:parametri->delimican_materijal, p_nedodeljeni:parametri->nedodeljeni_slojevi, p_izvor:parametri->>izvor, p_ponuda_broj:parametri->>ponuda_broj, p_datum_isporuke:parametri->>datum_isporuke, p_kreirao_ime:parametri->>kreirao_ime, p_kreirao:parametri->>kreirao, p_napravio:parametri->>napravio, p_kreirao_korisnik:parametri->>kreirao_korisnik";
    const RADNI_LIGHT = "id, broj_naloga, tip_proizvoda, kalkulacija_id, kupac, naziv, proizvod, status, created_by, created_at, updated_at, product_master_id, template_id, template_version, ponuda_id, kalkulacija_ref, kreirao_ime, kreirao_user_id, rok_isporuke, p_delimican:parametri->delimican_materijal, p_nedodeljeni:parametri->nedodeljeni_slojevi, p_izvor:parametri->>izvor, p_ponuda_broj:parametri->>ponuda_broj, p_datum_isporuke:parametri->>datum_isporuke, p_kreirao_ime:parametri->>kreirao_ime, p_kreirao:parametri->>kreirao, p_napravio:parametri->>napravio, p_kreirao_korisnik:parametri->>kreirao_korisnik";
    const selRadni = rm ? safeSelectRecent("radni_nalozi", rm, RADNI_LIGHT) : safeSelect("radni_nalozi");
    const selOper = rm ? safeSelectRecent("operativni_nalozi", rm, OPER_LIGHT) : safeSelect("operativni_nalozi");
    // PROIZVODI (Product Master): lista u App-u koristi samo laka polja + `res` (cena/1000m).
    // Ceo (ogroman) templejt se ne vuče na startu — dovlači se po `id` tek kad otvoriš proizvod.
    // Ovo je bio NAJTEŽI upit (SELECT * do 1000 proizvoda sa punim templejtom → ~26s).
    // VAŽNO: NE vučemo `res` (ceo templejt sa base64 slikama) za 1000 proizvoda — to je pravilo
    // „canceling statement due to statement timeout" i ~20s učitavanja. Pun templejt se dovlači po ID-u
    // tek kad otvoriš proizvod. (Cena-badge koja je čitala res.k1 se jednostavno ne prikaže u listi.)
    const PROIZVODI_LIGHT = "id, naziv, tip, kupac, sku, template_id, template_version, product_master_id, created_at, sir, status, materijali_struktura, mats";
    // STARA tabela `masine` se više NE koristi (park mašina je u `masine_app`, čita ga erpMesCore).
    // Njen rezultat (db.masine) se nigde ne čita, pa je ne učitavamo (bio je ~7s suvišnog tereta).
    const [proizvodi, ponude, naloziRaw, glavniRaw, operativniRaw, magacinRaw, masine, radnici, sesije, qc] = await Promise.all([
        safeSelectLight("proizvodi", PROIZVODI_LIGHT),
        safeSelect("ponude"),
        safeSelect("nalozi"),
        selRadni,
        selOper,
        safeSelect("magacin"),
        Promise.resolve([]),            // stara `masine` tabela — preskočeno (koristi se `masine_app`)
        safeSelect("radnici"),
        safeSelect("mes_sesije"),
        safeSelect("qc_kontrole"),
    ]);

    // Novi izvor istine: radni_nalozi + operativni_nalozi.
    // Primarni izvor naloga je operativni_nalozi; stara tabela nalozi je samo kompatibilnost za migraciju.
    // Mapa: ponuda_id -> templejt (iz ponude.res.template). Tako nalog dobije folija podatke
    // i kad RPC ne kopira ceo templejt u sam nalog.
    const parseJ = (v, f) => { try { return typeof v === "string" ? JSON.parse(v) : (v || f); } catch { return f; } };
    const ponudaTpl = {};
    (ponude || []).forEach((p) => {
        if (p == null || p.id == null) return;
        const res = parseJ(p.res, {}) || {};
        const tpl = res.template || res.templejt || p.template || null;
        if (tpl) ponudaTpl[String(p.id)] = tpl;
    });
    const attachTpl = (n) => {
        if (!n) return n;
        const pid = String(n.ponuda_id ?? "");
        const tpl = pid && ponudaTpl[pid];
        if (!tpl) return n;
        const tdata = tpl.data || tpl;
        const folija = n.folija || (n.res && n.res.folija) || (tdata && tdata.folija) || tpl.folija || null;
        return {
            ...n,
            product_template: n.product_template || tpl,
            template: n.template || tpl,
            templateData: n.templateData || tdata,
            folija: folija || n.folija,
        };
    };

    const mappedOperativni = operativniRaw.map(mapDbNalog).map(attachTpl);
    const mappedNaloziStari = naloziRaw.map(mapDbNalog).map(attachTpl);
    const sviNalozi = mappedOperativni.length ? mappedOperativni : mappedNaloziStari;
    const mappedMasters = glavniRaw.map((m) => attachTpl(mapDbMaster(m, mappedOperativni)));

    return {
        proizvodi: proizvodi || [],
        ponude: (ponude || []).map(mapDbPonuda),
        nalozi: sviNalozi,
        master_nalozi: mappedMasters,
        rolne: (magacinRaw || []).map(mapDbRolna),
        masine: masine || [],
        radnici: radnici || [],
        production_sessions: sesije || [],
        qc_zapisnici: qc || [],
    };
}

export async function generateMasterFromPonuda(ponuda) {
    if (!ponuda?.id) {
        return { usedRpc: false, data: null, error: new Error("Ponuda nema id.") };
    }

    // Novi MAROPACK tok: ponude(bigint) -> radni_nalozi -> operativni_nalozi
    const { data, error } = await supabase.rpc("kreiraj_naloge_iz_ponude", { p_ponuda_id: ponuda.id });
    if (!error) return { usedRpc: true, data, error: null };

    // Kompatibilnost sa starom UUID RPC funkcijom ako postoji u nekoj bazi.
    if (isUuid(ponuda.id)) {
        const legacy = await supabase.rpc("generate_master_nalog_from_ponuda", { p_ponuda_id: ponuda.id });
        if (legacy.error) return { usedRpc: true, data: null, error: legacy.error };
        return { usedRpc: true, data: legacy.data, error: null };
    }

    return { usedRpc: true, data: null, error };
}