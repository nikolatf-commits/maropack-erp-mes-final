import React, { useEffect, useMemo, useState } from "react";
import { getVrsteMaterijala, getOznakeZaVrstu, getDebljineZaMaterijal, getKoeficijent, calculateGm2, buildMaterialName, upsertMaterialToDb, masterHasCombo } from "./data/materialMaster.js";
import { RolnaDizajnEditor, PerforacijaEditor, ViseDizajnaEditor, TabakSkica, PolucrevoSkica } from "./components/RolnaPerfViews.jsx";
import { pantoneHex, pantoneSwatch, PANTONE_KEYS } from "./data/pantone.js";
import { supabase } from "./supabase.js";
import spulnaTechnicalDrawing from "./assets/spulna_technical_drawing.png";
import CrtezKese, { KesaPrednja, kesaToConfig, TIPOVI } from "./CrtezKese.jsx";
import { KESA_OPCIJE, FOOD_TEXT, POS_LBL, toCrtezKesa, KESA_GRUPE, KESA_TIP_PRESET } from "./kesaOpcije.js";
import { stampajTemplejtA4 } from "./utils/stampaTemplejt.js";
import { KUTIJE, KUTIJA_LBL, proveriKutiju, predloziKutiju, kutijaPoKljucu, poPaletiZa } from "./kutije.js";
import { useLang } from "./LanguageProvider.jsx";
import { predloziFormatiranje } from "./modules/formatiranjeEngine.js";

// =====================================================================
//  Živo učitavanje materijala iz material_master + proizvođača iz magacin
//  Keš na nivou modula: učita se JEDNOM, deli ga svaki MaterialInlineSelector.
//  Ako tabela fali/prazna -> selektor pada nazad na statički materialMaster.js
// =====================================================================
let MM_CACHE = null;          // { materijali: [...], dobavljaci: [...] }
let MM_LOADING = false;
let MM_ERROR = null;
const MM_SUBS = new Set();
function mmNotify() { MM_SUBS.forEach((fn) => fn()); }

// Normalizuje red iz material_master u jedinstven oblik (otporno na imena kolona)
function mmNormalize(r) {
    return {
        vrsta: r.vrsta ?? r.tip ?? "",
        pod_vrsta: r.pod_vrsta ?? r.podvrsta ?? r.pod_vrsta_materijala ?? "",
        oznaka: r.oznaka_materijala ?? r.oznaka ?? r.grade ?? "",
        debljina: r.debljina ?? r.deb ?? r.thickness ?? "",
        gm2: r.gm2 ?? r.gsm ?? r.tezina ?? r.gramaza ?? null,
        koeficijent: r.koeficijent ?? r.koef ?? null,
    };
}

async function mmLoad() {
    if (MM_CACHE || MM_LOADING) return;
    MM_LOADING = true; mmNotify();
    try {
        const { data: mm, error: e1 } = await supabase.from("material_master").select("*");
        if (e1) throw e1;
        let dobavljaci = [];
        try {
            const { data: mag } = await supabase.from("magacin").select("dobavljac");
            dobavljaci = Array.from(new Set((mag || []).map((r) => r.dobavljac).filter(Boolean).map((s) => String(s).trim())))
                .sort((a, b) => a.localeCompare(b, "sr"));
        } catch (_) { /* magacin nije obavezan za izbor materijala */ }
        MM_CACHE = { materijali: (mm || []).filter(r => r.aktivan !== false).map(mmNormalize), dobavljaci };
    } catch (e) {
        MM_ERROR = e?.message || String(e);
        MM_CACHE = { materijali: [], dobavljaci: [] };
        console.warn("material_master/magacin učitavanje:", MM_ERROR);
    } finally {
        MM_LOADING = false; mmNotify();
    }
}

function useMaterialMaster() {
    const [, force] = useState(0);
    useEffect(() => {
        const fn = () => force((x) => x + 1);
        MM_SUBS.add(fn);
        mmLoad();
        return () => { MM_SUBS.delete(fn); };
    }, []);
    return {
        materijali: MM_CACHE?.materijali || [],
        dobavljaci: MM_CACHE?.dobavljaci || [],
        loading: MM_LOADING && !MM_CACHE,
        error: MM_ERROR,
    };
}

// jedinstvene vrednosti po koloni, filtrirane prethodnim izborima (kaskada)
function mmDistinct(lista, kolona, filter = {}) {
    const norm = (v) => String(v ?? "").trim().toLowerCase();
    const skup = new Set();
    for (const r of lista) {
        let ok = true;
        for (const k in filter) {
            // Poređenje BEZ obzira na velika/mala slova i razmake — da predlozi za
            // pod-vrstu/oznaku/debljinu rade i kad se vrsta ukuca ručno (npr. "papir" vs "PAPIR").
            if (filter[k] && norm(r[k]) !== norm(filter[k])) { ok = false; break; }
        }
        if (ok && r[kolona] != null && String(r[kolona]).trim() !== "") skup.add(String(r[kolona]).trim());
    }
    return Array.from(skup).sort((a, b) => a.localeCompare(b, "sr", { numeric: true }));
}

// =====================================================================
//  Predlog rolni iz magacina — zajednička logika (auto-predlog + ručni spisak)
//  Uparuje po: vrsta, pod vrsta, oznaka, debljina (±3). Rangira po FIFO.
// =====================================================================
function txtEq(a, b) { return String(a ?? "").trim().toUpperCase() === String(b ?? "").trim().toUpperCase(); }
function rolnaPodVrsta(r) { return r.pod_vrsta ?? r.podvrsta ?? r.pod_vrsta_materijala ?? ""; }
function rolnaOznaka(r) { return r.oznaka_materijala ?? r.oznaka ?? r.grade ?? ""; }

// Robustan parser datuma — podržava ISO (2026-01-05) i srpski (05.01.2026), uvek sa punom godinom
function parseDatum(d) {
    if (!d) return NaN;
    const s = String(d).trim();
    let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);        // ISO YYYY-MM-DD
    if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3]);
    m = s.match(/^(\d{1,2})[.\/](\d{1,2})[.\/](\d{4})/);    // DD.MM.YYYY ili DD/MM/YYYY
    if (m) return Date.UTC(+m[3], +m[2] - 1, +m[1]);
    const t = Date.parse(s);
    return Number.isNaN(t) ? NaN : t;
}

// Datum za FIFO (najstarije prvo). MORA da gleda ISTI datum koji se PRIKAZUJE na listi
// (datum_proizvodnje, pa datum) — inače bi sortiralo po prijemu a prikazivalo proizvodnju,
// pa bi auto davalo noviju rolnu iako postoji starija. Prijem/ulaz je tek fallback.
function rolnaDatum(r) {
    // Primarno: isti ključ kao prikaz (datum_proizvodnje || datum).
    for (const k of ["datum_proizvodnje", "datum", "datum_prijema", "datum_ulaza", "datum_ulaza_rolne", "created_at"]) {
        if (r[k] == null || r[k] === "") continue;
        const t = parseDatum(r[k]);
        if (!Number.isNaN(t)) return t;
    }
    // Bez ispravnog datuma → rolna ide NA KRAJ (kao najnovija), da NIKAD ne preskoči stvarno
    // stariju rolnu. (Raniji fallback na LOT broj je davao sićušnu vrednost koja je „glumila
    // najstariju" i gurala rolnu bez datuma na prvo mesto — baš suprotno od FIFO.)
    return Number.MAX_SAFE_INTEGER;
}

function rolnaMetraza(r) { return Number(r.metraza_ost ?? r.metraza ?? 0) || 0; }
// Slobodni metri = ukupno na rolni − već rezervisano (za delimičnu rezervaciju).
function slobodnoM(r) { return Math.max(0, rolnaMetraza(r) - (Number(r.rezervisano) || 0)); }

// FORMATIRANJE: kad je rolna šira od idealne, iseca se na više traka idealne širine.
//   trake  = koliko puta idealna staje u širinu rolne (ceo broj)
//   ostatak= bočni ostatak u mm (širina − trake×idealna)
//   moze   = ima smisla samo kad staje ≥ 2 puta (jedna dužina daje više paralelnih traka)
function formatPlan(sirinaRolne, idealna) {
    const w = Number(sirinaRolne) || 0, id = Number(idealna) || 0;
    if (!w || !id || w < id) return { trake: 1, ostatak: 0, moze: false };
    const trake = Math.max(1, Math.floor(w / id));
    // moze = rolna je bar toliko široka kao idealna → opcija se UVEK nudi:
    //   trake ≥ 2 → seče na više traka (skraćuje potrebnu dužinu),
    //   trake = 1 → samo se SUZI na idealnu širinu (dužina ista, bočni ostatak = otpad/na stanje).
    return { trake, ostatak: Math.max(0, Math.round(w - trake * id)), moze: w >= id };
}

// Da li rolnu treba formatirati (seći/suziti na idealnu širinu) — nudi se za SVAKU
// rolnu širu od idealne: bilo da daje ≥2 trake, bilo da je samo šira i ostaje bočni
// ostatak (npr. 600→440 = 1 traka + 160 mm ostatak). Tačno idealna širina → ne.
function trebaFormatiranje(sirinaRolne, idealna) {
    const fp = formatPlan(sirinaRolne, idealna);
    return fp.moze && (fp.trake >= 2 || fp.ostatak > 1);
}

// Množilac po rolni: koliko idealnih traka daje 1 m te rolne.
//   1  = tačna (ili tek malo šira) širina → koristi se direktno,
//   ≥2 = šira rolna → AUTOMATSKI se formatira (1 m rolne = N m idealne trake).
function formatMultiplier(sirinaRolne, idealna) {
    const w = Number(sirinaRolne) || 0, id = Number(idealna) || 0;
    if (!id || w < id) return 1;
    return Math.max(1, Math.floor(w / id));
}

function rangirajRolne(rolne, layer, opts = {}) {
    const { ideal = 0, samoDostupne = false, potrebnoM = 0, sirinaTolerancija = 1, ignoreWidth = false } = opts;
    // Rolna je „dostupna" ako status NIJE tvrdo zauzet (utrošena/prodata/otpisana…) I ima slobodnih metara.
    // „Rezervisano"/„Delimično rezervisano" NISU tvrdo zauzeti — dok ima slobodnih m, rolna se nudi.
    const ZAUZETO = /utros|utroš|iskoris|iskorišć|prodat|isporu|otpis|storn|obrisan|arhiv|zavrsen|završen|proizvodnj|u proizv/i;
    const base = String(layer.vrsta || layer.material || layer.materijal || layer.tip || "").split(" ")[0].toUpperCase();
    const deb = Number(String(layer.debljina || layer.deb || "").replace(",", ".")) || 0;
    const podv = String(layer.pod_vrsta || "").trim();
    const ozn = String(layer.oznaka_materijala || layer.oznaka || "").trim();
    const proizv = String(layer.proizvodjac || "").trim();

    return (rolne || [])
        .filter(r => {
            const okT = String(r.vrsta || r.tip || "").toUpperCase().startsWith(base);
            // DEBLJINA: kad sloj traži debljinu, rolna MORA imati numeričku debljinu u toleranciji ±3µ.
            // (Ranije je rolna BEZ upisane debljine prolazila „na slepo" → rezervisala se pogrešna, npr. 100µ za 200µ.)
            const okD = !deb || (Number(r.deb) > 0 && Math.abs(Number(r.deb) - deb) <= 3);
            const okS = !samoDostupne || !ZAUZETO.test(String(r.status || ""));
            // Mora imati slobodnih metara (metraza_ost − rezervisano).
            const okRez = !samoDostupne || slobodnoM(r) > 0;
            // POD-VRSTA: kad je sloj traži, rolna MORA imati TAČNO tu pod-vrstu.
            // (Rolna bez upisane pod-vrste ili sa drugom — se odbacuje.)
            const rp = rolnaPodVrsta(r), ro = rolnaOznaka(r);
            const okPV = !podv || txtEq(rp, podv);
            // OZNAKA: kad sloj traži oznaku (npr. FXCWP), rolna MORA imati istu oznaku.
            // (Ranije je rolna bez oznake — ili sa drugom — mogla da prođe; sada mora da se poklopi.)
            const okOZ = !ozn || (String(ro).trim() !== "" && txtEq(ro, ozn));
            // Širina: rolna ne sme biti uža od idealne (osim kad ignoreWidth — tada se uže prikazuju, ali rangirane niže).
            const okSir = ignoreWidth || !ideal || (Number(r.sirina) || 0) >= (ideal - sirinaTolerancija);
            // Proizvođač: ako je unet u sloju → SAMO taj proizvođač; ako nije unet → svi.
            const okProiz = !proizv || txtEq(r.dobavljac, proizv);
            return okT && okD && okS && okRez && okPV && okOZ && okSir && okProiz;
        })
        .sort((a, b) => {
            // 0) kad prikazujemo i uže: dovoljno široke (>= idealne) idu prve
            if (ignoreWidth && ideal) {
                const wa = (Number(a.sirina) || 0) >= (ideal - sirinaTolerancija) ? 0 : 1;
                const wb = (Number(b.sirina) || 0) >= (ideal - sirinaTolerancija) ? 0 : 1;
                if (wa !== wb) return wa - wb;
            }
            // 1) PRVENSTVENO PO IDEALNOJ ŠIRINI: tačno idealna širina MORA da ide prva,
            //    pa najbliža iznad (najmanji bočni otpad), pa progresivno šire.
            //    Širina ima prednost nad FIFO — tek kad je ista širina, FIFO odlučuje.
            if (ideal) {
                const exc = (r) => { const d = (Number(r.sirina) || 0) - ideal; return Math.abs(d) <= sirinaTolerancija ? 0 : Math.max(0, d); };
                const ea = exc(a), eb = exc(b);
                if (ea !== eb) return ea - eb;   // idealna (otpad 0) prva, pa najbliža iznad, pa šire
            }
            // 2) FIFO — najstarija rolna prva (unutar iste širinske trake)
            const da = rolnaDatum(a), db = rolnaDatum(b);
            if (da !== db) return da - db;
            // 3) najmanje otpada — najbliža (ali ne uža) idealnoj širini
            if (ideal) {
                const sa = Math.abs(Number(a.sirina) - ideal), sb = Math.abs(Number(b.sirina) - ideal);
                if (sa !== sb) return sa - sb;
            }
            // 3) rolne koje same pokrivaju porudžbinu malo napred (po slobodnim metrima)
            if (potrebnoM) {
                const ea = slobodnoM(a) >= potrebnoM ? 0 : 1;
                const eb = slobodnoM(b) >= potrebnoM ? 0 : 1;
                if (ea !== eb) return ea - eb;
            }
            // 4) prednost istom proizvođaču
            if (proizv) {
                const ma = txtEq(a.dobavljac, proizv) ? 0 : 1, mb = txtEq(b.dobavljac, proizv) ? 0 : 1;
                if (ma !== mb) return ma - mb;
            }
            return 0;
        });
}

// Skupi KOMBINACIJU rolni čiji zbir metraže pokriva potrebu.
// Redosled trošenja: najmanja metraža prvo (reslovi), pa FIFO, pa najbliža širina.
function alocirajRolne(rolne, layer, opts = {}) {
    const { ideal = 0, potrebnoM = 0, usedMap = null } = opts;
    // usedMap (opciono): { rolna_id: fizičkih_metara_već_uzeto_na_OVOM_nalogu }. Omogućava da
    // više slojeva istog materijala DELE rolnu — prvi sloj uzme deo, drugi sloj uzme OSTATAK
    // iste rolne (npr. rolna 10.000 m: 5.000 za sloj 1, 5.000 za sloj 2), a FIFO ide redom.
    const uzeto = (r) => (usedMap ? (Number(usedMap[r.id]) || 0) : 0);
    const effFree = (r) => Math.max(0, slobodnoM(r) - uzeto(r));
    // Isti skup kao padajuća lista (samoDostupne: false) — da Auto kombinuje sve što vidiš u listi.
    const matched = rangirajRolne(rolne, layer, { ideal, samoDostupne: false, potrebnoM });
    const redosled = [...matched].sort((a, b) => {
        if (ideal) {                                   // 0) ŠIRINA prva — IDEALNA širina ima prvenstvo,
            //    pa najbliža iznad (najmanji otpad), pa šire. Tek unutar iste širine ide FIFO.
            const exc = (r) => { const d = (Number(r.sirina) || 0) - ideal; return Math.abs(d) <= 1 ? 0 : Math.max(0, d); };
            const ea = exc(a), eb = exc(b);
            if (ea !== eb) return ea - eb;
        }
        const ma = rolnaMetraza(a), mb = rolnaMetraza(b);
        const da = rolnaDatum(a), db = rolnaDatum(b);
        if (da !== db) return da - db;                 // 1) FIFO — najstarija prva (unutar iste širine)
        if (ma !== mb) return ma - mb;                 // 2) pa reslovi (manja metraža) — kad je isti datum
        if (ideal) {                                   // 3) najbliža (ne uža) širina
            const sa = Math.abs(Number(a.sirina) - ideal), sb = Math.abs(Number(b.sirina) - ideal);
            if (sa !== sb) return sa - sb;
        }
        return 0;
    });
    const izabrane = [];
    let zbir = 0;
    for (const r of redosled) {
        const free = effFree(r);
        if (free <= 0) continue;                       // rolna potrošena ranijim slojevima — preskoči
        const mult = formatMultiplier(r.sirina, ideal);  // šira rolna daje N traka idealne širine
        izabrane.push(r);
        // koliko ovaj sloj FIZIČKI uzima sa rolne (ograničeno slobodnim metrima rolne)
        const takePhys = potrebnoM ? Math.min(free, Math.ceil(Math.max(0, potrebnoM - zbir) / mult)) : free;
        if (usedMap) usedMap[r.id] = uzeto(r) + takePhys;
        zbir += takePhys * mult;
        if (!potrebnoM) break;          // bez poznate potrebe — samo predloži prvu
        if (zbir >= potrebnoM) break;   // pokrivena potreba
    }
    return izabrane;
}

const BLUE = "#2446b8";
const GREEN = "#059669";
const ORANGE = "#f59e0b";
const RED = "#dc2626";
const SMART_ENGINE_MASTER_BLOCK = true;
const SMART_ENGINE_AUTO_REZANJE = true;



const KASIRANJE_VALJCI_MM = [490, 610, 640, 670, 740, 860, 890, 980, 1190, 1285, 1570];

function nnum(v) {
    return Number(String(v ?? "").replace("mm", "").replace("µ", "").replace(",", ".").trim()) || 0;
}

// Auto lista širina traka (npr. "500,500") — broj traka × širina trake. Živi prikaz u polju
// „Širine traka — lista" (kao predlog valjka) da se ne upisuje ručno; može ručna izmena za neravne trake.
function autoSirineTrakaLista(form) {
    const r = (form && form.folija && form.folija.rezanje) || {};
    const trakaW = nnum(r.sirinaTrake) || nnum(form.dimenzijaSirina);
    const sirMat = nnum(r.sirinaMaterijala) || nnum(form.idealnaSirinaMaterijala);
    let broj = Math.max(0, Math.floor(nnum(r.brojTraka)));
    if (!broj && trakaW && sirMat) broj = Math.max(1, Math.floor(sirMat / trakaW));
    return (broj && trakaW) ? Array.from({ length: broj }, () => String(trakaW)).join(",") : "";
}

function predloziValjakKasiranja(idealnaSirina) {
    const ideal = nnum(idealnaSirina);
    if (!ideal) return null;
    const kandidati = KASIRANJE_VALJCI_MM.filter(v => v <= ideal).sort((a, b) => b - a);
    return kandidati[0] || null;
}

function izracunajRezanjeTemplate(rezanje = {}, idealnaSirinaMaterijala = "") {
    const stvarnaSirina = nnum(rezanje.sirinaMaterijala) || nnum(idealnaSirinaMaterijala);
    const sirinaTrake = nnum(rezanje.sirinaTrake);
    const brojTraka = Math.max(0, Math.floor(nnum(rezanje.brojTraka)));
    const rucneTrake = String(rezanje.sirineTraka || "")
        .split(",")
        .map(x => nnum(x))
        .filter(Boolean);
    const trake = rucneTrake.length ? rucneTrake : Array.from({ length: brojTraka }, () => sirinaTrake).filter(Boolean);
    const ukupnoTrake = trake.reduce((a, b) => a + b, 0);
    const ukupniOtpad = Math.max(0, stvarnaSirina - ukupnoTrake);
    const otpadLevo = ukupniOtpad / 2;
    const otpadDesno = ukupniOtpad / 2;
    const prekoSirine = ukupnoTrake > stvarnaSirina;
    const iskoriscenje = stvarnaSirina ? Math.min(100, (ukupnoTrake / stvarnaSirina) * 100) : 0;
    const predlogValjka = predloziValjakKasiranja(nnum(idealnaSirinaMaterijala) || stvarnaSirina);
    return { stvarnaSirina, sirinaTrake, brojTraka, trake, ukupnoTrake, ukupniOtpad, otpadLevo, otpadDesno, prekoSirine, iskoriscenje, predlogValjka };
}

const emptyLayer = { vrsta: "", pod_vrsta: "", oznaka_materijala: "", proizvodjac: "", material: "", debljina: "", koeficijent: "", gm2: "", sirina: "", kg: "", metara: "", cena: "" };

const kesaOptions = [
    { key: "duplofan", label: "Duplofan traka", price: "0.5€" },
    { key: "eurozumba", label: "Eurozumba", price: "1.5€" },
    { key: "okrugla_zumba", label: "Okrugla zumba", price: "0.8€" },
    { key: "kosa_klapna", label: "Kosa klapna", price: "0.5€" },
    { key: "anleger", label: "Anleger", price: "2€" },
    { key: "utor", label: "Utor", price: "" },
    { key: "stampa", label: "Štampa", price: "1.2€" },
    { key: "poprecna_perf", label: "Poprečna perf.", price: "" },
    { key: "bocni_var", label: "Bočni var", price: "1€" },
    { key: "kontinualni_var", label: "Kontinualni var", price: "1€" },
    { key: "poprecni_var", label: "Poprečni var", price: "1€" },
    { key: "falta_dno", label: "Falta na dnu", price: "1.5€" },
    { key: "var_dno", label: "Var na dnu", price: "1€" },
    { key: "otvor_dno", label: "Otvor na dnu", price: "2€" },
    { key: "pakovanje_trn", label: "Pakovanje na trnu", price: "" },
    { key: "busene_rupe", label: "Bušene rupe", price: "5€" },
    { key: "adh_traka", label: "ADH traka", price: "1€" },
    { key: "ojacanje", label: "Ojačanje", price: "" },
    { key: "toplotni_var", label: "Termo/toplotni var", price: "" },
    { key: "mikroperforacija", label: "Mikroperforacija", price: "" }
];

const defaultForm = {
    type: "folija",
    naziv: "",
    kupac: "",
    sifra: "",
    pisBroj: "",                  // Broj naloga iz PIS-a — prolazi kroz svaku operaciju
    brojPorudzbine: "",           // Broj porudžbine — ide uz PIS broj kroz nalog
    datumIsporuke: "",            // Datum isporuke (rok) — ide u nalog (radni_nalozi.datum_isporuke) i prikazuje se kod glavnih naloga
    nedeljaIsporuke: "",          // Nedelja isporuke (KW) — prikazuje se uz Rok na nalozima (folija/kesa/špulna)
    svrha: "",                    // ZA ŠTA je proizvod (npr. "folija za posudu PE", "duplex za sir", "kesa za kafu")
    // Tok proizvodnje (faze) — SAMO INFORMATIVNO: redosled faza kroz koje proizvod prolazi.
    // Snima se uz templejt i uvek se vidi kad se otvori. NE utiče na auto-logiku operacija/naloga.
    faze: [],
    napomena: "",
    // Napomena PO OPERACIJI — unosi se ovde, povlači se na odgovarajući nalog operacije
    napomene: { materijal: "", stampa: "", lakiranje: "", kasiranje: "", rezanje: "", formatiranje: "", kesa: "", spulna: "" },
    porucenaKolicina: "",
    jedinicaUnosa: "m",          // "m" = metri gotove trake | "kom" | "kg"
    // Prodajna cena proizvoda (za vrednost naloga na Dashboardu).
    // Jedinica zavisi od tipa: folija = €/m | €/kg | €/1000m ; kesa = €/1000kom ; špulna = €/m² | €/špulni | €/1000m
    prodajnaCena: "",
    prodajnaJedinica: "",        // prazno = podrazumevana za tip (m / 1000kom / m2)
    folijaSkart: "5",            // dodatak/škart % na matičnu rolnu (podrazumevano 5)
    dimenzijaSirina: "",
    dimenzijaDuzina: "",
    idealnaSirinaMaterijala: "",
    formatnaSirina: "",          // širina na koju se matična seče u FORMATIRANJU (prazno = bez formatiranja; cilj pada na idealnu)
    folija: {
        datumProizvodnje: "",
        rokIsporuke: "",
        status: "u_pripremi",
        dimenzija: "",
        // Režim „formati" — matična rolna se reže na više užih formata + perforacija po formatu.
        formatiRezim: false,
        // Formati + štampa: neki formati-proizvodi SE štampaju → pravi se i nalog za štampu.
        formatiStampa: false,
        formati: [],
        layers: [
            { material: "", debljina: "", sirina: "", kg: "", metara: "" }
        ],
        stampa: {
            masina: "",
            strana: "",
            obimValjka: "",
            brojBoja: "",
            klise: "",
            precnikHilzne: "",
            smerOdmotavanja: "",
            stamparija: "",
            boje: []
        },
        kasiranje: {
            tipLepka: "",
            odnosLepka: "",
            nanosLepka: "",
            brojKasiranja: "",
            materijalABC: "",
            napomena: ""
        },
        rezanje: {
            sirinaMaterijala: "",
            sirinaTrake: "",
            brojTraka: "",
            precnikRolne: "",
            duzinaRolne: "",
            dorada: "",
            smerGP: "",
            sirineTraka: "",
            nacinPakovanja: "",
            rasporedOtpada: "obe"
        },
        kpdf: {
            enabled: false,
            tip: "KPDF",
            odnos: "30/60",
            razmak: "",
            sirina: "",
            pozicija: "",
            smer: "poprečno",
            napomena: ""
        },
        finalRoll: {
            enabled: true,
            prikaz: "finalna_rolna",
            smerOdmotavanja: "Na glavu",
            stampaStrana: "Spolja",
            hilzna: "",
            precnik: "",
            duzina: "",
            oznaka: ""
        }
    },
    kesa: {
        naziv: "",
        kolicina: "10000",
        skart: "10",
        datum: "",
        marza: "30",
        sirina: "200",
        duzina: "400",
        klapna: "50",
        falta: "50",
        takt: "50",
        ban: "1",
        koef_isk: "0.7",            // koeficijent iskorišćenja mašine (mašinski trošak u kalkulaciji)
        cena_mas_sat: "",           // cena mašine po satu (€/h)
        tolerancija: "±10%",
        grafika: "Novi posao",
        layers: [{ material: "OPP", debljina: "15", tezina: "27.3", cena: "2.9" }],
        tipKese: "flach",
        viewMode: "front",
        zoomLevel: "100",
        options: {},
        positions: {},
        // Pre-korak na rezaču (kao kod folije): formiranje (sečenje na idealnu širinu) i/ili
        // perforacija PRE nego što materijal ode na mašinu za kese. Kad je bar jedno uključeno,
        // nalog dobija operaciju „perforacija_rezanje" (rezač) pre operacije „kesa".
        formiranjePreKese: false,
        perforacijaPreKese: false,
        perforacija: null,          // isti oblik kao folija (PerforacijaEditor): { tip, odVrha, odDna, sirina, visina, razmakRupa, linije[] }
        formiranjeNapomena: "",
        // Slika za IZGLED NA SKICI KESE — ODVOJEN fajl od dizajna za štampu.
        skicaDizajn: {},
        // Napomene po operacijama (inline, kao kod folije) — povlače se na odgovarajući nalog
        materijalNapomena: "",
        kasiranje: { napomena: "" },
        izradaNapomena: "",
        // Ceo blok za štampu — kao kod folije (parametri + boje/stanice + dizajn na rolni)
        stampa: {
            masina: "",
            strana: "",
            obimValjka: "",
            brojBoja: "",
            klise: "",
            precnikHilzne: "",
            smerOdmotavanja: "",
            stamparija: "",
            napomena: "",
            boje: [],
            dizajn: {}
        },
        transportKg: "0.35",
        pakovanje: "U bunt ide 200 kom"
    },
    spulna: {
        naziv: "",
        materijal: "Papir silikonizirani 60gr",
        layers: [{ vrsta: "PAPIR", oznaka: "SILIKON", debljina: "60", koeficijent: "1.00", gm2: "60", sirina: "360", cena: "" }],
        // narudžbina
        kolicina: "",
        jedinicaUnosa: "m2",        // m2 | kom (špulni) | kg | m (trake)
        skart: "0",
        // materijal / strane
        sideA: "Silikon",
        sideB: "Papir",
        // dimenzije
        W: "25",
        Da: "158",
        Di: "152",
        C: "0",
        G: "0",
        T: "180",
        D: "380",
        sirinaMaterijala: "360",
        maxMetara: "8000",
        sirinaHilzne: "300",
        smer: "Gap winding",
        // pakovanje
        kutija: "",
        rolniPoPaleti: "18",
        napomena: "",
        // Napomene po operacijama (inline) — materijal i formatiranje; `napomena` = izrada špulne
        materijalNapomena: "",
        formatiranje: { napomena: "" },
        // KAŠIRANJE (lamiranje slojeva) — iste opcije kao kod folije; nastaje kad ima više slojeva.
        kasiranje: {
            tipLepka: "",
            odnosLepka: "",
            nanosLepka: "",
            brojKasiranja: "",
            materijalABC: "",
            napomena: ""
        }
    },
    // ── TABAK (ravan list) — UVEK se reže iz matične rolne (kao folija formati).
    //    Operacije: Materijal → (Štampa) → (Kaширanje ako 2+ sloja) → Rezanje na tabake + dorada.
    //    ban = širina_materijala ÷ širina_tabaka (koliko tabaka ide popreko), korak = dužina tabaka.
    tabak: {
        naziv: "",
        kolicina: "",
        jedinicaUnosa: "kom",       // tabaci se broje u komadima (info i m² / kg)
        skart: "5",
        // Dimenzije tabaka (ravan list) + širina ulazne matične rolne
        sirina: "",                 // širina tabaka (mm)
        duzina: "",                 // dužina tabaka (mm)
        sirinaMaterijala: "",       // širina matične rolne (mm)
        takt: "50",                 // takt mašine (tabaka/min) — prelazi u kalkulaciju (mašinski trošak)
        ban: "1",                   // tabaka po taktu — prelazi u kalkulaciju
        koef_isk: "0.7",            // koeficijent iskorišćenja mašine
        cena_mas_sat: "",           // cena mašine po satu (€/h)
        // Slojevi/materijali — kao folija (Vrsta·PodVrsta·Oznaka·Proizvođač·Debljina→težina + Š/L)
        layers: [{ vrsta: "OPP", material: "OPP", debljina: "30", gm2: "27.3", tezina: "27.3", cena: "2.9" }],
        // Štampa — pun blok kao kod folije (stampaSe uključuje operaciju; boje + dizajn + više dizajna)
        stampa: {
            stampaSe: false,
            masina: "", strana: "", obimValjka: "", brojBoja: "", klise: "",
            precnikHilzne: "", smerOdmotavanja: "", stamparija: "", napomena: "", boje: [], dizajn: {}, viseDizajna: { enabled: false }
        },
        // Kaширanje (lamiranje slojeva) — iste opcije kao folija
        kasiranje: { tipLepka: "", odnosLepka: "", nanosLepka: "", brojKasiranja: "", materijalABC: "", napomena: "" },
        // Lakiranje — kao folija (zasebna operacija kad je sloj označen „lak")
        lakiranje: { tip: "", masina: "", strana: "", nanos: "", pokrivenost: "", susenje: "", napomena: "" },
        // Rezanje na tabake (matična → tabaci š×d)
        rezanje: {
            sirinaMaterijala: "", precnikRolne: "", duzinaRolne: "",
            dorada: "", nacinPakovanja: "", rasporedOtpada: "obe"
        },
        // Dorada/opcije (sve na nalogu za rezanje tabaka)
        perforacija: null,          // isti oblik kao folija (PerforacijaEditor)
        rupe: null,                 // rupe/zumbe (pozicije + prečnik)
        presavijanje: false,        // presavijanje tabaka
        pakovanjeHrana: false,      // pakovanje za hranu
        // Napomene po operacijama (inline, kao kod folije)
        materijalNapomena: "",
        izradaNapomena: "",
        pakovanje: ""
    },
    // ── POLUCREVO — folija koja se PRESAVIJA po dužini u polucrevo.
    //    Širina materijala (ravna folija) = 2 × širina polucreva (+ falta kad je ima).
    //    Operacije: Materijal → (Štampa) → (Kaширanje) → (Perforacija) → Rezanje → Pravljenje creva.
    //    Varijante zatvaranja: samo presavijanje | + uzdužni var (poluzatvoreno) | + falta/dno.
    polucrevo: {
        naziv: "",
        kolicina: "",
        jedinicaUnosa: "m",         // m = metri gotovog polucreva | kg
        skart: "5",
        // Dimenzija: širina polucreva (gotova, presavijena). Ravna folija = 2×širina (+ falta).
        sirina: "",                 // širina polucreva (mm)
        // Varijante zatvaranja
        imaVar: false,              // uzdužni var na suprotnoj ivici od presavijanja (poluzatvoreno)
        imaFalta: false,            // falta/dno
        falta: "",                  // dubina falte (mm) — dodaje se na širinu ravne folije
        imaKlapna: false,           // klapna sa strane (poluzatvoreno)
        klapna: "",                 // širina klapne (mm) — dodaje se na širinu ravne folije
        // Širina ulazne matične rolne (kao folija) — iz nje se seku trake ravne folije
        sirinaMaterijala: "",
        // Slojevi/materijali — kao folija (Vrsta·PodVrsta·Oznaka·Proizvođač·Debljina→težina + Š/L)
        layers: [{ vrsta: "OPP", material: "OPP", debljina: "40", gm2: "36.4", tezina: "36.4", cena: "2.9" }],
        // Štampa — pun blok kao kod folije (stampaSe uključuje operaciju; boje + dizajn + više dizajna)
        stampa: {
            stampaSe: false,
            masina: "", strana: "", obimValjka: "", brojBoja: "", klise: "",
            precnikHilzne: "", smerOdmotavanja: "", stamparija: "", napomena: "", boje: [], dizajn: {}, viseDizajna: { enabled: false }
        },
        // Kaширanje (lamiranje slojeva) — kao folija
        kasiranje: { tipLepka: "", odnosLepka: "", nanosLepka: "", brojKasiranja: "", materijalABC: "", napomena: "" },
        // Lakiranje — kao folija
        lakiranje: { tip: "", masina: "", strana: "", nanos: "", pokrivenost: "", susenje: "", napomena: "" },
        // Perforacija — kao folija (PerforacijaEditor)
        perforacija: null,
        rupe: null,
        // Rezanje (matična → trake ravne folije) + oznaka var/otvor po traci
        rezanje: {
            sirinaMaterijala: "", brojTrakaOverride: "", precnikRolne: "", duzinaRolne: "",
            nacinPakovanja: "", rasporedOtpada: "obe",
            // Oznaka ivica na preseku polucreva: presavljanje je jedna ivica; var/otvor je suprotna.
            // "otvor" = otvorena ivica (samo presavijanje) | "var" = uzdužni var (poluzatvoreno)
            suprotnaIvica: "otvor",
        },
        // Pravljenje creva — operacija (mašina, var, falta, napomena) [parametri u Fazi 2]
        pravljenjeCreva: { masina: "", varPozicija: "", napomena: "" },
        // Napomene po operacijama (inline, kao kod folije)
        materijalNapomena: "",
        izradaNapomena: "",
        pakovanje: ""
    }
};

function clone(obj) { return JSON.parse(JSON.stringify(obj)); }
// Ukloni velike base64 slike (data:...) iz objekta pre upisa u localStorage — kalkulacija ih ne
// koristi, a prepune localStorage kvotu (greška „setItem ... exceeded the quota"). Original u bazi ostaje ceo.
function stripBigData(v) {
    if (typeof v === "string") return (v.length > 1500 && /^data:/i.test(v)) ? "" : v;
    if (Array.isArray(v)) return v.map(stripBigData);
    if (v && typeof v === "object") { const o = {}; for (const k in v) o[k] = stripBigData(v[k]); return o; }
    return v;
}
// Siguran upis u localStorage: ako pukne kvota, probaj bez velikih slika, pa oslobodi zaostale ključeve.
function lsSetSafe(key, obj) {
    try { localStorage.setItem(key, JSON.stringify(obj)); return true; } catch (e) { }
    try { localStorage.setItem(key, JSON.stringify(stripBigData(obj))); return true; } catch (e) { }
    try { localStorage.removeItem("maropack_template_kalkulacije"); } catch (e) { }
    try { localStorage.setItem(key, JSON.stringify(stripBigData(obj))); return true; } catch (e) { }
    return false;
}

// ── OBRNUTI SMER: kalkulacija → templejt ───────────────────────────────────
// Kalkulacija upiše payload (oblikovan kao delimična templejt-forma) u localStorage,
// a editor ga spoji preko trenutne forme. Nizovi (layers) i objekat options se ZAMENE,
// ostala ugnježdena polja (perforacija/rezanje/mašina) ostaju netaknuta.
function deepMergeForma(dst, src) {
    if (Array.isArray(src)) return src.slice();
    if (src && typeof src === "object") {
        const out = (dst && typeof dst === "object" && !Array.isArray(dst)) ? { ...dst } : {};
        Object.keys(src).forEach((k) => { if (src[k] !== undefined) out[k] = deepMergeForma(out[k], src[k]); });
        return out;
    }
    return src;
}

// KALKULACIJA → POSTOJEĆI TEMPLEJT: spaja podatke iz kalkulacije preko sačuvanog templejta.
//  • prazne vrednosti iz kalkulacije ("" / null) NE brišu ono što templejt već ima;
//  • false / 0 su prave vrednosti (npr. odčekirana opcija) i prenose se;
//  • slojevi (layers): isti materijal na istom mestu se dopunjava, drugačiji se zamenjuje.
function spojiIzKalkulacije(dst, src, kljuc) {
    const prazno = (v) => v === undefined || v === null || v === "";
    if (Array.isArray(src)) {
        if (!src.length) return Array.isArray(dst) ? dst : src;
        if (kljuc === "layers" && Array.isArray(dst)) {
            const nrm = (l) => String((l && (l.vrsta || l.tip || l.material || l.materijal)) || "").trim().toLowerCase() + "|" + String((l && (l.debljina ?? l.deb)) ?? "").trim();
            return src.map((l, i) => (dst[i] && nrm(dst[i]) === nrm(l)) ? spojiIzKalkulacije(dst[i], l) : l);
        }
        return src.slice();
    }
    if (src && typeof src === "object") {
        const out = (dst && typeof dst === "object" && !Array.isArray(dst)) ? { ...dst } : {};
        Object.keys(src).forEach((k) => {
            if (prazno(src[k]) && !prazno(out[k])) return;
            out[k] = spojiIzKalkulacije(out[k], src[k], k);
        });
        return out;
    }
    return src;
}

// Nađi red u tabeli `proizvodi` od kog potiče kalkulacija (id reda → template_id → product_master_id).
async function nadjiProizvodZaPrenos(t, payload) {
    const jedan = async (kol, vr) => {
        try {
            const { data } = await supabase.from("proizvodi").select("*").eq(kol, vr).order("id", { ascending: true }).limit(1);
            return (data && data[0]) || null;
        } catch (e) { return null; }
    };
    const ceo = (v) => { const n = Number(v); return (Number.isInteger(n) && n > 0 && n < 2000000000) ? n : null; };
    const tekst = (v) => (typeof v === "string" && v.trim()) ? v.trim() : null;
    const pmid = tekst(t.product_master_id) || tekst(payload.product_id);
    const tid = tekst(t.template_id) || tekst(t.product_template_id);
    let red = null;
    const id1 = ceo(payload.product_row_id) || ceo(t.product_template_id) || ceo(payload.product_id);
    if (id1) red = await jedan("id", id1);
    if (!red && tid) red = await jedan("template_id", tid);
    if (!red && pmid) red = await jedan("product_master_id", pmid);
    // Rezervni ID-jevi koje Baza proizvoda sama sklapa kad kolona nije popunjena: "PROD-12" / "TPL-12"
    if (!red) {
        const m = String(pmid || "").match(/^PROD-(\d{1,9})$/) || String(tid || "").match(/^TPL-(\d{1,9})$/);
        if (m && ceo(m[1])) red = await jedan("id", ceo(m[1]));
    }
    return red;
}

// ─────────────────────────────────────────────────────────────────────────────
// ŠPULNA — obračun. Isti lanac kao u nalogu (NalogLayoutPRO.spulnaD),
// proveren protiv Excel naloga 0150/2026 (Lil Packaging, trake 20 mm):
//   156 špulni × 20.000 m = 3.120.000 m  →  × 0,020 m (W) = 62.400 m²
//   62.400 m² × 60 g/m² = 3.744 kg   ·   480 ÷ 20 = 24 trake  →  matična 130.000 m
// ─────────────────────────────────────────────────────────────────────────────
function spulnaObracun(form) {
    const N_ = (v) => Number(String(v ?? "").replace(",", ".")) || 0;
    const p = form.spulna || {};
    const W = N_(p.W);
    const sirMat = N_(p.sirinaMaterijala) || N_(form.idealnaSirinaMaterijala);
    const maxM = N_(p.maxMetara);
    const gm2 = (p.layers || []).reduce((a, l) => a + (N_(l.gm2) || N_(l.debljina) * N_(l.koeficijent)), 0);
    const skart = N_(p.skart);
    const jed = p.jedinicaUnosa || "m2";
    const v = N_(p.kolicina);
    const greske = [];

    let m2 = 0;
    if (jed === "kom") m2 = v * maxM * (W / 1000);
    else if (jed === "kg") m2 = gm2 > 0 ? (v * 1000) / gm2 : 0;
    else if (jed === "m") m2 = v * (W / 1000);
    else m2 = v;

    const m2Rad = m2 * (1 + skart / 100);
    const ukupnoM = W > 0 ? m2Rad / (W / 1000) : 0;
    const spulni = maxM > 0 ? Math.ceil(ukupnoM / maxM) : 0;
    const N = W > 0 ? Math.max(1, Math.floor(sirMat / W)) : 1;
    const metriMat = N > 0 ? ukupnoM / N : ukupnoM;
    const kg = m2Rad * gm2 / 1000;
    const poPaleti = N_(p.rolniPoPaleti) || 18;

    if (!W) greske.push("Nema širine trake (W).");
    if (!maxM) greske.push("Nema max metara na špulni.");
    if (!gm2) greske.push("Slojevi nemaju g/m².");
    if (!sirMat) greske.push("Nema širine materijala.");
    if (W && sirMat && N * W > sirMat) greske.push(N + " × " + W + " mm ne staje u " + sirMat + " mm.");

    return {
        W, sirMat, maxM, gm2, skart, jed,
        m2: Math.round(m2), m2Rad: Math.round(m2Rad),
        ukupnoM: Math.round(ukupnoM),
        spulni, hilzne: spulni, kutije: spulni,
        palete: poPaleti > 0 ? spulni / poPaleti : 0,
        N, otpad: Math.max(0, sirMat - N * W),
        metriMat: Math.round(metriMat),
        kg: +kg.toFixed(1),
        slojevi: (p.layers || []).map((l, i) => {
            const g = N_(l.gm2) || N_(l.debljina) * N_(l.koeficijent);
            return {
                naziv: l.oznaka || l.vrsta || ("Sloj " + (i + 1)),
                gm2: g,
                kg: +(m2Rad * g / 1000).toFixed(1),
                metara: Math.ceil(metriMat),
            };
        }),
        greske,
    };
}
// Metraža materijala za nalog: kesa = kom × (druga dimenzija) ÷ ban × (1+škart%); idealna širina = 2×(izabrana)+klapna+falta; folija/špulna = poručena (m) × 1.05
function orderMetraze(f) {
    const n = (v) => Number(String(v ?? "").replace(",", ".")) || 0;
    if (f.type === "kesa") {
        const k = f.kesa || {};
        const duzina = n(k.duzina), klapna = n(k.klapna), falta = n(k.falta);
        const W = n(k.sirina);                               // širina kese
        const sm = n(k.sirinaMaterijala) || n(f.idealnaSirinaMaterijala); // širina materijala (web) — jedinstveno polje gore
        const orient = k.orijentacija || "sirina";           // "sirina" = kesa po širini uz materijal
        // IDEALNA ŠIRINA (popreko, određuje BAN) = 2×(izabrana dimenzija) + klapna + falta.
        //   Duplo platno (prednji+zadnji zid, presavijena folija/crevo) → ZID se duplira (×2),
        //   a klapna i falta se dodaju JEDNOM. Korak uz traku = DRUGA dimenzija (jednom, bez ×2).
        //  • "duzina": popreko = 2×dužina+klapna+falta (ban), korak = širina kese
        //  • "sirina": popreko = 2×širina+klapna+falta (ban), korak = dužina kese
        // IDEALNA ŠIRINA (popreko, određuje ban) = 2×(izabrana dimenzija) + klapna + falta (klapna/falta JEDNOM)
        const acrossWeb = orient === "duzina" ? (2 * duzina + klapna + falta) : (2 * W + klapna + falta);
        const alongWeb = orient === "duzina"
            ? W                                        // po dužini: širina kese ide uz traku (druga dimenzija, bez ×2)
            : duzina;                                  // po širini: dužina kese ide uz traku (druga dimenzija, bez ×2)
        const banAuto = (sm > 0 && acrossWeb > 0) ? Math.max(1, Math.floor(sm / acrossWeb)) : 0;
        // Ručno upisan ban ima prednost; inače se računa iz širine materijala i orijentacije.
        const ban = Math.max(1, n(k.ban) || banAuto || 1);
        const kom = n(k.kolicina), skart = n(k.skart);
        const duzM = alongWeb / 1000;         // korak duž trake, m (duplo platno uračunato)
        const mTrake = kom * duzM;            // metri gotove trake
        const mMat = ban > 0 ? mTrake / ban : mTrake;  // metri matične rolne (ban puta kraća)
        return {
            kol: Math.round(mMat),
            kolPlus: Math.ceil(mMat * (1 + skart / 100)),
            kom, duzM, ban, orient, banAuto,
            mTrake: Math.round(mTrake),
        };
    }
    if (f.type === "folija") {
        // Ne cita vise sirovu porucenaKolicina kao metre! Ide kroz folijaObracun,
        // koji postuje jedinicu unosa (kom/kg/m) i BROJ TRAKA.
        // kol / kolPlus su METRI MATICNE ROLNE - to je ono sto se skida iz magacina.
        const ob = folijaObracun(f);
        return {
            kol: ob.metriMat, kolPlus: ob.metriMatPlus,
            kom: ob.kom, duzM: ob.korakM,
            ban: ob.N, mTrake: ob.metriTrake,
            slojevi: ob.slojevi, kgUkupno: ob.kgUkupno,
        };
    }
    if (f.type === "spulna") {
        const ob = spulnaObracun(f);
        // kol / kolPlus = METRI MATIČNE ROLNE — to se skida iz magacina.
        return {
            kol: ob.metriMat, kolPlus: ob.metriMat,
            kom: ob.spulni, duzM: 0,
            ban: ob.N, mTrake: ob.ukupnoM,
            slojevi: ob.slojevi, kgUkupno: ob.kg,
        };
    }
    if (f.type === "polucrevo") {
        const ob = polucrevoObracun(f);
        // kol / kolPlus = METRI MATIČNE ROLNE — to se skida iz magacina (kao folija).
        return {
            kol: ob.metriMat, kolPlus: ob.metriMatPlus,
            kom: 0, duzM: 0, ban: ob.N, mTrake: ob.metriCrevo,
            slojevi: ob.slojevi, kgUkupno: ob.kgUkupno,
        };
    }
    if (f.type === "tabak") {
        // Tabak se reže iz matične rolne: ban = širina_materijala ÷ širina_tabaka (tabaka popreko),
        // korak uz traku = dužina tabaka. Metri matične = (redova) × dužina, redova = ceil(kom ÷ ban).
        const t = f.tabak || {};
        const W = n(t.sirina), L = n(t.duzina);
        const WM = n(t.sirinaMaterijala) || n(f.idealnaSirinaMaterijala);
        const kom = n(t.kolicina), skart = n(t.skart);
        const ban = (WM > 0 && W > 0) ? Math.max(1, Math.floor(WM / W)) : 1;
        const duzM = L / 1000;                         // korak uz traku, m
        const redova = ban > 0 ? Math.ceil(kom / ban) : kom;
        const mMat = redova * duzM;                    // metri matične rolne
        return {
            kol: Math.round(mMat),
            kolPlus: Math.ceil(mMat * (1 + skart / 100)),
            kom, duzM, ban,
            mTrake: Math.round(kom * duzM),            // informativno (ukupna dužina tabaka)
        };
    }
    const kol = n(f.porucenaKolicina);
    return { kol, kolPlus: Math.ceil(kol * 1.05), kom: 0, duzM: 0 };
}

// VREDNOST NALOGA = prodajna cena × prodata količina (u jedinici cene), BEZ škarta.
// Jedinice cene po tipu: folija = m | kg | 1000m ; kesa = 1000kom ; špulna = m2 | spulna | 1000m.
// Koristi iste obračune (folijaObracun/spulnaObracun/orderMetraze) koji pretvaraju
// poručenu količinu (u njenoj jedinici) u metre/kg/kom/m²/špulni.
function prodajnaJedinicaZaTip(tip) { return (tip === "kesa" || tip === "tabak") ? "1000kom" : tip === "spulna" ? "m2" : "m"; }
// ISO nedelja (KW) iz datuma "YYYY-MM-DD" → broj nedelje (1..53), ili "" ako nema datuma.
function isoKWBroj(dateStr) {
    var m = String(dateStr || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return "";
    var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    var day = (d.getUTCDay() + 6) % 7;            // pon=0..ned=6
    d.setUTCDate(d.getUTCDate() - day + 3);       // četvrtak te nedelje
    var prvi = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
    var dow = (prvi.getUTCDay() + 6) % 7;
    prvi.setUTCDate(prvi.getUTCDate() - dow + 3);
    return 1 + Math.round((d - prvi) / (7 * 24 * 3600 * 1000));
}
function izracunajVrednostNaloga(form) {
    const N_ = (v) => Number(String(v ?? "").replace(",", ".")) || 0;
    const tip = form && form.type;
    const cena = N_(form && form.prodajnaCena);
    const jed = (form && form.prodajnaJedinica) || prodajnaJedinicaZaTip(tip);
    if (!(cena > 0)) return { vrednost: 0, jedinica: jed, cena: 0, kolicina: 0 };
    let qty = 0;
    try {
        if (tip === "kesa") {
            const kom = N_(form.kesa && form.kesa.kolicina) || (orderMetraze(form).kom || 0);
            qty = jed === "1000kom" ? kom / 1000 : kom;
        } else if (tip === "folija") {
            const unos = form.jedinicaUnosa || "m";           // jedinica poručene količine: m | kom | kg
            const Q = N_(form.porucenaKolicina);
            if (jed === unos) qty = Q;                         // ista jedinica → DIREKTNO (m=m, kg=kg, kom=kom)
            else if (jed === "1000m" && unos === "m") qty = Q / 1000;
            else {                                             // različite jedinice → konverzija preko obračuna
                const ob = folijaObracun(form, 0);            // škart 0 = prodajna količina
                qty = jed === "kg" ? ob.kgUkupno : (jed === "1000m" ? ob.metriTrake / 1000 : ob.metriTrake);
            }
        } else if (tip === "spulna") {
            const unos = (form.spulna && form.spulna.jedinicaUnosa) || "m2"; // m2 | kom (špulni) | kg | m
            const Q = N_(form.spulna && form.spulna.kolicina);
            if (jed === "m2" && unos === "m2") qty = Q;        // ista jedinica → DIREKTNO
            else if (jed === "spulna" && unos === "kom") qty = Q;
            else if (jed === "1000m" && unos === "m") qty = Q / 1000;
            else {                                             // različite jedinice → konverzija preko obračuna
                const ob = spulnaObracun({ ...form, spulna: { ...(form.spulna || {}), skart: 0 } });
                qty = jed === "spulna" ? ob.spulni : (jed === "1000m" ? ob.ukupnoM / 1000 : ob.m2);
            }
        } else if (tip === "tabak") {
            const kom = N_(form.tabak && form.tabak.kolicina) || (orderMetraze(form).kom || 0);
            qty = jed === "1000kom" ? kom / 1000 : kom;
        } else if (tip === "polucrevo") {
            const unos = (form.polucrevo && form.polucrevo.jedinicaUnosa) || "m";
            const Q = N_(form.polucrevo && form.polucrevo.kolicina);
            if (jed === unos) qty = Q;                          // ista jedinica → direktno (m=m, kg=kg)
            else if (jed === "1000m" && unos === "m") qty = Q / 1000;
            else {
                const ob = polucrevoObracun({ ...form, polucrevo: { ...(form.polucrevo || {}), skart: 0 } });
                qty = jed === "kg" ? ob.kgUkupno : (jed === "1000m" ? ob.metriCrevo / 1000 : ob.metriCrevo);
            }
        }
    } catch (e) { qty = 0; }
    return { vrednost: +(cena * (qty || 0)).toFixed(2), jedinica: jed, cena, kolicina: +((qty || 0)).toFixed(2) };
}

// ─────────────────────────────────────────────────────────────────────────────
// FOLIJA — jedan izvor istine. Unos može biti KOM, KG ili M (metri gotove trake).
// Ključno pravilo: rezanje NE skraćuje dužinu — MULTIPLICIRA je po traci.
//   metri trake         = kom × korak
//   metri MATIČNE rolne = metri trake / N        ← ovo je ranije nedostajalo
//   m²                  = metri matične × ulazna širina
//   kg                  = m² × g/m²
// ─────────────────────────────────────────────────────────────────────────────
function folijaObracun(form, skartPct) {
    const N_ = (v) => Number(String(v ?? "").replace(",", ".")) || 0;
    // Dodatak (škart) %: prosleđen argument ima prednost, inače iz forme (folijaSkart), podrazumevano 5.
    if (skartPct === undefined || skartPct === null) skartPct = N_(form && form.folijaSkart) || 5;
    const layers = (form.folija?.layers || []).filter(l => N_(l.gm2 ?? l.tezina ?? l.tezinaGm2) > 0 || (N_(l.debljina) && N_(l.koeficijent)));
    const rez = form.folija?.rezanje || {};

    const sirMatMm = N_(rez.sirinaMaterijala) || N_(form.idealnaSirinaMaterijala);
    const trakaMm = N_(rez.sirinaTrake) || N_(form.dimenzijaSirina);
    const korakM = N_(form.dimenzijaDuzina) / 1000;                 // dužina jednog komada duž trake
    const sirMatM = sirMatMm / 1000;

    // Broj traka: ručni override ima prednost, inače auto po širini
    const rucno = Math.floor(N_(rez.brojTrakaOverride));
    const N = rucno > 0 ? rucno
        : (sirMatMm && trakaMm ? Math.max(1, Math.floor(sirMatMm / trakaMm)) : 1);

    const totalGm2 = layers.reduce((a, l) => {
        const g = N_(l.gm2 ?? l.tezina ?? l.tezinaGm2);
        return a + (g || N_(l.debljina) * N_(l.koeficijent));
    }, 0);

    const jed = form.jedinicaUnosa || "m";
    const v = N_(form.porucenaKolicina);
    const greske = [];

    let kom = 0, metriTrake = 0, metriMat = 0;

    if (jed === "kom") {
        kom = v;
        metriTrake = kom * korakM;
        metriMat = N ? metriTrake / N : 0;
        if (!korakM) greske.push("Za unos u KOM treba dimenzija — dužina (mm).");
    } else if (jed === "kg") {
        const m2 = totalGm2 > 0 ? (v * 1000) / totalGm2 : 0;
        metriMat = sirMatM > 0 ? m2 / sirMatM : 0;
        metriTrake = metriMat * N;
        kom = korakM > 0 ? metriTrake / korakM : 0;
        if (!totalGm2) greske.push("Za unos u KG slojevi moraju imati g/m².");
        if (!sirMatM) greske.push("Za unos u KG treba idealna širina materijala.");
    } else { // "m" — metri GOTOVE TRAKE (ono što kupac poručuje)
        metriTrake = v;
        metriMat = N ? metriTrake / N : 0;
        kom = korakM > 0 ? metriTrake / korakM : 0;
    }

    const f = 1 + (skartPct / 100);
    const metriMatPlus = metriMat * f;                              // ← ovo se skida iz magacina
    const m2Plus = metriMatPlus * sirMatM;

    if (trakaMm && sirMatMm && N * trakaMm > sirMatMm) {
        greske.push(`${N} × ${trakaMm} mm = ${N * trakaMm} mm ne staje u ${sirMatMm} mm.`);
    }

    const slojevi = layers.map((l, i) => {
        const g = N_(l.gm2 ?? l.tezina ?? l.tezinaGm2) || (N_(l.debljina) * N_(l.koeficijent));
        return {
            naziv: l.oznaka || l.komercijalnaOznaka || l.material || l.oznaka_materijala || l.vrsta || `Sloj ${i + 1}`,
            gm2: g,
            metara: Math.ceil(metriMatPlus),
            kg: +(g * sirMatM * metriMatPlus / 1000).toFixed(1),
        };
    });

    return {
        N, korakM, sirMatMm, trakaMm, totalGm2, skartPct,
        otpadMm: Math.max(0, sirMatMm - N * trakaMm),
        kom: Math.round(kom),
        komPoTraci: N ? Math.round(kom / N) : 0,
        metriTrake: Math.ceil(metriTrake),
        metriMat: Math.ceil(metriMat),
        metriMatPlus: Math.ceil(metriMatPlus),
        m2: +m2Plus.toFixed(1),
        slojevi,
        kgUkupno: +slojevi.reduce((a, s) => a + s.kg, 0).toFixed(1),
        greske,
    };
}
// POLUCREVO — folija presavijena po dužini. Ravna (flat) traka = 2×širina (+ falta).
// Iz matične (sirinaMaterijala) se seče N flat-traka; presavijanje NE menja dužinu, pa su
// metri gotovog polucreva = metri flat-trake. kg/m² se računaju kao kod folije.
function polucrevoObracun(form) {
    const N_ = (v) => Number(String(v ?? "").replace(",", ".")) || 0;
    const p = form.polucrevo || {};
    const rez = p.rezanje || {};
    const sirina = N_(p.sirina);                               // širina polucreva (gotova)
    const falta = p.imaFalta ? N_(p.falta) : 0;
    const klapna = p.imaKlapna ? N_(p.klapna) : 0;             // klapna sa strane → + ravna folija
    const flatTraka = sirina > 0 ? (2 * sirina + falta + klapna) : 0;   // širina ravne folije (jedna traka)
    const sirMatMm = N_(rez.sirinaMaterijala) || N_(p.sirinaMaterijala) || N_(form.idealnaSirinaMaterijala);
    const sirMatM = sirMatMm / 1000;
    const rucno = Math.floor(N_(rez.brojTrakaOverride));
    const N = rucno > 0 ? rucno : (sirMatMm && flatTraka ? Math.max(1, Math.floor(sirMatMm / flatTraka)) : 1);
    const totalGm2 = (p.layers || []).reduce((a, l) => {
        const g = N_(l.gm2 ?? l.tezina ?? l.tezinaGm2);
        return a + (g || N_(l.debljina) * N_(l.koeficijent));
    }, 0);
    const jed = p.jedinicaUnosa || "m";
    const v = N_(p.kolicina);
    const skart = N_(p.skart);
    const greske = [];

    let metriCrevo = 0, metriMat = 0;
    if (jed === "kg") {
        const m2 = totalGm2 > 0 ? (v * 1000) / totalGm2 : 0;
        metriMat = sirMatM > 0 ? m2 / sirMatM : 0;
        metriCrevo = metriMat * N;
        if (!totalGm2) greske.push("Za unos u KG slojevi moraju imati g/m².");
        if (!sirMatM) greske.push("Za unos u KG treba širina materijala.");
    } else { // "m" — metri gotovog polucreva (= metri flat-trake)
        metriCrevo = v;
        metriMat = N ? metriCrevo / N : 0;
    }
    const f = 1 + skart / 100;
    const metriMatPlus = metriMat * f;
    const m2Plus = metriMatPlus * sirMatM;

    if (flatTraka && sirMatMm && N * flatTraka > sirMatMm) greske.push(`${N} × ${flatTraka} mm = ${N * flatTraka} mm ne staje u ${sirMatMm} mm.`);
    if (!sirina) greske.push("Nema širine polucreva.");
    if (!sirMatMm) greske.push("Nema širine materijala (matične).");
    if (!totalGm2) greske.push("Slojevi nemaju g/m².");

    const slojevi = (p.layers || []).filter(l => N_(l.gm2 ?? l.tezina ?? l.tezinaGm2) > 0 || (N_(l.debljina) && N_(l.koeficijent))).map((l, i) => {
        const g = N_(l.gm2 ?? l.tezina ?? l.tezinaGm2) || (N_(l.debljina) * N_(l.koeficijent));
        return { naziv: l.oznaka || l.material || l.vrsta || `Sloj ${i + 1}`, gm2: g, metara: Math.ceil(metriMatPlus), kg: +(g * sirMatM * metriMatPlus / 1000).toFixed(1) };
    });

    return {
        sirina, falta, flatTraka, sirMatMm, N, totalGm2, skart,
        otpadMm: Math.max(0, sirMatMm - N * flatTraka),
        metriCrevo: Math.ceil(metriCrevo),
        metriMat: Math.ceil(metriMat),
        metriMatPlus: Math.ceil(metriMatPlus),
        m2: +m2Plus.toFixed(1),
        slojevi,
        kgUkupno: +slojevi.reduce((a, s) => a + s.kg, 0).toFixed(1),
        greske,
    };
}

function fieldStyle() { return { width: "100%", padding: "10px 12px", border: "1px solid #cbd5e1", borderRadius: 8, fontSize: 13, background: "#fff" }; }
function labelStyle() { return { display: "block", fontSize: 10, color: "#475569", fontWeight: 800, textTransform: "uppercase", marginBottom: 5, letterSpacing: 0.4 }; }
function cardStyle() { return { background: "#fff", border: "1px solid #e2e8f0", borderRadius: 12, padding: 16, boxShadow: "0 1px 2px rgba(15,23,42,.04)" }; }

function Section({ title, children, color = BLUE }) {
    return <div style={{ ...cardStyle(), marginBottom: 14 }}>
        <div style={{ borderBottom: `3px solid ${color}`, paddingBottom: 8, marginBottom: 14, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <h3 style={{ margin: 0, color, fontSize: 15, fontWeight: 900 }}>{title}</h3>
        </div>
        {children}
    </div>;
}

function Select({ label, value, onChange, options }) {
    return <div><label style={labelStyle()}>{label}</label><select value={value || ""} onChange={(e) => onChange(e.target.value)} style={fieldStyle()}>{options.map(o => { const val = (o && typeof o === "object") ? o.value : o; const lab = (o && typeof o === "object") ? o.label : o; return <option key={val} value={val}>{lab}</option>; })}</select></div>;
}

function ToggleButton({ active, children, onClick }) {
    return <button onClick={onClick} style={{ border: active ? `2px solid ${BLUE}` : "1px solid #e2e8f0", background: active ? "#eef2ff" : "#fff", color: active ? BLUE : "#334155", borderRadius: 10, padding: "10px 14px", fontWeight: 800, cursor: "pointer" }}>{children}</button>;
}

// ── FORMATI (rezanje + perforacija iz matične rolne) ──────────────────
// Režim folije: matična rolna se reže na više užih formata. Svaki format:
// širina × dužina × broj rolni + (opciono) perforacija (rupe=makro / linija=mikro + ivice).
let _FMT_UID = 1;
const noviFormat = (p = {}) => ({ _id: _FMT_UID++, sirina: "", duzina: "", rolni: "", palete: "", kolNaPaleti: "", napomena: "", perforacija: null, ...p });
function FormatiFolije({ formati = [], onChange }) {
    const rows = Array.isArray(formati) ? formati : [];
    const nn = (v) => Number(String(v ?? "").replace(",", ".")) || 0;
    const patch = (id, p) => onChange(rows.map((r) => (r._id === id ? { ...r, ...p } : r)));
    const add = () => onChange([...rows, noviFormat()]);
    const rm = (id) => onChange(rows.filter((r) => r._id !== id));
    const lab = { display: "block", fontSize: 10, color: "#475569", fontWeight: 800, textTransform: "uppercase", marginBottom: 5, letterSpacing: 0.4 };
    const ukM = rows.reduce((a, r) => a + nn(r.rolni) * nn(r.duzina), 0);
    return (
        <div>
            <div style={{ fontSize: 12, color: "#64748b", marginBottom: 10 }}>
                Zadaj formate (uže rolne) koji se režu iz matične. Program bira najbolju matičnu rolnu (najmanji otpad). Perforacija je opciona po formatu.
            </div>
            {rows.length === 0 && (
                <div style={{ fontSize: 12.5, color: "#94a3b8", fontWeight: 700, padding: "8px 0" }}>Još nema formata — dodaj prvi.</div>
            )}
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {rows.map((r, i) => {
                    const ukupno = nn(r.rolni) * nn(r.duzina);
                    const perfOn = !!r.perforacija;
                    return (
                        <div key={r._id} style={{ border: "1px solid #e2e8f0", borderRadius: 12, padding: 14, background: "#fff" }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                                <span style={{ fontSize: 11, fontWeight: 900, letterSpacing: 1, color: BLUE }}>FORMAT {String(i + 1).padStart(2, "0")}</span>
                                <button onClick={() => rm(r._id)} style={{ border: "1px solid #fecaca", background: "#fff5f5", color: RED, borderRadius: 8, width: 28, height: 28, cursor: "pointer", fontWeight: 900 }}>×</button>
                            </div>
                            <Grid cols={4}>
                                <Input label="Širina (mm)" type="number" value={r.sirina} onChange={(v) => patch(r._id, { sirina: v })} />
                                <Input label="Dužina / rolni (m)" type="number" value={r.duzina} onChange={(v) => patch(r._id, { duzina: v })} />
                                <Input label="Broj rolni (kom)" type="number" value={r.rolni} onChange={(v) => patch(r._id, { rolni: v })} />
                                <div>
                                    <label style={lab}>Ukupno</label>
                                    <input readOnly value={ukupno ? ukupno.toLocaleString("sr-RS") + " m" : "—"} style={{ width: "100%", padding: "10px 12px", border: "1px solid #e2e8f0", borderRadius: 9, background: "#f8fafc", fontWeight: 900, color: "#0f172a", boxSizing: "border-box" }} />
                                </div>
                                <Input label="Palete" value={r.palete} onChange={(v) => patch(r._id, { palete: v })} />
                                <Input label="Količina na paleti" value={r.kolNaPaleti} onChange={(v) => patch(r._id, { kolNaPaleti: v })} />
                            </Grid>
                            <div style={{ marginTop: 10 }}>
                                <Input label="Napomena (ide na nalog uz ovaj format)" value={r.napomena} onChange={(v) => patch(r._id, { napomena: v })} />
                            </div>
                            <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px dashed #e2e8f0" }}>
                                <label style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 800, color: "#9a3412", cursor: "pointer" }}>
                                    <input type="checkbox" checked={perfOn}
                                        onChange={(e) => patch(r._id, { perforacija: e.target.checked ? { tip: "linija", odVrha: 50, odDna: 50, sirina: nn(r.sirina) || 270, visina: 600, razmakRupa: 5, linije: [{ poz: "", strana: "leva", razmak: "" }] } : null })}
                                        style={{ width: 18, height: 18, accentColor: "#ea580c" }} />
                                    Perforacija na ovom formatu <span style={{ fontWeight: 600, color: "#94a3b8", fontSize: 11 }}>(rupe = makro · linija = mikro)</span>
                                </label>
                                {perfOn && (
                                    <div style={{ marginTop: 10 }}>
                                        <PerforacijaEditor value={r.perforacija} onChange={(v) => patch(r._id, { perforacija: v })} />
                                    </div>
                                )}
                            </div>
                        </div>
                    );
                })}
            </div>
            <button onClick={add} style={{ marginTop: 12, width: "100%", border: "1.5px dashed #c7d2fe", background: "#f5f7ff", color: BLUE, borderRadius: 12, padding: 12, fontWeight: 800, fontSize: 13, cursor: "pointer" }}>+ Dodaj format</button>
            {rows.length > 0 && (
                <div style={{ marginTop: 10, fontSize: 12.5, color: "#475569", fontWeight: 700, textAlign: "right" }}>
                    {rows.length} {rows.length === 1 ? "format" : "formata"} · ukupno <b style={{ color: "#0f172a" }}>{ukM.toLocaleString("sr-RS")} m</b>
                </div>
            )}
        </div>
    );
}


function MaterialInlineSelector({ layer, onPatch }) {
    const { t } = useLang();
    const { materijali, dobavljaci, loading } = useMaterialMaster();
    const useLive = materijali.length > 0;
    const [rucniProizvodjac, setRucniProizvodjac] = useState(false);

    // --- VRSTA ---
    const vrste = useMemo(
        () => (useLive ? mmDistinct(materijali, "vrsta") : getVrsteMaterijala()),
        [useLive, materijali]
    );
    const vrsta = layer?.vrsta || layer?.tip || "";

    // --- POD VRSTA (samo iz žive baze; statički je nema) ---
    const podVrste = useMemo(
        () => (useLive ? mmDistinct(materijali, "pod_vrsta", { vrsta }) : []),
        [useLive, materijali, vrsta]
    );
    const pod_vrsta = layer?.pod_vrsta || "";

    // --- OZNAKA ---
    const oznake = useMemo(
        () => (useLive ? mmDistinct(materijali, "oznaka", { vrsta, pod_vrsta }) : getOznakeZaVrstu(vrsta)),
        [useLive, materijali, vrsta, pod_vrsta]
    );
    const oznaka = layer?.oznaka_materijala || layer?.oznaka || layer?.grade || "";

    // --- PROIZVOĐAČ (iz dobavljača u magacinu, uz ručni unos) ---
    const proizvodjac = layer?.proizvodjac || "";

    // --- DEBLJINA ---
    const debljine = useMemo(
        () => (useLive ? mmDistinct(materijali, "debljina", { vrsta, pod_vrsta, oznaka }) : getDebljineZaMaterijal(vrsta, oznaka)),
        [useLive, materijali, vrsta, pod_vrsta, oznaka]
    );
    const rawDeb = layer?.debljina ?? layer?.deb ?? layer?.thickness ?? "";
    const debljina = (rawDeb === "" || rawDeb == null) ? "" : (Number(String(rawDeb).replace("µ", "")) || "");

    // --- Izvedeno: koeficijent / gm2 iz tačnog reda žive baze, inače statički ---
    const eqCI = (a, b) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();
    const matchRow = useLive
        ? materijali.find(r =>
            eqCI(r.vrsta, vrsta) &&
            eqCI(r.pod_vrsta, pod_vrsta) &&
            eqCI(r.oznaka, oznaka) &&
            String(r.debljina ?? "") === String(debljina))
        : null;
    const koeficijent = (matchRow?.koeficijent ?? getKoeficijent(vrsta)) || layer?.koeficijent || "1.00";
    const gm2 = matchRow?.gm2 ?? calculateGm2(vrsta, debljina);
    const nazivMaterijala = buildMaterialName(vrsta, oznaka, debljina);

    useEffect(() => {
        const patch = {
            vrsta,
            pod_vrsta,
            oznaka_materijala: oznaka,
            oznaka, // legacy: deo ekrana još čita l.oznaka
            proizvodjac,
            debljina,
            koeficijent,
            gm2,
            material: nazivMaterijala, // jedini izvor istine za naziv materijala
        };
        // Upiši samo ako se nešto stvarno promenilo (bez nepotrebnih re-rendera)
        const promenjeno = Object.keys(patch).some(k => String(layer?.[k] ?? "") !== String(patch[k] ?? ""));
        if (promenjeno) onPatch(patch);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [vrsta, pod_vrsta, oznaka, debljina, proizvodjac]);

    const input = { width: "100%", height: 38, padding: "8px 10px", border: "1px solid #cbd5e1", borderRadius: 9, background: "#fff", fontWeight: 850, fontSize: 12, boxSizing: "border-box" };
    const uid = "mls-" + (layer?._uid || (layer && (layer._uid = Math.random().toString(36).slice(2, 7))) || "x");
    return <>
        {/* Vrsta — lista + slobodan unos */}
        <input style={input} list={uid + "-v"} value={vrsta} placeholder={t("ph.vrsta")}
            onChange={e => onPatch({ vrsta: e.target.value, pod_vrsta: "", oznaka_materijala: "", oznaka: "", debljina: "" })} />
        <datalist id={uid + "-v"}>{vrste.map(v => <option key={v} value={v} />)}</datalist>
        {/* Pod vrsta — lista + slobodan unos */}
        <input style={input} list={uid + "-pv"} value={pod_vrsta} placeholder={t("ph.pod_vrsta")}
            onChange={e => onPatch({ pod_vrsta: e.target.value, oznaka_materijala: "", oznaka: "", debljina: "" })} />
        <datalist id={uid + "-pv"}>{podVrste.map(p => <option key={p} value={p} />)}</datalist>
        {/* Oznaka — lista + slobodan unos */}
        <input style={input} list={uid + "-oz"} value={oznaka} placeholder={t("ph.oznaka")}
            onChange={e => onPatch({ oznaka_materijala: e.target.value, oznaka: e.target.value, debljina: "" })} />
        <datalist id={uid + "-oz"}>{oznake.map(o => <option key={o} value={o} />)}</datalist>
        {/* Proizvođač — lista + slobodan unos */}
        <input style={input} list={uid + "-pr"} value={proizvodjac} placeholder={t("ph.proizvodjac")}
            onChange={e => onPatch({ proizvodjac: e.target.value })} />
        <datalist id={uid + "-pr"}>{dobavljaci.map(d => <option key={d} value={d} />)}</datalist>
        {/* Debljina — lista + slobodan unos */}
        <input style={input} type="number" step="0.01" list={uid + "-deb"} value={debljina}
            placeholder={vrsta === "PAPIR" ? "g/m²" : "µ"}
            onChange={e => onPatch({ debljina: e.target.value === "" ? "" : Number(e.target.value) })} />
        <datalist id={uid + "-deb"}>{debljine.map(d => <option key={d} value={d} />)}</datalist>
    </>;
}

function MaterialLayersOneRowTable({ title = "MATERIJALI", layers = [], onAdd, onRemove, onPatch, showKg = false, showMetara = false, showCena = true, idealnaSirina = "", porucenaKolicina = "" }) {
    const { t } = useLang();
    const safeLayers = layers.length ? layers : [clone(emptyLayer)];
    const tableWrap = { border: "1px solid #dbe3ef", borderRadius: 14, overflow: "hidden", background: "#fff" };
    const th = { background: "#f8fafc", borderBottom: "1px solid #e2e8f0", color: "#334155", fontSize: 10, fontWeight: 950, textTransform: "uppercase", letterSpacing: .25, padding: "10px 8px", textAlign: "left", whiteSpace: "nowrap" };
    const td = { borderBottom: "1px solid #eef2f7", padding: "8px", verticalAlign: "middle" };
    const input = { width: "100%", height: 38, padding: "8px 10px", border: "1px solid #cbd5e1", borderRadius: 9, background: "#fff", fontWeight: 850, fontSize: 12, boxSizing: "border-box" };
    const check = { width: 18, height: 18, accentColor: GREEN };

    const num = (v) => Number(String(v || "").replace("µ", "").replace("mm", "").replace(",", ".")) || 0;
    const totalDeb = safeLayers.reduce((a, l) => a + num(l.debljina), 0);
    const totalGm2 = safeLayers.reduce((a, l) => a + num(l.gm2 || l.tezina || l.tezinaGm2), 0);
    const avgKoef = safeLayers.length ? safeLayers.reduce((a, l) => a + num(l.koeficijent), 0) / safeLayers.length : 0;
    const totalCena = safeLayers.reduce((a, l) => a + num(l.cena), 0);

    return <div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 10 }}>
            <div>
                <h3 style={{ margin: 0, color: "#0f172a", fontSize: 18, fontWeight: 950 }}>{title}</h3>
                <div style={{ color: "#64748b", fontSize: 12, fontWeight: 700 }}>{t("tmpl.materijali_opis")}</div>
            </div>
            <button onClick={onAdd} style={{ background: GREEN, color: "#fff", border: "none", borderRadius: 999, padding: "9px 14px", fontWeight: 950, cursor: "pointer", whiteSpace: "nowrap" }}>+ {t("tmpl.dodaj_sloj")}</button>
        </div>
        <div style={tableWrap}>
            <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", minWidth: showKg || showMetara ? 1450 : 1290, borderCollapse: "collapse", tableLayout: "fixed" }}>
                    <thead>
                        <tr>
                            <th style={{ ...th, width: 38 }}>#</th>
                            <th style={{ ...th, width: 120 }}>{t("tmpl.vrsta")}</th>
                            <th style={{ ...th, width: 120 }}>{t("tmpl.pod_vrsta")}</th>
                            <th style={{ ...th, width: 140 }}>{t("tmpl.oznaka")}</th>
                            <th style={{ ...th, width: 140 }}>{t("tmpl.proizvodjac")}</th>
                            <th style={{ ...th, width: 95 }}>{t("tmpl.debljina")}</th>
                            <th style={{ ...th, width: 95 }}>{t("tmpl.koeficijent")}</th>
                            <th style={{ ...th, width: 105 }}>{t("tmpl.tezina_gm2")}</th>
                            <th style={{ ...th, width: 100 }}>{t("tmpl.sirina_mm")}</th>
                            {showKg && <th style={{ ...th, width: 90 }}>{t("tmpl.kg")}</th>}
                            {showMetara && <th style={{ ...th, width: 110 }}>{t("tmpl.potrebno_m")}</th>}
                            {showCena && <th style={{ ...th, width: 100 }}>{t("tmpl.cena")} €/kg</th>}
                            <th style={{ ...th, width: 55, textAlign: "center" }}>Š</th>
                            <th style={{ ...th, width: 55, textAlign: "center" }}>L</th>
                            <th style={{ ...th, width: 70, textAlign: "center" }}>{t("tmpl.akcije")}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {safeLayers.map((l, i) => (
                            <tr key={i}>
                                <td style={{ ...td, fontWeight: 950 }}>{i + 1}</td>
                                <td style={td} colSpan={5}>
                                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr .7fr", gap: 8 }}>
                                        <MaterialInlineSelector layer={l} onPatch={(patch) => onPatch(i, patch)} />
                                    </div>
                                </td>
                                <td style={td}><input style={input} value={l.koeficijent || ""} onChange={e => onPatch(i, { koeficijent: e.target.value })} /></td>
                                <td style={td}><input style={input} value={l.gm2 || l.tezina || ""} onChange={e => onPatch(i, { gm2: e.target.value, tezina: e.target.value })} /></td>
                                <td style={td}>{(() => {
                                    const hasMat = !!(l.vrsta || l.oznaka || l.debljina || l.material);
                                    const showIdeal = !l.sirina && idealnaSirina && hasMat;
                                    return <input style={{ ...input, background: showIdeal ? "#eff6ff" : "#fff", color: showIdeal ? "#2446b8" : "#0f172a" }} value={l.sirina || (hasMat ? (idealnaSirina || "") : "")} onChange={e => onPatch(i, { sirina: e.target.value })} />;
                                })()}</td>
                                {showKg && (() => {
                                    const gm2 = Number(l.gm2 || l.tezina || l.tezinaGm2 || 0);
                                    const sir = Number(l.sirina || idealnaSirina || 0) / 1000;
                                    const kol = Math.ceil(Number(porucenaKolicina || 0) * 1.05);
                                    const autoKg = (gm2 && sir && kol) ? (gm2 * sir * kol / 1000).toFixed(1) : "";
                                    return <td style={td}><input readOnly={!!autoKg} style={{ ...input, background: autoKg ? "#f0fdf4" : "#fff", color: autoKg ? "#059669" : "#0f172a", fontWeight: autoKg ? 900 : 700 }} value={autoKg || l.kg || ""} onChange={e => !autoKg && onPatch(i, { kg: e.target.value })} /></td>;
                                })()}
                                {showMetara && (() => {
                                    const kol = Math.ceil(Number(porucenaKolicina || 0) * 1.05);
                                    const autoM = kol ? String(kol) : "";
                                    return <td style={td}><input readOnly={!!autoM} style={{ ...input, background: autoM ? "#f0fdf4" : "#fff", color: autoM ? "#059669" : "#0f172a", fontWeight: autoM ? 900 : 700 }} value={autoM || l.metara || ""} onChange={e => !autoM && onPatch(i, { metara: e.target.value })} /></td>;
                                })()}
                                {showCena && <td style={td}><input style={input} value={l.cena || ""} onChange={e => onPatch(i, { cena: e.target.value })} /></td>}
                                <td style={{ ...td, textAlign: "center" }}><input type="checkbox" checked={!!l.stampa} onChange={e => onPatch(i, { stampa: e.target.checked })} style={check} /></td>
                                <td style={{ ...td, textAlign: "center" }}><input type="checkbox" checked={!!l.lak} onChange={e => onPatch(i, { lak: e.target.checked })} style={check} /></td>
                                <td style={{ ...td, textAlign: "center" }}><button onClick={() => onRemove(i)} disabled={safeLayers.length <= 1} style={{ width: 36, height: 36, border: "1px solid #fecaca", color: RED, background: safeLayers.length <= 1 ? "#f1f5f9" : "#fff", borderRadius: 10, fontWeight: 950, cursor: safeLayers.length <= 1 ? "not-allowed" : "pointer", opacity: safeLayers.length <= 1 ? .45 : 1 }}>×</button></td>
                            </tr>
                        ))}

                    </tbody>
                </table>
            </div>
            <div style={{ padding: "14px 16px", background: "#f8fafc", borderTop: "2px solid #e2e8f0" }}>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 10, marginBottom: 10 }}>
                    <div style={{ background: "#fff", border: "1px solid #dbeafe", borderLeft: "4px solid #2446b8", borderRadius: 10, padding: "10px 12px" }}>
                        <div style={{ fontSize: 10, color: "#64748b", fontWeight: 900, textTransform: "uppercase" }}>{t("tmpl.ukupna_debljina")}</div>
                        <div style={{ fontSize: 17, fontWeight: 950, color: "#2446b8" }}>{totalDeb ? `${totalDeb} µ` : "—"}</div>
                    </div>
                    <div style={{ background: "#fff", border: "1px solid #bbf7d0", borderLeft: "4px solid #059669", borderRadius: 10, padding: "10px 12px" }}>
                        <div style={{ fontSize: 10, color: "#64748b", fontWeight: 900, textTransform: "uppercase" }}>{t("tmpl.ukupno_gm2")}</div>
                        <div style={{ fontSize: 17, fontWeight: 950, color: "#059669" }}>{totalGm2.toFixed(1)} g/m²</div>
                    </div>
                    <div style={{ background: "#fff", border: "1px solid #dbeafe", borderLeft: "4px solid #2446b8", borderRadius: 10, padding: "10px 12px" }}>
                        <div style={{ fontSize: 10, color: "#64748b", fontWeight: 900, textTransform: "uppercase" }}>{t("tmpl.prosecan_koef")}</div>
                        <div style={{ fontSize: 17, fontWeight: 950, color: "#2446b8" }}>{avgKoef.toFixed(2)}</div>
                    </div>
                    {showCena && totalCena > 0 && <div style={{ background: "#fff", border: "1px solid #bbf7d0", borderLeft: "4px solid #059669", borderRadius: 10, padding: "10px 12px" }}>
                        <div style={{ fontSize: 10, color: "#64748b", fontWeight: 900, textTransform: "uppercase" }}>{t("tmpl.ukupna_cena")}</div>
                        <div style={{ fontSize: 17, fontWeight: 950, color: "#059669" }}>{totalCena.toFixed(2)} €/kg</div>
                    </div>}
                    {showKg && porucenaKolicina && (() => {
                        const sir = Number(idealnaSirina || 0) / 1000;
                        const kol = Math.ceil(Number(porucenaKolicina) * 1.05);
                        const kgUk = (sir && kol) ? (totalGm2 * sir * kol / 1000).toFixed(1) : null;
                        return kgUk ? <div style={{ background: "#fff", border: "1px solid #86efac", borderLeft: "5px solid #059669", borderRadius: 10, padding: "10px 12px" }}>
                            <div style={{ fontSize: 10, color: "#064e3b", fontWeight: 900, textTransform: "uppercase" }}>Ukupno kg (+5%)</div>
                            <div style={{ fontSize: 17, fontWeight: 950, color: "#059669" }}>{kgUk} kg</div>
                        </div> : null;
                    })()}
                </div>
                <div style={{ fontSize: 12, color: "#475569", fontWeight: 800 }}>✅ {t("tmpl.legenda_stampa")} &nbsp;|&nbsp; ☑ {t("tmpl.legenda_lak")}</div>
                {(() => {
                    // Pravilo laka: 1 čekiran (L) = lakira se taj materijal PRE kaširanja;
                    // 2 ili više = lakira se SPOJ tih materijala POSLE kaširanja.
                    const idx = safeLayers.map((l, i) => (l && l.lak) ? i : -1).filter(i => i >= 0);
                    if (!idx.length) return <div style={{ marginTop: 6, fontSize: 12, color: "#64748b", fontWeight: 700 }}>✨ Lak (kolona L): čekiraj <b>jedan</b> materijal → lakira se taj materijal, pre kaširanja. Čekiraj <b>dva ili više</b> → lakira se njihov spoj, posle kaširanja.</div>;
                    const ime = (l) => [l.vrsta || l.material || l.materijal || "materijal", l.debljina ? (l.debljina + "µ") : ""].filter(Boolean).join(" ");
                    const spoj = idx.length >= 2;
                    const susedni = idx.every((v, j) => j === 0 || v === idx[j - 1] + 1);
                    return <div style={{ marginTop: 8, padding: "9px 12px", borderRadius: 10, border: "1px solid " + (spoj ? "#c4b5fd" : "#bfdbfe"), background: spoj ? "#f5f3ff" : "#eff6ff", fontSize: 12.5, fontWeight: 800, color: spoj ? "#5b21b6" : "#1d4ed8" }}>
                        {spoj
                            ? <>✨ Lakira se <b>SPOJ {idx.length} materijala</b>: {idx.map(i => "#" + (i + 1) + " " + ime(safeLayers[i])).join("  +  ")} — lakiranje ide <b>POSLE kaširanja</b>.</>
                            : <>✨ Lakira se <b>jedan materijal</b>: #{idx[0] + 1} {ime(safeLayers[idx[0]])} — lakiranje ide <b>PRE kaširanja</b>.</>}
                        {spoj && !susedni && <div style={{ marginTop: 4, color: "#b45309" }}>⚠️ Čekirani materijali nisu jedan do drugog (preskočen je sloj između). Spoj čine susedni slojevi — proveri čekiranje.</div>}
                    </div>;
                })()}
            </div>
        </div>
    </div>;
}

// Rolna: iz jedne ćelije (prečnik ILI dužina) izračunaj drugu.
// Fizika: dužina_film × debljina = π(R² − r²)  [L u m, t u µm, R=D/2, r=hilzna/2 u mm]
function rolnaPrecnikDuzina({ precnik, duzina, hilzna, debljinaUk }) {
    const nn = (v) => Number(String(v ?? "").replace(",", ".")) || 0;
    const D = nn(precnik), L = nn(duzina), h = nn(hilzna), t = nn(debljinaUk);
    const r = h / 2;
    let outD = D, outL = L, autoD = false, autoL = false;
    if (t > 0 && h > 0) {
        if (!D && L > 0) { outD = 2 * Math.sqrt(r * r + (L * t) / Math.PI); autoD = true; }
        else if (!L && D > 0) { outL = Math.PI * ((D / 2) * (D / 2) - r * r) / t; if (outL < 0) outL = 0; autoL = true; }
    }
    return { precnik: outD ? Math.round(outD) : 0, duzina: outL ? Math.round(outL) : 0, autoD, autoL };
}
// Ukupna debljina slojeva u µm (papir: g/m² ≈ ×1.25 µm)
function debljinaSlojevaUm(layers) {
    return (layers || []).reduce((s, l) => {
        const d = Number(String(l.debljina ?? l.deb ?? 0).replace(",", ".")) || 0;
        const papir = String(l.vrsta || l.tip || "").toUpperCase() === "PAPIR";
        return s + (papir ? d * 1.25 : d);
    }, 0);
}

function RollPreview({ folija, idealna = "" }) {
    const { t } = useLang();
    const rez = folija.rezanje || {};
    const nn = (v) => Number(String(v ?? "").replace(",", ".")) || 0;
    const sirM = nn(rez.sirinaMaterijala) || nn(idealna);
    const trake = (rez.sirineTraka || "").split(",").map(x => Number(String(x).replace(",", ".").trim())).filter(n => n > 0);
    const lista = trake.length ? trake : (Number(rez.sirinaTrake) ? [Number(rez.sirinaTrake)] : []);
    const suma = lista.reduce((a, b) => a + b, 0);
    const otpad = Math.max(0, sirM - suma);
    // Raspored ivičnog otpada: "obe" (po pola), "leva" (sve levo), "desna" (sve desno)
    const mode = (rez.rasporedOtpada === "leva" || rez.rasporedOtpada === "desna") ? rez.rasporedOtpada : "obe";
    const ol = mode === "leva" ? otpad : (mode === "desna" ? 0 : otpad / 2);
    const od = mode === "desna" ? otpad : (mode === "leva" ? 0 : otpad / 2);
    const otpadTxt = otpad ? (mode === "obe" ? (" · otpad " + otpad.toFixed(0) + " mm (po " + ol.toFixed(0) + " levo/desno)") : (" · otpad " + otpad.toFixed(0) + " mm (sve " + (mode === "leva" ? "levo" : "desno") + ")")) : "";
    const isk = sirM ? Math.min(100, (suma / sirM) * 100) : 0;
    const segs = [];
    if (ol > 0) segs.push({ w: ol, waste: true, label: "OTPAD " + ol.toFixed(0) });
    lista.forEach(t => segs.push({ w: t, waste: false, label: t + " mm" }));
    if (od > 0) segs.push({ w: od, waste: true, label: "OTPAD " + od.toFixed(0) });
    return <div style={{ border: `2px solid ${BLUE}`, borderRadius: 10, overflow: "hidden", background: "#eef4ff" }}>
        <div style={{ padding: "8px 12px", display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 6, fontSize: 11, fontWeight: 900, color: BLUE }}>
            <span>{t("tmpl.prikaz_rolne")}</span>
            <span>Materijal: {sirM || "—"} mm · iskorišćenje {isk.toFixed(1)}%{otpadTxt}</span>
        </div>
        <div style={{ display: "flex", minHeight: 72, borderTop: `1px solid ${BLUE}` }}>
            {segs.length ? segs.map((s, i) => <div key={i} style={{ flex: `${Math.max(s.w, 6)} 1 0`, minWidth: s.w < 18 ? 42 : 50, borderRight: i === segs.length - 1 ? "none" : `1px solid ${s.waste ? RED : BLUE}`, display: "flex", alignItems: "center", justifyContent: "center", color: s.waste ? RED : BLUE, background: s.waste ? "#fee2e2" : "transparent", fontSize: 11, fontWeight: 900, textAlign: "center", padding: 3 }}>{s.label}</div>) : <div style={{ padding: 16, color: "#64748b", fontWeight: 800 }}>{t("ph.unesi_sirine")}</div>}
        </div>
        {folija.kpdf.enabled && <div style={{ padding: "8px 12px", background: "#fff7ed", color: "#9a3412", fontWeight: 800, fontSize: 12 }}>KPDF / perforacija: {folija.kpdf.tip} · {folija.kpdf.odnos} · {folija.kpdf.smer} · pozicija {folija.kpdf.pozicija || "—"}</div>}
    </div>;
}


function FolijaCadEngine({ folija }) {
    const rez = folija.rezanje || {};
    const kpdf = folija.kpdf || {};
    const finalRoll = folija.finalRoll || {};
    const layers = folija.layers || [];
    const sirinaMaterijala = Number(String(rez.sirinaMaterijala || "840").replace(",", ".")) || 840;
    const sirineTraka = (rez.sirineTraka || "")
        .split(",")
        .map(x => Number(String(x).trim().replace(",", ".")))
        .filter(Boolean);
    const brojTraka = Number(rez.brojTraka) || sirineTraka.length || 1;
    const trake = sirineTraka.length ? sirineTraka : Array.from({ length: brojTraka }, () => Number(rez.sirinaTrake) || Math.round(sirinaMaterijala / brojTraka));
    const sumaTraka = trake.reduce((a, b) => a + b, 0);
    const otpad = Math.max(0, sirinaMaterijala - sumaTraka);
    const isOver = sumaTraka > sirinaMaterijala;
    const rollW = 680;
    const rollX = 50;
    const rollY = 165;
    const rollH = 126;
    const scale = rollW / Math.max(sirinaMaterijala, sumaTraka, 1);
    const coreX = 570;
    const coreY = 378;
    const warnings = [];
    if (isOver) warnings.push(`Širine traka prelaze matičnu rolnu za ${(sumaTraka - sirinaMaterijala).toFixed(1)} mm.`);
    if (otpad > 0) warnings.push(`Ostaje otpad ${otpad.toFixed(1)} mm — proveriti optimizaciju.`);
    if (kpdf.enabled && !kpdf.odnos) warnings.push("KPDF/perforacija je uključena, ali odnos nije definisan.");
    if (!rez.sirineTraka) warnings.push("Unesi sirineTraka kao npr. 85,85,85 da CAD prikaz bude potpuno tačan.");

    let cursor = rollX;
    const colors = ["#dbeafe", "#dcfce7", "#fef3c7", "#ede9fe", "#fee2e2", "#cffafe"];

    function DimLine({ x1, y1, x2, y2, text, tx, ty }) {
        return <>
            <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#475569" strokeWidth="1.4" markerStart="url(#folijaArrow)" markerEnd="url(#folijaArrow)" />
            <text x={tx} y={ty} fontSize="11" fontWeight="950" fill="#334155" textAnchor="middle">{text}</text>
        </>;
    }

    function Callout({ x1, y1, x2, y2, text, color = BLUE }) {
        return <>
            <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={color} strokeWidth="1.5" strokeDasharray="6 5" />
            <circle cx={x1} cy={y1} r="4" fill={color} />
            <text x={x2 + 8} y={y2 + 4} fontSize="11" fontWeight="950" fill={color}>{text}</text>
        </>;
    }

    return <div style={{ ...cardStyle(), background: "#f8fafc", overflow: "hidden" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, gap: 12 }}>
            <div>
                <div style={{ fontWeight: 950, color: BLUE, fontSize: 16 }}>Folija CAD / Slitting & Roll Engine PRO</div>
                <div style={{ color: "#64748b", fontSize: 12, marginTop: 2 }}>Live prikaz matične rolne, slitovanja, finalnih rolni, KPDF/perforacije, odmotavanja i otpada.</div>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
                <span style={{ border: "1px solid #cbd5e1", background: "#fff", borderRadius: 999, padding: "7px 11px", fontWeight: 900, color: "#334155" }}>Matična: {sirinaMaterijala} mm</span>
                <span style={{ border: `1px solid ${isOver ? RED : GREEN}`, background: isOver ? "#fef2f2" : "#ecfdf5", borderRadius: 999, padding: "7px 11px", fontWeight: 900, color: isOver ? RED : GREEN }}>Iskorišćenje: {Math.min(100, (sumaTraka / Math.max(sirinaMaterijala, 1)) * 100).toFixed(1)}%</span>
            </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.8fr) 330px", gap: 14, alignItems: "start" }}>
            <svg viewBox="0 0 820 610" width="100%" height="560" style={{ background: "white", border: "1px solid #dbe3ef", borderRadius: 14, boxShadow: "0 1px 3px rgba(15,23,42,.06)" }}>
                <defs>
                    <marker id="folijaArrow" markerWidth="8" markerHeight="8" refX="4" refY="4" orient="auto" markerUnits="strokeWidth"><path d="M0,0 L8,4 L0,8 z" fill="#475569" /></marker>
                    <pattern id="folijaGrid" width="18" height="18" patternUnits="userSpaceOnUse"><path d="M18 0H0V18" fill="none" stroke="#eef2f7" strokeWidth="1" /></pattern>
                    <linearGradient id="filmGloss" x1="0" x2="1"><stop offset="0" stopColor="#f8fafc" /><stop offset=".5" stopColor="#ffffff" /><stop offset="1" stopColor="#e0ecff" /></linearGradient>
                    <filter id="rollShadow" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="3" stdDeviation="3" floodColor="#0f172a" floodOpacity="0.14" /></filter>
                </defs>
                <rect x="18" y="18" width="784" height="574" rx="16" fill="#fbfdff" stroke="#e2e8f0" />
                <rect x="34" y="88" width="742" height="438" rx="14" fill="url(#folijaGrid)" stroke="#e2e8f0" />
                <text x="410" y="54" textAnchor="middle" fontSize="18" fontWeight="950" fill="#0f172a">TEHNIČKI PRIKAZ FOLIJE — SLITTING / FINAL ROLL</text>
                <text x="410" y="76" textAnchor="middle" fontSize="12" fill="#64748b">Slojevi: {layers.map(l => l.material).filter(Boolean).join(" / ") || "—"}</text>

                <g filter="url(#rollShadow)">
                    <rect x={rollX} y={rollY} width={rollW} height={rollH} rx="18" fill="url(#filmGloss)" stroke="#0f172a" strokeWidth="2.4" />
                    <ellipse cx={rollX + 18} cy={rollY + rollH / 2} rx="18" ry={rollH / 2} fill="#e2e8f0" stroke="#0f172a" strokeWidth="2" />
                    <ellipse cx={rollX + rollW - 4} cy={rollY + rollH / 2} rx="20" ry={rollH / 2} fill="#f8fafc" stroke="#0f172a" strokeWidth="2" />
                </g>

                {trake.map((t, i) => {
                    const w = Math.max(18, t * scale);
                    const x = cursor;
                    cursor += w;
                    return <g key={i}>
                        <rect x={x} y={rollY} width={w} height={rollH} fill={colors[i % colors.length]} stroke="#1e3a8a" strokeWidth="1.2" opacity=".92" />
                        <line x1={x} y1={rollY} x2={x} y2={rollY + rollH} stroke="#1d4ed8" strokeWidth="2" />
                        <text x={x + w / 2} y={rollY + 58} textAnchor="middle" fontSize="12" fontWeight="950" fill="#1e3a8a">{t}</text>
                        <text x={x + w / 2} y={rollY + 76} textAnchor="middle" fontSize="10" fontWeight="800" fill="#1e3a8a">mm</text>
                        <DimLine x1={x + 4} y1={rollY - 18 - (i % 2) * 16} x2={x + w - 4} y2={rollY - 18 - (i % 2) * 16} text={`${t} mm`} tx={x + w / 2} ty={rollY - 25 - (i % 2) * 16} />
                    </g>;
                })}

                {otpad > 0 && !isOver && <g>
                    <rect x={rollX + sumaTraka * scale} y={rollY} width={Math.max(16, otpad * scale)} height={rollH} fill="#fee2e2" stroke="#dc2626" strokeWidth="1.7" />
                    <text x={rollX + sumaTraka * scale + Math.max(16, otpad * scale) / 2} y={rollY + 66} textAnchor="middle" fontSize="11" fontWeight="950" fill="#dc2626">OTPAD</text>
                    <text x={rollX + sumaTraka * scale + Math.max(16, otpad * scale) / 2} y={rollY + 84} textAnchor="middle" fontSize="10" fontWeight="850" fill="#dc2626">{otpad.toFixed(1)} mm</text>
                </g>}

                {kpdf.enabled && <g>
                    <line x1={rollX - 12} y1={rollY + rollH * .58} x2={rollX + rollW + 18} y2={rollY + rollH * .58} stroke="#f97316" strokeWidth="4" strokeDasharray="8 8" />
                    <Callout x1={rollX + rollW * .62} y1={rollY + rollH * .58} x2="610" y2="132" text={`KPDF ${kpdf.odnos || ""} · ${kpdf.smer || ""}`} color="#ea580c" />
                </g>}

                <DimLine x1={rollX} y1={rollY + rollH + 34} x2={rollX + rollW} y2={rollY + rollH + 34} text={`Matična širina ${sirinaMaterijala} mm`} tx={rollX + rollW / 2} ty={rollY + rollH + 58} />
                <Callout x1={rollX + 60} y1={rollY + 24} x2="92" y2="118" text={`Štampa: ${folija.stampa?.strana || "—"}`} color="#2563eb" />
                <Callout x1={rollX + rollW - 45} y1={rollY + rollH - 22} x2="620" y2="338" text={`Odmotavanje: ${finalRoll.smerOdmotavanja || folija.stampa?.smerOdmotavanja || "—"}`} color="#7c3aed" />

                <g transform="translate(92 392)">
                    <text x="0" y="0" fontSize="13" fontWeight="950" fill="#0f172a">Slojevi / struktura</text>
                    {layers.slice(0, 5).map((l, i) => <g key={i} transform={`translate(0 ${22 + i * 22})`}>
                        <rect x="0" y="-12" width="190" height="16" rx="4" fill={colors[i % colors.length]} stroke="#cbd5e1" />
                        <text x="205" y="1" fontSize="11" fontWeight="850" fill="#334155">{l.material || `Sloj ${i + 1}`} · {l.debljina || "—"}µ · {l.sirina || "—"}mm</text>
                    </g>)}
                </g>

                <g transform={`translate(${coreX} ${coreY})`}>
                    <text x="0" y="-22" fontSize="13" fontWeight="950" fill="#0f172a">Finalna rolna</text>
                    <ellipse cx="58" cy="54" rx="58" ry="52" fill="#dbeafe" stroke="#0f172a" strokeWidth="2" />
                    <ellipse cx="58" cy="54" rx="24" ry="22" fill="#fff" stroke="#64748b" strokeWidth="2" />
                    <path d="M58 2 C88 10 116 28 116 54 C116 80 88 99 58 106" fill="none" stroke="#1d4ed8" strokeWidth="6" opacity=".75" />
                    <text x="58" y="132" textAnchor="middle" fontSize="11" fontWeight="950" fill="#1d4ed8">Ø {rez.precnikRolne || finalRoll.precnik || "—"}</text>
                    <text x="58" y="150" textAnchor="middle" fontSize="10" fontWeight="850" fill="#475569">Hilzna {finalRoll.hilzna || folija.stampa?.precnikHilzne || "—"}</text>
                </g>
            </svg>

            <div style={{ display: "grid", gap: 10 }}>
                <div style={{ ...cardStyle(), borderLeft: `5px solid ${BLUE}` }}>
                    <div style={{ fontSize: 13, fontWeight: 950, color: BLUE, marginBottom: 8 }}>Parametri rezanja</div>
                    <div style={{ fontSize: 12, color: "#334155", lineHeight: 1.8 }}>
                        <b>Matična rola:</b> {sirinaMaterijala} mm<br />
                        <b>Broj traka:</b> {trake.length}<br />
                        <b>Ukupno trake:</b> {sumaTraka.toFixed(1)} mm<br />
                        <b>Otpad:</b> {isOver ? "PREKO ŠIRINE" : `${otpad.toFixed(1)} mm`}<br />
                        <b>Dužina rolne:</b> {rez.duzinaRolne || "—"} m<br />
                        <b>Prečnik:</b> {rez.precnikRolne || "—"} mm
                    </div>
                </div>
                <div style={{ ...cardStyle(), borderLeft: `5px solid ${ORANGE}` }}>
                    <div style={{ fontSize: 13, fontWeight: 950, color: ORANGE, marginBottom: 8 }}>KPDF / perforacija</div>
                    <div style={{ fontSize: 12, color: "#334155", lineHeight: 1.8 }}>
                        <b>Status:</b> {kpdf.enabled ? "Uključeno" : "Nema"}<br />
                        <b>Tip:</b> {kpdf.tip || "—"}<br />
                        <b>Odnos:</b> {kpdf.odnos || "—"}<br />
                        <b>Smer:</b> {kpdf.smer || "—"}<br />
                        <b>Pozicija:</b> {kpdf.pozicija || "—"}
                    </div>
                </div>
                <div style={{ ...cardStyle(), borderLeft: `5px solid ${warnings.length ? RED : GREEN}` }}>
                    <div style={{ fontSize: 13, fontWeight: 950, color: warnings.length ? RED : GREEN, marginBottom: 8 }}>AI validacija širina</div>
                    {warnings.length ? <ul style={{ margin: 0, paddingLeft: 18, color: RED, fontSize: 12, lineHeight: 1.7 }}>{warnings.map((w, i) => <li key={i}>{w}</li>)}</ul> : <div style={{ color: GREEN, fontSize: 12, fontWeight: 850 }}>Plan širina je logičan i spreman za tehnički list.</div>}
                </div>
                <div style={{ ...cardStyle(), background: "#f8fafc" }}>
                    <div style={{ fontSize: 13, fontWeight: 950, color: "#0f172a", marginBottom: 8 }}>Legenda</div>
                    {["Trake = finalne širine", "Crveno = otpad", "Narandžasto = KPDF/perforacija", "Plavo = smer/štampa/finalna rolna"].map((x, i) => <div key={i} style={{ fontSize: 11, color: "#475569", marginBottom: 5 }}>• {x}</div>)}
                </div>
            </div>
        </div>
    </div>;
}

function BagDrawing({ kesa }) {
    const [side, setSide] = useState("front");
    const o = kesa.options || {};
    const mm = (v, fallback) => Number(String(v ?? "").replace(",", ".")) || fallback;
    const W_mm = mm(kesa.sirina, 200);
    const H_mm = mm(kesa.duzina, 300);
    const flap_mm = mm(kesa.klapna, 20);
    const gus_mm = mm(kesa.falta, 50);
    const tipKese = kesa.tipKese || "doypack";

    const DBLU = "#1a56db";
    const DBLK = "#0f172a";
    const DGRAY = "#94a3b8";
    const DLGRAY = "#e2e8f0";
    const DDASH = "9 6";
    const DDOT = "4 7";
    const DPERF = "3 6";
    const AR = "url(#bagAr)";

    const VBW = 870, VBH = 620;
    const BX = 215, BY = 52;
    const BW = 248, BH = 375;
    const BCX = BX + BW / 2;
    const BBOT = BY + BH;
    const flapPx = Math.max(18, Math.min(60, (flap_mm / H_mm) * BH));
    const gussetPx = Math.max(26, Math.min(80, (gus_mm / H_mm) * BH));
    const perfY = BY + flapPx + 30;
    const anleY = BBOT - gussetPx - 14;
    const SX = 700, SY = 95, SW = 52, SH = BH * 0.84;

    function DimH({ x1, x2, y, label, above = true }) {
        const mid = (x1 + x2) / 2;
        const ty = above ? y - 9 : y + 16;
        return <g>
            <line x1={x1} y1={y - 5} x2={x1} y2={y + 5} stroke={DBLU} strokeWidth="1.1" />
            <line x1={x2} y1={y - 5} x2={x2} y2={y + 5} stroke={DBLU} strokeWidth="1.1" />
            <line x1={x1} y1={y} x2={x2} y2={y} stroke={DBLU} strokeWidth="1.1" markerStart={AR} markerEnd={AR} />
            <text x={mid} y={ty} textAnchor="middle" fontSize="10.5" fontWeight="700" fill={DBLU}>{label}</text>
        </g>;
    }

    function DimV({ x, y1, y2, label, right = false }) {
        const mid = (y1 + y2) / 2;
        const tx = right ? x + 10 : x - 9;
        const anchor = right ? "start" : "end";
        return <g>
            <line x1={x - 5} y1={y1} x2={x + 5} y2={y1} stroke={DBLU} strokeWidth="1.1" />
            <line x1={x - 5} y1={y2} x2={x + 5} y2={y2} stroke={DBLU} strokeWidth="1.1" />
            <line x1={x} y1={y1} x2={x} y2={y2} stroke={DBLU} strokeWidth="1.1" markerStart={AR} markerEnd={AR} />
            <text x={tx} y={mid + 4} textAnchor={anchor} fontSize="10.5" fontWeight="700" fill={DBLU}>{label}</text>
        </g>;
    }

    function Note({ bx, by, ex, ey, lines: noteLines }) {
        return <g>
            <circle cx={bx} cy={by} r="2.8" fill={DBLU} />
            <line x1={bx} y1={by} x2={ex} y2={ey} stroke={DBLU} strokeWidth="0.9" strokeDasharray="5 3" />
            {noteLines.map((t, i) => <text key={i} x={ex + (ex < bx ? -5 : 5)} y={ey + i * 13 - (noteLines.length - 1) * 6}
                textAnchor={ex < bx ? "end" : "start"} fontSize="10" fontWeight={i === 0 ? "700" : "500"}
                fill={i === 0 ? DBLU : "#475569"}>{t}</text>)}
        </g>;
    }

    function OutlineRavna() {
        return <g>
            <rect x={BX} y={BY} width={BW} height={BH} rx="3" fill="white" stroke={DBLK} strokeWidth="2.2" />
            <line x1={BX} y1={BY + flapPx} x2={BX + BW} y2={BY + flapPx} stroke={DBLK} strokeWidth="1.6" />
            {gussetPx > 0 && <line x1={BX} y1={BBOT - gussetPx} x2={BX + BW} y2={BBOT - gussetPx} stroke={DBLK} strokeWidth="1.4" strokeDasharray={DDASH} />}
        </g>;
    }

    function OutlineDoypack() {
        const gp = gussetPx || 50;
        return <g>
            <path d={`M${BX + 7} ${BY} H${BX + BW - 7} Q${BX + BW} ${BY} ${BX + BW} ${BY + 10} V${BBOT - gp - 22} Q${BX + BW} ${BBOT - gp + 6} ${BX + BW * 0.85} ${BBOT - gp + 18} Q${BCX + BW * 0.2} ${BBOT + 10} ${BCX} ${BBOT + 10} Q${BCX - BW * 0.2} ${BBOT + 10} ${BX + BW * 0.15} ${BBOT - gp + 18} Q${BX} ${BBOT - gp + 6} ${BX} ${BBOT - gp - 22} V${BY + 10} Q${BX} ${BY} ${BX + 7} ${BY} Z`}
                fill="white" stroke={DBLK} strokeWidth="2.2" />
            <line x1={BX} y1={BY + flapPx} x2={BX + BW} y2={BY + flapPx} stroke={DBLK} strokeWidth="1.6" />
            <line x1={BX + BW * 0.16} y1={BBOT - gp + 18} x2={BX + BW * 0.84} y2={BBOT - gp + 18} stroke={DBLK} strokeWidth="1.3" strokeDasharray={DDASH} />
            <line x1={BX + 20} y1={BBOT - gp + 7} x2={BX + BW - 20} y2={BBOT - gp + 7} stroke={DGRAY} strokeWidth="0.9" strokeDasharray={DDOT} />
        </g>;
    }

    function OutlineSideGusset() {
        const gp = gussetPx || 40;
        return <g>
            <rect x={BX} y={BY} width={BW} height={BH} rx="3" fill="white" stroke={DBLK} strokeWidth="2.2" />
            <line x1={BX} y1={BY + flapPx} x2={BX + BW} y2={BY + flapPx} stroke={DBLK} strokeWidth="1.6" />
            <line x1={BX + gp} y1={BY + flapPx + 4} x2={BX + gp} y2={BY + BH - 4} stroke={DBLK} strokeWidth="1.4" strokeDasharray={DDASH} />
            <line x1={BX + BW - gp} y1={BY + flapPx + 4} x2={BX + BW - gp} y2={BY + BH - 4} stroke={DBLK} strokeWidth="1.4" strokeDasharray={DDASH} />
            <line x1={BX} y1={BBOT - 10} x2={BX + BW} y2={BBOT - 10} stroke={DBLK} strokeWidth="2" />
        </g>;
    }

    function OutlineStabilo() {
        const gp = gussetPx || 45;
        return <g>
            <path d={`M${BX + 7} ${BY} H${BX + BW - 7} Q${BX + BW} ${BY} ${BX + BW} ${BY + 10} V${BBOT - gp} L${BX + BW * 0.88} ${BBOT} H${BX + BW * 0.12} L${BX} ${BBOT - gp} V${BY + 10} Q${BX} ${BY} ${BX + 7} ${BY} Z`}
                fill="white" stroke={DBLK} strokeWidth="2.2" />
            <line x1={BX} y1={BY + flapPx} x2={BX + BW} y2={BY + flapPx} stroke={DBLK} strokeWidth="1.6" />
            <line x1={BX} y1={BBOT - gp} x2={BX + BW * 0.12} y2={BBOT} stroke={DBLK} strokeWidth="1.3" strokeDasharray={DDASH} />
            <line x1={BX + BW} y1={BBOT - gp} x2={BX + BW * 0.88} y2={BBOT} stroke={DBLK} strokeWidth="1.3" strokeDasharray={DDASH} />
            <line x1={BX + BW * 0.12} y1={BBOT} x2={BX + BW * 0.88} y2={BBOT} stroke={DBLK} strokeWidth="2" />
        </g>;
    }

    function OutlineCourier() {
        return <g>
            <rect x={BX} y={BY} width={BW} height={BH} rx="3" fill="white" stroke={DBLK} strokeWidth="2.2" />
            <path d={`M${BX} ${BY + flapPx} H${BX + BW * 0.3} Q${BX + BW * 0.5} ${BY + flapPx + 24} ${BX + BW * 0.7} ${BY + flapPx} H${BX + BW}`}
                fill="#f0fdf4" stroke={DBLK} strokeWidth="1.8" />
            <rect x={BX + BW * 0.1} y={BY + flapPx + 26} width={BW * 0.8} height={10} fill="#fef3c7" stroke="#d97706" strokeWidth="1.2" />
            <text x={BCX} y={BY + flapPx + 34} textAnchor="middle" fontSize="8" fill="#92400e" fontWeight="700">ADH TRAKA</text>
            <line x1={BX} y1={BBOT - 8} x2={BX + BW} y2={BBOT - 8} stroke={DBLK} strokeWidth="2" />
        </g>;
    }

    function OutlineVakuum() {
        return <g>
            <rect x={BX} y={BY} width={BW} height={BH} rx="6" fill="white" stroke={DBLK} strokeWidth="2.2" />
            <ellipse cx={BCX} cy={BY + flapPx / 2} rx={14} ry={9} fill="white" stroke={DBLK} strokeWidth="1.8" />
            <ellipse cx={BCX} cy={BY + flapPx / 2} rx={6} ry={4} fill={DLGRAY} stroke={DBLK} strokeWidth="1.2" />
            <line x1={BX} y1={BY + flapPx} x2={BX + BW} y2={BY + flapPx} stroke={DBLK} strokeWidth="1.6" />
            <path d={`M${BX} ${BY + BH * 0.4} Q${BX - 10} ${BY + BH * 0.6} ${BX} ${BY + BH * 0.8}`} fill="none" stroke={DBLK} strokeWidth="1.3" strokeDasharray={DDASH} />
            <path d={`M${BX + BW} ${BY + BH * 0.4} Q${BX + BW + 10} ${BY + BH * 0.6} ${BX + BW} ${BY + BH * 0.8}`} fill="none" stroke={DBLK} strokeWidth="1.3" strokeDasharray={DDASH} />
            <line x1={BX} y1={BBOT - 8} x2={BX + BW} y2={BBOT - 8} stroke={DBLK} strokeWidth="2" />
        </g>;
    }

    const OutlineMap = { ravna: OutlineRavna, doypack: OutlineDoypack, side_gusset: OutlineSideGusset, stabilo: OutlineStabilo, courier: OutlineCourier, vakuum: OutlineVakuum };
    const Outline = OutlineMap[tipKese] || OutlineRavna;

    const bagTypeLabels = { ravna: "Ravna", doypack: "Doypack", side_gusset: "Side Gusset", stabilo: "Stabilo", courier: "Courier", vakuum: "Vakuum" };

    const validation = [];
    if (o.eurozumba && flap_mm < 15) validation.push("Eurozumba zahteva klapnu ≥ 15 mm.");
    if (o.anleger && W_mm < 80) validation.push("Anleger rizičan na kesi < 80 mm.");
    if (o.falta_dno && gus_mm <= 0) validation.push("Falta čekirana ali dubina nije uneta.");

    return <div style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 14, overflow: "hidden" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "11px 18px", borderBottom: "1px solid #e2e8f0", background: "#f8fafc" }}>
            <div style={{ fontWeight: 900, fontSize: 12, color: DBLK, letterSpacing: 1.5, textTransform: "uppercase" }}>
                Tehnički crtež — {bagTypeLabels[tipKese] || tipKese}
            </div>
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <span style={{ fontSize: 11, color: DGRAY, fontWeight: 700 }}>{W_mm} × {H_mm} mm</span>
                {[["front", "Prednja"], ["back", "Zadnja"]].map(([v, l]) =>
                    <button key={v} onClick={() => setSide(v)} style={{ border: side === v ? `2px solid ${DBLU}` : "1px solid #cbd5e1", background: side === v ? "#eff6ff" : "#fff", color: side === v ? DBLU : "#64748b", borderRadius: 8, padding: "5px 13px", fontWeight: 800, fontSize: 11, cursor: "pointer" }}>{l}</button>
                )}
            </div>
        </div>

        <svg viewBox={`0 0 ${VBW} ${VBH}`} width="100%" style={{ display: "block", background: "white" }}>
            <defs>
                <marker id="bagAr" markerWidth="7" markerHeight="7" refX="3.5" refY="3.5" orient="auto">
                    <path d="M0,0 L7,3.5 L0,7 Z" fill={DBLU} />
                </marker>
                <pattern id="bagHatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                    <line x1="0" y1="0" x2="0" y2="6" stroke="#bfdbfe" strokeWidth="2" />
                </pattern>
            </defs>
            <rect width={VBW} height={VBH} fill="white" />

            <Outline />

            {/* Osa simetrije */}
            <line x1={BCX} y1={BY + flapPx + 5} x2={BCX} y2={BBOT - gussetPx - 8} stroke={DGRAY} strokeWidth="0.9" strokeDasharray={DDOT} />
            <text x={BCX + 5} y={BY + flapPx + 19} fontSize="9" fill={DGRAY}>sredina</text>

            {/* Eurozumba */}
            {o.eurozumba && side === "front" && <g>
                <path d={`M${BCX - 38} ${BY + flapPx / 2 - 12} h76 q14 0 14 13 q0 13 -14 13 h-76 q-14 0 -14 -13 q0 -13 14 -13`} fill="white" stroke={DBLK} strokeWidth="1.7" />
                <circle cx={BCX} cy={BY + flapPx / 2 + 1} r={8} fill="white" stroke={DBLK} strokeWidth="1.7" />
            </g>}

            {/* Okrugla zumba */}
            {o.okrugla_zumba && !o.eurozumba && side === "front" &&
                <circle cx={BCX} cy={BY + flapPx / 2 + 1} r={16} fill="white" stroke={DBLK} strokeWidth="1.7" />}

            {/* Perforacija */}
            {(o.poprecna_perf || o.mikroperforacija) &&
                <line x1={BX - 10} y1={perfY} x2={BX + BW + 10} y2={perfY} stroke={DBLK} strokeWidth="1.4" strokeDasharray={DPERF} />}

            {/* Anleger */}
            {o.anleger && side === "front" && <g>
                <path d={`M${BCX - 48} ${anleY + 16} Q${BCX - 28} ${anleY - 2} ${BCX - 12} ${anleY + 10} Q${BCX} ${anleY - 6} ${BCX + 12} ${anleY + 10} Q${BCX + 28} ${anleY - 2} ${BCX + 48} ${anleY + 16}`}
                    fill="none" stroke={DBLK} strokeWidth="1.7" strokeDasharray={DDASH} />
                <line x1={BX} y1={anleY + 16} x2={BX + BW} y2={anleY + 16} stroke={DGRAY} strokeWidth="0.9" strokeDasharray={DDOT} />
            </g>}

            {/* Bočni var */}
            {o.bocni_var && <g>
                <rect x={BX} y={BY + flapPx} width={8} height={BH - flapPx - gussetPx} fill="#bfdbfe" stroke={DBLU} strokeWidth="1" opacity="0.9" />
                <rect x={BX + BW - 8} y={BY + flapPx} width={8} height={BH - flapPx - gussetPx} fill="#bfdbfe" stroke={DBLU} strokeWidth="1" opacity="0.9" />
            </g>}

            {/* Štampa */}
            {o.stampa && <g>
                <rect x={BX + 16} y={BY + flapPx + 16} width={BW - 32} height={BH - flapPx - gussetPx - 32} fill="url(#bagHatch)" stroke="#93c5fd" strokeWidth="1.4" strokeDasharray="9 4" rx="4" />
                <text x={BCX} y={BY + flapPx + (BH - flapPx - gussetPx) * 0.45} textAnchor="middle" fontSize="10" fill="#1d4ed8" fontWeight="800">PRINT ZONA</text>
            </g>}

            {/* ADH traka */}
            {o.adh_traka && <rect x={BX + BW - 11} y={BY + flapPx + 16} width={11} height={BH - flapPx - gussetPx - 28} fill="#fca5a5" stroke="#b91c1c" strokeWidth="1.3" />}

            {/* ── KOTE LEVO ── */}
            <DimV x={BX - 54} y1={BY} y2={BBOT} label={`${H_mm} mm`} />
            {flapPx > 0 && <DimV x={BX - 27} y1={BY} y2={BY + flapPx} label={`${flap_mm} mm`} />}
            {gussetPx > 0 && tipKese !== "side_gusset" && <DimV x={BX - 27} y1={BBOT - gussetPx} y2={BBOT} label={`${gus_mm} mm`} />}

            {(o.poprecna_perf || o.mikroperforacija) && <g>
                <line x1={BX - 13} y1={BY + flapPx} x2={BX - 13} y2={perfY} stroke={DBLU} strokeWidth="1" markerStart={AR} markerEnd={AR} />
                <line x1={BX - 18} y1={BY + flapPx} x2={BX - 8} y2={BY + flapPx} stroke={DBLU} strokeWidth="1" />
                <line x1={BX - 18} y1={perfY} x2={BX - 8} y2={perfY} stroke={DBLU} strokeWidth="1" />
                <text x={BX - 15} y={(BY + flapPx + perfY) / 2 + 4} textAnchor="end" fontSize="9.5" fill={DBLU}>30 mm</text>
            </g>}

            {o.anleger && <g>
                <line x1={BX - 13} y1={anleY + 16} x2={BX - 13} y2={BBOT} stroke={DBLU} strokeWidth="1" markerStart={AR} markerEnd={AR} />
                <line x1={BX - 18} y1={anleY + 16} x2={BX - 8} y2={anleY + 16} stroke={DBLU} strokeWidth="1" />
                <line x1={BX - 18} y1={BBOT} x2={BX - 8} y2={BBOT} stroke={DBLU} strokeWidth="1" />
                <text x={BX - 15} y={(anleY + 16 + BBOT) / 2 + 4} textAnchor="end" fontSize="9.5" fill={DBLU}>15 mm</text>
            </g>}

            {/* ── CALLOUT OZNAKE LEVO ── */}
            {o.eurozumba && side === "front" && <Note bx={BCX} by={BY + flapPx / 2 + 1} ex={BX - 145} ey={BY + 16} lines={["Eurozumba", "na sredini"]} />}
            {o.okrugla_zumba && !o.eurozumba && side === "front" && <Note bx={BCX} by={BY + flapPx / 2 + 1} ex={BX - 145} ey={BY + 16} lines={["Okrugla zumba", "Ø 28 mm"]} />}
            {(o.poprecna_perf || o.mikroperforacija) && <Note bx={BX + 55} by={perfY} ex={BX - 145} ey={perfY - 4} lines={["Perforacija", "30 mm od vrha"]} />}
            {o.anleger && side === "front" && <Note bx={BCX - 28} by={anleY + 8} ex={BX - 145} ey={anleY + 4} lines={["Anleger (jezičak)", "15 mm od dna"]} />}
            {o.adh_traka && <Note bx={BX + BW - 5} by={BY + flapPx + (BH - flapPx - gussetPx) * 0.5} ex={BX + BW + 60} ey={BY + flapPx + (BH - flapPx - gussetPx) * 0.38} lines={["ADH traka"]} />}
            {tipKese === "side_gusset" && <Note bx={BX + gussetPx} by={BY + flapPx + BH * 0.3} ex={BX - 145} ey={BY + flapPx + BH * 0.28} lines={["Bočna falta", `${gus_mm} mm`]} />}

            {/* ── KOTE DESNO ── */}
            <DimV x={BX + BW + 48} y1={BY} y2={BBOT} label={`${H_mm} mm`} right />
            <DimH x1={BX} x2={BX + BW} y={BBOT + 40} label={`${W_mm} mm`} above={false} />
            {gussetPx > 0 && tipKese !== "side_gusset" &&
                <DimH x1={BCX - BW * 0.28} x2={BCX + BW * 0.28} y={BBOT + 18} label={`${gus_mm} mm`} />}

            {/* ── BOČNI PRIKAZ ── */}
            <text x={SX + SW / 2} y={SY - 18} textAnchor="middle" fontSize="9.5" fontWeight="900" fill={DBLK} letterSpacing="0.8">BOČNI PRIKAZ</text>
            {(tipKese === "doypack" || tipKese === "stabilo") && <>
                <path d={`M${SX + SW / 2} ${SY} L${SX + SW} ${SY + SH * 0.72} L${SX + SW / 2} ${SY + SH} L${SX} ${SY + SH * 0.72} Z`} fill="white" stroke={DBLK} strokeWidth="1.8" />
                <line x1={SX + SW / 2} y1={SY} x2={SX + SW / 2} y2={SY + SH} stroke={DGRAY} strokeWidth="0.9" strokeDasharray={DDOT} />
                <line x1={SX} y1={SY + SH} x2={SX + SW} y2={SY + SH} stroke={DBLK} strokeWidth="2" />
            </>}
            {tipKese === "side_gusset" && <>
                <rect x={SX} y={SY} width={SW} height={SH} fill="white" stroke={DBLK} strokeWidth="1.8" />
                <line x1={SX + SW * 0.3} y1={SY} x2={SX + SW * 0.3} y2={SY + SH} stroke={DBLK} strokeWidth="1.3" strokeDasharray={DDASH} />
                <line x1={SX + SW * 0.7} y1={SY} x2={SX + SW * 0.7} y2={SY + SH} stroke={DBLK} strokeWidth="1.3" strokeDasharray={DDASH} />
            </>}
            {(tipKese === "ravna" || tipKese === "courier" || tipKese === "vakuum") &&
                <rect x={SX + SW * 0.2} y={SY} width={SW * 0.6} height={SH} fill="white" stroke={DBLK} strokeWidth="1.8" />}
            <DimH x1={SX} x2={SX + SW} y={SY + SH + 26} label={`${gus_mm} mm`} above={false} />

            {/* ── LEGENDA ── */}
            <g transform={`translate(16 ${VBH - 56})`}>
                <rect width={VBW - 32} height={46} rx="5" fill="#f8fafc" stroke={DLGRAY} />
                <text x="11" y="16" fontSize="8.5" fontWeight="900" fill={DBLK} letterSpacing="1">LEGENDA</text>
                <line x1="11" y1="32" x2="48" y2="32" stroke={DBLK} strokeWidth="2" />
                <text x="54" y="36" fontSize="9" fill="#334155">Linija reza</text>
                <line x1="138" y1="32" x2="175" y2="32" stroke={DBLK} strokeWidth="1.4" strokeDasharray={DDASH} />
                <text x="181" y="36" fontSize="9" fill="#334155">Linija savijanja</text>
                <line x1="305" y1="32" x2="342" y2="32" stroke={DBLK} strokeWidth="1.4" strokeDasharray={DPERF} />
                <text x="348" y="36" fontSize="9" fill="#334155">Perforacija</text>
                <rect x="452" y="24" width="30" height="14" fill="#bfdbfe" stroke={DBLU} strokeWidth="1" rx="2" />
                <text x="488" y="36" fontSize="9" fill="#334155">Zavar / var</text>
                <rect x="568" y="24" width="30" height="14" fill="url(#bagHatch)" stroke="#93c5fd" strokeWidth="1" rx="2" />
                <text x="604" y="36" fontSize="9" fill="#334155">Print zona</text>
                <rect x="686" y="24" width="14" height="14" fill="#fca5a5" stroke="#b91c1c" strokeWidth="1" rx="2" />
                <text x="706" y="36" fontSize="9" fill="#334155">ADH traka</text>
            </g>

            {/* Validacija */}
            {validation.length > 0 && <text x="700" y={VBH - 62} fontSize="9" fill="#dc2626" fontWeight="800">⚠ {validation[0]}</text>}
        </svg>

        <div style={{ padding: "11px 18px", borderTop: "1px solid #e2e8f0", display: "grid", gridTemplateColumns: "repeat(6, minmax(0,1fr))", gap: 8, background: "#f8fafc" }}>
            {[["Tip", bagTypeLabels[tipKese] || tipKese], ["Širina", `${W_mm} mm`], ["Visina", `${H_mm} mm`], ["Klapna", `${flap_mm} mm`], ["Falta", `${gus_mm} mm`], ["Tolerancija", kesa.tolerancija || "±5%"]].map(([l, v], i) =>
                <div key={i} style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 7, padding: "7px 9px" }}>
                    <div style={{ fontSize: 8.5, color: "#94a3b8", fontWeight: 800, textTransform: "uppercase", marginBottom: 2 }}>{l}</div>
                    <div style={{ fontSize: 12, fontWeight: 900, color: "#0f172a" }}>{v}</div>
                </div>
            )}
        </div>
    </div>;
}


function SpoolDrawing({ spulna, update }) {
    const legendRows = [
        ["W", "Širina trake (mm)"],
        ["T", "Širina hilzne / jezgra (mm)"],
        ["D", "Maksimalni prečnik špulne (mm)"],
        ["Da", "Spoljašnji prečnik hilzne (mm)"],
        ["Di", "Unutrašnji prečnik hilzne (mm)"],
        ["G", "Gap - razmak između kraja namotaja i ivice špulne (mm)"],
        ["C", "Zazor - bočni zazor između materijala i ivice (mm)"],
        ["Gap winding", "Namotavanje sa razmakom (gap)"],
        ["Overlapped winding", "Namotavanje sa preklapanjem"]
    ];
    const paramRows = [
        ["W", `${spulna.W || "—"} mm`],
        ["T", `${spulna.T || "—"} mm`],
        ["D", `${spulna.D || "—"} mm`],
        ["Da", `${spulna.Da || "—"} mm`],
        ["Di", `${spulna.Di || "—"} mm`],
        ["G", `${spulna.G || "—"} mm`],
        ["C", `${spulna.C || "—"} mm`],
        ["Max metara", `${spulna.maxMetara || "—"} m`],
        ["Tip", spulna.smer || "—"]
    ];

    return <>
        <Section title="Dimenzije špulne - tehnički prikaz" color="#7c3aed">
            <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 2.3fr) minmax(320px, .9fr)", gap: 18, alignItems: "center" }}>
                <div style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 12, minHeight: 330, display: "flex", alignItems: "center", justifyContent: "center", padding: 18, overflow: "hidden" }}>
                    <img
                        src={spulnaTechnicalDrawing}
                        alt="Tehnički crtež špulne - gap / overlapped winding"
                        style={{ width: "100%", maxWidth: 980, height: "auto", objectFit: "contain", display: "block" }}
                    />
                </div>
                <div style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 12, padding: 14 }}>
                    <div style={{ fontSize: 13, fontWeight: 950, color: "#334155", marginBottom: 10 }}>LEGENDA</div>
                    <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                        <tbody>
                            {legendRows.map((r, i) => <tr key={i}>
                                <td style={{ width: 72, padding: "7px 6px", borderBottom: "1px solid #eef2f7", fontWeight: 950, color: "#0f172a" }}>{r[0]}</td>
                                <td style={{ padding: "7px 6px", borderBottom: "1px solid #eef2f7", color: "#475569", fontWeight: 700 }}>{r[1]}</td>
                            </tr>)}
                        </tbody>
                    </table>
                </div>
            </div>
        </Section>
        <Section title="Dimenzije špulne" color="#7c3aed">
            <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 2.2fr) minmax(340px, .8fr)", gap: 16, alignItems: "start" }}>
                <Grid cols={4}>{Object.keys(spulna).filter(k => !["naziv", "materijal"].includes(k)).map(k => <Input key={k} label={k} value={spulna[k]} onChange={v => update(`spulna.${k}`, v)} />)}</Grid>
                <div style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 12, padding: 14 }}>
                    <div style={{ fontSize: 13, fontWeight: 950, color: "#334155", marginBottom: 10 }}>PREGLED PARAMETARA</div>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", border: "1px solid #e2e8f0", borderRadius: 8, overflow: "hidden" }}>
                        {paramRows.map((r, i) => <React.Fragment key={i}>
                            <div style={{ padding: "8px 10px", background: "#f8fafc", borderBottom: "1px solid #e2e8f0", fontSize: 11, fontWeight: 950, color: "#334155" }}>{r[0]}</div>
                            <div style={{ gridColumn: "span 2", padding: "8px 10px", borderBottom: "1px solid #e2e8f0", fontSize: 11, fontWeight: 800, color: "#0f172a" }}>{r[1]}</div>
                        </React.Fragment>)}
                    </div>
                </div>
            </div>
        </Section>
        <Section title="Dodatne informacije" color={GREEN}>
            <Grid cols={4}>
                <Select label="Tip namotavanja" value={spulna.smer || "Gap winding"} onChange={v => update("spulna.smer", v)} options={["Gap winding", "Overlapped winding"]} />
                <Select label="Smer namotavanja" value={spulna.smerNamotavanja || "Levo"} onChange={v => update("spulna.smerNamotavanja", v)} options={["Levo", "Desno"]} />
                <Input label="Težina bruto (kg)" value={spulna.tezinaBruto || "25.50"} onChange={v => update("spulna.tezinaBruto", v)} />
                <TextArea label="Napomena" value={spulna.napomena || "Standardna špulna za OPP foliju."} onChange={v => update("spulna.napomena", v)} />
            </Grid>
        </Section>
    </>;
}


function SmartFolijaTemplateEngine({ form, update }) {
    const rez = form.folija?.rezanje || {};
    const ideal = form.formatnaSirina || form.idealnaSirinaMaterijala || rez.sirinaMaterijala || "";
    const smart = izracunajRezanjeTemplate(rez, ideal);
    const valjak = smart.predlogValjka;
    const valjakDiff = valjak ? nnum(ideal) - valjak : 0;
    const chip = (label, value, color = BLUE) => <div style={{ background: "#fff", border: "1px solid #e2e8f0", borderLeft: `5px solid ${color}`, borderRadius: 12, padding: "10px 12px" }}>
        <div style={{ fontSize: 10, color: "#64748b", fontWeight: 950, textTransform: "uppercase", letterSpacing: .35 }}>{label}</div>
        <div style={{ fontSize: 17, color, fontWeight: 950, marginTop: 3 }}>{value}</div>
    </div>;
    const segs = [];
    if (smart.ukupniOtpad > 0 && !smart.prekoSirine) segs.push({ label: `OTPAD ${smart.otpadLevo.toFixed(1)}`, w: smart.otpadLevo, waste: true });
    smart.trake.forEach((t, i) => segs.push({ label: `${t} mm`, w: t, idx: i }));
    if (smart.ukupniOtpad > 0 && !smart.prekoSirine) segs.push({ label: `OTPAD ${smart.otpadDesno.toFixed(1)}`, w: smart.otpadDesno, waste: true });
    const total = Math.max(smart.stvarnaSirina, smart.ukupnoTrake, 1);
    return <Section title="SMART TEMPLATE ENGINE — auto rezanje / valjak / analiza" color={GREEN}>
        <div style={{ display: "grid", gridTemplateColumns: "1.25fr .75fr", gap: 14, alignItems: "start" }}>
            <div style={{ display: "grid", gap: 12 }}>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0,1fr))", gap: 12 }}>
                    <div>
                        <label style={labelStyle()}>Idealna širina mat. (mm)</label>
                        <input readOnly style={{ ...fieldStyle(), background: "#eff6ff", color: "#2446b8", fontWeight: 900 }}
                            value={form.idealnaSirinaMaterijala || ideal || ""} placeholder="unesi gore ↑" />
                    </div>
                    <div>
                        <label style={labelStyle()}>Širina materijala / rola</label>
                        <input style={{ ...fieldStyle(), background: "#eff6ff", color: "#2446b8" }}
                            value={rez.sirinaMaterijala || form.formatnaSirina || form.idealnaSirinaMaterijala || ""}
                            onChange={e => update("folija.rezanje.sirinaMaterijala", e.target.value)} />
                    </div>
                    <div>
                        <label style={labelStyle()}>Širina trake</label>
                        <input style={{ ...fieldStyle(), background: (rez.sirinaTrake || form.dimenzijaSirina) ? "#eff6ff" : "#fff", color: "#2446b8" }}
                            value={rez.sirinaTrake || form.dimenzijaSirina || ""}
                            onChange={e => update("folija.rezanje.sirinaTrake", e.target.value)} />
                    </div>
                    <div>
                        <label style={labelStyle()}>Broj traka</label>
                        <input style={fieldStyle()} value={rez.brojTraka || ""}
                            onChange={e => update("folija.rezanje.brojTraka", e.target.value)} placeholder="npr. 4" />
                    </div>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(4,minmax(0,1fr))", gap: 10 }}>
                    {chip("Ukupno trake", `${smart.ukupnoTrake.toFixed(1)} mm`, BLUE)}
                    {chip("Otpad ukupno", smart.prekoSirine ? `PREKO ${(smart.ukupnoTrake - smart.stvarnaSirina).toFixed(1)} mm` : `${smart.ukupniOtpad.toFixed(1)} mm`, smart.prekoSirine ? RED : ORANGE)}
                    {chip("Iskorišćenje", `${smart.iskoriscenje.toFixed(1)}%`, smart.prekoSirine ? RED : GREEN)}
                    {chip("Predlog valjka", valjak ? `${valjak} mm` : "nema", valjak ? GREEN : RED)}
                </div>
                <div style={{ border: "1px solid #dbe3ef", borderRadius: 14, overflow: "hidden", background: "#fff" }}>
                    <div style={{ padding: "9px 12px", background: "#f8fafc", borderBottom: "1px solid #e2e8f0", display: "flex", justifyContent: "space-between", fontWeight: 950, color: "#334155", fontSize: 12 }}>
                        <span>Auto grafički prikaz rezanja</span>
                        <span>Materijal {smart.stvarnaSirina || "—"} mm</span>
                    </div>
                    <div style={{ display: "flex", minHeight: 76, alignItems: "stretch" }}>
                        {segs.length ? segs.map((seg, i) => <div key={i} style={{ flex: `${Math.max(seg.w, 8)} 1 0`, minWidth: seg.w < 18 ? 34 : 54, display: "flex", alignItems: "center", justifyContent: "center", borderRight: i === segs.length - 1 ? "none" : "1px solid #cbd5e1", background: seg.waste ? "#fee2e2" : "#dbeafe", color: seg.waste ? RED : BLUE, fontSize: 11, fontWeight: 950, textAlign: "center", padding: 4 }}>{seg.label}</div>) : <div style={{ padding: 18, color: "#64748b", fontWeight: 800 }}>Unesi širinu materijala, širinu trake i broj traka.</div>}
                    </div>
                    <div style={{ padding: "8px 12px", background: smart.prekoSirine ? "#fef2f2" : "#f8fafc", color: smart.prekoSirine ? RED : "#475569", fontSize: 12, fontWeight: 850 }}>
                        {smart.prekoSirine ? "UPOZORENJE: ukupna širina traka je veća od širine materijala." : `Otpad levo ${smart.otpadLevo.toFixed(1)} mm + trake ${smart.ukupnoTrake.toFixed(1)} mm + otpad desno ${smart.otpadDesno.toFixed(1)} mm`}
                    </div>
                </div>
            </div>
            <div style={{ display: "grid", gap: 10 }}>
                <div style={{ ...cardStyle(), borderLeft: `5px solid ${GREEN}` }}>
                    <div style={{ fontWeight: 950, color: GREEN, marginBottom: 8 }}>Predlog valjka za kaširanje</div>
                    <div style={{ fontSize: 12, color: "#334155", lineHeight: 1.8 }}>
                        <b>Pravilo:</b> najveći valjak ≤ idealnoj širini<br />
                        <b>Dostupni valjci:</b> {KASIRANJE_VALJCI_MM.join(", ")} mm<br />
                        <b>Idealna širina:</b> {ideal || "—"} mm<br />
                        <b>Predlog:</b> {valjak ? `${valjak} mm` : "nema odgovarajućeg"}<br />
                        <b>Razlika:</b> {valjak ? `${valjakDiff.toFixed(1)} mm` : "—"}
                    </div>
                </div>
                <div style={{ ...cardStyle(), borderLeft: `5px solid ${BLUE}` }}>
                    <div style={{ fontWeight: 950, color: BLUE, marginBottom: 8 }}>Auto popunjavanje</div>
                    <div style={{ fontSize: 12, color: "#334155", lineHeight: 1.8 }}>
                        • Idealna širina se prenosi u nalog i potrebu materijala.<br />
                        • Broj traka × širina trake popunjava rezanje.<br />
                        • Otpad i iskorišćenje se računaju odmah.<br />
                        • Ovi podaci ulaze u analizu idealnih širina za nabavku.
                    </div>
                </div>
            </div>
        </div>
    </Section>;
}

function makeProductMasterIdFromTemplate(source = {}) {
    // „Sačuvaj kao novi" (source._t zadat) → ODMAH jedinstven id/QR (vreme u base36 + nasumično),
    // da se NIKAD ne sudari sa postojećim proizvodom. Ranije je 6-cifreni heš umeo da ispadne isti
    // kao kod drugog proizvoda pa je pucao jedinstveni ključ „ux_proizvodi_qr".
    if (source._t) {
        return 'PROD-' + Number(source._t).toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase();
    }
    const seed = [source.kupac, source.naziv, source.sifra, source.type].filter(Boolean).join('-') || String(Date.now());
    let h = 0;
    for (let i = 0; i < seed.length; i++) h = ((h << 5) - h + seed.charCodeAt(i)) | 0;
    return 'PROD-' + Math.abs(h).toString().padStart(6, '0').slice(0, 6);
}

function inferTemplateOperations(tpl = {}) {
    const tip = tpl.type || 'folija';
    if (tip === 'kesa') {
        const k = tpl.kesa || {};
        const preRezac = !!(k.formiranjePreKese || k.perforacijaPreKese);
        return ['materijal', 'kasiranje', ...(preRezac ? ['perforacija_rezanje'] : []), 'kesa'];
    }
    if (tip === 'spulna') {
        const sl = tpl.spulna?.layers || [];
        const imaKas = sl.length > 1 || Number(tpl.spulna?.kasiranje?.brojKasiranja) > 0;
        return ['materijal', ...(imaKas ? ['kasiranje'] : []), 'formatiranje', 'spulna'];
    }
    if (tip === 'tabak') {
        const tl = tpl.tabak?.layers || [];
        const stT = tpl.tabak?.stampa || {};
        const imaStT = !!stT.stampaSe || Number(stT.brojBoja) > 0 || (Array.isArray(stT.boje) && stT.boje.length > 0) || tl.some(l => l && (l.stampa || l.st || l['Š']));
        const imaKasT = tl.length > 1 || Number(tpl.tabak?.kasiranje?.brojKasiranja) > 0;
        const brLakT = tl.filter(l => l && l.lak).length;
        const lakPreT = (brLakT > 0 && !(brLakT >= 2 && imaKasT)) ? ['lakiranje'] : [];
        const lakPosleT = (brLakT >= 2 && imaKasT) ? ['lakiranje'] : [];
        return ['materijal', ...(imaStT ? ['stampa'] : []), ...lakPreT, ...(imaKasT ? ['kasiranje'] : []), ...lakPosleT, 'rezanje_tabaka'];
    }
    if (tip === 'polucrevo') {
        const pl = tpl.polucrevo?.layers || [];
        const stP = tpl.polucrevo?.stampa || {};
        const imaStP = !!stP.stampaSe || Number(stP.brojBoja) > 0 || (Array.isArray(stP.boje) && stP.boje.length > 0) || pl.some(l => l && (l.stampa || l.st || l['Š']));
        const imaKasP = pl.length > 1 || Number(tpl.polucrevo?.kasiranje?.brojKasiranja) > 0;
        const brLakP = pl.filter(l => l && l.lak).length;
        const lakPreP = (brLakP > 0 && !(brLakP >= 2 && imaKasP)) ? ['lakiranje'] : [];
        const lakPosleP = (brLakP >= 2 && imaKasP) ? ['lakiranje'] : [];
        // Materijal → (Štampa) → (Lakiranje) → (Kaширanje) → Rezanje (perforacija_rezanje) → Pravljenje creva
        return ['materijal', ...(imaStP ? ['stampa'] : []), ...lakPreP, ...(imaKasP ? ['kasiranje'] : []), ...lakPosleP, 'perforacija_rezanje', 'pravljenje_creva'];
    }
    const layers = tpl.folija?.layers || [];
    const ops = ['materijal'];
    if (layers.some(l => l?.stampa || l?.stamp || l?.Š) || tpl.folija?.stampa?.brojBoja) ops.push('stampa');
    // Lak: 1 čekiran materijal → pre kaširanja; 2+ (spoj) → posle kaširanja.
    const brLak = layers.filter(l => l?.lak).length;
    const imaKas = layers.length > 1 || !!tpl.folija?.kasiranje?.brojKasiranja;
    if (brLak > 0 && !(brLak >= 2 && imaKas)) ops.push('lakiranje');
    if (imaKas) ops.push('kasiranje');
    if (brLak >= 2 && imaKas) ops.push('lakiranje');
    ops.push('perforacija_rezanje');
    return ops;
}

// Ikonice za „Tok proizvodnje (faze)" — čisto vizuelno, informativno.
const FAZE_SVE = ["Štampa", "Kaширanje", "Lakiranje", "Formatiranje", "Rezanje", "Perforacija", "Perforacija+Rezanje", "Izrada kese", "Izrada špulne"];
const FAZE_IKONA = { "Štampa": "🖨️", "Kaширanje": "🧷", "Lakiranje": "✨", "Formatiranje": "📐", "Rezanje": "✂️", "Perforacija": "⠿", "Perforacija+Rezanje": "✂️", "Izrada kese": "🛍️", "Izrada špulne": "🧵" };
const fazaIkona = (f) => FAZE_IKONA[f] || "▫️";

function ProductTemplateEngineV20({ db, setDb, msg, setPage, kreiraoIme, dopunaNalog, onDopunaDone }) {
    const { t } = useLang();
    const [form, setForm] = useState(() => clone(defaultForm));
    const [activeTab, setActiveTab] = useState("folija");
    const [fazaCustom, setFazaCustom] = useState("");   // unos „druge" faze (informativni tok proizvodnje)
    const [nalogModal, setNalogModal] = useState(false);
    const [nalogRolne, setNalogRolne] = useState([]);
    const [nalogIzbor, setNalogIzbor] = useState({});
    const [nalogLoading, setNalogLoading] = useState(false);
    const [nalogSaving, setNalogSaving] = useState(false);
    const [nalogSaved, setNalogSaved] = useState(false);
    const [rucniUnos, setRucniUnos] = useState({});
    const [nalogBroj, setNalogBroj] = useState("");        // MP-2026-0008 — dobija se PRE izbora rolni
    // Formatiranje po sloju: { [i]: { on:bool, ostatakNaStanje:bool } }. Prazno = isključeno (default).
    const [nalogFormat, setNalogFormat] = useState({});
    const [masterId, setMasterId] = useState(null);        // radni_nalozi.id
    const [opMaterijalId, setOpMaterijalId] = useState(null); // operativni_nalozi.id (tip_naloga=materijal)
    const [saved, setSaved] = useState([]);
    // DOPUNA MATERIJALA (delimičan nalog „čeka materijal") — otvara se iz Pregleda naloga.
    const [dopunaMode, setDopunaMode] = useState(false);
    const [dopunaInfo, setDopunaInfo] = useState(null);     // { nalogId, broj, coveredIdx:[], targetIdx:[] }
    // FORMATI (folija: matična → rezanje na formate + perforacija)
    const [formatiModal, setFormatiModal] = useState(false);
    const [formatiPlan, setFormatiPlan] = useState(null);   // rezultat predloziFormatiranje
    const [formatiLoading, setFormatiLoading] = useState(false);
    const [formatiSaving, setFormatiSaving] = useState(false);
    const [formatiSaved, setFormatiSaved] = useState(false);
    const [formatiBroj, setFormatiBroj] = useState("");
    const [formatiDopuna, setFormatiDopuna] = useState(null);   // {nalogId, broj} — dopuna materijala formati-naloga
    const [formatiSveRolne, setFormatiSveRolne] = useState([]); // sve magacin rolne (za izbor u Formati modalu)
    const [formatiIzbor, setFormatiIzbor] = useState([]);       // br_rolne[] koje je korisnik izabrao za formatiranje

    function update(path, value) {
        setForm(prev => {
            const next = clone(prev);
            const parts = path.split(".");
            let ref = next;
            // Napravi međučlanove ako fale (npr. folija.lakiranje nije inicijalizovan),
            // da upis ugnježdenog polja ne padne „Cannot set properties of undefined".
            for (let i = 0; i < parts.length - 1; i++) {
                if (ref[parts[i]] == null || typeof ref[parts[i]] !== "object") ref[parts[i]] = {};
                ref = ref[parts[i]];
            }
            ref[parts[parts.length - 1]] = value;
            return next;
        });
    }

    function setType(t) {
        // Zajednička gornja polja se čuvaju ODVOJENO po tipu (folija/kesa/spulna),
        // pa se ne prelivaju iz jednog templejta u drugi.
        const SHARED = ["sifra", "pisBroj", "brojPorudzbine", "datumIsporuke", "nedeljaIsporuke", "kupac", "naziv", "svrha", "idealnaSirinaMaterijala", "formatnaSirina", "porucenaKolicina", "prodajnaCena", "prodajnaJedinica", "dimenzijaSirina", "dimenzijaDuzina", "napomena"];
        setForm(prev => {
            if (t === prev.type) return prev;
            const next = clone(prev);
            next._stash = next._stash || {};
            const cur = {}; SHARED.forEach(k => { cur[k] = next[k] ?? ""; });
            next._stash[prev.type] = cur;                       // sačuvaj polja starog tipa
            const saved = next._stash[t] || {};
            SHARED.forEach(k => { next[k] = saved[k] !== undefined ? saved[k] : ""; }); // učitaj (ili prazna) za novi tip
            next.type = t;
            return next;
        });
        setActiveTab(t);
    }

    function addLayer(section) {
        setForm(prev => {
            const next = clone(prev);
            next[section].layers = [...(next[section].layers || []), clone(emptyLayer)];
            return next;
        });
    }
    function updateLayer(section, index, key, value) {
        setForm(prev => {
            const next = clone(prev);
            next[section].layers[index][key] = value;
            return next;
        });
    }
    function removeLayer(section, index) {
        setForm(prev => {
            const next = clone(prev);
            next[section].layers = next[section].layers.filter((_, i) => i !== index);
            return next;
        });
    }

    function toggleKesaOption(key) {
        setForm(prev => {
            const next = clone(prev);
            next.kesa.options[key] = !next.kesa.options[key];
            if (!next.kesa.positions[key]) next.kesa.positions[key] = { odVrha: "", odDna: "", levo: "", desno: "", sirina: "", visina: "", napomena: "" };
            return next;
        });
    }

    const activeData = useMemo(() => form[form.type] || {}, [form]);


    useEffect(() => {
        if (form.type !== "folija") return;
        const ideal = form.idealnaSirinaMaterijala;
        // Za REZANJE (broj traka / širine): ako je uneta formatna širina, rezanje kreće od nje
        // (jer formatiranje prvo iseče matičnu na formatnu). Predlog valjka kaширanja ostaje na matičnoj (ideal).
        const rezIdeal = form.formatnaSirina || form.idealnaSirinaMaterijala;
        const dimSirina = form.dimenzijaSirina;
        const poruceno = form.porucenaKolicina;
        if (!ideal && !dimSirina && !poruceno) return;
        setForm(prev => {
            const next = clone(prev);
            const r = next.folija.rezanje;
            // NE upisujemo idealnu/dimenziju/poručenu u polja rezanja — prikaz i obračun ih uzimaju
            // kao fallback (uživo), pa se sve menja ODMAH kad promeniš idealnu, bez zaglavljene "1".
            // Slojevi: širina se NE upisuje; prikaz pokazuje idealnu samo za redove sa materijalom (uživo).
            // auto broj traka = efektivna širina materijala / širina trake
            const sirMat = nnum(r.sirinaMaterijala) || nnum(rezIdeal);
            const trakaW = nnum(r.sirinaTrake) || nnum(dimSirina);
            if (sirMat && trakaW) {
                const autoBroj = Math.max(1, Math.floor(sirMat / trakaW));
                if (String(r.brojTraka || "") !== String(autoBroj)) r.brojTraka = String(autoBroj);
            }
            // auto sirineTraka lista
            const broj = Math.max(0, Math.floor(nnum(r.brojTraka)));
            const traka = trakaW;
            if (broj && traka && (!r.sirineTraka || String(r.sirineTraka).split(",").filter(Boolean).length !== broj)) {
                r.sirineTraka = Array.from({ length: broj }, () => String(traka)).join(",");
            }
            // predlog valjka
            const valjak = predloziValjakKasiranja(ideal);
            if (valjak) r.predlogValjkaKasiranja = String(valjak);
            return next;
        });
    }, [form.type, form.idealnaSirinaMaterijala, form.formatnaSirina, form.dimenzijaSirina, form.porucenaKolicina, form.folija?.rezanje?.sirinaMaterijala, form.folija?.rezanje?.brojTraka, form.folija?.rezanje?.sirinaTrake]);

    // Auto: broj kaširanja za ŠPULNU (slojevi − 1) — isto kao kod folije.
    useEffect(() => {
        if (form.type !== "spulna") return;
        setForm(prev => {
            const next = clone(prev);
            const s = next.spulna; if (!s) return prev;
            if (!s.kasiranje) s.kasiranje = { tipLepka: "", odnosLepka: "", nanosLepka: "", brojKasiranja: "", materijalABC: "", napomena: "" };
            const nL = (s.layers || []).length;
            const bk = nL > 1 ? String(nL - 1) : "";
            // Samo broj kaширanja je auto; širina valjka kod špulne ostaje RUČNI unos.
            if (s.kasiranje.brojKasiranja === bk) return prev;
            s.kasiranje.brojKasiranja = bk;
            return next;
        });
    }, [form.type, form.spulna?.layers?.length]);

    // Auto: broj boja (iz liste boja), broj kaširanja (slojevi-1), finalRoll iz rezanja/štampe
    useEffect(() => {
        if (form.type !== "folija") return;
        setForm(prev => {
            const next = clone(prev);
            const f = next.folija; if (!f) return prev;
            let changed = false;
            // broj kaširanja = broj slojeva - 1
            const nL = (f.layers || []).length;
            const bk = nL > 1 ? String(nL - 1) : "";
            if (f.kasiranje && f.kasiranje.brojKasiranja !== bk) { f.kasiranje.brojKasiranja = bk; changed = true; }
            // broj boja iz liste boja
            const boje = (f.stampa && f.stampa.boje) || [];
            if (boje.length) {
                const print = boje.filter(b => b.tip !== "Lak").length;
                const hasLak = boje.some(b => b.tip === "Lak");
                const bb = hasLak ? (print + "+lak") : String(print);
                if (f.stampa.brojBoja !== bb) { f.stampa.brojBoja = bb; changed = true; }
            }
            // finalRoll default iz rezanja / štampe
            if (!f.finalRoll) { f.finalRoll = {}; }
            const fr = f.finalRoll, r = f.rezanje || {}, st = f.stampa || {};
            if (!fr.hilzna && st.precnikHilzne) { fr.hilzna = st.precnikHilzne; changed = true; }
            if (!fr.precnik && r.precnikRolne) { fr.precnik = r.precnikRolne; changed = true; }
            if (!fr.duzina && r.duzinaRolne) { fr.duzina = r.duzinaRolne; changed = true; }
            if (!fr.smerOdmotavanja && st.smerOdmotavanja) { fr.smerOdmotavanja = st.smerOdmotavanja; changed = true; }
            return changed ? next : prev;
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [form.type, form.folija?.layers?.length, form.folija?.stampa?.boje, form.folija?.stampa?.precnikHilzne, form.folija?.stampa?.smerOdmotavanja, form.folija?.rezanje?.precnikRolne, form.folija?.rezanje?.duzinaRolne]);

    function makeTemplateRecord(sourceForm = form) {
        const sourceActiveData = sourceForm[sourceForm.type] || {};
        const naziv = sourceForm.naziv || sourceActiveData.naziv;
        const templateId = "TPL-" + Date.now();
        const productMasterId = sourceForm.product_master_id || makeProductMasterIdFromTemplate({ ...sourceForm, naziv });
        const version = sourceForm.template_version || "V25";
        const data = { ...clone(sourceForm), product_master_id: productMasterId, template_id: sourceForm.template_id || templateId, db_id: sourceForm.db_id || null, template_version: version, template_locked: true };
        return {
            id: sourceForm.db_id || templateId,
            db_id: sourceForm.db_id || null,
            template_id: sourceForm.template_id || templateId,
            product_master_id: productMasterId,
            naziv,
            kupac: sourceForm.kupac,
            tip: sourceForm.type,
            template_version: version,
            template_locked: true,
            operacije: inferTemplateOperations(data),
            data,
            created_at: new Date().toISOString()
        };
    }

    // ─── GENERIŠI NALOG ZA MATERIJAL ────────────────────────────
    // Operacije se IZVODE IZ TEMPLEJTA — ne pravi se nalog za operaciju koja se ne radi.
    //   štampa    → samo ako je bar jedan sloj označen za štampu
    //   kaširanje → samo ako ima više od jednog sloja
    // (Primer iz baze: MP-2026-0007 = materijal · stampa · perforacija_rezanje — bez kaširanja.)
    function operacijeZa(form) {
        // Režim „formati": matična rolna → rezanje na formate + perforacija.
        // Kaширanja nema; štampa SE DODAJE kad je format označen da se štampa.
        if (form.type === "folija" && form.folija?.formatiRezim) {
            const imaStampuF = !!form.folija.formatiStampa;
            return ["materijal", ...(imaStampuF ? ["stampa"] : []), "perforacija_rezanje"];
        }
        const L = (form.type === "folija" ? form.folija?.layers
            : form.type === "kesa" ? form.kesa?.layers
                : form.spulna?.layers) || [];
        // Stampa se prepoznaje i kad cekboks "Š" na sloju NIJE stikliran, a
        // parametri stampe postoje (brojBoja / lista boja). Ranije se gledao samo
        // cekboks, pa je nalog za stampu izostajao iako su boje unete.
        const st = (form.type === "folija" ? form.folija?.stampa
            : form.type === "kesa" ? form.kesa?.stampa
                : form.spulna?.stampa) || {};
        const brojBoja = Number(st.brojBoja) || 0;
        const imaBoje = Array.isArray(st.boje) && st.boje.some(b => b && b.tip !== "Lak");
        // Kod kese nalog ide PRVO na štampu pa tek onda na mašinu za kesu (kao folija), kada:
        //  • je čekiran „Š" pored materijala (l.stampa) — glavni uslov, zna se koji se materijal štampa, ili
        //  • je štampa izabrana iz liste tehničkih karakteristika (options.stampa), ili
        //  • su unete boje / broj boja.
        const kesaStampaOpcija = form.type === "kesa" && !!((form.kesa && form.kesa.options) || {}).stampa;
        const imaStampu = L.some(l => l.st || l.stampa || l.stampa_se || l["Š"]) || brojBoja > 0 || imaBoje || kesaStampaOpcija;

        // Lakiranje je zasebna operacija — nastaje SAMO kad je čekiran "lak" na sloju.
        // (Boja tipa "Lak" u štampi se NE računa kao lakiranje.)
        //  • 1 čekiran materijal  → lakira se taj materijal, PRE kaširanja;
        //  • 2+ čekirana materijala → lakira se SPOJ tih materijala, POSLE kaširanja.
        const brLak = L.filter(l => l && l.lak).length;
        const imaLak = brLak > 0;

        const kas = (form.type === "folija" ? form.folija?.kasiranje
            : form.type === "kesa" ? form.kesa?.kasiranje
                : form.type === "spulna" ? form.spulna?.kasiranje : null) || {};
        const imaKasiranje = L.length > 1 || Number(kas.brojKasiranja) > 0;
        const lakNaSpoj = brLak >= 2 && imaKasiranje;
        const lakPre = (imaLak && !lakNaSpoj) ? ["lakiranje"] : [];
        const lakPosle = lakNaSpoj ? ["lakiranje"] : [];

        if (form.type === "spulna") {
            // Tok špulne: materijal → KAŠIRANJE (na širokom materijalu) → FORMATIRANJE
            // (960/1000 → idealna, npr. 360) → REZANJE NA ŠPULNI. Formatiranje ide tek
            // kad je materijal širi od idealne (inače se špulna reže direktno).
            const sir = Number(String(form.spulna?.sirinaMaterijala ?? "").replace(",", ".")) || 0;
            const ideal = Number(String(form.idealnaSirinaMaterijala ?? "").replace(",", ".")) || 0;
            const trebaFormat = sir > 0 && ideal > 0 && sir > ideal + 1;
            return ["materijal", ...(imaKasiranje ? ["kasiranje"] : []), ...(trebaFormat ? ["formatiranje"] : []), "spulna"];
        }
        if (form.type === "kesa") {
            // Pre-korak na rezaču: kad je uključeno formiranje i/ili perforacija pre kese,
            // ubacujemo operaciju „perforacija_rezanje" (rezač) PRE operacije „kesa".
            const k = form.kesa || {};
            const preRezac = !!(k.formiranjePreKese || k.perforacijaPreKese);
            return ["materijal",
                ...(imaStampu ? ["stampa"] : []),
                ...lakPre,
                ...(imaKasiranje ? ["kasiranje"] : []),
                ...lakPosle,
                ...(preRezac ? ["perforacija_rezanje"] : []),
                "kesa"];
        }
        if (form.type === "tabak") {
            // Tok tabaka: materijal → (štampa) → (kaширanje ako 2+ sloja) → rezanje na tabake + dorada.
            const t = form.tabak || {};
            const Lt = t.layers || [];
            const stT = t.stampa || {};
            const imaStampuT = !!stT.stampaSe || Number(stT.brojBoja) > 0 || (Array.isArray(stT.boje) && stT.boje.length > 0) || Lt.some(l => l && (l.stampa || l.st || l["Š"]));
            const imaKasT = Lt.length > 1 || Number((t.kasiranje || {}).brojKasiranja) > 0;
            const brLakT = Lt.filter(l => l && l.lak).length;
            const lakPreT = (brLakT > 0 && !(brLakT >= 2 && imaKasT)) ? ["lakiranje"] : [];
            const lakPosleT = (brLakT >= 2 && imaKasT) ? ["lakiranje"] : [];
            return ["materijal", ...(imaStampuT ? ["stampa"] : []), ...lakPreT, ...(imaKasT ? ["kasiranje"] : []), ...lakPosleT, "rezanje_tabaka"];
        }
        if (form.type === "polucrevo") {
            // Tok: materijal → (štampa) → (kaширanje) → REZANJE (perforacija_rezanje = rezač + perforacija
            // + oznaka var/otvor) → PRAVLJENJE CREVA (presavijanje + var + falta).
            const p = form.polucrevo || {};
            const Lp = p.layers || [];
            const stP = p.stampa || {};
            const imaStampuP = !!stP.stampaSe || Number(stP.brojBoja) > 0 || (Array.isArray(stP.boje) && stP.boje.length > 0) || Lp.some(l => l && (l.stampa || l.st || l["Š"]));
            const imaKasP = Lp.length > 1 || Number((p.kasiranje || {}).brojKasiranja) > 0;
            const brLakP = Lp.filter(l => l && l.lak).length;
            const lakPreP = (brLakP > 0 && !(brLakP >= 2 && imaKasP)) ? ["lakiranje"] : [];
            const lakPosleP = (brLakP >= 2 && imaKasP) ? ["lakiranje"] : [];
            return ["materijal", ...(imaStampuP ? ["stampa"] : []), ...lakPreP, ...(imaKasP ? ["kasiranje"] : []), ...lakPosleP, "perforacija_rezanje", "pravljenje_creva"];
        }
        return ["materijal",
            ...(imaStampu ? ["stampa"] : []),
            ...lakPre,
            ...(imaKasiranje ? ["kasiranje"] : []),
            ...lakPosle,
            "perforacija_rezanje"];
    }

    // Sledeći broj naloga: MP-<godina>-<4 cifre>. Uzima najveći postojeći za tekuću godinu.
    async function sledeciBrojNaloga() {
        const god = new Date().getFullYear();
        const pref = "MP-" + god + "-";
        const { data, error } = await supabase
            .from("radni_nalozi")
            .select("broj_naloga")
            .like("broj_naloga", pref + "%")
            .order("broj_naloga", { ascending: false })
            .limit(1);
        // Bez ovoga: pad upita → n = 0 → nov nalog dobije MP-<god>-0001,
        // tj. broj koji vec postoji, pa se rezervacije dva naloga pomesaju.
        if (error) throw new Error("Ne mogu da odredim sledeci broj naloga: " + error.message);
        const zadnji = data && data[0] && data[0].broj_naloga;
        const n = zadnji ? (parseInt(String(zadnji).split("-").pop(), 10) || 0) : 0;
        return pref + String(n + 1).padStart(4, "0");
    }

    // Učitavanje stanja magacina (rolne) — deli se između kreiranja naloga i dopune materijala.
    async function ucitajMagacinRolne() {
        const MAG_KOLONE = [
            "id", "br_rolne", "qr_code", "vrsta", "pod_vrsta", "oznaka_materijala",
            "dobavljac", "deb", "sirina", "metraza", "metraza_ost", "rezervisano",
            "kg_neto", "lot", "palet", "lokacija", "status", "dodeljeno_nalogu", "napomena",
            "datum_proizvodnje", "datum_prijema", "datum", "created_at",
        ].join(", ");
        const PAGE = 1000;
        let rolne = [];
        for (let od = 0; ; od += PAGE) {
            const { data, error } = await supabase.from("magacin")
                .select(MAG_KOLONE)
                .in("status", ["Na stanju", "Rezervisano", "Delimično rezervisano", "Formatirana"])
                .order("sirina")
                .range(od, od + PAGE - 1);
            if (error) throw error;
            if (!data || data.length === 0) break;
            rolne.push(...data);
            if (data.length < PAGE) break;
            if (od > 100000) break;
        }
        return rolne;
    }

    // ── DOPUNA MATERIJALA ─────────────────────────────────────────────────
    // Otvara se iz Pregleda naloga za DELIMIČAN nalog. Program auto-dodeli rolne
    // za slojeve koji su čekali, administracija potvrdi → rolne idu magacioneru,
    // a operacije „ceka_materijal" se otključavaju.
    async function otvoriDopunu(nalog) {
        if (!nalog || !nalog.id) return;
        setDopunaMode(true); setNalogModal(true); setNalogSaved(false); setNalogSaving(false);
        setNalogLoading(true); setNalogIzbor({}); setRucniUnos({}); setNalogFormat({}); setDopunaInfo(null);
        try {
            const { data: rn, error } = await supabase.from("radni_nalozi")
                .select("id, broj_naloga, kupac, naziv, tip_proizvoda, parametri").eq("id", nalog.id).single();
            if (error) throw error;
            const p = (rn && rn.parametri) || {};
            const tpl = p.template || {};
            setForm({ ...clone(defaultForm), ...tpl });
            setNalogBroj(rn.broj_naloga || nalog.broj || "");
            setMasterId(rn.id);
            // ── FORMATI nalog (rezanje+perforacija iz matične): dopuna ide preko formati-modala ──
            if (p.formati_rezim) {
                setNalogModal(false); setDopunaMode(false); setNalogLoading(false);
                setFormatiDopuna({ nalogId: rn.id, broj: rn.broj_naloga || nalog.broj || "" });
                setFormatiModal(true); setFormatiSaved(false); setFormatiSaving(false); setFormatiLoading(true); setFormatiPlan(null); setFormatiBroj("");
                try {
                    // potrebe (formati) iz sačuvanih parametara (pri kreiranju bez materijala), fallback na template
                    let potrebe = Array.isArray(p.formati_potrebe) ? p.formati_potrebe : [];
                    if (!potrebe.length) {
                        const fmts = (tpl.folija?.formati || []).filter(f => nnum(f.sirina) > 0 && nnum(f.duzina) > 0 && nnum(f.rolni) > 0);
                        const l0 = (tpl.folija?.layers || [])[0] || {};
                        const mat0 = { vrsta: l0.material || l0.materijal || l0.vrsta || l0.tip || "", pod_vrsta: l0.pod_vrsta || l0.podvrsta || "", oznaka: l0.oznaka_materijala || l0.oznaka || "", proizvodjac: l0.proizvodjac || "", debljina: l0.debljina || l0.deb || "" };
                        potrebe = fmts.map((f, i) => ({ id: "F" + (i + 1), materijal: mat0, sirina_mm: nnum(f.sirina), duzina_m: nnum(f.duzina), rolni_kom: Math.max(1, Math.round(nnum(f.rolni))), napomena: f.napomena || "", perforacija: f.perforacija || null, palete: f.palete || "", kolNaPaleti: f.kolNaPaleti || "", odrediste: "nalog" }));
                    }
                    const rolne = await ucitajMagacinRolne();
                    const rez = predloziFormatiranje(potrebe, rolne, { kerf_mm: 0, bocniOstatakNaStanje: true });
                    const perfById = {}; potrebe.forEach(pp => { perfById[pp.id] = { perforacija: pp.perforacija, napomena: pp.napomena, sirina_mm: pp.sirina_mm, palete: pp.palete || "", kolNaPaleti: pp.kolNaPaleti || "" }; });
                    setFormatiPlan({ ...rez, perfById, potrebe });
                } catch (e) {
                    msg && msg("Greška pri dopuni formata: " + (e?.message || e), "err");
                }
                setFormatiLoading(false);
                return;
            }
            const layers = (tpl.type === "folija" ? tpl.folija?.layers : tpl.type === "kesa" ? tpl.kesa?.layers : tpl.spulna?.layers) || [];
            const nedSloj = new Set((p.nedodeljeni_slojevi || []).map(s => Number(s.sloj)));
            const targetIdx = layers.map((_, i) => i).filter(i => nedSloj.has(i + 1));
            const coveredIdx = layers.map((_, i) => i).filter(i => !nedSloj.has(i + 1));
            if (!targetIdx.length) { msg && msg("Ovaj nalog nema slojeva koji čekaju materijal.", "err"); setNalogModal(false); setDopunaMode(false); setNalogLoading(false); return; }
            const rolne = await ucitajMagacinRolne();
            setNalogRolne(rolne);
            const ideal = Number(tpl.idealnaSirinaMaterijala) || 0;
            const potrebnoM = orderMetraze(tpl).kolPlus;
            // Metri koje OVAJ nalog već drži po rolni (dodeljeni slojevi) — da dopuna ne prekorači
            // slobodne metre i da FIFO deljenje rolne radi i preko dopune.
            const usedMap = {};
            try {
                const { data: st0 } = await supabase.from("materijal_stavke")
                    .select("rolna_id, alocirano_m, izdato_m").eq("nalog_ref", rn.broj_naloga || "").in("status", ["rezervisano", "izdato"]).limit(200);
                (st0 || []).forEach(s => { if (s.rolna_id != null) usedMap[s.rolna_id] = (Number(usedMap[s.rolna_id]) || 0) + (Number(s.alocirano_m) || 0); });
            } catch (e) { }
            const autoIzbor = {};
            targetIdx.forEach(i => { autoIzbor[i] = alocirajRolne(rolne, layers[i], { ideal, potrebnoM, usedMap }); });
            setNalogIzbor(autoIzbor);
            setDopunaInfo({ nalogId: rn.id, broj: rn.broj_naloga || "", coveredIdx, targetIdx });
        } catch (e) {
            msg && msg("Greška pri otvaranju dopune: " + (e.message || e), "err");
            setNalogModal(false); setDopunaMode(false);
        }
        setNalogLoading(false);
    }

    useEffect(() => {
        if (dopunaNalog && dopunaNalog.id) {
            otvoriDopunu(dopunaNalog);
            onDopunaDone && onDopunaDone();   // potroši prop da se ne okida ponovo
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [dopunaNalog && dopunaNalog.id]);

    async function potvrdiDopunaMaterijal() {
        if (!dopunaInfo) return;
        const { nalogId, broj, targetIdx } = dopunaInfo;
        const layers = (form.type === "folija" ? form.folija?.layers : form.type === "kesa" ? form.kesa?.layers : form.type === "tabak" ? form.tabak?.layers : form.type === "polucrevo" ? form.polucrevo?.layers : form.spulna?.layers) || [];
        const { kolPlus } = orderMetraze(form);
        const idealnaSir0 = (Number(form.formatnaSirina) || 0) || (Number(form.idealnaSirinaMaterijala) || 0);
        const multZa = (r) => formatMultiplier(r.sirina, idealnaSir0);
        const eff = (izb) => (izb || []).reduce((s, r) => s + slobodnoM(r) * multZa(r), 0);
        const izbZa = (i) => Array.isArray(nalogIzbor[i]) ? nalogIzbor[i] : (nalogIzbor[i] ? [nalogIzbor[i]] : []);

        const nowCovered = [], stillMissing = [], nedovoljno = [];
        targetIdx.forEach(i => {
            if (rucniUnos[i]) { nowCovered.push(i); return; }
            const izb = izbZa(i);
            if (!izb.length) { stillMissing.push(i); return; }
            if (kolPlus && eff(izb) < kolPlus - 1) { nedovoljno.push(i); stillMissing.push(i); return; }
            nowCovered.push(i);
        });
        if (nedovoljno.length) { msg && msg("Sloj " + nedovoljno.map(i => i + 1).join(", ") + " nema dovoljno materijala — dodaj još rolni ili ukloni izbor.", "err"); return; }
        if (!nowCovered.length) { msg && msg("Nijedan sloj nije pokriven — dodeli materijal bar jednom sloju.", "err"); return; }

        setNalogSaving(true);
        try {
            const izborData = [];
            const usedPerRoll = {};  // deljenje rolne između dopunjenih slojeva (sloj X deo + sloj Y ostatak)
            nowCovered.forEach(i => {
                const l = layers[i];
                const baza = { sloj: i + 1, materijal: l.material || l.materijal || l.tip || "", pod_vrsta: l.pod_vrsta || l.podvrsta || l.pod_vrsta_materijala || "", oznaka: l.oznaka_materijala || l.oznaka || l.komercijalnaOznaka || "", proizvodjac: l.proizvodjac || "", debljina: l.debljina || l.deb || "", rucni: rucniUnos[i] || false };
                const izabrane = izbZa(i);
                if (!izabrane.length) { izborData.push({ ...baza, br_rolne: null, rolna_id: null }); return; }
                let preostalo = kolPlus;
                izabrane.forEach((r, k) => {
                    const ukupno = Number(r.metraza_ost ?? r.metraza) || 0;
                    const rezPre = Number(r.rezervisano) || 0;
                    const vecUzeto = Number(usedPerRoll[r.id]) || 0;
                    const slob = Math.max(0, ukupno - rezPre - vecUzeto);
                    const mult = multZa(r);
                    const trebaRollM = kolPlus ? Math.ceil(Math.max(0, preostalo) / mult) : 0;
                    const alocirano = kolPlus ? Math.round(Math.min(slob, trebaRollM)) : slob;
                    preostalo = Math.max(0, preostalo - alocirano * mult);
                    if (r.id != null && alocirano > 0) usedPerRoll[r.id] = vecUzeto + alocirano;
                    const kgPoM = ukupno > 0 ? (Number(r.kg_neto || r.kg) || 0) / ukupno : 0;
                    izborData.push({ ...baza, redni_rolne: k + 1, br_rolne: r.br_rolne || null, rolna_id: r.id || null, sirina: Number(r.sirina) || Number(r.sir) || Number(r.width) || null, snap_sirina: Number(r.sirina) || Number(r.sir) || Number(r.width) || null, metraza: ukupno, slobodno_m: slob, rez_pre: rezPre, alocirano_m: alocirano, format_trake: mult, format_ciljna: idealnaSir0, lokacija: r.lokacija || r.palet || null, palet: r.palet || null, lot: r.lot || null, snap_vrsta: r.vrsta || r.tip || baza.materijal || "", snap_pod_vrsta: rolnaPodVrsta(r) || "", snap_oznaka: rolnaOznaka(r) || baza.oznaka || "", snap_debljina: Number(r.deb) || Number(r.debljina) || Number(r.snap_debljina) || null, snap_dobavljac: r.dobavljac || "", kg_po_m: kgPoM });
                });
            });

            const proizvodNaziv = form.naziv || form.sifra || "";
            const oznaka = broj + (proizvodNaziv ? " · " + proizvodNaziv : "");
            // Sumiraj po rolni (rolna deljena između slojeva → zbir rezervisanih metara).
            const rezMapa = {};
            izborData.forEach(it => {
                if (!it.rolna_id || it.rucni || !(Number(it.alocirano_m) > 0)) return;
                const m = rezMapa[it.rolna_id] || (rezMapa[it.rolna_id] = { rolna_id: it.rolna_id, rez_pre: Number(it.rez_pre) || 0, metraza: Number(it.metraza) || 0, sumAloc: 0 });
                m.sumAloc += Number(it.alocirano_m) || 0;
            });
            const zaRezervaciju = Object.values(rezMapa);
            if (zaRezervaciju.length) {
                const ids = zaRezervaciju.map(it => it.rolna_id);
                const { data: curRows, error: cErr } = await supabase.from("magacin").select("id, dodeljeno_nalogu").in("id", ids);
                if (cErr) throw new Error("magacin (čitanje): " + cErr.message);
                const prethodnoMap = {}; (curRows || []).forEach(r => { prethodnoMap[r.id] = String(r.dodeljeno_nalogu || "").trim(); });
                await Promise.all(zaRezervaciju.map(item => {
                    const noviRez = Math.round((Number(item.rez_pre) || 0) + (Number(item.sumAloc) || 0));
                    const ukupno = Number(item.metraza) || 0;
                    const punoRez = ukupno > 0 && noviRez >= ukupno - 1;
                    const prethodno = prethodnoMap[item.rolna_id] || "";
                    let dod = oznaka;
                    if (prethodno && !prethodno.includes(broj)) dod = prethodno + ", " + oznaka;
                    else if (prethodno) dod = prethodno;
                    return supabase.from("magacin").update({ status: punoRez ? "Rezervisano" : "Na stanju", dodeljeno_nalogu: dod, rezervisano: noviRez || null }).eq("id", item.rolna_id);
                }));
            }

            // Pronađi postojeći materijali_nalozi (po glavni_nalog_id)
            let materijaliNalogId = null, mpStari = {};
            try {
                const { data: mn } = await supabase.from("materijali_nalozi").select("id, parametri")
                    .filter("parametri->>glavni_nalog_id", "eq", String(nalogId)).limit(1);
                if (mn && mn[0]) { materijaliNalogId = mn[0].id; mpStari = mn[0].parametri || {}; }
            } catch (e) { }

            const stavke = izborData.filter(it => it.rolna_id && Number(it.alocirano_m) > 0 && !it.rucni).map(it => ({
                nalog_ref: broj, materijali_nalog_id: materijaliNalogId, rolna_id: it.rolna_id, br_rolne: it.br_rolne, sloj: it.sloj,
                vrsta: it.snap_vrsta || null, pod_vrsta: it.snap_pod_vrsta || null, oznaka: it.snap_oznaka || null, debljina: it.snap_debljina, dobavljac: it.snap_dobavljac || null,
                sirina: Number(it.sirina) || null, idealna_sirina: idealnaSir0 || null, alocirano_m: Number(it.alocirano_m) || 0, kg_po_m: Number(it.kg_po_m) || 0,
                kg_alocirano: Math.round(((Number(it.kg_po_m) || 0) * (Number(it.alocirano_m) || 0)) * 100) / 100, status: "rezervisano",
            }));
            if (stavke.length) { const { error } = await supabase.from("materijal_stavke").insert(stavke); if (error) throw new Error("materijal_stavke: " + error.message); }

            const noviNedodeljeni = stillMissing.map(i => ({ sloj: i + 1, materijal: layers[i].material || layers[i].materijal || layers[i].tip || "", oznaka: layers[i].oznaka_materijala || layers[i].oznaka || "", debljina: layers[i].debljina || layers[i].deb || "" }));
            const josDelimican = noviNedodeljeni.length > 0;

            // Master parametri (merge)
            try {
                const { data: rn0 } = await supabase.from("radni_nalozi").select("parametri").eq("id", nalogId).single();
                const p0 = (rn0 && rn0.parametri) || {};
                await supabase.from("radni_nalozi").update({ parametri: { ...p0, delimican_materijal: josDelimican, nedodeljeni_slojevi: noviNedodeljeni } }).eq("id", nalogId);
            } catch (e) { }

            // materijali_nalozi parametri (merge izabrane_rolne za dopunjene slojeve)
            if (materijaliNalogId) {
                try {
                    const dopunjeniSlojevi = new Set(izborData.map(x => x.sloj));
                    const staro = (mpStari.izabrane_rolne || []).filter(x => !dopunjeniSlojevi.has(x.sloj));
                    const merged = [...staro, ...izborData];
                    await supabase.from("materijali_nalozi").update({ parametri: { ...mpStari, izabrane_rolne: merged, rezervisane_rolne: merged, delimican_materijal: josDelimican, nedodeljeni_slojevi: noviNedodeljeni } }).eq("id", materijaliNalogId);
                } catch (e) { }
            }

            // Flip operacija: materijal → ceka_magacin (novi materijal za spremanje);
            // ako više nema nedodeljenih → otključaj sve „ceka_materijal" → „ceka".
            await supabase.from("operativni_nalozi").update({ status: "ceka_magacin" }).eq("glavni_nalog_id", nalogId).eq("tip_naloga", "materijal");
            if (!josDelimican) {
                const { error: fErr } = await supabase.from("operativni_nalozi").update({ status: "ceka" }).eq("glavni_nalog_id", nalogId).eq("status", "ceka_materijal");
                if (fErr) throw new Error("operativni_nalozi (otključavanje): " + fErr.message);
            }

            if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("maropack:nalozi-changed", { detail: { broj, masterId: nalogId } }));
            setNalogSaved(true);
            msg && msg(josDelimican
                ? "✅ Materijal dopunjen i poslat magacioneru. Sloj " + noviNedodeljeni.map(s => s.sloj).join(", ") + " još čeka."
                : "✅ Materijal dopunjen — nalog kompletan, operacije otključane i poslate magacioneru!");
        } catch (e) {
            msg && msg("Greška pri dopuni: " + (e.message || e), "err");
        }
        setNalogSaving(false);
    }

    // ── FORMATI: materijal matične iz prvog sloja folije ──────────────────
    function formatiMaterijal() {
        const l = (form.folija?.layers || [])[0] || {};
        return {
            vrsta: l.material || l.materijal || l.vrsta || l.tip || "",
            pod_vrsta: l.pod_vrsta || l.podvrsta || "",
            oznaka: l.oznaka_materijala || l.oznaka || l.komercijalnaOznaka || "",
            proizvodjac: l.proizvodjac || "",
            debljina: l.debljina || l.deb || "",
        };
    }
    // Sklopi `potrebe` za predloziFormatiranje iz form.folija.formati
    function formatiPotrebe() {
        const mat = formatiMaterijal();
        const fmt = (form.folija?.formati || []).filter(f => nnum(f.sirina) > 0 && nnum(f.duzina) > 0 && nnum(f.rolni) > 0);
        return fmt.map((f, i) => ({
            id: "F" + (i + 1),
            materijal: mat,
            sirina_mm: nnum(f.sirina),
            duzina_m: nnum(f.duzina),
            rolni_kom: Math.max(1, Math.round(nnum(f.rolni))),
            napomena: f.napomena || "",
            perforacija: f.perforacija || null,   // nosi se do naloga (po formatu)
            palete: f.palete || "",               // palete (ručno) — ide na nalog za rezanje
            kolNaPaleti: f.kolNaPaleti || "",      // količina na paleti (ručno) — ide na nalog
            odrediste: "nalog",                   // format = proizvod naloga (ne bočni ostatak)
        }));
    }

    // Kandidat matične rolne za formatiranje: po materijalu (vrsta + debljina [+ oznaka]),
    // slobodne i dovoljno široke za najuži format, poređane po FIFO (najstarije prvo).
    function formatiKandidati() {
        const m = formatiMaterijal();
        const UP = (s) => String(s || "").trim().toUpperCase();
        const vrsta = UP(m.vrsta), deb = nnum(m.debljina), ozn = UP(m.oznaka);
        const minFormat = Math.min(...((form.folija?.formati || []).map(f => nnum(f.sirina)).filter(x => x > 0)), 1e9);
        const slob = (r) => nnum(r.metraza_ost ?? r.metraza) - nnum(r.rezervisano);
        return (formatiSveRolne || []).filter((r) => {
            if (vrsta && !(UP(r.vrsta).startsWith(vrsta.split(" ")[0]) || UP(r.vrsta).includes(vrsta))) return false;
            if (deb && nnum(r.deb) && Math.abs(nnum(r.deb) - deb) > 3) return false;   // ista tolerancija kao engine
            if (ozn && UP(r.oznaka_materijala) && !UP(r.oznaka_materijala).includes(ozn)) return false;
            if (slob(r) <= 0) return false;
            if (minFormat < 1e9 && nnum(r.sirina) < minFormat) return false;
            return true;
        }).sort((a, b) => rolnaDatum(a) - rolnaDatum(b));   // FIFO po ISTOM datumu koji se prikazuje (datum_proizvodnje), kao i ostatak app-a
    }
    const _perfById = () => { const potrebe = (formatiPlan && formatiPlan.potrebe) || formatiPotrebe(); const o = {}; potrebe.forEach(p => { o[p.id] = { perforacija: p.perforacija, napomena: p.napomena, sirina_mm: p.sirina_mm, palete: p.palete || "", kolNaPaleti: p.kolNaPaleti || "" }; }); return { potrebe, perfById: o }; };
    // Preračunaj plan rezanja za IZABRANE rolne (br_rolne[]).
    function preracunajFormati(izbor) {
        try {
            const { potrebe, perfById } = _perfById();
            const set = new Set((izbor || []).map(String));
            const izabrane = (formatiSveRolne || []).filter(r => set.has(String(r.br_rolne)));
            const rez = predloziFormatiranje(potrebe, izabrane, { kerf_mm: 0, bocniOstatakNaStanje: true });
            setFormatiPlan({ ...rez, perfById, potrebe });
        } catch (e) { msg && msg("Preračun formatiranja nije uspeo: " + (e?.message || e), "err"); }
    }
    function dodajFormatiRolnu(br) {
        if (!br) return;
        const niz = Array.from(new Set([...formatiIzbor, String(br)]));
        setFormatiIzbor(niz); preracunajFormati(niz);
    }
    function izbaciFormatiRolnu(br) {
        const niz = formatiIzbor.filter(x => x !== String(br));
        setFormatiIzbor(niz); preracunajFormati(niz);
    }
    // „Auto (FIFO)" — engine sam izabere rolne; selekciju popunimo onim što je upotrebljeno.
    function autoFormatiRolne() {
        try {
            const { potrebe, perfById } = _perfById();
            // Isti skup kao početni auto (sve rolne) — engine sam matchuje po materijalu i FIFO.
            const rez = predloziFormatiranje(potrebe, (formatiSveRolne && formatiSveRolne.length ? formatiSveRolne : formatiKandidati()), { kerf_mm: 0, bocniOstatakNaStanje: true });
            const izbor = Array.from(new Set((rez.nalozi || []).map(n => String(n.br_rolne || n.maticna_id)).filter(Boolean)));
            setFormatiIzbor(izbor);
            setFormatiPlan({ ...rez, perfById, potrebe });
        } catch (e) { msg && msg("Auto izbor nije uspeo: " + (e?.message || e), "err"); }
    }

    async function generisiNalogFormati() {
        const mat = formatiMaterijal();
        // Oznaka je opciona (dodela materijala je koristi samo kad je uneta).
        if (!mat.vrsta || !(mat.debljina)) {
            const fale = []; if (!mat.vrsta) fale.push("vrstu"); if (!mat.debljina) fale.push("debljinu");
            msg && msg("Za formate: u sekciji Materijali (prvi red) izaberi " + fale.join(" i ") + " matične rolne.", "err"); return;
        }
        const potrebe = formatiPotrebe();
        if (!potrebe.length) { msg && msg("Dodaj bar jedan format (širina, dužina, broj rolni).", "err"); return; }
        setFormatiModal(true); setFormatiSaved(false); setFormatiSaving(false); setFormatiLoading(true); setFormatiPlan(null); setFormatiBroj(""); setFormatiIzbor([]);
        try {
            const rolne = await ucitajMagacinRolne();
            setFormatiSveRolne(rolne);
            const rez = predloziFormatiranje(potrebe, rolne, { kerf_mm: 0, bocniOstatakNaStanje: true });
            // Početna selekcija = rolne koje je auto upotrebio (korisnik ih dalje menja ručno).
            setFormatiIzbor(Array.from(new Set((rez.nalozi || []).map(n => String(n.br_rolne || n.maticna_id)).filter(Boolean))));
            // zakači perforaciju i napomenu po potreba_id (za prikaz na nalogu)
            const perfById = {}; potrebe.forEach(p => { perfById[p.id] = { perforacija: p.perforacija, napomena: p.napomena, sirina_mm: p.sirina_mm, palete: p.palete || "", kolNaPaleti: p.kolNaPaleti || "" }; });
            setFormatiPlan({ ...rez, perfById, potrebe });
        } catch (e) {
            msg && msg("Greška pri predlogu formatiranja: " + (e?.message || e), "err");
            setFormatiModal(false);
        }
        setFormatiLoading(false);
    }

    // Rezervacija matičnih rolni za formati-nalog (utrošak_m po matičnoj) + ledger stavke.
    async function rezervisiMaticneFormati(nalozi, broj, proizvod) {
        const oznaka = broj + (proizvod ? " · " + proizvod : "");
        await Promise.all((nalozi || []).map(async (n) => {
            try {
                const { data: cur } = await supabase.from("magacin").select("metraza, metraza_ost, rezervisano, dodeljeno_nalogu").eq("id", n.maticna_id).single();
                const ukupno = Number((cur && (cur.metraza_ost != null ? cur.metraza_ost : cur.metraza)) || 0);
                const noviRez = Math.min(ukupno, (Number(cur && cur.rezervisano) || 0) + (Number(n.utrosak_m) || 0));
                const punoRez = ukupno > 0 && noviRez >= ukupno - 1;
                const prethodno = String((cur && cur.dodeljeno_nalogu) || "").trim();
                let dod = oznaka;
                if (prethodno && prethodno.indexOf(broj) === -1) dod = prethodno + ", " + oznaka;
                else if (prethodno) dod = prethodno;
                await supabase.from("magacin").update({ status: punoRez ? "Rezervisano" : "Na stanju", dodeljeno_nalogu: dod, rezervisano: noviRez || null }).eq("id", n.maticna_id);
            } catch (e) { }
        }));
        try {
            const stavke = (nalozi || []).map(n => ({
                nalog_ref: broj, materijali_nalog_id: null, rolna_id: n.maticna_id, br_rolne: n.br_rolne, sloj: 1,
                sirina: Number(n.sirina_mm) || null, alocirano_m: Number(n.utrosak_m) || 0, status: "rezervisano",
            }));
            if (stavke.length) await supabase.from("materijal_stavke").insert(stavke);
        } catch (e) { }
    }

    async function potvrdiNalogFormati(opts = {}) {
        const bezMat = !!opts.bezMaterijala;
        const imaPlan = !!(formatiPlan && formatiPlan.nalozi && formatiPlan.nalozi.length);
        const potrebe = (formatiPlan && formatiPlan.potrebe) || formatiPotrebe();
        const mat = formatiMaterijal();
        // perfById (perforacija po formatu) — iz plana, ili sklopljeno iz potreba (radi i bez materijala)
        const perfByIdSafe = (formatiPlan && formatiPlan.perfById) || (function () {
            const m = {}; (potrebe || []).forEach((p) => { m[p.id] = { perforacija: p.perforacija, napomena: p.napomena, sirina_mm: p.sirina_mm, palete: p.palete || "", kolNaPaleti: p.kolNaPaleti || "" }; }); return m;
        })();
        const planZaOp = imaPlan ? {
            matice: formatiPlan.nalozi, perfById: perfByIdSafe, formati: potrebe,
            na_stanje: formatiPlan.na_stanje, fali: formatiPlan.fali, zbirno: formatiPlan.zbirno,
        } : null;
        // Plan za nalog BEZ materijala (čeka dopunu): bez matičnih rolni, ALI sa formatima i
        // perforacijom (znaju se iz templejta) — da nalog odmah izgleda kao „REZANJE + PERFORACIJA".
        const planBezMat = {
            matice: (formatiPlan && formatiPlan.nalozi) || [], perfById: perfByIdSafe, formati: potrebe,
            na_stanje: (formatiPlan && formatiPlan.na_stanje) || [], fali: (formatiPlan && formatiPlan.fali) || [],
            zbirno: (formatiPlan && formatiPlan.zbirno) || {}, ceka_materijal: true,
        };

        // ───────── DOPUNA: nalog već postoji i čeka materijal → dodeli matičnu, otključaj rezanje ─────────
        if (formatiDopuna && formatiDopuna.nalogId) {
            if (!imaPlan) { msg && msg("Još nema matične rolne na stanju za dopunu — sačekaj da magacioner unese materijal.", "err"); return; }
            setFormatiSaving(true);
            try {
                const nalogId = formatiDopuna.nalogId, broj = formatiDopuna.broj, proizvod = form.naziv || form.sifra || "";
                // master: skini „čeka materijal", upiši plan
                try {
                    const { data: rn0 } = await supabase.from("radni_nalozi").select("parametri").eq("id", nalogId).single();
                    const p0 = (rn0 && rn0.parametri) || {};
                    await supabase.from("radni_nalozi").update({ status: "ceka_magacin", parametri: { ...p0, delimican_materijal: false, nedodeljeni_slojevi: [], formati_ceka_materijal: false, plan_formatiranja: { nalozi: formatiPlan.nalozi, na_stanje: formatiPlan.na_stanje, fali: formatiPlan.fali, zbirno: formatiPlan.zbirno, perfById: formatiPlan.perfById } } }).eq("id", nalogId);
                } catch (e) { }
                // operacije: materijal → ceka_magacin (spremi matične), perforacija_rezanje → ceka (otključano), upiši plan
                try {
                    const { data: ops0 } = await supabase.from("operativni_nalozi").select("id, tip_naloga, parametri").eq("glavni_nalog_id", nalogId);
                    await Promise.all((ops0 || []).map(async (o) => {
                        const po = (o && o.parametri) || {};
                        const noviStatus = o.tip_naloga === "materijal" ? "ceka_magacin" : (o.tip_naloga === "perforacija_rezanje" ? "ceka" : po.__keep);
                        const upd = { parametri: { ...po, plan_formatiranja: planZaOp } };
                        if (noviStatus) upd.status = noviStatus;
                        await supabase.from("operativni_nalozi").update(upd).eq("id", o.id);
                    }));
                } catch (e) { }
                await rezervisiMaticneFormati(formatiPlan.nalozi, broj, proizvod);
                setFormatiBroj(broj); setFormatiSaved(true); setFormatiDopuna(null);
                if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("maropack:nalozi-changed", { detail: { broj, masterId: nalogId } }));
                msg && msg("✅ " + broj + " — materijal dopunjen, rezanje+perforacija otključani. Matične rolne rezervisane magacioneru.");
            } catch (e) {
                msg && msg("Greška pri dopuni: " + (e?.message || e), "err");
            }
            setFormatiSaving(false);
            return;
        }

        // ───────── NOVO: sa materijalom (imaPlan) ili BEZ materijala (čeka dopunu) ─────────
        if (!bezMat && !imaPlan) {
            msg && msg("Nema matičnih rolni na stanju. Koristi „⏳ Pošalji bez materijala“ pa dopuni kad rolna stigne.", "err"); return;
        }
        const delimican = bezMat || !imaPlan;   // bez dovoljno materijala → čeka dopunu
        const planCreate = delimican ? planBezMat : planZaOp;   // bez materijala → plan sa formatima+perforacijom (bez matičnih)
        setFormatiSaving(true);
        try {
            const broj = await sledeciBrojNaloga();
            const proizvod = form.naziv || form.sifra || "";
            const zajednicko = { broj_naloga: broj, tip_proizvoda: "folija", kupac: form.kupac || "", naziv: proizvod, proizvod };

            const { data: master, error: mErr } = await supabase.from("radni_nalozi").insert([{
                ...zajednicko,
                status: delimican ? "ceka_materijal" : "ceka_magacin",
                parametri: {
                    sifra: form.sifra || "", pis_broj: form.pisBroj || "", broj_porudzbine: form.brojPorudzbine || "",
                    datum_isporuke: form.datumIsporuke || "", nedelja_isporuke: form.nedeljaIsporuke || "", template: form, formati_rezim: true,
                    kreirao_ime: kreiraoIme || "", datum: new Date().toLocaleDateString("sr-RS"),
                    // za dopunu kasnije: sačuvaj formate (potrebe) i stanje „čeka materijal"
                    formati_potrebe: potrebe,
                    formati_ceka_materijal: delimican,
                    delimican_materijal: delimican,
                    nedodeljeni_slojevi: delimican ? [{ sloj: 1, materijal: mat.vrsta || "", oznaka: mat.oznaka || "", debljina: mat.debljina || "" }] : [],
                    plan_formatiranja: planCreate,
                },
                rezultati: { zbirno: (formatiPlan && formatiPlan.zbirno) || null },
            }]).select("id").single();
            if (mErr) throw new Error("radni_nalozi: " + mErr.message);
            const mId = master.id;

            // Štampa (opciono): neki formati-proizvodi SE štampaju → ide nalog za štampu
            // ODMAH posle materijala, pre perforacije/rezanja (kao kod folije).
            const imaStampuF = !!(form.folija && form.folija.formatiStampa);
            const ops = [
                { ...zajednicko, broj_naloga: broj + "-MATERIJAL", glavni_nalog_id: mId, tip_naloga: "materijal", status: delimican ? "ceka_materijal" : "ceka_magacin", redosled: 1, parametri: { sifra: form.sifra || "", template: form, formati_rezim: true, plan_formatiranja: planCreate } },
                ...(imaStampuF ? [{ ...zajednicko, broj_naloga: broj + "-STAMPA", glavni_nalog_id: mId, tip_naloga: "stampa", status: delimican ? "ceka_materijal" : "ceka", redosled: 2, parametri: { sifra: form.sifra || "", template: form, formati_rezim: true, plan_formatiranja: planCreate } }] : []),
                { ...zajednicko, broj_naloga: broj + "-PERFORACIJA_REZANJE", glavni_nalog_id: mId, tip_naloga: "perforacija_rezanje", status: delimican ? "ceka_materijal" : "ceka", redosled: imaStampuF ? 3 : 2, parametri: { sifra: form.sifra || "", template: form, formati_rezim: true, plan_formatiranja: planCreate } },
            ];
            const { error: oErr } = await supabase.from("operativni_nalozi").insert(ops);
            if (oErr) throw new Error("operativni_nalozi: " + oErr.message);

            if (!delimican) await rezervisiMaticneFormati(formatiPlan.nalozi, broj, proizvod);

            setFormatiBroj(broj);
            setFormatiSaved(true);
            if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("maropack:nalozi-changed", { detail: { broj, masterId: mId } }));
            msg && msg(delimican
                ? "✅ " + broj + " kreiran — ⏳ ČEKA MATERIJAL. Kad matična rolna stigne, uradi „Dopuni materijal“ iz Pregleda naloga da otključaš rezanje."
                : "✅ " + broj + " kreiran — nalog za rezanje na formate + perforaciju. Matične rolne rezervisane magacioneru.");
        } catch (e) {
            msg && msg("Greška: " + (e?.message || e), "err");
        }
        setFormatiSaving(false);
    }

    async function generisiNalogeMaterijal() {
        // FOLIJA FORMATI — zaseban tok (reže matičnu na formate, bira najbolju rolnu).
        if (form.type === "folija" && form.folija?.formatiRezim) { return generisiNalogFormati(); }
        const layers = (form.type === "folija" ? form.folija?.layers : form.type === "kesa" ? form.kesa?.layers : form.type === "tabak" ? form.tabak?.layers : form.type === "polucrevo" ? form.polucrevo?.layers : form.spulna?.layers) || [];
        if (!layers.length) { msg && msg("Unesi bar jedan sloj materijala!", "err"); return; }
        if (!form.idealnaSirinaMaterijala && !(form.type === "tabak" && form.tabak?.sirinaMaterijala) && !(form.type === "polucrevo" && form.polucrevo?.sirinaMaterijala)) { msg && msg("Unesi idealnu širinu materijala!", "err"); return; }
        if (form.type === "tabak") {
            const t = form.tabak || {};
            if (!(Number(t.sirina) > 0 && Number(t.duzina) > 0)) { msg && msg("Unesi dimenzije tabaka (širina i dužina)!", "err"); return; }
            if (!(orderMetraze(form).kolPlus > 0)) { msg && msg("Unesi poručenu količinu tabaka (kom)!", "err"); return; }
        } else if (form.type === "kesa") {
            if (!(orderMetraze(form).kolPlus > 0)) { msg && msg("Unesi poručenu količinu (kom) i dimenzije kese!", "err"); return; }
        } else if (form.type === "folija") {
            const ob = folijaObracun(form);
            if (!(ob.metriMatPlus > 0)) { msg && msg(`Unesi poručenu količinu (${form.jedinicaUnosa || "m"}) i dimenzije!`, "err"); return; }
            if (ob.greske.length) { msg && msg(ob.greske[0], "err"); return; }
        } else if (form.type === "spulna") {
            const ob = spulnaObracun(form);
            if (!(ob.m2Rad > 0)) { msg && msg("Unesi poručenu količinu špulne (m²/kom/kg/m)!", "err"); return; }
            if (ob.greske.length) { msg && msg(ob.greske[0], "err"); return; }
        } else if (!(Number(form.porucenaKolicina) > 0)) { msg && msg("Unesi poručenu količinu (m)!", "err"); return; }
        // Svaki sloj mora imati VRSTU i DEBLJINU. Oznaka je OPCIONA —
        // kod dodele materijala se i tako koristi samo ako je uneta
        // (dodela ide po vrsti + pod-vrsti, a oznaka samo kad postoji).
        // Poruka imenuje TAČNO ono što fali, da ne traži polja koja su već uneta.
        let nepotpun = -1, falePolja = "";
        for (let i = 0; i < layers.length; i++) {
            const l = layers[i] || {};
            const fale = [];
            if (!(l.vrsta || l.material || l.tip)) fale.push("vrstu");
            if (!(l.debljina || l.deb)) fale.push("debljinu");
            if (fale.length) { nepotpun = i; falePolja = fale.join(" i "); break; }
        }
        if (nepotpun !== -1) { msg && msg(`Sloj ${nepotpun + 1}: izaberi ${falePolja} materijala!`, "err"); return; }

        setNalogLoading(true);
        setNalogModal(true);
        setNalogSaved(false);
        setNalogIzbor({});
        setRucniUnos({});
        setNalogBroj(""); setMasterId(null); setOpMaterijalId(null);

        try {
            // NE PRAVIMO NALOG OVDE!
            // Ranije se nalog upisivao u bazu već na klik dugmeta — pa ako operater
            // odustane ili ne izabere rolne, u bazi ostane prazan nalog i potroši se broj.
            // Nalog se sada kreira TEK u potvrdiNalogMaterijal(), i to samo ako su
            // sve potrebe pokrivene rolnama.

            // ─────────────────────────────────────────────────────────────────
            // KORAK 2 — izbor rolni (sada već znamo broj naloga)
            // ─────────────────────────────────────────────────────────────────
            // Kolone MORAJU postojati u tabeli magacin. Ranija verzija je tražila
            // kg, debljina, proizvodjac, komercijalnaOznaka, datum_ulaza — tih kolona
            // NEMA (kg_neto, deb, dobavljac, oznaka_materijala, datum_prijema su prave).
            // PostgREST na nepostojecu kolonu obori CEO upit, data postane undefined,
            // lista rolni ostane prazna → "Nema odgovarajućih rolni" iako rolna postoji.
            const rolne = await ucitajMagacinRolne();

            setNalogRolne(rolne);

            // Auto-predloži rolnu za svaki sloj — SEKVENCIJALNO (FIFO) sa deljenjem rolne:
            // prati se koliko je metara UZETO po rolni, pa sledeći sloj uzima OSTATAK iste rolne
            // (npr. 10.000 m rolna: 5.000 za sloj 1, 5.000 za sloj 2), a FIFO ide redom po datumu.
            const autoIzbor = {};
            const ideal = Number(form.idealnaSirinaMaterijala) || 0;
            const potrebnoM = orderMetraze(form).kolPlus;
            const usedMap = {};
            layers.forEach((layer, i) => { autoIzbor[i] = alocirajRolne(rolne, layer, { ideal, potrebnoM, usedMap }); });
            setNalogIzbor(autoIzbor);
        } catch (e) {
            msg && msg("Greška pri učitavanju magacina: " + e.message, "err");
        }
        setNalogLoading(false);
    }

    // ── Pokriće slojeva materijalom (za DELIMIČAN nalog „čeka materijal") ──
    // Pravilo (dogovoreno): nalog se može poslati i kad NEMA sav materijal,
    // sve dok je ŠTAMPANI sloj pokriven (štampa kreće odmah). Slojevi bez rolni
    // su „nedodeljeni" → operacije koje ih traže (kaширanje/rezanje) idu u
    // status „ceka_materijal" dok administracija ne dopuni materijal.
    function pokriceInfo() {
        const layers = (form.type === "folija" ? form.folija?.layers : form.type === "kesa" ? form.kesa?.layers : form.type === "tabak" ? form.tabak?.layers : form.type === "polucrevo" ? form.polucrevo?.layers : form.spulna?.layers) || [];
        const { kolPlus } = orderMetraze(form);
        const sir0 = Number(form.idealnaSirinaMaterijala) || 0;
        const eff = (izb) => (izb || []).reduce((s, r) => s + slobodnoM(r) * formatMultiplier(r.sirina, sir0), 0);
        const coveredIdx = [], nedodeljeniIdx = [], nepokriveniIdx = [];
        layers.forEach((_, i) => {
            if (rucniUnos[i]) { coveredIdx.push(i); return; }
            const izb = Array.isArray(nalogIzbor[i]) ? nalogIzbor[i] : (nalogIzbor[i] ? [nalogIzbor[i]] : []);
            if (!izb.length) { nedodeljeniIdx.push(i); return; }
            if (kolPlus && eff(izb) < kolPlus - 1) { nepokriveniIdx.push(i); return; }
            coveredIdx.push(i);
        });
        const opT = operacijeZa(form);
        const imaStampu = opT.includes("stampa");
        let printedIdx = layers.map((l, i) => (l.st || l.stampa || l.stampa_se || l["Š"]) ? i : -1).filter(i => i >= 0);
        if (imaStampu && !printedIdx.length && layers.length) printedIdx = [0]; // štampa postoji ali sloj nije eksplicitno označen → spoljašnji
        const printedCovered = printedIdx.every(i => coveredIdx.includes(i));
        // Nalog se MOŽE poslati i BEZ ikakvog materijala (ceo „čeka materijal") i DELIMIČNO
        // (deo slojeva pokriven). Ovo je isti tok kao kod folije — bitno je samo da nijedan
        // sloj nije DVOSMISLEN: sloj koji ima rolne ali NEDOVOLJNO se blokira (ili ga dopuni,
        // ili ukloni izbor pa ceo sloj ide kao „čeka materijal").
        //  • printedCovered → štampa kreće odmah; inače i štampa čeka (vidi op-status dole).
        const sveCeka = coveredIdx.length === 0 && nepokriveniIdx.length === 0 && nedodeljeniIdx.length > 0;
        const canSend = nepokriveniIdx.length === 0 && (coveredIdx.length > 0 || nedodeljeniIdx.length > 0);
        const delimican = nedodeljeniIdx.length > 0;
        return { layers, coveredIdx, nedodeljeniIdx, nepokriveniIdx, printedIdx, imaStampu, printedCovered, canSend, delimican, sveCeka };
    }

    async function potvrdiNalogMaterijal() {
        const layers = (form.type === "folija" ? form.folija?.layers : form.type === "kesa" ? form.kesa?.layers : form.type === "tabak" ? form.tabak?.layers : form.type === "polucrevo" ? form.polucrevo?.layers : form.spulna?.layers) || [];
        const { kol, kolPlus } = orderMetraze(form);

        const idealnaSir0 = Number(form.idealnaSirinaMaterijala) || 0;
        // CILJ FORMATIRANJA = „Formatna širina" (na koliko se matična seče); ako je prazno,
        // pada na idealnu (staro ponašanje). Idealna ostaje netaknuta (koristi se za analize).
        const formatnaSir0 = Number(form.formatnaSirina) || 0;
        const ciljFmt0 = formatnaSir0 || idealnaSir0;
        // Formatiranje je OPCIJA po sloju (čekboks u modalu; nalogFormat[i].on !== false = uključeno).
        // Uključeno → šira rolna daje N traka (množilac N). Isključeno → suzi se na rezanju (množilac 1).
        const formatOnZa = (i) => !(nalogFormat[i] && nalogFormat[i].on === false);
        const multZa = (r, i) => formatMultiplier(r.sirina, ciljFmt0);   // prinos (broj traka) — cilj = formatna (ili idealna)
        // Efektivno pokriće sloja = Σ (slobodni m × množilac sloja).
        const efPokrice = (izabrane, i) => (izabrane || []).reduce((s, r) => s + slobodnoM(r) * multZa(r, i), 0);

        // ── PROVERA (DELIMIČAN NALOG dozvoljen) ───────────────────────────────
        //    Nalog se NE šalje ako neki sloj ima rolne ali NEDOVOLJNO (dvosmisleno —
        //    ili popuni ceo sloj, ili ga ostavi prazan pa ide „čeka materijal").
        //    Prazan sloj = „nedodeljen"; dozvoljeno sve dok je ŠTAMPANI sloj pokriven.
        if (!layers.length) { msg && msg("Nema slojeva materijala.", "err"); return; }
        const info = pokriceInfo();
        if (info.nepokriveniIdx.length) {
            const d = info.nepokriveniIdx.map(i => "sloj " + (i + 1)).join(", ");
            msg && msg("Sloj " + d + " ima izabrane rolne ali NEDOVOLJNO. Dodaj još rolni, ili ukloni izbor za taj sloj — pa ide kao „čeka materijal“ (dopuniš ga kasnije).", "err");
            return;
        }
        if (!info.canSend) {
            msg && msg("Nalog se ne može poslati — proveri izbor rolni po slojevima.", "err");
            return;
        }
        const delimican = info.delimican;
        const imaCov = info.coveredIdx.length > 0;                  // ima bar jedan pokriven sloj
        const stampaMoze = info.imaStampu ? info.printedCovered : true;  // štampa može odmah ako je štampani sloj pokriven

        setNalogSaving(true);

        try {
            // ─────────────────────────────────────────────────────────────────
            // KORAK 1 — TEK SADA se kreira nalog (sve potrebe su pokrivene rolnama).
            // Broj naloga je ključ za rezervaciju: dva naloga sa istim proizvodom
            // više ne dele iste rolne.
            // ─────────────────────────────────────────────────────────────────
            const broj = await sledeciBrojNaloga();
            const proizvod = form.naziv || form.sifra || "";
            const obr = form.type === "spulna" ? spulnaObracun(form)
                : form.type === "folija" ? folijaObracun(form)
                    : form.type === "polucrevo" ? polucrevoObracun(form) : null;

            const zajednicko = {
                broj_naloga: broj,
                tip_proizvoda: form.type,
                kupac: form.kupac || "",
                naziv: proizvod,
                proizvod: proizvod,
            };
            const _vrednost = izracunajVrednostNaloga(form);

            const { data: master, error: mErr } = await supabase.from("radni_nalozi").insert([{
                ...zajednicko,
                status: imaCov ? "ceka_magacin" : "ceka_materijal",
                parametri: {
                    sifra: form.sifra || "",
                    pis_broj: form.pisBroj || "",
                    broj_porudzbine: form.brojPorudzbine || "",
                    datum_isporuke: form.datumIsporuke || "",
                    nedelja_isporuke: form.nedeljaIsporuke || "",
                    template: form,
                    porucena_kolicina: kol,
                    kolicina_za_rad: kolPlus,
                    idealna_sirina: form.idealnaSirinaMaterijala || "",
                    kreirao_ime: kreiraoIme || "",
                    // Vrednost naloga (prodajna cena × poručena količina) — za Dashboard karticu.
                    vrednost_naloga: _vrednost.vrednost,
                    valuta: "EUR",
                    prodajna_cena: _vrednost.cena,
                    prodajna_jedinica: _vrednost.jedinica,
                    prodata_kolicina: _vrednost.kolicina,
                    jedinica_unosa: form.type === "folija" ? (form.jedinicaUnosa || "m")
                        : form.type === "spulna" ? (form.spulna?.jedinicaUnosa || "m2")
                            : form.type === "polucrevo" ? (form.polucrevo?.jedinicaUnosa || "m") : "kom",
                    datum: new Date().toLocaleDateString("sr-RS"),
                    // DELIMIČAN nalog („čeka materijal") — koji slojevi još nemaju dodeljen materijal.
                    delimican_materijal: delimican,
                    nedodeljeni_slojevi: info.nedodeljeniIdx.map(i => ({
                        sloj: i + 1,
                        materijal: layers[i].material || layers[i].materijal || layers[i].tip || "",
                        oznaka: layers[i].oznaka_materijala || layers[i].oznaka || "",
                        debljina: layers[i].debljina || layers[i].deb || "",
                    })),
                },
                rezultati: obr ? { obracun: obr } : {},
            }]).select("id").single();
            if (mErr) throw new Error("radni_nalozi: " + mErr.message);

            // Plan formatiranja PO ROLNI (auto): svaka izabrana rolna šira od idealne (×≥2)
            // dobija svoj red. Isti proračun (množilac + preostalo) kao rezervacija ispod.
            const formatInfo = [];
            layers.forEach((l, i) => {
                if (rucniUnos[i]) return;
                const izb = Array.isArray(nalogIzbor[i]) ? nalogIzbor[i] : (nalogIzbor[i] ? [nalogIzbor[i]] : []);
                if (!izb.length || !idealnaSir0) return;
                let preostalo = kolPlus;
                izb.forEach((r) => {
                    const slob = slobodnoM(r);
                    const mult = multZa(r, i);
                    const trebaRollM = kolPlus ? Math.ceil(Math.max(0, preostalo) / mult) : 0;
                    const aloc = kolPlus ? Math.round(Math.min(slob, trebaRollM)) : slob;
                    preostalo = Math.max(0, preostalo - aloc * mult);
                    // Zaseban nalog za formatiranje se pravi SAMO ako je čekboks uključen za taj sloj.
                    // Isključeno → ista rezervacija/prinos, ali bez zasebnog naloga (suzi se na rezanju).
                    if (trebaFormatiranje(r.sirina, ciljFmt0) && aloc > 0 && formatOnZa(i)) {
                        const fp = formatPlan(r.sirina, ciljFmt0);
                        formatInfo.push({
                            sloj: i + 1,
                            br_rolne: r.br_rolne || null,
                            materijal: l.material || l.materijal || l.tip || "",
                            oznaka: l.oznaka_materijala || l.oznaka || "",
                            debljina: l.debljina || l.deb || "",
                            ulazna_sirina: Number(r.sirina) || null,
                            ciljna_sirina: ciljFmt0,
                            broj_traka: mult,
                            ostatak_mm: fp.ostatak,
                            ostatak_na_stanje: !!(nalogFormat[i] && nalogFormat[i].ostatakNaStanje),
                            skida_m: aloc,
                            izlaz_m: aloc * mult,
                        });
                    }
                });
            });

            // PLANIRANO FORMATIRANJE (bez izabranih rolni): ako nije izabrana nijedna rolna,
            // a uneta je „Formatna širina" manja od IDEALNE (planirane matične) — prikaži formatiranje
            // UNAPRED (dok „ČEKA MATERIJAL"), po planiranoj matičnoj = idealna širina. Kad se kasnije
            // izabere stvarna rolna, gornja petlja napravi plan po stvarnoj širini.
            const _nekaRolnaIzabrana = layers.some((l, i) => !rucniUnos[i] && (Array.isArray(nalogIzbor[i]) ? nalogIzbor[i].length > 0 : !!nalogIzbor[i]));
            if (!formatInfo.length && !_nekaRolnaIzabrana && formatnaSir0 > 0 && idealnaSir0 > formatnaSir0 && form.type !== "tabak") {
                const _l0 = layers[0] || {};
                const _bt = Math.max(1, Math.floor(idealnaSir0 / formatnaSir0));
                formatInfo.push({
                    sloj: 1,
                    br_rolne: null,
                    materijal: _l0.material || _l0.materijal || _l0.tip || "",
                    oznaka: _l0.oznaka_materijala || _l0.oznaka || "",
                    debljina: _l0.debljina || _l0.deb || "",
                    ulazna_sirina: idealnaSir0,
                    ciljna_sirina: formatnaSir0,
                    broj_traka: _bt,
                    ostatak_mm: Math.max(0, idealnaSir0 - _bt * formatnaSir0),
                    ostatak_na_stanje: false,
                    skida_m: 0,
                    izlaz_m: 0,
                    planirano: true,
                });
            }

            // Redosled operacija; formatiranje ide posle materijala (folija/kesa) odnosno
            // posle KAŠIRANJA (špulna: kaширa se širok materijal pa se tek onda formatira).
            let opTipovi = operacijeZa(form);
            if (formatInfo.length && !opTipovi.includes("formatiranje") && form.type !== "tabak") {
                // Umetni posle kaширanja ako ga ima (špulna/folija sa kaширanjem), inače posle materijala.
                const mi = opTipovi.lastIndexOf("kasiranje");
                const bi = mi >= 0 ? mi : opTipovi.indexOf("materijal");
                opTipovi = bi >= 0
                    ? [...opTipovi.slice(0, bi + 1), "formatiranje", ...opTipovi.slice(bi + 1)]
                    : ["formatiranje", ...opTipovi];
            }
            // Status operacija kod delimičnog / „čeka materijal" naloga:
            //  • materijal → ceka_magacin ako ima bar jedan pokriven sloj (magacioner sprema
            //    rezervisane rolne); ako NEMA ništa pokriveno → ceka_materijal (nema šta da sprema
            //    dok ne stigne materijal — ne prikazuje se magacioneru).
            //  • štampa / lakiranje → kreću odmah SAMO ako je štampani sloj pokriven (stampaMoze);
            //    kad nema matičnog/štampanog materijala, i štampa čeka.
            //  • formatiranje → radi sa već dodeljenim rolnama (ceka) ako ih ima; inače čeka.
            //  • kaширanje / rezanje / izrada kese / špulna → traže ceo laminat → čekaju materijal.
            const opStatusZa = (op) => {
                if (op === "materijal") return imaCov ? "ceka_magacin" : "ceka_materijal";
                if (!delimican) return "ceka";
                if (op === "formatiranje") return imaCov ? "ceka" : "ceka_materijal";
                // Lakiranje SPOJA (ide posle kaširanja) traži ceo laminat → čeka materijal kao kaširanje.
                const lakSpoj = op === "lakiranje" && opTipovi.includes("kasiranje") && opTipovi.indexOf("lakiranje") > opTipovi.indexOf("kasiranje");
                if (op === "stampa" || (op === "lakiranje" && !lakSpoj)) return stampaMoze ? "ceka" : "ceka_materijal";
                return "ceka_materijal";
            };
            const ops = opTipovi.map((op, i) => ({
                ...zajednicko,
                broj_naloga: broj + "-" + op.toUpperCase(),
                glavni_nalog_id: master.id,
                tip_naloga: op,
                status: opStatusZa(op),
                redosled: i + 1,
                parametri: op === "formatiranje"
                    ? { sifra: form.sifra || "", template: form, formatiranje: formatInfo }
                    : { sifra: form.sifra || "", template: form },
            }));
            const { data: opIns, error: oErr } = await supabase
                .from("operativni_nalozi").insert(ops).select("id, tip_naloga");
            if (oErr) throw new Error("operativni_nalozi: " + oErr.message);

            const mId = master.id;
            const opMat = (opIns || []).find(x => x.tip_naloga === "materijal");
            const opMatId = opMat ? opMat.id : null;
            setNalogBroj(broj); setMasterId(mId); setOpMaterijalId(opMatId);

            // ─────────────────────────────────────────────────────────────────
            // KORAK 2 — rezervacija rolni na BROJ NALOGA
            // ─────────────────────────────────────────────────────────────────
            const izborData = [];
            // Koliko je OVAJ nalog već uzeo po rolni (kroz prethodne slojeve) — da ista rolna
            // može da se DELI između slojeva (sloj 1 uzme deo, sloj 2 OSTATAK), bez prekoračenja.
            const usedPerRoll = {};
            layers.forEach((l, i) => {
                const izabrane = Array.isArray(nalogIzbor[i]) ? nalogIzbor[i] : (nalogIzbor[i] ? [nalogIzbor[i]] : []);
                const baza = {
                    sloj: i + 1,
                    materijal: l.material || l.materijal || l.tip || "",
                    pod_vrsta: l.pod_vrsta || l.podvrsta || l.pod_vrsta_materijala || "",
                    oznaka: l.oznaka_materijala || l.oznaka || l.komercijalnaOznaka || "",
                    proizvodjac: l.proizvodjac || "",
                    debljina: l.debljina || l.deb || "",
                    rucni: rucniUnos[i] || false,
                };
                if (!izabrane.length) { izborData.push({ ...baza, br_rolne: null, rolna_id: null }); return; }
                let preostalo = kolPlus;   // idealni metri koje još treba pokriti (po sloju)
                izabrane.forEach((r, k) => {
                    const ukupno = Number(r.metraza_ost ?? r.metraza) || 0;
                    const rezPre = Number(r.rezervisano) || 0;
                    const vecUzeto = Number(usedPerRoll[r.id]) || 0;     // već uzeto na ovom nalogu (raniji sloj)
                    const slob = Math.max(0, ukupno - rezPre - vecUzeto); // slobodni metri rolne SADA
                    const mult = multZa(r, i);                           // 1 = tačna širina; ≥2 = šira rolna daje N traka (isto sa/bez zasebnog formatiranja)
                    const trebaRollM = kolPlus ? Math.ceil(Math.max(0, preostalo) / mult) : 0;
                    const alocirano = kolPlus ? Math.round(Math.min(slob, trebaRollM)) : slob;
                    preostalo = Math.max(0, preostalo - alocirano * mult);
                    if (r.id != null && alocirano > 0) usedPerRoll[r.id] = vecUzeto + alocirano;
                    const fp = formatPlan(r.sirina, idealnaSir0);
                    const kgPoM = ukupno > 0 ? (Number(r.kg_neto || r.kg) || 0) / ukupno : 0;
                    izborData.push({
                        ...baza,
                        redni_rolne: k + 1,
                        br_rolne: r.br_rolne || null,
                        rolna_id: r.id || null,
                        sirina: Number(r.sirina) || Number(r.sir) || Number(r.width) || null,
                        snap_sirina: Number(r.sirina) || Number(r.sir) || Number(r.width) || null,
                        metraza: ukupno,
                        slobodno_m: slob,
                        rez_pre: rezPre,
                        alocirano_m: alocirano,
                        format_trake: mult,
                        format_ostatak: trebaFormatiranje(r.sirina, idealnaSir0) ? fp.ostatak : 0,
                        format_izlaz_m: alocirano * mult,
                        format_ciljna: idealnaSir0,
                        lokacija: r.lokacija || r.palet || null,
                        palet: r.palet || null,
                        lot: r.lot || null,
                        // snapshot materijala (za ledger / analize)
                        snap_vrsta: r.vrsta || r.tip || baza.materijal || "",
                        snap_pod_vrsta: rolnaPodVrsta(r) || "",
                        snap_oznaka: rolnaOznaka(r) || baza.oznaka || "",
                        snap_debljina: Number(r.deb) || Number(r.debljina) || Number(r.snap_debljina) || null,
                        snap_dobavljac: r.dobavljac || "",
                        kg_po_m: kgPoM,
                    });
                });
            });

            // Delimična rezervacija: rezerviši SAMO alocirane metre, ostatak rolne ostaje slobodan.
            // KLJUČ je BROJ NALOGA (jedinstven), a naziv proizvoda ide uz njega
            // da magacioner vidi ZA ŠTA uzima rolnu:
            //     dodeljeno_nalogu = "MP-2026-0008 · SPANAC 600 HR MAXI"
            // Ranije je bilo ref = šifra proizvoda → dva naloga sa istim proizvodom
            // delila su iste rolne i magacioner je istu rolnu mogao da izda dvaput.
            const proizvodNaziv = proizvod;
            const ref = broj;
            const oznaka = broj + (proizvodNaziv ? " · " + proizvodNaziv : "");

            // SUMIRAJ alocirane metre PO ROLNI (jedna rolna može da se deli između više slojeva —
            // npr. 5.000 za sloj 1 + 5.000 za sloj 2 = 10.000 rezervisano, a ne samo 5.000).
            const rezMapa = {};
            izborData.forEach(it => {
                if (!it.rolna_id || it.rucni || !(Number(it.alocirano_m) > 0)) return;
                const m = rezMapa[it.rolna_id] || (rezMapa[it.rolna_id] = { rolna_id: it.rolna_id, rez_pre: Number(it.rez_pre) || 0, metraza: Number(it.metraza) || 0, sumAloc: 0 });
                m.sumAloc += Number(it.alocirano_m) || 0;
            });
            const zaRezervaciju = Object.values(rezMapa);

            if (zaRezervaciju.length) {
                // Bilo: po 2 upita SEKVENCIJALNO za svaku rolnu (select + update) → sporo.
                // Sada: 1 select za sve, pa svi update-i paralelno.
                const ids = zaRezervaciju.map(it => it.rolna_id);
                const { data: curRows, error: cErr } = await supabase
                    .from("magacin").select("id, dodeljeno_nalogu").in("id", ids);
                // Ako ovo padne tiho, `prethodno` bude prazno i update PREGAZI
                // dodeljeno_nalogu drugih naloga na istoj rolni.
                if (cErr) throw new Error("magacin (citanje rezervacija): " + cErr.message);
                const prethodnoMap = {};
                (curRows || []).forEach(r => { prethodnoMap[r.id] = String(r.dodeljeno_nalogu || "").trim(); });

                await Promise.all(zaRezervaciju.map(item => {
                    const noviRez = Math.round((Number(item.rez_pre) || 0) + (Number(item.sumAloc) || 0));
                    const ukupno = Number(item.metraza) || 0;
                    const punoRez = ukupno > 0 && noviRez >= ukupno - 1;
                    const prethodno = prethodnoMap[item.rolna_id] || "";
                    // Rolnu mogu deliti više naloga — dodaj oznaku bez dupliranja.
                    let dod = oznaka;
                    if (prethodno && !prethodno.includes(broj)) dod = prethodno + ", " + oznaka;
                    else if (prethodno) dod = prethodno;
                    // STATUS: rolna ostaje "Na stanju" dok god ima SLOBODNIH metara —
                    // tako je vide svi ekrani i može se koristiti za druge naloge.
                    // "Rezervisano" tek kad je cela zauzeta.
                    // (Kolona `rezervisano` nosi koliko je uzeto, `dodeljeno_nalogu` za koje naloge.)
                    return supabase.from("magacin")
                        .update({ status: punoRez ? "Rezervisano" : "Na stanju", dodeljeno_nalogu: dod, rezervisano: noviRez || null })
                        .eq("id", item.rolna_id);
                }));
                // Istoriju beleži DB trigger (promena rezervisano/dodeljeno_nalogu).
            }

            // ── BOČNI OSTATAK FORMATIRANJA → NA STANJE (nova, uža rolna) ──────────────
            // Samo za slojeve gde je čekirano „na stanje" i postoji ostatak. Best-effort:
            // ako upis padne, nalog svejedno prolazi (ostatak je i onako opisan na nalogu formatiranja).
            const ostaciNaStanje = (formatInfo || []).filter(fi => fi.ostatak_na_stanje && Number(fi.ostatak_mm) > 0);
            if (ostaciNaStanje.length) {
                try {
                    const noveRolne = ostaciNaStanje.map((fi, idx) => {
                        const src = izborData.find(it => it.br_rolne === fi.br_rolne && it.rolna_id)
                            || izborData.find(it => it.sloj === fi.sloj && it.rolna_id) || {};
                        return {
                            br_rolne: "ROLNA-" + new Date().getFullYear() + "-" + String(Date.now()).slice(-9) + (idx || ""),
                            vrsta: src.snap_vrsta || fi.materijal || null,
                            pod_vrsta: src.snap_pod_vrsta || null,
                            oznaka_materijala: src.snap_oznaka || fi.oznaka || null,
                            deb: src.snap_debljina || Number(fi.debljina) || null,
                            sirina: Number(fi.ostatak_mm) || null,
                            metraza: fi.skida_m || null,
                            metraza_ost: fi.skida_m || null,
                            dobavljac: src.snap_dobavljac || null,
                            lokacija: src.lokacija || null,
                            lot: (src.lot ? src.lot + "-OST" : null),
                            status: "Na stanju",
                            napomena: "Bočni ostatak formatiranja naloga " + broj + (src.br_rolne ? " (iz rolne " + src.br_rolne + ")" : ""),
                        };
                    });
                    await supabase.from("magacin").insert(noveRolne);
                } catch (e) { console.warn("Ostatak na stanje (nova rolna) nije upisan:", e?.message || e); }
            }

            // Sačuvaj nalog za materijal — stvarna šema: status + parametri (jsonb)
            const nalogData = {
                status: "ceka_magacin",
                parametri: {
                    broj_naloga: broj,
                    glavni_nalog_id: mId,
                    operativni_nalog_id: opMatId,
                    tip_naloga: "materijal",
                    tip_proizvoda: form.type,
                    naziv: form.naziv || "",
                    kupac: form.kupac || "",
                    sifra: form.sifra || "",
                    porucena_kolicina: kol,
                    kolicina_za_rad: kolPlus,
                    idealna_sirina: form.idealnaSirinaMaterijala || "",
                    vrednost_naloga: _vrednost.vrednost,
                    valuta: "EUR",
                    prodajna_cena: _vrednost.cena,
                    prodajna_jedinica: _vrednost.jedinica,
                    prodata_kolicina: _vrednost.kolicina,
                    izabrane_rolne: izborData,
                    rezervisane_rolne: izborData,   // nalog (NalogLayoutPRO) traži i pod ovim imenom
                    template: form,
                    datum: new Date().toLocaleDateString("sr-RS"),
                    delimican_materijal: delimican,
                    nedodeljeni_slojevi: info.nedodeljeniIdx.map(i => ({
                        sloj: i + 1,
                        materijal: layers[i].material || layers[i].materijal || layers[i].tip || "",
                        oznaka: layers[i].oznaka_materijala || layers[i].oznaka || "",
                        debljina: layers[i].debljina || layers[i].deb || "",
                    })),
                },
            };

            // Ovo je JEDINI upis koji nosi izabrane_rolne do magacioner-ekrana.
            // Ako tiho propadne, rolne ostanu rezervisane u magacinu, a magacioner
            // dobije nalog BEZ rolni ("rolne nisu izabrane"). Zato greska mora da pukne.
            const { data: nalogIns, error: nErr } = await supabase
                .from("materijali_nalozi").insert([nalogData]).select("id").single();
            if (nErr) throw new Error("materijali_nalozi: " + nErr.message);
            if (!nalogIns?.id) throw new Error("materijali_nalozi: baza nije vratila id naloga.");
            const nalogId = nalogIns.id;

            // Ledger: jedan red po (nalog × rolna × sloj) — izvor istine za analize.
            const idealnaSir = Number(form.idealnaSirinaMaterijala) || null;
            const stavke = izborData
                .filter(it => it.rolna_id && Number(it.alocirano_m) > 0 && !it.rucni)
                .map(it => ({
                    nalog_ref: ref,                 // = broj naloga (MP-2026-0008)
                    materijali_nalog_id: nalogId,
                    rolna_id: it.rolna_id,
                    br_rolne: it.br_rolne,
                    sloj: it.sloj,
                    vrsta: it.snap_vrsta || null,
                    pod_vrsta: it.snap_pod_vrsta || null,
                    oznaka: it.snap_oznaka || null,
                    debljina: it.snap_debljina,
                    dobavljac: it.snap_dobavljac || null,
                    sirina: Number(it.sirina) || null,
                    idealna_sirina: idealnaSir,
                    alocirano_m: Number(it.alocirano_m) || 0,
                    kg_po_m: Number(it.kg_po_m) || 0,
                    kg_alocirano: Math.round(((Number(it.kg_po_m) || 0) * (Number(it.alocirano_m) || 0)) * 100) / 100,
                    status: "rezervisano",
                }));
            // Ova dva upisa su nezavisna — idu paralelno (bilo sekvencijalno).
            await Promise.all([
                stavke.length
                    ? supabase.from("materijal_stavke").insert(stavke)
                        .then(({ error }) => {
                            // Ledger je izvor istine za analize i za ekran magacionera.
                            // Ranije je greska isla samo u console.warn i niko je nije video.
                            if (error) throw new Error("materijal_stavke: " + error.message);
                        })
                    : Promise.resolve(),
                opMatId
                    ? supabase.from("operativni_nalozi").update({
                        // Ako nema nijednog pokrivenog sloja (ceo nalog čeka materijal),
                        // materijal op ostaje „ceka_materijal" — ne prikazuje se magacioneru
                        // dok dopuna ne doveze rolne. Inače ide na spremanje.
                        status: imaCov ? "ceka_magacin" : "ceka_materijal",
                        parametri_operacije: {
                            materijali_nalog_id: nalogId,
                            izabrane_rolne: izborData,
                            kolicina_za_rad: kolPlus,
                        },
                    }).eq("id", opMatId)
                    : Promise.resolve(),
            ]);
            setNalogSaved(true);
            // Javi ostalim ekranima (Pregled naloga, Materijal za naloge) da je nastao nov nalog —
            // ranije se nalog nije video dok se stranica ne osveži.
            if (typeof window !== "undefined") {
                window.dispatchEvent(new CustomEvent("maropack:nalozi-changed", { detail: { broj, masterId: mId } }));
            }
            msg && msg(!delimican
                ? "✅ " + broj + " kreiran — rolne rezervisane i poslate magacioneru!"
                : (imaCov
                    ? "✅ " + broj + " kreiran (delimičan) — pokriveni materijal poslat magacioneru. Sloj " + info.nedodeljeniIdx.map(i => i + 1).join(", ") + " čeka materijal; dopuni ga iz Pregleda naloga kad stigne."
                    : "✅ " + broj + " kreiran — ⏳ ČEKA MATERIJAL (nema rolni na stanju). Kad materijal stigne, uradi „Dopuni materijal“ iz Pregleda naloga da rezervišeš rolne i otključaš operacije."));
        } catch (e) {
            msg && msg("Greška: " + e.message, "err");
        }
        setNalogSaving(false);
    }
    // ────────────────────────────────────────────────────────

    async function loadTemplates() {
        try {
            // Product Master je tabela proizvodi. Ne koristimo vise proizvodi_template.
            // LAGANA lista: NE povlačimo teški JSON (res, standardi) za svaki red — samo
            // polja za prikaz. Pun templejt se dovuče tek kad se klikne (punTemplejt).
            // Ovo drži listu brzom i na 1000+ proizvoda. Ako neka kolona ne postoji u šemi,
            // automatski padamo na "*" (staro ponašanje) da ekran ne pukne.
            const LIGHT = "id, naziv, tip, kupac, sku, template_id, template_version, product_master_id, created_at, sir, status, materijali_struktura, mats";
            let resp = await supabase.from("proizvodi").select(LIGHT).order("created_at", { ascending: false });
            if (resp.error) resp = await supabase.from("proizvodi").select("*").order("created_at", { ascending: false });
            const { data, error } = resp;
            if (error) throw error;
            const mapped = (Array.isArray(data) ? data : []).map(r => {
                const std = r.standardi || {};
                const rec = std.record || {};
                const tip = r.tip || std.tip || rec.tip || rec.data?.type || "folija";
                const layers = r.materijali_struktura || r.mats || rec.data?.[tip]?.layers || (r.res?.template?.[tip]?.layers) || [];
                // Ceo form: prvo iz standardi.record.data, pa iz res.template (drugi nosilac), pa parcijalno.
                const dataForm = rec.data || r.res?.template || {
                    type: tip,
                    naziv: r.naziv || "",
                    kupac: r.kupac || "",
                    sifra: r.sku || "",
                    product_master_id: r.product_master_id || ('PROD-' + r.id),
                    template_id: r.template_id || ('TPL-' + r.id),
                    template_version: r.template_version || 'V1',
                    idealnaSirinaMaterijala: r.sir || r.sirina || "",
                    [tip]: { layers }
                };
                return {
                    id: r.id,
                    db_id: r.id,
                    product_master_id: r.product_master_id || ('PROD-' + r.id),
                    template_id: r.template_id || ('TPL-' + r.id),
                    naziv: r.naziv || rec.naziv || "",
                    tip,
                    kupac: r.kupac || std.kupac || rec.kupac || "",
                    sku: r.sku || "",
                    template_version: r.template_version || std.template_version || rec.template_version || "V1",
                    operacije: r.operacije || rec.operacije || inferTemplateOperations(dataForm),
                    created_at: r.created_at || rec.created_at,
                    data: dataForm,
                };
            });
            setSaved(mapped);
        } catch (e) {
            setSaved([]);
            msg && msg("Product Master baza nije dostupna: " + (e?.message || e), "err");
        }
    }

    // Dovuče PUN templejt (res/standardi) za JEDAN proizvod — tek kad korisnik klikne
    // „Otvori" / „Kalkulacija" / „Ponuda". Lista ostaje lagana.
    async function punTemplejt(t) {
        try {
            const id = t.db_id || t.id;
            if (id == null) return t;
            const { data: r } = await supabase.from("proizvodi").select("*").eq("id", id).single();
            if (!r) return t;
            const std = r.standardi || {}, rec = std.record || {};
            const tip = r.tip || std.tip || rec.tip || rec.data?.type || t.tip || "folija";
            const layers = r.materijali_struktura || r.mats || rec.data?.[tip]?.layers || (r.res?.template?.[tip]?.layers) || [];
            const dataForm = rec.data || r.res?.template || {
                type: tip, naziv: r.naziv || "", kupac: r.kupac || "", sifra: r.sku || "",
                product_master_id: r.product_master_id || ('PROD-' + r.id),
                template_id: r.template_id || ('TPL-' + r.id),
                template_version: r.template_version || 'V1',
                idealnaSirinaMaterijala: r.sir || r.sirina || "",
                [tip]: { layers },
            };
            return { ...t, tip, data: dataForm, operacije: r.operacije || rec.operacije || t.operacije };
        } catch (e) { return t; }
    }

    useEffect(() => { loadTemplates(); /* eslint-disable-next-line */ }, []);

    // AUTO-OSVEŽAVANJE liste templejta kad BILO KO sačuva/obriše (Supabase realtime) — bez ručnog F5.
    // Osvežava samo LISTU (saved), ne dira otvoreni form, pa ne prekida tvoje kucanje.
    useEffect(() => {
        let t = null;
        const osvezi = () => { if (t) clearTimeout(t); t = setTimeout(() => { loadTemplates(); }, 1200); };
        let ch = null;
        try {
            ch = supabase.channel("proizvodi-template-live")
                .on("postgres_changes", { event: "*", schema: "public", table: "proizvodi" }, osvezi)
                .subscribe();
        } catch (e) { /* realtime nije uključen — ostaje ručno osvežavanje */ }
        return () => { if (t) clearTimeout(t); try { if (ch) supabase.removeChannel(ch); } catch (e) { } };
        // eslint-disable-next-line
    }, []);

    useEffect(() => {
        let ziv = true;
        (async () => {
            try {
                // Prenos iz Baze proizvoda: PRVO iz memorije (radi i kad je localStorage pun),
                // pa tek onda iz localStorage-a (rezerva / drugi tab).
                let payload = null;
                try { if (typeof window !== "undefined" && window.__MAROPACK_PENDING_TEMPLATE__) payload = window.__MAROPACK_PENDING_TEMPLATE__; } catch (e) { }
                if (!payload) {
                    const raw = localStorage.getItem("maropack_pending_template_edit");
                    if (!raw) return;
                    payload = JSON.parse(raw);
                }
                let tpl = payload?.template;

                // SKALABILNO (2000+ proizvoda): hand-off iz Baze nosi SAMO referencu (product_id/
                // template_id), bez velikog objekta. Pun templejt sa SVIM podacima (dizajn, štampa,
                // perforacija, slojevi…) povlačimo OVDE iz Product Master baze po ID-u — tako se ništa
                // ne gubi kroz localStorage kvotu i radi bez obzira na broj proizvoda.
                if (!tpl || typeof tpl !== "object") {
                    const pid = Number(payload?.product_id ?? payload?.product_db_id);
                    const pidAny = payload?.product_id_any;
                    const tid = payload?.template_id;
                    const pmid = payload?.product_master_id;
                    let prod = null;
                    try {
                        if (Number.isInteger(pid) && pid > 0) {
                            const { data } = await supabase.from("proizvodi").select("*").eq("id", pid).single();
                            prod = data || null;
                        }
                        if (!prod && Number.isInteger(Number(pidAny)) && Number(pidAny) > 0) {
                            const { data } = await supabase.from("proizvodi").select("*").eq("id", Number(pidAny)).single();
                            prod = data || null;
                        }
                        if (!prod && tid) {
                            const { data } = await supabase.from("proizvodi").select("*").eq("template_id", tid).order("id", { ascending: true }).limit(1);
                            prod = (data && data[0]) || null;
                        }
                        if (!prod && pmid) {
                            const { data } = await supabase.from("proizvodi").select("*").eq("product_master_id", pmid).order("id", { ascending: true }).limit(1);
                            prod = (data && data[0]) || null;
                        }
                        // DODATNI FALLBACK-OVI — da se PUN template UVEK nađe (ne osnovni):
                        const _lite = payload?.lite || {};
                        // 5) brojčani id izvučen iz "PROD-12"/"TPL-12"/"PRD-12"
                        if (!prod) {
                            const _m = String(pmid || _lite.product_master_id || "").match(/(\d{3,})/)
                                || String(tid || _lite.template_id || "").match(/(\d{3,})/)
                                || String(pidAny || "").match(/^\D*(\d{3,})/);
                            const _n = _m ? Number(_m[1]) : 0;
                            if (Number.isInteger(_n) && _n > 0) {
                                const { data } = await supabase.from("proizvodi").select("*").eq("id", _n).limit(1);
                                prod = (data && data[0]) || null;
                            }
                        }
                        // 6) po ŠIFRI proizvoda
                        const _sifra = _lite.sifra || payload?.sifra;
                        if (!prod && _sifra) {
                            const { data } = await supabase.from("proizvodi").select("*").eq("sifra", String(_sifra)).order("id", { ascending: true }).limit(1);
                            prod = (data && data[0]) || null;
                        }
                        // 7) po NAZIVU (+ kupac ako ima više istih)
                        if (!prod && _lite.naziv) {
                            const { data } = await supabase.from("proizvodi").select("*").eq("naziv", _lite.naziv).order("id", { ascending: true }).limit(10);
                            let _arr = data || [];
                            if (_arr.length > 1 && _lite.kupac) {
                                const _f = _arr.filter((x) => String(x.kupac || "") === String(_lite.kupac));
                                if (_f.length) _arr = _f;
                            }
                            prod = _arr[0] || null;
                        }
                    } catch (eFetch) { /* padamo na poruku ispod */ }
                    if (prod) {
                        // Pun templejt u bazi stoji u (redom): data → template → res.template → standardi.record.data
                        const d = prod.data || prod.template
                            || (prod.res && (prod.res.template || prod.res.templejt))
                            || (prod.standardi && prod.standardi.record && prod.standardi.record.data)
                            || null;
                        if (d && typeof d === "object") {
                            tpl = {
                                ...d,
                                db_id: prod.id,
                                template_id: prod.template_id || d.template_id || ("TPL-" + prod.id),
                                template_version: prod.template_version || prod.verzija || d.template_version || "V1",
                                template_locked: true,
                                type: d.type || prod.tip,
                                naziv: d.naziv || prod.naziv,
                                kupac: d.kupac || prod.kupac,
                            };
                        }
                    }
                }
                if (!tpl || typeof tpl !== "object") {
                    // GARANCIJA: template se UVEK otvori. Ako pun zapis ne može da se povuče (pun localStorage,
                    // mreža, nedostaje id, prazan zapis) — otvori bar OSNOVNI template iz „lite" snapshota
                    // (tip + naziv + kupac + šifra), umesto greške i praznog ekrana.
                    const lite = payload && payload.lite;
                    if (lite && (lite.type || lite.naziv || lite.sifra)) {
                        tpl = { type: String(lite.type || "folija"), naziv: lite.naziv || "", kupac: lite.kupac || "", sifra: String(lite.sifra || ""), _delimicnoUcitano: true };
                        if (lite.product_master_id) tpl.product_master_id = lite.product_master_id;
                        if (lite.template_id) tpl.template_id = lite.template_id;
                    } else {
                        try { localStorage.removeItem("maropack_pending_template_edit"); } catch (e) { }
                        try { if (typeof window !== "undefined") window.__MAROPACK_PENDING_TEMPLATE__ = null; } catch (e) { }
                        msg && msg("Template nije pronađen u Product Master bazi", "err");
                        return;
                    }
                }
                const t = clone(tpl);
                const tip = t.type || form?.type || "folija";

                // KALKULACIJA → TEMPLEJT: ako kalkulacija potiče od POSTOJEĆEG proizvoda, njegov sačuvani
                // templejt je OSNOVA, a preko njega idu podaci iz kalkulacije (dimenzije, materijali,
                // čekirane tehničke opcije). Tako se ne gubi ono što kalkulacija ne zna (pozicije,
                // štampa, dizajn, perforacija…) i „Sačuvaj izmene" ide na PRAVI proizvod.
                let baza = null, bazaId = null;
                // SVI TIPOVI: kad kalkulacija potiče od postojećeg proizvoda, povuci njegov SAČUVANI
                // templejt kao OSNOVU i preko nje upiši podatke iz kalkulacije — tako se NE gube
                // štampa/dizajn, perforacija, pozicije, mašina i ostalo što kalkulacija ne zna.
                // (Ranije je radilo samo za kesu.) Funkcija nadjiProizvodZaPrenos je generička (po id/
                // template_id/product_master_id), pa radi za foliju, tabak, polučrevo i špulnu isto.
                const izKalk = !!payload.fromCalc;
                if (izKalk) {
                    const red = await nadjiProizvodZaPrenos(t, payload);
                    if (red) {
                        // Pun templejt u bazi stoji u (redom): data → template → res.template → standardi.record.data
                        const d = red.data || red.template
                            || (red.res && (red.res.template || red.res.templejt))
                            || (red.standardi && red.standardi.record && red.standardi.record.data)
                            || null;
                        if (d && typeof d === "object") { baza = clone(d); bazaId = red.id; }
                    }
                }
                if (!ziv) return;   // (StrictMode: prvi prolaz se odbacuje, drugi završava posao)

                let next;
                if (baza) {
                    const sekcijaBaza = deepMergeForma(form?.[tip] || {}, baza[tip] || {});
                    const sekcija = spojiIzKalkulacije(sekcijaBaza, t[tip] || {});
                    // Identitet proizvoda (naziv, kupac, šifra, ID-jevi) ostaje iz baze proizvoda.
                    if (sekcijaBaza.naziv) sekcija.naziv = sekcijaBaza.naziv;
                    next = { ...form, ...baza, [tip]: sekcija, type: baza.type || tip, db_id: bazaId, template_locked: true };
                    if (!next.template_id && t.template_id) next.template_id = t.template_id;
                    if (!next.product_master_id && t.product_master_id) next.product_master_id = t.product_master_id;
                } else {
                    // Spoji sekciju preko postojećih default-a (da polja koja izvor NE šalje — perforacija,
                    // rezanje, mašina, boje… — ostanu popunjena). Duboki merge: ugnježdeni objekti
                    // (npr. rezanje, options) se spajaju, a nizovi (layers) zamene.
                    const nId = Number(payload.product_id);
                    next = {
                        ...form,
                        ...t,
                        [tip]: deepMergeForma(form?.[tip] || {}, t[tip] || {}),
                        // iz kalkulacije stiže product_master_id (tekst) — to NIJE id reda u bazi
                        // Iz kalkulacije stiže product_master_id (TEKST) — to NIJE id reda u bazi, pa ne sme u db_id
                        // (inače „Sačuvaj izmene" gađa pogrešno). Bez pronađene osnove: samo pravi INTEGER id, inače null (snima se kao nov).
                        db_id: izKalk ? ((Number.isInteger(nId) && nId > 0) ? nId : null) : (payload.product_id || t.db_id || null),
                        template_locked: true
                    };
                }
                setForm(next);
                setActiveTab(next.type || "folija");
                localStorage.removeItem("maropack_pending_template_edit");
                try { if (typeof window !== "undefined") window.__MAROPACK_PENDING_TEMPLATE__ = null; } catch (e) { }
                msg && msg(tpl._delimicnoUcitano
                    ? "Otvoren osnovni template (tip + naziv) — pune detalje nisam uspeo da povučem; proveri i dopuni."
                    : (payload.fromCalc
                        ? (baza ? "Podaci iz kalkulacije upisani u postojeći templejt „" + (next.naziv || "") + "“ — proveri i klikni Sačuvaj izmene" : "Podaci iz kalkulacije učitani u templejt")
                        : "Template učitan iz Product Master baze"),
                    tpl._delimicnoUcitano ? "err" : undefined);
            } catch (e) {
                msg && msg("Template nije učitan: " + (e?.message || e), "err");
            }
        })();
        return () => { ziv = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    async function saveTemplate(mode) {
        const record = makeTemplateRecord();
        if (!record.naziv) { msg && msg("Unesi naziv proizvoda", "err"); return; }
        // mode: "update" = upiši preko postojećeg; "new" = uvek napravi novi; undefined = auto
        try {
            const aktivni = record.data?.[record.tip] || {};
            const layers = aktivni.layers || [];
            // „Sačuvaj kao novi" → UVEK svež, jedinstven product_master_id (i QR), da se NE poklopi sa originalom.
            const productMasterId = (mode === "new")
                ? makeProductMasterIdFromTemplate({ ...record.data, _t: Date.now() })
                : (record.product_master_id || makeProductMasterIdFromTemplate(record.data));
            const templateId = (mode === "new") ? ('TPL-' + Date.now()) : (record.template_id || record.id || ('TPL-' + Date.now()));
            const payload = {
                tip: record.tip,
                naziv: record.naziv,
                kupac: record.kupac || null,
                sku: record.data?.sifra || null,
                status: "aktivan",
                sir: Number(record.data?.idealnaSirinaMaterijala || record.data?.dimenzijaSirina) || null,
                met: Number(record.data?.porucenaKolicina) || null,
                mats: layers,
                res: { template: record.data, operacije: record.operacije || [] },
                product_master_id: productMasterId,
                qr_token: productMasterId,
                template_id: templateId,
                template_version: record.template_version || "V1",
                operacije: record.operacije || inferTemplateOperations(record.data),
                materijali_struktura: layers,
                standardi: {
                    tip: record.tip,
                    kupac: record.kupac || null,
                    template_version: record.template_version || "V1",
                    record: { ...record, product_master_id: productMasterId, template_id: templateId },
                },
                datum: new Date().toLocaleDateString("sr-RS"),
            };

            // "new" → uvek insert (nov templejt, original ostaje).
            // "update" ili auto → update ako imamo db_id postojećeg, inače insert.
            let existingDbId = (mode === "new") ? null : (record.db_id || (typeof record.id === 'number' ? record.id : null));
            // ANTI-DUPLIKAT: ako nemamo numerički db_id (npr. proizvod učitan samo preko template_id,
            // ili ga je drugi korisnik u međuvremenu snimio), nađi POSTOJEĆI red po template_id i radi
            // UPDATE na njega — da izmena NE napravi nov red. To je bio uzrok duplikata kad dvoje rade.
            if (!existingDbId && mode !== "new" && templateId) {
                try {
                    const { data: pos } = await supabase.from("proizvodi").select("id").eq("template_id", templateId).order("id", { ascending: true }).limit(1);
                    if (pos && pos[0] && pos[0].id) existingDbId = pos[0].id;
                } catch (e) { /* ignore */ }
            }
            // product_master_id / qr_token / template_id su već tačni (svež za „new"), payload je kompletan.
            const payloadZaUpis = payload;
            // ROBUSTAN UPIS: ako tabela `proizvodi` nema neku kolonu, PostgREST odbije CEO upis i
            // templejt se NE sačuva. Izbacimo kolonu koju baza prijavi kao nepoznatu i pokušamo ponovo,
            // dok upis ne prođe. Ceo form ostaje u `res.template` i `standardi.record.data` (dva nosioca).
            let payloadR = { ...payloadZaUpis };
            let data = null, error = null;
            for (let i = 0; i < 25; i++) {
                const q = existingDbId
                    ? supabase.from("proizvodi").update(payloadR).eq("id", existingDbId).select()
                    : supabase.from("proizvodi").insert([payloadR]).select();
                const res = await q;
                error = res.error; data = res.data;
                if (!error) break;
                const poruka = [error.message, error.details, error.hint].filter(Boolean).join(" ");
                const jeDuplikat = /duplicate key|23505|unique/i.test(poruka);
                // (A) Kad NE pravimo baš nov proizvod: nađi POSTOJEĆI red (po template_id, pa po
                // product_master_id/QR) i uradi UPDATE umesto duplog insert-a — to je bio uzrok duplikata
                // kad dvoje rade ili kad je proizvod učitan samo preko template_id.
                if (jeDuplikat && !existingDbId && mode !== "new") {
                    try { if (templateId) { const { data: pos } = await supabase.from("proizvodi").select("id").eq("template_id", templateId).limit(1); if (pos && pos[0] && pos[0].id) { existingDbId = pos[0].id; continue; } } } catch (e) { }
                    try { if (payloadR.product_master_id) { const { data: pos } = await supabase.from("proizvodi").select("id").eq("product_master_id", payloadR.product_master_id).limit(1); if (pos && pos[0] && pos[0].id) { existingDbId = pos[0].id; continue; } } } catch (e) { }
                }
                // (B) Sudar QR-a (ux_proizvodi_qr): napravi SVEŽ jedinstven QR i probaj ponovo kao insert —
                // tako se nov proizvod sačuva, a tuđi (postojeći) proizvod se NE dira/pregazi.
                if (jeDuplikat && !existingDbId && /qr|proizvodi_qr/i.test(poruka)) {
                    const svez = 'PROD-' + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase();
                    payloadR = { ...payloadR, product_master_id: svez, qr_token: svez };
                    continue;
                }
                const m = poruka.match(/'([^']+)' column|column "([^"]+)"|the '([^']+)' column|find the '([^']+)'/i);
                const kol = m && (m[1] || m[2] || m[3] || m[4]);
                if (kol && Object.prototype.hasOwnProperty.call(payloadR, kol)) { delete payloadR[kol]; continue; }
                break;
            }
            if (error) throw error;
            // Osveži form sa novim/ažuriranim db_id da naredni "Sačuvaj izmene" ide na pravi red.
            const noviRed = Array.isArray(data) ? data[0] : data;
            if (noviRed && noviRed.id) {
                // Posle „Sačuvaj kao novi" form pokazuje na NOVI red (db_id + novi product_master_id),
                // da naredni „Sačuvaj izmene" ide na novi templejt, a ne na original.
                setForm(f => ({ ...f, db_id: noviRed.id, template_id: templateId, product_master_id: productMasterId, template_locked: true }));
            }
            msg && msg(mode === "new" ? "✓ Sačuvan NOVI templejt" : (existingDbId ? "✓ Izmene sačuvane" : "✓ Templejt sačuvan"));
            await loadTemplates();
            // Nove kombinacije materijala iz templejta -> trajno u material_master (deljeno)
            try {
                let dodato = 0;
                for (const l of layers) {
                    const vrsta = l?.vrsta || l?.tip;
                    if (!vrsta) continue;
                    const oznaka = l.oznaka_materijala || l.oznaka;
                    const debljina = l.debljina ?? l.deb;
                    if (masterHasCombo({ vrsta, oznaka, debljina })) continue;
                    const ok = await upsertMaterialToDb({
                        vrsta,
                        pod_vrsta: l.pod_vrsta,
                        oznaka,
                        debljina,
                        koeficijent: l.koeficijent ?? l.koef,
                        gsm: l.gm2 ?? l.gsm ?? l.tezina,
                        proizvodjac: l.proizvodjac || l.dobavljac,
                    });
                    if (ok) dodato++;
                }
                if (dodato) msg && msg(`Dodato u listu materijala: ${dodato} nov(ih)`, "ok");
            } catch (e) { /* nije kritično za čuvanje templejta */ }
            if (setDb) setDb(prev => ({ ...prev, proizvodi: data?.[0] ? [data[0], ...(prev?.proizvodi || [])] : (prev?.proizvodi || []) }));
            msg && msg("Template sačuvan u Product Master bazu (proizvodi)");
        } catch (e) {
            msg && msg("Template nije sačuvan u Product Master bazu: " + (e?.message || e), "err");
        }
    }

    function templateToCalculation(record) {
        const tpl = record?.data || form;
        const tip = record?.tip || tpl.type;
        const section = tpl[tip] || {};
        const naziv = record?.naziv || tpl.naziv || section.naziv || "Novi proizvod";
        const layers = section.layers || tpl.folija?.layers || [];
        const kolicina = tip === "kesa" ? Number(section.kolicina || 0) : tip === "spulna" ? Number(section.maxMetara || 0) : (tip === "tabak" || tip === "polucrevo") ? Number(section.kolicina || 0) : Number(section?.rezanje?.duzinaRolne || 0);
        return {
            id: "KAL-TPL-" + Date.now(),
            created_at: new Date().toISOString(),
            datum: new Date().toLocaleDateString("sr-RS"),
            tip,
            naziv,
            klijent: tpl.kupac || record?.kupac || "",
            kupac: tpl.kupac || record?.kupac || "",
            kolicina,
            status: "Draft iz template-a",
            verzija: 1,
            source_template_id: record?.template_id || record?.id || null,
            template_id: record?.template_id || record?.id || null,
            product_template_id: record?.template_id || record?.id || null,
            product_master_id: record?.product_master_id || tpl.product_master_id || makeProductMasterIdFromTemplate({ ...tpl, naziv }),
            template_version: record?.template_version || tpl.template_version || "V25",
            template_locked: true,
            operacije: record?.operacije || inferTemplateOperations(tpl),
            materijali: layers,
            mats: layers,
            osnovna_cena: 0,
            konacna_cena: 0,
            data: clone(tpl),
            template: clone(tpl),
            // ✅ V26: podaci za direktno punjenje pravog kalkulatora
            kalkulator_prefill: clone(tpl),
            napomena: "Kalkulacija kreirana iz Product Template Engine V26 — materijali i dimenzije se direktno mapiraju u kalkulator"
        };
    }

    async function createCalculationFromTemplate(record = null) {
        const sourceRecord = record || makeTemplateRecord();
        if (!sourceRecord.naziv) { msg && msg("Unesi naziv proizvoda pre kalkulacije", "err"); return; }
        const kal = templateToCalculation(sourceRecord);
        // localStorage hand-off za kalkulator + setDb (kao i pre)
        // VAŽNO: obriši zaostali "editKalkulacija" ključ — inače bi stara (sačuvana) kalkulacija
        // preotela prefill iz templejta (kalkulator učita nju umesto dimenzija iz templejta → falta 50, dužina 0).
        localStorage.removeItem("editKalkulacija");
        const kalSlim = stripBigData(kal);   // bez base64 slika — za localStorage (kalkulacija ih ne treba)
        let existing = [];
        try { existing = JSON.parse(localStorage.getItem("maropack_template_kalkulacije") || "[]"); } catch (e) { existing = []; }
        lsSetSafe("maropack_template_kalkulacije", [kalSlim, ...existing].slice(0, 20)); // drži samo poslednjih 20
        // PRENOS KROZ MEMORIJU (primarno) — radi i kad je localStorage PUN; localStorage ostaje kao rezerva.
        try { if (typeof window !== "undefined") window.__MAROPACK_PENDING_CALC__ = kalSlim; } catch (e) { }
        lsSetSafe("maropack_pending_template_calculation", kalSlim);
        if (setDb) setDb(prev => ({ ...prev, kalkulacije: [kal, ...(prev?.kalkulacije || [])] }));
        // u bazu: tabela kalkulacije (slojevi iz templejta -> materijali_struktura, ceo form -> data)
        try {
            const { data, error } = await supabase.from("kalkulacije").insert([{
                tip: kal.tip,
                naziv: kal.naziv,
                klijent: kal.klijent || null,
                data: kal.data,
                materijali_struktura: kal.materijali || [],
                kolicina: Number(kal.kolicina) || null,
                osnovna_cena: 0,
                konacna_cena: 0,
                verzija: 1,
                status: "draft_template",
                product_master_id: kal.product_master_id || null,
                template_id: kal.template_id || null,
                template_version: kal.template_version || null,
                operacije: kal.operacije || [],
            }]).select();
            if (error) throw error;
            const novId = data && data[0] && data[0].id;
            if (novId) {
                const kalId = { ...kalSlim, kalkulacija_id: novId, db_id: novId };
                try { if (typeof window !== "undefined") window.__MAROPACK_PENDING_CALC__ = kalId; } catch (e) { }
                lsSetSafe("maropack_pending_template_calculation", kalId);
            }
            msg && msg("Kalkulacija sačuvana u bazu i otvorena u kalkulatoru");
        } catch (e) {
            msg && msg("Kalkulacija nije sačuvana u bazu: " + (e?.message || e), "err");
        }
        const targetPage = kal.tip === "folija" ? "kalk_folija" : kal.tip === "kesa" ? "kalk_kesa" : kal.tip === "tabak" ? "kalk_tabak" : kal.tip === "polucrevo" ? "kalk_polucrevo" : "kalk_spulna";
        setPage && setPage(targetPage);
    }

    async function createOfferDraft(record = null) {
        const sourceForm = record?.data || form;
        const sourceActiveData = sourceForm[sourceForm.type] || {};
        const naziv = record?.naziv || sourceForm.naziv || sourceActiveData.naziv || "Novi proizvod";
        const broj = "PON-" + new Date().getFullYear() + "-" + Math.floor(Math.random() * 9000 + 1000);
        const kol = sourceForm.type === "kesa" ? sourceForm.kesa?.kolicina : sourceForm.type === "spulna" ? sourceForm.spulna?.maxMetara : sourceForm.folija?.rezanje?.duzinaRolne;
        const layers = sourceActiveData.layers || [];
        const ponuda = {
            id: "PON-TPL-" + Date.now(), broj,
            datum: new Date().toLocaleDateString("sr-RS"), kupac: sourceForm.kupac || record?.kupac || "", naziv, tip: sourceForm.type, status: "Draft iz template-a", product_master_id: record?.product_master_id || sourceForm.product_master_id || makeProductMasterIdFromTemplate(sourceForm), template_id: record?.template_id || record?.id || null, product_template_id: record?.template_id || record?.id || null, template_version: record?.template_version || sourceForm.template_version || "V25", template_locked: true, operacije: inferTemplateOperations(sourceForm), template: clone(sourceForm),
            kol, nap: "Kreirano iz Product Template Engine"
        };
        const existing = JSON.parse(localStorage.getItem("maropack_template_ponude") || "[]");
        localStorage.setItem("maropack_template_ponude", JSON.stringify([ponuda, ...existing]));
        // u bazu: tabela ponude (struktura/mats = slojevi)
        try {
            const { error } = await supabase.from("ponude").insert([{
                broj,
                datum: ponuda.datum,
                kupac: ponuda.kupac || "—",
                naziv,
                proizvod: naziv,
                tip: sourceForm.type,
                kol: Number(kol) || null,
                kolicina: Number(kol) || null,
                struktura: layers,
                mats: layers,
                status: "draft_template",
                nap: ponuda.nap,
                product_master_id: ponuda.product_master_id || null,
                template_id: ponuda.template_id || null,
                template_version: ponuda.template_version || null,
                res: { template: clone(sourceForm), operacije: ponuda.operacije || [] },
            }]);
            if (error) throw error;
            msg && msg("Draft ponuda sačuvana u bazu");
        } catch (e) {
            msg && msg("Draft ponuda nije sačuvana u bazu: " + (e?.message || e), "err");
        }
        setPage && setPage("ponude");
    }

    function aiPrompt() {
        const naziv = form.naziv || activeData.naziv || "proizvod";
        const prompt = `Napravi kalkulaciju, ponudu i master nalog za ${naziv}. Tip: ${form.type}. Kupac: ${form.kupac || "nije definisan"}. Koristi V21 product template: materijali, KPDF/perforacija, finalna rolna/crtež kese/špulna dimenzije.`;
        localStorage.setItem("maropack_ai_prefill_prompt", prompt);
        msg && msg("AI prompt pripremljen");
        setPage && setPage("ai_workflow");
    }

    return <div style={{ padding: 18, background: "#f1f5f9", minHeight: "100vh" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
            <div>
                <h2 style={{ margin: 0, fontSize: 24, color: "#0f172a", fontWeight: 950 }}>📦 {t("tmpl.engine_naslov")}</h2>
                <div style={{ color: "#64748b", fontSize: 13 }}>Centralna baza proizvoda za folije, kese i špulne — V26 Real Template Mapping → Kalkulacija → Ponuda → Master nalog — kalkulacija, ponuda, nalozi, QC i AI koriste isti template.</div>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
                <button onClick={generisiNalogeMaterijal} title="Kreira master + operativne naloge, dobija broj, pa otvara izbor rolni"
                    style={{ background: "#059669", color: "#fff", border: "none", borderRadius: 10, padding: "10px 16px", fontWeight: 900, cursor: "pointer" }}>⚡ Kreiraj naloge</button>
                <button onClick={() => saveTemplate(form.db_id ? "update" : "new")} style={{ background: GREEN, color: "#fff", border: "none", borderRadius: 10, padding: "10px 16px", fontWeight: 900, cursor: "pointer" }}>💾 {form.db_id ? "Sačuvaj izmene" : "Sačuvaj templejt"}</button>
                <button onClick={() => stampajTemplejtA4(form)} title="Odštampaj tehnički list templejta na A4 (folija, kesa, špulna, tabak, polucrevo)" style={{ background: "#0f766e", color: "#fff", border: "none", borderRadius: 10, padding: "10px 16px", fontWeight: 900, cursor: "pointer" }}>🖨️ Štampaj A4</button>
                {form.db_id ? <button onClick={() => saveTemplate("new")} style={{ background: "#7c3aed", color: "#fff", border: "none", borderRadius: 10, padding: "10px 16px", fontWeight: 900, cursor: "pointer" }}>➕ Sačuvaj kao novi</button> : null}
                <button onClick={createOfferDraft} style={{ background: BLUE, color: "#fff", border: "none", borderRadius: 10, padding: "10px 16px", fontWeight: 900, cursor: "pointer" }}>📄 {t("tmpl.ponuda_iz_template")}</button>
                <button onClick={aiPrompt} style={{ background: "#7c3aed", color: "#fff", border: "none", borderRadius: 10, padding: "10px 16px", fontWeight: 900, cursor: "pointer" }}>🤖 {t("tmpl.ai_workflow")}</button>
            </div>
        </div>

        <div style={{ display: "flex", gap: 8, marginBottom: 14 }}>
            <ToggleButton active={form.type === "folija"} onClick={() => setType("folija")}>🎞️ {t("tmpl.folija")}</ToggleButton>
            <ToggleButton active={form.type === "kesa"} onClick={() => setType("kesa")}>🛍️ {t("tmpl.kesa")}</ToggleButton>
            <ToggleButton active={form.type === "spulna"} onClick={() => setType("spulna")}>🧵 {t("tmpl.spulna")}</ToggleButton>
            <ToggleButton active={form.type === "tabak"} onClick={() => setType("tabak")}>📄 Tabak</ToggleButton>
            <ToggleButton active={form.type === "polucrevo"} onClick={() => setType("polucrevo")}>➰ Polucrevo</ToggleButton>
        </div>

        {/* TOK PROIZVODNJE (FAZE) — SAMO INFORMATIVNO, na vrhu, uvek vidljivo, snima se uz templejt */}
        <Section title="🏭 Tok proizvodnje (faze)" color="#0d9488">
            <div style={{ fontSize: 12, color: "#64748b", marginBottom: 12 }}>
                Samo informativno — redosled faza kroz koje proizvod prolazi. Snima se uz templejt i uvek se vidi kad ga otvoriš. Ne utiče na naloge.
            </div>

            {/* TOK — stepper */}
            <div style={{ background: "linear-gradient(135deg,#f0fdfa,#ecfeff)", border: "1px solid #99f6e4", borderRadius: 14, padding: "16px 16px", marginBottom: 14 }}>
                {(form.faze || []).length === 0
                    ? <div style={{ color: "#64748b", fontSize: 12.5, fontStyle: "italic" }}>Nema unetih faza — dodaj ih dugmićima ispod.</div>
                    : <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 2 }}>
                        {(form.faze || []).map((f, i) => (
                            <span key={i} style={{ display: "inline-flex", alignItems: "center" }}>
                                {i > 0 && <span style={{ color: "#2dd4bf", fontWeight: 900, fontSize: 18, margin: "0 7px" }}>→</span>}
                                <span style={{ display: "inline-flex", alignItems: "center", gap: 8, background: "#fff", border: "1px solid #5eead4", borderRadius: 12, padding: "6px 10px 6px 6px", boxShadow: "0 1px 3px rgba(13,148,136,.15)", fontWeight: 800, fontSize: 13, color: "#0f172a" }}>
                                    <span style={{ width: 22, height: 22, borderRadius: 999, background: "linear-gradient(135deg,#14b8a6,#0d9488)", color: "#fff", display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 11, fontWeight: 900, flexShrink: 0 }}>{i + 1}</span>
                                    <span style={{ fontSize: 15 }}>{fazaIkona(f)}</span>
                                    <span>{f}</span>
                                    <span onClick={() => update("faze", (form.faze || []).filter((_, j) => j !== i))} title="Ukloni" style={{ marginLeft: 2, width: 18, height: 18, borderRadius: 999, background: "#f1f5f9", color: "#94a3b8", display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 13, fontWeight: 900, cursor: "pointer", lineHeight: 1 }}>×</span>
                                </span>
                            </span>
                        ))}
                    </div>}
                {(form.faze || []).length > 0 &&
                    <div style={{ marginTop: 12 }}>
                        <button onClick={() => update("faze", [])} style={{ border: "1px solid #e2e8f0", background: "#fff", color: "#64748b", borderRadius: 8, padding: "5px 12px", fontWeight: 700, fontSize: 11, cursor: "pointer" }}>🗑 Obriši sve</button>
                    </div>}
            </div>

            {/* DODAJ FAZU */}
            <div style={{ fontSize: 10.5, fontWeight: 800, color: "#64748b", textTransform: "uppercase", letterSpacing: 0.6, marginBottom: 8 }}>Dodaj fazu</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 7 }}>
                {FAZE_SVE.map((f) => (
                    <button key={f} onClick={() => update("faze", [...(form.faze || []), f])} style={{ display: "inline-flex", alignItems: "center", gap: 7, border: "1px solid #cbd5e1", background: "#fff", color: "#334155", borderRadius: 10, padding: "7px 12px", fontWeight: 700, fontSize: 12.5, cursor: "pointer" }}>
                        <span style={{ fontSize: 14 }}>{fazaIkona(f)}</span>{f}
                        <span style={{ color: "#0d9488", fontWeight: 900, fontSize: 15 }}>+</span>
                    </button>
                ))}
            </div>

            {/* DRUGA FAZA */}
            <div style={{ display: "flex", gap: 7, marginTop: 10, maxWidth: 400 }}>
                <input value={fazaCustom} onChange={e => setFazaCustom(e.target.value)} onKeyDown={e => { if (e.key === "Enter") { const v = fazaCustom.trim(); if (v) { update("faze", [...(form.faze || []), v]); setFazaCustom(""); } } }} placeholder="Druga faza (upiši pa Enter)…" style={{ flex: 1, border: "1px solid #cbd5e1", borderRadius: 10, padding: "8px 12px", fontSize: 12.5, boxSizing: "border-box" }} />
                <button onClick={() => { const v = fazaCustom.trim(); if (v) { update("faze", [...(form.faze || []), v]); setFazaCustom(""); } }} style={{ border: "none", background: "linear-gradient(135deg,#14b8a6,#0d9488)", color: "#fff", borderRadius: 10, padding: "8px 16px", fontWeight: 800, fontSize: 12.5, cursor: "pointer" }}>Dodaj</button>
            </div>
        </Section>

        <Section title={t("tmpl.osnovni")} color={GREEN}>
            {/* Red 1 — Identifikacija */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0,1fr))", gap: 12, marginBottom: 12 }}>
                <Input label={t("tmpl.sifra")} value={form.sifra} onChange={v => update("sifra", v)} placeholder="interni kod" />
                <Input label={t("tmpl.kupac")} value={form.kupac} onChange={v => update("kupac", v)} placeholder="npr. Medomix" />
                <Input label={t("tmpl.naziv")} value={form.naziv} onChange={v => update("naziv", v)} placeholder="npr. MPML Crux Magnezijum 3g" />
                <Select label={t("tmpl.tip_proizvoda")} value={form.type} onChange={setType} options={["folija", "kesa", "spulna", "tabak", "polucrevo"]} />
            </div>
            {/* Broj naloga iz PIS-a — prolazi kroz svaku operaciju (prikazuje se ispod naslova naloga) */}
            <div style={{ marginBottom: 12 }}>
                <Input label="📋 Broj naloga iz PIS-a" value={form.pisBroj} onChange={v => update("pisBroj", v)} placeholder="npr. PIS-2026-12345" />
            </div>
            {/* Broj porudžbine + Datum isporuke + Nedelja isporuke — zajednička polja (folija/kesa/špulna); idu u nalog */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0,1fr))", gap: 12, marginBottom: 12 }}>
                <Input label="🧾 Broj porudžbine" value={form.brojPorudzbine} onChange={v => update("brojPorudzbine", v)} placeholder="npr. POR-2026-00123" />
                <div>
                    <label style={labelStyle()}>📅 Datum isporuke (rok)</label>
                    <input type="date" style={fieldStyle()} value={form.datumIsporuke || ""} onChange={e => update("datumIsporuke", e.target.value)} />
                </div>
                <div>
                    <label style={labelStyle()}>🗓️ Nedelja isporuke (KW)</label>
                    <input type="text" style={fieldStyle()} value={form.nedeljaIsporuke || ""} placeholder="npr. KW 48" onChange={e => update("nedeljaIsporuke", e.target.value)} />
                    {isoKWBroj(form.datumIsporuke) ? (
                        <div style={{ fontSize: 10, color: "#64748b", marginTop: 4, fontWeight: 700 }}>
                            Iz datuma: KW {isoKWBroj(form.datumIsporuke)}
                            <span onClick={() => update("nedeljaIsporuke", "KW " + isoKWBroj(form.datumIsporuke))} style={{ marginLeft: 8, color: BLUE, fontWeight: 900, cursor: "pointer", textDecoration: "underline" }}>preuzmi</span>
                        </div>
                    ) : null}
                </div>
            </div>
            {/* PRODAJNA CENA — vrednost naloga na Dashboardu (jedinica zavisi od tipa) */}
            <div style={{ marginBottom: 12, padding: "10px 12px", border: "1px solid #bbf7d0", background: "#f0fdf4", borderRadius: 10 }}>
                <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 10, alignItems: "end" }}>
                    <div>
                        <label style={labelStyle()}>💶 Prodajna cena proizvoda</label>
                        <div style={{ display: "flex", gap: 6 }}>
                            <input type="number" value={form.prodajnaCena || ""} placeholder="npr. 2.90"
                                onChange={e => update("prodajnaCena", e.target.value)} style={{ ...fieldStyle(), flex: 1 }} />
                            <select value={form.prodajnaJedinica || prodajnaJedinicaZaTip(form.type)} onChange={e => update("prodajnaJedinica", e.target.value)}
                                style={{ ...fieldStyle(), width: 120, fontWeight: 900, color: GREEN, background: "#dcfce7", cursor: "pointer" }}>
                                {(form.type === "kesa" ? [["1000kom", "€ / 1000 kom"]]
                                    : form.type === "tabak" ? [["1000kom", "€ / 1000 kom"], ["kom", "€ / kom"]]
                                        : form.type === "spulna" ? [["m2", "€ / m²"], ["spulna", "€ / špulni"], ["1000m", "€ / 1000 m"]]
                                            : [["m", "€ / m"], ["kg", "€ / kg"], ["1000m", "€ / 1000 m"]]).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                            </select>
                        </div>
                    </div>
                    <div style={{ textAlign: "right", minWidth: 150 }}>
                        <div style={{ fontSize: 10, fontWeight: 800, color: "#15803d", textTransform: "uppercase" }}>Vrednost naloga</div>
                        <div style={{ fontSize: 20, fontWeight: 950, color: "#15803d" }}>€ {Math.round(izracunajVrednostNaloga(form).vrednost).toLocaleString("sr-RS")}</div>
                    </div>
                </div>
                <div style={{ fontSize: 10, color: "#64748b", marginTop: 5, fontWeight: 700 }}>
                    Cena × poručena količina (automatska konverzija jedinica). Snima se na nalog i sabira na Dashboardu („Vrednost naloga").
                </div>
            </div>
            {/* Svrha proizvoda — za šta se koristi (AI i ručna pretraga) */}
            <div style={{ marginBottom: 12 }}>
                <Input label="🎯 Svrha proizvoda (za šta se koristi)" value={form.svrha} onChange={v => update("svrha", v)} placeholder="npr. folija za posudu PE · duplex za sir · kesa za kafu doypack · triplex za paštetu" />
            </div>
            {/* Red 2 — Količina + dimenzije: SAMO folija. Kesa i špulna imaju svoju „Poručenu količinu" dole
                (kesa → kesa.kolicina, špulna → spulna.kolicina u m²/kom/kg/m koja jedina računa materijal). */}
            {form.type === "folija" && (
                <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0,1fr))", gap: 12, marginBottom: 12 }}>
                    <div>
                        <label style={labelStyle()}>{t("tmpl.porucena_kolicina")}</label>
                        <div style={{ display: "flex", gap: 6 }}>
                            <input type="number" value={form.porucenaKolicina || ""} placeholder="npr. 50000"
                                onChange={e => update("porucenaKolicina", e.target.value)} style={{ ...fieldStyle(), flex: 1 }} />
                            <select value={form.jedinicaUnosa || "m"} onChange={e => update("jedinicaUnosa", e.target.value)}
                                style={{ ...fieldStyle(), width: 82, fontWeight: 900, color: BLUE, background: "#eff6ff", cursor: "pointer" }}>
                                <option value="m">m</option>
                                <option value="kom">kom</option>
                                <option value="kg">kg</option>
                            </select>
                        </div>
                        <div style={{ fontSize: 10, color: "#64748b", marginTop: 4, fontWeight: 700 }}>
                            {form.jedinicaUnosa === "kom" ? "broj komada (etiketa/kesica)"
                                : form.jedinicaUnosa === "kg" ? "ukupna kilaža svih slojeva"
                                    : "metri GOTOVE trake"}
                        </div>
                    </div>
                    <div>
                        <label style={labelStyle()}>Dodatak / škart (%)</label>
                        <input type="number" value={form.folijaSkart ?? ""} placeholder="5"
                            onChange={e => update("folijaSkart", e.target.value)}
                            style={{ ...fieldStyle(), fontWeight: 900, color: "#059669", background: "#f0fdf4" }} />
                        <div style={{ fontSize: 10, color: "#64748b", marginTop: 4, fontWeight: 700 }}>dodaje se na matičnu rolnu (podrazumevano 5%)</div>
                    </div>
                    {(() => {
                        const ob = folijaObracun(form);
                        return <div>
                            <label style={labelStyle()}>Matična rolna +{ob.skartPct}% (auto)</label>
                            <input readOnly value={ob.metriMatPlus ? `${ob.metriMatPlus.toLocaleString("sr-RS")} m` : "—"}
                                style={{ ...fieldStyle(), background: "#f0fdf4", color: "#059669", fontWeight: 900, cursor: "default" }} />
                            <div style={{ fontSize: 10, color: "#059669", marginTop: 4, fontWeight: 800 }}>
                                {ob.N > 1 ? `${ob.N} traka → matična je ${ob.N}× kraća` : "1 traka"}
                            </div>
                        </div>;
                    })()}
                    <div>
                        <label style={labelStyle()}>Dimenzija — širina (mm)</label>
                        <input type="number" value={form.dimenzijaSirina || ""} placeholder="npr. 85"
                            onChange={e => update("dimenzijaSirina", e.target.value)} style={fieldStyle()} />
                    </div>
                    <div>
                        <label style={labelStyle()}>Dimenzija — dužina (mm) — jedne rolne</label>
                        <input type="number" value={form.dimenzijaDuzina || ""} placeholder="npr. 110"
                            onChange={e => update("dimenzijaDuzina", e.target.value)} style={fieldStyle()} />
                    </div>
                </div>
            )}
            {/* Red 3 — Materijal + napomena */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 2fr", gap: 12, marginBottom: 12 }}>
                <Input label={t("tmpl.idealna_sirina")} value={form.idealnaSirinaMaterijala}
                    onChange={v => update("idealnaSirinaMaterijala", v)} placeholder="npr. 750" />
                <Input label="Formatna širina (mm)" value={form.formatnaSirina}
                    onChange={v => update("formatnaSirina", v)} placeholder="npr. 500 — na koliko se seče matična (prazno = bez formatiranja)" />
                <TextArea label="Napomena" value={form.napomena || ""} onChange={v => update("napomena", v)} placeholder="interna napomena..." />
            </div>
            {/* Korona tretman — folija (provlači se na SVE naloge) */}
            {form.type === "folija" && (
                <div style={{ display: "grid", gridTemplateColumns: "1fr 2fr", gap: 12, marginBottom: 12 }}>
                    <Input label="🔆 Korona tretman" value={form.koronaTretman || ""}
                        onChange={v => update("koronaTretman", v)} placeholder="npr. 38 dyne, obe strane" />
                    <Input label="Napomena za korona tretman" value={form.koronaNapomena || ""}
                        onChange={v => update("koronaNapomena", v)} placeholder="napomena za korona tretman — ide na sve naloge" />
                </div>
            )}
            {/* AUTO KALKULACIJA — FOLIJA (poštuje broj traka, radi za kom/kg/m) */}
            {form.type === "folija" && (() => {
                const ob = folijaObracun(form);
                if (!ob.slojevi.length || (!ob.kom && !ob.metriMat)) return null;
                const Box = ({ l, v, hi, sub }) => (
                    <div style={{ background: "#fff", border: `1px solid ${hi ? "#86efac" : "#bbf7d0"}`, borderLeft: hi ? "5px solid #059669" : undefined, borderRadius: 10, padding: "10px 12px" }}>
                        <div style={{ fontSize: 10, color: "#64748b", fontWeight: 900, textTransform: "uppercase" }}>{l}</div>
                        <div style={{ fontSize: hi ? 20 : 16, fontWeight: 950, color: hi ? "#059669" : "#2446b8" }}>{v}</div>
                        {sub && <div style={{ fontSize: 10, color: "#94a3b8", fontWeight: 700 }}>{sub}</div>}
                    </div>
                );
                const fmt = (x) => Number(x || 0).toLocaleString("sr-RS");
                return (
                    <div style={{ background: "#f0fdf4", border: "1px solid #059669", borderRadius: 12, padding: "14px 16px", marginTop: 4 }}>
                        <div style={{ fontWeight: 950, color: "#059669", fontSize: 13, marginBottom: 10 }}>
                            📊 Auto kalkulacija — unos u <span style={{ textTransform: "uppercase" }}>{form.jedinicaUnosa || "m"}</span>
                        </div>
                        {ob.greske.length > 0 && (
                            <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 8, padding: "8px 10px", marginBottom: 10, color: RED, fontSize: 12, fontWeight: 800 }}>
                                {ob.greske.map((g, i) => <div key={i}>⚠ {g}</div>)}
                            </div>
                        )}
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0,1fr))", gap: 10, marginBottom: 10 }}>
                            <Box l="Komada" v={fmt(ob.kom)} sub={ob.N > 1 ? `${fmt(ob.komPoTraci)} po traci × ${ob.N}` : null} />
                            <Box l="Metri trake" v={`${fmt(ob.metriTrake)} m`} sub={`korak ${(ob.korakM * 1000).toFixed(0)} mm`} />
                            <Box l="Broj traka" v={ob.N} sub={ob.trakaMm ? `${ob.trakaMm} mm · otpad ${ob.otpadMm.toFixed(0)} mm` : null} />
                            <Box l="Ukupno g/m²" v={ob.totalGm2.toFixed(1)} sub={`${ob.sirMatMm} mm širina`} />
                        </div>
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0,1fr))", gap: 10, marginBottom: 10 }}>
                            <Box l="Matična rolna (neto)" v={`${fmt(ob.metriMat)} m`} />
                            <Box l={`Matična rolna +${ob.skartPct}%`} v={`${fmt(ob.metriMatPlus)} m`} hi sub="← ovo se skida iz magacina" />
                            <Box l="UKUPNO KG" v={`${fmt(ob.kgUkupno)} kg`} hi sub={`${fmt(ob.m2)} m²`} />
                        </div>
                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                            {ob.slojevi.map((s, i) => (
                                <div key={i} style={{ background: "#fff", border: "1px solid #d1fae5", borderRadius: 8, padding: "7px 12px", fontSize: 12 }}>
                                    <span style={{ fontWeight: 950 }}>{s.naziv}</span>
                                    <span style={{ color: "#64748b", marginLeft: 8 }}>{s.gm2} g/m²</span>
                                    <span style={{ color: "#059669", fontWeight: 900, marginLeft: 8 }}>→ {fmt(s.kg)} kg</span>
                                    <span style={{ color: "#2446b8", fontWeight: 900, marginLeft: 8 }}>/ {fmt(s.metara)} m</span>
                                </div>
                            ))}
                        </div>
                    </div>
                );
            })()}

            {/* AUTO KALKULACIJA — SAMO kesa (stara logika). Špulna ima svoju 🧵 auto-kalkulaciju dole
                koja čita spulna.kolicina; ovaj blok je čitao porucenaKolicina i pravio duplu kalkulaciju. */}
            {form.type === "kesa" && (() => {
                const kol = Math.ceil(Number(form.porucenaKolicina || 0) * 1.05);
                const layers = form.type === "kesa" ? (form.kesa?.layers || []) : (form.spulna?.layers || []);
                const validLayers = layers.filter(l => Number(l.gm2 || l.tezina || l.tezinaGm2 || 0) > 0);
                if (!kol || !validLayers.length) return null;
                const totalGm2 = validLayers.reduce((a, l) => a + Number(l.gm2 || l.tezina || l.tezinaGm2 || 0), 0);
                const sirinaM = Number(form.dimenzijaSirina || form.idealnaSirinaMaterijala || form.folija?.rezanje?.sirinaMaterijala || 0) / 1000;
                const kgUkupno = sirinaM > 0 ? (totalGm2 * sirinaM * kol / 1000).toFixed(1) : null;
                return (
                    <div style={{ background: "#f0fdf4", border: "1px solid #059669", borderRadius: 12, padding: "14px 16px", marginTop: 4 }}>
                        <div style={{ fontWeight: 950, color: "#059669", fontSize: 13, marginBottom: 10 }}>📊 Auto kalkulacija — materijal potreban za narudžbu</div>
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(5, minmax(0,1fr))", gap: 10, marginBottom: validLayers.length > 0 ? 10 : 0 }}>
                            <div style={{ background: "#fff", border: "1px solid #bbf7d0", borderRadius: 10, padding: "10px 12px" }}>
                                <div style={{ fontSize: 10, color: "#64748b", fontWeight: 900, textTransform: "uppercase" }}>Poručeno</div>
                                <div style={{ fontSize: 16, fontWeight: 950, color: "#2446b8" }}>{Number(form.porucenaKolicina || 0).toLocaleString("sr-RS")} m</div>
                            </div>
                            <div style={{ background: "#fff", border: "1px solid #bbf7d0", borderRadius: 10, padding: "10px 12px" }}>
                                <div style={{ fontSize: 10, color: "#64748b", fontWeight: 900, textTransform: "uppercase" }}>+5% za rad</div>
                                <div style={{ fontSize: 16, fontWeight: 950, color: "#059669" }}>{kol.toLocaleString("sr-RS")} m</div>
                            </div>
                            <div style={{ background: "#fff", border: "1px solid #bbf7d0", borderRadius: 10, padding: "10px 12px" }}>
                                <div style={{ fontSize: 10, color: "#64748b", fontWeight: 900, textTransform: "uppercase" }}>{t("tmpl.ukupno_gm2")}</div>
                                <div style={{ fontSize: 16, fontWeight: 950, color: "#2446b8" }}>{totalGm2.toFixed(1)} g/m²</div>
                            </div>
                            {sirinaM > 0 && <div style={{ background: "#fff", border: "1px solid #bbf7d0", borderRadius: 10, padding: "10px 12px" }}>
                                <div style={{ fontSize: 10, color: "#64748b", fontWeight: 900, textTransform: "uppercase" }}>Širina mat.</div>
                                <div style={{ fontSize: 16, fontWeight: 950, color: "#2446b8" }}>{(sirinaM * 1000).toFixed(0)} mm</div>
                            </div>}
                            {kgUkupno && <div style={{ background: "#fff", border: "1px solid #86efac", borderLeft: "5px solid #059669", borderRadius: 10, padding: "10px 12px" }}>
                                <div style={{ fontSize: 10, color: "#064e3b", fontWeight: 900, textTransform: "uppercase" }}>UKUPNO KG</div>
                                <div style={{ fontSize: 20, fontWeight: 950, color: "#059669" }}>{Number(kgUkupno).toLocaleString("sr-RS")} kg</div>
                            </div>}
                        </div>
                        {validLayers.length > 0 && <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                            {validLayers.map((l, i) => {
                                const gm2 = Number(l.gm2 || l.tezina || l.tezinaGm2 || 0);
                                const kgSloj = sirinaM > 0 ? (gm2 * sirinaM * kol / 1000).toFixed(1) : null;
                                return <div key={i} style={{ background: "#fff", border: "1px solid #d1fae5", borderRadius: 8, padding: "7px 12px", fontSize: 12 }}>
                                    <span style={{ fontWeight: 950 }}>{l.material || l.materijal || l.nazivMaterijala || `Sloj ${i + 1}`}</span>
                                    <span style={{ color: "#64748b", marginLeft: 8 }}>{gm2} g/m²</span>
                                    {kgSloj && <span style={{ color: "#059669", fontWeight: 900, marginLeft: 8 }}>→ {kgSloj} kg</span>}
                                    <span style={{ color: "#2446b8", fontWeight: 900, marginLeft: 8 }}>/ {kol.toLocaleString("sr-RS")} m</span>
                                </div>;
                            })}
                        </div>}
                    </div>
                );
            })()}
        </Section>

        {form.type === "folija" && (
            <>
                <Section title={t("tmpl.materijali")} color={BLUE}>
                    <MaterialLayersOneRowTable
                        title={t("tmpl.materijali_folije")}
                        layers={form.folija.layers || []}
                        showKg
                        showMetara
                        showCena
                        idealnaSirina={form.idealnaSirinaMaterijala || form.folija?.rezanje?.sirinaMaterijala || ""}
                        porucenaKolicina={folijaObracun(form).metriMat || ""}
                        onAdd={() => addLayer("folija")}
                        onRemove={(i) => removeLayer("folija", i)}
                        onPatch={(i, patch) => {
                            Object.entries(patch).forEach(([key, value]) => updateLayer("folija", i, key, value));
                        }}
                    />
                    <div style={{ marginTop: 10 }}>
                        <TextArea label="📝 Napomena (materijal) — ide na nalog za materijal" value={form.folija.materijalNapomena || ""} onChange={v => update("folija.materijalNapomena", v)} placeholder="napomena za pripremu materijala..." />
                    </div>
                </Section>

                {/* ČEKBOKS: režim „formati" — reže matičnu na više formata + perforacija po formatu */}
                <Section title="✂️ Formati (rezanje + perforacija iz matične rolne)" color="#0f766e">
                    <label style={{ display: "flex", alignItems: "center", gap: 10, fontWeight: 800, color: "#0f766e", cursor: "pointer", marginBottom: form.folija.formatiRezim ? 14 : 0 }}>
                        <input type="checkbox" checked={!!form.folija.formatiRezim}
                            onChange={e => update("folija.formatiRezim", e.target.checked)}
                            style={{ width: 20, height: 20, accentColor: "#0f766e" }} />
                        Ovaj proizvod je rezanje na formate (bez štampe/kaширanja) — matična rolna → više užih formata + perforacija
                    </label>
                    {form.folija.formatiRezim && (
                        <>
                            <label style={{ display: "flex", alignItems: "center", gap: 10, fontWeight: 800, color: "#1d4ed8", cursor: "pointer", margin: "4px 0 12px" }}>
                                <input type="checkbox" checked={!!form.folija.formatiStampa}
                                    onChange={e => update("folija.formatiStampa", e.target.checked)}
                                    style={{ width: 20, height: 20, accentColor: "#1d4ed8" }} />
                                🖨️ Ovaj format se i štampa — napravi i nalog za štampu
                            </label>
                            <div style={{ fontSize: 12, color: "#64748b", margin: "0 0 12px" }}>
                                Materijal matične rolne uzmi iz sekcije „Materijali" iznad (prvi red). Formati i perforacija su ispod.
                                {form.folija.formatiStampa ? " Pošto se štampa, popuni i parametre štampanja (odmah ispod)." : " Štampa/lakiranje/kaширanje su sakriveni jer se ne rade."}
                            </div>
                            <FormatiFolije formati={form.folija.formati || []} onChange={v => update("folija.formati", v)} />
                        </>
                    )}
                </Section>

                {/* Parametri štampanja — vidljivi i u „formati" režimu kad je označeno da se format štampa. */}
                {form.folija.formatiRezim && form.folija.formatiStampa && (
                    <Section title={t("tmpl.stampa_param")} color={BLUE}>
                        <Grid cols={4}>
                            {Object.keys(form.folija.stampa).filter(k => k !== "dizajn" && k !== "boje" && k !== "napomena" && k !== "viseDizajna" && k !== "sirinaStampe").map(k => (
                                <Input key={k} label={k} value={form.folija.stampa[k]} onChange={v => update(`folija.stampa.${k}`, v)} />
                            ))}
                        </Grid>
                        <div style={{ marginTop: 10 }}>
                            <TextArea label="📝 Napomena (štampa) — ide na nalog za štampu" value={form.folija.stampa.napomena || ""} onChange={v => update("folija.stampa.napomena", v)} placeholder="napomena za štampu..." />
                        </div>
                        <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px dashed #e2e8f0" }}>
                            <Input label="Širina štampe (mm) — za potrošnju boje" value={form.folija.stampa.sirinaStampe || ""} onChange={v => update("folija.stampa.sirinaStampe", v)} placeholder="prazno = cela širina materijala (montaža/pomeren motiv: upiši stvarnu)" />
                        </div>
                        <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px dashed #e2e8f0" }}>
                            <BojeStampeEditor value={form.folija.stampa.boje} onChange={v => update("folija.stampa.boje", v)}
                                kontekst={{
                                    sirinaStampe: form.folija.stampa.sirinaStampe,
                                    sirinaMat: form.folija.sirinaMaterijala || form.idealnaSirinaMaterijala,
                                    gm2Sum: (() => { const Lg = (form.folija.layers || []); const sel = Lg.filter(l => l.stampa); const base = sel.length ? sel : (Lg.length ? [Lg[0]] : []); return base.reduce((a, l) => a + (bojeNum(l.gm2 ?? l.tezina ?? l.tezinaGm2) || (bojeNum(l.debljina) * bojeNum(l.koeficijent))), 0); })(),
                                    kolicinaM: (() => { try { return folijaObracun(form).metriMat || 0; } catch (e) { return 0; } })(),
                                    cene: form.folija.stampa.ceneBoje, trosak: form.folija.stampa.trosakBoje
                                }}
                                onMeta={(m) => { if (m.ceneBoje !== undefined) update("folija.stampa.ceneBoje", m.ceneBoje); if (m.trosakBoje !== undefined) update("folija.stampa.trosakBoje", m.trosakBoje); }} />
                        </div>
                        <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px dashed #e2e8f0" }}>
                            <div style={{ fontWeight: 900, color: "#1d4ed8", marginBottom: 8 }}>Dizajn na finalnoj rolni (JPEG / PNG / PDF)</div>
                            <RolnaDizajnEditor value={form.folija.stampa.dizajn} faze={form.faze} perfRot={(form.folija.perforacija || {}).dizajnRotacija} perfMir={(form.folija.perforacija || {}).dizajnZrcalo} onChange={v => update("folija.stampa.dizajn", v)} />
                            <ViseDizajnaEditor value={form.folija.stampa.viseDizajna} onChange={v => update("folija.stampa.viseDizajna", v)} />
                        </div>
                    </Section>
                )}

                {!form.folija.formatiRezim && (<>
                <Section title={t("tmpl.stampa_param")} color={BLUE}>
                    <Grid cols={4}>
                        {Object.keys(form.folija.stampa).filter(k => k !== "dizajn" && k !== "boje" && k !== "napomena" && k !== "viseDizajna" && k !== "sirinaStampe").map(k => (
                            <Input key={k} label={k} value={form.folija.stampa[k]} onChange={v => update(`folija.stampa.${k}`, v)} />
                        ))}
                    </Grid>
                    <div style={{ marginTop: 10 }}>
                        <TextArea label="📝 Napomena (štampa) — ide na nalog za štampu" value={form.folija.stampa.napomena || ""} onChange={v => update("folija.stampa.napomena", v)} placeholder="napomena za štampu..." />
                    </div>
                    <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px dashed #e2e8f0" }}>
                        <Input label="Širina štampe (mm) — za potrošnju boje" value={form.folija.stampa.sirinaStampe || ""} onChange={v => update("folija.stampa.sirinaStampe", v)} placeholder="prazno = cela širina materijala (montaža/pomeren motiv: upiši stvarnu)" />
                    </div>
                    <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px dashed #e2e8f0" }}>
                        <BojeStampeEditor value={form.folija.stampa.boje} onChange={v => update("folija.stampa.boje", v)}
                            kontekst={{
                                sirinaStampe: form.folija.stampa.sirinaStampe,
                                sirinaMat: form.folija.sirinaMaterijala || form.idealnaSirinaMaterijala,
                                gm2Sum: (() => { const Lg = (form.folija.layers || []); const sel = Lg.filter(l => l.stampa); const base = sel.length ? sel : (Lg.length ? [Lg[0]] : []); return base.reduce((a, l) => a + (bojeNum(l.gm2 ?? l.tezina ?? l.tezinaGm2) || (bojeNum(l.debljina) * bojeNum(l.koeficijent))), 0); })(),
                                kolicinaM: (() => { try { return folijaObracun(form).metriMat || 0; } catch (e) { return 0; } })()
                            }} />
                    </div>
                    <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px dashed #e2e8f0" }}>
                        <div style={{ fontWeight: 900, color: "#1d4ed8", marginBottom: 8 }}>Dizajn na finalnoj rolni (JPEG / PNG / PDF)</div>
                        <RolnaDizajnEditor value={form.folija.stampa.dizajn} faze={form.faze} perfRot={(form.folija.perforacija || {}).dizajnRotacija} perfMir={(form.folija.perforacija || {}).dizajnZrcalo} onChange={v => update("folija.stampa.dizajn", v)} />
                        <ViseDizajnaEditor value={form.folija.stampa.viseDizajna} onChange={v => update("folija.stampa.viseDizajna", v)} />
                    </div>
                </Section>

                <Section title="Parametri lakiranja" color="#2563eb">
                    <Grid cols={3}>
                        <Input label="Tip laka" value={form.folija.lakiranje?.tip || ""} onChange={v => update("folija.lakiranje.tip", v)} />
                        <Input label="Mašina" value={form.folija.lakiranje?.masina || ""} onChange={v => update("folija.lakiranje.masina", v)} />
                        <Input label="Strana (lice/naličje)" value={form.folija.lakiranje?.strana || ""} onChange={v => update("folija.lakiranje.strana", v)} />
                        <Input label="Nanos (g/m²)" value={form.folija.lakiranje?.nanos || ""} onChange={v => update("folija.lakiranje.nanos", v)} />
                        <Input label="Pokrivenost (puna/UV/mat...)" value={form.folija.lakiranje?.pokrivenost || ""} onChange={v => update("folija.lakiranje.pokrivenost", v)} />
                        <Input label="Sušenje" value={form.folija.lakiranje?.susenje || ""} onChange={v => update("folija.lakiranje.susenje", v)} />
                        <div style={{ gridColumn: "span 3" }}>
                            <TextArea label="Napomena (lakiranje)" value={form.folija.lakiranje?.napomena || ""} onChange={v => update("folija.lakiranje.napomena", v)} />
                        </div>
                    </Grid>
                    <div style={{ marginTop: 8, fontSize: 12, color: "#64748b" }}>Lak se izvodi kao zasebna operacija kad neki sloj ima čekiran „lak" (kolona L). Jedan čekiran materijal = lakira se taj materijal, pre kaširanja. Dva ili više = lakira se spoj tih materijala, posle kaširanja. Ovi podaci idu na nalog za lakiranje.</div>
                </Section>

                <Section title={t("tmpl.kasiranje")} color={BLUE}>
                    <Grid cols={3}>
                        <div>
                            <label style={labelStyle()}>Broj kaširanja (auto)</label>
                            <input readOnly style={{ ...fieldStyle(), background: "#f0fdf4", color: "#059669", fontWeight: 900 }}
                                value={form.folija.kasiranje.brojKasiranja || "—"} title="Auto = broj slojeva − 1" />
                        </div>
                        <div style={{ gridColumn: "span 2" }}>
                            <label style={labelStyle()}>Spoj materijala (auto · vrsta + oznaka + debljina)</label>
                            <input readOnly style={{ ...fieldStyle(), background: "#f0fdf4", color: "#059669", fontWeight: 900 }}
                                value={(form.folija.layers || []).map(l => [l.vrsta, (l.oznaka_materijala || l.oznaka), ((l.debljina ?? l.deb) ? (l.debljina ?? l.deb) + (String(l.vrsta).toUpperCase() === "PAPIR" ? " g/m²" : " µm") : "")].filter(Boolean).join(" ")).filter(Boolean).join("  +  ") || "—"} />
                        </div>
                        {Object.keys(form.folija.kasiranje).filter(k => k !== "brojKasiranja" && k !== "materijali" && k !== "napomena").map(k => (
                            <Input key={k} label={k} value={form.folija.kasiranje[k]} onChange={v => update(`folija.kasiranje.${k}`, v)} />
                        ))}
                        <Input label="Predlog valjka za kaširanje" value={form.folija.rezanje.predlogValjkaKasiranja || predloziValjakKasiranja(form.idealnaSirinaMaterijala) || ""} onChange={v => update("folija.rezanje.predlogValjkaKasiranja", v)} />
                        <div style={{ gridColumn: "span 3" }}>
                            <TextArea label="📝 Napomena (kaширanje) — ide na nalog za kaширanje" value={form.folija.kasiranje.napomena || ""} onChange={v => update("folija.kasiranje.napomena", v)} placeholder="napomena za kaширanje..." />
                        </div>
                    </Grid>
                </Section>

                <Section title={t("tmpl.rezanje")} color={BLUE}>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0,1fr))", gap: 12, marginBottom: 14 }}>
                        <div>
                            <label style={labelStyle()}>{t("tmpl.sirina_materijala")}</label>
                            <input style={{ ...fieldStyle(), background: "#eff6ff", color: "#2446b8", fontWeight: 900 }}
                                value={form.folija.rezanje.sirinaMaterijala || form.formatnaSirina || form.idealnaSirinaMaterijala || ""}
                                onChange={e => update("folija.rezanje.sirinaMaterijala", e.target.value)} placeholder={form.formatnaSirina ? ("auto iz formatne (" + form.formatnaSirina + " mm)") : t("ph.auto_idealna")} />
                        </div>
                        <div>
                            <label style={labelStyle()}>{t("tmpl.sirina_trake")}</label>
                            <input style={{ ...fieldStyle(), background: form.folija.rezanje.sirinaTrake ? "#fff" : "#eff6ff", color: "#2446b8" }}
                                value={form.folija.rezanje.sirinaTrake || form.dimenzijaSirina || ""}
                                onChange={e => update("folija.rezanje.sirinaTrake", e.target.value)} placeholder={t("ph.auto_dim")} />
                        </div>
                        <div>
                            <label style={labelStyle()}>{t("tmpl.broj_traka")}</label>
                            <input readOnly style={{ ...fieldStyle(), background: "#f0fdf4", color: "#059669", fontWeight: 900 }}
                                value={form.folija.rezanje.brojTraka || "—"} title="Računa se: širina materijala ÷ širina trake" />
                        </div>
                        {(() => {
                            // Iz bilo koje od 3 vrednosti (kg / metri / prečnik) računa ostale dve.
                            // Robusno parsiranje: "FI 76", "300 mm", "1.000" → broj.
                            const numAny = (v) => { const m = String(v ?? "").replace(/\./g, "").replace(",", ".").match(/-?\d+(\.\d+)?/); return m ? Number(m[0]) : 0; };
                            const numRaw = (v) => { const m = String(v ?? "").replace(",", ".").match(/-?\d+(\.\d+)?/); return m ? Number(m[0]) : 0; };
                            const rez = form.folija.rezanje;
                            const fr = form.folija.finalRoll || {};
                            const st = form.folija.stampa || {};
                            const layers = form.folija.layers || [];
                            const gm2Tot = layers.reduce((a, l) => a + (numRaw(l.gm2) || numRaw(l.debljina) * numRaw(l.koeficijent)), 0);
                            const debljinaUk = debljinaSlojevaUm(layers);
                            const hilzna = numAny(rez.precnikHilzne || fr.hilzna || st.precnikHilzne || 76);
                            const sirTrake = numAny(rez.sirinaTrake || form.dimenzijaSirina || rez.sirinaMaterijala || form.idealnaSirinaMaterijala);
                            const r = hilzna / 2;
                            // Fizika namotaja: dužina(m) × debljina(µm) = π(R² − r²)  [R=D/2, r=hilzna/2 u mm]
                            const LfromD = (D) => (D > 0 && debljinaUk > 0 && hilzna > 0) ? Math.max(0, Math.PI * ((D / 2) * (D / 2) - r * r) / debljinaUk) : 0;
                            const DfromL = (L) => (L > 0 && debljinaUk > 0 && hilzna > 0) ? 2 * Math.sqrt(r * r + (L * debljinaUk) / Math.PI) : 0;
                            // kg = g/m² × (dužina[m] × širina[m])   →  širina[m] = širina_trake_mm / 1000
                            const kgFromL = (L) => (L > 0 && gm2Tot > 0 && sirTrake > 0) ? gm2Tot * L * sirTrake / 1e6 : 0;
                            const LfromKg = (kg) => (kg > 0 && gm2Tot > 0 && sirTrake > 0) ? kg * 1e6 / (gm2Tot * sirTrake) : 0;

                            const unosPo = rez.rolnaUnosPo || (rez.duzinaRolne ? "m" : rez.precnikRolne ? "precnik" : rez.kgRolne ? "kg" : "");
                            let Lm = 0;
                            if (unosPo === "m") Lm = numRaw(rez.duzinaRolne);
                            else if (unosPo === "precnik") Lm = LfromD(numRaw(rez.precnikRolne));
                            else if (unosPo === "kg") Lm = LfromKg(numRaw(rez.kgRolne));
                            const Dmm = unosPo === "precnik" ? numRaw(rez.precnikRolne) : DfromL(Lm);
                            const kgv = unosPo === "kg" ? numRaw(rez.kgRolne) : kgFromL(Lm);

                            const setMulti = (patch) => setForm(prev => { const n = clone(prev); n.folija.rezanje = { ...n.folija.rezanje, ...patch }; return n; });
                            const onKg = (v) => { const L = LfromKg(numRaw(v)); setMulti({ kgRolne: v, rolnaUnosPo: "kg", duzinaRolne: L ? String(Math.round(L)) : "", precnikRolne: L ? String(Math.round(DfromL(L))) : "" }); };
                            const onM = (v) => { const L = numRaw(v); setMulti({ duzinaRolne: v, rolnaUnosPo: "m", precnikRolne: L ? String(Math.round(DfromL(L))) : "", kgRolne: L ? kgFromL(L).toFixed(1) : "" }); };
                            const onD = (v) => { const L = LfromD(numRaw(v)); setMulti({ precnikRolne: v, rolnaUnosPo: "precnik", duzinaRolne: L ? String(Math.round(L)) : "", kgRolne: L ? kgFromL(L).toFixed(1) : "" }); };

                            const drv = (isDrv) => ({ ...fieldStyle(), background: isDrv ? "#fff" : "#f0fdf4", color: isDrv ? "#2446b8" : "#059669", fontWeight: isDrv ? 900 : 800 });
                            const hint = { fontSize: 11, color: "#059669", fontWeight: 800, marginTop: 3 };
                            const nespremno = !(gm2Tot && sirTrake && debljinaUk && hilzna);
                            return <>
                                <div style={{ gridColumn: "1 / -1", background: "#eff6ff", border: "1px solid #bfdbfe", borderRadius: 8, padding: "8px 12px", fontSize: 12, fontWeight: 700, color: "#1e3a8a" }}>
                                    ⓘ Unesi <b>bilo koju</b> od tri vrednosti — <b>kilažu (kg)</b>, <b>dužinu (m)</b> ili <b>prečnik (mm)</b>. Ostale dve se računaju automatski.
                                    {nespremno ? <span style={{ color: "#b45309" }}> Za auto-računanje treba: g/m² slojeva, širina trake, debljina i prečnik hilzne.</span> : null}
                                </div>
                                <div>
                                    <label style={labelStyle()}>Kilaža rolne (kg)</label>
                                    <input style={drv(unosPo === "kg")}
                                        value={unosPo === "kg" ? (rez.kgRolne || "") : (kgv ? Number(kgv.toFixed(1)) : "")}
                                        onChange={e => onKg(e.target.value)} placeholder="unesi kg" />
                                    {unosPo !== "kg" && kgv ? <div style={hint}>≈ {Number(kgv.toFixed(1))} kg (auto)</div> : null}
                                </div>
                                <div>
                                    <label style={labelStyle()}>Dužina rolne (m)</label>
                                    <input style={drv(unosPo === "m")}
                                        value={unosPo === "m" ? (rez.duzinaRolne || "") : (Lm ? Math.round(Lm) : "")}
                                        onChange={e => onM(e.target.value)} placeholder="unesi metre" />
                                    {unosPo !== "m" && Lm ? <div style={hint}>≈ {Math.round(Lm)} m (auto)</div> : null}
                                </div>
                                <div>
                                    <label style={labelStyle()}>Prečnik rolne (mm)</label>
                                    <input style={drv(unosPo === "precnik")}
                                        value={unosPo === "precnik" ? (rez.precnikRolne || "") : (Dmm ? Math.round(Dmm) : "")}
                                        onChange={e => onD(e.target.value)} placeholder="unesi prečnik" />
                                    {unosPo !== "precnik" && Dmm ? <div style={hint}>≈ {Math.round(Dmm)} mm (auto)</div> : null}
                                </div>
                                <div>
                                    <label style={labelStyle()}>Prečnik hilzne (mm)</label>
                                    <input style={fieldStyle()} value={rez.precnikHilzne || ""}
                                        onChange={e => update("folija.rezanje.precnikHilzne", e.target.value)}
                                        placeholder={fr.hilzna || st.precnikHilzne || "npr. 76"} />
                                    <div style={{ fontSize: 11, color: "#64748b", marginTop: 3 }}>Debljina: {debljinaUk ? debljinaUk.toFixed(0) : "—"} µm · {gm2Tot ? gm2Tot.toFixed(1) : "—"} g/m² · širina trake {sirTrake || "—"} mm · hilzna {hilzna || "—"} mm</div>
                                </div>
                            </>;
                        })()}
                        <div>
                            <label style={labelStyle()}>{t("tmpl.dorada")}</label>
                            <input style={fieldStyle()} value={form.folija.rezanje.dorada || ""}
                                onChange={e => update("folija.rezanje.dorada", e.target.value)} />
                        </div>
                        <div>
                            <label style={labelStyle()}>{t("tmpl.smer_gp")}</label>
                            <input style={fieldStyle()} value={form.folija.rezanje.smerGP || ""}
                                onChange={e => update("folija.rezanje.smerGP", e.target.value)} />
                        </div>
                        <div>
                            <label style={labelStyle()}>{t("tmpl.sirine_traka")}</label>
                            {(() => {
                                const auto = autoSirineTrakaLista(form);
                                const rucno = !!form.folija.rezanje.sirineTraka;
                                return <>
                                    <input style={{ ...fieldStyle(), ...(rucno ? {} : (auto ? { background: "#eff6ff", color: "#2446b8", fontWeight: 800 } : {})) }}
                                        value={form.folija.rezanje.sirineTraka || auto}
                                        onChange={e => update("folija.rezanje.sirineTraka", e.target.value)} placeholder="npr. 85,85,85,85" />
                                    {!rucno && auto && <div style={{ fontSize: 10, color: "#2446b8", fontWeight: 700, marginTop: 4 }}>auto — broj traka × širina trake · možeš ručno da izmeniš za neravne trake</div>}
                                </>;
                            })()}
                        </div>
                        <div>
                            <label style={labelStyle()}>Predlog valjka kaširanja</label>
                            <input readOnly style={{ ...fieldStyle(), background: "#f0fdf4", color: "#059669", fontWeight: 900 }}
                                value={form.folija.rezanje.predlogValjkaKasiranja || predloziValjakKasiranja(form.idealnaSirinaMaterijala) || "auto"} />
                        </div>
                        <div>
                            <label style={labelStyle()}>Način pakovanja</label>
                            <input style={fieldStyle()} list="nacin_pakovanja_opcije" value={form.folija.rezanje.nacinPakovanja || ""}
                                onChange={e => update("folija.rezanje.nacinPakovanja", e.target.value)} placeholder="npr. Kartonska kutija, 6 rolni/kutija, na paleti" />
                            <datalist id="nacin_pakovanja_opcije">
                                <option value="Kartonska kutija" />
                                <option value="Na paleti (folirano)" />
                                <option value="Na trnu" />
                                <option value="U bunt / termoskupljajuća folija" />
                                <option value="Pojedinačno u kesu" />
                            </datalist>
                        </div>
                        <div>
                            <label style={labelStyle()}>Ivični otpad (prikaz rezanja)</label>
                            <select style={fieldStyle()} value={form.folija.rezanje.rasporedOtpada || "obe"}
                                onChange={e => update("folija.rezanje.rasporedOtpada", e.target.value)}>
                                <option value="obe">Podeljen — obe strane (po pola)</option>
                                <option value="leva">Jedna traka — leva strana</option>
                                <option value="desna">Jedna traka — desna strana</option>
                            </select>
                            <div style={{ fontSize: 10, color: "#64748b", fontWeight: 700, marginTop: 4 }}>Kad je rolna šira od idealne, ivični otpad se crta podeljeno ili kao jedna traka. Na nalogu se može i brzo prebaciti.</div>
                        </div>
                        <div>
                            <label style={labelStyle()}>Palete</label>
                            <input style={fieldStyle()} value={form.folija.rezanje.palete || ""}
                                onChange={e => update("folija.rezanje.palete", e.target.value)} placeholder="npr. 2 EUR palete / miks" />
                        </div>
                        <div>
                            <label style={labelStyle()}>Količina na paleti</label>
                            <input style={fieldStyle()} value={form.folija.rezanje.kolNaPaleti || ""}
                                onChange={e => update("folija.rezanje.kolNaPaleti", e.target.value)} placeholder="unosi se ručno" />
                        </div>
                    </div>
                    <div style={{ marginTop: 4 }}>
                        <RollPreview folija={form.folija} idealna={form.formatnaSirina || form.idealnaSirinaMaterijala} />
                    </div>
                    <div style={{ marginTop: 10 }}>
                        <TextArea label="📝 Napomena (rezanje) — ide na nalog za rezanje" value={form.folija.rezanje.napomena || ""} onChange={v => update("folija.rezanje.napomena", v)} placeholder="napomena za rezanje/perforaciju..." />
                    </div>
                </Section>

                <Section title={t("tmpl.kpdf")} color={ORANGE}>
                    <div>
                        <label style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10, fontWeight: 800, color: "#9a3412", cursor: "pointer" }}>
                            <input type="checkbox" checked={!!(form.folija.perforacija && form.folija.perforacija.nema)}
                                onChange={e => update("folija.perforacija", { ...(form.folija.perforacija || {}), nema: e.target.checked })}
                                style={{ width: 18, height: 18, accentColor: "#ea580c" }} />
                            Nema perforacije (ne prikazuj skicu perforacije na nalogu)
                        </label>
                        <div style={{ fontWeight: 900, color: "#9a3412", marginBottom: 8 }}>
                            {(form.folija.perforacija && form.folija.perforacija.nema)
                                ? "Dizajn na finalnoj rolni"
                                : "Crtež perforacije (kotirano) + dizajn na finalnoj rolni"}
                        </div>
                        <PerforacijaEditor value={form.folija.perforacija} dizajn={form.folija.stampa.dizajn} faze={form.faze} nema={!!(form.folija.perforacija && form.folija.perforacija.nema)} onChange={v => update("folija.perforacija", v)} />
                    </div>
                </Section>
                </>)}
            </>
        )}

        {form.type === "kesa" && (
            <>
                <Section title={t("tmpl.kesa_osnovni")} color={GREEN}>
                    <Grid cols={4}>
                        {[["kolicina", t("tmpl.kesa_kolicina")], ["skart", t("tmpl.skart")], ["datum", t("common.datum")]].map(([k, l]) => (
                            <Input key={k} label={l} value={form.kesa[k]} onChange={v => update(`kesa.${k}`, v)} />
                        ))}
                        <div>
                            <label style={labelStyle()}>{t("tmpl.potrebno_materijala")}</label>
                            <input readOnly value={(() => { const m = orderMetraze(form).kolPlus; return m ? m.toLocaleString("sr-RS") + " m" : "—"; })()}
                                style={{ ...fieldStyle(), background: "#f0fdf4", color: "#059669", fontWeight: 900, cursor: "default" }}
                                title="kom × (dužina+klapna+falta, ili širina kese) ÷ ban × (1+škart%)" />
                        </div>
                    </Grid>
                    {(() => {
                        const m = orderMetraze(form);
                        if (!m.kom) return null;
                        return <div style={{ marginTop: 10, fontSize: 12, color: "#475569", background: "#f8fafc", border: "1px dashed #cbd5e1", borderRadius: 8, padding: "8px 10px" }}>
                            📐 <b>{m.kom.toLocaleString("sr-RS")} kom</b> × <b>{(m.duzM * 1000).toFixed(0)} mm</b> ({m.orient === "duzina" ? "širina kese — duž materijala" : "dužina kese — duž materijala"}) = <b>{m.mTrake.toLocaleString("sr-RS")} m</b> trake
                            &nbsp;÷&nbsp; <b style={{ color: m.ban > 1 ? "#b91c1c" : "#475569" }}>{m.ban} ban</b>{m.banAuto ? <span style={{ color: "#64748b" }}> (auto iz širine materijala)</span> : null}
                            &nbsp;×&nbsp; <b>(1 + {Number(form.kesa.skart) || 0}%)</b> škart
                            &nbsp;=&nbsp; <b style={{ color: "#059669" }}>{m.kolPlus.toLocaleString("sr-RS")} m</b> matične rolne
                            <div style={{ marginTop: 4, color: "#64748b" }}>
                                Orijentacija: <b>{m.orient === "duzina" ? "kesa po dužini" : "kesa po širini"}</b> → popreko materijala ide idealna širina {m.orient === "duzina" ? "(2×dužina+klapna+falta, određuje ban)" : "(2×širina+klapna+falta, određuje ban)"}, a duž materijala {m.orient === "duzina" ? "širina kese (određuje metražu)" : "dužina kese (određuje metražu)"}.
                                <div style={{ marginTop: 2, color: "#b45309", fontWeight: 600 }}>Duplo platno (prednji + zadnji zid) se dobija iz presavijene folije / creva → NE duplira dužinu trake (duplo je u širini materijala, tj. u banu).</div>
                            </div>
                            {m.ban > 1 && <div style={{ marginTop: 4, color: "#b91c1c", fontWeight: 700 }}>
                                Ban {m.ban} → matična rolna je {m.ban}× kraća nego ukupna dužina traka.
                            </div>}
                        </div>;
                    })()}
                </Section>

                <Section title={t("tmpl.dimenzije_kese")} color={BLUE}>
                    <Grid cols={4}>
                        <Select label={t("tmpl.tip_kese")} value={form.kesa.tipKese || "flach"} onChange={v => setForm(prev => {
                            const n = clone(prev);
                            n.kesa.tipKese = v;
                            n.kesa.options = { ...(n.kesa.options || {}) };
                            (KESA_TIP_PRESET[v] || []).forEach(k => { n.kesa.options[k] = true; });
                            return n;
                        })} options={Object.entries(TIPOVI).map(([k, v]) => ({ value: k, label: v.n }))} />
                        {["sirina", "duzina", "klapna", "falta", "takt", "ban", "tolerancija", "grafika"].map(k => (
                            <Input key={k} label={k} value={form.kesa[k]} onChange={v => update(`kesa.${k}`, v)} />
                        ))}
                        <Select label="Orijentacija kese na materijalu" value={form.kesa.orijentacija || "sirina"} onChange={v => update("kesa.orijentacija", v)}
                            options={[{ value: "sirina", label: "Kesa po širini (širina kese uz materijal)" }, { value: "duzina", label: "Kesa po dužini (dužina kese uz materijal)" }]} />
                    </Grid>
                    {(() => {
                        const N_ = v => Number(String(v ?? "").replace(",", ".")) || 0;
                        const sm = N_(form.kesa.sirinaMaterijala) || N_(form.idealnaSirinaMaterijala);
                        const orient = form.kesa.orijentacija || "sirina";
                        // acrossWeb (određuje ban) = ista logika kao u orderMetraze
                        const W = N_(form.kesa.sirina);
                        const KL = N_(form.kesa.klapna), FA = N_(form.kesa.falta);
                        // IDEALNA ŠIRINA = 2×(izabrana dimenzija) + klapna + falta
                        const dim = orient === "duzina" ? (2 * N_(form.kesa.duzina) + KL + FA) : (2 * W + KL + FA);
                        if (!(sm > 0 && dim > 0)) return null;
                        const banSug = Math.max(1, Math.floor(sm / dim));
                        const otpad = Math.round(sm - banSug * dim);
                        return <div style={{ marginTop: 10, fontSize: 12, color: "#475569", background: "#eff6ff", border: "1px dashed #93c5fd", borderRadius: 8, padding: "8px 10px" }}>
                            📐 Predlog bana: <b style={{ color: "#1d4ed8" }}>{banSug}</b> &nbsp;(širina materijala {sm} mm ÷ idealna širina {orient === "duzina" ? "(2×dužina+klapna+falta)" : "(2×širina+klapna+falta)"} {dim} mm · ostatak {otpad} mm).
                            &nbsp;Ako ostaviš <b>ban</b> prazan, koristi se ovaj auto-ban u proračunu.
                        </div>;
                    })()}
                    <Grid cols={1}>
                        <TextArea label="📝 Napomena (izrada kese) — ide na nalog za kesu" value={form.kesa.izradaNapomena || ""} onChange={v => update("kesa.izradaNapomena", v)} placeholder="napomena za mašinu za kese (zavar, falta, dno...)..." />
                    </Grid>
                </Section>

                {/* PRE-KORAK NA REZAČU (kao kod folije): formiranje i/ili perforacija pre mašine za kese */}
                <Section title="✂️ Formiranje i perforacija (pre mašine za kese)" color="#ea580c">
                    <div style={{ fontSize: 12, color: "#64748b", marginBottom: 10 }}>
                        Kao kod folije — kad je uključeno, materijal prvo ide na <b>rezač</b> (formiranje na idealnu širinu i/ili perforacija), pa tek onda na <b>mašinu za kese</b>. Isključeno = kesa se pravi direktno iz materijala (postojeći tok).
                    </div>
                    <Grid cols={2}>
                        <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontWeight: 700, fontSize: 13, padding: "8px 10px", border: "1.5px solid " + (form.kesa.formiranjePreKese ? "#ea580c" : "#e2e8f0"), borderRadius: 10, background: form.kesa.formiranjePreKese ? "#fff7ed" : "#fff" }}>
                            <input type="checkbox" checked={!!form.kesa.formiranjePreKese} onChange={e => update("kesa.formiranjePreKese", e.target.checked)} />
                            Formiranje pre kese (sečenje na rezaču)
                        </label>
                        <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontWeight: 700, fontSize: 13, padding: "8px 10px", border: "1.5px solid " + (form.kesa.perforacijaPreKese ? "#ea580c" : "#e2e8f0"), borderRadius: 10, background: form.kesa.perforacijaPreKese ? "#fff7ed" : "#fff" }}>
                            <input type="checkbox" checked={!!form.kesa.perforacijaPreKese} onChange={e => {
                                const on = e.target.checked;
                                setForm(prev => {
                                    const n = clone(prev);
                                    n.kesa.perforacijaPreKese = on;
                                    if (on && !n.kesa.perforacija) {
                                        const sir = Number(String(n.kesa.sirina || "").replace(",", ".")) || 270;
                                        n.kesa.perforacija = { tip: "linija", odVrha: 50, odDna: 50, sirina: sir, visina: 600, razmakRupa: 5, linije: [{ poz: "", strana: "leva", razmak: "" }] };
                                    }
                                    return n;
                                });
                            }} />
                            Perforacija pre kese
                        </label>
                    </Grid>
                    {form.kesa.perforacijaPreKese && (
                        <div style={{ marginTop: 12 }}>
                            <div style={{ fontSize: 11, fontWeight: 800, color: "#9a3412", marginBottom: 6 }}>PERFORACIJA (isto kao folija) — crta se i kotira na nalogu za rezač</div>
                            <PerforacijaEditor value={form.kesa.perforacija} onChange={v => update("kesa.perforacija", v)} />
                        </div>
                    )}
                    {(form.kesa.formiranjePreKese || form.kesa.perforacijaPreKese) && (
                        <Grid cols={1}>
                            <TextArea label="📝 Napomena (formiranje/perforacija) — ide na nalog za rezač" value={form.kesa.formiranjeNapomena || ""} onChange={v => update("kesa.formiranjeNapomena", v)} placeholder="napomena za rezač (formiranje, perforacija...)..." />
                        </Grid>
                    )}
                </Section>

                <Section title={t("tmpl.materijali")} color={GREEN}>
                    <MaterialLayersOneRowTable
                        title={t("tmpl.materijali_kese")}
                        layers={form.kesa.layers || []}
                        showCena
                        idealnaSirina={form.idealnaSirinaMaterijala}
                        porucenaKolicina={form.kesa.kolicina}
                        onAdd={() => addLayer("kesa")}
                        onRemove={(i) => removeLayer("kesa", i)}
                        onPatch={(i, patch) => {
                            Object.entries(patch).forEach(([key, value]) => updateLayer("kesa", i, key, value));
                        }}
                    />
                    <div style={{ marginTop: 10, fontSize: 12, color: "#64748b", fontWeight: 700 }}>
                        ℹ️ Čekiraj <b>„Š"</b> pored materijala koji se štampa — tada se otvara blok „Parametri štampanja" i nalog ide prvo na mašinu za štampu, pa na mašinu za kesu.
                    </div>
                    <Grid cols={2}>
                        <TextArea label="📝 Napomena (materijal) — ide na nalog za materijal" value={form.kesa.materijalNapomena || ""} onChange={v => update("kesa.materijalNapomena", v)} placeholder="napomena za pripremu materijala..." />
                        {(form.kesa.layers || []).length > 1 && (
                            <TextArea label="📝 Napomena (kaширanje) — ide na nalog za kaширanje" value={(form.kesa.kasiranje || {}).napomena || ""} onChange={v => update("kesa.kasiranje.napomena", v)} placeholder="napomena za kaширanje..." />
                        )}
                    </Grid>
                    {(form.kesa.layers || []).length > 1 && (
                        <Grid cols={3}>
                            <Input label="Predlog valjka za kaширanje" value={(form.kesa.rezanje || {}).predlogValjkaKasiranja || predloziValjakKasiranja(form.idealnaSirinaMaterijala) || ""} onChange={v => update("kesa.rezanje.predlogValjkaKasiranja", v)} />
                        </Grid>
                    )}
                </Section>

                <Section title={t("tmpl.opcije")} color={ORANGE}>
                    {KESA_GRUPE.map(grupa => (
                        <div key={grupa.id} style={{ marginBottom: 10 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 8, margin: "10px 0 6px" }}>
                                <span style={{ width: 8, height: 8, borderRadius: 2, background: grupa.c }} />
                                <span style={{ fontSize: 11, letterSpacing: 1, textTransform: "uppercase", fontWeight: 800, color: "#334155" }}>{t("grupa." + grupa.id, grupa.l)}</span>
                            </div>
                            <div style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: 8 }}>
                                {KESA_OPCIJE.filter(op => grupa.keys.includes(op.k)).map(op => {
                                    const on = !!(form.kesa.options || {})[op.k];
                                    const sel = (form.kesa.optSel || {})[op.k] || "";
                                    const pos = (form.kesa.positions || {})[op.k] || {};
                                    const txt = (form.kesa.optText || {})[op.k] || {};
                                    const setOpt = (patch) => setForm(prev => {
                                        const n = clone(prev);
                                        n.kesa.options = n.kesa.options || {};
                                        n.kesa.optSel = n.kesa.optSel || {};
                                        n.kesa.positions = n.kesa.positions || {};
                                        n.kesa.optText = n.kesa.optText || {};
                                        if (patch.on !== undefined) n.kesa.options[op.k] = patch.on;
                                        if (patch.sel !== undefined) n.kesa.optSel[op.k] = patch.sel;
                                        if (patch.pos) n.kesa.positions[op.k] = { ...(n.kesa.positions[op.k] || {}), ...patch.pos };
                                        if (patch.txt) n.kesa.optText[op.k] = { ...(n.kesa.optText[op.k] || {}), ...patch.txt };
                                        return n;
                                    });
                                    return (
                                        <div key={op.k} style={{ border: "1px solid #dbe3ef", borderRadius: 8, padding: "8px 10px", background: on ? "#ecfdf5" : "#fff" }}>
                                            <label style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 800, color: "#334155", cursor: "pointer", fontSize: 13 }}>
                                                <input type="checkbox" checked={on} onChange={e => setOpt({ on: e.target.checked, sel: (op.tip === "danet" && e.target.checked) ? "DA" : sel })} /> {t("opt." + op.k, op.l)}
                                            </label>
                                            {on && (
                                                <div style={{ marginTop: 8, display: "grid", gap: 6 }}>
                                                    {op.tip === "lista" && !op.slobodno && (
                                                        <select value={sel} onChange={e => setOpt({ sel: e.target.value })} style={fieldStyle()}>
                                                            <option value="">{t("ph.izaberi")}</option>
                                                            {op.vals.map(v => <option key={v} value={v}>{v}</option>)}
                                                        </select>
                                                    )}
                                                    {op.tip === "lista" && op.slobodno && (
                                                        <>
                                                            <input list={"dl_" + op.k} value={sel} onChange={e => setOpt({ sel: e.target.value })} style={fieldStyle()}
                                                                placeholder={op.l + (op.jed ? " (" + op.jed + ")" : "") + " — izaberi ili ukucaj"} />
                                                            <datalist id={"dl_" + op.k}>{op.vals.map(v => <option key={v} value={v} />)}</datalist>
                                                        </>
                                                    )}
                                                    {op.tip === "broj" && (
                                                        <input type="number" placeholder={op.l + " (" + (op.jed || "") + ")"} value={sel} onChange={e => setOpt({ sel: e.target.value })} style={fieldStyle()} />
                                                    )}
                                                    {(op.posList || []).length > 0 && (
                                                        <select value={pos.pozicija || ""} onChange={e => setOpt({ pos: { pozicija: e.target.value } })} style={fieldStyle()}>
                                                            <option value="">Pozicija na kesi…</option>
                                                            {op.posList.map(pz => <option key={pz} value={pz}>{pz}</option>)}
                                                        </select>
                                                    )}
                                                    {(op.pos || []).length > 0 && (
                                                        <div style={{ display: "grid", gridTemplateColumns: `repeat(${Math.min(op.pos.length, 4)}, 1fr)`, gap: 6 }}>
                                                            {op.pos.map(pf => (
                                                                <div key={pf}>
                                                                    <label style={{ fontSize: 9.5, color: "#64748b", fontWeight: 700, display: "block" }}>{t("pos." + pf, POS_LBL[pf])}</label>
                                                                    <input value={pos[pf] || ""} onChange={e => setOpt({ pos: { [pf]: e.target.value } })} style={fieldStyle()} />
                                                                </div>
                                                            ))}
                                                        </div>
                                                    )}
                                                    {op.rot && (
                                                        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, fontWeight: 700, color: "#334155", cursor: "pointer" }}>
                                                            <input type="checkbox" checked={!!pos.okrenuto} onChange={e => setOpt({ pos: { okrenuto: e.target.checked } })} /> ↻ Okreni 180°
                                                        </label>
                                                    )}
                                                    {op.centr && (
                                                        <>
                                                            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, fontWeight: 700, color: "#334155", cursor: "pointer" }}>
                                                                <input type="checkbox" checked={!!pos.centriranoKlapna} onChange={e => setOpt({ pos: { centriranoKlapna: e.target.checked } })} /> ⊕ Centrirano na klapni
                                                            </label>
                                                            {pos.centriranoKlapna && (
                                                                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                                                                    <div>
                                                                        <label style={{ fontSize: 9.5, color: "#64748b", fontWeight: 700, display: "block" }}>{POS_LBL.pomakH}</label>
                                                                        <input value={pos.pomakH || ""} placeholder="0" onChange={e => setOpt({ pos: { pomakH: e.target.value } })} style={fieldStyle()} />
                                                                    </div>
                                                                    <div>
                                                                        <label style={{ fontSize: 9.5, color: "#64748b", fontWeight: 700, display: "block" }}>{POS_LBL.pomakV}</label>
                                                                        <input value={pos.pomakV || ""} placeholder="0" onChange={e => setOpt({ pos: { pomakV: e.target.value } })} style={fieldStyle()} />
                                                                    </div>
                                                                </div>
                                                            )}
                                                        </>
                                                    )}
                                                    {(op.selPolja || []).map(sp => (
                                                        <div key={sp.k}>
                                                            <label style={{ fontSize: 9.5, color: "#64748b", fontWeight: 700, display: "block" }}>{sp.l}</label>
                                                            <select value={txt[sp.k] || ""} onChange={e => setOpt({ txt: { [sp.k]: e.target.value } })} style={fieldStyle()}>
                                                                <option value="">{sp.prazno || "—"}</option>
                                                                {(sp.vals || []).map(v => <option key={v} value={v}>{v}</option>)}
                                                            </select>
                                                            {/* Pozicija (kotiranje) — prikazuje se tek kad je znak izabran */}
                                                            {sp.pos && txt[sp.k] && (
                                                                <div style={{ display: "grid", gridTemplateColumns: `repeat(${sp.pos.length}, 1fr)`, gap: 6, marginTop: 5 }}>
                                                                    {sp.pos.map(([pk, pl, opts]) => (
                                                                        <div key={pk}>
                                                                            <label style={{ fontSize: 9, color: "#64748b", fontWeight: 700, display: "block" }}>{pl}</label>
                                                                            {opts
                                                                                ? <select value={txt[sp.k + "_" + pk] || opts[0]} onChange={e => setOpt({ txt: { [sp.k + "_" + pk]: e.target.value } })} style={{ ...fieldStyle(), padding: 5, fontSize: 12 }}>
                                                                                    {opts.map(o => <option key={o} value={o}>{o}</option>)}
                                                                                </select>
                                                                                : <input value={txt[sp.k + "_" + pk] || ""} placeholder="mm" onChange={e => setOpt({ txt: { [sp.k + "_" + pk]: e.target.value } })} style={{ ...fieldStyle(), padding: 5, fontSize: 12 }} />}
                                                                        </div>
                                                                    ))}
                                                                </div>
                                                            )}
                                                        </div>
                                                    ))}
                                                    {(op.tekstPolja || []).map(tp => (
                                                        <div key={tp.k}>
                                                            <label style={{ fontSize: 9.5, color: "#64748b", fontWeight: 700, display: "block" }}>{tp.l}</label>
                                                            <input value={txt[tp.k] || ""} onChange={e => setOpt({ txt: { [tp.k]: e.target.value } })} style={fieldStyle()} />
                                                        </div>
                                                    ))}
                                                    {op.tip === "rupe" && (() => {
                                                        const rupe = Array.isArray(pos.rupe) ? pos.rupe : [];
                                                        const setRupe = (arr) => setOpt({ pos: { rupe: arr } });
                                                        const polja = op.rupaPolja || [["odVrha", "Od vrha"], ["odDna", "Od dna"], ["odLeve", "Od leve"], ["odDesne", "Od desne"], ["precnik", "Ø rupe"]];
                                                        return (
                                                            <div style={{ display: "grid", gap: 6 }}>
                                                                {rupe.length === 0 && <div style={{ fontSize: 11, color: "#94a3b8" }}>Nema rupa — dodaj prvu.</div>}
                                                                {rupe.map((r, ri) => (
                                                                    <div key={ri} style={{ border: "1px solid #e2e8f0", borderRadius: 8, padding: 6, background: "#fff" }}>
                                                                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                                                                            <span style={{ fontSize: 10, fontWeight: 800, color: "#0ea5e9" }}>Rupa {ri + 1}</span>
                                                                            <button type="button" onClick={() => setRupe(rupe.filter((_, i) => i !== ri))} style={{ border: "none", background: "none", color: "#dc2626", fontWeight: 900, cursor: "pointer", fontSize: 12 }}>✕</button>
                                                                        </div>
                                                                        <div style={{ display: "grid", gridTemplateColumns: `repeat(${polja.length}, 1fr)`, gap: 4 }}>
                                                                            {polja.map(([pk, pl]) => (
                                                                                <div key={pk}>
                                                                                    <label style={{ fontSize: 8.5, color: "#64748b", fontWeight: 700, display: "block" }}>{pl}</label>
                                                                                    <input value={r[pk] || ""} placeholder="mm" onChange={e => { const a = rupe.map((x, i) => i === ri ? { ...x, [pk]: e.target.value } : x); setRupe(a); }} style={{ ...fieldStyle(), padding: 5, fontSize: 12 }} />
                                                                                </div>
                                                                            ))}
                                                                        </div>
                                                                    </div>
                                                                ))}
                                                                <button type="button" onClick={() => setRupe([...rupe, { odVrha: "", odDna: "", odLeve: "", odDesne: "", precnik: "" }])} style={{ border: "1px dashed #0ea5e9", background: "#f0f9ff", color: "#0369a1", borderRadius: 8, padding: 6, fontWeight: 800, fontSize: 12, cursor: "pointer" }}>+ Dodaj rupu</button>
                                                                <div style={{ fontSize: 9.5, color: "#94a3b8" }}>Za svaku rupu: pozicija od ivica (leva/desna + vrh/dno) i prečnik. Prikazuje se na crtežu i nalogu.</div>
                                                            </div>
                                                        );
                                                    })()}
                                                    {op.food && (
                                                        <div style={{ fontSize: 11, color: "#065f46", background: "#f0fdf4", border: "1px solid #86efac", borderRadius: 6, padding: "6px 8px", lineHeight: 1.4 }}>{FOOD_TEXT}</div>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    ))}
                </Section>

                {(form.kesa.layers || []).some(l => l && l.stampa) && (
                    <Section title={t("tmpl.stampa_param", "Parametri štampe")} color="#7c3aed">
                        <Grid cols={4}>
                            {["masina", "strana", "obimValjka", "brojBoja", "klise", "precnikHilzne", "smerOdmotavanja", "stamparija"].map(k => (
                                k === "brojBoja"
                                    ? <div key={k}>
                                        <label style={labelStyle()}>Broj boja (auto)</label>
                                        <input readOnly value={(((form.kesa.stampa || {}).boje || []).length) || ""} title="Automatski se računa iz liste boja ispod"
                                            style={{ ...fieldStyle(), background: "#f0fdf4", color: "#059669", fontWeight: 900 }} placeholder="—" />
                                    </div>
                                    : <Input key={k} label={k} value={(form.kesa.stampa || {})[k] || ""} onChange={v => update(`kesa.stampa.${k}`, v)} />
                            ))}
                        </Grid>
                        <div style={{ marginTop: 10 }}>
                            <TextArea label="📝 Napomena (štampa) — ide na nalog za štampu" value={(form.kesa.stampa || {}).napomena || ""} onChange={v => update("kesa.stampa.napomena", v)} placeholder="napomena za štampu..." />
                        </div>
                        <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px dashed #e2e8f0" }}>
                            <BojeStampeEditor value={(form.kesa.stampa || {}).boje} onChange={v => { update("kesa.stampa.boje", v); update("kesa.stampa.brojBoja", String((v || []).length || "")); }}
                                kontekst={{
                                    sirinaStampe: (form.kesa.stampa || {}).sirinaStampe,
                                    sirinaMat: form.kesa.sirinaMaterijala || form.idealnaSirinaMaterijala,
                                    gm2Sum: (() => { const Lg = (form.kesa.layers || []); const sel = Lg.filter(l => l.stampa); const base = sel.length ? sel : (Lg.length ? [Lg[0]] : []); return base.reduce((a, l) => a + (bojeNum(l.gm2 ?? l.tezina ?? l.tezinaGm2) || (bojeNum(l.debljina) * bojeNum(l.koeficijent))), 0); })(),
                                    kolicinaM: (() => { try { return orderMetraze(form).kol || 0; } catch (e) { return 0; } })(),
                                    cene: (form.kesa.stampa || {}).ceneBoje, trosak: (form.kesa.stampa || {}).trosakBoje
                                }}
                                onMeta={(m) => { if (m.ceneBoje !== undefined) update("kesa.stampa.ceneBoje", m.ceneBoje); if (m.trosakBoje !== undefined) update("kesa.stampa.trosakBoje", m.trosakBoje); }} />
                        </div>
                        <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px dashed #e2e8f0" }}>
                            <div style={{ fontWeight: 900, color: "#7c3aed", marginBottom: 8 }}>Dizajn za štampu — finalna rolna (JPEG / PNG / PDF)</div>
                            <div style={{ fontSize: 12, color: "#64748b", marginBottom: 8 }}>
                                Fajl za štampu (ide na nalog za štampu i prikaz na rolni). Odvojen od slike za skicu kese. Okreni (↺ −90° / ↻ +90°), zrcali ili skaliraj (Širina/Visina %).
                            </div>
                            <RolnaDizajnEditor value={(form.kesa.stampa || {}).dizajn || {}} onChange={v => update("kesa.stampa.dizajn", v)} />
                        </div>
                    </Section>
                )}

                <Section title={t("tmpl.crtez")} color={BLUE}>
                    <div style={{ marginBottom: 12, paddingBottom: 12, borderBottom: "1px dashed #c4b5fd" }}>
                        <div style={{ fontWeight: 900, color: "#7c3aed", marginBottom: 6, fontSize: 13 }}>Slika za izgled na skici kese</div>
                        <div style={{ fontSize: 12, color: "#64748b", marginBottom: 8 }}>
                            Poseban fajl (JPG/PNG/PDF) za <b>izgled jedne kese</b> — različit od dizajna za štampu (montaža cele rolne). Okreni (↺ −90° / ↻ +90°) ili zrcali. Prikazuje se na <b>PREDNJEM POGLEDU kese</b> ispod (popunjava celu stranu, ide uz nalog). Tehnički crtež ostaje čist.
                        </div>
                        <RolnaDizajnEditor value={form.kesa.skicaDizajn || {}} onChange={v => update("kesa.skicaDizajn", v)} hidePreview />
                    </div>
                    {/* TEHNIČKI CRTEŽ (levo) + ISTA prednja silueta sa DIZAJNOM (desno, pored njega). */}
                    {(() => {
                        const _cfg = kesaToConfig(toCrtezKesa(form.kesa));
                        const pick = (o) => (o && (o.url || o.src || o.slika)) ? o : null;
                        // Dizajn za prednji pogled: „Slika za izgled na skici kese" (skicaDizajn), rezerva „Dizajn za štampu".
                        const _dz = pick(form.kesa && form.kesa.skicaDizajn) || pick(form.kesa && form.kesa.stampa && form.kesa.stampa.dizajn);
                        const _cfg2 = _dz ? { ..._cfg, stampaDizajn: { ..._dz, url: _dz.url || _dz.src || _dz.slika }, stampa: true } : null;
                        return (
                            <div style={{ maxWidth: 900, margin: "0 auto", display: "flex", gap: 16, alignItems: "flex-start", flexWrap: "wrap", justifyContent: "center" }}>
                                <div style={{ flex: "1 1 340px", minWidth: 280 }}>
                                    <CrtezKese config={_cfg} width="100%" />
                                </div>
                                {_cfg2 && (
                                    <div style={{ flex: "1 1 340px", minWidth: 280, textAlign: "center" }}>
                                        <div style={{ fontWeight: 900, color: "#0f766e", fontSize: 13, marginBottom: 8 }}>🖼️ Prednja strana sa dizajnom (ide uz nalog)</div>
                                        <KesaPrednja config={_cfg2} width="100%" />
                                    </div>
                                )}
                            </div>
                        );
                    })()}
                </Section>

                <Section title={t("tmpl.transport")} color={GREEN}>
                    <Grid cols={3}>
                        <Input label="Cena transporta €/kg" value={form.kesa.transportKg} onChange={v => update("kesa.transportKg", v)} />
                        <Input label="Pakovanje" value={form.kesa.pakovanje} onChange={v => update("kesa.pakovanje", v)} />
                        <TextArea label="Napomena" value={form.napomena} onChange={v => update("napomena", v)} />
                    </Grid>
                </Section>
            </>
        )}

        {form.type === "spulna" && <>
            <Section title="Špulna — osnovni podaci" color="#7c3aed">
                <Grid cols={4}>
                    <Input label="Naziv" value={form.spulna.naziv} onChange={v => update("spulna.naziv", v)} placeholder="npr. Trake 20mm - 20 000m" />
                    <Input label="Materijal / opis" value={form.spulna.materijal} onChange={v => update("spulna.materijal", v)} placeholder="npr. Papir silikonizirani 60 gr" />
                    <Input label="Side A" value={form.spulna.sideA} onChange={v => update("spulna.sideA", v)} placeholder="Silikon" />
                    <Input label="Side B" value={form.spulna.sideB} onChange={v => update("spulna.sideB", v)} placeholder="Papir" />
                </Grid>
                <Grid cols={4}>
                    <div>
                        <label style={labelStyle()}>Poručena količina</label>
                        <div style={{ display: "flex", gap: 6 }}>
                            <input type="number" value={form.spulna.kolicina || ""} placeholder="npr. 62400"
                                onChange={e => update("spulna.kolicina", e.target.value)} style={{ ...fieldStyle(), flex: 1 }} />
                            <select value={form.spulna.jedinicaUnosa || "m2"} onChange={e => update("spulna.jedinicaUnosa", e.target.value)}
                                style={{ ...fieldStyle(), width: 88, fontWeight: 900, color: "#7c3aed", background: "#f5f3ff", cursor: "pointer" }}>
                                <option value="m2">m²</option>
                                <option value="kom">špulni</option>
                                <option value="kg">kg</option>
                                <option value="m">m trake</option>
                            </select>
                        </div>
                        <div style={{ fontSize: 10, color: "#64748b", marginTop: 4, fontWeight: 700 }}>
                            {form.spulna.jedinicaUnosa === "kom" ? "broj špulni"
                                : form.spulna.jedinicaUnosa === "kg" ? "ukupna kilaža materijala"
                                    : form.spulna.jedinicaUnosa === "m" ? "ukupni metri trake"
                                        : "poručeno m² (kao u Excel nalogu)"}
                        </div>
                    </div>
                    <Input label="Škart (%)" value={form.spulna.skart} onChange={v => update("spulna.skart", v)} placeholder="0" />
                    {(() => {
                        const izabrana = kutijaPoKljucu(form.spulna.kutija);
                        const gr = izabrana ? proveriKutiju(izabrana, form.spulna) : [];
                        const predlog = predloziKutiju(form.spulna);
                        return <div>
                            <label style={labelStyle()}>Pakovanje u kutije</label>
                            <select value={form.spulna.kutija || ""} onChange={e => {
                                const b = kutijaPoKljucu(e.target.value);
                                setForm(prev => {
                                    const n = clone(prev);
                                    n.spulna.kutija = e.target.value;
                                    // predlog po dubini kutije — operater ga može ručno promeniti
                                    if (b) n.spulna.rolniPoPaleti = String(poPaletiZa(b));
                                    return n;
                                });
                            }} style={{ ...fieldStyle(), fontWeight: 800, cursor: "pointer", borderColor: gr.length ? RED : undefined }}>
                                <option value="">— izaberi kutiju —</option>
                                {KUTIJE.map(b => <option key={b.k} value={b.k}>{KUTIJA_LBL(b)}</option>)}
                            </select>
                            {gr.length > 0 && <div style={{ fontSize: 10, color: RED, marginTop: 4, fontWeight: 800 }}>
                                {gr.map((g, i) => <div key={i}>⚠ {g}</div>)}
                                {predlog && <div style={{ color: "#059669" }}>→ Predlog: {KUTIJA_LBL(predlog)}</div>}
                            </div>}
                            {!form.spulna.kutija && predlog && <div style={{ fontSize: 10, color: "#059669", marginTop: 4, fontWeight: 800 }}>
                                → Odgovara: {KUTIJA_LBL(predlog)}
                            </div>}
                            {izabrana && !gr.length && <div style={{ fontSize: 10, color: "#059669", marginTop: 4, fontWeight: 800 }}>
                                ✓ Ø{form.spulna.D || "—"} i T={form.spulna.T || "—"} staju · hilzna Ø{izabrana.hilzna}
                            </div>}
                        </div>;
                    })()}
                    {(() => {
                        const b = kutijaPoKljucu(form.spulna.kutija);
                        const pred = b ? poPaletiZa(b) : 0;
                        const rucno = pred && Number(form.spulna.rolniPoPaleti) !== pred;
                        return <div>
                            <Input label="Rolni po paleti" value={form.spulna.rolniPoPaleti} onChange={v => update("spulna.rolniPoPaleti", v)} placeholder="18" />
                            {b && <div style={{ fontSize: 10, marginTop: 4, fontWeight: 800, color: rucno ? "#d97706" : "#64748b" }}>
                                {rucno
                                    ? <>✎ ručno izmenjeno (predlog za dubinu {b.d} mm je {pred})</>
                                    : <>predlog: kutija dubine {b.d} mm → {pred} po paleti · može se menjati</>}
                            </div>}
                        </div>;
                    })()}
                </Grid>
                <Grid cols={1}>
                    <TextArea label="📝 Napomena (izrada špulne) — ide na nalog za špulnu" value={form.spulna.napomena} onChange={v => update("spulna.napomena", v)} placeholder="npr. Silikon spolja, papir unutra" />
                </Grid>

                {/* AUTO KALKULACIJA — ŠPULNA */}
                {(() => {
                    const ob = spulnaObracun(form);
                    if (!ob.m2Rad && !ob.spulni) return null;
                    const fmt = (x) => Number(x || 0).toLocaleString("sr-RS");
                    const Box = ({ l, v, hi, sub }) => (
                        <div style={{ background: "#fff", border: `1px solid ${hi ? "#c4b5fd" : "#ddd6fe"}`, borderLeft: hi ? "5px solid #7c3aed" : undefined, borderRadius: 10, padding: "10px 12px" }}>
                            <div style={{ fontSize: 10, color: "#64748b", fontWeight: 900, textTransform: "uppercase" }}>{l}</div>
                            <div style={{ fontSize: hi ? 20 : 16, fontWeight: 950, color: hi ? "#7c3aed" : "#4c1d95" }}>{v}</div>
                            {sub && <div style={{ fontSize: 10, color: "#94a3b8", fontWeight: 700 }}>{sub}</div>}
                        </div>
                    );
                    return (
                        <div style={{ background: "#faf5ff", border: "1px solid #7c3aed", borderRadius: 12, padding: "14px 16px", marginTop: 12 }}>
                            <div style={{ fontWeight: 950, color: "#7c3aed", fontSize: 13, marginBottom: 10 }}>
                                🧵 Auto kalkulacija — unos u <span style={{ textTransform: "uppercase" }}>{ob.jed === "m2" ? "m²" : ob.jed}</span>
                            </div>
                            {ob.greske.length > 0 && (
                                <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 8, padding: "8px 10px", marginBottom: 10, color: RED, fontSize: 12, fontWeight: 800 }}>
                                    {ob.greske.map((g, i) => <div key={i}>⚠ {g}</div>)}
                                </div>
                            )}
                            <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0,1fr))", gap: 10, marginBottom: 10 }}>
                                <Box l="Za rad m²" v={fmt(ob.m2Rad) + " m²"} sub={ob.skart ? `+${ob.skart}% škart` : null} />
                                <Box l="Metara trake" v={fmt(ob.ukupnoM) + " m"} sub={`W = ${ob.W} mm`} />
                                <Box l="Špulni" v={fmt(ob.spulni)} sub={`max ${fmt(ob.maxM)} m / špulni`} />
                                <Box l="Broj traka" v={ob.N} sub={`${ob.sirMat} mm · otpad ${ob.otpad} mm`} />
                            </div>
                            <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0,1fr))", gap: 10, marginBottom: 10 }}>
                                <Box l="Hilzni" v={fmt(ob.hilzne) + " kom"} />
                                <Box l="Kutija" v={fmt(ob.kutije) + " kom"} sub={`${ob.palete.toFixed(1)} paleta`} />
                                <Box l="Matična rolna" v={fmt(ob.metriMat) + " m"} hi sub="← skida se iz magacina" />
                                <Box l="Potrebno KG" v={fmt(ob.kg) + " kg"} hi sub={`${fmt(ob.gm2)} g/m²`} />
                            </div>
                            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                                {ob.slojevi.map((l, i) => (
                                    <div key={i} style={{ background: "#fff", border: "1px solid #ede9fe", borderRadius: 8, padding: "7px 12px", fontSize: 12 }}>
                                        <span style={{ fontWeight: 950 }}>{l.naziv}</span>
                                        <span style={{ color: "#64748b", marginLeft: 8 }}>{l.gm2} g/m²</span>
                                        <span style={{ color: "#7c3aed", fontWeight: 900, marginLeft: 8 }}>→ {fmt(l.kg)} kg</span>
                                        <span style={{ color: "#4c1d95", fontWeight: 900, marginLeft: 8 }}>/ {fmt(l.metara)} m</span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    );
                })()}
            </Section>
            <Section title="Materijali špulne" color="#7c3aed">
                <MaterialLayersOneRowTable
                    title={t("tmpl.materijali_spulne")}
                    layers={form.spulna.layers || []}
                    showCena
                    onAdd={() => addLayer("spulna")}
                    onRemove={(i) => removeLayer("spulna", i)}
                    onPatch={(i, patch) => {
                        Object.entries(patch).forEach(([key, value]) => updateLayer("spulna", i, key, value));
                    }}
                />
                <Grid cols={2}>
                    <TextArea label="📝 Napomena (materijal) — ide na nalog za materijal" value={form.spulna.materijalNapomena || ""} onChange={v => update("spulna.materijalNapomena", v)} placeholder="napomena za pripremu materijala..." />
                    <TextArea label="📝 Napomena (formatiranje) — ide na nalog za formatiranje" value={(form.spulna.formatiranje || {}).napomena || ""} onChange={v => update("spulna.formatiranje.napomena", v)} placeholder="napomena za formatiranje (rezanje na trake)..." />
                </Grid>
            </Section>
            {/* KAŠIRANJE — iste opcije kao kod folije; prikazuje se kad špulna ima više slojeva */}
            {(form.spulna.layers || []).length > 1 && (
                <Section title={t("tmpl.kasiranje")} color={BLUE}>
                    <Grid cols={3}>
                        <div>
                            <label style={labelStyle()}>Broj kaширanja (auto)</label>
                            <input readOnly style={{ ...fieldStyle(), background: "#f0fdf4", color: "#059669", fontWeight: 900 }}
                                value={(form.spulna.kasiranje || {}).brojKasiranja || "—"} title="Auto = broj slojeva − 1" />
                        </div>
                        <div style={{ gridColumn: "span 2" }}>
                            <label style={labelStyle()}>Spoj materijala (auto · vrsta + oznaka + debljina)</label>
                            <input readOnly style={{ ...fieldStyle(), background: "#f0fdf4", color: "#059669", fontWeight: 900 }}
                                value={(form.spulna.layers || []).map(l => [l.vrsta, (l.oznaka_materijala || l.oznaka), ((l.debljina ?? l.deb) ? (l.debljina ?? l.deb) + (String(l.vrsta).toUpperCase() === "PAPIR" ? " g/m²" : " µm") : "")].filter(Boolean).join(" ")).filter(Boolean).join("  +  ") || "—"} />
                        </div>
                        {Object.keys(form.spulna.kasiranje || {}).filter(k => k !== "brojKasiranja" && k !== "napomena").map(k => (
                            <Input key={k} label={k} value={(form.spulna.kasiranje || {})[k]} onChange={v => update(`spulna.kasiranje.${k}`, v)} />
                        ))}
                        <Input label="Širina valjka za kaширanje (mm)" value={(form.spulna.rezanje || {}).predlogValjkaKasiranja || ""} onChange={v => update("spulna.rezanje.predlogValjkaKasiranja", v)} placeholder="ručni unos" />
                        <div style={{ gridColumn: "span 3" }}>
                            <TextArea label="📝 Napomena (kaширanje) — ide na nalog za kaширanje" value={(form.spulna.kasiranje || {}).napomena || ""} onChange={v => update("spulna.kasiranje.napomena", v)} placeholder="napomena za kaширanje..." />
                        </div>
                    </Grid>
                </Section>
            )}
            <SpoolDrawing spulna={form.spulna} update={update} />
        </>}

        {form.type === "tabak" && <>
            <Section title="📄 Tabak — osnovni podaci" color="#0891b2">
                <Grid cols={4}>
                    <Input label="Naziv" value={form.tabak.naziv} onChange={v => update("tabak.naziv", v)} placeholder="npr. Tabak OPP 30µ 300×400" />
                    <div>
                        <label style={labelStyle()}>Poručena količina</label>
                        <div style={{ display: "flex", gap: 6 }}>
                            <input type="number" value={form.tabak.kolicina || ""} placeholder="npr. 50000"
                                onChange={e => update("tabak.kolicina", e.target.value)} style={{ ...fieldStyle(), flex: 1 }} />
                            <select value={form.tabak.jedinicaUnosa || "kom"} onChange={e => update("tabak.jedinicaUnosa", e.target.value)}
                                style={{ ...fieldStyle(), width: 92, fontWeight: 900, color: "#0891b2", background: "#ecfeff", cursor: "pointer" }}>
                                <option value="kom">kom</option>
                                <option value="1000kom">1000 kom</option>
                                <option value="kg">kg</option>
                                <option value="m2">m²</option>
                            </select>
                        </div>
                        <div style={{ fontSize: 10, color: "#64748b", marginTop: 4, fontWeight: 700 }}>broj tabaka (listova)</div>
                    </div>
                    <Input label="Škart (%)" value={form.tabak.skart} onChange={v => update("tabak.skart", v)} placeholder="5" />
                    <Input label="Pakovanje" value={form.tabak.pakovanje} onChange={v => update("tabak.pakovanje", v)} placeholder="npr. 500 kom u pakovanju" />
                </Grid>
            </Section>

            <Section title="📐 Dimenzije tabaka (uvek se reže iz matične rolne)" color="#0891b2">
                <Grid cols={3}>
                    <Input label="Širina tabaka (mm)" value={form.tabak.sirina} onChange={v => update("tabak.sirina", v)} placeholder="npr. 300" />
                    <Input label="Dužina tabaka (mm)" value={form.tabak.duzina} onChange={v => update("tabak.duzina", v)} placeholder="npr. 400" />
                    <div>
                        <Input label="Idealna širina materijala — matična rolna (mm)" value={form.tabak.sirinaMaterijala}
                            onChange={v => setForm(p => { const n = clone(p); n.tabak.sirinaMaterijala = v; n.idealnaSirinaMaterijala = v; return n; })} placeholder="npr. 1250" />
                        <div style={{ fontSize: 10, color: "#64748b", marginTop: 4, fontWeight: 700 }}>po ovoj širini se bira rolna iz magacina (FIFO)</div>
                    </div>
                </Grid>
                {(() => {
                    const W = Number(form.tabak.sirina) || 0, L = Number(form.tabak.duzina) || 0, WM = Number(form.tabak.sirinaMaterijala) || 0;
                    if (!(W > 0 && WM > 0)) return <div style={{ fontSize: 11.5, color: "#94a3b8", marginTop: 8 }}>Unesi širinu tabaka i širinu rolne da vidiš raspored.</div>;
                    const ban = Math.floor(WM / W), otpad = Math.round(WM - ban * W);
                    const poMetru = (L > 0) ? ban * Math.floor(1000 / L) : 0;
                    return <div style={{ marginTop: 10, background: "#ecfeff", border: "1px solid #a5f3fc", borderRadius: 10, padding: "10px 12px", fontSize: 12.5, color: "#0e7490", fontWeight: 800 }}>
                        📐 Ban (popreko): <b style={{ color: "#0891b2" }}>{ban} {ban === 1 ? "tabak" : "tabaka"}</b> po širini rolne &nbsp;·&nbsp; bočni otpad: <b>{otpad} mm</b>{L > 0 && <> &nbsp;·&nbsp; po 1 m rolne ≈ <b>{poMetru}</b> tabaka (korak {L} mm)</>}
                    </div>;
                })()}
            </Section>

            <Section title="🧱 Materijali (slojevi)" color="#0891b2">
                <div style={{ fontSize: 11.5, color: "#64748b", marginBottom: 8 }}>Isti izbor kao folija: Vrsta · Pod vrsta · Oznaka · Proizvođač · Debljina → težina. <b>Š</b> = sloj se štampa, <b>L</b> = sloj se lakira. Više slojeva → nastaje kaширanje.</div>
                <MaterialLayersOneRowTable
                    title=""
                    layers={form.tabak.layers || []}
                    showCena
                    idealnaSirina={form.tabak.sirinaMaterijala || form.idealnaSirinaMaterijala || ""}
                    onAdd={() => addLayer("tabak")}
                    onRemove={(i) => removeLayer("tabak", i)}
                    onPatch={(i, patch) => { Object.entries(patch).forEach(([key, value]) => updateLayer("tabak", i, key, value)); }}
                />
                <div style={{ marginTop: 10 }}>
                    <TextArea label="📝 Napomena (materijal)" value={form.tabak.materijalNapomena || ""} onChange={v => update("tabak.materijalNapomena", v)} placeholder="napomena za pripremu materijala…" />
                </div>
            </Section>

            <Section title="🖨️ Štampa" color="#0891b2">
                <div style={{ marginBottom: 10 }}>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontWeight: 800, fontSize: 13, cursor: "pointer" }}>
                        <input type="checkbox" checked={!!form.tabak.stampa.stampaSe} onChange={e => update("tabak.stampa.stampaSe", e.target.checked)} />
                        Tabak se štampa
                    </label>
                </div>
                {form.tabak.stampa.stampaSe && <>
                    <Grid cols={4}>
                        <Input label="Mašina" value={form.tabak.stampa.masina} onChange={v => update("tabak.stampa.masina", v)} placeholder="npr. Flexo 8" />
                        <Input label="Broj boja" value={form.tabak.stampa.brojBoja} onChange={v => update("tabak.stampa.brojBoja", v)} placeholder="npr. 4" />
                        <Input label="Štamparija" value={form.tabak.stampa.stamparija} onChange={v => update("tabak.stampa.stamparija", v)} placeholder="interno / ime" />
                        <Input label="Kliše" value={form.tabak.stampa.klise} onChange={v => update("tabak.stampa.klise", v)} placeholder="broj klišea" />
                    </Grid>
                    <TextArea label="📝 Napomena (štampa)" value={form.tabak.stampa.napomena || ""} onChange={v => update("tabak.stampa.napomena", v)} placeholder="napomena za štampu…" />
                    <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px dashed #e2e8f0" }}>
                        <BojeStampeEditor value={form.tabak.stampa.boje} onChange={v => update("tabak.stampa.boje", v)}
                            kontekst={{
                                sirinaStampe: (form.tabak.stampa || {}).sirinaStampe,
                                sirinaMat: form.tabak.sirinaMaterijala || form.idealnaSirinaMaterijala,
                                gm2Sum: (() => { const Lg = (form.tabak.layers || []); const sel = Lg.filter(l => l.stampa); const base = sel.length ? sel : (Lg.length ? [Lg[0]] : []); return base.reduce((a, l) => a + (bojeNum(l.gm2 ?? l.tezina ?? l.tezinaGm2) || (bojeNum(l.debljina) * bojeNum(l.koeficijent))), 0); })(),
                                kolicinaM: (() => { try { return orderMetraze(form).kol || 0; } catch (e) { return 0; } })(),
                                cene: (form.tabak.stampa || {}).ceneBoje, trosak: (form.tabak.stampa || {}).trosakBoje
                            }}
                            onMeta={(m) => { if (m.ceneBoje !== undefined) update("tabak.stampa.ceneBoje", m.ceneBoje); if (m.trosakBoje !== undefined) update("tabak.stampa.trosakBoje", m.trosakBoje); }} />
                    </div>
                    <div style={{ marginTop: 12, borderTop: "1px dashed #cbd5e1", paddingTop: 10 }}>
                        <div style={{ fontSize: 12.5, fontWeight: 900, color: "#0e7490", marginBottom: 6 }}>🎨 Dizajn na rolni (štampa) — učitaj sliku, pa okreni ↺ ↻ i zrcalo ⇆</div>
                        <RolnaDizajnEditor value={form.tabak.stampa.dizajn || {}} faze={form.faze} perfRot={(form.tabak.perforacija || {}).dizajnRotacija} perfMir={(form.tabak.perforacija || {}).dizajnZrcalo} onChange={v => update("tabak.stampa.dizajn", v)} />
                        <div style={{ fontSize: 11, color: "#94a3b8", marginTop: 6 }}>Štampa ide na matičnu rolnu (isti prozor kao kod folije). Raspored dizajna po tabaku se vidi dole u „Prikaz — raspored tabaka iz matične rolne".</div>
                    </div>
                </>}
            </Section>

            <Section title="✨ Lakiranje" color="#0891b2">
                <div style={{ fontSize: 11.5, color: "#64748b", marginBottom: 10 }}>Lak je zasebna operacija kad je sloj označen „L". Jedan sloj → pre kaширanja; dva ili više → spoj, posle kaширanja.</div>
                <Grid cols={3}>
                    <Input label="Tip laka" value={form.tabak.lakiranje?.tip || ""} onChange={v => update("tabak.lakiranje.tip", v)} />
                    <Input label="Mašina" value={form.tabak.lakiranje?.masina || ""} onChange={v => update("tabak.lakiranje.masina", v)} />
                    <Input label="Strana (lice/naličje)" value={form.tabak.lakiranje?.strana || ""} onChange={v => update("tabak.lakiranje.strana", v)} />
                    <Input label="Nanos (g/m²)" value={form.tabak.lakiranje?.nanos || ""} onChange={v => update("tabak.lakiranje.nanos", v)} />
                    <Input label="Pokrivenost (puna/UV/mat…)" value={form.tabak.lakiranje?.pokrivenost || ""} onChange={v => update("tabak.lakiranje.pokrivenost", v)} />
                    <Input label="Sušenje" value={form.tabak.lakiranje?.susenje || ""} onChange={v => update("tabak.lakiranje.susenje", v)} />
                </Grid>
                <div style={{ marginTop: 8 }}><TextArea label="Napomena (lakiranje)" value={form.tabak.lakiranje?.napomena || ""} onChange={v => update("tabak.lakiranje.napomena", v)} /></div>
            </Section>

            {(form.tabak.layers || []).length > 1 && <Section title="🧪 Kaширanje (lamiranje slojeva)" color="#0891b2">
                <Grid cols={4}>
                    <Input label="Tip lepka" value={form.tabak.kasiranje.tipLepka} onChange={v => update("tabak.kasiranje.tipLepka", v)} placeholder="npr. SOLVENT" />
                    <Input label="Odnos lepka" value={form.tabak.kasiranje.odnosLepka} onChange={v => update("tabak.kasiranje.odnosLepka", v)} placeholder="npr. 100:5" />
                    <Input label="Nanos lepka (g/m²)" value={form.tabak.kasiranje.nanosLepka} onChange={v => update("tabak.kasiranje.nanosLepka", v)} placeholder="npr. 3" />
                    <Input label="Broj kaширanja" value={form.tabak.kasiranje.brojKasiranja} onChange={v => update("tabak.kasiranje.brojKasiranja", v)} placeholder="npr. 1" />
                </Grid>
                <TextArea label="📝 Napomena (kaширanje)" value={form.tabak.kasiranje.napomena || ""} onChange={v => update("tabak.kasiranje.napomena", v)} placeholder="napomena za kaширanje…" />
            </Section>}

            <Section title="✂️ Rezanje na tabake + dorada" color="#0891b2">
                <Grid cols={4}>
                    <Input label="Prečnik matične rolne (mm)" value={form.tabak.rezanje.precnikRolne} onChange={v => update("tabak.rezanje.precnikRolne", v)} placeholder="npr. 600" />
                    <Input label="Dužina matične rolne (m)" value={form.tabak.rezanje.duzinaRolne} onChange={v => update("tabak.rezanje.duzinaRolne", v)} placeholder="npr. 6000" />
                    <Input label="Način pakovanja" value={form.tabak.rezanje.nacinPakovanja} onChange={v => update("tabak.rezanje.nacinPakovanja", v)} placeholder="npr. u kutije po 500" />
                    <Input label="Dorada (opis)" value={form.tabak.rezanje.dorada} onChange={v => update("tabak.rezanje.dorada", v)} placeholder="npr. ćoškovi" />
                </Grid>
                <div style={{ display: "flex", gap: 18, flexWrap: "wrap", margin: "12px 0 6px" }}>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontWeight: 800, fontSize: 13, cursor: "pointer" }}>
                        <input type="checkbox" checked={!!form.tabak.presavijanje} onChange={e => update("tabak.presavijanje", e.target.checked)} /> Presavijanje
                    </label>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontWeight: 800, fontSize: 13, cursor: "pointer" }}>
                        <input type="checkbox" checked={!!form.tabak.pakovanjeHrana} onChange={e => update("tabak.pakovanjeHrana", e.target.checked)} /> Pakovanje za hranu
                    </label>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontWeight: 800, fontSize: 13, cursor: "pointer" }}>
                        <input type="checkbox" checked={!!form.tabak.perforacija} onChange={e => update("tabak.perforacija", e.target.checked ? { tip: "linija", odVrha: 50, odDna: 50, sirina: Number(form.tabak.sirina) || 270, visina: 600, razmakRupa: 5, linije: [{ poz: "", strana: "leva", razmak: "" }] } : null)} /> Perforacija
                    </label>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontWeight: 800, fontSize: 13, cursor: "pointer" }}>
                        <input type="checkbox" checked={!!form.tabak.rupe} onChange={e => update("tabak.rupe", e.target.checked ? { rupe: [{ precnik: "", odLeve: "", odVrha: "" }] } : null)} /> Rupe / zumbe
                    </label>
                </div>
                {form.tabak.perforacija && <div style={{ marginTop: 8 }}>
                    <PerforacijaEditor value={form.tabak.perforacija} dizajn={form.tabak.stampa.dizajn} faze={form.faze} onChange={v => update("tabak.perforacija", v)} />
                </div>}
                <TextArea label="📝 Napomena (rezanje / dorada)" value={form.tabak.izradaNapomena || ""} onChange={v => update("tabak.izradaNapomena", v)} placeholder="napomena za rezač (rezanje, dorada, pakovanje)…" />
            </Section>

            <Section title="📐 Prikaz — raspored tabaka iz matične rolne" color="#0891b2">
                <div style={{ fontSize: 12, color: "#64748b", marginBottom: 8 }}>
                    Isti crtež ide na radni nalog za rezanje. {form.tabak.stampa.stampaSe && (form.tabak.stampa.dizajn || {}).url ? "Dizajn (skica štampe)" : "Tabaci"} {form.tabak.perforacija ? "i perforacija " : ""}se vide na svakom tabaku.
                </div>
                {form.tabak.stampa.stampaSe && (form.tabak.stampa.dizajn || {}).url && (() => {
                    const dz = form.tabak.stampa.dizajn || {};
                    const setDz = (patch) => update("tabak.stampa.dizajn", { ...dz, ...patch });
                    const btn = { border: "1px solid #cbd5e1", background: "#fff", borderRadius: 8, padding: "6px 10px", fontWeight: 800, fontSize: 12, cursor: "pointer" };
                    const inp = { width: 70, padding: "6px 8px", border: "1px solid #67e8f9", background: "#fff", borderRadius: 8, fontSize: 12.5, fontWeight: 700, textAlign: "right" };
                    const lab = { fontSize: 10, fontWeight: 800, color: "#64748b", textTransform: "uppercase", display: "block" };
                    return <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "flex-end", marginBottom: 10, padding: "10px 12px", border: "1px solid #a5f3fc", background: "#ecfeff", borderRadius: 10 }}>
                        <span style={{ fontSize: 11.5, fontWeight: 900, color: "#0e7490", alignSelf: "center" }}>🎨 Dizajn na tabaku — rotiraj / razvuci:</span>
                        <button type="button" style={btn} onClick={() => setDz({ rotacija: (((Number(dz.rotacija) || 0) + 270) % 360) })}>↺ −90°</button>
                        <button type="button" style={btn} onClick={() => setDz({ rotacija: (((Number(dz.rotacija) || 0) + 90) % 360) })}>↻ +90°</button>
                        <button type="button" style={btn} onClick={() => setDz({ zrcalo: (dz.zrcalo === -1 ? 1 : -1) })}>⇆ Zrcalo</button>
                        <div><label style={lab}>Širina (%)</label><input type="text" inputMode="decimal" style={inp} value={dz.sirinaPct ?? 100} onChange={(e) => setDz({ sirinaPct: e.target.value })} /></div>
                        <div><label style={lab}>Visina (%)</label><input type="text" inputMode="decimal" style={inp} value={dz.visinaPct ?? 100} onChange={(e) => setDz({ visinaPct: e.target.value })} /></div>
                        <button type="button" style={btn} onClick={() => setDz({ sirinaPct: 100, visinaPct: 100, rotacija: 0, zrcalo: 1 })}>Puna / reset</button>
                    </div>;
                })()}
                <TabakSkica
                    W={Number(form.tabak.sirina) || 0}
                    L={Number(form.tabak.duzina) || 0}
                    WM={Number(form.tabak.sirinaMaterijala) || 0}
                    dizajn={form.tabak.stampa.dizajn || {}}
                    imaStampu={!!form.tabak.stampa.stampaSe && !!((form.tabak.stampa.dizajn || {}).url)}
                    perforacija={form.tabak.perforacija || null}
                    maxWidth={660}
                />
            </Section>
        </>}

        {form.type === "polucrevo" && <>
            <Section title="➰ Polucrevo — dimenzije i zatvaranje" color="#2446b8">
                <Grid cols={4}>
                    <Input label="Naziv" value={form.polucrevo.naziv} onChange={v => update("polucrevo.naziv", v)} placeholder="npr. Polucrevo OPP 40µ 300 mm" />
                    <div>
                        <label style={labelStyle()}>Poručena količina</label>
                        <div style={{ display: "flex", gap: 6 }}>
                            <input type="number" value={form.polucrevo.kolicina || ""} placeholder="npr. 20000"
                                onChange={e => update("polucrevo.kolicina", e.target.value)} style={{ ...fieldStyle(), flex: 1 }} />
                            <select value={form.polucrevo.jedinicaUnosa || "m"} onChange={e => update("polucrevo.jedinicaUnosa", e.target.value)}
                                style={{ ...fieldStyle(), width: 70 }}>
                                <option value="m">m</option>
                                <option value="kg">kg</option>
                            </select>
                        </div>
                    </div>
                    <Input label="Škart (%)" value={form.polucrevo.skart} onChange={v => update("polucrevo.skart", v)} placeholder="5" />
                    <Input label="Pakovanje" value={form.polucrevo.pakovanje} onChange={v => update("polucrevo.pakovanje", v)} placeholder="npr. rolne na paleti" />
                </Grid>

                <Grid cols={4}>
                    <Input label="Širina polucreva (mm)" value={form.polucrevo.sirina} onChange={v => update("polucrevo.sirina", v)} placeholder="npr. 300" />
                    <Input label="Širina materijala — matična (mm)" value={form.polucrevo.sirinaMaterijala}
                        onChange={v => setForm(p => { const n = clone(p); n.polucrevo.sirinaMaterijala = v; n.idealnaSirinaMaterijala = v; return n; })} placeholder="npr. 1040" />
                    <div style={{ alignSelf: "end" }}>
                        <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontWeight: 800, fontSize: 13, cursor: "pointer" }}>
                            <input type="checkbox" checked={!!form.polucrevo.imaVar} onChange={e => update("polucrevo.imaVar", e.target.checked)} /> Uzdužni var (poluzatvoreno)
                        </label>
                    </div>
                    <div style={{ alignSelf: "end" }}>
                        <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontWeight: 800, fontSize: 13, cursor: "pointer" }}>
                            <input type="checkbox" checked={!!form.polucrevo.imaFalta} onChange={e => update("polucrevo.imaFalta", e.target.checked)} /> Falta / dno
                        </label>
                    </div>
                </Grid>
                {form.polucrevo.imaFalta && <Grid cols={4}>
                    <Input label="Falta / dno (mm)" value={form.polucrevo.falta} onChange={v => update("polucrevo.falta", v)} placeholder="npr. 40" />
                </Grid>}

                {(() => {
                    const pc = polucrevoObracun(form);
                    const chip = (lab, val, col) => (
                        <div style={{ ...cardStyle(), padding: 12 }}>
                            <div style={{ fontSize: 10.5, color: "#64748b", fontWeight: 800, textTransform: "uppercase" }}>{lab}</div>
                            <div style={{ fontSize: 20, fontWeight: 950, color: col || "#0f172a" }}>{val}</div>
                        </div>
                    );
                    const fmt = (n) => n ? Number(n).toLocaleString("sr-RS") : "—";
                    return <div style={{ marginTop: 14 }}>
                        <div style={{ fontSize: 12, color: "#64748b", marginBottom: 8 }}>
                            Ravna folija (matična traka) = 2 × širina{form.polucrevo.imaFalta ? " + falta" : ""} = <b>{pc.flatTraka || "—"} mm</b>. Presavijanje ne menja dužinu.
                        </div>
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(5, minmax(0,1fr))", gap: 8 }}>
                            {chip("Ravna traka", (pc.flatTraka || "—") + " mm", "#2446b8")}
                            {chip("Broj traka", pc.N || "—", "#0891b2")}
                            {chip("Metri matične", fmt(pc.metriMatPlus) + " m", "#059669")}
                            {chip("Potrebno kg", fmt(pc.kgUkupno) + " kg", "#dc2626")}
                            {chip("m² (sa škartom)", fmt(pc.m2) + " m²", "#7c3aed")}
                        </div>
                        {pc.otpadMm > 0 && <div style={{ fontSize: 11.5, color: "#b45309", marginTop: 6 }}>Bočni otpad na matičnoj: {pc.otpadMm} mm.</div>}
                        {pc.greske.length > 0 && <div style={{ fontSize: 11.5, color: "#dc2626", marginTop: 6 }}>⚠ {pc.greske.join(" · ")}</div>}
                    </div>;
                })()}
            </Section>

            <Section title="🧱 Materijali (slojevi)" color="#2446b8">
                <div style={{ fontSize: 11.5, color: "#64748b", marginBottom: 8 }}>Isti izbor kao folija: Vrsta · Pod vrsta · Oznaka · Proizvođač · Debljina → težina. <b>Š</b> = sloj se štampa, <b>L</b> = sloj se lakira. Više slojeva → nastaje kaширanje.</div>
                <MaterialLayersOneRowTable
                    title=""
                    layers={form.polucrevo.layers || []}
                    showCena
                    idealnaSirina={form.polucrevo.sirinaMaterijala || form.idealnaSirinaMaterijala || ""}
                    onAdd={() => addLayer("polucrevo")}
                    onRemove={(i) => removeLayer("polucrevo", i)}
                    onPatch={(i, patch) => { Object.entries(patch).forEach(([key, value]) => updateLayer("polucrevo", i, key, value)); }}
                />
                <div style={{ marginTop: 10 }}>
                    <TextArea label="📝 Napomena (materijal)" value={form.polucrevo.materijalNapomena || ""} onChange={v => update("polucrevo.materijalNapomena", v)} placeholder="napomena za pripremu materijala…" />
                </div>
            </Section>

            <Section title="🖨️ Štampa" color="#2446b8">
                <div style={{ marginBottom: 10 }}>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontWeight: 800, fontSize: 13, cursor: "pointer" }}>
                        <input type="checkbox" checked={!!form.polucrevo.stampa.stampaSe} onChange={e => update("polucrevo.stampa.stampaSe", e.target.checked)} />
                        Polucrevo se štampa
                    </label>
                </div>
                {form.polucrevo.stampa.stampaSe && <>
                    <Grid cols={4}>
                        <Input label="Mašina" value={form.polucrevo.stampa.masina} onChange={v => update("polucrevo.stampa.masina", v)} placeholder="npr. Flexo 8" />
                        <Input label="Broj boja" value={form.polucrevo.stampa.brojBoja} onChange={v => update("polucrevo.stampa.brojBoja", v)} placeholder="npr. 4" />
                        <Input label="Štamparija" value={form.polucrevo.stampa.stamparija} onChange={v => update("polucrevo.stampa.stamparija", v)} placeholder="interno / ime" />
                        <Input label="Kliše" value={form.polucrevo.stampa.klise} onChange={v => update("polucrevo.stampa.klise", v)} placeholder="broj klišea" />
                    </Grid>
                    <TextArea label="📝 Napomena (štampa)" value={form.polucrevo.stampa.napomena || ""} onChange={v => update("polucrevo.stampa.napomena", v)} placeholder="napomena za štampu…" />
                    <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px dashed #e2e8f0" }}>
                        <BojeStampeEditor value={form.polucrevo.stampa.boje} onChange={v => update("polucrevo.stampa.boje", v)}
                            kontekst={{
                                sirinaStampe: (form.polucrevo.stampa || {}).sirinaStampe,
                                sirinaMat: form.polucrevo.sirinaMaterijala || form.idealnaSirinaMaterijala,
                                gm2Sum: (() => { const Lg = (form.polucrevo.layers || []); const sel = Lg.filter(l => l.stampa); const base = sel.length ? sel : (Lg.length ? [Lg[0]] : []); return base.reduce((a, l) => a + (bojeNum(l.gm2 ?? l.tezina ?? l.tezinaGm2) || (bojeNum(l.debljina) * bojeNum(l.koeficijent))), 0); })(),
                                kolicinaM: (() => { try { return orderMetraze(form).kol || 0; } catch (e) { return 0; } })(),
                                cene: (form.polucrevo.stampa || {}).ceneBoje, trosak: (form.polucrevo.stampa || {}).trosakBoje
                            }}
                            onMeta={(m) => { if (m.ceneBoje !== undefined) update("polucrevo.stampa.ceneBoje", m.ceneBoje); if (m.trosakBoje !== undefined) update("polucrevo.stampa.trosakBoje", m.trosakBoje); }} />
                    </div>
                    <div style={{ marginTop: 12, borderTop: "1px dashed #cbd5e1", paddingTop: 10 }}>
                        <div style={{ fontSize: 12.5, fontWeight: 900, color: "#2446b8", marginBottom: 6 }}>🎨 Dizajn na rolni — učitaj sliku, pa okreni ↺ ↻ i zrcalo ⇆</div>
                        <RolnaDizajnEditor value={form.polucrevo.stampa.dizajn || {}} faze={form.faze} perfRot={(form.polucrevo.perforacija || {}).dizajnRotacija} perfMir={(form.polucrevo.perforacija || {}).dizajnZrcalo} onChange={v => update("polucrevo.stampa.dizajn", v)} />
                    </div>
                </>}
            </Section>

            <Section title="✨ Lakiranje" color="#2446b8">
                <div style={{ fontSize: 11.5, color: "#64748b", marginBottom: 10 }}>Lak je zasebna operacija kad je sloj označen „L". Jedan sloj → pre kaширanja; dva ili više → spoj, posle kaширanja.</div>
                <Grid cols={3}>
                    <Input label="Tip laka" value={form.polucrevo.lakiranje?.tip || ""} onChange={v => update("polucrevo.lakiranje.tip", v)} />
                    <Input label="Mašina" value={form.polucrevo.lakiranje?.masina || ""} onChange={v => update("polucrevo.lakiranje.masina", v)} />
                    <Input label="Strana (lice/naličje)" value={form.polucrevo.lakiranje?.strana || ""} onChange={v => update("polucrevo.lakiranje.strana", v)} />
                    <Input label="Nanos (g/m²)" value={form.polucrevo.lakiranje?.nanos || ""} onChange={v => update("polucrevo.lakiranje.nanos", v)} />
                    <Input label="Pokrivenost (puna/UV/mat…)" value={form.polucrevo.lakiranje?.pokrivenost || ""} onChange={v => update("polucrevo.lakiranje.pokrivenost", v)} />
                    <Input label="Sušenje" value={form.polucrevo.lakiranje?.susenje || ""} onChange={v => update("polucrevo.lakiranje.susenje", v)} />
                </Grid>
                <div style={{ marginTop: 8 }}><TextArea label="Napomena (lakiranje)" value={form.polucrevo.lakiranje?.napomena || ""} onChange={v => update("polucrevo.lakiranje.napomena", v)} /></div>
            </Section>

            {(form.polucrevo.layers || []).length > 1 && <Section title="🧪 Kaширanje (lamiranje slojeva)" color="#2446b8">
                <Grid cols={4}>
                    <Input label="Tip lepka" value={form.polucrevo.kasiranje.tipLepka} onChange={v => update("polucrevo.kasiranje.tipLepka", v)} placeholder="npr. SOLVENT" />
                    <Input label="Odnos lepka" value={form.polucrevo.kasiranje.odnosLepka} onChange={v => update("polucrevo.kasiranje.odnosLepka", v)} placeholder="npr. 100:5" />
                    <Input label="Nanos lepka (g/m²)" value={form.polucrevo.kasiranje.nanosLepka} onChange={v => update("polucrevo.kasiranje.nanosLepka", v)} placeholder="npr. 3" />
                    <Input label="Broj kaширanja" value={form.polucrevo.kasiranje.brojKasiranja} onChange={v => update("polucrevo.kasiranje.brojKasiranja", v)} placeholder="npr. 1" />
                </Grid>
                <TextArea label="📝 Napomena (kaширanje)" value={form.polucrevo.kasiranje.napomena || ""} onChange={v => update("polucrevo.kasiranje.napomena", v)} placeholder="napomena za kaширanje…" />
            </Section>}

            <Section title="⠿ Perforacija" color="#2446b8">
                <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontWeight: 800, fontSize: 13, cursor: "pointer", marginBottom: 8 }}>
                    <input type="checkbox" checked={!!form.polucrevo.perforacija} onChange={e => update("polucrevo.perforacija", e.target.checked ? { tip: "linija", odVrha: 50, odDna: 50, sirina: Number(form.polucrevo.sirina) || 300, visina: 600, razmakRupa: 5, linije: [{ poz: "", strana: "leva", razmak: "" }] } : null)} /> Ima perforaciju
                </label>
                {form.polucrevo.perforacija && <PerforacijaEditor value={form.polucrevo.perforacija} dizajn={form.polucrevo.stampa.dizajn} faze={form.faze} onChange={v => update("polucrevo.perforacija", v)} />}
            </Section>

            <Section title="✂️ Rezanje (matična → trake ravne folije)" color="#2446b8">
                <Grid cols={4}>
                    <Input label="Širina materijala — matična (mm)" value={form.polucrevo.rezanje.sirinaMaterijala || form.polucrevo.sirinaMaterijala || ""}
                        onChange={v => update("polucrevo.rezanje.sirinaMaterijala", v)} placeholder="npr. 1040" />
                    <div>
                        <label style={labelStyle()}>Širina ravne trake (2×širina + falta)</label>
                        <input disabled style={{ ...fieldStyle(), background: "#eff6ff", color: "#2446b8", fontWeight: 800 }}
                            value={(polucrevoObracun(form).flatTraka || "—") + " mm"} />
                    </div>
                    <div>
                        <label style={labelStyle()}>Broj traka (auto / override)</label>
                        <input type="number" style={fieldStyle()} value={form.polucrevo.rezanje.brojTrakaOverride || ""} placeholder={String(polucrevoObracun(form).N || "—")}
                            onChange={e => update("polucrevo.rezanje.brojTrakaOverride", e.target.value)} />
                    </div>
                    <Input label="Način pakovanja" value={form.polucrevo.rezanje.nacinPakovanja} onChange={v => update("polucrevo.rezanje.nacinPakovanja", v)} placeholder="npr. rolne na paleti" />
                </Grid>
                <Grid cols={4}>
                    <Input label="Prečnik matične rolne (mm)" value={form.polucrevo.rezanje.precnikRolne} onChange={v => update("polucrevo.rezanje.precnikRolne", v)} placeholder="npr. 600" />
                    <Input label="Dužina matične rolne (m)" value={form.polucrevo.rezanje.duzinaRolne} onChange={v => update("polucrevo.rezanje.duzinaRolne", v)} placeholder="npr. 6000" />
                    <div>
                        <label style={labelStyle()}>Suprotna ivica od presavijanja</label>
                        <select style={fieldStyle()} value={form.polucrevo.rezanje.suprotnaIvica || "otvor"} onChange={e => update("polucrevo.rezanje.suprotnaIvica", e.target.value)}>
                            <option value="otvor">Otvor (samo presavijanje)</option>
                            <option value="var">Var (poluzatvoreno)</option>
                        </select>
                    </div>
                    <div style={{ alignSelf: "end", fontSize: 11.5, color: "#64748b", fontWeight: 700 }}>
                        Jedna ivica = <b>presavijanje</b>, suprotna = <b>{form.polucrevo.rezanje.suprotnaIvica === "var" ? "var" : "otvor"}</b>{form.polucrevo.imaFalta ? " · + falta/dno" : ""}.
                    </div>
                </Grid>
                <TextArea label="📝 Napomena (rezanje / formatiranje)" value={form.polucrevo.izradaNapomena || ""} onChange={v => update("polucrevo.izradaNapomena", v)} placeholder="napomena za rezač…" />
            </Section>

            <Section title="➰ Pravljenje creva" color="#2446b8">
                <div style={{ fontSize: 12, color: "#64748b", marginBottom: 8 }}>
                    Zatvaranje: <b>presavijanje</b>{form.polucrevo.imaVar ? " + uzdužni var" : ""}{form.polucrevo.imaFalta ? " + falta/dno" : ""}.
                </div>
                <Grid cols={3}>
                    <Input label="Mašina" value={form.polucrevo.pravljenjeCreva.masina} onChange={v => update("polucrevo.pravljenjeCreva.masina", v)} placeholder="npr. mašina za crevo" />
                    {form.polucrevo.imaVar && <Input label="Pozicija / parametri vara" value={form.polucrevo.pravljenjeCreva.varPozicija} onChange={v => update("polucrevo.pravljenjeCreva.varPozicija", v)} placeholder="npr. ivica, temp. 180°C" />}
                    <Input label="Pakovanje gotovog creva" value={form.polucrevo.pakovanje} onChange={v => update("polucrevo.pakovanje", v)} placeholder="npr. rolne / na paleti" />
                </Grid>
                <TextArea label="📝 Napomena (pravljenje creva)" value={form.polucrevo.pravljenjeCreva.napomena || ""} onChange={v => update("polucrevo.pravljenjeCreva.napomena", v)} placeholder="napomena za izradu creva…" />
            </Section>

            <Section title="📐 Prikaz — raspored traka iz matične + presek creva" color="#2446b8">
                <div style={{ fontSize: 12, color: "#64748b", marginBottom: 8 }}>
                    Isti crtež ide na radni nalog. Svaka ravna traka ima centralnu liniju presavijanja; spoljne ivice su {form.polucrevo.rezanje.suprotnaIvica === "var" ? "var" : "otvor"}{form.polucrevo.imaFalta ? "; dno ima faltu" : ""}.
                </div>
                {(() => {
                    const pc = polucrevoObracun(form);
                    return <PolucrevoSkica
                        sirina={Number(form.polucrevo.sirina) || 0}
                        flat={pc.flatTraka || 0}
                        WM={pc.sirMatMm || 0}
                        N={pc.N || 0}
                        otpad={pc.otpadMm || 0}
                        dizajn={form.polucrevo.stampa.dizajn || {}}
                        imaStampu={!!form.polucrevo.stampa.stampaSe && !!((form.polucrevo.stampa.dizajn || {}).url)}
                        perforacija={form.polucrevo.perforacija || null}
                        imaVar={!!form.polucrevo.imaVar}
                        imaFalta={!!form.polucrevo.imaFalta}
                        falta={Number(form.polucrevo.falta) || 0}
                        imaKlapna={!!form.polucrevo.imaKlapna}
                        klapna={Number(form.polucrevo.klapna) || 0}
                        suprotnaIvica={form.polucrevo.rezanje.suprotnaIvica || (form.polucrevo.imaVar ? "var" : "otvor")}
                        maxWidth={700}
                    />;
                })()}
            </Section>
        </>}

        <Section title={"📚 " + t("tmpl.biblioteka")} color="#0f172a">
            <div style={{ display: "grid", gridTemplateColumns: "repeat(6, minmax(0, 1fr))", gap: 10, marginBottom: 14 }}>
                <div style={{ ...cardStyle(), padding: 12 }}><div style={{ fontSize: 11, color: "#64748b", fontWeight: 800 }}>Ukupno</div><div style={{ fontSize: 24, fontWeight: 950 }}>{saved.length}</div></div>
                <div style={{ ...cardStyle(), padding: 12 }}><div style={{ fontSize: 11, color: "#64748b", fontWeight: 800 }}>Folije</div><div style={{ fontSize: 24, fontWeight: 950, color: BLUE }}>{saved.filter(t => t.tip === "folija").length}</div></div>
                <div style={{ ...cardStyle(), padding: 12 }}><div style={{ fontSize: 11, color: "#64748b", fontWeight: 800 }}>Kese</div><div style={{ fontSize: 24, fontWeight: 950, color: ORANGE }}>{saved.filter(t => t.tip === "kesa").length}</div></div>
                <div style={{ ...cardStyle(), padding: 12 }}><div style={{ fontSize: 11, color: "#64748b", fontWeight: 800 }}>Špulne</div><div style={{ fontSize: 24, fontWeight: 950, color: "#7c3aed" }}>{saved.filter(t => t.tip === "spulna").length}</div></div>
                <div style={{ ...cardStyle(), padding: 12 }}><div style={{ fontSize: 11, color: "#64748b", fontWeight: 800 }}>Tabaci</div><div style={{ fontSize: 24, fontWeight: 950, color: "#0891b2" }}>{saved.filter(t => t.tip === "tabak").length}</div></div>
                <div style={{ ...cardStyle(), padding: 12 }}><div style={{ fontSize: 11, color: "#64748b", fontWeight: 800 }}>Polucreva</div><div style={{ fontSize: 24, fontWeight: 950, color: "#2446b8" }}>{saved.filter(t => t.tip === "polucrevo").length}</div></div>
            </div>
            {saved.length === 0 ? <div style={{ color: "#64748b" }}>Još nema sačuvanih template-a u Product Master bazi. Popuni foliju/kesu/špulnu i klikni „Sačuvaj template”.</div> : <div style={{ display: "grid", gap: 10 }}>
                {saved.map(t => <div key={t.id} style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 12, alignItems: "center", border: "1px solid #e2e8f0", borderRadius: 12, padding: 14, background: "#fff" }}>
                    <div>
                        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                            <b style={{ fontSize: 15 }}>{t.naziv}</b>
                            <span style={{ borderRadius: 999, padding: "4px 9px", fontSize: 11, fontWeight: 900, background: t.tip === "folija" ? "#eef2ff" : t.tip === "kesa" ? "#fff7ed" : "#f5f3ff", color: t.tip === "folija" ? BLUE : t.tip === "kesa" ? "#c2410c" : "#7c3aed" }}>{t.tip}</span>
                            <span style={{ color: "#64748b", fontSize: 12 }}>{t.kupac || "bez kupca"}</span>
                        </div>
                        <div style={{ color: "#64748b", fontSize: 12, marginTop: 4 }}>ID: {t.product_master_id || t.id} · verzija: {t.template_version || "V26"} · sačuvano: {t.created_at ? new Date(t.created_at).toLocaleDateString("sr-RS") : "—"}</div>
                    </div>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
                        <button onClick={async () => { const full = await punTemplejt(t); setForm({ ...clone(defaultForm), ...clone(full.data) }); setActiveTab(full.tip || t.tip); msg && msg("Template učitan"); }} style={{ border: "1px solid #cbd5e1", background: "#fff", borderRadius: 8, padding: "8px 12px", fontWeight: 800, cursor: "pointer" }}>📝 Otvori</button>
                        <button onClick={async () => createCalculationFromTemplate(await punTemplejt(t))} style={{ border: "none", background: GREEN, color: "#fff", borderRadius: 8, padding: "8px 12px", fontWeight: 900, cursor: "pointer" }}>🧮 Kreiraj kalkulaciju</button>
                        <button onClick={async () => createOfferDraft(await punTemplejt(t))} style={{ border: "none", background: BLUE, color: "#fff", borderRadius: 8, padding: "8px 12px", fontWeight: 900, cursor: "pointer" }}>📄 Kreiraj ponudu</button>
                        <button onClick={async () => {
                            const next = saved.filter(x => x.id !== t.id);
                            setSaved(next);   // trenutno ukloni iz prikaza
                            const brisid = t.db_id || (typeof t.id === "number" ? t.id : null);
                            try {
                                if (brisid) await supabase.from("proizvodi").delete().eq("id", brisid);
                                else await supabase.from("proizvodi").delete().eq("template_id", t.template_id || t.id);
                                msg && msg("Template obrisan");
                            } catch (e) {
                                setSaved(saved);   // vrati ako brisanje u bazi ne uspe
                                msg && msg("Brisanje u bazi nije uspelo: " + (e?.message || e), "err");
                            }
                        }} style={{ border: "none", background: RED, color: "#fff", borderRadius: 8, padding: "8px 12px", fontWeight: 900, cursor: "pointer" }}>🗑️</button>
                    </div>
                </div>)}
            </div>}
        </Section>

        {/* ════ MODAL ZA NALOG MATERIJALA ════ */}
        {nalogModal && (() => {
            const layers = (form.type === "folija" ? form.folija?.layers : form.type === "kesa" ? form.kesa?.layers : form.type === "tabak" ? form.tabak?.layers : form.type === "polucrevo" ? form.polucrevo?.layers : form.spulna?.layers) || [];
            const { kol, kolPlus } = orderMetraze(form);
            const sir = Number(form.idealnaSirinaMaterijala) || 0;
            const sirinaM = sir / 1000;
            const COLORS_M = ["#2446b8", "#059669", "#d97706", "#7c3aed", "#dc2626"];
            const ROLES_M = ["Spoljašnji / štampa", "Srednji sloj", "Unutrašnji / var", "Sloj 4", "Sloj 5"];

            function num(v) { return Number(String(v || "").replace(",", ".")) || 0; }
            function fmt(n) { return n ? Number(n).toLocaleString("sr-RS") : "—"; }
            function val(v) { return (v === undefined || v === null || v === "") ? "—" : v; }

            function kandidatiZaSloj(layer) {
                const base = { ideal: Number(form.idealnaSirinaMaterijala) || 0, samoDostupne: true, potrebnoM: kolPlus };
                const strogo = rangirajRolne(nalogRolne, layer, base);
                if (strogo.length || !base.ideal) return strogo;
                // Nema rolne tačne debljine u idealnoj širini → prikaži rolne bliske po debljini (±3µ),
                // ali NIKAD uže od idealne — samo širina ≥ idealna. Poređano: manja debljina → FIFO → šira.
                const siri = rangirajRolne(nalogRolne, layer, { ...base, ignoreWidth: true })
                    .filter(r => (Number(r.sirina) || 0) >= (base.ideal - (base.sirinaTolerancija || 1)));
                return siri.slice().sort((a, b) => {
                    const dba = Number(a.deb) || 0, dbb = Number(b.deb) || 0;
                    if (dba !== dbb) return dba - dbb;                         // manja debljina prvo
                    const da = rolnaDatum(a), db = rolnaDatum(b);
                    if (da !== db) return da - db;                             // FIFO
                    return (Number(a.sirina) || 0) - (Number(b.sirina) || 0);  // bliža idealnoj (uža od širih) prvo
                });
            }

            // --- rad sa kombinacijom rolni po sloju ---
            function izabraneZa(i) {
                return Array.isArray(nalogIzbor[i]) ? nalogIzbor[i] : (nalogIzbor[i] ? [nalogIzbor[i]] : []);
            }
            function skupljenoZa(i) {
                return izabraneZa(i).reduce((s, r) => s + slobodnoM(r), 0);
            }
            // Formatiranje po rolni je OPCIJA (čekboks) po sloju. Uključeno (default) → šira rolna
            // se seče na trake idealne širine (množilac N). Isključeno → šira rolna se NE formatira
            // nego se suzi na rezanju/perforaciji u istom prolazu (množilac 1, bez zasebnog naloga).
            function formatOn(i) { return !(nalogFormat[i] && nalogFormat[i].on === false); }        // default: uključeno
            function imaSiruRolnu(i) { return izabraneZa(i).some(r => trebaFormatiranje(r.sirina, sir)); } // svaka rolna šira od idealne — ne zavisi od čekboksa
            // VAŽNO: množilac (broj traka po rolni) NE zavisi od čekboksa. Prinos je isti bilo da
            // rolnu formatiraš zasebno ili je suziš na rezanju u istom prolazu (broj traka i idealna
            // širina su iz templejta). Čekboks bira SAMO da li se pravi zaseban nalog za formatiranje.
            // Zato uključivanje/isključivanje NIKAD ne menja koliko materijala treba.
            function multRolne(r, i) { return formatMultiplier(r.sirina, sir); }
            function pokrivaEff(i) { return izabraneZa(i).reduce((s, r) => s + slobodnoM(r) * multRolne(r, i), 0); }
            function imaFormatiranje(i) { return formatOn(i) && izabraneZa(i).some(r => trebaFormatiranje(r.sirina, sir)); }
            function ostatakNaStanjeZa(i) { return !!(nalogFormat[i] && nalogFormat[i].ostatakNaStanje); }
            function dodajRolnu(i, r) {
                setNalogIzbor(p => {
                    const cur = Array.isArray(p[i]) ? p[i] : (p[i] ? [p[i]] : []);
                    if (cur.some(x => String(x.id || x.br_rolne) === String(r.id || r.br_rolne))) return p;
                    return { ...p, [i]: [...cur, r] };
                });
            }
            function ukloniRolnu(i, r) {
                setNalogIzbor(p => {
                    const cur = Array.isArray(p[i]) ? p[i] : (p[i] ? [p[i]] : []);
                    return { ...p, [i]: cur.filter(x => String(x.id || x.br_rolne) !== String(r.id || r.br_rolne)) };
                });
            }
            function autoPopuni(i) {
                // Cilj: prvo NAJBLIŽA idealnoj širina, unutar nje potroši male reslove, pa tek onda šire trake.
                const cur = izabraneZa(i);
                const chosen = new Set(cur.map(r => String(r.id || r.br_rolne)));
                const mOf = (r) => slobodnoM(r) * multRolne(r, i);   // EFEKTIVNO — uzima množilac formatiranja (šira rolna daje N traka ako je formatiranje uključeno)
                const bandOf = (r) => Math.floor(Math.max(0, (Number(r.sirina) || 0) - sir) / 25);
                // pool sortiran: širinska traka → FIFO (najstarija) → metraža (reslovi kad je isti datum)
                let pool = kandidatiZaSloj(layers[i]).filter(r => !chosen.has(String(r.id || r.br_rolne)))
                    .slice().sort((a, b) => (bandOf(a) - bandOf(b)) || (rolnaDatum(a) - rolnaDatum(b)) || (mOf(a) - mOf(b)));
                const izabrane = [...cur];
                let zbir = izabrane.reduce((s, r) => s + mOf(r), 0);
                if (!kolPlus) { if (!izabrane.length && pool.length) izabrane.push(pool[0]); setNalogIzbor(p => ({ ...p, [i]: izabrane })); return; }
                while (zbir < kolPlus && pool.length) {
                    // radi u NAJUŽOJ (najbližoj idealnoj) traci; unutar nje uzmi NAJSTARIJU (FIFO)
                    const firstBand = bandOf(pool[0]);
                    const inBand = pool.filter(r => bandOf(r) === firstBand);
                    const pick = inBand[0];   // pool je već FIFO poređan → najstarija u traci
                    izabrane.push(pick);
                    zbir += mOf(pick);
                    pool = pool.filter(r => String(r.id || r.br_rolne) !== String(pick.id || pick.br_rolne));
                }
                setNalogIzbor(p => ({ ...p, [i]: izabrane }));
            }

            const sviIzabrani = layers.every((_, i) => rucniUnos[i] || izabraneZa(i).length > 0);

            return (
                <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
                    <div style={{ background: "#fff", borderRadius: 16, width: "100%", maxWidth: 1320, maxHeight: "94vh", overflow: "hidden", display: "flex", flexDirection: "column", boxShadow: "0 24px 64px rgba(0,0,0,.25)" }}>

                        {/* Modal header */}
                        <div style={{ background: "linear-gradient(135deg,#0f172a,#1e3a8a)", padding: "18px 22px", display: "flex", justifyContent: "space-between", alignItems: "center", flexShrink: 0 }}>
                            <div>
                                <div style={{ color: "#94a3b8", fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.5, marginBottom: 4 }}>{dopunaMode ? "Dopuna materijala — slojevi koji su čekali" : "Nalog za materijal — izbor rolni"}</div>
                                <div style={{ color: "#fff", fontSize: 20, fontWeight: 950 }}>⚡ {form.naziv || "Proizvod"}</div>
                                <div style={{ color: "#64748b", fontSize: 11, marginTop: 3 }}>
                                    {nalogBroj && <><b style={{ color: "#fbbf24", fontSize: 14 }}>{nalogBroj}</b> &nbsp;·&nbsp; </>}
                                    {form.kupac}
                                    &nbsp;·&nbsp; Poručeno: <b style={{ color: "#4ade80" }}>
                                        {form.type === "folija"
                                            ? fmt(Number(form.porucenaKolicina) || 0) + " " + (form.jedinicaUnosa || "m")
                                            : fmt(Number(form.kesa?.kolicina) || 0) + " kom"}
                                    </b>
                                    {(() => {
                                        const om = orderMetraze(form); return om.ban > 1
                                            ? <> &nbsp;·&nbsp; <b style={{ color: "#fbbf24" }}>{om.ban} {form.type === "kesa" ? "bana" : "trake"}</b></> : null;
                                    })()}
                                    &nbsp;·&nbsp; Matična rolna (+škart): <b style={{ color: "#4ade80" }}>{fmt(kolPlus)} m</b>
                                    &nbsp;·&nbsp; Idealna širina: <b style={{ color: "#60a5fa" }}>{val(sir)} mm</b>
                                    <div style={{ fontSize: 10, opacity: .75, marginTop: 3 }}>
                                        Iz magacina se skida <b>{fmt(kolPlus)} m</b> matične rolne po sloju — ne dužina gotove trake.
                                        {nalogBroj && <> Rolne se vezuju za <b>{nalogBroj} · {form.naziv || form.sifra}</b>.</>}
                                    </div>
                                </div>
                            </div>
                            <button onClick={() => { setNalogModal(false); setDopunaMode(false); setDopunaInfo(null); }} style={{ background: "rgba(255,255,255,.1)", border: "none", color: "#fff", borderRadius: 8, width: 36, height: 36, fontSize: 18, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}>×</button>
                        </div>

                        {/* Scrollable body */}
                        <div style={{ flex: 1, overflowY: "auto", padding: "16px 20px" }}>
                            {nalogLoading ? (
                                <div style={{ textAlign: "center", padding: 40 }}>
                                    <div style={{ fontSize: 32, marginBottom: 12 }}>⏳</div>
                                    <div style={{ fontWeight: 800, color: "#64748b" }}>Učitavam stanje magacina...</div>
                                </div>
                            ) : (
                                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                                    {!kolPlus && (
                                        <div style={{ background: "#fffbeb", border: "1px solid #fde68a", borderRadius: 10, padding: "10px 14px", fontSize: 12.5, fontWeight: 700, color: "#92400e" }}>
                                            ⚠️ Poručena količina (m) nije uneta — ne mogu tačno da izračunam potrebu ni da kombinujem rolne. Zatvori, unesi „Poručena količina (m)" u osnovnim podacima, pa ponovo generiši.
                                        </div>
                                    )}
                                    {layers.map((l, i) => {
                                        // DOPUNA: slojevi koji su VEĆ dodeljeni ranije — prikaži ih zaključano, ne diraju se.
                                        if (dopunaMode && dopunaInfo && dopunaInfo.coveredIdx.includes(i)) {
                                            const color0 = COLORS_M[i] || "#64748b";
                                            return (
                                                <div key={i} style={{ border: "1.5px solid #bbf7d0", borderLeft: `4px solid ${color0}`, borderRadius: 10, background: "#f0fdf4", padding: "10px 14px", display: "flex", alignItems: "center", gap: 10 }}>
                                                    <div style={{ width: 30, height: 30, borderRadius: "50%", background: color0, display: "flex", alignItems: "center", justifyContent: "center", color: "#fff", fontWeight: 950, fontSize: 13, flexShrink: 0 }}>{i + 1}</div>
                                                    <div style={{ flex: 1 }}>
                                                        <div style={{ fontWeight: 900, fontSize: 13 }}>{val(l.material || l.materijal || l.tip)} {val(l.oznaka || l.komercijalnaOznaka, "")} {val(l.debljina || l.deb)}µ</div>
                                                        <div style={{ fontSize: 11, color: "#15803d", fontWeight: 800 }}>✓ Materijal već dodeljen ranije — ne dira se u dopuni.</div>
                                                    </div>
                                                </div>
                                            );
                                        }
                                        const izabrane = izabraneZa(i);
                                        const idChosen = new Set(izabrane.map(r => String(r.id || r.br_rolne)));
                                        const dostupne = kandidatiZaSloj(l).filter(r => !idChosen.has(String(r.id || r.br_rolne)));
                                        const g = num(l.gm2 || l.tezina || l.tezinaGm2);
                                        const kgTreb = sirinaM > 0 ? (g * sirinaM * kolPlus / 1000).toFixed(1) : "—";
                                        const skupljeno = skupljenoZa(i);
                                        const pokr = pokrivaEff(i);     // efektivno pokriće (uzima množilac formatiranja po rolni)
                                        const pokriveno = rucniUnos[i] || (kolPlus ? pokr >= kolPlus : izabrane.length > 0);
                                        const isRucni = rucniUnos[i];
                                        const color = COLORS_M[i] || "#64748b";

                                        return (
                                            <div key={i} style={{ border: `1.5px solid ${isRucni ? "#f59e0b" : izabrane.length ? (pokriveno ? "#059669" : "#f59e0b") : "#dc2626"}`, borderLeft: `4px solid ${color}`, borderRadius: 10, overflow: "hidden", background: "#fff" }}>

                                                {/* Sloj header */}
                                                <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", background: color + "08" }}>
                                                    <div style={{ width: 30, height: 30, borderRadius: "50%", background: color, display: "flex", alignItems: "center", justifyContent: "center", color: "#fff", fontWeight: 950, fontSize: 13, flexShrink: 0 }}>{i + 1}</div>
                                                    <div style={{ flex: 1 }}>
                                                        <div style={{ fontWeight: 900, fontSize: 13 }}>{val(l.material || l.materijal || l.tip)} {val(l.oznaka || l.komercijalnaOznaka, "")} {val(l.debljina || l.deb)}µ</div>
                                                        <div style={{ fontSize: 11, color: "#64748b" }}>{ROLES_M[i]} &nbsp;·&nbsp; Potrebno: <b style={{ color: "#dc2626" }}>{kgTreb} kg</b> &nbsp;·&nbsp; {fmt(kolPlus)} m &nbsp;·&nbsp; ~{val(sir)} mm</div>
                                                    </div>
                                                    {/* Toggle ručni unos */}
                                                    <button onClick={() => setRucniUnos(p => ({ ...p, [i]: !p[i] }))}
                                                        style={{ border: `1px solid ${isRucni ? "#f59e0b" : "#e2e8f0"}`, background: isRucni ? "#fffbeb" : "#fff", color: isRucni ? "#d97706" : "#64748b", borderRadius: 7, padding: "5px 12px", fontWeight: 800, fontSize: 11, cursor: "pointer" }}>
                                                        {isRucni ? "📝 Ručni unos" : "📝 Ručni unos"}
                                                    </button>
                                                </div>

                                                <div style={{ padding: "12px 14px" }}>
                                                    {isRucni ? (
                                                        <div>
                                                            <div style={{ fontSize: 10, fontWeight: 800, color: "#64748b", textTransform: "uppercase", marginBottom: 6 }}>Ručni unos br. rolne</div>
                                                            <input
                                                                placeholder="Unesi br. rolne ili LOT..."
                                                                defaultValue={izabrane[0]?.br_rolne || ""}
                                                                onChange={e => {
                                                                    const vi = e.target.value;
                                                                    const found = nalogRolne.find(r => String(r.br_rolne || "").toLowerCase() === vi.toLowerCase());
                                                                    setNalogIzbor(p => ({ ...p, [i]: found ? [found] : [{ br_rolne: vi, sirina: "?", metraza_ost: 0, status: "ručno" }] }));
                                                                }}
                                                                style={{ width: "100%", padding: "9px 12px", border: "1.5px solid #f59e0b", borderRadius: 8, fontSize: 13, fontFamily: "inherit", outline: "none" }}
                                                            />
                                                            <div style={{ fontSize: 10, color: "#92400e", marginTop: 5, fontWeight: 700 }}>⚠️ Ručni unos — magacioner će sam pronaći rolnu po broju</div>
                                                            <button onClick={() => setRucniUnos(p => ({ ...p, [i]: false }))} style={{ marginTop: 8, background: "none", border: "none", color: "#2446b8", fontWeight: 800, fontSize: 11, cursor: "pointer", padding: 0 }}>← Ipak izaberi iz magacina</button>
                                                        </div>
                                                    ) : (
                                                        <div>
                                                            {/* Lista izabranih rolni (kombinacija) */}
                                                            {izabrane.length > 0 ? (() => {
                                                                let preostalo = kolPlus;
                                                                return <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 8 }}>
                                                                    {izabrane.map((r, k) => {
                                                                        const m = slobodnoM(r);
                                                                        const mult = multRolne(r, i);
                                                                        const trebaRoll = kolPlus ? Math.ceil(Math.max(0, preostalo) / mult) : 0;
                                                                        const aloc = kolPlus ? Math.min(m, trebaRoll) : m;
                                                                        preostalo = Math.max(0, preostalo - aloc * mult);
                                                                        return (
                                                                            <div key={r.id || r.br_rolne || k} style={{ display: "flex", alignItems: "center", gap: 10, background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 8, padding: "8px 10px" }}>
                                                                                <div style={{ flex: 1, fontSize: 12, fontWeight: 800, color: "#0f172a", minWidth: 0 }}>
                                                                                    {r.br_rolne} <span style={{ color: "#64748b", fontWeight: 600 }}>· {[r.vrsta, rolnaPodVrsta(r), rolnaOznaka(r)].filter(Boolean).join(" ")} · {(r.deb || r.debljina) ? (r.deb || r.debljina) + "µ · " : ""}{r.sirina}mm · {(r.datum_proizvodnje || r.datum) ? "📅" + (r.datum_proizvodnje || r.datum) + " · " : ""}{r.dobavljac || "—"} · LOT:{r.lot || "—"} · lok:{val(r.lokacija || r.palet)}</span>
                                                                                    {trebaFormatiranje(r.sirina, sir)
                                                                                        ? (() => {
                                                                                            const fpB = formatPlan(r.sirina, sir);
                                                                                            const opis = fpB.trake >= 2
                                                                                                ? (fpB.trake + " trake · izlaz " + fmt(Math.round(aloc * mult)) + " m" + (fpB.ostatak > 1 ? " · ostatak " + fpB.ostatak + " mm" : ""))
                                                                                                : ("suzi na idealnu · ostatak " + fpB.ostatak + " mm");
                                                                                            return formatOn(i)
                                                                                                ? <div style={{ marginTop: 4 }}><span style={{ background: "#ede9fe", color: "#6d28d9", border: "1px solid #ddd6fe", borderRadius: 999, padding: "2px 8px", fontSize: 10, fontWeight: 900 }}>🎞️ formatira se {r.sirina}→{sir} mm · {opis}</span></div>
                                                                                                : <div style={{ marginTop: 4 }}><span style={{ background: "#f1f5f9", color: "#475569", border: "1px solid #cbd5e1", borderRadius: 999, padding: "2px 8px", fontSize: 10, fontWeight: 900 }}>✂️ suzi se na rezanju {r.sirina}→{sir} mm · {opis} · bez zasebnog naloga</span></div>;
                                                                                        })()
                                                                                        : (Number(r.sirina) <= sir + 1
                                                                                            ? <div style={{ marginTop: 4 }}><span style={{ background: "#d1fae5", color: "#065f46", border: "1px solid #a7f3d0", borderRadius: 999, padding: "2px 8px", fontSize: 10, fontWeight: 900 }}>tačna širina — direktno</span></div>
                                                                                            : null)}
                                                                                    {r.napomena ? <div style={{ fontSize: 11, color: "#b45309", background: "#fffbeb", border: "1px solid #fde68a", borderRadius: 7, padding: "3px 7px", marginTop: 4, fontWeight: 700, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>📝 {r.napomena}</div> : null}
                                                                                </div>
                                                                                <div style={{ fontSize: 12, fontWeight: 900, color: "#2446b8", whiteSpace: "nowrap" }}>{fmt(Math.round(aloc))} / {fmt(m)} m</div>
                                                                                <button onClick={() => ukloniRolnu(i, r)} style={{ width: 28, height: 28, border: "1px solid #fecaca", color: "#dc2626", background: "#fff", borderRadius: 7, fontWeight: 900, cursor: "pointer", flexShrink: 0 }}>×</button>
                                                                            </div>
                                                                        );
                                                                    })}
                                                                </div>;
                                                            })() : null}

                                                            {/* ČEKBOKS: formatiranje po sloju — samo kad postoji šira rolna.
                                                                Uključeno (default) = seci na rezaču (N traka). Isključeno = suzi na rezanju u istom prolazu. */}
                                                            {imaSiruRolnu(i) && (() => {
                                                                const on = formatOn(i);
                                                                return (
                                                                    <div style={{ border: `1.5px solid ${on ? "#ddd6fe" : "#e2e8f0"}`, background: on ? "#faf5ff" : "#f8fafc", borderRadius: 10, padding: "9px 12px", marginBottom: 8, display: "flex", alignItems: "center", gap: 10 }}>
                                                                        <button type="button" onClick={() => setNalogFormat(p => ({ ...p, [i]: { ...(p[i] || {}), on: !on } }))}
                                                                            style={{ width: 42, height: 24, borderRadius: 999, border: "none", background: on ? "#7c3aed" : "#cbd5e1", position: "relative", cursor: "pointer", flexShrink: 0, transition: "background .15s" }}>
                                                                            <span style={{ position: "absolute", top: 2, left: on ? 20 : 2, width: 20, height: 20, borderRadius: "50%", background: "#fff", transition: "left .15s" }} />
                                                                        </button>
                                                                        <div style={{ flex: 1 }}>
                                                                            <div style={{ fontSize: 12, fontWeight: 900, color: on ? "#6d28d9" : "#475569" }}>🎞️ Formatiranje na rezaču {on ? "— UKLJUČENO" : "— isključeno"}</div>
                                                                            <div style={{ fontSize: 10.5, color: "#64748b", marginTop: 2 }}>
                                                                                {on
                                                                                    ? "Šira rolna se seče na trake idealne širine kao ZASEBAN nalog za formatiranje (ide na rezač) pre glavne operacije."
                                                                                    : "Isti prinos i ista rezervacija materijala — ali BEZ zasebnog naloga: širu rolnu suziš na rezanju/perforaciji u istom prolazu."}
                                                                            </div>
                                                                        </div>
                                                                    </div>
                                                                );
                                                            })()}

                                                            {/* Zbir: skupljeno / potrebno + progres */}
                                                            <div style={{ background: pokriveno ? "#f0fdf4" : "#fef2f2", border: `1px solid ${pokriveno ? "#bbf7d0" : "#fecaca"}`, borderRadius: 8, padding: "8px 10px", marginBottom: 8 }}>
                                                                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                                                                    <div style={{ fontSize: 11, fontWeight: 800, color: "#64748b" }}>Potrebno: <b style={{ color: "#dc2626" }}>{kgTreb} kg</b> · {fmt(kolPlus)} m ({val(sir)} mm)</div>
                                                                    <div style={{ fontSize: 12, fontWeight: 950, color: pokriveno ? "#059669" : "#dc2626", whiteSpace: "nowrap" }}>
                                                                        Pokriveno {fmt(Math.round(pokr))} m {pokriveno ? "✓" : (kolPlus ? `· nedostaje ${fmt(Math.max(0, kolPlus - pokr))} m` : "")}
                                                                    </div>
                                                                </div>
                                                                {kolPlus > 0 && (
                                                                    <div style={{ height: 7, background: "#e2e8f0", borderRadius: 4, marginTop: 7, overflow: "hidden" }}>
                                                                        <div style={{ height: "100%", width: Math.min(100, (pokr / kolPlus) * 100) + "%", background: pokriveno ? "#16a34a" : "#f59e0b", transition: "width .2s" }} />
                                                                    </div>
                                                                )}
                                                            </div>

                                                            {/* AUTO formatiranje: kad neka izabrana rolna ima bočni ostatak — biraš otpad / na stanje */}
                                                            {(() => {
                                                                if (!imaFormatiranje(i)) return null;
                                                                const imaOstatak = izabrane.some(r => trebaFormatiranje(r.sirina, sir) && formatPlan(r.sirina, sir).ostatak > 0);
                                                                if (!imaOstatak) return null;
                                                                const naStanje = ostatakNaStanjeZa(i);
                                                                return (
                                                                    <div style={{ border: "1.5px solid #ddd6fe", background: "#faf5ff", borderRadius: 10, padding: "10px 12px", marginBottom: 8 }}>
                                                                        <div style={{ fontSize: 11.5, fontWeight: 900, color: "#6d28d9", marginBottom: 6 }}>🎞️ Formatiranje ima bočni ostatak — kuda ide?</div>
                                                                        <div style={{ display: "flex", gap: 6 }}>
                                                                            <button type="button" onClick={() => setNalogFormat(p => ({ ...p, [i]: { ...(p[i] || {}), ostatakNaStanje: false } }))} style={{ border: `1.5px solid ${!naStanje ? "#dc2626" : "#e2e8f0"}`, background: !naStanje ? "#fef2f2" : "#fff", color: !naStanje ? "#b91c1c" : "#64748b", borderRadius: 8, padding: "6px 12px", fontWeight: 800, fontSize: 11, cursor: "pointer" }}>Na otpad</button>
                                                                            <button type="button" onClick={() => setNalogFormat(p => ({ ...p, [i]: { ...(p[i] || {}), ostatakNaStanje: true } }))} style={{ border: `1.5px solid ${naStanje ? "#059669" : "#e2e8f0"}`, background: naStanje ? "#ecfdf5" : "#fff", color: naStanje ? "#065f46" : "#64748b", borderRadius: 8, padding: "6px 12px", fontWeight: 800, fontSize: 11, cursor: "pointer" }}>Na stanje (nova rolna)</button>
                                                                        </div>
                                                                    </div>
                                                                );
                                                            })()}

                                                            {/* Dodaj rolnu / auto-popuni */}
                                                            {dostupne.length > 0 ? (
                                                                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                                                                    <select value="" onChange={e => { const r = nalogRolne.find(x => String(x.id || x.br_rolne) === e.target.value); if (r) dodajRolnu(i, r); }}
                                                                        style={{ flex: 1, padding: "9px 10px", border: "1.5px solid #cbd5e1", borderRadius: 8, fontSize: 12, fontFamily: "inherit", background: "#fff", outline: "none" }}>
                                                                        <option value="">+ Dodaj rolnu iz magacina ({dostupne.length}) — poređano po FIFO…</option>
                                                                        {dostupne.map(r => {
                                                                            const slob = slobodnoM(r);
                                                                            const ukupno = num(r.metraza_ost || r.metraza);
                                                                            const delim = (Number(r.rezervisano) || 0) > 0 && slob > 0;
                                                                            const ostatak = slob > 0 && slob < 1000; // mali reslo
                                                                            const pv = rolnaPodVrsta(r), oz = rolnaOznaka(r);
                                                                            const dp = r.datum_proizvodnje || r.datum || "";
                                                                            const mtekst = delim ? (slob.toLocaleString("sr-RS") + "m slob. od " + ukupno.toLocaleString("sr-RS")) : (slob.toLocaleString("sr-RS") + "m");
                                                                            const opis = [r.br_rolne, [r.vrsta, pv, oz].filter(Boolean).join(" "), (r.deb || r.debljina) ? (r.deb || r.debljina) + "µ" : "", r.sirina + "mm", mtekst, num(r.kg_neto || r.kg).toFixed(0) + "kg", dp ? ("📅" + dp) : "", r.dobavljac || "—", "LOT:" + (r.lot || "—")].filter(Boolean).join(" · ");
                                                                            return <option key={r.id || r.br_rolne} value={String(r.id || r.br_rolne)}>{opis}{delim ? "  · delimično rez." : (ostatak ? "  · reslo" : "")}</option>;
                                                                        })}
                                                                    </select>
                                                                    <button onClick={() => autoPopuni(i)} title="Auto-popuni kombinaciju" style={{ border: "1px solid #cbd5e1", background: "#fff", color: "#2446b8", borderRadius: 8, padding: "9px 12px", fontWeight: 800, fontSize: 11, cursor: "pointer", whiteSpace: "nowrap" }}>↺ Auto</button>
                                                                </div>
                                                            ) : izabrane.length === 0 ? (
                                                                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                                                    <span style={{ fontSize: 11, color: "#dc2626", fontWeight: 800 }}>❌ Nema odgovarajućih rolni u magacinu</span>
                                                                    <button onClick={() => setRucniUnos(p => ({ ...p, [i]: true }))} style={{ background: "none", border: "none", color: "#d97706", fontWeight: 800, fontSize: 11, cursor: "pointer", textDecoration: "underline" }}>Ručni unos →</button>
                                                                </div>
                                                            ) : (
                                                                <div style={{ fontSize: 11, color: "#64748b", fontWeight: 700 }}>Sve odgovarajuće rolne su dodate.</div>
                                                            )}
                                                        </div>
                                                    )}
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>

                        {/* Footer */}
                        <div style={{ borderTop: "1px solid #e2e8f0", padding: "14px 20px", display: "flex", justifyContent: "space-between", alignItems: "center", background: "#f8fafc", flexShrink: 0 }}>
                            {nalogSaved ? (
                                <div style={{ display: "flex", alignItems: "center", gap: 10, flex: 1 }}>
                                    <div style={{ fontSize: 22 }}>✅</div>
                                    <div>
                                        <div style={{ fontWeight: 900, fontSize: 13, color: "#059669" }}>{dopunaMode ? "Materijal dopunjen!" : "Nalog kreiran i poslat magacioneru!"}</div>
                                        <div style={{ fontSize: 11, color: "#64748b" }}>{dopunaMode ? "Nove rolne su rezervisane i poslate magacioneru na spremanje. Otključane operacije su sada aktivne." : "Rolne su rezervisane u magacinu. Magacioner vidi nalog sa lokacijama i QR kodovima."}</div>
                                    </div>
                                    <button onClick={() => { setNalogModal(false); setDopunaMode(false); setDopunaInfo(null); }} style={{ marginLeft: "auto", background: "#059669", color: "#fff", border: "none", borderRadius: 8, padding: "9px 20px", fontWeight: 800, fontSize: 13, cursor: "pointer" }}>Zatvori</button>
                                </div>
                            ) : (
                                (() => {
                                    // ── DOPUNA MATERIJALA ──
                                    if (dopunaMode && dopunaInfo) {
                                        const tgt = dopunaInfo.targetIdx;
                                        const covNow = tgt.filter(i => rucniUnos[i] || (kolPlus ? pokrivaEff(i) >= kolPlus : izabraneZa(i).length > 0));
                                        const nedovoljno = tgt.filter(i => !rucniUnos[i] && izabraneZa(i).length > 0 && kolPlus && pokrivaEff(i) < kolPlus);
                                        const canDop = covNow.length > 0 && nedovoljno.length === 0;
                                        const svePokr = covNow.length === tgt.length;
                                        return <>
                                            <div style={{ fontSize: 12, color: "#64748b" }}>
                                                {nedovoljno.length
                                                    ? <span style={{ color: "#dc2626", fontWeight: 800 }}>Sloj {nedovoljno.map(i => i + 1).join(", ")} nema dovoljno — dodaj još rolni</span>
                                                    : svePokr
                                                        ? <span style={{ color: "#059669", fontWeight: 800 }}>✓ Svi slojevi koji su čekali sada imaju materijal</span>
                                                        : canDop
                                                            ? <span style={{ color: "#d97706", fontWeight: 800 }}>⏳ Delimična dopuna — sloj {tgt.filter(i => !covNow.includes(i)).map(i => i + 1).join(", ")} i dalje čeka</span>
                                                            : <span style={{ color: "#dc2626", fontWeight: 800 }}>Dodeli materijal bar jednom sloju</span>}
                                                &nbsp;·&nbsp; {covNow.length} / {tgt.length} slojeva dopunjeno
                                            </div>
                                            <div style={{ display: "flex", gap: 8 }}>
                                                <button onClick={() => { setNalogModal(false); setDopunaMode(false); setDopunaInfo(null); }} style={{ border: "1px solid #e2e8f0", background: "#fff", borderRadius: 8, padding: "9px 18px", fontWeight: 800, fontSize: 13, cursor: "pointer" }}>Otkaži</button>
                                                <button onClick={potvrdiDopunaMaterijal} disabled={nalogSaving || !canDop}
                                                    style={{ background: canDop ? (svePokr ? "#059669" : "#d97706") : "#94a3b8", color: "#fff", border: "none", borderRadius: 8, padding: "9px 22px", fontWeight: 900, fontSize: 13, cursor: canDop ? "pointer" : "default", opacity: nalogSaving ? 0.7 : 1 }}>
                                                    {nalogSaving ? "Dopunjavam..." : "✓ Potvrdi dopunu materijala"}
                                                </button>
                                            </div>
                                        </>;
                                    }
                                    const pinfo = pokriceInfo();
                                    const nedBr = pinfo.nedodeljeniIdx.map(i => i + 1);
                                    // Labela i boja dugmeta po stvarnom pokriću (ne po „ima izabranu rolnu"):
                                    //  • nepokriven sloj (ima rolne ali nedovoljno) → blokira
                                    //  • sve pokriveno → zeleno „Potvrdi i pošalji"
                                    //  • deo pokriven → narandžasto „Pošalji delimično (štampa)"
                                    //  • ništa pokriveno → narandžasto „Pošalji bez materijala (čeka dopunu)"
                                    const btnLabel = nalogSaving ? "Kreiram nalog..."
                                        : !pinfo.delimican ? "✓ Potvrdi i pošalji magacioneru"
                                            : pinfo.sveCeka ? "⏳ Pošalji bez materijala (čeka dopunu)"
                                                : "⏳ Pošalji delimično (štampa)";
                                    return <>
                                        <div style={{ fontSize: 12, color: "#64748b" }}>
                                            {pinfo.nepokriveniIdx.length
                                                ? <span style={{ color: "#dc2626", fontWeight: 800 }}>Sloj {pinfo.nepokriveniIdx.map(i => i + 1).join(", ")} nema dovoljno — dodaj još rolni ili ukloni izbor (pa ide kao „čeka materijal")</span>
                                                : !pinfo.delimican
                                                    ? <span style={{ color: "#059669", fontWeight: 800 }}>✓ Svi slojevi pokriveni</span>
                                                    : pinfo.sveCeka
                                                        ? <span style={{ color: "#d97706", fontWeight: 800 }}>⏳ Ceo nalog čeka materijal — kreira se kao „čeka materijal", dopuniš kad rolna stigne</span>
                                                        : <span style={{ color: "#d97706", fontWeight: 800 }}>⏳ Delimičan nalog — sloj {nedBr.join(", ")} ide kao „čeka materijal"</span>}
                                            &nbsp;·&nbsp; {pinfo.coveredIdx.length} / {layers.length} slojeva pokriveno
                                        </div>
                                        <div style={{ display: "flex", gap: 8 }}>
                                            <button onClick={() => setNalogModal(false)} style={{ border: "1px solid #e2e8f0", background: "#fff", borderRadius: 8, padding: "9px 18px", fontWeight: 800, fontSize: 13, cursor: "pointer" }}>Otkaži</button>
                                            <button onClick={potvrdiNalogMaterijal} disabled={nalogSaving || !pinfo.canSend}
                                                style={{ background: pinfo.canSend ? (pinfo.delimican ? "#d97706" : "#059669") : "#94a3b8", color: "#fff", border: "none", borderRadius: 8, padding: "9px 22px", fontWeight: 900, fontSize: 13, cursor: pinfo.canSend ? "pointer" : "default", opacity: nalogSaving ? 0.7 : 1 }}>
                                                {btnLabel}
                                            </button>
                                        </div>
                                    </>;
                                })()
                            )}
                        </div>
                    </div>
                </div>
            );
        })()}

        {/* ════ MODAL — REZANJE NA FORMATE (folija formati) ════ */}
        {formatiModal && (() => {
            const fmt = (x) => Number(x || 0).toLocaleString("sr-RS");
            const z = formatiPlan && formatiPlan.zbirno;
            const perfById = (formatiPlan && formatiPlan.perfById) || {};
            const perfLabel = (pid) => { const p = pid && perfById[pid] && perfById[pid].perforacija; return p ? (p.tip === "rupe" ? "perf: makro" : "perf: mikro") : null; };
            return (
                <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
                    <div style={{ background: "#fff", borderRadius: 16, width: "100%", maxWidth: 980, maxHeight: "94vh", overflow: "hidden", display: "flex", flexDirection: "column", boxShadow: "0 24px 64px rgba(0,0,0,.25)" }}>
                        <div style={{ background: "linear-gradient(135deg,#0f172a,#0f766e)", padding: "18px 22px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                            <div>
                                <div style={{ color: "#99f6e4", fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.5 }}>{formatiDopuna ? "Dopuna materijala — rezanje na formate" : "Rezanje na formate + perforacija"}</div>
                                <div style={{ color: "#fff", fontSize: 20, fontWeight: 950 }}>{formatiDopuna ? "⏳ " : "✂️ "}{form.naziv || "Proizvod"}</div>
                                <div style={{ color: "#cbd5e1", fontSize: 11, marginTop: 3 }}>{form.kupac}{(formatiBroj || (formatiDopuna && formatiDopuna.broj)) ? <> &nbsp;·&nbsp; <b style={{ color: "#fbbf24", fontSize: 13 }}>{formatiBroj || formatiDopuna.broj}</b></> : null}</div>
                            </div>
                            <button onClick={() => { setFormatiModal(false); setFormatiPlan(null); setFormatiDopuna(null); }} style={{ background: "rgba(255,255,255,.1)", border: "none", color: "#fff", borderRadius: 8, width: 36, height: 36, fontSize: 18, cursor: "pointer" }}>×</button>
                        </div>

                        <div style={{ flex: 1, overflowY: "auto", padding: "16px 20px" }}>
                            {formatiLoading ? (
                                <div style={{ textAlign: "center", padding: 40 }}><div style={{ fontSize: 32, marginBottom: 12 }}>⏳</div><div style={{ fontWeight: 800, color: "#64748b" }}>Biram najbolje matične rolne…</div></div>
                            ) : !formatiPlan ? null : (
                                <>
                                    {/* ── IZBOR MATIČNIH ROLNI (FIFO) — ručno dodaj/izbaci, plan se odmah preračuna ── */}
                                    {(() => {
                                        const m = formatiMaterijal();
                                        const matLinija = [m.vrsta, m.pod_vrsta, m.oznaka, m.debljina ? m.debljina + "µ" : ""].filter(Boolean).join(" · ") || "Matični materijal";
                                        const slob = (r) => Math.round(nnum(r.metraza_ost ?? r.metraza) - nnum(r.rezervisano));
                                        const izabrane = (formatiSveRolne || []).filter(r => formatiIzbor.includes(String(r.br_rolne)));
                                        const kand = formatiKandidati().filter(r => !formatiIzbor.includes(String(r.br_rolne)));
                                        return (
                                            <div style={{ border: "1.5px solid #1d4ed8", borderRadius: 14, padding: "12px 14px", marginBottom: 14, background: "#f8fbff" }}>
                                                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 10, flexWrap: "wrap" }}>
                                                    <div><div style={{ fontWeight: 900, fontSize: 14 }}>{matLinija}</div><div style={{ fontSize: 11.5, color: "#64748b" }}>Izbor matičnih rolni za formatiranje · poređano po FIFO</div></div>
                                                    <button onClick={autoFormatiRolne} style={{ border: "1px solid #cbd5e1", background: "#fff", borderRadius: 9, padding: "8px 14px", fontWeight: 800, fontSize: 12.5, cursor: "pointer" }}>↺ Auto (FIFO)</button>
                                                </div>
                                                {izabrane.length === 0 ? <div style={{ color: "#94a3b8", fontWeight: 700, fontSize: 12.5, padding: "6px 0" }}>Nijedna rolna nije izabrana — dodaj ispod ili klikni „Auto".</div> :
                                                    izabrane.map((r) => (
                                                        <div key={r.br_rolne} style={{ display: "flex", alignItems: "center", gap: 10, background: "#fff", border: "1px solid #e2e8f0", borderRadius: 10, padding: "9px 11px", marginBottom: 7 }}>
                                                            <div style={{ flex: 1, minWidth: 0 }}>
                                                                <div style={{ fontWeight: 900, fontSize: 12.5 }}>{r.br_rolne}</div>
                                                                <div style={{ fontSize: 11, color: "#475569" }}>{[r.vrsta, r.pod_vrsta, r.oznaka_materijala, (nnum(r.deb) ? nnum(r.deb) + "µ" : ""), (nnum(r.sirina) ? nnum(r.sirina) + " mm" : "")].filter(Boolean).join(" · ")}{(r.datum_prijema || r.datum) ? " · 📅 " + String(r.datum_prijema || r.datum).slice(0, 10) : ""}{r.dobavljac ? " · " + r.dobavljac : ""}{r.lot ? " · LOT:" + r.lot : ""}{r.lokacija ? " · lok:" + r.lokacija : ""}</div>
                                                            </div>
                                                            <div style={{ fontWeight: 900, color: "#1d4ed8", fontSize: 12.5, whiteSpace: "nowrap" }}>{fmt(slob(r))} m</div>
                                                            <div onClick={() => izbaciFormatiRolnu(r.br_rolne)} style={{ width: 24, height: 24, border: "1px solid #fecaca", color: "#ef4444", borderRadius: 7, display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 900, cursor: "pointer" }}>×</div>
                                                        </div>
                                                    ))}
                                                <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                                                    <select value="" onChange={(e) => { dodajFormatiRolnu(e.target.value); e.target.value = ""; }} style={{ ...fieldStyle(), flex: 1, cursor: "pointer" }}>
                                                        <option value="">+ Dodaj rolnu iz magacina ({kand.length}) — poređano po FIFO…</option>
                                                        {kand.slice(0, 200).map((r) => (
                                                            <option key={r.br_rolne} value={r.br_rolne}>{r.br_rolne} · {[r.oznaka_materijala, (nnum(r.deb) ? nnum(r.deb) + "µ" : ""), (nnum(r.sirina) ? nnum(r.sirina) + "mm" : "")].filter(Boolean).join(" ")} · {fmt(slob(r))} m{r.lokacija ? " · " + r.lokacija : ""}</option>
                                                        ))}
                                                    </select>
                                                    <button onClick={autoFormatiRolne} style={{ border: "1px solid #cbd5e1", background: "#fff", borderRadius: 9, padding: "9px 14px", fontWeight: 800, fontSize: 12.5, cursor: "pointer", whiteSpace: "nowrap" }}>↺ Auto</button>
                                                </div>
                                            </div>
                                        );
                                    })()}
                                    <div style={{ display: "flex", gap: 10, marginBottom: 14, flexWrap: "wrap" }}>
                                        {[["Matičnih rolni", z.maticnih, "#2446b8"], ["Iskorišćenje", (z.iskoriscenje_pct || 0) + "%", (z.iskoriscenje_pct >= 90 ? "#059669" : "#d97706")], ["Nastalih rolni", z.pokriveno_rolni, "#059669"], ["Fali rolni", z.fali_rolni, z.fali_rolni ? "#dc2626" : "#94a3b8"]].map(([l, v, c]) => (
                                            <div key={l} style={{ flex: 1, minWidth: 120, background: "#fff", border: "1px solid #e2e8f0", borderRadius: 12, padding: "12px 14px" }}>
                                                <div style={{ fontSize: 10, color: "#64748b", fontWeight: 800, textTransform: "uppercase" }}>{l}</div>
                                                <div style={{ fontSize: 20, fontWeight: 900, color: c }}>{v}</div>
                                            </div>
                                        ))}
                                    </div>

                                    {(formatiPlan.nalozi || []).map((n, ni) => (
                                        <div key={ni} style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 14, padding: 14, marginBottom: 12 }}>
                                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", borderBottom: "2px solid #eef2f7", paddingBottom: 8, marginBottom: 10 }}>
                                                <div style={{ fontWeight: 900 }}><span style={{ color: "#0f766e" }}>Matična {n.br_rolne || n.maticna_id}</span><span style={{ color: "#94a3b8", fontWeight: 700, marginLeft: 8, fontSize: 12 }}>{n.sirina_mm} mm</span></div>
                                                <div style={{ fontSize: 12, color: "#475569", fontWeight: 800 }}>utrošak {fmt(n.utrosak_m)} m</div>
                                            </div>
                                            {(n.plan_reza || []).map((s, k) => (
                                                <div key={k} style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", padding: "6px 0", borderTop: k ? "1px dashed #eef2f7" : "none" }}>
                                                    <span style={{ fontSize: 11, fontWeight: 900, color: "#334155", minWidth: 86 }}>segment {fmt(s.duzina_m)} m</span>
                                                    {(s.trake || []).map((t, ti) => {
                                                        const stanje = t.potreba_id == null;   // bez potreba_id = bočni ostatak → stanje
                                                        const pl = perfLabel(t.potreba_id);
                                                        return (
                                                            <span key={ti} style={{ display: "inline-flex", alignItems: "center", gap: 6, border: `1px solid ${stanje ? "#cbd5e1" : "#bfdbfe"}`, background: stanje ? "#f8fafc" : "#eff6ff", color: stanje ? "#64748b" : "#1d4ed8", borderRadius: 8, padding: "4px 9px", fontSize: 11.5, fontWeight: 800 }}>
                                                                {t.sirina_mm} mm
                                                                <span style={{ fontWeight: 600, opacity: .8 }}>{stanje ? "→ stanje" : ""}</span>
                                                                {pl && <span style={{ background: "#ffedd5", color: "#9a3412", borderRadius: 6, padding: "1px 6px", fontSize: 10, fontWeight: 900 }}>{pl}</span>}
                                                            </span>
                                                        );
                                                    })}
                                                    {s.otpad_mm > 0 && <span style={{ border: "1px dashed #fca5a5", color: "#dc2626", borderRadius: 8, padding: "4px 9px", fontSize: 11, fontWeight: 800 }}>otpad {s.otpad_mm} mm</span>}
                                                </div>
                                            ))}
                                        </div>
                                    ))}

                                    {(formatiPlan.fali || []).length > 0 && (
                                        <div style={{ background: "#fff5f5", border: "1px solid #fecaca", borderRadius: 12, padding: 14, marginBottom: 12 }}>
                                            <div style={{ fontSize: 10, color: "#dc2626", fontWeight: 900, textTransform: "uppercase", marginBottom: 8 }}>Fali — ručno rešiti</div>
                                            {formatiPlan.fali.map((f, i) => <div key={i} style={{ fontSize: 12.5, color: "#991b1b", fontWeight: 700, padding: "2px 0" }}>{f.rolni_kom}× {f.sirina_mm} mm × {fmt(f.duzina_m)} m — <b>{f.razlog}</b></div>)}
                                        </div>
                                    )}
                                    {(formatiPlan.na_stanje || []).length > 0 && (
                                        <div style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 12, padding: 14 }}>
                                            <div style={{ fontSize: 10, color: "#64748b", fontWeight: 900, textTransform: "uppercase", marginBottom: 8 }}>Bočni ostaci → na stanje (nove rolne)</div>
                                            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>{formatiPlan.na_stanje.map((s, i) => <span key={i} style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 8, padding: "5px 10px", fontSize: 12, fontWeight: 800, color: "#475569" }}>{s.sirina_mm} mm × {fmt(s.duzina_m)} m</span>)}</div>
                                        </div>
                                    )}
                                </>
                            )}
                        </div>

                        <div style={{ borderTop: "1px solid #e2e8f0", padding: "14px 20px", display: "flex", justifyContent: "space-between", alignItems: "center", background: "#f8fafc", flexWrap: "wrap", gap: 8 }}>
                            {formatiSaved ? (
                                <>
                                    <div style={{ fontWeight: 900, fontSize: 13, color: "#059669" }}>{formatiDopuna ? "✅ Materijal dopunjen — rezanje otključano." : "✅ Nalog kreiran."}</div>
                                    <button onClick={() => { setFormatiModal(false); setFormatiPlan(null); setFormatiDopuna(null); }} style={{ background: "#059669", color: "#fff", border: "none", borderRadius: 8, padding: "9px 20px", fontWeight: 800, fontSize: 13, cursor: "pointer" }}>Zatvori</button>
                                </>
                            ) : (
                                <>
                                    <div style={{ fontSize: 12, color: "#64748b" }}>{formatiPlan ? <>Matičnih: <b>{z.maticnih}</b> · otpad ukupno <b>{fmt(z.otpad_mm_m)}</b> mm·m{z.fali_rolni ? <span style={{ color: "#dc2626", fontWeight: 800 }}> · fali {z.fali_rolni} rolni</span> : null}</> : ""}</div>
                                    {(() => {
                                        // JEDNO dugme koje se prilagođava (kao kod folije/kese/špulne):
                                        //  • pokriveno (ima dovoljno matičnih, bez „fali") → Kreiraj nalog (sa materijalom)
                                        //  • nije pokriveno (nema/fali) → Pošalji bez materijala (čeka dopunu)
                                        const pokriveno = !!(formatiPlan && formatiPlan.nalozi && formatiPlan.nalozi.length && !(formatiPlan.fali && formatiPlan.fali.length));
                                        const busy = formatiSaving || formatiLoading;
                                        // DOPUNA: može samo kad je sad pokriveno (materijal stigao)
                                        if (formatiDopuna) {
                                            return <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                                                <button onClick={() => { setFormatiModal(false); setFormatiPlan(null); setFormatiDopuna(null); }} style={{ border: "1px solid #e2e8f0", background: "#fff", borderRadius: 8, padding: "9px 18px", fontWeight: 800, fontSize: 13, cursor: "pointer" }}>Otkaži</button>
                                                <button onClick={() => potvrdiNalogFormati()} disabled={busy || !pokriveno}
                                                    title={pokriveno ? "" : "Još nema dovoljno matične rolne na stanju."}
                                                    style={{ background: (pokriveno && !busy) ? "#0f766e" : "#94a3b8", color: "#fff", border: "none", borderRadius: 8, padding: "9px 22px", fontWeight: 900, fontSize: 13, cursor: pokriveno ? "pointer" : "default" }}>
                                                    {formatiSaving ? "Dopunjavam…" : "📦 Dopuni materijal"}
                                                </button>
                                            </div>;
                                        }
                                        // KREIRANJE: jedno dugme — sa materijalom ili bez (čeka dopunu)
                                        return <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                                            <button onClick={() => { setFormatiModal(false); setFormatiPlan(null); setFormatiDopuna(null); }} style={{ border: "1px solid #e2e8f0", background: "#fff", borderRadius: 8, padding: "9px 18px", fontWeight: 800, fontSize: 13, cursor: "pointer" }}>Otkaži</button>
                                            <button onClick={() => potvrdiNalogFormati({ bezMaterijala: !pokriveno })} disabled={busy}
                                                title={pokriveno ? "Kreiraj nalog — matične rolne se rezervišu magacioneru." : "Nema dovoljno materijala — nalog se kreira kao „čeka materijal“; dopuniš ga kad rolna stigne."}
                                                style={{ background: busy ? "#94a3b8" : (pokriveno ? "#0f766e" : "#f97316"), color: "#fff", border: "none", borderRadius: 8, padding: "9px 22px", fontWeight: 900, fontSize: 13, cursor: "pointer" }}>
                                                {formatiSaving ? "Kreiram…" : (pokriveno ? "✓ Kreiraj nalog (rezanje + perforacija)" : "⏳ Pošalji bez materijala (čeka dopunu)")}
                                            </button>
                                        </div>;
                                    })()}
                                </>
                            )}
                        </div>
                    </div>
                </div>
            );
        })()}

    </div>;
}

function Grid({ children, cols = 3 }) {
    return <div style={{ display: "grid", gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gap: 12 }}>{children}</div>;
}

// Pretvara sirovi ključ (smerNamotavanja, brojBoja...) u čitljivu labelu sa razmacima.
const LABELE_MAP = {
    smerNamotavanja: "Smer namotavanja", brojBoja: "Broj boja", brojKasiranja: "Broj kaширanja",
    tipLepka: "Tip lepka", odnosLepka: "Odnos lepka", nanosLepka: "Nanos lepka",
    maxMetara: "Max metara", rolniPoPaleti: "Rolni po paleti", sideA: "Side A", sideB: "Side B",
    tezinaBruto: "Težina bruto", tipKese: "Tip kese", jedinicaUnosa: "Jedinica unosa",
    transportKg: "Transport €/kg", obimValjka: "Obim valjka", precnikHilzne: "Prečnik hilzne",
    smerOdmotavanja: "Smer odmotavanja", tipNamotavanja: "Tip namotavanja",
    sirinaMaterijala: "Širina materijala", idealnaSirina: "Idealna širina", debljina: "Debljina",
    masina: "Mašina", strana: "Strana", nanos: "Nanos", pokrivenost: "Pokrivenost", susenje: "Sušenje",
    napomena: "Napomena", stamparija: "Štamparija", klise: "Kliše", hilzna: "Hilzna",
};
function lepaLabela(k) {
    if (LABELE_MAP[k]) return LABELE_MAP[k];
    // camelCase → "Camel case", prvo slovo veliko
    const razmaknuto = String(k).replace(/([a-z\u0161\u0111\u010d\u0107\u017e])([A-Z\u0160\u0110\u010c\u0106\u017d])/g, "$1 $2").replace(/[_-]+/g, " ");
    return razmaknuto.charAt(0).toUpperCase() + razmaknuto.slice(1);
}

function Input({ label, value, onChange, type = "text", placeholder = "" }) {
    return <div><label style={labelStyle()}>{lepaLabela(label)}</label><input type={type} value={value || ""} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} style={fieldStyle()} /></div>;
}

// Višeredno polje za duže napomene — može ručno da se razvuče (resize) i само raste.
function TextArea({ label, value, onChange, placeholder = "", rows = 3 }) {
    return <div><label style={labelStyle()}>{lepaLabela(label)}</label>
        <textarea value={value || ""} placeholder={placeholder} rows={rows} onChange={(e) => onChange(e.target.value)}
            style={{ ...fieldStyle(), minHeight: 68, resize: "vertical", lineHeight: 1.45, fontFamily: "inherit" }} /></div>;
}

// ── AUTO-ORIJENTACIJA DIZAJNA ZA ŠTAMPU ──────────────────────────────────────
// Dizajn se postavlja JEDNOM — kako izgleda na FINALNOJ ROLNI. Sistem računa UNAZAD
// kroz operacije kako mora da ide na ŠTAMPI. Svaki prolaz štampanog materijala kroz
// mašinu okreće ga 180° (noge↔glava). Lak na NEŠTAMPANOM sloju ne okreće. Reverzna
// štampa (naličje / štampa „unutra") dodaje ogledalo. Ručna korekcija uvek ima prednost.
function flipInfoStampe(form) {
    const f = (form && form.folija) || {};
    const L = Array.isArray(f.layers) ? f.layers : [];
    const st = f.stampa || {};
    const imaStampa = L.some(l => l && (l.stampa || l.st || l["Š"])) || bojeNum(st.brojBoja) > 0
        || (Array.isArray(st.boje) && st.boje.some(b => b && b.tip !== "Lak"));
    const brLak = L.filter(l => l && l.lak).length;
    const imaKas = L.length > 1;
    // Lak okreće štampani web samo ako je lak NA štampanom sloju (ili na spoju posle kaширanja).
    const stampaniIdx = L.map((l, i) => (l && (l.stampa || l.st || l["Š"])) ? i : -1).filter(i => i >= 0);
    const lakIdx = L.map((l, i) => (l && l.lak) ? i : -1).filter(i => i >= 0);
    const lakNaSpoj = brLak >= 2 && imaKas;
    const lakOkrece = lakIdx.length > 0 && (lakNaSpoj || lakIdx.some(i => stampaniIdx.includes(i)));
    // Okreti posle štampe (štampani web prolazi i premotava se): lak(ako dira štampu) + kaширanje + rezanje.
    let flips = 0;
    if (lakOkrece) flips += 1;
    if (imaKas) flips += 1;
    flips += 1; // perforacija/rezanje — finalni prolaz za foliju
    // Reverzna štampa (naličje / „unutra") → ogledalo.
    const strana = (String(st.strana || "") + " " + String((f.finalRoll || {}).stampaStrana || "")).toLowerCase();
    const mir = /nali[cč]|unutra|reverz/.test(strana);
    return { flips, deg: (flips % 2) * 180, mir, imaStampa };
}

function StampaOrijentacija({ form, value, onChange }) {
    const dz = value || {};
    if (!dz.url) return null;                       // prikaži tek kad je dizajn učitan
    const info = flipInfoStampe(form);
    if (!info.imaStampa) return null;               // nema štampe → nema šta da se rotira
    const set = (patch) => onChange && onChange({ ...dz, ...patch });
    const autoDeg = info.deg;
    const manualDeg = (dz.stampaManualDeg === 0 || dz.stampaManualDeg) ? Number(dz.stampaManualDeg) : null;
    const rucno = manualDeg != null || dz.stampaManualMir != null;
    const effDeg = manualDeg != null ? manualDeg : autoDeg;
    const baseRot = Number(dz.rotacija) || 0;
    const baseMir = Number(dz.zrcalo) || 1;
    const mirFlag = dz.stampaManualMir != null ? dz.stampaManualMir : info.mir;
    const effMir = baseMir * (mirFlag ? -1 : 1);
    const imgBox = { width: 150, height: 110, objectFit: "contain", background: "#fff", border: "1px solid #e2e8f0", borderRadius: 8, transition: "transform .3s" };
    const cap = { fontSize: 10.5, fontWeight: 900, color: "#64748b", letterSpacing: ".3px", textAlign: "center", marginBottom: 5, textTransform: "uppercase" };
    const btn = (on) => ({ border: "1px solid " + (on ? "#1d4ed8" : "#cbd5e1"), background: on ? "#1d4ed8" : "#fff", color: on ? "#fff" : "#334155", borderRadius: 8, padding: "6px 10px", fontWeight: 800, fontSize: 12, cursor: "pointer" });
    return (
        <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px dashed #e2e8f0" }}>
            <div style={{ fontWeight: 900, color: "#7c3aed", marginBottom: 8 }}>🖨️ Kako dizajn ide na štampi (automatski iz operacija)</div>
            <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
                <div>
                    <div style={cap}>▼ Finalna rolna</div>
                    <img src={dz.url} alt="finalna rolna" style={{ ...imgBox, transform: `rotate(${baseRot}deg) scaleX(${baseMir})` }} />
                </div>
                <div style={{ textAlign: "center", color: "#94a3b8", fontWeight: 900, fontSize: 12 }}>
                    <div style={{ fontSize: 20 }}>→</div>
                    <div>{info.flips} {info.flips === 1 ? "okret" : "okreta"}</div>
                </div>
                <div>
                    <div style={{ ...cap, color: "#7c3aed" }}>🖨️ Na štampi {effDeg % 360 === 0 ? "(isto)" : "(180°)"}{effMir < 0 ? " · ogledalo" : ""}</div>
                    <img src={dz.url} alt="na štampi" style={{ ...imgBox, borderColor: "#c4b5fd", transform: `rotate(${baseRot + effDeg}deg) scaleX(${effMir})` }} />
                </div>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 10 }}>
                <span style={{ fontSize: 11.5, fontWeight: 800, color: "#64748b" }}>Ručna korekcija:</span>
                <button type="button" style={btn(!rucno)} onClick={() => set({ stampaManualDeg: null, stampaManualMir: null })}>Auto</button>
                <button type="button" style={btn(false)} onClick={() => set({ stampaManualDeg: (effDeg % 360 === 0 ? 180 : 0) })}>↻ Okreni 180°</button>
                <button type="button" style={btn(effMir < 0)} onClick={() => set({ stampaManualMir: !mirFlag })}>⇆ Ogledalo</button>
                {rucno && <span style={{ fontSize: 11, fontWeight: 800, color: "#b45309" }}>✎ ručno podešeno</span>}
            </div>
            <div style={{ fontSize: 11, color: "#94a3b8", marginTop: 6 }}>
                Računa se unazad od finalne rolne ({info.flips} okreta: {[form?.folija?.layers?.length > 1 ? "kaширanje" : null, "rezanje"].filter(Boolean).join(" + ")}). Ako na mašini stoji drugačije, ispravi gore — vrednost ide uz dizajn.
            </div>
        </div>
    );
}

var BOJE_CENE_TMPL = { cmyk: 6, pantone: 6, gold: 9, lak: 3, bela: 4, razr: 1.5 };
function bojeNum(v) { var n = parseFloat(String(v == null ? "" : v).replace(/\s/g, "").replace(",", ".")); return isFinite(n) ? n : 0; }
function bojeJeLak(b) { return /lak/.test(((b.tip || "") + (b.oznaka || "")).toLowerCase()); }
function bojeJeBela(b) { return /bela|bijel|white/.test(((b.tip || "") + " " + (b.oznaka || "")).toLowerCase()); }
function bojeCenaPoKg(b, cene) {
    var t = (b.tip || "").toLowerCase(), o = (b.oznaka || "").toLowerCase();
    if (/lak/.test(t) || /lak/.test(o)) return cene.lak;
    if (/bela|bijel/.test(t) || /bel|bijel|white/.test(o)) return cene.bela;
    if (/metal|gold|zlat|srebr/.test(t) || /metal|gold|zlat|srebr/.test(o)) return cene.gold;
    if (/cmyk|proces/.test(t)) return cene.cmyk;
    if (/^[cmyk]$/.test(o) || /black|cyan|magenta|yellow/.test(o)) return cene.cmyk;
    return cene.pantone;
}
function bojeSplit(b) {
    var def = bojeJeBela(b) ? [1, 2] : [1, 1];
    var a = def[0], r = def[1];
    var m = String(b.odnos || "").match(/(\d+(?:[.,]\d+)?)\s*[:\/]\s*(\d+(?:[.,]\d+)?)/);
    if (m) { a = bojeNum(m[1]); r = bojeNum(m[2]); }
    return (a + r) > 0 ? a / (a + r) : 0.5;
}

function BojeStampeEditor({ value, onChange, kontekst, onMeta }) {
    const boje = Array.isArray(value) ? value : [];
    const TIPOVI = ["Spot (Pantone)", "Proces (CMYK)", "Bela", "Lak", "Metalik"];
    const [kolM, setKolM] = useState("");
    // Cene €/kg (override po proizvodu) i ručni Trošak po kg — snimaju se na templejt (stampa.ceneBoje / stampa.trosakBoje).
    const _Kc = kontekst || {};
    const ceneTpl = (_Kc.cene && typeof _Kc.cene === "object") ? _Kc.cene : {};
    const trosakM = (_Kc.trosak && typeof _Kc.trosak === "object") ? _Kc.trosak : {};
    const manTro = (k) => trosakM[k] != null && trosakM[k] !== "";
    const round3Tmpl = (x) => Math.round((Number(x) || 0) * 1000) / 1000;
    const setCena = (k, v) => { if (onMeta) onMeta({ ceneBoje: Object.assign({}, ceneTpl, { [k]: v }) }); };
    const setTrosak = (k, v) => { if (onMeta) onMeta({ trosakBoje: Object.assign({}, trosakM, { [k]: v }) }); };
    const resetTrosak = () => { if (onMeta) onMeta({ trosakBoje: {} }); };
    function setRow(i, patch) {
        const next = boje.map((b, idx) => (idx === i ? Object.assign({}, b, patch) : b));
        onChange(next);
    }
    function add() {
        onChange(boje.concat([{ oznaka: "", tip: "Spot (Pantone)", aniloks: "", klise: "", hex: "" }]));
    }
    function del(i) { onChange(boje.filter((_, idx) => idx !== i)); }
    function swatchOf(b) {
        if (b.tip === "Bela") return "#ffffff";
        if (b.tip === "Lak") return "#f5f3e6";
        const baza = pantoneHex(b.oznaka);
        return baza || b.hex || "#e2e8f0";
    }
    function pickerVal(b) {
        const baza = pantoneHex(b.oznaka);
        const v = b.hex || baza || "#cccccc";
        return /^#[0-9a-fA-F]{6}$/.test(v) ? v : "#cccccc";
    }
    // ——— Živi proračun potrošnje i cene (boja + lak), nezavisno od količine ———
    const K = kontekst || {};
    const prikaziPotro = !!kontekst && boje.some(b => bojeNum(b.pokrivenost) > 0);
    let potro = null;
    if (prikaziPotro) {
        // Override cene mogu doći kao string sa zarezom ("6,5") ili prazne — normalizuj u broj;
        // prazno/0 → podrazumevana cena, da ručni unos sa zarezom NE razbije račun (NaN).
        const _ceneRaw = Object.assign({}, BOJE_CENE_TMPL, K.cene || {});
        const cene = {};
        Object.keys(_ceneRaw).forEach((k) => {
            const v = _ceneRaw[k];
            cene[k] = (v === "" || v == null) ? (BOJE_CENE_TMPL[k] || 0) : (bojeNum(v) || BOJE_CENE_TMPL[k] || 0);
        });
        const FAKT = bojeNum(K.faktor) || 0.855;
        const Wp = bojeNum(K.sirinaStampe) || bojeNum(K.sirinaMat) || 0;   // mm (štampa)
        const Wm = bojeNum(K.sirinaMat) || 0;                              // mm (materijal)
        const gsum = bojeNum(K.gm2Sum) || 0;                               // g/m²
        // Težina po dužnom metru računa se po ŠIRINI ŠTAMPE (ne po širini materijala),
        // da cena boje po kg bude po štampanoj širini (npr. Španać 630, ne 655).
        const kgPoM = Wp > 0 && gsum > 0 ? (Wp / 1000) * gsum / 1000 : 0;  // kg proizvoda po dužnom metru (po širini štampe)
        const razrCena = bojeNum(cene.razr) || 0;                          // cena razређivača €/kg
        const L = bojeNum(kolM) || bojeNum(K.kolicinaM) || 0;              // m štampe: ručni unos, pa poručena količina iz templejta
        const red = boje.map(b => {
            const pokr = bojeNum(b.pokrivenost), anil = bojeNum(b.aniloks) || 0;
            const brPoM = (Wp / 1000) * (pokr / 100) * anil * FAKT / 1000;  // Boja+Razr kg/m
            const split = bojeSplit(b);
            const bojaPoM = brPoM * split;
            const razrPoM = brPoM - bojaPoM;
            const cena = bojeCenaPoKg(b, cene);
            const eurPoM = bojaPoM * cena;                 // samo boja
            const eurRazrPoM = razrPoM * razrCena;         // samo razređivač
            const eurUkPoM = eurPoM + eurRazrPoM;
            return {
                b, lak: bojeJeLak(b), bela: bojeJeBela(b), pokr, anil, split, cena,
                brPoM, bojaPoM, razrPoM, eurPoM, eurRazrPoM, eurUkPoM,
                brKg: brPoM * L, bojaKg: bojaPoM * L, razrKg: razrPoM * L, eurSerija: eurUkPoM * L,
                eurKg: kgPoM > 0 ? eurUkPoM / kgPoM : null,
            };
        });
        const bojaEurKg = kgPoM > 0 ? red.filter(r => !r.lak).reduce((a, r) => a + r.eurPoM, 0) / kgPoM : null;
        const lakEurKg = kgPoM > 0 ? red.filter(r => r.lak).reduce((a, r) => a + r.eurPoM, 0) / kgPoM : null;
        const razrEurKg = kgPoM > 0 ? red.reduce((a, r) => a + r.eurRazrPoM, 0) / kgPoM : null;
        const imaLak = red.some(r => r.lak);
        const uk = {
            brKg: red.reduce((a, r) => a + r.brKg, 0), bojaKg: red.reduce((a, r) => a + r.bojaKg, 0),
            razrKg: red.reduce((a, r) => a + r.razrKg, 0), eur: red.reduce((a, r) => a + r.eurSerija, 0),
            tezina: kgPoM * L,
        };
        potro = { red, cene, FAKT, Wp, Wm, gsum, kgPoM, bojaEurKg, lakEurKg, razrEurKg, razrCena, imaLak, L, uk };
    }
    const fmt = (n, d) => (n == null ? "—" : n.toLocaleString("sr-RS", { minimumFractionDigits: d, maximumFractionDigits: d }));
    return (
        <div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                <div style={{ fontWeight: 900, color: "#1d4ed8" }}>Boje po stanici (redosled štampe)</div>
                <button onClick={add} style={{ background: "#1d4ed8", color: "#fff", border: "none", borderRadius: 8, padding: "6px 12px", fontWeight: 800, cursor: "pointer", fontSize: 12 }}>+ Dodaj boju</button>
            </div>
            {boje.length === 0 && <div style={{ fontSize: 12, color: "#94a3b8", padding: "6px 0" }}>Nema unetih boja. Klikni „+ Dodaj boju".</div>}
            {boje.map((b, i) => {
                const sw = swatchOf(b);
                const uBazi = b.tip === "Spot (Pantone)" && !!pantoneHex(b.oznaka);
                const auto = b.tip === "Bela" || b.tip === "Lak";
                return (
                    <div key={i} style={{ display: "grid", gridTemplateColumns: "28px 1.2fr 0.85fr 0.6fr 0.75fr 0.6fr 0.65fr 104px 26px", gap: 7, alignItems: "center", marginBottom: 6 }}>
                        <div title={uBazi ? "iz Pantone baze" : (b.hex ? "izabrana boja" : "izaberi boju desno")} style={{ width: 28, height: 28, borderRadius: 7, border: "1px solid rgba(0,0,0,.18)", background: sw, boxShadow: "inset 0 -5px 8px rgba(0,0,0,.12)" }} />
                        <input value={b.oznaka || ""} list="pantone-datalist" placeholder="ukucaj npr. 38 → izbor" onChange={(e) => setRow(i, { oznaka: e.target.value })} style={fieldStyle()} />
                        <select value={b.tip || "Spot (Pantone)"} onChange={(e) => setRow(i, { tip: e.target.value })} style={fieldStyle()}>
                            {TIPOVI.map(t => <option key={t} value={t}>{t}</option>)}
                        </select>
                        <input value={b.aniloks || ""} placeholder="aniloks" onChange={(e) => setRow(i, { aniloks: e.target.value })} style={fieldStyle()} />
                        <input value={b.pokrivenost || ""} placeholder="pokriv. %" title="Pokrivenost iz pripreme (npr. 21,35)" onChange={(e) => setRow(i, { pokrivenost: e.target.value })} style={fieldStyle()} />
                        <input value={b.klise || ""} placeholder="kliše" onChange={(e) => setRow(i, { klise: e.target.value })} style={fieldStyle()} />
                        <input value={b.odnos || ""} placeholder={bojeJeBela(b) ? "1:2" : "1:1"} title="Odnos boja:razređivač (default 1:1, Bela 1:2, Lak 1:1)" onChange={(e) => setRow(i, { odnos: e.target.value })} style={fieldStyle()} />
                        {auto
                            ? <span style={{ fontSize: 10, color: "#94a3b8", fontWeight: 800 }}>automatski</span>
                            : uBazi
                                ? <span style={{ fontSize: 10, color: "#16a34a", fontWeight: 800 }}>✓ u bazi</span>
                                : <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                    <input type="color" value={pickerVal(b)} onChange={(e) => setRow(i, { hex: e.target.value })} title="Izaberi boju" style={{ width: 34, height: 30, border: "1px solid #cbd5e1", borderRadius: 6, padding: 0, cursor: "pointer", background: "#fff" }} />
                                    <input value={b.hex || ""} placeholder="#HEX" onChange={(e) => setRow(i, { hex: e.target.value })} style={Object.assign({}, fieldStyle(), { width: 74, padding: "8px 8px" })} />
                                </div>}
                        <button onClick={() => del(i)} style={{ background: "#fee2e2", color: "#b91c1c", border: "none", borderRadius: 6, height: 28, cursor: "pointer", fontWeight: 800 }}>×</button>
                    </div>
                );
            })}
            <div style={{ fontSize: 11, color: "#64748b", marginTop: 6 }}>Stanica = redni broj u listi. Spot boja u bazi se oboji sama; ako nije, klikni kvadratić boje i izaberi je (ili nalepi #HEX). Bela/Lak se oboje automatski.</div>

            {potro && (
                <div style={{ marginTop: 12, border: "1px solid #dbeafe", borderRadius: 10, overflow: "hidden" }}>
                    <div style={{ background: "#eff6ff", padding: "7px 11px", fontWeight: 900, color: "#1d4ed8", fontSize: 12.5, display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                        <span>🎨 Potrošnja i cena boje (procena)</span>
                        <span style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: "#475569", fontWeight: 700 }}>
                            Metri štampe{kolM === "" && bojeNum(K.kolicinaM) > 0 ? " (auto)" : ""}:
                            <input value={kolM !== "" ? kolM : (bojeNum(K.kolicinaM) > 0 ? String(Math.round(bojeNum(K.kolicinaM))) : "")}
                                placeholder="npr. 39426" title="Automatski iz poručene količine; možeš promeniti za procenu"
                                onChange={(e) => setKolM(e.target.value)}
                                style={{ width: 118, padding: "5px 7px", border: "1px solid #cbd5e1", borderRadius: 7, fontSize: 12, fontWeight: 700, textAlign: "right" }} />
                        </span>
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, padding: "9px 11px", borderBottom: "1px solid #dbeafe", background: "#f8fbff" }}>
                        <span style={{ fontSize: 11, fontWeight: 900, color: "#1d4ed8", alignSelf: "flex-end", paddingBottom: 6 }}>💶 Cene €/kg</span>
                        {[["cmyk", "CMYK"], ["pantone", "Pantone"], ["gold", "Gold"], ["bela", "Bela"], ["lak", "Lak"], ["razr", "Razređivač"]].map(function (c) {
                            const vrednost = (ceneTpl[c[0]] != null && ceneTpl[c[0]] !== "") ? ceneTpl[c[0]] : potro.cene[c[0]];
                            return <label key={c[0]} style={{ fontSize: 10, fontWeight: 800, color: "#64748b", textTransform: "uppercase" }}>{c[1]}
                                <input type="text" inputMode="decimal" value={vrednost == null ? "" : vrednost} onChange={function (e) { setCena(c[0], e.target.value); }}
                                    style={{ display: "block", width: 74, marginTop: 2, padding: "6px 7px", border: "1px solid #93c5fd", background: "#eff6ff", borderRadius: 7, fontSize: 13, fontWeight: 700, textAlign: "right", color: "#0f172a" }} />
                            </label>;
                        })}
                        <span style={{ alignSelf: "flex-end", paddingBottom: 6, fontSize: 10.5, color: "#94a3b8" }}>menja se po proizvodu · snima se na templejt i ide na nalog</span>
                    </div>
                    <div style={{ overflowX: "auto" }}>
                        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11.5 }}>
                            <thead>
                                <tr style={{ background: "#f8fafc", color: "#475569" }}>
                                    <th style={{ textAlign: "left", padding: "5px 8px", fontWeight: 800 }}>Boja</th>
                                    <th style={{ textAlign: "right", padding: "5px 6px", fontWeight: 800 }}>Pokr.%</th>
                                    <th style={{ textAlign: "right", padding: "5px 6px", fontWeight: 800 }}>Anil.</th>
                                    <th style={{ textAlign: "right", padding: "5px 6px", fontWeight: 800 }}>Boja+Razr g/m²</th>
                                    <th style={{ textAlign: "right", padding: "5px 6px", fontWeight: 800 }}>Boja+Razr kg</th>
                                    <th style={{ textAlign: "right", padding: "5px 6px", fontWeight: 800 }}>Boja kg</th>
                                    <th style={{ textAlign: "right", padding: "5px 6px", fontWeight: 800 }}>Razređivač kg</th>
                                    <th style={{ textAlign: "right", padding: "5px 6px", fontWeight: 800 }}>Odnos</th>
                                    <th style={{ textAlign: "right", padding: "5px 6px", fontWeight: 800 }}>Cena €/kg</th>
                                    <th style={{ textAlign: "right", padding: "5px 8px", fontWeight: 800 }}>€/kg proiz.</th>
                                </tr>
                            </thead>
                            <tbody>
                                {potro.red.map((r, i) => (
                                    <tr key={i} style={{ borderTop: "1px solid #eef2f7", color: r.lak ? "#92400e" : "#0f172a" }}>
                                        <td style={{ padding: "4px 8px", fontWeight: 700 }}>{r.b.oznaka || r.b.tip || ("Boja " + (i + 1))}{r.lak ? " ✨" : ""}</td>
                                        <td style={{ padding: "4px 6px", textAlign: "right" }}>{fmt(r.pokr, 2)}</td>
                                        <td style={{ padding: "4px 6px", textAlign: "right" }}>{r.anil || "—"}</td>
                                        <td style={{ padding: "4px 6px", textAlign: "right" }}>{fmt((r.pokr / 100) * r.anil * potro.FAKT, 2)}</td>
                                        <td style={{ padding: "4px 6px", textAlign: "right" }}>{potro.L > 0 ? fmt(r.brKg, 2) : "—"}</td>
                                        <td style={{ padding: "4px 6px", textAlign: "right" }}>{potro.L > 0 ? fmt(r.bojaKg, 2) : "—"}</td>
                                        <td style={{ padding: "4px 6px", textAlign: "right" }}>{potro.L > 0 ? fmt(r.razrKg, 2) : "—"}</td>
                                        <td style={{ padding: "4px 6px", textAlign: "right" }}>{r.b.odnos || (r.bela ? "1:2" : "1:1")}</td>
                                        <td style={{ padding: "4px 6px", textAlign: "right" }}>{fmt(r.cena, 2)}</td>
                                        <td style={{ padding: "4px 8px", textAlign: "right", fontWeight: 700 }}>{r.eurKg == null ? "—" : fmt(r.eurKg, 3) + " €"}</td>
                                    </tr>
                                ))}
                                {potro.L > 0 && (
                                    <tr style={{ borderTop: "2px solid #c7d7f5", background: "#eef4ff", fontWeight: 900, color: "#1e3a8a" }}>
                                        <td style={{ padding: "5px 8px" }}>UKUPNO</td>
                                        <td></td><td></td><td></td>
                                        <td style={{ padding: "5px 6px", textAlign: "right" }}>{fmt(potro.uk.brKg, 2)}</td>
                                        <td style={{ padding: "5px 6px", textAlign: "right" }}>{fmt(potro.uk.bojaKg, 2)}</td>
                                        <td style={{ padding: "5px 6px", textAlign: "right" }}>{fmt(potro.uk.razrKg, 2)}</td>
                                        <td></td><td></td>
                                        <td style={{ padding: "5px 8px", textAlign: "right" }}>{fmt(potro.uk.eur, 2)} €</td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                    {potro.kgPoM > 0 ? (
                        (function () {
                            const vBoja = manTro("boja") ? bojeNum(trosakM.boja) : potro.bojaEurKg;
                            const vLak = manTro("lak") ? bojeNum(trosakM.lak) : potro.lakEurKg;
                            const vRazr = manTro("razr") ? bojeNum(trosakM.razr) : potro.razrEurKg;
                            const vUk = manTro("uk") ? bojeNum(trosakM.uk) : ((vBoja || 0) + (vLak || 0) + (vRazr || 0));
                            const manAny = manTro("boja") || manTro("lak") || manTro("razr") || manTro("uk");
                            const cell = function (key, lab, kolor, auto, show) {
                                if (!show) return null;
                                const man = manTro(key);
                                return <div style={{ flex: 1, minWidth: 120, background: "#fff", borderRadius: 10, padding: "6px 10px", border: man ? "1.5px solid #f59e0b" : "1px solid #e2e8f0" }}>
                                    <div style={{ fontSize: 10, color: kolor, fontWeight: 800, textTransform: "uppercase" }}>{lab}{man ? " ✎ ručno" : ""}</div>
                                    <input type="text" inputMode="decimal" placeholder={auto == null ? "" : String(round3Tmpl(auto))} value={man ? trosakM[key] : (auto == null ? "" : round3Tmpl(auto))}
                                        onChange={function (e) { setTrosak(key, e.target.value); }}
                                        style={{ width: "100%", marginTop: 2, border: "none", background: man ? "#fffbeb" : "transparent", borderRadius: 8, padding: "3px 4px", fontSize: 17, fontWeight: 950, color: kolor, outline: "none" }} />
                                </div>;
                            };
                            return <div style={{ padding: "9px 11px", background: "#f0fdf4", borderTop: "1px solid #dcfce7" }}>
                                <div style={{ fontSize: 10.5, fontWeight: 900, color: "#15803d", textTransform: "uppercase", marginBottom: 6 }}>💰 Trošak po kg proizvoda <span style={{ fontWeight: 700, color: "#94a3b8", textTransform: "none" }}>(auto iz cena · možeš ručno da upišeš)</span></div>
                                <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                                    {cell("boja", "Boja €/kg", "#14532d", potro.bojaEurKg, true)}
                                    {cell("lak", "Lak €/kg", "#9a3412", potro.lakEurKg, potro.imaLak)}
                                    {cell("razr", "Razređivač €/kg", "#075985", potro.razrEurKg, true)}
                                    {cell("uk", "Ukupno €/kg", "#0f172a", (potro.bojaEurKg || 0) + (potro.lakEurKg || 0) + (potro.razrEurKg || 0), true)}
                                </div>
                                <div style={{ marginTop: 8, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                                    <button onClick={resetTrosak} disabled={!manAny} style={{ border: "1px solid #cbd5e1", background: manAny ? "#fff" : "#f1f5f9", color: manAny ? "#334155" : "#94a3b8", borderRadius: 8, padding: "6px 12px", fontWeight: 800, fontSize: 11.5, cursor: manAny ? "pointer" : "default" }}>↺ Vrati trošak na auto</button>
                                    <span style={{ fontSize: 10.5, color: "#64748b" }}>{manAny ? "Ručno upisan trošak (žuto) ostaje dok ne vratiš na auto. Snima se na proizvod i ide na nalog." : "Upiši svoju vrednost da ručno zadaš trošak po kg."}</span>
                                </div>
                            </div>;
                        })()
                    ) : (
                        <div style={{ padding: "8px 11px", background: "#fff7ed", color: "#9a3412", fontSize: 11.5, borderTop: "1px solid #fed7aa" }}>
                            Za cenu po kg proizvoda unesi i <b>širinu materijala</b> i <b>g/m² slojeva</b> (iznad). Sada prikazujem samo potrošnju po m².
                        </div>
                    )}
                    <div style={{ padding: "6px 11px", fontSize: 10, color: "#94a3b8", background: "#fff" }}>
                        Cene: CMYK {fmt(potro.cene.cmyk, 1)} · Pantone {fmt(potro.cene.pantone, 1)} · Gold {fmt(potro.cene.gold, 1)} · Bela {fmt(potro.cene.bela, 1)} · Lak {fmt(potro.cene.lak, 1)} · Razређivač {fmt(potro.razrCena, 1)} €/kg. „€/kg proiz." uključuje i boju i razређivač. Širina štampe {potro.Wp ? fmt(potro.Wp, 0) + " mm" : "= materijal"}. Apsolutni kg zavise od količine i stoje na radnom nalogu.
                    </div>
                </div>
            )}

            <datalist id="pantone-datalist">{PANTONE_KEYS.map((k) => <option key={k} value={k} />)}</datalist>
        </div>
    );
}

export default ProductTemplateEngineV20;
