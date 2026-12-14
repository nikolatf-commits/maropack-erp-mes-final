import { supabase } from "./supabase.js";

export function safeNumber(value) {
    const n = Number.parseFloat(value);
    return Number.isFinite(n) ? n : 0;
}

export function formatNumber(value, suffix = "") {
    return `${Math.round(safeNumber(value)).toLocaleString("sr-RS")}${suffix}`;
}

export function normalizeText(value) {
    return String(value || "")
        .toLowerCase()
        .replaceAll("š", "s")
        .replaceAll("č", "c")
        .replaceAll("ć", "c")
        .replaceAll("ž", "z")
        .replaceAll("đ", "dj")
        .trim();
}

export function normalizeStatus(status) {
    return normalizeText(status);
}

// ─── Statusi ROLNI — identično kao u "Magacin rolni i materijala" ───────────
export function normalizeRollStatus(status) {
    const s = String(status || "").trim();
    const lower = s.toLowerCase();
    if (!s) return "dostupna";
    if (["na stanju", "dostupna", "available", "slobodna"].includes(lower)) return "dostupna";
    if (["rezervisano", "rezervisana", "reserved"].includes(lower)) return "rezervisana";
    if (["delimično rezervisano", "delimicno rezervisano", "delimično rezervisana", "delimicno rezervisana", "partially reserved"].includes(lower)) return "delimicno";
    if (["iskorišćeno", "iskorisceno", "potrošena", "potrosena", "potroseno", "potrošeno", "used"].includes(lower)) return "potrosena";
    if (["u proizvodnji", "u_proizvodnji", "proizvodnja", "wip"].includes(lower)) return "proizvodnja";
    if (["formatirana", "formatirano"].includes(lower)) return "formatirana";
    if (["blokirana", "blokirano"].includes(lower)) return "blokirana";
    return lower;
}
export function rolnaMetri(r) { return safeNumber(r?.metraza_ost ?? r?.duzina ?? r?.metraza); }
export function isRollOnStock(r) {
    return ["dostupna", "rezervisana", "delimicno", "formatirana"].includes(normalizeRollStatus(r?.status)) && rolnaMetri(r) > 0;
}
export function slobodnoNaRolni(r) { return Math.max(0, rolnaMetri(r) - safeNumber(r?.rezervisano)); }
export function rolnaVrednost(r) {
    return safeNumber(r?.vrednost) || (safeNumber(r?.kg_neto ?? r?.kg) * safeNumber(r?.cena_kg ?? r?.cenaKg));
}

export function getDateValue(row) {
    return row?.created_at || row?.datum_kreiranja || row?.datum || row?.date || null;
}

export function isFinishedStatus(status) {
    const s = normalizeStatus(status);
    // "stiglo iz štamparije" = štampa je gotova (materijal se vratio) → tretira se kao ZAVRŠENO
    // (isto kao u App.jsx i MachineSchedulerPRO). Bez ovoga nalog sa štampom se vodi kao aktivan.
    if (s.indexOf("stiglo") >= 0) return true;
    return ["zavrseno", "zavrsen", "gotovo", "uradjeno", "zavrsena", "zatvoreno", "zatvoren"].includes(s);
}

export function isCancelledStatus(status) {
    const s = normalizeStatus(status);
    return ["otkazano", "stornirano", "storno"].includes(s);
}

export function isPausedStatus(status) {
    const s = normalizeStatus(status);
    return ["pauza", "stop", "stopirano", "ceka", "ceka materijal", "cekamaterijal"].includes(s);
}

export function isActiveStatus(status) {
    return !isFinishedStatus(status) && !isCancelledStatus(status);
}

export function rangeToDays(range) {
    if (range === "today" || range === "danas") return 1;
    if (range === "week" || range === "nedelja") return 7;
    if (range === "month" || range === "mesec") return 30;
    const parsed = parseInt(range, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 30;
}

export function dateDaysAgo(days) {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - (rangeToDays(days) - 1));
    return d;
}

// Magacin se učitava PAGINIRANO — Supabase inače vrati najviše 1000 redova,
// pa bi statistika bila odsečena (i razlikovala se od ekrana Magacin).
async function ucitajSveRolne() {
    const PAGE = 1000;
    let od = 0, sve = [];
    for (let i = 0; i < 50; i++) {
        const { data, error } = await supabase.from("magacin").select("id, tip, status, metraza, metraza_ost, kg_neto, kg_bruto, rezervisano, cena_kg, vrednost").range(od, od + PAGE - 1);
        if (error) throw error;
        const deo = data || [];
        sve = sve.concat(deo);
        if (deo.length < PAGE) break;
        od += PAGE;
    }
    return sve;
}

// Glavni nalozi se učitavaju SVI (paginirano) — „Ukupno naloga" i „Završeno" su UKUPNI
// brojači, ne smeju da zavise od 30-dnevnog prozora. Period se primenjuje samo na grafik
// (prepareNaloziPoDanima sam prozorira dane) i na aktivnosti/rad/zastoje.
// LAGANA polja glavnih naloga — BEZ teškog `parametri`/`res` (u njima je pun snimak templejta,
// najveći teret). Količina se izvlači iz parametri kroz JSON put (lagano), a kg/m se računa iz
// `materijali_struktura` + širine (kgPoMetruNaloga već ima te fallback-ove). Ako neka kolona
// ne postoji u šemi, ceo upit pada na "*" (staro ponašanje), pa ekran ne puca.
const NAL_COLS = "id, broj_naloga, broj, master_broj, kupac, proizvod, naziv, status, created_at, datum, rok, tip, tip_proizvoda, sir, sirina, uradjeno, proizvedeno, cena, cena_ukupno, ukupno, vrednost, kreirao_ime, kol, kolicina, metraza, materijali_struktura, mats, porucena_kolicina:parametri->>porucena_kolicina, kolicina_za_rad:parametri->>kolicina_za_rad, metraza_maticne:parametri->>metraza_maticne";

async function ucitajSveNaloge() {
    const PAGE = 1000;
    let od = 0, sve = [], cols = NAL_COLS, light = true;
    for (let i = 0; i < 50; i++) {
        let r = await supabase.from("radni_nalozi").select(cols).order("created_at", { ascending: false }).range(od, od + PAGE - 1);
        if (r.error && light) { light = false; cols = "*"; r = await supabase.from("radni_nalozi").select("*").order("created_at", { ascending: false }).range(od, od + PAGE - 1); }
        if (r.error) throw r.error;
        let deo = r.data || [];
        // vrati „parametri" kao mali objekat sa količinom (da kolicinaNaloga i dalje radi bez teškog templejta)
        if (light) deo = deo.map((x) => ({ ...x, parametri: { porucena_kolicina: x.porucena_kolicina, kolicina_za_rad: x.kolicina_za_rad, metraza_maticne: x.metraza_maticne } }));
        sve = sve.concat(deo);
        if (deo.length < PAGE) break;
        od += PAGE;
    }
    return sve;
}

// Laka polja operacija koja dashboard stvarno koristi — BEZ teškog `parametri`
// (u parametri se čuva pun snimak templejta po svakoj operaciji = najveći teret).
const OPER_COLS = "id, glavni_nalog_id, broj_naloga, broj, tip_naloga, status, redosled, start_ts, stop_ts, uradjeno, uradjeno_jed, skart, skart_jed, radnik, masina, proizvod, naziv, kupac, kreirao, kreirao_ime, kreirao_korisnik, napravio, created_at";

async function ucitajOperacije(masterIds) {
    if (!masterIds.length) return [];
    const CH = 200;
    // Probaj laka polja; ako neka kolona ne postoji u šemi, padni na "*" (kao ranije).
    let cols = OPER_COLS;
    try {
        const probe = await supabase.from("operativni_nalozi").select(OPER_COLS).limit(1);
        if (probe.error) cols = "*";
    } catch (e) { cols = "*"; }
    let sve = [];
    for (let i = 0; i < masterIds.length; i += CH) {
        const { data, error } = await supabase
            .from("operativni_nalozi").select(cols).in("glavni_nalog_id", masterIds.slice(i, i + CH));
        if (error) throw error;
        sve = sve.concat(data || []);
    }
    return sve;
}

// Potrošnja materijala po nalogu: iz materijal_stavke (rezervisano/izdato) + iz magacina (iskorišćene rolne).
async function ucitajPotrosnju(brojevi) {
    const stavke = [], iskRolne = [];
    try {
        const CH = 150;
        for (let i = 0; i < brojevi.length; i += CH) {
            const { data } = await supabase.from("materijal_stavke")
                .select("nalog_ref, alocirano_m, izdato_m, otpad_m").in("nalog_ref", brojevi.slice(i, i + CH));
            if (data && data.length) stavke.push(...data);
        }
    } catch (e) { /* materijal_stavke možda nije dostupna */ }
    try {
        const PAGE = 1000;
        for (let od = 0; od < 60000; od += PAGE) {
            const { data } = await supabase.from("magacin")
                .select("dodeljeno_nalogu, metraza, metraza_ost, kg_neto, kg_bruto, status")
                .not("dodeljeno_nalogu", "is", null).range(od, od + PAGE - 1);
            if (!data || !data.length) break;
            iskRolne.push(...data);
            if (data.length < PAGE) break;
        }
    } catch (e) { /* magacin skeniranje nije prošlo */ }
    return { stavke, iskRolne };
}

// ── KEŠ rezultata dashboarda ──────────────────────────────────────────────
// Dashboard PRO, Menadžerski i Finansije zovu isti loadDashboardData. Bez keša svako
// otvaranje/prebacivanje ponovo povuče SVE naloge + operacije + magacin (sekunde).
// Keš: isti period → vraća odmah (kratak TTL), paralelni pozivi dele isti upit.
// Poništava se na „maropack:nalozi-changed" i na force (ručni/realtime refresh).
let _dashCache = { key: null, ts: 0, data: null, inflight: null };
const _DASH_TTL = 60000;   // 60 s
export function invalidateDashboardCache() { _dashCache = { key: null, ts: 0, data: null, inflight: null }; }
if (typeof window !== "undefined") { try { window.addEventListener("maropack:nalozi-changed", invalidateDashboardCache); } catch (e) { } }

export async function loadDashboardData(timeRange = 30, force = false) {
    const key = String(rangeToDays(timeRange));
    const now = Date.now();
    if (!force) {
        if (_dashCache.key === key && _dashCache.data && (now - _dashCache.ts) < _DASH_TTL) return _dashCache.data;
        if (_dashCache.key === key && _dashCache.inflight) return _dashCache.inflight;
    }
    const p = _loadDashboardDataRaw(timeRange).then(
        (data) => { _dashCache = { key, ts: Date.now(), data, inflight: null }; return data; },
        (err) => { if (_dashCache.key === key) _dashCache.inflight = null; throw err; }
    );
    _dashCache = { key, ts: 0, data: (_dashCache.key === key ? _dashCache.data : null), inflight: p };
    return p;
}

async function _loadDashboardDataRaw(timeRange = 30) {
    const days = rangeToDays(timeRange);
    const cutoffDate = dateDaysAgo(days);

    // GLAVNI nalozi = radni_nalozi (tabela "nalozi" ne postoji u ovom sistemu).
    // Učitavaju se SVI (ne filtrirani po datumu) da bi „Ukupno naloga"/„Završeno" bili tačni.
    const [sviMasteriRaw, magZbirRes, rolne, aktivnostiRes] = await Promise.all([
        ucitajSveNaloge(),
        supabase.from("v_magacin_zbir").select("*").maybeSingle(),   // agregat magacina — 1 red (brzo)
        ucitajSveRolne(),                                            // slim kolone, za per-tip prikaz
        supabase.from("nalog_aktivnosti").select("*").gte("created_at", cutoffDate.toISOString()).order("created_at", { ascending: false })
    ]);

    if (aktivnostiRes.error) throw aktivnostiRes.error;

    // Period-ograničeni upiti (rad/zastoji/sesije) NE zavise od masters/operacija —
    // pokreni ih ODMAH da teku paralelno sa učitavanjem operacija i potrošnje (kraće ukupno čekanje).
    const periodPromise = (async () => {
        let rad = [], zastojiProd = [], radSesije = [];
        try {
            const [radRes, zastRes, sesRes] = await Promise.all([
                supabase.from("operativni_nalozi")
                    .select(OPER_COLS)
                    .eq("status", "zavrseno")
                    .or(`stop_ts.gte.${cutoffDate.toISOString()},and(stop_ts.is.null,created_at.gte.${cutoffDate.toISOString()})`)
                    .order("created_at", { ascending: false }),
                supabase.from("nalog_zastoji").select("*").gte("start_ts", cutoffDate.toISOString())
                    .order("start_ts", { ascending: false }),
                supabase.from("rad_sesije").select("*").gte("start_ts", cutoffDate.toISOString())
                    .order("start_ts", { ascending: false }),
            ]);
            if (radRes.error) {
                try {
                    const r2 = await supabase.from("operativni_nalozi").select("*")
                        .eq("status", "zavrseno")
                        .or(`stop_ts.gte.${cutoffDate.toISOString()},and(stop_ts.is.null,created_at.gte.${cutoffDate.toISOString()})`)
                        .order("created_at", { ascending: false });
                    if (!r2.error) rad = r2.data || [];
                } catch (e) { /* ostaje prazno */ }
            } else rad = radRes.data || [];
            if (!zastRes.error) zastojiProd = zastRes.data || [];
            if (sesRes && !sesRes.error) radSesije = sesRes.data || [];
        } catch (e) { console.warn("Dashboard: praćenje rada nije učitano -", e.message); }
        return { rad, zastojiProd, radSesije };
    })();

    const sviMasteri = sviMasteriRaw || [];
    const operacije = await ucitajOperacije(sviMasteri.map((n) => n.id).filter(Boolean));

    // Nalog je STVARAN samo ako ima svoje operacije. Glavni nalog bez ijedne operacije
    // je ostatak nepotpunog brisanja (RLS obriše operacije, a master ostane) — takav
    // nalog se ne vidi ni na ekranu "Glavni nalozi", pa ga ni dashboard ne broji.
    const saOperacijama = new Set(operacije.map((o) => o.glavni_nalog_id));
    const nalozi = sviMasteri.filter((n) => saOperacijama.has(n.id));
    const siroci = sviMasteri.length - nalozi.length;

    // Potrošnja materijala po nalogu (za pravu "uzeto sa rolni" — m i kg).
    const brojeviNaloga = nalozi.map((n) => String(n.broj_naloga || n.broj || "").trim()).filter(Boolean);
    let stavke = [], iskRolne = [];
    try { const p = await ucitajPotrosnju(brojeviNaloga); stavke = p.stavke; iskRolne = p.iskRolne; } catch (e) { console.warn("Dashboard: potrošnja materijala nije učitana -", e.message); }
    if (siroci > 0) console.warn(`Dashboard: ${siroci} glavnih naloga bez operacija (ostatak brisanja) — ne broje se.`);

    // PRAVI izvor rada: radnički ekran (RadnikOperacija) piše u operativni_nalozi i
    // nalog_zastoji — NE u pracenje_rada/proizvodnja_zastoji (te su prazne). Zato dashboard
    // čita: završene operacije (operativni_nalozi.status=zavrseno) + zastoje (nalog_zastoji).
    const { rad, zastojiProd, radSesije } = await periodPromise;

    return {
        nalozi,
        siroci,
        operacije,
        rolne: rolne || [],
        magacinZbir: (magZbirRes && magZbirRes.data) || null,
        aktivnosti: aktivnostiRes.data || [],
        rad,
        zastojiProd,
        radSesije,
        stavke,
        iskRolne,
        proizvodi: []
    };
}

// Status glavnog naloga se izvodi iz njegovih OPERACIJA:
//  • završen  = ima operacije i sve su završene
//  • aktivan  = nije završen i nije otkazan
export function statusNaloga(nalog, operacijeNaloga) {
    const ops = operacijeNaloga || [];
    if (isCancelledStatus(nalog?.status)) return "otkazan";
    if (ops.length && ops.every((o) => isFinishedStatus(o.status))) return "zavrsen";
    if (isFinishedStatus(nalog?.status)) return "zavrsen";
    return "aktivan";
}

export function grupisiOperacije(operacije = []) {
    const map = new Map();
    operacije.forEach((o) => {
        const k = o.glavni_nalog_id;
        if (!k) return;
        if (!map.has(k)) map.set(k, []);
        map.get(k).push(o);
    });
    return map;
}

// ── RAZREŠIVAČ IMENA KORISNIKA ───────────────────────────────────────────────
// Svuda gde se vidi „ko je radio" treba IME, ne email ni „nepoznati".
// Poznati korisnici (email → ime). Dopunjuje se iz baze preko setKorisniciImena().
export const KORISNICI_IME = {
    "admin@maropack.rs": "Admin",
    "dunja@maropack.rs": "Dunja",
    "milan@maropack.rs": "Milan",
    "tihana@maropack.rs": "Tihana",
    "jovana@maropack.rs": "Jovana",
    "jelena@maropack.rs": "Jelena",
    "bojan@maropack.rs": "Bojan",
    "magacin@maropack.rs": "Đorđe",
    "magacin2@maropack.rs": "Mirza",
    "magacin3@maropack.rs": "Dejan",
};
let _dynKorisnici = {};   // email/username → ime (iz baze korisnika)
export function setKorisniciImena(mapObj) {
    const m = {};
    Object.keys(mapObj || {}).forEach((k) => { if (k) m[String(k).trim().toLowerCase()] = mapObj[k]; });
    _dynKorisnici = m;
}
// Pretvori bilo šta (email, username, ime) u ČITLJIVO IME.
export function imeKorisnika(x) {
    const s = String(x == null ? "" : x).trim();
    if (!s) return "";
    const low = s.toLowerCase();
    if (_dynKorisnici[low]) return _dynKorisnici[low];
    if (KORISNICI_IME[low]) return KORISNICI_IME[low];
    if (s.indexOf("@") < 0) return s;                 // nije email → verovatno već ime
    const local = low.split("@")[0];
    if (_dynKorisnici[local]) return _dynKorisnici[local];
    if (KORISNICI_IME[local + "@maropack.rs"]) return KORISNICI_IME[local + "@maropack.rs"];
    // email bez poklapanja → lokalni deo, lepo formatiran (nikad pun email)
    return local.replace(/[._-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function getWorkerName(a) {
    const raw = a?.radnik_ime || a?.radnik || a?.operator || a?.worker || a?.user_name || "";
    return imeKorisnika(raw) || "Nepoznato";
}

export function getOrderNumber(n) {
    return n?.ponbr || n?.ponBr || n?.broj_naloga || n?.broj || n?.id || "N/A";
}

export function getProductName(n) {
    return n?.prod || n?.proizvod || n?.naziv || n?.naziv_proizvoda || "Ostalo";
}

// Poručena količina naloga — pravi izvor je parametri.porucena_kolicina (direktna polja su rezerva).
export function kolicinaNaloga(n) {
    return safeNumber(n?.kol ?? n?.kolicina ?? n?.metraza ?? n?.parametri?.porucena_kolicina ?? n?.parametri?.kolicina_za_rad);
}

// „Proizvedeno" za nalog = izlaz POSLEDNJE operacije (po redosledu), NE zbir svih operacija —
// inače se ista količina broji više puta (nalog sa 4 operacije bi dao 300–400%).
export function finalnoUradjeno(ops = []) {
    if (!ops.length) return 0;
    const s = [...ops].sort((a, b) => safeNumber(a.redosled) - safeNumber(b.redosled));
    for (let i = s.length - 1; i >= 0; i--) {
        const u = safeNumber(s[i].uradjeno);
        if (u > 0) return u;
    }
    return 0;
}

export function calculateDashboardKPIs(data = {}) {
    const nalozi = data.nalozi || [];
    const rolne = data.rolne || [];
    const aktivnosti = data.aktivnosti || [];

    const opMap = grupisiOperacije(data.operacije || []);
    const stanjeNaloga = new Map(nalozi.map(n => [n.id, statusNaloga(n, opMap.get(n.id))]));

    const ukupnoNaloga = nalozi.length;
    const zavrseniNalozi = nalozi.filter(n => stanjeNaloga.get(n.id) === "zavrsen").length;
    const aktivniNalozi = nalozi.filter(n => stanjeNaloga.get(n.id) === "aktivan").length;
    const kasniNalozi = nalozi.filter(n => {
        if (stanjeNaloga.get(n.id) !== "aktivan") return false;
        const d = getDateValue(n);
        if (!d) return false;
        const dt = new Date(d);
        if (Number.isNaN(dt.getTime())) return false;
        return (Date.now() - dt.getTime()) / 86400000 > 7;
    }).length;

    const kolNaloga = (n) => kolicinaNaloga(n);
    const ukupnaKolicina = nalozi.reduce((s, n) => s + kolNaloga(n), 0);
    // Proizvedeno = izlaz POSLEDNJE operacije po nalogu (ne zbir svih operacija — inače >100%).
    const proizvedenoIzNaloga = nalozi.reduce((s, n) => {
        const ops = opMap.get(n.id) || [];
        return s + (ops.length ? finalnoUradjeno(ops) : safeNumber(n.uradjeno || n.proizvedeno));
    }, 0);
    const proizvedenoIzAktivnosti = aktivnosti.reduce((s, a) => s + safeNumber(a.kolicina || a.uradjeno || a.proizvedeno), 0);
    const proizvedeno = proizvedenoIzNaloga || proizvedenoIzAktivnosti;

    const vrednostNaloga = nalozi.reduce((s, n) => {
        const cena = safeNumber(n.cena || n.cena_ukupno || n.ukupno || n.vrednost);
        const kol = kolNaloga(n);
        if (safeNumber(n.ukupno) > 0) return s + safeNumber(n.ukupno);
        return s + cena * kol;
    }, 0);

    // Magacin: PRVO iz agregatnog pogleda v_magacin_zbir (1 red, brzo, skalira na 2000+);
    // ako pogleda nema (npr. nije kreiran), fallback na sabiranje po učitanim rolnama.
    const mz = data.magacinZbir || null;
    let ukupnoRolni, rolneNaStanju, ukupnoMetara, slobodnoMetara, ukupnoKg, vrednostMagacina;
    if (mz) {
        ukupnoRolni = rolneNaStanju = safeNumber(mz.rolni_na_stanju);
        ukupnoMetara = safeNumber(mz.ukupno_metara);
        slobodnoMetara = safeNumber(mz.slobodno_metara);
        ukupnoKg = safeNumber(mz.ukupno_kg);
        vrednostMagacina = safeNumber(mz.vrednost);
    } else {
        const naStanjuRolne = rolne.filter(isRollOnStock);
        ukupnoRolni = rolneNaStanju = naStanjuRolne.length;
        ukupnoMetara = naStanjuRolne.reduce((s, r) => s + rolnaMetri(r), 0);
        slobodnoMetara = naStanjuRolne.reduce((s, r) => s + slobodnoNaRolni(r), 0);
        ukupnoKg = naStanjuRolne.reduce((s, r) => s + safeNumber(r.kg_neto ?? r.kg ?? r.tezina), 0);
        vrednostMagacina = naStanjuRolne.reduce((s, r) => s + rolnaVrednost(r), 0);
    }
    const ukupnaVrednost = vrednostMagacina;

    // nalog_aktivnosti je obično PRAZNA → stvaran rad je u operativni_nalozi (data.rad).
    // Ako nema aktivnosti, broji radnike i aktivnosti iz rada (isto kao Menadžerski dashboard).
    const rad = data.rad || [];
    const ukupnoAktivnosti = aktivnosti.length || rad.length;
    const radniciSet = new Set(aktivnosti.map(getWorkerName).filter(n => n && n !== "Nepoznato"));
    if (radniciSet.size === 0) {
        rad.forEach(r => { const ime = normalizeText(r.radnik); if (ime) radniciSet.add(ime); });
    }
    const aktivniRadnici = radniciSet.size;

    const ukupnoZastoja = aktivnosti.filter(a => {
        const s = normalizeStatus(a.status || a.tip || a.vrsta);
        return s.includes("zastoj") || s.includes("kvar") || s.includes("pauza");
    }).length;

    const stopaIzvrsenja = ukupnaKolicina > 0 ? Math.min(100, (proizvedeno / ukupnaKolicina) * 100).toFixed(1) : 0;
    const iskoriscenjeMagacina = ukupnoRolni > 0 ? ((rolneNaStanju / ukupnoRolni) * 100).toFixed(1) : 0;
    const prosecnaVrednost = ukupnoNaloga > 0 ? (vrednostNaloga / ukupnoNaloga).toFixed(0) : 0;

    return {
        ukupnoNaloga,
        aktivniNalozi,
        zavrseniNalozi,
        kasniNalozi,
        ukupnaKolicina,
        proizvedeno,
        ukupnaVrednost,
        ukupnoRolni,
        rolneNaStanju,
        ukupnoMetara,
        slobodnoMetara,
        vrednostMagacina,
        vrednostNaloga,
        ukupnoKg,
        ukupnoAktivnosti,
        aktivniRadnici,
        ukupnoZastoja,
        stopaIzvrsenja,
        stopaPogresne: stopaIzvrsenja,
        iskoriscenjeMagacina,
        prosecnaVrednost
    };
}

export function buildWorkersFromActivities(aktivnosti = []) {
    const map = new Map();

    aktivnosti.forEach(a => {
        const ime = getWorkerName(a);
        if (!ime || ime === "Nepoznato") return;

        if (!map.has(ime)) {
            map.set(ime, {
                ime,
                pozicija: a.operacija || a.pozicija || a.masina || "Operater",
                masina: a.masina || "—",
                zavrseno: 0,
                zastoji: 0,
                aktivnosti: 0,
                kolicina: 0,
                radMin: 0,
                poslednjaAktivnost: getDateValue(a),
                status: "Aktivan"
            });
        }

        const w = map.get(ime);
        w.aktivnosti += 1;
        w.kolicina += safeNumber(a.kolicina || a.uradjeno || a.proizvedeno);
        w.radMin += safeNumber(a.trajanje_min || a.trajanje || a.minuta || a.vreme_min);

        const s = normalizeStatus(a.status || a.tip || a.vrsta);
        if (isFinishedStatus(a.status) || s.includes("zavrs")) w.zavrseno += 1;
        if (s.includes("zastoj") || s.includes("kvar") || s.includes("pauza")) w.zastoji += 1;

        const d = getDateValue(a);
        if (d && (!w.poslednjaAktivnost || new Date(d) > new Date(w.poslednjaAktivnost))) {
            w.poslednjaAktivnost = d;
            w.pozicija = a.operacija || a.pozicija || w.pozicija;
            w.masina = a.masina || w.masina;
        }
    });

    return Array.from(map.values()).map(w => ({
        ...w,
        efikasnost: w.aktivnosti > 0 ? Math.min(100, Math.round((w.zavrseno / w.aktivnosti) * 100)) : 0
    })).sort((a, b) => b.aktivnosti - a.aktivnosti || b.kolicina - a.kolicina);
}

export function prepareNaloziPoDanima(nalozi = [], days = 30) {
    const result = [];
    const dCount = rangeToDays(days);
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    for (let i = dCount - 1; i >= 0; i--) {
        const d = new Date(today);
        d.setDate(d.getDate() - i);
        const label = d.toLocaleDateString("sr-RS", { day: "numeric", month: "short" });
        const count = nalozi.filter(n => {
            const val = getDateValue(n);
            if (!val) return false;
            const nd = new Date(val);
            return !Number.isNaN(nd.getTime()) && nd.toDateString() === d.toDateString();
        }).length;
        result.push({ datum: label, nalozi: count });
    }
    return result;
}

export function prepareProizvodnjaPoDanima(aktivnosti = []) {
    const map = new Map();
    aktivnosti.forEach(a => {
        const val = getDateValue(a);
        if (!val) return;
        const d = new Date(val);
        if (Number.isNaN(d.getTime())) return;
        const label = d.toLocaleDateString("sr-RS", { day: "numeric", month: "short" });
        map.set(label, (map.get(label) || 0) + safeNumber(a.kolicina || a.uradjeno || a.proizvedeno));
    });
    return Array.from(map.entries()).map(([datum, proizvedeno]) => ({ datum, proizvedeno: Math.round(proizvedeno) }));
}

export function prepareTopProizvodi(nalozi = []) {
    const map = new Map();
    nalozi.forEach(n => {
        const name = getProductName(n);
        map.set(name, (map.get(name) || 0) + 1);
    });
    return Array.from(map.entries())
        .map(([name, count]) => ({ name: String(name).slice(0, 35), count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 8);
}

export function prepareMagacinPoTipu(rolne = []) {
    const map = new Map();
    rolne.filter(isRollOnStock).forEach(r => {
        const tip = r.tip || r.materijal || "Ostalo";
        if (!map.has(tip)) map.set(tip, { tip, kg: 0, metara: 0 });
        const item = map.get(tip);
        item.kg += safeNumber(r.kg_neto ?? r.kg ?? r.tezina);
        item.metara += rolnaMetri(r);
    });
    return Array.from(map.values()).map(x => ({ ...x, kg: Math.round(x.kg), metara: Math.round(x.metara) })).sort((a, b) => b.kg - a.kg).slice(0, 8);
}

// --- Radnici iz ZAVRŠENIH operacija (operativni_nalozi) + zastoji (nalog_zastoji) ---
// Vreme rada = stop_ts - start_ts; iskorišćenost = (rad - zastoji) / rad.
function minIzmedju(a, b) {
    if (!a || !b) return 0;
    const m = (new Date(b) - new Date(a)) / 60000;
    return Number.isFinite(m) && m > 0 ? m : 0;
}
// --- ŠKART: jedinica (kg podrazumevano, ili m) i naziv faze po operaciji ---
// Radnik pri QR završetku bira kg ili m; čuva se u operativni_nalozi.skart + skart_jed.
// Default je METRI: istorijski se škart uvek unosio u metrima; samo eksplicitno "kg" je kg.
export function skartJed(r) { return String(r && r.skart_jed || "").toLowerCase() === "kg" ? "kg" : "m"; }
// Goli (master) broj naloga bez sufiksa faze: "MP-2026-0016-PERFORACIJA_REZANJE" -> "MP-2026-0016".
export function masterBroj(b) { return String(b || "").trim().replace(/-[A-Za-zČĆŽŠĐČćžšđ_]+$/, ""); }
// Čitljiv naziv faze iz tipa operacije ili sufiksa broja naloga.
export function fazaNaloga(r) {
    let s = String((r && (r.tip_naloga || r.vrsta_naloga || r.vrsta || r.operacija)) || "").toLowerCase();
    if (!s) { const m = String(r && r.broj_naloga || "").match(/-([A-Za-zČĆŽŠĐČćžšđ_]+)$/); if (m) s = m[1].toLowerCase(); }
    s = s.replace(/\s+/g, "_");
    if (/stamp|štamp/.test(s)) return "Štampa";
    if (/kaš|kas/.test(s)) return "Kaširanje";
    if (/perf|rez/.test(s)) return "Perforacija / Rezanje";
    if (/format/.test(s)) return "Formatiranje";
    if (/mater|lans/.test(s)) return "Materijal / Lansiranje";
    if (/lak/.test(s)) return "Lakiranje";
    return s ? (s.charAt(0).toUpperCase() + s.slice(1)) : "Operacija";
}

// ── EVIDENCIJA TRAJANJA NALOGA ───────────────────────────────────────────────
// Minuti → "Xh Ym" (ili "Ym" za <1h).
export function fmtTrajanje(min) {
    const m = Math.max(0, Math.round(safeNumber(min)));
    const h = Math.floor(m / 60), r = m % 60;
    return h > 0 ? `${h}h ${String(r).padStart(2, "0")}m` : `${r}m`;
}
// KAPA: radni dan je najviše 16h. Ako je neko RUČNO ostavio „u toku" i zaboravio da završi,
// vreme ne sme da naraste na 24h — po svakom kalendarskom danu računa se najviše 16h.
// (QR tok „Završi smenu → druga smena" se i ovako zatvara po smenama; kapa je zaštita za ručni unos.)
export const MAX_MIN_DAN = 16 * 60; // 960 min
function minSaKapom(aISO, bISO, maxPoDanu = MAX_MIN_DAN) {
    if (!aISO || !bISO) return 0;
    let a = new Date(aISO).getTime();
    const b = new Date(bISO).getTime();
    if (!(b > a)) return 0;
    let total = 0, guard = 0;
    while (a < b && guard++ < 1000) {
        const d = new Date(a); d.setHours(24, 0, 0, 0); // ponoć sledećeg dana (lokalno)
        const krajDana = d.getTime();
        const seg = (Math.min(b, krajDana) - a) / 60000; // minuti u ovom danu
        total += Math.min(seg, maxPoDanu);               // najviše 16h po danu
        a = krajDana;
    }
    return total;
}
// Trajanje: za jednu operaciju vrati {bruto, zastoj, neto, zastoji[], sesije[]} iz start/stop + zastoji/sesije.
function _trajanjeOp(o, zPoOp, sPoOp) {
    const opid = String(o.id);
    const nowISO = new Date().toISOString();
    const zList = zPoOp[opid] || [];
    const sList = sPoOp[opid] || [];
    const zMin = zList.reduce((s, z) => s + (safeNumber(z.trajanje_min) || (z.start_ts ? minIzmedju(z.start_ts, z.stop_ts || nowISO) : 0)), 0);
    const bruto = o.start_ts ? minSaKapom(o.start_ts, o.stop_ts || nowISO) : 0;   // KAPA 16h/dan
    const neto = Math.max(0, bruto - zMin);
    return {
        brutoMin: Math.round(bruto), zastojMin: Math.round(zMin), netoMin: Math.round(neto),
        zastoji: zList.map((z) => ({ kategorija: z.kategorija || "", razlog: z.razlog || "", start: z.start_ts, stop: z.stop_ts || null, min: Math.round(safeNumber(z.trajanje_min) || (z.start_ts ? minIzmedju(z.start_ts, z.stop_ts || nowISO) : 0)) })),
        sesije: sList.map((s) => ({ radnik: s.radnik || "", masina: s.masina || "", start: s.start_ts, stop: s.stop_ts || null, min: Math.round(safeNumber(s.trajanje_min) || (s.start_ts ? minIzmedju(s.start_ts, s.stop_ts || nowISO) : 0)) })),
    };
}
// Grupiše operacije po master nalogu i vraća trajanja (kalendarsko + neto) + detalje po operaciji.
// Radi i iz dashboard „data" (data.rad/zastojiProd/radSesije) i iz prosleđenih nizova.
export function buildTrajanjePoNalogu(dataOrRows, zastojiArg, sesijeArg) {
    const rad = Array.isArray(dataOrRows) ? dataOrRows : (Array.isArray(dataOrRows?.rad) ? dataOrRows.rad : []);
    const zast = Array.isArray(zastojiArg) ? zastojiArg : (Array.isArray(dataOrRows?.zastojiProd) ? dataOrRows.zastojiProd : []);
    const ses = Array.isArray(sesijeArg) ? sesijeArg : (Array.isArray(dataOrRows?.radSesije) ? dataOrRows.radSesije : []);
    const zPoOp = {}, sPoOp = {};
    zast.forEach((z) => { const k = String(z.opid ?? z.operativni_nalog_id ?? ""); if (k) (zPoOp[k] = zPoOp[k] || []).push(z); });
    ses.forEach((s) => { const k = String(s.opid ?? ""); if (k) (sPoOp[k] = sPoOp[k] || []).push(s); });
    const grupe = {};
    (rad || []).forEach((o) => {
        if (!o || !o.start_ts) return; // bez START-a nema trajanja
        const broj = masterBroj(o.broj_naloga || o.broj) || ("ID-" + (o.glavni_nalog_id || o.id));
        const g = grupe[broj] = grupe[broj] || { nalog: broj, proizvod: o.proizvod || o.naziv || "", kupac: o.kupac || "", ops: [] };
        if (!g.proizvod && (o.proizvod || o.naziv)) g.proizvod = o.proizvod || o.naziv;
        if (!g.kupac && o.kupac) g.kupac = o.kupac;
        const t = _trajanjeOp(o, zPoOp, sPoOp);
        g.ops.push({
            id: o.id, faza: fazaNaloga(o), masina: o.masina || "", radnik: o.radnik || "",
            start: o.start_ts, stop: o.stop_ts || null, status: o.status || "",
            uradjeno: o.uradjeno, uradjeno_jed: o.uradjeno_jed || null, skart: o.skart, skart_jed: o.skart_jed || null,
            ...t,
        });
    });
    const out = Object.values(grupe).map((g) => {
        g.ops.sort((a, b) => new Date(a.start || 0) - new Date(b.start || 0));
        const starts = g.ops.map((o) => o.start).filter(Boolean);
        const stops = g.ops.map((o) => o.stop).filter(Boolean);
        const firstStart = starts.length ? starts.reduce((a, b) => new Date(a) < new Date(b) ? a : b) : null;
        const lastStop = stops.length ? stops.reduce((a, b) => new Date(a) > new Date(b) ? a : b) : null;
        // Ako je neka operacija još „u toku" (nema stop), nalog je u toku → kraj = sada (dosledno sa bruto).
        const uToku = g.ops.some((o) => !o.stop);
        const krajNaloga = uToku ? new Date().toISOString() : lastStop;
        // Kalendarsko trajanje = od prvog START-a do kraja, SA kapom 16h/dan (ne broji 24h preko noći).
        const kalendarMin = (firstStart && krajNaloga) ? Math.round(minSaKapom(firstStart, krajNaloga)) : 0;
        const zastojMin = g.ops.reduce((s, o) => s + o.zastojMin, 0);
        const netoMin = g.ops.reduce((s, o) => s + o.netoMin, 0);
        const sveZavrseno = g.ops.length > 0 && g.ops.every((o) => /zavrsen|završen/i.test(o.status || ""));
        return { ...g, firstStart, lastStop, kalendarMin, zastojMin: Math.round(zastojMin), netoMin: Math.round(netoMin), brojFaza: g.ops.length, sveZavrseno };
    });
    out.sort((a, b) => new Date(b.lastStop || b.firstStart || 0) - new Date(a.lastStop || a.firstStart || 0));
    return out;
}
// Prosečno trajanje ZAVRŠENIH naloga (kalendarsko + neto) — za KPI pločicu.
export function prosecnoTrajanjeNaloga(trajanja) {
    const done = (trajanja || []).filter((t) => t.sveZavrseno && t.kalendarMin > 0);
    if (!done.length) return { kalendar: 0, neto: 0, broj: 0 };
    const k = done.reduce((s, t) => s + t.kalendarMin, 0) / done.length;
    const n = done.reduce((s, t) => s + t.netoMin, 0) / done.length;
    return { kalendar: Math.round(k), neto: Math.round(n), broj: done.length };
}

// --- Preračun metri -> kilogrami, po nalogu (iz širine i gramaže u templejtu) ---
function _pj(v) { if (v == null) return {}; if (typeof v === "object") return v; try { return JSON.parse(v) || {}; } catch (e) { return {}; } }
// kg po dužnom metru za nalog = širina(mm) × gramaža(g/m²) / 1.000.000. 0 ako nema podataka.
export function kgPoMetruNaloga(n) {
    if (!n || typeof n !== "object") return 0;
    const od = _pj(n.order_data), par = _pj(n.parametri), rez = _pj(n.rezultati), res = _pj(n.res), parRes = _pj(par.res);
    const embTpl = rez.template || res.template || parRes.template || par.template || null;
    const tpl = _pj(n.product_template || n.template || od.template || embTpl);
    const tData = _pj(n.templateData || tpl.data || od.templateData);
    const t = (tData && Object.keys(tData).length) ? tData : tpl;
    const folija = n.folija || od.folija || t.folija || (t.data && t.data.folija) || {};
    const rzn = folija.rezanje || {};
    // Plan formatiranja (formati nalozi) — širina formata kad nema širine matične.
    const planF = _pj(par.plan_formatiranja) || {};
    const formati = (Array.isArray(folija.formati) && folija.formati) ||
        (Array.isArray(planF.formati) && planF.formati) ||
        (Array.isArray(planF.nalozi) && planF.nalozi) ||
        (Array.isArray(planF.potrebe) && planF.potrebe) || [];
    const fmt0 = formati[0] || {};
    // ── ŠIRINA (mm): matična → idealna → traka → format → sirina ──
    const sirina =
        safeNumber(rzn.sirinaMaterijala) ||
        safeNumber(folija.idealnaSirinaMaterijala) ||
        safeNumber(t.idealnaSirinaMaterijala) ||
        safeNumber(od.idealnaSirinaMaterijala) ||
        safeNumber(rzn.sirinaTrake) ||
        safeNumber(folija.dimenzijaSirina) || safeNumber(t.dimenzijaSirina) ||
        safeNumber(fmt0.sirina) || safeNumber(fmt0.sirina_mm) || safeNumber(fmt0.sirina_formata) ||
        safeNumber(folija.sirina) || safeNumber(t.sirina) || safeNumber(od.sirina) || safeNumber(n.sirina) ||
        0;
    // ── LAYERS / GRAMAŽA (g/m²) ── iz više izvora; fallback: debljina(µm) × koeficijent(gustina) = g/m²
    let layers =
        (Array.isArray(od.materijali) && od.materijali.length && od.materijali) ||
        (Array.isArray(folija.layers) && folija.layers.length && folija.layers) ||
        (Array.isArray(n.materijali_struktura) && n.materijali_struktura.length && n.materijali_struktura) ||
        (Array.isArray(od.materijali_struktura) && od.materijali_struktura.length && od.materijali_struktura) ||
        (Array.isArray(par.materijali_struktura) && par.materijali_struktura.length && par.materijali_struktura) || [];
    const gsmLayer = (l) => safeNumber(l.gm2) || safeNumber(l.gsm) || safeNumber(l.tezina) || safeNumber(l.tezinaGm2) ||
        (safeNumber(l.debljina || l.deb) * safeNumber(l.koeficijent || l.koef));
    let gsm = layers.reduce((s, l) => s + gsmLayer(l), 0);
    if (!gsm) gsm = safeNumber(t.gm2) || safeNumber(folija.gm2) || 0;
    if (!sirina || !gsm) return 0;
    return (sirina * gsm) / 1000000;
}
export function konvMapKg(nalozi = []) {
    const m = {};
    (Array.isArray(nalozi) ? nalozi : []).forEach((n) => { const b = masterBroj(n && (n.broj_naloga || n.broj || n.master_broj)); if (b && m[b] == null) { const k = kgPoMetruNaloga(n); if (k > 0) m[b] = k; } });
    return m;
}
const _r1 = (x) => Math.round(x * 10) / 10;

export function buildWorkersFromRad(data = {}) {
    const rad = data.rad || [];
    const zastoji = data.zastojiProd || [];
    const sesije = data.radSesije || [];
    const konv = konvMapKg(data.nalozi || []);   // nalog -> kg po metru
    const key = (v) => normalizeText(v);
    const prazna = (ime) => ({ ime, pozicija: "Operater", masina: "—", zavrseno: 0, aktivnosti: 0, zastoji: 0, zastojMin: 0, smenaMin: 0, kolicina: 0, kolicinaM: 0, kolicinaKg: 0, skartKg: 0, skartM: 0, skartMuKg: 0, grossMin: 0, sesijaMin: 0, radMin: 0, poslednjaAktivnost: null, status: "Aktivan" });

    // „Kraj smene" / „smena" NIJE kvar — ne ulazi u downtime (ne obara efikasnost),
    // ali se i dalje prikazuje kao broj zastoja i posebno kao smenaMin.
    const jeSmena = (z) => (String(z.kategorija || "") + " " + String(z.razlog || "")).toLowerCase().includes("smen");
    const zastBy = new Map();
    zastoji.forEach((z) => {
        const k = key(z.radnik || z.radnik_ime); if (!k) return;
        const g = zastBy.get(k) || { broj: 0, min: 0, smenaMin: 0 };
        g.broj += 1;
        if (jeSmena(z)) g.smenaMin += safeNumber(z.trajanje_min);
        else g.min += safeNumber(z.trajanje_min);
        zastBy.set(k, g);
    });

    // Radne sesije po radniku — TAČNO vreme rada svakog radnika (deli se i kad se
    // dvoje smenjuju na istoj operaciji). Otvorene sesije (bez stop_ts) broje do sada.
    const imaSesije = sesije.length > 0;
    const sesBy = new Map();
    const sesMasina = new Map();
    sesije.forEach((s) => {
        const k = key(s.radnik); if (!k) return;
        const min = safeNumber(s.trajanje_min) || (s.start_ts ? Math.max(0, minIzmedju(s.start_ts, s.stop_ts || new Date().toISOString())) : 0);
        sesBy.set(k, (sesBy.get(k) || 0) + min);
        if (s.masina) sesMasina.set(k, s.masina);
    });

    const map = new Map();
    rad.forEach((r) => {
        const ime = String(r.radnik || "").trim() || "Ručno / bez radnika";
        const k = key(ime);
        if (!map.has(k)) map.set(k, prazna(ime));
        const w = map.get(k);
        const kpm = konv[masterBroj(r.broj_naloga)] || 0;
        const um = safeNumber(r.uradjeno);
        w.zavrseno += 1; w.aktivnosti += 1;
        w.grossMin += minIzmedju(r.start_ts, r.stop_ts);
        w.kolicina += um; w.kolicinaM += um;
        if (kpm > 0) w.kolicinaKg += um * kpm;
        const sv = safeNumber(r.skart);
        // Unos u kg -> direktno. Unos u m -> preračun u kg ako nalog ima širinu+gramažu, inače ostaje u m.
        if (skartJed(r) === "kg") w.skartKg += sv;
        else if (kpm > 0) w.skartMuKg += sv * kpm; else w.skartM += sv;
        if (r.masina) w.masina = r.masina;
        const d = r.stop_ts || r.start_ts;
        if (d && (!w.poslednjaAktivnost || new Date(d) > new Date(w.poslednjaAktivnost))) w.poslednjaAktivnost = d;
    });
    // Radnici koji imaju sesije ili zastoje a nemaju završenu operaciju pod svojim imenom
    // (npr. druga smena koja je nastavila tuđu operaciju) — dodaj ih da se vide.
    sesBy.forEach((_m, k) => { if (!map.has(k)) { const ime = (sesije.find((s) => key(s.radnik) === k) || {}).radnik || "—"; map.set(k, prazna(ime)); } });
    zastBy.forEach((_z, k) => { if (!map.has(k)) { const ime = (zastoji.find((z) => key(z.radnik || z.radnik_ime) === k) || {}).radnik || "—"; map.set(k, prazna(ime)); } });

    map.forEach((w, k) => {
        const z = zastBy.get(k); if (z) { w.zastoji = z.broj; w.zastojMin = z.min; w.smenaMin = z.smenaMin; }
        w.sesijaMin = Math.round(sesBy.get(k) || 0);
        if (w.masina === "—" && sesMasina.get(k)) w.masina = sesMasina.get(k);
        // Vreme rada PO RADNIKU: ako taj radnik ima radne sesije → tačno iz sesija;
        // inače (stari podaci bez sesija) → staro (gross − zastoji − kraj smene).
        w.radMin = w.sesijaMin > 0 ? w.sesijaMin : Math.max(0, Math.round(w.grossMin - w.zastojMin - (w.smenaMin || 0)));
        const gross = w.radMin + w.zastojMin;   // „Kraj smene" (smenaMin) namerno van formule
        // Efikasnost ima smisla samo ako je bilo evidentiranog vremena (QR). Ručne bez
        // vremena → "—" (null), da ne obaraju prosek na 0%.
        w.efikasnost = gross > 0 ? Math.min(100, Math.round((w.radMin / gross) * 100)) : null;
        // Škart u kg = uneto u kg + (uneto u m preračunato u kg). Procenat = škart kg / urađeno kg.
        w.skartUkupnoKg = _r1(w.skartKg + w.skartMuKg);
        w.skartPct = w.kolicinaKg > 0 ? _r1((w.skartUkupnoKg / w.kolicinaKg) * 100) : null;
        w.kolicinaM = _r1(w.kolicinaM);
        w.kolicinaKg = _r1(w.kolicinaKg);
        w.skartKg = _r1(w.skartKg);
        w.skartM = _r1(w.skartM);
    });
    return Array.from(map.values()).sort((a, b) => b.zavrseno - a.zavrseno || b.radMin - a.radMin);
}

export function calcManagerKPIs(data = {}) {
    const rad = data.rad || [];
    const zastoji = data.zastojiProd || [];
    const aktivniSet = new Set(rad.map((r) => normalizeText(r.radnik)).filter(Boolean));
    const zavrseneFaze = rad.length;
    const ukupnoZastoja = zastoji.length;
    const grossMin = rad.reduce((s, r) => s + minIzmedju(r.start_ts, r.stop_ts), 0);
    const zastMin = zastoji.reduce((s, z) => s + safeNumber(z.trajanje_min), 0);
    const radMin = Math.max(0, grossMin - zastMin);
    // Efikasnost samo ako je bilo evidentiranog vremena (QR); inače "—" (ručno bez vremena).
    const efikasnost = grossMin > 0 ? ((radMin / grossMin) * 100).toFixed(1) : "—";
    // "Radnici" = svi koji su završili neku operaciju (QR imenom, ručne pod "Ručno / bez radnika").
    const imena = new Set(rad.map((r) => normalizeText(r.radnik) || "rucno").filter(Boolean));
    // Ukupan škart: kg direktno; m -> kg ako ima preračun (širina+gramaža), inače ostaje u m.
    const konvK = konvMapKg(data.nalozi || []);
    let skartKg = 0, skartM = 0;
    rad.forEach((r) => {
        const v = safeNumber(r.skart); if (v <= 0) return;
        const kpm = konvK[masterBroj(r.broj_naloga)] || 0;
        if (skartJed(r) === "kg") skartKg += v; else if (kpm > 0) skartKg += v * kpm; else skartM += v;
    });
    return { ukupnoRadnika: imena.size, aktivniRadnici: aktivniSet.size, zavrseneFaze, ukupnoZastoja, efikasnost, radMin: Math.round(radMin), zastMin: Math.round(zastMin), skartKg: Math.round(skartKg * 10) / 10, skartM: Math.round(skartM * 10) / 10 };
}

// --- ŠKART po NALOGU, razbijen po FAZAMA i po RADNICIMA ---
// Vraća listu: [{ nalog, proizvod, kg, m, faze:[{naziv,kg,m}], radnici:[{ime,kg,m}], rolni }]
// kg i m se drže ODVOJENO (radnik bira jedinicu). Primer: nalog 20 kg = Štampa 10 + Lansiranje 5 + Rezanje 5.
export function buildSkartPoNalogu(data = {}) {
    const rad = data.rad || [];
    const nalozi = data.nalozi || [];
    const konv = konvMapKg(nalozi);   // nalog -> kg po metru
    // mapa master broj -> naziv proizvoda (ako je dostupno u nalozima)
    const nazivBy = {};
    (Array.isArray(nalozi) ? nalozi : []).forEach((n) => {
        const b = masterBroj(n && (n.broj_naloga || n.broj || n.master_broj));
        if (b && !nazivBy[b]) nazivBy[b] = (n && (n.naziv_proizvoda || n.proizvod || n.naziv)) || "";
    });
    const m = {};
    rad.forEach((r) => {
        const v = safeNumber(r.skart);
        if (v <= 0) return;
        const nalog = masterBroj(r.broj_naloga) || "—";
        const kpm = konv[nalog] || 0;
        // kg/m po unosu: kg -> kg; m -> kg ako ima preračun, inače ostaje m
        let dkg = 0, dm = 0;
        if (skartJed(r) === "kg") dkg = v; else if (kpm > 0) dkg = v * kpm; else dm = v;
        const faza = fazaNaloga(r);
        const ime = String(r.radnik || "").trim() || "Ručno / bez radnika";
        if (!m[nalog]) m[nalog] = { nalog, proizvod: nazivBy[nalog] || "", kg: 0, m: 0, faze: {}, radnici: {}, rolni: 0 };
        const g = m[nalog];
        g.kg += dkg; g.m += dm;
        if (!g.faze[faza]) g.faze[faza] = { kg: 0, m: 0 };
        g.faze[faza].kg += dkg; g.faze[faza].m += dm;
        if (!g.radnici[ime]) g.radnici[ime] = { kg: 0, m: 0 };
        g.radnici[ime].kg += dkg; g.radnici[ime].m += dm;
        g.rolni += 1;
    });
    const r1 = (x) => Math.round(x * 10) / 10;
    return Object.values(m).map((x) => ({
        nalog: x.nalog, proizvod: x.proizvod, kg: r1(x.kg), m: r1(x.m), rolni: x.rolni,
        faze: Object.keys(x.faze).map((naziv) => ({ naziv, kg: r1(x.faze[naziv].kg), m: r1(x.faze[naziv].m) })).sort((a, b) => (b.kg + b.m) - (a.kg + a.m)),
        radnici: Object.keys(x.radnici).map((ime) => ({ ime, kg: r1(x.radnici[ime].kg), m: r1(x.radnici[ime].m) })).sort((a, b) => (b.kg + b.m) - (a.kg + a.m)),
    })).sort((a, b) => (b.kg - a.kg) || (b.m - a.m));
}

// --- Ko je NAPRAVIO koliko NALOGA (po kreatoru) ---
// Kreator se čuva kao kreirao_ime / kreirao / napravio / kreirao_korisnik — na nalogu ili u parametri/order_data.
export function kreatorNaloga(n) {
    const pick = (o) => (o && (o.kreirao_ime || o.kreirao || o.napravio || o.kreirao_korisnik)) || "";
    let v = pick(n);
    if (!v) v = pick(_pj(n && n.parametri));
    if (!v) v = pick(_pj(n && n.order_data));
    if (!v) v = pick(_pj(n && n.link_meta));   // nalozi iz ponude čuvaju kreatora u link_meta
    return imeKorisnika(String(v || "").trim());   // email/username → ime
}
// Potrošnja (uzeto sa rolni) po nalogu: izdato (materijal_stavke) + iskorišćeno (magacin).
// Vraća mapu masterBroj -> { izdatoM, alociranoM, otpadM, iskorM, iskorKg, uzetoM, uzetoKg }.
const POTROSENA_ST = ["iskorišćeno", "iskorisceno", "potrošena", "potrosena", "potroseno", "potrošeno", "used"];
export function buildPotrosnjaPoNalogu(data = {}) {
    const stavke = data.stavke || [], iskRolne = data.iskRolne || [], konv = konvMapKg(data.nalozi || []);
    const brojSet = (data.nalozi || []).map((n) => masterBroj(n.broj_naloga || n.broj)).filter(Boolean).sort((a, b) => b.length - a.length);
    const nadjiBroj = (dod) => { const s = String(dod || ""); for (const b of brojSet) { if (b && s.indexOf(b) >= 0) return b; } return ""; };
    const jeIsk = (st) => POTROSENA_ST.includes(String(st || "").trim().toLowerCase());
    const m = {};
    const get = (b) => m[b] || (m[b] = { izdatoM: 0, alociranoM: 0, otpadM: 0, iskorM: 0, iskorKg: 0 });
    stavke.forEach((s) => { const b = masterBroj(s.nalog_ref); if (!b) return; const g = get(b); g.izdatoM += safeNumber(s.izdato_m); g.alociranoM += safeNumber(s.alocirano_m); g.otpadM += safeNumber(s.otpad_m); });
    iskRolne.forEach((r) => { if (!jeIsk(r.status)) return; const b = nadjiBroj(r.dodeljeno_nalogu); if (!b) return; const g = get(b); g.iskorM += safeNumber(r.metraza || r.metraza_ost); g.iskorKg += safeNumber(r.kg_neto || r.kg_bruto); });
    Object.keys(m).forEach((b) => { const g = m[b]; g.uzetoM = g.iskorM || g.izdatoM || g.alociranoM; g.uzetoKg = g.iskorKg || (konv[b] ? g.uzetoM * konv[b] : 0); });
    return m;
}

export function buildNaloziPoKreatoru(data = {}) {
    const nalozi = data.nalozi || [];
    const opMap = grupisiOperacije(data.operacije || []);
    const potr = buildPotrosnjaPoNalogu(data);   // uzeto sa rolni po nalogu
    const m = {};
    (Array.isArray(nalozi) ? nalozi : []).forEach((n) => {
        const ime = kreatorNaloga(n) || "— Nepoznato";
        const ops = opMap.get(n.id) || [];
        // ZAVRŠEN = sve operacije naloga su gotove (isto pravilo kao „GOTOVO" u aplikaciji);
        // ako nema operacija, padni na status master naloga.
        const zavrsen = ops.length > 0 ? ops.every((o) => isFinishedStatus(o.status)) : isFinishedStatus(n.status);
        const p = potr[masterBroj(n.broj_naloga || n.broj)] || {};
        if (!m[ime]) m[ime] = { ime, broj: 0, zavrseno: 0, uzetoM: 0, uzetoKg: 0, poslednji: null, nalozi: [] };
        const g = m[ime];
        g.broj += 1;
        if (zavrsen) g.zavrseno += 1;
        g.uzetoM += safeNumber(p.uzetoM);
        g.uzetoKg += safeNumber(p.uzetoKg);
        const d = n.created_at || n.datum || n.datum_kreiranja;
        if (d && (!g.poslednji || new Date(d) > new Date(g.poslednji))) g.poslednji = d;
        // Lista naloga po kreatoru — da se može videti KOJI su to nalozi (naročito „Nepoznato").
        g.nalozi.push({ broj: n.broj_naloga || n.broj || "—", datum: d || null, zavrsen, kupac: n.kupac || "", proizvod: n.proizvod || n.naziv || "" });
    });
    return Object.values(m).map((x) => ({
        ...x,
        uzetoM: Math.round(x.uzetoM), uzetoKg: Math.round(x.uzetoKg),
        udeoZavrseno: x.broj > 0 ? Math.round((x.zavrseno / x.broj) * 100) : 0,
        nalozi: (x.nalozi || []).sort((a, b) => new Date(b.datum || 0) - new Date(a.datum || 0)),
    })).sort((a, b) => b.broj - a.broj);
}

// --- ŠKART zbirno po FAZI (preko svih naloga) ---
export function buildSkartPoFazi(data = {}) {
    const rad = data.rad || [];
    const konv = konvMapKg(data.nalozi || []);
    const m = {};
    rad.forEach((r) => {
        const v = safeNumber(r.skart); if (v <= 0) return;
        const faza = fazaNaloga(r);
        const kpm = konv[masterBroj(r.broj_naloga)] || 0;
        let dkg = 0, dm = 0;
        if (skartJed(r) === "kg") dkg = v; else if (kpm > 0) dkg = v * kpm; else dm = v;
        if (!m[faza]) m[faza] = { faza, kg: 0, m: 0, broj: 0 };
        m[faza].kg += dkg; m[faza].m += dm;
        m[faza].broj += 1;
    });
    const r1 = (x) => Math.round(x * 10) / 10;
    return Object.values(m).map((x) => ({ faza: x.faza, kg: r1(x.kg), m: r1(x.m), broj: x.broj })).sort((a, b) => (b.kg + b.m) - (a.kg + a.m));
}