// ─────────────────────────────────────────────────────────────────────────────
//  MAROPACK — ALATI AI AGENTA
//
//  Ovde je spisak konkretnih radnji koje agent sme da pozove.
//  Agent ne "kuca po aplikaciji" — on bira alat, a aplikacija ga izvrši.
//
//  ČITANJE (cita: true)  → izvršava se odmah, ne menja ništa
//  UPIS    (cita: false) → ulazi u PLAN i čeka da korisnik klikne Potvrdi
// ─────────────────────────────────────────────────────────────────────────────

import { supabase } from "../supabase.js";
import { nadjiSpojRolne } from "../modules/spojRolneMatch.js";
import { predloziFormatiranje } from "../modules/formatiranjeEngine.js";
import { dodeliBrojeveNaloga } from "../modules/dodeliBrojeve.js";
import { kalkulacijaFolije, kalkulacijaKese, kalkulacijaSpulne, kalkulacijaTabaka, kalkulacijaPolucreva } from "./kalkulacijeCore.js";
import { imeKorisnika } from "../dashboardShared.js";
// v52: mašinski park + plan proizvodnje — ISTI izvor kao MachineSchedulerPRO / Live MES.
// (ako je agentAlati u drugom folderu, prilagodi putanju na ../services/erpMesCore.js)
import { loadMachines, loadProductionPlan, saveProductionPlan, logTrace, canMachineRun } from "../services/erpMesCore.js";
import { metriMasineNaloga, metriZaMasinu, procenaMinNaMasini, stvarnoMin, mapaOperacija, nadjiBlokadu, opKljuc, OP_LABELE, canonRef, jeMP, extraktNalog, autoRasporedPlan, tipMasineZaNalog, imaPerforaciju } from "../utils/nalogMetrika.js";
import { izracunajRaspored, radnoSada } from "../utils/planRaspored.js";

const N = (v) => Number(String(v ?? "").replace(",", ".")) || 0;
const T = (v) => String(v ?? "").trim();
const UP = (v) => T(v).toUpperCase();

// Otporan upis: ako baza prijavi "Could not find the 'X' column", izbaci TU kolonu i pokušaj
// ponovo (isto kao UI verzije čuvanja). Tako AI čuvanje ne pada zbog jedne nepoznate kolone.
async function insertOtporno(tabela, red, selectCols = "id") {
    let payload = { ...red }, error = null, data = null;
    const izbacene = [];
    for (let i = 0; i < 15; i++) {
        const r = await supabase.from(tabela).insert([payload]).select(selectCols);
        error = r.error; data = r.data;
        if (!error) break;
        const m = String((error && error.message) || "").match(/Could not find the '([^']+)' column/i);
        if (m && m[1] && Object.prototype.hasOwnProperty.call(payload, m[1])) { delete payload[m[1]]; izbacene.push(m[1]); continue; }
        break;
    }
    return { data: (data && data[0]) || null, error, izbacene };
}

// Pretraga nezavisna od kvačica i redosleda reči: "maxi spanać" nađe "SPANAC 600 HR MAXI"
const BEZKV = (v) => String(v ?? "").toLowerCase()
    .replace(/š/g, "s").replace(/ć/g, "c").replace(/č/g, "c").replace(/ž/g, "z").replace(/đ/g, "dj")
    .replace(/\s+/g, " ").trim();
function sadrziSveReci(tekst, upit) {
    const t = BEZKV(tekst), reci = BEZKV(upit).split(" ").filter(Boolean);
    if (!reci.length) return true;
    return reci.every((r) => t.includes(r));
}

// Parsira parametri (JSON ili objekat) jednog radnog naloga.
function parsirajParametre(m = {}) {
    let par = m.parametri;
    if (typeof par === "string") { try { par = JSON.parse(par); } catch (e) { par = {}; } }
    return par || {};
}
// Izvlači broj naloga iz PIS-a i broj porudžbine iz radnog naloga (traži u parametri
// i u template-u, pa i kao top-level kolonu — isti redosled kao NalogLayoutPRO).
function metaNaloga(m = {}) {
    const p = parsirajParametre(m);
    const tpl = p.template || {};
    const pis = T(p.pis_broj || p.pisBroj || tpl.pisBroj || tpl.pis_broj || m.pis_broj || m.pisBroj) || "";
    const por = T(p.broj_porudzbine || p.brojPorudzbine || tpl.brojPorudzbine || tpl.broj_porudzbine || m.broj_porudzbine || m.brojPorudzbine) || "";
    const nedelja = T(p.nedelja_isporuke || p.nedeljaIsporuke || tpl.nedeljaIsporuke || "") || "";
    const datumIsp = T(p.datum_isporuke || p.datumIsporuke || tpl.datumIsporuke || "") || "";
    return { pis_broj: pis, broj_porudzbine: por, nedelja_isporuke: nedelja, datum_isporuke: datumIsp, parametri: p };
}
// Da li se nalog (po PIS broju / porudžbini / kupcu / proizvodu / MP broju) poklapa sa upitom.
function nalogPogadja(m, meta, upit) {
    if (!T(upit)) return true;
    const polje = [m.broj_naloga, meta.pis_broj, meta.broj_porudzbine, m.kupac, m.proizvod || m.naziv].filter(Boolean).join(" ");
    return sadrziSveReci(polje, upit);
}
// Čitljiva faza proizvodnje iz operativnih naloga jednog radnog naloga.
function fazaProizvodnje(ops = []) {
    const zavrsen = (s) => /zavrs|završ|zatvor|gotov/i.test(T(s));
    const utoku = (s) => /toku|u radu|radi|start|zapoc|započ|izrad/i.test(T(s));
    if (!ops.length) return { faza: "bez operacija", opis: "Nalog nema operativne naloge." };
    if (ops.every((o) => zavrsen(o.status))) return { faza: "zavrsen", opis: "Sve operacije završene — nalog gotov." };
    const uRadu = ops.find((o) => utoku(o.status));
    if (uRadu) return { faza: "u toku", opis: "U toku: " + (T(uRadu.tip_naloga) || "operacija") + (T(uRadu.status) ? " (" + T(uRadu.status) + ")" : "") };
    const sledeca = ops.find((o) => !zavrsen(o.status));
    const zavrseno = ops.filter((o) => zavrsen(o.status)).map((o) => T(o.tip_naloga)).filter(Boolean);
    return {
        faza: "ceka",
        opis: "Čeka: " + (T(sledeca && sledeca.tip_naloga) || "sledeća operacija") + (T(sledeca && sledeca.status) ? " (" + T(sledeca.status) + ")" : "")
            + (zavrseno.length ? " · završeno: " + zavrseno.join(", ") : ""),
    };
}

// Stavke ponude (više proizvoda) — mogu stajati kao niz, JSON-string, u r.stavke ili podaci.stavke.
function parsirajStavke(red = {}, pod = {}) {
    let s = red.stavke != null ? red.stavke : (pod.stavke != null ? pod.stavke : null);
    if (typeof s === "string") { try { s = JSON.parse(s); } catch (e) { s = null; } }
    if (!Array.isArray(s) || !s.length) return [];
    return s.map((x) => ({
        proizvod: x.naziv || x.proizvod || x.tip || null,
        tip: x.tip || x.tip_proizvoda || null,
        kolicina: N(x.kol ?? x.kolicina) || null,
        jedinica: x.jed || x.jedinica || null,
        cena_jedinicna: N(x.cena ?? x.cena_jedinicna) || null,
        vrednost: N(x.uk ?? x.vrednost ?? x.ukupno) || null,
    }));
}

// Gustine za pretvaranje kg ↔ m (g/cm³)
const GUSTINE = { BOPP: 0.91, PP: 0.91, CPP: 0.90, PET: 1.40, BOPA: 1.15, PA: 1.15, PE: 0.92, LDPE: 0.92, HDPE: 0.95, ALU: 2.70, PAPIR: 1.00 };
function gm2Sloja(sloj) {
    if (N(sloj.gm2)) return N(sloj.gm2);
    const deb = N(sloj.debljina || sloj.deb);
    if (!deb) return 0;
    const g = GUSTINE[UP(sloj.vrsta)] || 0.91;
    return deb * g;              // µ × g/cm³ = g/m²
}

const NEAKTIVNO = /utros|utroš|iskoris|iskorišć|prodat|isporu|otpis|storn|obrisan|arhiv/i;
const naStanju = (r) => !NEAKTIVNO.test(T(r.status)) && N(r.metraza_ost ?? r.metraza) > 0;
const slobodno = (r) => Math.max(0, N(r.metraza_ost ?? r.metraza) - N(r.rezervisano));

// Učitava celu tabelu bez seckanja na 1000 redova.
//
// KEŠ: u jednom pitanju agent često pozove više alata koji svi čitaju isti magacin.
// Bez ovoga bi se 1000+ redova povlačilo po 3-4 puta i sve bi bilo osetno sporije.
// Keš traje kratko (45 s) i briše se čim nešto upišemo u bazu.
const _kes = new Map();
const KES_TRAJANJE = 45000;

export function ocistiKes() { _kes.clear(); }

async function sve(tabela, kolone = "*") {
    const kljuc = tabela + "|" + kolone;
    const pogodak = _kes.get(kljuc);
    if (pogodak && Date.now() - pogodak.kad < KES_TRAJANJE) return pogodak.podaci;

    const PAGE = 1000;
    let od = 0, out = [];
    for (let i = 0; i < 50; i++) {
        const { data, error } = await supabase.from(tabela).select(kolone).range(od, od + PAGE - 1);
        if (error) throw new Error(tabela + ": " + error.message);
        const deo = data || [];
        out = out.concat(deo);
        if (deo.length < PAGE) break;
        od += PAGE;
    }
    _kes.set(kljuc, { kad: Date.now(), podaci: out });
    return out;
}

// Nalog prikazuje količinu iz SAMOG TEMPLEJTA (kesaD/spulnaD/folija je tako čitaju).
// Zato u kopiju templejta koja ide u nalog upisujemo traženu količinu — inače bi na
// odštampanom nalogu stajala ona iz sačuvanog templejta.
function templejtSaKolicinom(tpl, tip, kolicina, jedinica) {
    const k = N(kolicina);
    if (!k) return tpl;
    const kopija = JSON.parse(JSON.stringify(tpl || {}));
    if (tip === "kesa") {
        kopija.kesa = { ...(kopija.kesa || {}), kolicina: k };
        kopija.porucenaKolicinaKom = k;
    } else if (tip === "spulna") {
        // Špulna računa po JEDINICI UNOSA (m2 | kom | kg | m) — bez nje broj nema značenje.
        const j = String(jedinica || "").toLowerCase();
        const jed = j === "kom" ? "kom" : j === "kg" ? "kg" : j === "m" ? "m" : (kopija.spulna && kopija.spulna.jedinicaUnosa) || "m2";
        kopija.spulna = { ...(kopija.spulna || {}), kolicina: k, jedinicaUnosa: jed };
        kopija.porucenaKolicinaKom = jed === "kom" ? k : (kopija.spulna.porucenaKolicinaKom || null);
    } else {
        kopija.porucenaKolicina = k;
    }
    return kopija;
}

// Sledeći broj naloga MP-<godina>-<4 cifre> — ista logika kao u Template Engine-u.
async function sledeciBrojNaloga() {
    const god = new Date().getFullYear();
    const pref = "MP-" + god + "-";
    const { data, error } = await supabase.from("radni_nalozi")
        .select("broj_naloga").like("broj_naloga", pref + "%")
        .order("broj_naloga", { ascending: false }).limit(1);
    if (error) throw new Error("Ne mogu da odredim sledeći broj naloga: " + error.message);
    const zadnji = data && data[0] && data[0].broj_naloga;
    const n = zadnji ? (parseInt(String(zadnji).split("-").pop(), 10) || 0) : 0;
    return pref + String(n + 1).padStart(4, "0");
}

// Koje operacije nastaju — preslikano iz programa (operacijeZa).
function operacijeZaTemplejt(tpl, tip) {
    const t = tpl || {};
    const grana = t[tip] || t.folija || {};
    const L = grana.layers || [];
    const st = grana.stampa || {};
    const brojBoja = Number(st.brojBoja) || 0;
    const imaBoje = Array.isArray(st.boje) && st.boje.some((b) => b && b.tip !== "Lak");
    const imaStampu = L.some((l) => l.st || l.stampa || l.stampa_se || l["Š"]) || brojBoja > 0 || imaBoje;
    // Lak: 1 čekiran materijal = lakiranje PRE kaširanja; 2+ = lakira se SPOJ → POSLE kaširanja.
    const brLak = L.filter((l) => l && l.lak).length;
    const imaLak = brLak > 0;
    const kas = grana.kasiranje || {};
    const imaKasiranje = L.length > 1 || Number(kas.brojKasiranja) > 0;
    const lakNaSpoj = brLak >= 2 && imaKasiranje;

    if (tip === "spulna") return ["materijal", "spulna"];
    const sredina = [...(imaStampu ? ["stampa"] : []), ...(imaLak && !lakNaSpoj ? ["lakiranje"] : []), ...(imaKasiranje ? ["kasiranje"] : []), ...(lakNaSpoj ? ["lakiranje"] : [])];
    if (tip === "kesa") return ["materijal", ...sredina, "kesa"];
    return ["materijal", ...sredina, "perforacija_rezanje"];
}

// ── Templejt: izvlači slojeve i idealnu širinu iz zapisa proizvoda ────────────
export function templejtIz(prod) {
    if (!prod) return { naziv: "", tip: "folija", idealna_sirina: 0, slojevi: [], stampa: null, kasiranje: null, sirovo: {} };

    // Template Engine čuva CEO templejt u koloni res.template (tamo su i perforacija,
    // dizajn/izgled na rolni, rezanje, štampa). Ranije se gledalo prod.data — te kolone nema.
    const t =
        (prod.res && (prod.res.template || prod.res.templejt)) ||
        (prod.standardi && prod.standardi.record && prod.standardi.record.data) ||
        (prod.data && (prod.data.template || prod.data)) ||
        prod.template || {};

    const tip = String(prod.tip || t.type || t.tip || "folija").toLowerCase();
    const grana = t[tip] || t.folija || t.kesa || t.spulna || {};

    let layers = grana.layers || t.layers || prod.mats || prod.materijali_struktura || prod.struktura_materijala || [];
    if (!Array.isArray(layers)) layers = [];

    return {
        naziv: prod.naziv || prod.name || t.naziv || t.prod || t.proizvod || "",
        tip,
        kupac: prod.kupac || t.kupac || "",
        // Svrha proizvoda (za šta se koristi) — iz templejta; koristi se za AI pretragu „folija za X".
        svrha: T(t.svrha || grana.svrha || prod.svrha || ""),
        idealna_sirina: N(t.idealnaSirinaMaterijala || grana.idealnaSirinaMaterijala || t.idealna_sirina || prod.sir),
        slojevi: layers.map((l) => ({
            vrsta: T(l.vrsta), pod_vrsta: T(l.pod_vrsta),
            oznaka: T(l.oznaka || l.oznaka_materijala || l.komercijalnaOznaka),
            debljina: N(l.debljina || l.deb),
            gm2: N(l.gm2 || l.tezina),
            stampa: !!(l.stampa || l.st || l["Š"]),
            lak: !!(l.lak || l.lakira),
        })).filter((l) => l.vrsta),
        stampa: grana.stampa || t.stampa || null,
        kasiranje: grana.kasiranje || t.kasiranje || null,
        perforacija: t.perforacija || grana.perforacija || null,
        dizajn: t.dizajn || grana.dizajn || null,
        rezanje: t.rezanje || grana.rezanje || null,
        // sirovo = CEO templejt; ovo ide u nalog i nosi izgled na rolni, perforaciju, sve.
        sirovo: t,
    };
}

// Da li rolna odgovara traženom sloju
function rolnaOdgovara(r, sloj) {
    if (UP(r.vrsta) !== UP(sloj.vrsta)) return false;
    if (sloj.pod_vrsta && T(r.pod_vrsta) && UP(r.pod_vrsta) !== UP(sloj.pod_vrsta)) return false;
    if (sloj.oznaka && T(r.oznaka_materijala) && UP(r.oznaka_materijala) !== UP(sloj.oznaka)) return false;
    if (sloj.debljina && N(r.deb ?? r.debljina) && Math.abs(N(r.deb ?? r.debljina) - sloj.debljina) > 1) return false;
    return true;
}

// ═══════════════════════════ ALATI ═══════════════════════════════════════════

// ── v53: zajednička logika naloga je u ../utils/nalogMetrika.js ─────────────
function _nadjiMasinu(masine, ime) {
    const u = BEZKV(ime);
    if (!u) return null;
    return masine.find((m) => BEZKV(m.name) === u || BEZKV(m.code) === u)
        || masine.find((m) => BEZKV(m.name).includes(u) || u.includes(BEZKV(m.name)));
}

// Datum iz raznih formata: ISO (2026-09-18), dd.mm.yyyy, dd/mm/yyyy, ili Date. null ako ne ume.
function parseDatum(v) {
    if (!v) return null;
    if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
    const s = String(v).trim();
    let m;
    if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return new Date(+m[1], +m[2] - 1, +m[3]);
    if ((m = s.match(/^(\d{1,2})\s*[.\/]\s*(\d{1,2})\s*[.\/]\s*(\d{4})/))) return new Date(+m[3], +m[2] - 1, +m[1]);
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d;
}

// YYYY-MM-DD iz LOKALNIH komponenti (toISOString bi lokalnu ponoć pomerio za dan).
function isoLokalno(d) {
    if (!(d instanceof Date) || Number.isNaN(d.getTime())) return null;
    const p = (n) => String(n).padStart(2, "0");
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}

// Datum iz broja nedelje (KW 48 / „48. nedelja" / 48) — vraća petak te ISO nedelje.
function datumIzNedelje(ned, god) {
    const s = String(ned || "");
    const m = s.match(/(\d{1,2})/);
    if (!m) return null;
    const kw = +m[1];
    if (!kw || kw > 53) return null;
    const g = god || new Date().getFullYear();
    const prvi = new Date(g, 0, 1 + (kw - 1) * 7);
    const dow = prvi.getDay();                       // 0=ned..6=sub
    const ponedeljak = new Date(prvi);
    ponedeljak.setDate(prvi.getDate() + (dow <= 4 ? 1 - dow : 8 - dow)); // na ISO ponedeljak
    const petak = new Date(ponedeljak);
    petak.setDate(ponedeljak.getDate() + 4);
    return petak;
}
// Rok naloga kao Date: iz datum_isporuke, pa iz nedelje_isporuke (KW), inače null.
function rokDatumNaloga(m) {
    const meta = metaNaloga(m);
    const d = parseDatum(meta.datum_isporuke);
    if (d) return d;
    if (meta.nedelja_isporuke) {
        const cd = parseDatum(m && m.created_at);
        return datumIzNedelje(meta.nedelja_isporuke, cd ? cd.getFullYear() : null);
    }
    return null;
}
// Razlika u danima (end − rok), po kalendarskim danima (ignoriše sat).
function kasnjenjeDana(endDate, rokDate) {
    if (!(endDate instanceof Date) || !(rokDate instanceof Date)) return 0;
    const a = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate());
    const b = new Date(rokDate.getFullYear(), rokDate.getMonth(), rokDate.getDate());
    return Math.round((a - b) / 86400000);
}
// Vrednost jednog radnog naloga (€) — ista logika kao kartica „Vrednost naloga":
// 1) parametri.vrednost_naloga, 2) prodajna_cena × prodata_kolicina, 3) iz templejta (cena × količina).
function vrednostNalogaRN(m) {
    const p = parsirajParametre(m);
    const v = N(p.vrednost_naloga); if (v > 0) return v;
    const c = N(p.prodajna_cena), q = N(p.prodata_kolicina); if (c > 0 && q > 0) return c * q;
    const tpl = p.template || {};
    const tip = tpl.type || m.tip_proizvoda || p.tip_proizvoda || "";
    const cena = N(tpl.prodajnaCena); if (!(cena > 0)) return 0;
    const jedZaTip = (t) => (t === "kesa" || t === "tabak") ? "1000kom" : (t === "spulna" ? "m2" : "m");
    const jed = tpl.prodajnaJedinica || jedZaTip(tip);
    let qty = 0;
    if (tip === "kesa") { const kom = N(tpl.kesa && tpl.kesa.kolicina) || N(p.porucena_kolicina); qty = jed === "1000kom" ? kom / 1000 : kom; }
    else if (tip === "tabak") { const komT = N(tpl.tabak && tpl.tabak.kolicina) || N(p.porucena_kolicina); qty = jed === "1000kom" ? komT / 1000 : komT; }
    else if (tip === "spulna") { qty = N(tpl.spulna && tpl.spulna.kolicina) || N(p.porucena_kolicina); }
    else { const Q = N(tpl.porucenaKolicina) || N(p.porucena_kolicina); qty = jed === "1000m" ? Q / 1000 : Q; }
    return cena * qty;
}

export const ALATI = {

    // ── ČITANJE ──────────────────────────────────────────────────────────────
    stanje_magacina: {
        cita: true,
        opis: "Zbirno stanje magacina po materijalu (rolni, metara, kg). Koristi kad korisnik pita šta ima na stanju.",
        ulaz: { vrsta: { type: "string", description: "Opciono: filtriraj po vrsti materijala, npr. BOPP" } },
        async izvrsi({ vrsta }) {
            const rolne = (await sve("magacin")).filter(naStanju);
            const f = vrsta ? rolne.filter((r) => UP(r.vrsta).includes(UP(vrsta))) : rolne;
            const g = {};
            f.forEach((r) => {
                const k = [T(r.vrsta), T(r.pod_vrsta), T(r.oznaka_materijala), N(r.deb) ? N(r.deb) + "µ" : ""].filter(Boolean).join(" · ") || "NEPOZNATO";
                g[k] = g[k] || { materijal: k, rolni: 0, metara: 0, slobodno_m: 0, kg: 0 };
                g[k].rolni++; g[k].metara += N(r.metraza_ost ?? r.metraza);
                g[k].slobodno_m += slobodno(r); g[k].kg += N(r.kg_neto ?? r.kg);
            });
            const lista = Object.values(g).map((x) => ({ ...x, metara: Math.round(x.metara), slobodno_m: Math.round(x.slobodno_m), kg: Math.round(x.kg) }))
                .sort((a, b) => b.metara - a.metara);
            return { ukupno_rolni: f.length, grupa: lista.slice(0, 40) };
        },
    },

    nadji_rolne: {
        cita: true,
        opis: "Traži konkretne rolne na stanju po materijalu i/ili širini. Vraća broj rolne, širinu, slobodne metre.",
        ulaz: {
            vrsta: { type: "string", description: "Vrsta materijala, npr. BOPP" },
            oznaka: { type: "string", description: "Oznaka materijala, npr. FXCWP" },
            debljina: { type: "number", description: "Debljina u µ" },
            min_sirina: { type: "number", description: "Najmanja širina u mm" },
        },
        async izvrsi(a) {
            const rolne = (await sve("magacin")).filter(naStanju).filter((r) => slobodno(r) > 0);
            const f = rolne.filter((r) => {
                if (a.vrsta && !UP(r.vrsta).includes(UP(a.vrsta))) return false;
                if (a.oznaka && !UP(r.oznaka_materijala).includes(UP(a.oznaka))) return false;
                if (a.debljina && Math.abs(N(r.deb ?? r.debljina) - N(a.debljina)) > 1) return false;
                if (a.min_sirina && N(r.sirina) < N(a.min_sirina)) return false;
                return true;
            });
            return {
                nadjeno: f.length,
                rolne: f.slice(0, 30).map((r) => ({
                    br_rolne: r.br_rolne, vrsta: r.vrsta, oznaka: r.oznaka_materijala,
                    debljina: N(r.deb ?? r.debljina), sirina_mm: N(r.sirina),
                    slobodno_m: Math.round(slobodno(r)), status: r.status, lokacija: r.lokacija || "",
                })),
            };
        },
    },

    nadji_spoj_rolne: {
        cita: true,
        opis: "Traži kaširane (spojene) rolne na stanju koje pokrivaju celu kombinaciju slojeva. Koristi za višeslojne proizvode.",
        ulaz: {
            slojevi: {
                type: "array", description: "Slojevi proizvoda",
                items: { type: "object", properties: { vrsta: { type: "string" }, oznaka: { type: "string" }, debljina: { type: "number" } }, required: ["vrsta"] },
            },
            min_sirina: { type: "number", description: "Najmanja širina u mm" },
        },
        async izvrsi({ slojevi, min_sirina }) {
            const magacin = await sve("magacin");
            const nadjene = nadjiSpojRolne(magacin, slojevi || [], { minSirina: N(min_sirina) });
            return {
                nadjeno: nadjene.length,
                rolne: nadjene.slice(0, 15).map((r) => ({
                    br_rolne: r.br_rolne, sastav: r.vrsta, opis: r.oznaka_materijala,
                    sirina_mm: N(r.sirina), slobodno_m: Math.round(r._slobodno),
                })),
            };
        },
    },

    lista_templejta: {
        cita: true,
        opis: "Spisak sacuvanih templejta (proizvoda) iz baze. Pretraga ide po NAZIVU, KUPCU, SVRSI proizvoda (za sta se koristi - npr. 'folija za suplemente', 'kesa za kafu', 'duplex za sir') I po MATERIJALIMA u sastavu. Za svaki proizvod vraca SVRHU i SASTAV (slojevi: materijal + debljina, laminat duplex/triplex, broj slojeva, idealna sirina). Koristi kad te pitaju 'nadji folije/proizvode za X' ili kad treba ispisati sastav materijala.",
        ulaz: { naziv: { type: "string", description: "Pojam za pretragu - deo naziva, kupca, SVRHE (npr. 'suplementi', 'za kafu', 'za sir') ili materijala (npr. 'PET', 'duplex'). Prazno = svi." } },
        async izvrsi({ naziv }) {
            const p = await sve("proizvodi");
            const razradi = (x) => {
                const t = templejtIz(x);
                const sastav = t.slojevi.map((l) => [l.vrsta, l.oznaka, l.debljina ? l.debljina + "µm" : ""].filter(Boolean).join(" ")).join(" · ");
                return { t, sastav };
            };
            const f = naziv
                ? p.filter((x) => { const { t, sastav } = razradi(x); return sadrziSveReci([x.naziv || x.name || "", x.kupac || "", t.svrha || "", sastav].join(" "), naziv); })
                : p;
            return {
                nadjeno: f.length,
                proizvodi: f.slice(0, 25).map((x) => {
                    const { t, sastav } = razradi(x);
                    const laminat = t.slojevi.length >= 4 ? "kvadriplex" : t.slojevi.length === 3 ? "triplex" : t.slojevi.length === 2 ? "duplex" : "monofilm";
                    return { id: x.id, naziv: t.naziv, tip: t.tip, kupac: t.kupac, svrha: t.svrha, laminat, broj_slojeva: t.slojevi.length, sastav, idealna_sirina: t.idealna_sirina };
                }),
            };
        },
    },

    otvori_templejt: {
        cita: true,
        opis: "OTVARA ekran editora templejta (proizvoda) POPUNJEN, da ga korisnik gleda i dovrsi/sacuva. NE cuva nista sam. Koristi kad korisnik kaze 'otvori/napravi/popuni templejt za ...'. Dva nacina: (1) POSTOJECI proizvod - prosledi proizvod_id ILI naziv (ime/kupac/svrha) pa otvara njegov sacuvani templejt popunjen; (2) NOV templejt - prosledi tip (folija/kesa/tabak/polucrevo/spulna) i opciono naziv, kupac, svrha, idealna_sirina i slojevi [{vrsta, debljina, oznaka}] pa otvara nov editor sa tim poljima. Ako naziv pronadje VISE proizvoda, vrati listu i pitaj korisnika koji. Posle otvaranja reci korisniku da proveri i klikne Sacuvaj.",
        ulaz: {
            proizvod_id: { type: "string", description: "ID postojeceg proizvoda (preskace pretragu)." },
            naziv: { type: "string", description: "Deo naziva/kupca/svrhe za pronalazak POSTOJECEG proizvoda." },
            tip: { type: "string", description: "Za NOV templejt: folija | kesa | tabak | polucrevo | spulna." },
            kupac: { type: "string", description: "Za NOV templejt: kupac." },
            svrha: { type: "string", description: "Za NOV templejt: svrha (za sta se koristi)." },
            idealna_sirina: { type: "number", description: "Za NOV templejt: idealna sirina materijala (mm)." },
            slojevi: { type: "array", items: { type: "object" }, description: "Jednostavno (za osnovu): [{vrsta, debljina, oznaka, sirina, gm2, stampa, lak}]. stampa/lak su true/false po sloju." },
            template: { type: "object", description: "PUN DETALJAN templejt kao objekat (za sve detalje). Struktura: { type, naziv, kupac, svrha, idealnaSirinaMaterijala, formatnaSirina, porucenaKolicina, <tip>: { layers:[{vrsta,pod_vrsta,oznaka,debljina,sirina,gm2,stampa,lak}], stampa:{strana,brojBoja,boje:[{naziv,pokrivenost,aniloks}]}, kasiranje:{brojKasiranja,tipLepka,nanosLepka}, perforacija:{tip}, rezanje:{sirinaMaterijala,sirinaTrake,brojTraka} } }. Ako nisi siguran u tačna polja, PRVO pozovi detalji_templejta na sličan postojeći proizvod i preslikaj njegov oblik." },
        },
        async izvrsi(a = {}) {
            const p = await sve("proizvodi");
            let prod = null;
            if (T(a.proizvod_id)) prod = p.find((x) => String(x.id) === String(a.proizvod_id)) || null;
            if (!prod && !a.template && T(a.naziv)) {
                const f = p.filter((x) => {
                    const t = templejtIz(x);
                    const sastav = t.slojevi.map((l) => [l.vrsta, l.oznaka, l.debljina].filter(Boolean).join(" ")).join(" ");
                    return sadrziSveReci([x.naziv || x.name || "", x.kupac || "", t.svrha || "", sastav].join(" "), a.naziv);
                });
                if (f.length === 1) prod = f[0];
                else if (f.length > 1) return {
                    vise_rezultata: f.slice(0, 10).map((x) => { const t = templejtIz(x); return { id: x.id, naziv: t.naziv, kupac: t.kupac, svrha: t.svrha }; }),
                    poruka: "Nadjeno vise proizvoda — pitaj korisnika koji, pa pozovi ponovo sa proizvod_id.",
                };
            }
            if (prod) {
                const t = templejtIz(prod);
                return {
                    otvori_ekran: {
                        page: "template_engine",
                        pending_template: {
                            product_id: prod.id, product_id_any: prod.id,
                            template_id: prod.template_id || null, product_master_id: prod.product_master_id || null,
                            lite: { type: t.tip, naziv: t.naziv, kupac: t.kupac, sifra: prod.sifra || "" },
                        },
                    },
                    poruka: "Otvaram templejt: " + (t.naziv || "") + " — proveri i klikni Sacuvaj.",
                    proizvod: { id: prod.id, naziv: t.naziv, svrha: t.svrha },
                };
            }
            // NOV templejt (od nule)
            const tip = String((a.template && a.template.type) || a.tip || "folija").toLowerCase();
            if (!["folija", "kesa", "tabak", "polucrevo", "spulna"].includes(tip)) return { greska: "Nepoznat tip. Dozvoljeno: folija, kesa, tabak, polucrevo, spulna." };
            let templateObj;
            if (a.template && typeof a.template === "object") {
                // PUN DETALJAN TEMPLEJT: AI je sklopio ceo objekat (slojevi, štampa+boje, kaширanje,
                // perforacija, rezanje, dimenzije…) u strukturi aplikacije — prosleđujemo ga kako jeste.
                templateObj = { ...a.template, type: tip };
                if (a.naziv && !templateObj.naziv) templateObj.naziv = T(a.naziv);
                if (a.kupac && !templateObj.kupac) templateObj.kupac = T(a.kupac);
                if (a.svrha && !templateObj.svrha) templateObj.svrha = T(a.svrha);
                if (a.idealna_sirina != null && !templateObj.idealnaSirinaMaterijala) templateObj.idealnaSirinaMaterijala = String(a.idealna_sirina);
            } else {
                // Jednostavno: samo slojevi (+ štampa/lak po sloju) iz prostih polja.
                const slojevi = Array.isArray(a.slojevi) ? a.slojevi.map((l) => ({
                    vrsta: T(l.vrsta), pod_vrsta: T(l.pod_vrsta),
                    oznaka_materijala: T(l.oznaka || l.oznaka_materijala), oznaka: T(l.oznaka || l.oznaka_materijala),
                    debljina: (l.debljina != null ? String(l.debljina) : ""),
                    sirina: (l.sirina != null ? String(l.sirina) : ""),
                    gm2: (l.gm2 != null ? String(l.gm2) : ""),
                    stampa: !!(l.stampa || l.st), lak: !!(l.lak || l.lakira),
                })).filter((l) => l.vrsta) : [];
                templateObj = {
                    type: tip, naziv: T(a.naziv), kupac: T(a.kupac), svrha: T(a.svrha),
                    idealnaSirinaMaterijala: (a.idealna_sirina != null ? String(a.idealna_sirina) : ""),
                    [tip]: { layers: slojevi },
                };
            }
            return {
                otvori_ekran: { page: "template_engine", pending_template: { template: templateObj } },
                poruka: "Otvaram NOV templejt (" + tip + ") popunjen — proveri, dopuni i klikni Sacuvaj.",
            };
        },
    },

    otvori_kalkulaciju: {
        cita: true,
        opis: "OTVARA ekran KALKULATORA (folija/kesa/tabak/polucrevo/spulna) POPUNJEN, da korisnik gleda, izracuna i sacuva. NE cuva nista sam. Koristi kad korisnik kaze 'popuni/otvori/izracunaj kalkulaciju za ...'. Dva nacina: (1) POSTOJECI proizvod - prosledi proizvod_id ILI naziv (ime/kupac/svrha) pa otvara kalkulaciju sa materijalima i dimenzijama iz njegovog templejta; (2) NOVA - prosledi tip (folija/kesa/tabak/polucrevo/spulna) i opciono naziv, kupac, kolicina, idealna_sirina i slojevi [{vrsta,debljina,oznaka}]. Ako naziv nadje VISE proizvoda, vrati listu i pitaj koji. Posle otvaranja reci korisniku da proveri i izracuna/sacuva.",
        ulaz: {
            proizvod_id: { type: "string", description: "ID postojeceg proizvoda (preskace pretragu)." },
            naziv: { type: "string", description: "Deo naziva/kupca/svrhe za pronalazak POSTOJECEG proizvoda." },
            tip: { type: "string", description: "Za NOVU: folija | kesa | tabak | polucrevo | spulna." },
            kupac: { type: "string", description: "Za NOVU: kupac." },
            kolicina: { type: "number", description: "Za NOVU: porucena kolicina (m ili kom po tipu)." },
            idealna_sirina: { type: "number", description: "Za NOVU: idealna sirina materijala (mm)." },
            slojevi: { type: "array", items: { type: "object" }, description: "Jednostavno: [{vrsta, debljina, oznaka, sirina, gm2, stampa, lak}]." },
            template: { type: "object", description: "PUN DETALJAN templejt za kalkulaciju (isti oblik kao u otvori_templejt: { type, naziv, kupac, idealnaSirinaMaterijala, porucenaKolicina, <tip>:{ layers:[...], stampa:{...}, kasiranje:{...}, perforacija:{...}, rezanje:{...} } }). Ako nisi siguran u polja, pozovi detalji_templejta na sličan proizvod i preslikaj oblik." },
        },
        async izvrsi(a = {}) {
            const tipMap = { folija: "kalk_folija", kesa: "kalk_kesa", tabak: "kalk_tabak", polucrevo: "kalk_polucrevo", spulna: "kalk_spulna" };
            const p = await sve("proizvodi");
            let prod = null;
            if (T(a.proizvod_id)) prod = p.find((x) => String(x.id) === String(a.proizvod_id)) || null;
            if (!prod && !a.template && T(a.naziv)) {
                const f = p.filter((x) => {
                    const t = templejtIz(x);
                    const sastav = t.slojevi.map((l) => [l.vrsta, l.oznaka, l.debljina].filter(Boolean).join(" ")).join(" ");
                    return sadrziSveReci([x.naziv || x.name || "", x.kupac || "", t.svrha || "", sastav].join(" "), a.naziv);
                });
                if (f.length === 1) prod = f[0];
                else if (f.length > 1) return {
                    vise_rezultata: f.slice(0, 10).map((x) => { const t = templejtIz(x); return { id: x.id, naziv: t.naziv, kupac: t.kupac, svrha: t.svrha }; }),
                    poruka: "Nadjeno vise proizvoda - pitaj korisnika koji, pa pozovi ponovo sa proizvod_id.",
                };
            }
            if (prod) {
                const t = templejtIz(prod);
                const tip = t.tip;
                const page = tipMap[tip];
                if (!page) return { greska: "Tip proizvoda nije podrzan u kalkulatoru: " + tip };
                const tpl = t.sirovo || {};
                return {
                    otvori_ekran: {
                        page,
                        pending_calc: {
                            tip, template: tpl, kalkulator_prefill: tpl,
                            product_master_id: prod.product_master_id || (tpl && tpl.product_master_id) || null,
                            template_id: prod.template_id || null, product_template_id: prod.id,
                            template_version: prod.template_version || null,
                        },
                    },
                    poruka: "Otvaram kalkulaciju (" + tip + ") za " + (t.naziv || "") + " - proveri, izracunaj i sacuvaj.",
                    proizvod: { id: prod.id, naziv: t.naziv },
                };
            }
            // NOVA kalkulacija (od nule)
            const tip = String((a.template && a.template.type) || a.tip || "folija").toLowerCase();
            const page = tipMap[tip];
            if (!page) return { greska: "Nepoznat tip. Dozvoljeno: folija, kesa, tabak, polucrevo, spulna." };
            const kol = (a.kolicina != null ? String(a.kolicina) : "");
            let tpl;
            if (a.template && typeof a.template === "object") {
                // PUN DETALJAN templejt za kalkulaciju — prosleđujemo ga kako jeste.
                tpl = { ...a.template, type: tip };
                if (a.naziv && !tpl.naziv) tpl.naziv = T(a.naziv);
                if (a.kupac && !tpl.kupac) tpl.kupac = T(a.kupac);
                if (kol && !tpl.porucenaKolicina) tpl.porucenaKolicina = kol;
                if (a.idealna_sirina != null && !tpl.idealnaSirinaMaterijala) tpl.idealnaSirinaMaterijala = String(a.idealna_sirina);
            } else {
                const slojevi = Array.isArray(a.slojevi) ? a.slojevi.map((l) => ({
                    vrsta: T(l.vrsta), pod_vrsta: T(l.pod_vrsta),
                    oznaka_materijala: T(l.oznaka || l.oznaka_materijala), oznaka: T(l.oznaka || l.oznaka_materijala),
                    debljina: (l.debljina != null ? String(l.debljina) : ""),
                    sirina: (l.sirina != null ? String(l.sirina) : ""),
                    gm2: (l.gm2 != null ? String(l.gm2) : ""),
                    stampa: !!(l.stampa || l.st), lak: !!(l.lak || l.lakira),
                })).filter((l) => l.vrsta) : [];
                tpl = {
                    type: tip, naziv: T(a.naziv), kupac: T(a.kupac),
                    idealnaSirinaMaterijala: (a.idealna_sirina != null ? String(a.idealna_sirina) : ""),
                    porucenaKolicina: kol,
                    [tip]: { layers: slojevi, porucenaKolicina: kol },
                };
            }
            return {
                otvori_ekran: { page, pending_calc: { tip, template: tpl, kalkulator_prefill: tpl } },
                poruka: "Otvaram NOVU kalkulaciju (" + tip + ") popunjenu - proveri, dopuni i izracunaj.",
            };
        },
    },

    otvori_magacin: {
        cita: true,
        opis: "OTVARA ekran MAGACINA (rolne) na trazenom tabu i/ili sa pretragom. Koristi kad korisnik kaze 'otvori magacin', 'nadji [materijal] u magacinu', 'otvori popis', 'materijal za naloge', 'povrat'... NE menja podatke — samo otvori ekran spreman (rezervacija/popis se rade svojim alatima/na ekranu).",
        ulaz: {
            tab: { type: "string", description: "stanje (lista rolni) | popis | pregled_popisa | materijal | povrat | unos | istorija. Prazno = stanje." },
            pretraga: { type: "string", description: "Tekst za pretragu liste rolni (broj rolne, materijal, sirina, lokacija), npr. 'PET 12' ili 'B-01'." },
        },
        async izvrsi(a = {}) {
            const map = { stanje: "rolne", rolne: "rolne", popis: "popis", pregled_popisa: "pregled_popisa", "pregled popisa": "pregled_popisa", materijal: "materijal_naloge", "materijal za naloge": "materijal_naloge", materijal_naloge: "materijal_naloge", povrat: "povrat", unos: "unos", istorija: "istorija" };
            const tab = map[String(a.tab || "").toLowerCase().trim()] || "rolne";
            const pretraga = T(a.pretraga);
            return {
                otvori_ekran: { page: "rolne_engine", pending_magacin: { tab, pretraga } },
                poruka: "Otvaram magacin" + (tab !== "rolne" ? " (" + tab + ")" : "") + (pretraga ? " — pretraga: " + pretraga : "") + ".",
            };
        },
    },

    detalji_templejta: {
        cita: true,
        opis: "Ceo templejt jednog proizvoda: slojevi (vrsta, pod vrsta, oznaka, debljina), idealna širina, parametri štampe i kaširanja.",
        ulaz: { id: { type: "string", description: "ID proizvoda iz lista_templejta" } },
        async izvrsi({ id }) {
            const { data, error } = await supabase.from("proizvodi").select("*").eq("id", id).maybeSingle();
            if (error) throw new Error(error.message);
            if (!data) return { greska: "Proizvod nije nađen." };
            const t = templejtIz(data);
            // PUN oblik templejta (da AI može da preslika strukturu kad pravi nov), BEZ base64 slika.
            const _strip = (v) => typeof v === "string" ? (v.length > 300 && /^data:/i.test(v) ? "" : v) : Array.isArray(v) ? v.map(_strip) : (v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, _strip(x)])) : v);
            return { id: data.id, naziv: t.naziv, tip: t.tip, kupac: t.kupac, svrha: t.svrha, idealna_sirina: t.idealna_sirina, slojevi: t.slojevi, stampa: t.stampa, kasiranje: t.kasiranje, struktura: _strip(t.sirovo) };
        },
    },

    potrosnja_boje: {
        cita: true,
        opis: "Računa POTROŠNJU i CENU boje i LAKA za proizvod, po recepturi iz templejta (štampa). Formula (ista kao na radnom nalogu): Boja+Razređivač (kg) = površina(m²) × pokrivenost(%) × aniloks × faktor 0,855 ÷ 1000, gde je površina = dužina × ŠIRINA ŠTAMPE. Boja i Razређivač se razdvoje po ODNOSU (podrazumevano 1:1, Bela 1:2, Lak 1:1). Cena boje po TIPU (€/kg): CMYK 6, Pantone 6, Gold/metalik 9, Bela 4, Lak 3. Trošak = Boja (kg) × cena boje + Razређivač (kg) × 1,5 €/kg; boja, lak i razређivač se prikazuju odvojeno i zbrajaju u ukupno. BEZ količine vraća cenu PO KG PROIZVODA (ne zavisi od količine) i potrošnju po dužnom metru; SA kolicina_m ili kolicina_kg vraća i apsolutne kilograme i evre za tu seriju. LAK je uvek prikazan odvojeno od boje. Koristi kad korisnik pita: koliko boje/laka ide na proizvod X, koliko košta boja za maxi spanać, koja je cena boje po kg, koliko ćemo potrošiti boje za tu količinu, koliko evra je boja na toj seriji.",
        ulaz: {
            naziv: { type: "string", description: "Deo naziva proizvoda (npr. SPANAC)" },
            proizvod_id: { type: "string", description: "ID proizvoda (preskače pretragu po nazivu)" },
            kolicina_m: { type: "number", description: "Dužina serije u metrima (opciono — za apsolutne kg i €)" },
            kolicina_kg: { type: "number", description: "Težina serije u kg (opciono, alternativa dužini)" },
            sirina_stampe_mm: { type: "number", description: "Override širine štampe u mm (montaža/pomeren motiv); prazno = iz templejta, pa širina materijala" },
        },
        async izvrsi(a) {
            let prod = null;
            if (a.proizvod_id) {
                const { data } = await supabase.from("proizvodi").select("*").eq("id", a.proizvod_id).maybeSingle();
                prod = data;
            }
            if (!prod && T(a.naziv)) {
                const p = await sve("proizvodi");
                const f = p.filter((x) => sadrziSveReci((x.naziv || x.name || "") + " " + (x.kupac || ""), a.naziv));
                if (!f.length) return { greska: "Proizvod nije nađen: " + a.naziv };
                // tačan pogodak po nazivu ima prednost, inače prvi
                prod = f.find((x) => UP(x.naziv || x.name || "") === UP(a.naziv)) || f[0];
                if (f.length > 1 && !prod) prod = f[0];
            }
            if (!prod) return { greska: "Navedi naziv proizvoda ili proizvod_id." };

            const t = templejtIz(prod);
            const boje = (t.stampa && Array.isArray(t.stampa.boje)) ? t.stampa.boje : [];
            if (!boje.length) return { proizvod: t.naziv, greska: "Templejt ovog proizvoda nema unete boje (štampa)." };

            const FAKT = 0.855;
            const CENE = { cmyk: 6, pantone: 6, gold: 9, lak: 3, bela: 4, razr: 1.5 };
            const jeLak = (b) => /lak/.test(((b.tip || "") + (b.oznaka || "")).toLowerCase());
            const jeBela = (b) => /bela|bijel|white/.test(((b.tip || "") + " " + (b.oznaka || "")).toLowerCase());
            const cenaKg = (b) => {
                const tp = (b.tip || "").toLowerCase(), o = (b.oznaka || "").toLowerCase();
                if (/lak/.test(tp) || /lak/.test(o)) return CENE.lak;
                if (/bela|bijel/.test(tp) || /bel|bijel|white/.test(o)) return CENE.bela;
                if (/metal|gold|zlat|srebr/.test(tp) || /metal|gold|zlat|srebr/.test(o)) return CENE.gold;
                if (/cmyk|proces/.test(tp)) return CENE.cmyk;
                if (/^[cmyk]$/.test(o) || /black|cyan|magenta|yellow/.test(o)) return CENE.cmyk;
                return CENE.pantone;
            };
            const split = (b) => {
                const def = jeBela(b) ? [1, 2] : [1, 1];
                let aa = def[0], rr = def[1];
                const m = String(b.odnos || "").match(/(\d+(?:[.,]\d+)?)\s*[:\/]\s*(\d+(?:[.,]\d+)?)/);
                if (m) { aa = N(m[1]); rr = N(m[2]); }
                return (aa + rr) > 0 ? aa / (aa + rr) : 0.5;
            };

            const Wmat = N(t.idealna_sirina) || 0;                                                   // širina materijala (mm)
            const Wst = N(a.sirina_stampe_mm) || N(t.stampa.sirinaStampe) || N(t.stampa.sirina_stampe) || Wmat; // širina štampe (mm)
            // Osnova za €/kg = ODŠTAMPANI sloj (kroz štampu prolazi samo taj; laminacija je posle).
            const slojStampa = t.slojevi.filter((l) => l.stampa);
            const osnovaSloj = slojStampa.length ? slojStampa : (t.slojevi.length ? [t.slojevi[0]] : []);
            const gsum = osnovaSloj.reduce((s, l) => s + (N(l.gm2) || 0), 0);                          // g/m² odštampanog sloja
            const gsumSve = t.slojevi.reduce((s, l) => s + (N(l.gm2) || 0), 0);                        // g/m² celog laminata
            const jeLaminat = t.slojevi.length > osnovaSloj.length;
            const kgPoM = (Wst > 0 && gsum > 0) ? (Wst / 1000) * gsum / 1000 : 0;                     // kg po dužnom metru — po ŠIRINI ŠTAMPE (ne materijala)

            let L = N(a.kolicina_m) || 0;
            let izvorL = a.kolicina_m ? "kolicina_m" : "";
            if (!L && N(a.kolicina_kg) && kgPoM > 0) { L = N(a.kolicina_kg) / kgPoM; izvorL = "iz kolicina_kg"; }

            const razrCena = N(CENE.razr) || 0;   // cena razређivača €/kg (ista za sve)
            const bezPokr = [];
            const r2 = (x) => Math.round(x * 100) / 100;
            const r4 = (x) => Math.round(x * 10000) / 10000;
            const stavke = boje.map((b) => {
                const pokr = N(b.pokrivenost), anil = N(b.aniloks);
                if (!pokr) bezPokr.push(b.oznaka || b.tip || "boja");
                const brPoM = (Wst / 1000) * (pokr / 100) * anil * FAKT / 1000;  // Boja+Razr kg po metru
                const s = split(b);
                const bojaPoM = brPoM * s, razrPoM = brPoM - bojaPoM;
                const c = cenaKg(b);
                const eurBojaPoM = bojaPoM * c;          // trošak čiste boje
                const eurRazrPoM = razrPoM * razrCena;   // trošak razређivača
                const eurUkPoM = eurBojaPoM + eurRazrPoM;
                return {
                    boja: b.oznaka || b.tip || "", tip: b.tip || "", lak: jeLak(b),
                    pokrivenost_pct: pokr, aniloks: anil,
                    odnos: b.odnos || (jeBela(b) ? "1:2" : "1:1"),
                    cena_boje_eur_kg: c, cena_razredjivaca_eur_kg: razrCena,
                    eur_po_kg_proizvoda: kgPoM > 0 ? { boja: r4(eurBojaPoM / kgPoM), razredjivac: r4(eurRazrPoM / kgPoM), ukupno: r4(eurUkPoM / kgPoM) } : null,
                    serija: L > 0 ? { boja_razr_kg: r2(brPoM * L), boja_kg: r2(bojaPoM * L), razredjivac_kg: r2(razrPoM * L), boja_eur: r2(eurBojaPoM * L), razredjivac_eur: r2(eurRazrPoM * L), ukupno_eur: r2(eurUkPoM * L) } : null,
                    po_metru: { boja_razr_kg: r4(brPoM), boja_kg: r4(bojaPoM), razredjivac_kg: r4(razrPoM), eur_ukupno: r4(eurUkPoM) },
                };
            });

            const sum = (arr, f) => arr.reduce((x, r) => x + (f(r) || 0), 0);
            const bojeOnly = stavke.filter((r) => !r.lak), lakOnly = stavke.filter((r) => r.lak);
            const bojaEurKg = kgPoM > 0 ? r4(sum(bojeOnly, (r) => r.eur_po_kg_proizvoda && r.eur_po_kg_proizvoda.boja)) : null;
            const lakEurKg = kgPoM > 0 ? r4(sum(lakOnly, (r) => r.eur_po_kg_proizvoda && r.eur_po_kg_proizvoda.boja)) : null;
            const razrEurKg = kgPoM > 0 ? r4(sum(stavke, (r) => r.eur_po_kg_proizvoda && r.eur_po_kg_proizvoda.razredjivac)) : null;

            const out = {
                proizvod: t.naziv, kupac: t.kupac || prod.kupac || "", proizvod_id: prod.id,
                sirina_stampe_mm: Wst, sirina_materijala_mm: Wmat,
                gm2_odstampanog_sloja: r2(gsum), gm2_ceo_laminat: r2(gsumSve), laminat: jeLaminat, faktor: FAKT,
                broj_boja: stavke.length,
                cena_po_kg_proizvoda: kgPoM > 0
                    ? { boja_eur_kg: bojaEurKg, lak_eur_kg: lakEurKg, razredjivac_eur_kg: razrEurKg, ukupno_eur_kg: r4((bojaEurKg || 0) + (lakEurKg || 0) + (razrEurKg || 0)) }
                    : null,
                boje: stavke,
                cenovnik_eur_kg: CENE,
            };
            if (L > 0) {
                out.serija = {
                    duzina_m: r2(L), izvor_duzine: izvorL || "kolicina_m", tezina_kg: kgPoM > 0 ? r2(L * kgPoM) : null,
                    boja_razr_kg: r2(sum(stavke, (r) => r.serija && r.serija.boja_razr_kg)),
                    boja_kg: r2(sum(stavke, (r) => r.serija && r.serija.boja_kg)),
                    razredjivac_kg: r2(sum(stavke, (r) => r.serija && r.serija.razredjivac_kg)),
                    boja_eur: r2(sum(stavke, (r) => r.serija && r.serija.boja_eur)),
                    razredjivac_eur: r2(sum(stavke, (r) => r.serija && r.serija.razredjivac_eur)),
                    ukupno_eur: r2(sum(stavke, (r) => r.serija && r.serija.ukupno_eur)),
                };
            }
            const nap = [];
            if (!kgPoM) nap.push("Cena po kg proizvoda nije mogla da se izračuna — fali širina materijala i/ili g/m² slojeva u templejtu. Prikazana je potrošnja po metru.");
            if (bezPokr.length) nap.push("Boje bez unete pokrivenosti (ne ulaze u račun): " + bezPokr.join(", ") + ".");
            if (!L) nap.push("Za apsolutne kilograme i evre dodaj kolicina_m (dužina serije) ili kolicina_kg.");
            if (Wst && Wmat && Wst < Wmat) nap.push("Širina štampe (" + Wst + " mm) je manja od širine materijala (" + Wmat + " mm) — montaža/pomeren motiv, računa se po širini štampe.");
            if (jeLaminat) nap.push("Laminat: cena po kg je računata po ODŠTAMPANOM sloju (" + r2(gsum) + " g/m²), ne po celom laminatu (" + r2(gsumSve) + " g/m²) — tako se poklapa sa poljem „Cena Boja” na nalogu.");
            if (nap.length) out.napomena = nap.join(" ");
            return out;
        },
    },

    provera_materijala: {
        cita: true,
        opis: "KLJUČNI ALAT: za dati proizvod (templejt) i količinu proverava sloj po sloj ima li materijala na stanju, šta fali i koje rolne su šire od idealne. Koristi pre kreiranja naloga.",
        ulaz: {
            proizvod_id: { type: "string", description: "ID proizvoda" },
            kolicina_m: { type: "number", description: "Potrebna dužina u metrima" },
        },
        async izvrsi({ proizvod_id, kolicina_m }) {
            const { data: prod } = await supabase.from("proizvodi").select("*").eq("id", proizvod_id).maybeSingle();
            if (!prod) return { greska: "Proizvod nije nađen." };
            const t = templejtIz(prod);
            const treba = N(kolicina_m);
            const magacin = (await sve("magacin")).filter(naStanju);

            const po_sloju = t.slojevi.map((sloj) => {
                const kand = magacin.filter((r) => rolnaOdgovara(r, sloj) && slobodno(r) > 0);
                const dovoljno = kand.filter((r) => N(r.sirina) >= t.idealna_sirina);
                const ukupno_m = dovoljno.reduce((a, r) => a + slobodno(r), 0);
                const sire = dovoljno.filter((r) => N(r.sirina) > t.idealna_sirina + 3);
                return {
                    sloj: [sloj.vrsta, sloj.pod_vrsta, sloj.oznaka, sloj.debljina ? sloj.debljina + "µ" : ""].filter(Boolean).join(" · "),
                    rolni_na_stanju: dovoljno.length,
                    slobodno_m: Math.round(ukupno_m),
                    treba_m: treba,
                    pokriveno: ukupno_m >= treba,
                    fali_m: Math.max(0, Math.round(treba - ukupno_m)),
                    rolne_sire_od_idealne: sire.length,
                    primer_rolni: dovoljno.slice(0, 5).map((r) => ({ br_rolne: r.br_rolne, sirina_mm: N(r.sirina), slobodno_m: Math.round(slobodno(r)) })),
                };
            });

            const spoj = t.slojevi.length >= 2 ? nadjiSpojRolne(magacin, t.slojevi, { minSirina: t.idealna_sirina }) : [];
            return {
                proizvod: t.naziv, idealna_sirina: t.idealna_sirina, trazena_kolicina_m: treba,
                sve_pokriveno: po_sloju.every((x) => x.pokriveno),
                po_sloju,
                spoj_rolne_na_stanju: spoj.slice(0, 5).map((r) => ({ br_rolne: r.br_rolne, sastav: r.vrsta, sirina_mm: N(r.sirina), slobodno_m: Math.round(r._slobodno) })),
            };
        },
    },

    lista_naloga: {
        cita: true,
        opis: "Spisak naloga sa statusom i FAZOM proizvodnje. Svaki nalog nosi i BROJ IZ PIS-a i BROJ PORUDŽBINE. Koristi za pitanja o tome šta je u radu, šta kasni, šta je završeno, i da nađeš nalog po PIS broju / porudžbini / kupcu / proizvodu.",
        ulaz: {
            status: { type: "string", description: "Opciono: aktivni | zavrseni | svi" },
            trazi: { type: "string", description: "Opciono: deo broja naloga iz PIS-a, broja porudžbine, kupca, naziva proizvoda ili MP broja — filtrira spisak." },
        },
        async izvrsi({ status, trazi }) {
            const master = await sve("radni_nalozi");
            const ops = await sve("operativni_nalozi");
            const zavrsen = (s) => /zavrs|završ|zatvor/i.test(T(s));
            let lista = master.map((m) => {
                const mine = ops.filter((o) => o.glavni_nalog_id === m.id);
                const gotov = mine.length > 0 && mine.every((o) => zavrsen(o.status));
                const meta = metaNaloga(m);
                const fz = fazaProizvodnje(mine);
                return {
                    broj: m.broj_naloga, pis_broj: meta.pis_broj || null, broj_porudzbine: meta.broj_porudzbine || null,
                    proizvod: m.proizvod || m.naziv, kupac: m.kupac,
                    status: gotov ? "zavrsen" : (mine.length ? "aktivan" : "bez operacija"),
                    faza: fz.faza, faza_opis: fz.opis,
                    operacija_ukupno: mine.length,
                    operacija_zavrseno: mine.filter((o) => zavrsen(o.status)).length,
                    nedelja_isporuke: meta.nedelja_isporuke || null, datum_isporuke: meta.datum_isporuke || null,
                    datum: m.created_at, _meta: meta, _m: m,
                };
            }).filter((x) => x.status !== "bez operacija");
            if (T(trazi)) lista = lista.filter((x) => nalogPogadja(x._m, x._meta, trazi));
            const f = (status === "aktivni" ? lista.filter((x) => x.status === "aktivan")
                : status === "zavrseni" ? lista.filter((x) => x.status === "zavrsen") : lista)
                .map(({ _meta, _m, ...rest }) => rest);
            return { ukupno: f.length, nalozi: f.slice(0, 30) };
        },
    },

    detalji_naloga: {
        cita: true,
        opis: "Pokazuje jedan nalog do detalja: FAZA proizvodnje (šta je u toku / čeka / završeno), sve operacije, status, broj iz PIS-a, broj porudžbine, i DA LI NOSI TEMPLEJT (slojeve). Nalog se traži po MP broju, po BROJU IZ PIS-a ili po BROJU PORUDŽBINE. Koristi kad korisnik pita „u kojoj je fazi nalog X“, „gde je porudžbina Y“, ili posle kreiranja naloga da proveriš da li će se ispravno odštampati.",
        ulaz: { broj_naloga: { type: "string", description: "MP broj (MP-2026-0021), broj iz PIS-a ili broj porudžbine." } },
        async izvrsi({ broj_naloga }) {
            const broj = T(broj_naloga);
            let m = null;
            const { data: direkt } = await supabase.from("radni_nalozi").select("*").eq("broj_naloga", broj).maybeSingle();
            m = direkt || null;
            if (!m) {
                // Nije MP broj — traži po PIS broju / porudžbini / kupcu / proizvodu kroz sve naloge.
                const svi = await sve("radni_nalozi");
                const kandidati = svi.filter((x) => nalogPogadja(x, metaNaloga(x), broj));
                if (!kandidati.length) return { greska: "Nalog „" + broj + "“ nije nađen (ni po MP broju, ni po PIS broju / porudžbini / kupcu)." };
                if (kandidati.length > 1) {
                    return {
                        vise_pogodaka: kandidati.length,
                        napomena: "Više naloga odgovara „" + broj + "“ — izaberi MP broj:",
                        nalozi: kandidati.slice(0, 15).map((x) => { const mt = metaNaloga(x); return { broj: x.broj_naloga, pis_broj: mt.pis_broj || null, broj_porudzbine: mt.broj_porudzbine || null, proizvod: x.proizvod || x.naziv, kupac: x.kupac }; }),
                    };
                }
                m = kandidati[0];
            }
            const { data: ops } = await supabase.from("operativni_nalozi").select("*").eq("glavni_nalog_id", m.id);
            const operacije = (ops || []).map((o) => {
                let par = o.parametri;
                if (typeof par === "string") { try { par = JSON.parse(par); } catch (e) { par = {}; } }
                par = par || {};
                const tpl = par.template || {};
                const sl = (tpl.folija && tpl.folija.layers) || (tpl.kesa && tpl.kesa.layers) || (tpl.spulna && tpl.spulna.layers) || tpl.layers || [];
                const grana = tpl.folija || tpl.kesa || tpl.spulna || {};
                return {
                    id: o.id, tip_naloga: o.tip_naloga, status: o.status,
                    uradjeno: N(o.uradjeno), skart: N(o.skart),
                    nosi_templejt: sl.length > 0,
                    slojeva: sl.length,
                    ima_stampu: !!(grana.stampa || tpl.stampa),
                    ima_perforaciju: !!(tpl.perforacija || grana.perforacija),
                    ima_izgled_na_rolni: !!(tpl.dizajn || grana.dizajn),
                    ima_rezanje: !!(tpl.rezanje || grana.rezanje),
                    materijal: sl.map((l) => [T(l.vrsta), T(l.oznaka || l.oznaka_materijala), N(l.debljina || l.deb) ? N(l.debljina || l.deb) + "µ" : ""].filter(Boolean).join(" ")).slice(0, 5),
                };
            });
            const bez = operacije.filter((o) => !o.nosi_templejt);
            const meta = metaNaloga(m);
            const fz = fazaProizvodnje(ops || []);
            return {
                broj: m.broj_naloga, pis_broj: meta.pis_broj || null, broj_porudzbine: meta.broj_porudzbine || null,
                proizvod: m.proizvod || m.naziv, kupac: m.kupac,
                status: m.status, datum: m.created_at,
                faza: fz.faza, faza_opis: fz.opis,
                nedelja_isporuke: meta.nedelja_isporuke || null, datum_isporuke: meta.datum_isporuke || null,
                operacija_ukupno: operacije.length,
                operacije,
                upozorenje: bez.length
                    ? `${bez.length} operacija NE nosi templejt — te strane naloga bi se odštampale prazno („0 slojeva”).`
                    : "Sve operacije nose templejt — nalog će se ispravno odštampati.",
            };
        },
    },

    predlozi_formatiranje: {
        cita: true,
        opis: "Računa plan reza matičnih rolni na tražene širine (koje rolne seći, koliko traka, koliki otpad). Ne menja ništa — samo predlog.",
        ulaz: {
            vrsta: { type: "string", description: "Vrsta materijala" },
            oznaka: { type: "string", description: "Oznaka materijala" },
            debljina: { type: "number", description: "Debljina u µ" },
            sirina_mm: { type: "number", description: "Tražena širina trake u mm" },
            duzina_m: { type: "number", description: "Tražena dužina u metrima" },
            rolni_kom: { type: "number", description: "Koliko rolni treba" },
        },
        async izvrsi(a) {
            const magacin = await sve("magacin");
            const potrebe = [{
                id: "AI-1",
                materijal: { vrsta: a.vrsta, oznaka: a.oznaka, debljina: N(a.debljina) },
                sirina_mm: N(a.sirina_mm), duzina_m: N(a.duzina_m),
                rolni_kom: N(a.rolni_kom) || 1, odrediste: "stanje", napomena: "AI predlog",
            }];
            const r = predloziFormatiranje(potrebe, magacin, { kerf_mm: 0, zaokruziNavise: true, bocniOstatakNaStanje: true });
            return {
                maticnih: r.zbirno.maticnih, pokriveno_rolni: r.zbirno.pokriveno_rolni,
                fali_rolni: r.zbirno.fali_rolni, iskoriscenje_pct: r.zbirno.iskoriscenje_pct,
                plan: r.nalozi.map((n) => ({
                    maticna: n.br_rolne, sirina_mm: n.sirina_mm, utrosak_m: n.utrosak_m,
                    traka_ukupno: (n.plan_reza || []).reduce((s, x) => s + (x.trake || []).length, 0),
                })),
                fali: r.fali,
                _plan_sirovo: r,
            };
        },
    },

    stamparija: {
        cita: true,
        opis: "Šta je POSLATO u štampariju i VRAĆENO iz štamparije, po periodu. Koristi za pitanja tipa: šta je poslato/vraćeno iz štamparije, šta je bilo u štampariji u tom periodu, koliko rolni je vraćeno od datuma do datuma.",
        ulaz: {
            dana: { type: "number", description: "Koliko dana unazad (podrazumevano 30). Ignoriše se ako su dati od/do." },
            od: { type: "string", description: "Datum OD (YYYY-MM-DD), opciono" },
            do: { type: "string", description: "Datum DO (YYYY-MM-DD), opciono" },
        },
        async izvrsi({ dana, od, do: doDatum }) {
            let odDate, doDate;
            if (od) { odDate = new Date(od + "T00:00:00"); }
            else { odDate = new Date(); odDate.setDate(odDate.getDate() - (N(dana) || 30)); }
            if (doDatum) { doDate = new Date(doDatum + "T23:59:59"); }
            let q = supabase.from("magacin_istorija").select("*").gte("created_at", odDate.toISOString());
            if (doDate) q = q.lte("created_at", doDate.toISOString());
            const { data, error } = await q.order("created_at", { ascending: false }).limit(3000);
            if (error) return { greska: "magacin_istorija: " + error.message };
            const redovi = data || [];
            // Podaci o rolnama (vrsta, oznaka, širina, debljina, kg, metri) — spoj po broju rolne / id.
            const mapRolne = {};
            try {
                const { data: mag } = await supabase.from("magacin").select("*").limit(5000);
                (mag || []).forEach((r) => { if (r.br_rolne) mapRolne[String(r.br_rolne)] = r; if (r.id != null) mapRolne["id:" + r.id] = r; });
            } catch (e) { /* ako ne uspe, ide bez detalja */ }
            const tekstOf = (r) => {
                const nv = (r.nova_vrednost && typeof r.nova_vrednost === "object") ? (r.nova_vrednost.status || "") : (r.nova_vrednost || "");
                return UP(r.akcija) + " " + UP(r.tip_promene) + " " + UP(nv) + " " + UP(r.napomena);
            };
            const jePoslato = (r) => /POSLATO U ŠTAMPAR|POSLATO U STAMPAR|U ŠTAMPARIJI|U STAMPARIJI/.test(tekstOf(r));
            const jeVraceno = (r) => /VRAĆENO IZ ŠTAMPAR|VRACENO IZ STAMPAR|VRAĆENO IZ STAMPAR|VRACENO IZ ŠTAMPAR/.test(tekstOf(r));
            const mapRed = (r) => {
                const rol = mapRolne[String(r.br_rolne)] || mapRolne["id:" + r.rolna_id] || {};
                const metriRolne = N(rol.metraza_ost ?? rol.metraza ?? rol.duzina);
                return {
                    rolna: r.br_rolne || r.rolna_id || "—",
                    datum: String(r.created_at || "").slice(0, 16).replace("T", " "),
                    ko: T(r.operater) || T(r.ko) || "—",
                    vrsta: T(rol.vrsta) || "—",
                    pod_vrsta: T(rol.pod_vrsta) || "—",
                    oznaka: T(rol.oznaka_materijala || rol.oznaka) || "—",
                    sirina_mm: N(rol.sirina) || null,
                    debljina: N(rol.debljina ?? rol.deb) || null,
                    kg: N(rol.kg_neto ?? rol.kg_bruto ?? rol.kg) || null,
                    metara: Math.abs(N(r.promena_m)) || metriRolne || null,
                    stamparija: T(rol.stamparija) || T(r.stamparija) || null,
                    napomena: T(r.napomena).slice(0, 160),
                };
            };
            const poslato = redovi.filter(jePoslato).map(mapRed);
            const vraceno = redovi.filter(jeVraceno).map(mapRed);
            const zbir = (arr) => ({ kg: Math.round(arr.reduce((a, x) => a + (x.kg || 0), 0)), m: Math.round(arr.reduce((a, x) => a + (x.metara || 0), 0)) });
            // Škart iz štamparije (poslato − vraćeno), zbir za period
            let skartUk = 0, skartZapisi = [];
            try {
                let sq = supabase.from("stamparija_skart").select("*").gte("created_at", odDate.toISOString());
                if (doDate) sq = sq.lte("created_at", doDate.toISOString());
                const { data: sk } = await sq.order("created_at", { ascending: false }).limit(500);
                (sk || []).forEach((x) => { skartUk += N(x.skart_m); });
                skartZapisi = (sk || []).slice(0, 40).map((x) => ({ rolna: x.br_rolne, poslato_m: N(x.poslato_m), vraceno_m: N(x.vraceno_m), skart_m: N(x.skart_m), broj_rolni: x.broj_rolni, datum: String(x.created_at || "").slice(0, 10) }));
            } catch (e) { /* tabela možda ne postoji još */ }
            return {
                period: { od: odDate.toISOString().slice(0, 10), do: (doDate || new Date()).toISOString().slice(0, 10) },
                poslato_u_stampariju: { broj_rolni: poslato.length, ukupno_kg: zbir(poslato).kg, ukupno_m: zbir(poslato).m, rolne: poslato.slice(0, 80) },
                vraceno_iz_stamparije: { broj_rolni: vraceno.length, ukupno_kg: zbir(vraceno).kg, ukupno_m: zbir(vraceno).m, rolne: vraceno.slice(0, 80) },
                skart_stamparija: { ukupno_m: Math.round(skartUk), zapisi: skartZapisi },
            };
        },
    },

    analiza_otpada: {
        cita: true,
        opis: "Analiza potrošnje i otpada iz istorije magacina za zadati period.",
        ulaz: { dana: { type: "number", description: "Koliko dana unazad (podrazumevano 30)" } },
        async izvrsi({ dana }) {
            const d = new Date(); d.setDate(d.getDate() - (N(dana) || 30));
            const { data, error } = await supabase.from("magacin_istorija").select("*").gte("created_at", d.toISOString()).limit(2000);
            if (error) return { greska: "magacin_istorija: " + error.message };
            const redovi = data || [];
            const utroseno = redovi.reduce((a, r) => a + Math.abs(N(r.promena_m)), 0);
            const poNalogu = {};
            redovi.forEach((r) => {
                const k = T(r.nalog_ponbr) || "bez naloga";
                poNalogu[k] = (poNalogu[k] || 0) + Math.abs(N(r.promena_m));
            });
            return {
                period_dana: N(dana) || 30, zapisa: redovi.length, ukupno_utroseno_m: Math.round(utroseno),
                po_nalogu: Object.entries(poNalogu).map(([nalog, m]) => ({ nalog, metara: Math.round(m) })).sort((a, b) => b.metara - a.metara).slice(0, 15),
            };
        },
    },

    potrosnja_materijala: {
        cita: true,
        opis: "Koliko je POTROŠENO određenog materijala (vrsta / oznaka / debljina / širina) u periodu. RAČUNA ISTO KAO EKRAN „Analiza materijala“: iskorišćene rolne (cela rolna = pun knjiženi kg) + delimična potrošnja iz povrata (povrati_magacin: stara − nova metraža). Vraća ukupno m i kg, odvojeno iz iskorišćenih vs iz povrata, i razbijeno po nalogu i po mesecu. Koristi kad korisnik pita „koliko sam potrošio BOPP FXCB 25mic 500mm“ ili „koliko tog materijala je otišlo ovog meseca“.",
        ulaz: {
            vrsta: { type: "string", description: "Vrsta materijala, npr. BOPP" },
            oznaka: { type: "string", description: "Oznaka materijala, npr. FXCB" },
            debljina: { type: "number", description: "Debljina u \u00b5, npr. 25" },
            sirina_mm: { type: "number", description: "Opciono: tačna širina rolne u mm, npr. 500" },
            pod_vrsta: { type: "string", description: "Opciono: pod vrsta / kvalitet, npr. transparent" },
            dana: { type: "number", description: "Koliko dana unazad (podrazumevano 90). Ignoriše se ako su dati od/do." },
            od: { type: "string", description: "Datum OD (YYYY-MM-DD), opciono" },
            do: { type: "string", description: "Datum DO (YYYY-MM-DD), opciono" },
        },
        async izvrsi(a) {
            // ── period ──
            let odDate, doDate;
            if (T(a.od)) odDate = new Date(a.od + "T00:00:00");
            else { odDate = new Date(); odDate.setDate(odDate.getDate() - (N(a.dana) || 90)); }
            doDate = T(a.do) ? new Date(a.do + "T23:59:59") : new Date();
            const period = { od: odDate.toISOString().slice(0, 10), do: doDate.toISOString().slice(0, 10) };
            const opis_mat = [T(a.vrsta), T(a.pod_vrsta), T(a.oznaka), N(a.debljina) ? N(a.debljina) + "\u00b5" : "", N(a.sirina_mm) ? N(a.sirina_mm) + "mm" : ""].filter(Boolean).join(" \u00b7 ") || "svi materijali";
            const uPeriodu = (iso) => { if (!iso) return false; const d = new Date(iso); return !isNaN(d) && d >= odDate && d <= doDate; };

            // match materijala — radi i na magacin rolni i na redu iz povrati_magacin
            const rolnaOdg = (rol) => {
                if (!rol) return false;
                if (T(a.vrsta) && !UP(rol.vrsta).includes(UP(a.vrsta))) return false;
                if (T(a.pod_vrsta) && T(rol.pod_vrsta) && !UP(rol.pod_vrsta).includes(UP(a.pod_vrsta))) return false;
                if (T(a.oznaka) && !UP(rol.oznaka_materijala || rol.oznaka).includes(UP(a.oznaka))) return false;
                if (N(a.debljina) && Math.abs(N(rol.deb ?? rol.debljina) - N(a.debljina)) > 1) return false;
                if (N(a.sirina_mm) && Math.abs(N(rol.sirina) - N(a.sirina_mm)) > 2) return false;
                return true;
            };
            const kgPoM = (rol) => {
                const kg = N(rol.kg_neto ?? rol.kg_bruto ?? rol.kg), m = N(rol.metraza ?? rol.metraza_ost);
                if (kg && m) return kg / m;
                const deb = N(rol.deb ?? rol.debljina), sir = N(rol.sirina);
                if (deb && sir) { const g = GUSTINE[UP(rol.vrsta)] || 0.91; return (sir / 1000) * (deb * g) / 1000; }
                return 0;
            };

            const POTROSENA = ["iskorišćeno", "iskorisceno", "potrošena", "potrosena", "potroseno", "potrošeno", "used"];
            const jeIskoriscena = (st) => POTROSENA.includes(T(st).toLowerCase());

            const poNalogu = {}, poMesecu = {};
            const dodaj = (nalog, datum, m, kg) => {
                const nk = T(nalog) || "bez naloga";
                poNalogu[nk] = poNalogu[nk] || { nalog: nk, m: 0, kg: 0 };
                poNalogu[nk].m += m; poNalogu[nk].kg += kg;
                const mk = String(datum || "").slice(0, 7) || "—";
                poMesecu[mk] = poMesecu[mk] || { mesec: mk, m: 0, kg: 0 };
                poMesecu[mk].m += m; poMesecu[mk].kg += kg;
            };

            let isk_m = 0, isk_kg = 0, isk_rolni = 0, pov_m = 0, pov_kg = 0, pov_zapisa = 0;

            // 1) ISKORIŠĆENE rolne (cela rolna = pun kg) — kao ekran „Analiza materijala“
            try {
                const mag = await sve("magacin");
                mag.forEach((r) => {
                    if (!jeIskoriscena(r.status)) return;
                    if (!rolnaOdg(r)) return;
                    const datum = r.updated_at || r.datum_iskoriscenja || r.datum || r.created_at;
                    if (!uPeriodu(datum)) return;
                    const m = N(r.metraza ?? r.metraza_ost);
                    let kg = N(r.kg_neto) || N(r.kg_bruto) || N(r.kg);
                    if (!kg) kg = m * kgPoM(r);
                    isk_m += m; isk_kg += kg; isk_rolni++;
                    const ref = r.nalog_ponbr || r.dodeljeno_nalogu || r.za_nalog || (r.nalog_id != null ? String(r.nalog_id) : null);
                    dodaj(ref, datum, m, kg);
                });
            } catch (e) { /* ignore */ }

            // 2) DELIMIČNA potrošnja iz POVRATA (stara − nova metraža) — rolna se koristi više puta
            try {
                const pov = await sve("povrati_magacin");
                pov.forEach((p) => {
                    const m = N(p.potroseno_m);
                    if (!(m > 0)) return;
                    if (!rolnaOdg(p)) return;
                    const datum = p.created_at || p.datum || p.vreme;
                    if (!uPeriodu(datum)) return;
                    const kg = N(p.potroseno_kg);
                    pov_m += m; pov_kg += kg; pov_zapisa++;
                    dodaj(p.nalog_ref, datum, m, kg);
                });
            } catch (e) { /* tabela/kolone možda još ne postoje */ }

            const uk_m = isk_m + pov_m, uk_kg = isk_kg + pov_kg;
            if (!uk_m && !uk_kg) return { materijal: opis_mat, period, ukupno_potroseno_m: 0, napomena: "Nema potrošnje tog materijala u periodu (iskorišćene rolne + povrati). Proveri oznaku/debljinu ili produži period (parametar „dana“)." };

            return {
                materijal: opis_mat,
                period,
                ukupno_potroseno_m: Math.round(uk_m),
                ukupno_potroseno_kg: Math.round(uk_kg),
                iz_iskoriscenih_rolni: { rolni: isk_rolni, metara: Math.round(isk_m), kg: Math.round(isk_kg) },
                iz_povrata_delimicno: { zapisa: pov_zapisa, metara: Math.round(pov_m), kg: Math.round(pov_kg) },
                po_nalogu: Object.values(poNalogu).map((x) => ({ nalog: x.nalog, metara: Math.round(x.m), kg: Math.round(x.kg) })).sort((p, q) => q.metara - p.metara).slice(0, 20),
                po_mesecu: Object.values(poMesecu).map((x) => ({ mesec: x.mesec, metara: Math.round(x.m), kg: Math.round(x.kg) })).sort((p, q) => (p.mesec < q.mesec ? 1 : -1)),
                napomena: "Računato kao ekran „Analiza materijala“: iskorišćene rolne (pun knjiženi kg) + delimična potrošnja iz povrata (stara − nova metraža). Zbir svih povrata + finalni ostatak = cela rolna, bez duplog brojanja. Gde kg rolne nije knjižen, procenjen je iz gustina × debljina × širina. Ivični otpad po širini vidi na ekranu „Analiza materijala“.",
            };
        },
    },

    pretrazi_razgovore: {
        cita: true,
        opis: "Pretražuje RANIJE razgovore sa korisnikom (AI memorija). Koristi kad se korisnik poziva na nešto od ranije: „ono što smo pričali“, „kao prošli put“, „šta sam ti rekao za X“, ili kad ti treba podatak koji je korisnik već davao (cene, marže, pravila, odluke).",
        ulaz: {
            pojam: { type: "string", description: "Ključna reč ili tema, npr. SPANAC, marža, Plastchim, kesa za kafu" },
            koliko: { type: "number", description: "Koliko rezultata (podrazumevano 10)" },
        },
        async izvrsi({ pojam, koliko }) {
            const n = N(koliko) || 10;
            const q = T(pojam);
            try {
                let redovi = [];
                if (q) {
                    const { data } = await supabase.from("ai_interakcije").select("*")
                        .or(`pitanje.ilike.%${q}%,odgovor.ilike.%${q}%`)
                        .order("created_at", { ascending: false }).limit(n);
                    redovi = data || [];
                }
                if (!redovi.length) {
                    // rezerva: povuci skorije pa filtriraj lokalno (ako baza ne podržava .or)
                    const { data } = await supabase.from("ai_interakcije").select("*")
                        .order("created_at", { ascending: false }).limit(2000);
                    const svi = data || [];
                    redovi = q
                        ? svi.filter((r) => UP(r.pitanje + " " + r.odgovor).includes(UP(q))).slice(0, n)
                        : svi.slice(0, n);
                }
                if (!redovi.length) return { nadjeno: 0, napomena: "Nema ranijih razgovora na tu temu." };
                return {
                    nadjeno: redovi.length,
                    razgovori: redovi.map((r) => ({
                        datum: String(r.created_at || "").slice(0, 16).replace("T", " "),
                        pitanje: String(r.pitanje || "").slice(0, 400),
                        odgovor: String(r.odgovor || "").slice(0, 900),
                    })),
                };
            } catch (e) {
                return { greska: "Memorija nije dostupna: " + (e.message || String(e)) };
            }
        },
    },

    procitaj_ponude: {
        cita: true,
        opis: "Čita sačuvane PONUDE — broj, kupac, proizvod, količina, vrednost, status, i da li su iz njih nastali nalozi.",
        ulaz: {
            kupac: { type: "string", description: "Deo naziva kupca" },
            proizvod: { type: "string", description: "Deo naziva proizvoda" },
            status: { type: "string", description: "npr. Nova | prihvaceno | realizovana" },
            koliko: { type: "number", description: "Koliko najskorijih (podrazumevano 25)" },
        },
        async izvrsi(a) {
            const { data, error } = await supabase.from("ponude").select("*").order("created_at", { ascending: false }).limit(400);
            if (error) return { greska: "ponude: " + error.message };
            let red = data || [];
            if (T(a.kupac)) red = red.filter((r) => sadrziSveReci(r.kupac || "", a.kupac));
            if (T(a.proizvod)) red = red.filter((r) => sadrziSveReci((r.proizvod || r.naziv || ""), a.proizvod));
            if (T(a.status)) red = red.filter((r) => sadrziSveReci(r.status || "", a.status));

            // da li je iz ponude nastao nalog
            let veze = [];
            try {
                const { data: rn } = await supabase.from("radni_nalozi").select("broj_naloga, ponuda_id").limit(2000);
                veze = rn || [];
            } catch (e) { }

            return {
                nadjeno: red.length,
                ponude: red.slice(0, N(a.koliko) || 25).map((r) => {
                    const pod = (typeof r.podaci === "string" ? (() => { try { return JSON.parse(r.podaci); } catch (e) { return {}; } })() : r.podaci) || {};
                    const nal = veze.filter((x) => String(x.ponuda_id) === String(r.id)).map((x) => x.broj_naloga);
                    return {
                        id: r.id, broj: r.broj, datum: r.datum || r.created_at,
                        kupac: r.kupac, proizvod: r.proizvod || r.naziv, tip: r.tip || r.tip_proizvoda,
                        kolicina: N(r.kolicina ?? r.kol) || null,
                        jedinica: pod.jedinica || null,
                        cena_jedinicna: N(pod.cena_jedinicna) || null,
                        vrednost: N(r.cena_ukupno ?? pod.vrednost) || null,
                        status: r.status, napomena: r.napomena || r.nap || null,
                        uslovi_placanja: pod.uslovi || pod.uslovi_placanja || null,
                        kreirao: r.kreirao_ime || r.kreirao || pod.kreirao || null,
                        poslato_kupcu: r.poslato_kupcu || null,
                        stavke: parsirajStavke(r, pod),
                        nalozi_iz_ponude: nal,
                    };
                }),
            };
        },
    },

    procitaj_narudzbine: {
        cita: true,
        opis: "Čita karticu NARUDŽBINE (poručivanje materijala): šta je poručeno, koje NEDELJE (KW) stiže, šta još čeka, a šta je već stiglo (ko i kada). U NAPOMENI narudžbine obično piše ZA KOGA / ZA KOJU PORUDŽBINU / BROJ NALOGA IZ PIS-a / KUPAC / NAZIV PROIZVODA se čeka taj materijal — zato polje `trazi` pretražuje i napomenu. NEZAVISNO od stanja rolni — „stiglo“ ovde ne dodaje robu na stanje. Koristi za: „šta nam stiže ove nedelje“, „šta još čekamo“, „da li je stigao materijal za porudžbinu X / PIS Y / kupca Z“, „koje nedelje stiže materijal za taj nalog“, „šta kasni iz nabavke“.",
        ulaz: {
            materijal: { type: "string", description: "Deo naziva materijala ili dobavljača (vrsta/pod-vrsta/oznaka/proizvođač)" },
            trazi: { type: "string", description: "Za koga/šta se čeka: broj porudžbine, broj naloga iz PIS-a, kupac ili naziv proizvoda — pretražuje i napomenu narudžbine." },
            status: { type: "string", description: "ceka | stiglo — filtriraj po statusu (prazno = sve)" },
            koliko: { type: "number", description: "Koliko najskorijih (podrazumevano 40)" },
        },
        async izvrsi(a) {
            const { data, error } = await supabase.from("narudzbine").select("*").order("id", { ascending: false }).limit(400);
            if (error) {
                if (error.code === "42P01" || /does not exist|relation|schema cache/i.test(error.message || "")) return { nadjeno: 0, napomena: "Kartica Narudžbine još nije postavljena u bazi (pokreni narudzbine_setup.sql)." };
                return { greska: "narudzbine: " + error.message };
            }
            let red = data || [];
            // Ceo opis materijala — uključuje i debljinu i širinu, pa radi i „BOPP 20mic 500mm".
            const opisMat = (r) => [r.vrsta, r.pod_vrsta, r.oznaka, r.proizvodjac, (N(r.debljina) ? N(r.debljina) : r.debljina), r.sirina].filter((x) => x != null && x !== "").join(" ");
            // Skida jedinice uz broj (20mic→20, 500mm→500) da se poklopi sa bazom gde stoji goli broj.
            const bezJed = (s) => BEZKV(s).replace(/(\d)\s*(mic|µm|um|mm|mikrona?|mikron|kom|kg|gr?|g\/m2)\b/g, "$1").replace(/\b(mic|µm|um|mm|mikrona?|mikron)\b/g, " ");
            if (T(a.materijal)) red = red.filter((r) => sadrziSveReci(bezJed(opisMat(r)), bezJed(a.materijal)));
            // „trazi" gleda i napomenu (tu stoje porudžbina / PIS / kupac / proizvod) + ceo opis materijala.
            if (T(a.trazi)) red = red.filter((r) => sadrziSveReci(bezJed([opisMat(r), r.napomena].filter(Boolean).join(" ")), bezJed(a.trazi)));
            if (T(a.status)) { const s = BEZKV(a.status); if (s.includes("stig")) red = red.filter((r) => r.stiglo); else if (s.includes("cek") || s.includes("ček")) red = red.filter((r) => !r.stiglo); }
            const ukupnoCeka = (data || []).filter((r) => !r.stiglo).length;
            return {
                nadjeno: red.length, ukupno_ceka: ukupnoCeka,
                narudzbine: red.slice(0, N(a.koliko) || 40).map((r) => ({
                    materijal: [T(r.vrsta), T(r.oznaka), (N(r.debljina) ? N(r.debljina) + "µ" : T(r.debljina)), (T(r.sirina) ? T(r.sirina) + " mm" : "")].filter(Boolean).join(" · ") || "—",
                    pod_vrsta: r.pod_vrsta || null, proizvodjac: r.proizvodjac || null,
                    poruceno: r.poruceno || null,
                    stize_nedelja: r.stiglo ? null : (r.nedelja || null),
                    status_isporuke: r.stiglo
                        ? ("stiglo" + (r.stiglo_ts ? " (" + String(r.stiglo_ts).slice(0, 10) + ")" : ""))
                        : (T(r.nedelja) ? "stiže " + T(r.nedelja) : "čeka (nedelja nije uneta)"),
                    stiglo: !!r.stiglo, stiglo_datum: r.stiglo ? (r.stiglo_ts || null) : null, stiglo_oznacio: r.ko_stiglo || null,
                    za_koga_napomena: r.napomena || null, napomena: r.napomena || null, poruceno_uneo: r.kreirao || null,
                })),
            };
        },
    },

    procitaj_kalkulacije: {
        cita: true,
        opis: "Čita SAČUVANE kalkulacije (folija, kesa, špulna) — koja je marža i škart korišćen, koja je bila cena, za kog kupca i kada, i po BROJU/OZNACI UPITA. Koristi kad korisnik pita „koja je bila marža za X”, „šta smo računali za tog kupca” ili „daj mi kalkulaciju po upitu UP-2026-014”.",
        ulaz: {
            oznaka: { type: "string", description: "Broj/oznaka upita, npr. UP-2026-014 — kad korisnik traži kalkulaciju po toj oznaci" },
            naziv: { type: "string", description: "Deo naziva proizvoda" },
            kupac: { type: "string", description: "Deo naziva kupca" },
            tip: { type: "string", description: "folija | kesa | spulna — ako se traži samo jedna vrsta" },
            koliko: { type: "number", description: "Koliko najskorijih (podrazumevano 20)" },
        },
        async izvrsi(a) {
            const tabele = [
                { t: "kalkulacije_folije", tip: "folija" },
                { t: "kalkulacije_kese", tip: "kesa" },
                { t: "kalkulacije_spulne", tip: "spulna" },
            ].filter((x) => !T(a.tip) || x.tip === T(a.tip).toLowerCase());

            let sve = [];
            const greske = [];
            for (const { t, tip } of tabele) {
                try {
                    const { data, error } = await supabase.from(t).select("*").order("created_at", { ascending: false }).limit(300);
                    if (error) { greske.push(t + ": " + error.message); continue; }
                    (data || []).forEach((r) => sve.push({ ...r, _tip: tip }));
                } catch (e) { greske.push(t + ": " + (e.message || String(e))); }
            }
            if (!sve.length) return { nadjeno: 0, napomena: greske.length ? "Ne mogu da čitam: " + greske.join("; ") : "Nema sačuvanih kalkulacija." };

            if (T(a.oznaka)) sve = sve.filter((r) => BEZKV(r.oznaka_upita || r.broj_upita || "").includes(BEZKV(a.oznaka)));
            if (T(a.naziv)) sve = sve.filter((r) => sadrziSveReci(r.naziv || "", a.naziv));
            if (T(a.kupac)) sve = sve.filter((r) => sadrziSveReci(r.kupac || "", a.kupac));
            sve.sort((x, y) => String(y.created_at || "").localeCompare(String(x.created_at || "")));

            const lim = N(a.koliko) || 20;
            return {
                nadjeno: sve.length,
                kalkulacije: sve.slice(0, lim).map((r) => {
                    const rez = (typeof r.rezultati === "string" ? (() => { try { return JSON.parse(r.rezultati); } catch (e) { return {}; } })() : r.rezultati) || {};
                    return {
                        id: r.id, tip: r._tip, naziv: r.naziv, kupac: r.kupac,
                        oznaka_upita: r.oznaka_upita || r.broj_upita || null,
                        datum: r.created_at,
                        marza_pct: N(r.marza), skart_pct: N(r.skart),
                        sirina: N(r.sirina) || null, duzina: N(r.duzina) || null,
                        metraza: N(r.metraza) || null, kolicina: N(r.kolicina) || null,
                        osnovna_cena: N(rez.osnovna_cena) || N(rez.osnovna) || null,
                        konacna_cena: N(rez.konacna_cena) || N(rez.konacna) || null,
                        jedinica: rez.jedinica || (r._tip === "folija" ? "€ / 1000 m" : r._tip === "kesa" ? "€ / 1000 kom" : "€ po špulni"),
                        cena_po_kg: N(rez.cena_po_kg_sa_marzom) || null,
                        // ulazni podaci — dovoljni da se kalkulacija PONOVI sa drugom maržom
                        ulaz_za_ponavljanje: {
                            sirina: N(r.sirina), metraza: N(r.metraza), nalog: N(r.nalog) || 1,
                            duzina: N(r.duzina), klapna: N(r.klapna), falta: N(r.falta), kolicina: N(r.kolicina),
                            skart: N(r.skart), marza: N(r.marza),
                            materijali: r.materijali || [], lepak: r.lepak || [], lak: r.lak || {},
                            kasiranje: r.kasiranje || {}, stampaCena: N(r.stampa_cena), lakiranjeCena: N(r.lakiranje_cena),
                            transport: N(r.transport), pakovanje: N(r.pakovanje), dorada: N(r.dorada),
                            tezinaGM2: N(r.tezina_gm2), cenaM2: N(r.cena_kg) || N(r.cena_m2),
                        },
                    };
                }),
                napomena: (T(a.oznaka) && sve.length > 1)
                    ? ("⚠ Ima " + sve.length + " kalkulacija pod oznakom „" + T(a.oznaka) + "“ (različiti datumi). OBAVEZNO navedi korisniku SVE — svaku sa datumom i cenom (osnovna i sa maržom) — poređaj od najnovije i pitaj koju misli; NE biraj sam jednu. U polju ulaz_za_ponavljanje su ulazi za ponovni proračun.")
                    : "U polju ulaz_za_ponavljanje su svi ulazi — prosledi ih alatu kalkulacija_* sa novom maržom da uporediš cene.",
            };
        },
    },

    pregled_tabele: {
        cita: true,
        opis: "Čita ostale sačuvane podatke koje nemaju svoj alat: mašine, radnici (users), zastoji, kontrola kvaliteta, gotovi proizvodi, faze proizvodnje, kalkulacije (opšte), plan proizvodnje, aktivnosti naloga, POPIS (popisne sesije — očekivano/prebrojano/fali/višak), RADNE SESIJE (ko je kad radio na nalogu/mašini, minuti), DOKUMENTI PROIZVODA (KPDF/tehnički/slike/atesti), istorija lokacija rolni, traceability. Koristi kad korisnik pita nešto van magacina/naloga/kalkulacija.",
        ulaz: {
            tabela: { type: "string", description: "masine | radnici | zastoji | qc_kontrole | magacin_gotovi_proizvodi | faze_proizvodnje | kalkulacije | plan_proizvodnje | nalog_aktivnosti | popis | rad_sesije | dokumenti_proizvoda | istorija_lokacija_rolni | traceability | porucivanje_status" },
            trazi: { type: "string", description: "Opciono: reč koja se traži bilo gde u redu (broj naloga, QR, ime radnika, naziv proizvoda…)" },
            koliko: { type: "number", description: "Koliko redova (podrazumevano 30, najviše 100)" },
        },
        async izvrsi(a) {
            // Bela lista + zamene imena ako se tabela drugačije zove.
            const DOZVOLJENO = {
                masine: ["masine"], radnici: ["radnici", "users"],
                zastoji: ["zastoji", "nalog_zastoji"],
                qc_kontrole: ["qc_kontrole", "qc_zapisnici"],
                magacin_gotovi_proizvodi: ["magacin_gotovi_proizvodi"],
                faze_proizvodnje: ["faze_proizvodnje"],
                kalkulacije: ["kalkulacije"],
                plan_proizvodnje: ["plan_proizvodnje", "plan"],
                nalog_aktivnosti: ["nalog_aktivnosti"],
                mes_sesije: ["mes_sesije"],
                material_master: ["material_master", "materijali"],
                popis: ["popis_sesije"],
                rad_sesije: ["rad_sesije"],
                dokumenti_proizvoda: ["proizvod_dokumenti"],
                istorija_lokacija_rolni: ["istorija_lokacija_rolni"],
                traceability: ["traceability_log"],
                porucivanje_status: ["porucivanje_status"],
            };
            const kljuc = T(a.tabela).toLowerCase();
            const kandidati = DOZVOLJENO[kljuc];
            if (!kandidati) return { greska: "Tabela nije dozvoljena. Moguće: " + Object.keys(DOZVOLJENO).join(", ") };

            let red = [], koriscena = "", greske = [];
            for (const t of kandidati) {
                try {
                    const { data, error } = await supabase.from(t).select("*").limit(500);
                    if (error) { greske.push(t + ": " + error.message); continue; }
                    if (data) { red = data; koriscena = t; break; }
                } catch (e) { greske.push(t + ": " + (e.message || String(e))); }
            }
            if (!koriscena) return { greska: "Ne mogu da čitam: " + greske.join("; ") };

            if (T(a.trazi)) red = red.filter((r) => sadrziSveReci(JSON.stringify(r), a.trazi));
            const lim = Math.min(N(a.koliko) || 30, 100);
            // skrati velika polja da odgovor ne bude ogroman
            const skrati = (r) => {
                const o = {};
                Object.keys(r).forEach((k) => {
                    let v = r[k];
                    if (v && typeof v === "object") v = JSON.stringify(v).slice(0, 300);
                    else if (typeof v === "string" && v.length > 300) v = v.slice(0, 300) + "…";
                    if (v !== null && v !== "" && v !== undefined) o[k] = v;
                });
                return o;
            };
            return { tabela: koriscena, ukupno: red.length, redovi: red.slice(0, lim).map(skrati) };
        },
    },

    potrosni_materijal: {
        cita: true,
        opis: "POTROŠNI materijal (hilzne, kutije, palete, etikete, trake, lepak…): stanje, minimalna zaliha (alarm „naruči“ kad stanje ≤ min), cena po jedinici i dobavljač. Opciono daje i POTROŠNJU po nalogu (potrosni_stavke). Koristi za: „koliko hilzni/kutija imam“, „šta od potrošnog treba da naručim“, „ima li dovoljno etiketa“, „koliko je potrošnog otišlo na nalog MP-2026-0021“.",
        ulaz: {
            naziv: { type: "string", description: "Deo naziva ili kategorije (hilzna, kutija, paleta, etiketa, traka, lepak…)" },
            samo_alarm: { type: "boolean", description: "true = vrati samo artikle ispod minimalne zalihe (treba naručiti)" },
            nalog: { type: "string", description: "Opciono: broj naloga — vrati potrošnju potrošnog materijala za taj nalog." },
        },
        async izvrsi(a) {
            const { data, error } = await supabase.from("potrosni_materijal").select("*").neq("status", "obrisano").limit(1000);
            if (error) {
                if (error.code === "42P01" || /does not exist|relation|schema cache/i.test(error.message || "")) return { nadjeno: 0, napomena: "Potrošni materijal još nije postavljen u bazi (pokreni potrosni_materijal_setup.sql)." };
                return { greska: "potrosni_materijal: " + error.message };
            }
            let red = data || [];
            if (T(a.naziv)) red = red.filter((r) => sadrziSveReci([r.naziv, r.kategorija, r.dobavljac, r.dimenzija].filter(Boolean).join(" "), a.naziv));
            const ispodMin = (r) => N(r.min_zaliha) > 0 && N(r.stanje) <= N(r.min_zaliha);
            if (a.samo_alarm === true) red = red.filter(ispodMin);
            const artikli = red.slice(0, 60).map((r) => ({
                naziv: r.naziv, kategorija: r.kategorija || null,
                stanje: N(r.stanje), jedinica: r.jedinica || "kom",
                min_zaliha: N(r.min_zaliha) || null,
                treba_naruciti: ispodMin(r),
                cena: N(r.cena) || null, dobavljac: r.dobavljac || null,
                dimenzija: r.dimenzija || null,
                hilzna: (N(r.precnik) || N(r.debljina) || N(r.duzina)) ? { precnik_mm: N(r.precnik) || null, debljina_mm: N(r.debljina) || null, duzina_mm: N(r.duzina) || null } : null,
            }));
            const rezultat = {
                nadjeno: artikli.length,
                za_narucivanje: (data || []).filter(ispodMin).length,
                artikli,
            };
            // Potrošnja po nalogu (opciono)
            if (T(a.nalog)) {
                const { data: st, error: e2 } = await supabase.from("potrosni_stavke").select("*").eq("nalog_ref", T(a.nalog)).limit(500);
                if (!e2 && st) {
                    rezultat.potrosnja_naloga = {
                        nalog: T(a.nalog), stavki: st.length,
                        stavke: st.map((s) => ({ naziv: s.naziv, kolicina: N(s.kolicina), jedinica: s.jedinica || "kom", status: s.status || null, cena: N(s.cena) || null, korisnik: s.korisnik || null, kada: s.created_at ? String(s.created_at).slice(0, 10) : null })),
                    };
                }
            }
            return rezultat;
        },
    },

    cene_materijala: {
        cita: true,
        opis: "Cene materijala iz baze (€/kg). Koristi PRE kalkulacije da uzmeš stvarne cene umesto da pretpostavljaš.",
        ulaz: { vrsta: { type: "string", description: "Opciono: filtriraj po vrsti/oznaci" } },
        async izvrsi({ vrsta }) {
            let redovi = [];
            for (const tab of ["material_cene", "material_master", "materijali"]) {
                try {
                    const { data, error } = await supabase.from(tab).select("*").limit(400);
                    if (!error && data && data.length) { redovi = data.map((r) => ({ ...r, _tabela: tab })); break; }
                } catch (e) { }
            }
            if (!redovi.length) return { napomena: "Nema tabele sa cenama — pitaj korisnika za cenu €/kg." };
            const f = vrsta ? redovi.filter((r) => UP(JSON.stringify(r)).includes(UP(vrsta))) : redovi;
            return {
                izvor: redovi[0]._tabela, nadjeno: f.length,
                cene: f.slice(0, 30).map((r) => ({
                    naziv: r.naziv || r.vrsta || r.materijal || r.oznaka || "",
                    vrsta: r.vrsta || "", oznaka: r.oznaka || r.oznaka_materijala || "",
                    debljina: N(r.deb ?? r.debljina) || null,
                    gm2: N(r.gm2 ?? r.tezina ?? r.gramatura) || null,
                    cena_kg: N(r.cena_kg ?? r.cena ?? r.cenaKg) || null,
                })),
            };
        },
    },

    kalkulacija_folije: {
        cita: true,
        opis: "Računa kalkulaciju FOLIJE po formulama Maropack-a (Excel logika). Vraća i razrađen račun korak po korak. Ako ne znaš cenu materijala, prvo pozovi cene_materijala.",
        ulaz: {
            sirina: { type: "number", description: "Širina u mm" },
            metraza: { type: "number", description: "Metraža za obračun (podrazumevano 1000 m)" },
            materijali: {
                type: "array", description: "Slojevi",
                items: { type: "object", properties: { naziv: { type: "string" }, tezina: { type: "number", description: "g/m²" }, cena: { type: "number", description: "€/kg" }, stampa: { type: "boolean" }, lakira: { type: "boolean" } }, required: ["tezina", "cena"] },
            },
            skart: { type: "number", description: "Škart u %, tipično 10" },
            marza: { type: "number", description: "Marža u %, tipično 27" },
            stampaCena: { type: "number", description: "€/kg štampe" },
            transport: { type: "number", description: "€/kg transporta" },
            lepak: { type: "array", description: "Lepak: [{utrosak, prolazi, cena}]", items: { type: "object" } },
            kasiranje: { type: "object", description: "{ cena } — cena kaširanja" },
            nalog: { type: "number", description: "Koliko puta po toj metraži (za ceo nalog)" },
        },
        async izvrsi(a) { return kalkulacijaFolije(a); },
    },

    kalkulacija_kese: {
        cita: true,
        opis: "Računa kalkulaciju KESE po formulama Maropack-a. Vraća cenu na 1000 komada i po komadu, sa razrađenim računom.",
        ulaz: {
            sirina: { type: "number", description: "Širina kese u mm" },
            duzina: { type: "number", description: "Dužina kese u mm" },
            klapna: { type: "number", description: "Klapna u mm" },
            falta: { type: "number", description: "Falta u mm" },
            orijentacija: { type: "string", description: "Kako kesa leži na materijalu: 'sirina' (po širini, dužina ×2 — podrazumevano) ili 'duzina' (po dužini, širina ×2). Duplo platno: falta ×2, klapna ×1." },
            kolicina: { type: "number", description: "Broj komada" },
            materijali: { type: "array", description: "Slojevi [{tezina g/m², cena €/kg}]", items: { type: "object" } },
            skart: { type: "number" }, marza: { type: "number" },
            stampa: { type: "boolean" }, stampaCena: { type: "number", description: "€/kg" },
            transportCena: { type: "number", description: "€/kg" },
            ostaleOpcijeEur: { type: "number", description: "Zbir ostalih opcija u € na 1000 kom" },
        },
        async izvrsi(a) { return kalkulacijaKese(a); },
    },

    kalkulacija_tabaka: {
        cita: true,
        opis: "Računa kalkulaciju TABAKA (ravan list) po formulama Maropack-a. Ravan list = jednoslojno platno (BEZ duplo-platna, klapne i falte): površina = širina × dužina. Vraća cenu na 1000 komada i po komadu. Opcije (perforacija, rupe/zumbe, presavijanje) daj kao zbir u ostaleOpcijeEur (€/1000 kom).",
        ulaz: {
            sirina: { type: "number", description: "Širina lista u mm" },
            duzina: { type: "number", description: "Dužina lista u mm" },
            sirinaMaterijala: { type: "number", description: "Opciono: širina ulazne rolne u mm (za ban i ivični otpad)" },
            kolicina: { type: "number", description: "Broj komada (listova)" },
            materijali: { type: "array", description: "Slojevi [{tezina g/m², cena €/kg}]", items: { type: "object" } },
            skart: { type: "number" }, marza: { type: "number" },
            ostaleOpcijeEur: { type: "number", description: "Zbir dorada (perforacija, rupe/zumbe, presavijanje) u € na 1000 kom" },
            kasiranjeCena: { type: "number", description: "€/m² — za višeslojni (prolaza = slojevi − 1)" },
            transportCena: { type: "number", description: "€/kg" },
            setup_masina: { type: "number", description: "Podešavanje mašine, € na 1000 kom (ne ulazi u maržu)" },
        },
        async izvrsi(a) { return kalkulacijaTabaka(a); },
    },

    kalkulacija_polucreva: {
        cita: true,
        opis: "Računa kalkulaciju POLUCREVA (folija presavijena po dužini) po formulama Maropack-a. RAVNA folija (matična traka) = 2×širina polucreva (+falta). Računa se kao folija po ravnoj širini; vraća cenu po m i na 1000 m. Prosledi `sirina` = širina polucreva (gotova), opciono `falta`, i `kolicina` u metrima.",
        ulaz: {
            sirina: { type: "number", description: "Širina polucreva (gotova, presavijena) u mm" },
            falta: { type: "number", description: "Opciono: falta/dno u mm (dodaje se na ravnu širinu)" },
            kolicina: { type: "number", description: "Količina u metrima gotovog polucreva" },
            materijali: { type: "array", description: "Slojevi [{tezina g/m², cena €/kg, stampa, lakira}]", items: { type: "object" } },
            skart: { type: "number" }, marza: { type: "number" },
            stampaCena: { type: "number", description: "€/kg štampe ako ima" },
            kasiranjeCena: { type: "number", description: "€/m² — za višeslojni (prolaza = slojevi − 1)" },
            transport: { type: "number", description: "€/kg" },
            crevoCena: { type: "number", description: "Pravljenje creva (presavijanje) — €/1000 m" },
            perfCena: { type: "number", description: "Perforacija — €/1000 m (opciono)" },
            varCena: { type: "number", description: "Uzdužni var — €/1000 m (opciono)" },
        },
        async izvrsi(a) {
            const nalogX = N(a.kolicina) ? (N(a.kolicina) / 1000) : 1;
            return kalkulacijaPolucreva({ sirina: N(a.sirina), falta: N(a.falta), metraza: 1000, nalog: nalogX, materijali: a.materijali || [], skart: N(a.skart), marza: N(a.marza), stampaCena: N(a.stampaCena), kasiranjeCena: N(a.kasiranjeCena), transport: N(a.transport), crevoCena: N(a.crevoCena), perfCena: N(a.perfCena), varCena: N(a.varCena) });
        },
    },

    kalkulacija_spulne: {
        cita: true,
        opis: "Računa kalkulaciju ŠPULNE po formulama Maropack-a. Vraća cenu po špulni i na 1000 m.",
        ulaz: {
            sirina: { type: "number", description: "Širina trake u mm" },
            duzina: { type: "number", description: "Dužina u m" },
            tezinaGM2: { type: "number", description: "Gramaža g/m²" },
            cenaM2: { type: "number", description: "Cena materijala €/m²" },
            troskoviM2: { type: "number", description: "Troškovi obrade €/m²" },
            cenaKutije: { type: "number" }, cenaHilzne: { type: "number" },
            transport: { type: "number", description: "€ po špulni" },
            skart: { type: "number" }, marza: { type: "number" },
            kolicina: { type: "number", description: "Broj špulni" },
        },
        async izvrsi(a) { return kalkulacijaSpulne(a); },
    },

    kalkulacija_iz_mejla: {
        cita: true,
        opis: "IZ TEKSTA MEJLA/UPITA popunjava i računa kalkulaciju. TI (AI) prvo pročitaj mejl i izvuci polja (tip, dimenzije, slojevi materijala + debljine, količina, kupac, rok, dorade, oznaka upita), pa prosledi ovamo. Alat SAM prepozna tip (folija/kesa/tabak/polucrevo/špulna) ako nije zadat, popuni default škart/maржu i izračuna. Tabak = ravan list (sheet/Zuschnitt) — širina × dužina, bez klapne/falte. Polucrevo = folija presavijena po dužini — prosledi `sirina` (širina polucreva) i opciono `falta`, alat sam računa ravnu širinu 2×. Ako u mejlu NEMA cene materijala, PRE ovoga pozovi cene_materijala pa upiši cene u slojeve. Vraća 'prepoznato' + 'kalkulacija' + gotov 'ulaz_za_cuvanje' koji prosleđuješ alatu sacuvaj_kalkulaciju kad korisnik potvrdi.",
        ulaz: {
            tekst: { type: "string", description: "Ceo tekst mejla/upita — koristi se za auto-prepoznavanje tipa i kontrolu" },
            tip: { type: "string", description: "folija | kesa | tabak | polucrevo | spulna | auto (podrazumevano auto)" },
            sirinaMaterijala: { type: "number", description: "Tabak: širina ulazne rolne u mm (za ban i ivični otpad) — opciono" },
            naziv: { type: "string", description: "Naziv proizvoda ako se vidi iz mejla" },
            kupac: { type: "string" },
            oznaka: { type: "string", description: "Broj/oznaka upita ako postoji (npr. UP-2026-014)" },
            rok: { type: "string", description: "Rok isporuke ako je naveden" },
            sirina: { type: "number", description: "mm (kesa/folija/špulna traka · POLUCREVO: širina polucreva · TABAK: širina lista)" },
            duzina: { type: "number", description: "Kesa: dužina mm · Špulna: dužina m · Tabak: dužina lista mm" },
            klapna: { type: "number", description: "Kesa: klapna mm" },
            falta: { type: "number", description: "Kesa: falta mm · Polucrevo: falta/dno mm (dodaje se na ravnu širinu)" },
            metraza: { type: "number", description: "Folija: metraža za obračun (default 1000)" },
            tezinaGM2: { type: "number", description: "Špulna: gramaža g/m²" },
            cenaM2: { type: "number", description: "Špulna: cena materijala €/m²" },
            kolicina: { type: "number", description: "Kesa: kom · Špulna: broj špulni · Folija: broj naloga" },
            materijali: { type: "array", description: "Slojevi [{naziv/vrsta, debljina, tezina (g/m²), cena (€/kg), stampa, lakira}]", items: { type: "object" } },
            skart: { type: "number", description: "Ako nije u mejlu, uzima se default po tipu" },
            marza: { type: "number", description: "Ako nije u mejlu, uzima se default po tipu" },
            stampaCena: { type: "number", description: "€/kg štampe ako se pominje" },
            kasiranjeCena: { type: "number", description: "Folija/polucrevo: kaширanje €/m² (za višeslojni)" },
            transport: { type: "number", description: "Transport (€/kg folija/kesa/polucrevo, € po špulni)" },
            ostaleOpcijeEur: { type: "number", description: "Kesa/tabak: zbir dorada u € na 1000 kom" },
            crevoCena: { type: "number", description: "Polucrevo: pravljenje creva (presavijanje) €/1000 m" },
            perfCena: { type: "number", description: "Polucrevo: perforacija €/1000 m (opciono)" },
            varCena: { type: "number", description: "Polucrevo: uzdužni var €/1000 m (opciono)" },
            opcije: { type: "array", description: "Kesa: dorade po imenu (npr. eurozumba, var na dnu, štampa)", items: { type: "string" } },
        },
        async izvrsi(a) {
            const tekst = T(a.tekst);
            // 1) Auto-prepoznavanje tipa iz teksta ako nije zadat
            let tip = T(a.tip).toLowerCase();
            if (!tip || tip === "auto") {
                const s = UP(tekst);
                // Srpski + engleski + NEMAČKI ključne reči
                if (/(POLUCREV|POLU ?CREV|PRESAVIJEN.? ?(FOLIJ|CREV)|HALF ?TUBE|SEMI ?TUBE|HALBSCHLAUCH)/.test(s)) tip = "polucrevo";
                else if (/(\bCREVO\b|\bCREVA\b|SCHLAUCH)/.test(s)) tip = "polucrevo";   // „crevo" širine X → vodi kao polucrevo
                else if (/(TABAK|TABACI|RAVAN ?LIST|RAVNI ?LIST|SHEET|ZUSCHNITT|FLACHBOGEN|BOGEN|PRECUT|PRE-?CUT|SECI NA LIST|KROJENO)/.test(s)) tip = "tabak";
                else if (/(KESA|KESE|KESIC|DOYPACK|DOJPAK|VREC|VREĆ|STOJE|STAND ?UP|ZIP|FLOW ?PACK|BEUTEL|TÜTE|TUTE|STANDBODEN|STANDBEUTEL|FLACHBEUTEL|SEITENFALT|DRUCKVERSCHLUSS)/.test(s)) tip = "kesa";
                else if (/(SPULN|ŠPULN|TRAKA|TRAKE|SPOOL|SILIKON|ETIKET|ROLNIC|KLEBEBAND|SILIKONPAPIER|TRENNPAPIER|ETIKETT|SPULE|SCHMALROLLE|SCHNEIDEBAND)/.test(s)) tip = "spulna";
                else tip = "folija";  // Folie / Deckelfolie / Verbundfolie / Kaschierung → default
            }
            if (tip === "špulna") tip = "spulna";
            // 2) Default škart/marža po tipu ako nisu u mejlu
            const skart = a.skart != null ? N(a.skart) : (tip === "kesa" ? 10 : tip === "spulna" ? 2 : tip === "tabak" ? 10 : tip === "polucrevo" ? 5 : 10);
            const marza = a.marza != null ? N(a.marza) : (tip === "kesa" ? 30 : tip === "spulna" ? 40 : tip === "tabak" ? 30 : tip === "polucrevo" ? 30 : 27);
            const materijali = Array.isArray(a.materijali) ? a.materijali : [];
            const napomene = [];
            if (a.skart == null) napomene.push(`Škart nije naveden u mejlu → default ${skart}%.`);
            if (a.marza == null) napomene.push(`Marža nije navedena u mejlu → default ${marza}%.`);
            const bezCene = materijali.filter((m) => !(N(m.cena) > 0));
            if (bezCene.length) napomene.push(`${bezCene.length} sloj(a) bez cene €/kg — pozovi cene_materijala i dopuni, ili se ostavlja da se ručno unese u kalkulaciji.`);
            if (!N(a.sirina)) napomene.push("Nedostaje širina — proveri mejl ili pitaj korisnika.");

            // 3) Sastavi ulaz i izračunaj pravim jezgrom
            let ulaz, rez;
            if (tip === "kesa") {
                if (!N(a.duzina)) napomene.push("Kesa bez dužine — proveri mejl.");
                ulaz = { sirina: N(a.sirina), duzina: N(a.duzina), klapna: N(a.klapna), falta: N(a.falta), orijentacija: a.orijentacija || "sirina", kolicina: N(a.kolicina) || 1000, materijali, skart, marza, stampaCena: N(a.stampaCena), transportCena: N(a.transport), ostaleOpcijeEur: N(a.ostaleOpcijeEur) };
                rez = kalkulacijaKese(ulaz);
            } else if (tip === "tabak") {
                if (!N(a.duzina)) napomene.push("Tabak (ravan list) bez dužine — proveri mejl.");
                ulaz = { sirina: N(a.sirina), duzina: N(a.duzina), sirinaMaterijala: N(a.sirinaMaterijala), kolicina: N(a.kolicina) || 1000, materijali, skart, marza, ostaleOpcijeEur: N(a.ostaleOpcijeEur), transportCena: N(a.transport) };
                rez = kalkulacijaTabaka(ulaz);
            } else if (tip === "polucrevo") {
                // Polucrevo: PRAVA kalkulacija polucreva (ravna folija = 2×širina + falta; cena po m).
                const sirPC = N(a.sirina), faltaPC = N(a.falta) || 0;
                if (!sirPC) napomene.push("Polucrevo bez širine — proveri mejl.");
                else napomene.push(`Polucrevo: ravna folija = 2×${sirPC}${faltaPC ? "+" + faltaPC + " (falta)" : ""} = ${2 * sirPC + faltaPC} mm; presavijanje ne menja dužinu, cena po m.`);
                if (!(N(a.crevoCena) > 0)) napomene.push("Cena pravljenja creva (presavijanje) nije zadata — nije uračunata; dodaj crevoCena (€/1000 m) ako treba.");
                const nalogX = N(a.kolicina) ? (N(a.kolicina) / 1000) : 1;   // količina u metrima → x1000m
                ulaz = { sirina: sirPC, falta: faltaPC, metraza: 1000, nalog: nalogX, materijali, skart, marza, stampaCena: N(a.stampaCena), lakiranjeCena: N(a.lakiranjeCena), kasiranjeCena: N(a.kasiranjeCena), transport: N(a.transport), crevoCena: N(a.crevoCena), perfCena: N(a.perfCena), varCena: N(a.varCena) };
                rez = kalkulacijaPolucreva(ulaz);
            } else if (tip === "spulna") {
                ulaz = { sirina: N(a.sirina), duzina: N(a.duzina), tezinaGM2: N(a.tezinaGM2), cenaM2: N(a.cenaM2), skart, marza, kolicina: N(a.kolicina) || 1, transport: N(a.transport) };
                rez = kalkulacijaSpulne(ulaz);
            } else {
                ulaz = { sirina: N(a.sirina), metraza: N(a.metraza) || 1000, materijali, skart, marza, stampaCena: N(a.stampaCena), transport: N(a.transport), nalog: N(a.kolicina) || 1 };
                rez = kalkulacijaFolije(ulaz);
            }

            return {
                prepoznato: {
                    tip,
                    kupac: T(a.kupac) || null,
                    naziv: T(a.naziv) || null,
                    oznaka_upita: T(a.oznaka) || null,
                    rok: T(a.rok) || null,
                    dimenzije: tip === "kesa"
                        ? { sirina: N(a.sirina), duzina: N(a.duzina), klapna: N(a.klapna), falta: N(a.falta) }
                        : tip === "tabak"
                            ? { sirina_lista: N(a.sirina), duzina_lista: N(a.duzina), sirina_materijala: N(a.sirinaMaterijala) || null }
                            : tip === "polucrevo"
                                ? { sirina_polucreva: N(a.sirina), ravna_folija_mm: N(a.sirina) > 0 ? (2 * N(a.sirina) + (N(a.falta) || 0)) : null, falta: N(a.falta) || null, kolicina_m: N(a.kolicina) || null }
                                : tip === "spulna"
                                    ? { sirina_trake: N(a.sirina), duzina_m: N(a.duzina), gm2: N(a.tezinaGM2) }
                                    : { sirina: N(a.sirina), metraza: N(a.metraza) || 1000 },
                    kolicina: N(a.kolicina) || null,
                    materijali: materijali.map((m) => ({ naziv: T(m.naziv || m.vrsta), debljina: N(m.debljina) || null, gm2: N(m.tezina) || null, cena_kg: N(m.cena) || null })),
                    dorade: Array.isArray(a.opcije) ? a.opcije : [],
                },
                kalkulacija: rez,
                ulaz_za_cuvanje: ulaz,
                napomene,
                sledeci_korak: "Prikaži korisniku 'prepoznato' + konačnu cenu. Ako potvrdi, pozovi sacuvaj_kalkulaciju sa { tip, naziv, kupac, oznaka, ulaz: ulaz_za_cuvanje }.",
            };
        },
    },

    sifarnik_materijala: {
        cita: true,
        opis: "OBAVEZNO PRE UNOSA ROLNI: pokazuje kako Maropack VEĆ imenuje materijale u magacinu (postojeće kombinacije vrsta / pod vrsta / oznaka / debljina, i koji dobavljač ih šalje). Koristi da nove rolne dobiju ISTO ime kao postojeće, a ne novo.",
        ulaz: {
            vrsta: { type: "string", description: "Opciono: suzi na vrstu, npr. BOPP" },
            oznaka: { type: "string", description: "Opciono: traži po oznaci, npr. FXC" },
        },
        async izvrsi(a) {
            const rolne = await sve("magacin");
            const g = {};
            rolne.forEach((r) => {
                if (UP(r.tip) === "SPOJ") return;                    // spoj rolne nisu ulazni materijal
                const v = T(r.vrsta); if (!v) return;
                const k = [v, T(r.pod_vrsta), T(r.oznaka_materijala), N(r.deb ?? r.debljina)].join("|");
                if (!g[k]) g[k] = {
                    vrsta: v, pod_vrsta: T(r.pod_vrsta), oznaka: T(r.oznaka_materijala),
                    debljina: N(r.deb ?? r.debljina), rolni: 0, sirine: new Set(), dobavljaci: new Set(),
                };
                g[k].rolni++;
                if (N(r.sirina)) g[k].sirine.add(N(r.sirina));
                const d = T(r.dobavljac) || T(r.proizvodjac); if (d) g[k].dobavljaci.add(d);
            });
            let lista = Object.values(g).map((x) => ({
                vrsta: x.vrsta, pod_vrsta: x.pod_vrsta, oznaka: x.oznaka, debljina: x.debljina,
                rolni_na_stanju: x.rolni,
                sirine_mm: Array.from(x.sirine).sort((p, q) => p - q).slice(0, 8),
                dobavljaci: Array.from(x.dobavljaci).slice(0, 4),
            }));
            if (T(a.vrsta)) lista = lista.filter((x) => UP(x.vrsta).includes(UP(a.vrsta)));
            if (T(a.oznaka)) lista = lista.filter((x) => UP(x.oznaka).includes(UP(a.oznaka)));
            lista.sort((p, q) => q.rolni_na_stanju - p.rolni_na_stanju);
            return {
                napomena: "Ovo su imena koja Maropack VEĆ koristi. Nove rolne uklopi u njih — ne izmišljaj nova imena.",
                razlicitih: lista.length,
                materijali: lista.slice(0, 60),
            };
        },
    },

    procitaj_pravila: {
        cita: true,
        opis: "Čita naučena pravila (marže, gustine, konvencije, dogovori sa kupcima). Sistem ih ionako šalje na početku, ali pozovi ako ti treba puna lista ili tražiš po oblasti.",
        ulaz: { oblast: { type: "string", description: "Opciono: kalkulacije | magacin | kupci | proizvodnja" } },
        async izvrsi({ oblast }) {
            try {
                let q = supabase.from("ai_pravila").select("*").eq("aktivno", true).order("oblast");
                const { data, error } = await q;
                if (error) return { napomena: "Tabela ai_pravila ne postoji — pusti ai_pravila.sql." };
                let redovi = data || [];
                if (T(oblast)) redovi = redovi.filter((r) => UP(r.oblast).includes(UP(oblast)));
                return { broj: redovi.length, pravila: redovi.map((r) => ({ id: r.id, oblast: r.oblast, pravilo: r.pravilo })) };
            } catch (e) { return { napomena: "Pravila nisu dostupna." }; }
        },
    },

    napravi_dokument: {
        cita: true,
        opis: "Pravi dokument koji korisnik može da preuzme kao Excel (CSV) ili odštampa u PDF: ponuda, specifikacija, izveštaj, spisak rolni, kalkulacija. Ne menja bazu — samo priprema dokument.",
        ulaz: {
            naslov: { type: "string", description: "Naslov dokumenta, npr. „Ponuda 2026-014 — La Linea”" },
            podnaslov: { type: "string", description: "Kupac, datum, broj naloga…" },
            zaglavlja: { type: "array", items: { type: "string" }, description: "Nazivi kolona" },
            redovi: { type: "array", description: "Redovi tabele — svaki red je niz vrednosti", items: { type: "array", items: { type: "string" } } },
            zakljucak: { type: "string", description: "Tekst ispod tabele: ukupno, uslovi, napomene" },
        },
        async izvrsi(a) {
            const zag = Array.isArray(a.zaglavlja) ? a.zaglavlja.map(T) : [];
            const red = Array.isArray(a.redovi) ? a.redovi.map((r) => (Array.isArray(r) ? r.map(T) : [T(r)])) : [];
            if (!zag.length || !red.length) return { greska: "Dokument mora imati zaglavlja i bar jedan red." };
            return {
                dokument: {
                    naslov: T(a.naslov) || "Dokument",
                    podnaslov: T(a.podnaslov),
                    zaglavlja: zag,
                    redovi: red,
                    zakljucak: T(a.zakljucak),
                    napravljen: new Date().toISOString(),
                },
                napomena: "Dokument je spreman — korisniku su ispod poruke dugmad „Preuzmi Excel” i „Štampaj / PDF”.",
            };
        },
    },

    // ── UPIS (traži potvrdu) ─────────────────────────────────────────────────
    kreiraj_nalog_iz_templejta: {
        cita: false,
        opis: "Pravi radni nalog + operativne naloge iz sačuvanog templejta, isto kao program (brojevi MP-GODINA-XXXX). PODRAZUMEVANO BEZ PONUDE — ponuda se pravi samo ako korisnik izričito traži (sa_ponudom=true). MENJA BAZU — traži potvrdu.",
        ulaz: {
            proizvod_id: { type: "string", description: "ID proizvoda" },
            kolicina: { type: "number", description: "Količina" },
            jedinica: { type: "string", description: "m | kg | kom — u čemu je količina zadata (podrazumevano m)" },
            kupac: { type: "string", description: "Naziv kupca" },
            sa_ponudom: { type: "boolean", description: "PODRAZUMEVANO false — nalozi se prave direktno, BEZ ponude. Postavi true SAMO ako je korisnik izričito tražio i ponudu." },
        },
        opisPlana: (a, ctx) => `Napravi nalog za „${ctx?.naziv || a.proizvod_id}" — ${a.kolicina} ${a.jedinica || "m"}` +
            `${a.kupac ? ", kupac " + a.kupac : ""}${a.sa_ponudom ? " (+ ponuda)" : " (bez ponude)"}`,
        async izvrsi(a) {
            const { data: prod } = await supabase.from("proizvodi").select("*").eq("id", a.proizvod_id).maybeSingle();
            if (!prod) return { ok: false, poruka: "Proizvod nije nađen." };
            const t = templejtIz(prod);

            // Ako je količina data u KILOGRAMIMA, pretvori je u metre (nalozi idu u metrima).
            const jed = (T(a.jedinica) || (t.tip === "folija" ? "m" : t.tip === "spulna" ? "m2" : "kom")).toLowerCase();
            let kolicina = N(a.kolicina), racun = "";
            // Kilograme pretvaramo u metre SAMO za foliju. Špulna ima svoju jedinicu unosa
            // (m² / kom / kg / m) i sama računa, a kesa ide u komadima.
            if (t.tip === "folija" && jed === "kg" && kolicina > 0) {
                const gm2Uk = t.slojevi.reduce((z, l) => z + gm2Sloja(l), 0);
                const sir = N(t.idealna_sirina);
                if (!gm2Uk || !sir) {
                    return { ok: false, poruka: "Ne mogu da pretvorim kg u metre — templejtu fali " + (!sir ? "idealna širina" : "debljina sloja") + ". Zadaj količinu u metrima." };
                }
                const m = (kolicina * 1000000) / (sir * gm2Uk);
                racun = `${N(a.kolicina)} kg → ${Math.round(m).toLocaleString("sr-RS")} m (širina ${sir} mm, ${Math.round(gm2Uk * 10) / 10} g/m²)`;
                kolicina = Math.round(m);
            }

            // ── PUT A: direktno u naloge (podrazumevano — bez ponude) ────────────
            if (!a.sa_ponudom) {
                const broj = await sledeciBrojNaloga();
                const tplZaNalog = templejtSaKolicinom(t.sirovo, t.tip, kolicina, jed);
                // KO JE KLIKNUO: ulogovani korisnik koji je preko „Pitaj AI" napravio nalog.
                // Čita se iz Supabase sesije (self-contained, bez izmene AIPomoc-a).
                let kreatorAI = "AI agent";
                try {
                    const { data: ures } = await supabase.auth.getUser();
                    const u = ures && ures.user;
                    const metaIme = (u && (u.user_metadata?.ime || u.user_metadata?.full_name || u.user_metadata?.name)) || "";
                    const ime = metaIme || (u && u.email ? imeKorisnika(u.email) : "");
                    if (ime) kreatorAI = ime + " (AI)";   // npr. „Nikola (AI)" — lista prikazuje 👤 i mapira ime
                } catch (e) { }
                const zajednicko = {
                    broj_naloga: broj, tip_proizvoda: t.tip,
                    kupac: T(a.kupac) || "", naziv: t.naziv, proizvod: t.naziv,
                };
                const { data: master, error: mErr } = await supabase.from("radni_nalozi").insert([{
                    ...zajednicko,
                    status: "ceka_magacin",
                    kreirao_ime: kreatorAI,
                    datum: new Date().toLocaleDateString("sr-RS"),
                    parametri: {
                        sifra: t.sirovo?.sifra || "",
                        pis_broj: T(t.sirovo?.pisBroj) || "",
                        template: tplZaNalog,
                        porucena_kolicina: kolicina,
                        kolicina_za_rad: kolicina,
                        idealna_sirina: t.idealna_sirina || "",
                        jedinica_unosa: t.tip === "folija" ? "m" : t.tip === "spulna" ? "m2" : "kom",
                        datum: new Date().toLocaleDateString("sr-RS"),
                        izvor: "AI agent" + (racun ? " · " + racun : ""),
                    },
                    rezultati: {},
                }]).select("id").single();
                if (mErr) return { ok: false, poruka: "radni_nalozi: " + mErr.message };

                const lista = operacijeZaTemplejt(t.sirovo, t.tip);
                const ops = lista.map((op, i) => ({
                    ...zajednicko,
                    broj_naloga: broj + "-" + op.toUpperCase(),
                    glavni_nalog_id: master.id,
                    tip_naloga: op,
                    status: op === "materijal" ? "ceka_magacin" : "ceka",
                    redosled: i + 1,
                    parametri: { sifra: t.sirovo?.sifra || "", pis_broj: T(t.sirovo?.pisBroj) || "", template: tplZaNalog },
                }));
                const { error: oErr } = await supabase.from("operativni_nalozi").insert(ops);
                if (oErr) return { ok: false, poruka: "operativni_nalozi: " + oErr.message };

                return {
                    ok: true,
                    poruka: `Nalog ${broj} napravljen za „${t.naziv}" (${racun || kolicina.toLocaleString("sr-RS") + " " + (t.tip === "folija" ? "m" : jed)}) — ` +
                        `${ops.length} operacija: ${lista.join(", ")}. Bez ponude.`,
                    broj, glavni_nalog_id: master.id, operacije: lista,
                    ponistivo: { tabela: "radni_nalozi", ids: [master.id] },
                };
            }

            // ── PUT B: preko ponude (samo kad korisnik izričito traži) ────────────
            const payload = {
                broj: "PON-AI-" + Date.now(), datum: new Date().toLocaleDateString("sr-RS"),
                kupac: a.kupac || "AI nalog", naziv: t.naziv, proizvod: t.naziv, tip: t.tip,
                kol: kolicina || null, kolicina: kolicina || null,
                struktura: t.slojevi, mats: t.slojevi, status: "prihvaceno",
                nap: "Kreirano preko AI agenta" + (racun ? " · " + racun : ""),
                template_id: prod.template_id || prod.id || null,
                res: { template: templejtSaKolicinom(t.sirovo, t.tip, kolicina, jed), operacije: [], kupac: a.kupac || "", kolicina, zadato: { kolicina: N(a.kolicina), jedinica: jed } },
            };
            const { data: pon, error: oe } = await supabase.from("ponude").insert([payload]).select().single();
            if (oe || !pon) return { ok: false, poruka: "Ponuda nije kreirana: " + (oe?.message || "nepoznato") };
            const { error: re } = await supabase.rpc("kreiraj_naloge_iz_ponude", { p_ponuda_id: pon.id });
            if (re) return { ok: false, poruka: "Ponuda napravljena, ali nalozi nisu: " + re.message };
            // Nađi kreirani glavni nalog
            let broj = "", masterId = null;
            try {
                const { data: mr } = await supabase.from("radni_nalozi").select("id, broj_naloga").eq("ponuda_id", pon.id).order("created_at", { ascending: false }).limit(1);
                if (mr && mr[0]) { broj = mr[0].broj_naloga; masterId = mr[0].id; }
            } catch (e) { }

            // VAŽNO: RPC ne mora da prekopira templejt u same operacije. Bez toga bi
            // odštampan nalog pokazivao "0 slojeva" i prazne parametre. Zato ga upisujemo mi.
            let dopunjeno = 0;
            const upozorenja = [];
            if (masterId) {
                try {
                    const { data: ops } = await supabase.from("operativni_nalozi").select("id, parametri, tip_naloga").eq("glavni_nalog_id", masterId);
                    for (const op of (ops || [])) {
                        let par = op.parametri;
                        if (typeof par === "string") { try { par = JSON.parse(par); } catch (e) { par = {}; } }
                        par = par || {};
                        const imaSlojeve = par?.template?.folija?.layers?.length || par?.template?.[t.tip]?.layers?.length;
                        if (imaSlojeve) continue;
                        const noviPar = {
                            ...par,
                            sifra: t.sirovo?.sifra || null,
                            pis_broj: T(t.sirovo?.pisBroj) || "",
                            template: templejtSaKolicinom(t.sirovo, t.tip, kolicina, jed),
                            kupac: a.kupac || "",
                            kolicina: kolicina || null,
                        };
                        const { error: ue } = await supabase.from("operativni_nalozi")
                            .update({ parametri: noviPar, tip_proizvoda: t.tip }).eq("id", op.id);
                        if (ue) upozorenja.push("operacija " + op.id + ": " + ue.message); else dopunjeno++;
                    }
                } catch (e) { upozorenja.push("dopuna templejta: " + (e.message || String(e))); }
            }

            return {
                ok: true,
                poruka: `Nalog napravljen za „${t.naziv}"${broj ? " · " + broj : ""} (${racun || kolicina + " m"})` +
                    (dopunjeno ? `, templejt upisan u ${dopunjeno} operacija.` : ".") +
                    (upozorenja.length ? " Upozorenja: " + upozorenja.join("; ") : ""),
                broj, glavni_nalog_id: masterId, operacija_dopunjeno: dopunjeno,
            };
        },
    },

    rezervisi_rolne: {
        cita: false,
        opis: "Rezerviše rolne za nalog (magacioner ih sprema). MENJA BAZU — traži potvrdu.",
        ulaz: {
            br_rolne: { type: "array", items: { type: "string" }, description: "Brojevi rolni" },
            broj_naloga: { type: "string", description: "Za koji nalog" },
        },
        opisPlana: (a) => `Rezerviši ${(a.br_rolne || []).length} rolni za nalog ${a.broj_naloga}`,
        async izvrsi(a) {
            const brojevi = a.br_rolne || [];
            let ok = 0; const greske = [];
            for (const br of brojevi) {
                const { data: rows } = await supabase.from("magacin").select("*").eq("br_rolne", br).limit(1);
                const r = rows && rows[0];
                if (!r) { greske.push(br + ": nije nađena"); continue; }
                const prethodno = T(r.dodeljeno_nalogu);
                const dod = prethodno && prethodno.indexOf(a.broj_naloga) === -1 ? prethodno + ", " + a.broj_naloga : (prethodno || a.broj_naloga);
                const { error } = await supabase.from("magacin").update({ dodeljeno_nalogu: dod }).eq("id", r.id);
                if (error) greske.push(br + ": " + error.message); else ok++;
            }
            return { ok: greske.length === 0, poruka: `Rezervisano ${ok}/${brojevi.length} rolni.${greske.length ? " Greške: " + greske.join("; ") : ""}` };
        },
    },

    kreiraj_formatiranje: {
        cita: false,
        opis: "Pravi nalog za formatiranje (sečenje matičnih na traženu širinu) na osnovu predloga. MENJA BAZU — traži potvrdu.",
        ulaz: {
            vrsta: { type: "string" }, oznaka: { type: "string" }, debljina: { type: "number" },
            sirina_mm: { type: "number", description: "Širina trake u mm" },
            duzina_m: { type: "number", description: "Dužina u metrima" },
            rolni_kom: { type: "number", description: "Koliko rolni" },
        },
        opisPlana: (a) => `Napravi formatiranje: ${a.rolni_kom} rolni × ${a.sirina_mm} mm × ${a.duzina_m} m (${a.vrsta || ""} ${a.oznaka || ""})`,
        async izvrsi(a) {
            const magacin = await sve("magacin");
            const potrebe = [{
                id: "AI-1", materijal: { vrsta: a.vrsta, oznaka: a.oznaka, debljina: N(a.debljina) },
                sirina_mm: N(a.sirina_mm), duzina_m: N(a.duzina_m), rolni_kom: N(a.rolni_kom) || 1,
                odrediste: "stanje", napomena: "AI agent",
            }];
            const r = predloziFormatiranje(potrebe, magacin, { kerf_mm: 0, zaokruziNavise: true, bocniOstatakNaStanje: true });
            if (!r.nalozi.length) return { ok: false, poruka: "Nema matičnih rolni koje pokrivaju traženo. " + (r.fali || []).map((f) => f.razlog).join("; ") };

            const { data: post } = await supabase.from("operativni_nalozi").select("broj_naloga").ilike("broj_naloga", "%FORMATIRANJE%").limit(500);
            const g = new Date().getFullYear();
            const redni = 1 + (post || []).length;
            const sabroj = dodeliBrojeveNaloga(r.nalozi, { godina: g, postojeciBrojevi: (post || []).map((x) => x.broj_naloga), preventivniRedni: redni });
            const broj = T((sabroj.nalozi[0] || {}).broj).replace(/-\d+$/, "");

            const matice = r.nalozi.map((n) => {
                const m = magacin.find((x) => x.id === n.maticna_id) || {};
                return {
                    br_rolne: n.br_rolne, sirina_mm: n.sirina_mm, utrosak_m: n.utrosak_m,
                    materijal: [m.vrsta, m.pod_vrsta, m.oznaka_materijala].filter(Boolean).join(" · "),
                    proizvodjac: m.proizvodjac || m.dobavljac || "", lot_baza: m.lot || m.br_rolne || "LOT",
                    plan_reza: n.plan_reza,
                };
            });
            const { data: upisanF, error } = await supabase.from("operativni_nalozi").insert([{
                broj_naloga: broj, tip_naloga: "formatiranje", tip_proizvoda: matice[0]?.materijal || null,
                parametri: JSON.stringify({ formatiranje: { objedinjeno: true, broj, preventivno: true, matice } }),
                uradjeno: 0, skart: 0,
            }]).select("id");
            if (error) return { ok: false, poruka: "Upis nije uspeo: " + error.message };
            return {
                ok: true, poruka: `Formatiranje ${broj} kreirano (${matice.length} matičnih).`, broj,
                ponistivo: upisanF && upisanF[0] ? { tabela: "operativni_nalozi", ids: [upisanF[0].id] } : null,
            };
        },
    },

    pripremi_rolne_za_unos: {
        cita: true,
        opis: "Iz pročitane pakcing liste pravi pregledan spisak rolni + CSV tekst za proveru PRE upisa. Ne menja bazu. Uvek pozovi ovo pre ubaci_rolne_na_stanje.",
        ulaz: {
            rolne: {
                type: "array", description: "Redovi iz pakcing liste",
                items: {
                    type: "object",
                    properties: {
                        vrsta: { type: "string" }, pod_vrsta: { type: "string" }, oznaka: { type: "string" },
                        debljina: { type: "number", description: "µ ili g/m² za papir" },
                        sirina: { type: "number", description: "mm" },
                        metraza: { type: "number", description: "m" },
                        kg: { type: "number" }, lot: { type: "string" },
                        dobavljac: { type: "string" }, cena_kg: { type: "number" },
                        lokacija: { type: "string" }, napomena: { type: "string" },
                    },
                },
            },
        },
        async izvrsi({ rolne }) {
            const lista = Array.isArray(rolne) ? rolne : [];
            if (!lista.length) return { greska: "Nema redova." };
            const problemi = [];

            // Uporedi sa postojećim imenima u magacinu — da isti materijal ne uđe pod novim imenom.
            let postojeci = [];
            try {
                postojeci = (await sve("magacin")).filter((r) => UP(r.tip) !== "SPOJ" && T(r.vrsta));
            } catch (e) { }
            const poznat = (r) => postojeci.some((m) =>
                UP(m.vrsta) === UP(r.vrsta) &&
                (!T(r.oznaka) || !T(m.oznaka_materijala) || UP(m.oznaka_materijala) === UP(r.oznaka)) &&
                (!N(r.debljina) || !N(m.deb ?? m.debljina) || Math.abs(N(m.deb ?? m.debljina) - N(r.debljina)) <= 1)
            );
            const red = lista.map((r, i) => {
                const p = [];
                if (!T(r.vrsta)) p.push("nema vrstu");
                if (!N(r.sirina)) p.push("nema širinu");
                if (!N(r.metraza) && !N(r.kg)) p.push("nema ni metre ni kg");
                if (T(r.vrsta) && !poznat(r)) p.push(`materijal "${T(r.vrsta)} ${T(r.oznaka)} ${N(r.debljina)}µ" NE postoji u magacinu pod tim imenom — proveri da nije isti kao neki postojeći`);
                if (p.length) problemi.push(`Red ${i + 1}: ${p.join(", ")}`);
                return {
                    r_br: i + 1, vrsta: T(r.vrsta), pod_vrsta: T(r.pod_vrsta), oznaka: T(r.oznaka),
                    debljina: N(r.debljina), sirina_mm: N(r.sirina), metraza_m: N(r.metraza),
                    kg: N(r.kg), lot: T(r.lot), dobavljac: T(r.dobavljac),
                    cena_kg: N(r.cena_kg) || null, lokacija: T(r.lokacija),
                };
            });
            const zagl = "vrsta;pod_vrsta;oznaka;debljina;sirina_mm;metraza_m;kg;lot;dobavljac;cena_kg;lokacija";
            const csv = [zagl].concat(red.map((x) =>
                [x.vrsta, x.pod_vrsta, x.oznaka, x.debljina, x.sirina_mm, x.metraza_m, x.kg, x.lot, x.dobavljac, x.cena_kg ?? "", x.lokacija].join(";")
            )).join("\n");
            return {
                broj_rolni: red.length,
                ukupno_m: Math.round(red.reduce((a, x) => a + x.metraza_m, 0)),
                ukupno_kg: Math.round(red.reduce((a, x) => a + x.kg, 0)),
                problemi: problemi.length ? problemi : ["nema"],
                rolne: red,
                csv,
            };
        },
    },

    ubaci_rolne_na_stanje: {
        cita: false,
        opis: "Upisuje rolne iz pakcing liste u magacin (status Na stanju, sa QR brojem). MENJA BAZU — traži potvrdu.",
        ulaz: {
            rolne: { type: "array", description: "Isti spisak kao u pripremi_rolne_za_unos", items: { type: "object" } },
            dobavljac: { type: "string", description: "Dobavljač za sve rolne (ako nije po redu)" },
            napomena: { type: "string", description: "Zajednička napomena, npr. broj otpremnice" },
        },
        opisPlana: (a) => {
            const n = (a.rolne || []).length;
            const m = (a.rolne || []).reduce((s, r) => s + (Number(r.metraza) || 0), 0);
            return `Ubaci ${n} rolni na stanje${a.dobavljac ? " (dobavljač " + a.dobavljac + ")" : ""} — ukupno ${Math.round(m)} m`;
        },
        async izvrsi(a) {
            const lista = Array.isArray(a.rolne) ? a.rolne : [];
            if (!lista.length) return { ok: false, poruka: "Nema rolni za upis." };
            const god = new Date().getFullYear();
            const danas = new Date().toISOString().slice(0, 10);

            // jedinstven broj rolne — isti format kao u magacinu (ROLNA-GODINA-XXXXXXXXX)
            const { data: post } = await supabase.from("magacin").select("br_rolne").ilike("br_rolne", "ROLNA-" + god + "-%").limit(5000);
            const zauzeti = new Set((post || []).map((x) => T(x.br_rolne)));
            const noviBroj = () => {
                for (let i = 0; i < 20; i++) {
                    const br = "ROLNA-" + god + "-" + String(Math.floor(100000000 + Math.random() * 899999999));
                    if (!zauzeti.has(br)) { zauzeti.add(br); return br; }
                }
                return "ROLNA-" + god + "-" + Date.now();
            };

            const redovi = lista.map((r) => {
                const m = N(r.metraza), kg = N(r.kg), cena = N(r.cena_kg);
                const br = noviBroj();
                return {
                    br_rolne: br, qr_code: br,
                    tip: T(r.vrsta), vrsta: T(r.vrsta), pod_vrsta: T(r.pod_vrsta) || null,
                    oznaka_materijala: T(r.oznaka) || null, deb: N(r.debljina) || null,
                    sirina: N(r.sirina) || null, metraza: m || null, metraza_ost: m || null,
                    kg_bruto: kg || null, kg_neto: kg || null, lot: T(r.lot) || null,
                    dobavljac: T(r.dobavljac) || T(a.dobavljac) || null,
                    cena_kg: cena || null, vrednost: cena && kg ? Math.round(cena * kg * 100) / 100 : null,
                    datum: danas, datum_prijema: danas,
                    status: "Na stanju", lokacija: T(r.lokacija) || null,
                    napomena: [T(r.napomena), T(a.napomena)].filter(Boolean).join(" — ") || null,
                };
            });

            const { data: upisane, error } = await supabase.from("magacin").insert(redovi).select("id, br_rolne, metraza");
            if (error) return { ok: false, poruka: "Upis nije uspeo: " + error.message };

            // trag u istoriji (nije kritično ako padne)
            try {
                await supabase.from("magacin_istorija").insert((upisane || []).map((x) => ({
                    rolna_id: x.id, br_rolne: x.br_rolne, akcija: "ULAZ U MAGACIN",
                    tip_promene: "ulaz", metraza_pre: 0, metraza_posle: N(x.metraza), promena_m: N(x.metraza),
                    napomena: "Uneto preko AI agenta iz pakcing liste" + (a.napomena ? " — " + a.napomena : ""),
                    created_at: new Date().toISOString(),
                })));
            } catch (e) { }

            return {
                ok: true,
                poruka: `Ubačeno ${(upisane || []).length} rolni na stanje.`,
                brojevi: (upisane || []).map((x) => x.br_rolne),
                ponistivo: { tabela: "magacin", ids: (upisane || []).map((x) => x.id) },
            };
        },
    },

    sacuvaj_kalkulaciju: {
        cita: false,
        opis: "Čuva kalkulaciju u bazu (kalkulacije_folije / kalkulacije_kese / kalkulacije_spulne). Tabak i POLUCREVO se čuvaju u kalkulacije_kese sa tip='tabak' / tip='polucrevo'. MENJA BAZU — traži potvrdu. Prosledi ISTE ulazne podatke koje si koristio za računanje (za polucrevo: isti `ulaz` koji je vratio kalkulacija_iz_mejla, gde je sirina već ravna širina 2×).",
        ulaz: {
            tip: { type: "string", description: "folija | kesa | tabak | polucrevo | spulna" },
            naziv: { type: "string", description: "Naziv proizvoda" },
            kupac: { type: "string", description: "Kupac" },
            oznaka: { type: "string", description: "Opciono: broj/oznaka upita (npr. UP-2026-014) — da se kalkulacija kasnije nađe po toj oznaci" },
            napomena: { type: "string", description: "Napomena koju je korisnik dao za ovu kalkulaciju (pitaj ga u koji deo ide; ovde ide opšta napomena kalkulacije)." },
            ulaz: { type: "object", description: "Isti ulazni podaci kao za alat kalkulacija_* (širina, materijali, marža, količina/nalog, lepak/lak, kaширanje, štampa, dorade…). PRENESI SVE podatke iz razgovora, ne samo deo." },
        },
        opisPlana: (a) => `Sačuvaj kalkulaciju (${a.tip || "?"}) „${a.naziv || "bez naziva"}"${a.kupac ? " — kupac " + a.kupac : ""}`,
        async izvrsi(a) {
            const tip = T(a.tip).toLowerCase();
            const naziv = T(a.naziv), kupac = T(a.kupac);
            if (!naziv || !kupac) return { ok: false, poruka: "Fale naziv i kupac — bez njih se kalkulacija ne čuva." };
            const u = a.ulaz || {};
            // MATERIJALI — otporno na naziv ključa (razni izvori: materijali/slojevi/struktura…).
            const _mat = (Array.isArray(u.materijali) && u.materijali.length) ? u.materijali
                : (Array.isArray(u.slojevi) && u.slojevi.length) ? u.slojevi
                    : (Array.isArray(u.struktura) && u.struktura.length) ? u.struktura
                        : (Array.isArray(u.materijali_struktura) && u.materijali_struktura.length) ? u.materijali_struktura
                            : (Array.isArray(u.materijali) ? u.materijali : []);

            // Preračunaj ovde, da u bazu ide tačan rezultat (ne prepričan).
            let rez, tabela, red;
            if (tip === "kesa") {
                rez = kalkulacijaKese(u); tabela = "kalkulacije_kese";
                red = {
                    naziv, kupac, kolicina: N(u.kolicina) || 1000, skart: N(u.skart), marza: N(u.marza),
                    sirina: N(u.sirina), duzina: N(u.duzina), klapna: N(u.klapna), falta: N(u.falta),
                    materijali: _mat, rezultati: rez,
                };
            } else if (tip === "tabak" || tip === "tabaci") {
                rez = kalkulacijaTabaka(u); tabela = "kalkulacije_kese"; // tabak se čuva u kalkulacije_kese sa tip='tabak'
                red = {
                    tip: "tabak",
                    naziv, kupac, kolicina: N(u.kolicina) || 1000, skart: N(u.skart), marza: N(u.marza),
                    sirina: N(u.sirina), duzina: N(u.duzina), sirina_materijala: N(u.sirinaMaterijala),
                    materijali: _mat, rezultati: rez,
                };
            } else if (tip === "polucrevo") {
                // Polucrevo se čuva u kalkulacije_kese sa tip='polucrevo'; PRAVA kalkulacija polucreva (u.sirina = širina polucreva).
                rez = kalkulacijaPolucreva(u); tabela = "kalkulacije_kese";
                red = {
                    tip: "polucrevo",
                    naziv, kupac,
                    kolicina: N(u.nalog) ? Math.round(N(u.nalog) * 1000) : (N(u.metraza) || 1000),
                    skart: N(u.skart), marza: N(u.marza),
                    sirina: N(u.sirina),                                      // širina polucreva (gotova)
                    sirina_materijala: N(u.sirina) > 0 ? (2 * N(u.sirina) + (N(u.falta) || 0)) : null,  // ravna folija (2×širina+falta)
                    materijali: _mat, materijali_struktura: _mat,
                    rezultati: rez,
                };
            } else if (tip === "spulna" || tip === "špulna") {
                rez = kalkulacijaSpulne(u); tabela = "kalkulacije_spulne";
                red = {
                    naziv, kupac, materijal: T(u.materijal), sirina: N(u.sirina), duzina: N(u.duzina),
                    debljina: N(u.tezinaGM2), tezina_gm2: N(u.tezinaGM2), cena_kg: N(u.cenaM2),
                    marza: N(u.marza), kolicina: N(u.kolicina) || 1, rezultati: rez,
                };
            } else {
                rez = kalkulacijaFolije(u); tabela = "kalkulacije_folije";
                red = {
                    naziv, kupac, sirina: N(u.sirina), metraza: N(u.metraza) || 1000,
                    nalog: N(u.nalog) || 1, skart: N(u.skart), marza: N(u.marza),
                    materijali: _mat, materijali_struktura: _mat,
                    lepak: u.lepak || [], lak: u.lak || {},
                    kasiranje: u.kasiranje || {}, stampa_cena: N(u.stampaCena), lakiranje_cena: N(u.lakiranjeCena),
                    transport: N(u.transport), pakovanje: N(u.pakovanje), dorada: N(u.dorada),
                    rezultati: rez, izvor: "AI agent",
                };
            }
            // BROJ/OZNAKA UPITA — otporno: ako AI ne prosledi `oznaka` kao gornji parametar,
            // povuci je iz samog ulaza (razni nazivi koje vrati kalkulacija_iz_mejla / unos korisnika).
            const _oz = T(a.oznaka) || T(u.oznaka) || T(u.oznaka_upita) || T(u.broj_upita)
                || T(u.brojUpita) || T(u.upit) || T(u.ponuda_broj) || T(u.broj_ponude);
            if (_oz) red.oznaka_upita = _oz;
            // NAPOMENA — upiši je u kalkulaciju ako ju je korisnik dao (razni nazivi).
            const _nap = T(a.napomena) || T(u.napomena) || T(u.napomene) || T(u.komentar);
            if (_nap) red.napomena = _nap;

            // ── Uskladi `rezultati` sa onim što Lista kalkulacija čita (camelCase + ukupan nalog) ──
            // Core vraća snake_case (konacna_cena, za_ceo_nalog.vrednost…), a lista traži
            // konacnaCena / ukupnoNalog / cenaPoKgSaMarza. Bez ovoga bi AI kalkulacija pokazala 0.
            {
                const _zc = rez.za_ceo_nalog || {};
                const _kol = (tip === "folija" || tip === "polucrevo") ? (N(u.nalog) || 1) : (N(u.kolicina) || (tip === "kesa" ? 1000 : 1));
                const _ukupnoNalog = N(_zc.vrednost) || N(_zc.konacna) || 0;
                const _ukupnoOsnovno = N(_zc.osnovna) || (N(rez.konacna_cena) > 0 ? N(rez.osnovna_cena) * (_ukupnoNalog / N(rez.konacna_cena)) : 0);
                const _kgPer = N(rez.kg_na_1000_kom);
                const _cenaKgM = N(rez.cena_po_kg_sa_marzom) || (_kgPer > 0 ? N(rez.konacna_cena) / _kgPer : 0);
                const _cenaKgO = N(rez.cena_po_kg) || (_kgPer > 0 ? N(rez.osnovna_cena) / _kgPer : 0);
                red.rezultati = {
                    ...rez,
                    konacnaCena: N(rez.konacna_cena),
                    osnovnaCena: N(rez.osnovna_cena),
                    ukupnoNalog: _ukupnoNalog,
                    ukupnoOsnovno: _ukupnoOsnovno,
                    cenaPoKgSaMarza: _cenaKgM,
                    cenaPoKgOsnovna: _cenaKgO,
                    kolicina: _kol,
                };
            }

            const { data: upisana, error, izbacene } = await insertOtporno(tabela, red, "id");
            if (error) return { ok: false, poruka: "Upis u " + tabela + " nije uspeo: " + error.message };
            return {
                ponistivo: upisana ? { tabela, ids: [upisana.id] } : null,
                ok: true,
                poruka: `Kalkulacija „${naziv}" (${tip}) sačuvana u ${tabela}. Konačna cena: ${rez.konacna_cena} ${rez.jedinica}.` + (izbacene.length ? ` (preskočene nepoznate kolone: ${izbacene.join(", ")})` : ""),
                konacna_cena: rez.konacna_cena, jedinica: rez.jedinica,
            };
        },
    },

    zapamti_pravilo: {
        cita: false,
        opis: "Trajno pamti pravilo koje će važiti u SVIM budućim razgovorima (npr. marža za kupca, gustina materijala, konvencija). MENJA BAZU — traži potvrdu. Predloži ovo kad korisnik kaže nešto što očigledno treba da važi ubuduće.",
        ulaz: {
            oblast: { type: "string", description: "kalkulacije | magacin | kupci | proizvodnja | ostalo" },
            pravilo: { type: "string", description: "Jasno i kratko napisano pravilo, tako da se razume i bez konteksta razgovora" },
        },
        opisPlana: (a) => `Zapamti trajno pravilo (${a.oblast || "ostalo"}): „${a.pravilo}"`,
        async izvrsi(a) {
            const pravilo = T(a.pravilo);
            if (!pravilo) return { ok: false, poruka: "Pravilo je prazno." };
            const { error } = await supabase.from("ai_pravila").insert([{
                oblast: T(a.oblast) || "ostalo", pravilo, izvor: "razgovor", aktivno: true,
            }]);
            if (error) return { ok: false, poruka: "Nije zapamćeno: " + error.message };
            return { ok: true, poruka: "Zapamćeno trajno: " + pravilo };
        },
    },

    obrisi_pravilo: {
        cita: false,
        opis: "Gasi (deaktivira) naučeno pravilo koje više ne važi. MENJA BAZU — traži potvrdu.",
        ulaz: { id: { type: "number", description: "ID pravila iz procitaj_pravila" } },
        opisPlana: (a) => `Obriši naučeno pravilo #${a.id}`,
        async izvrsi(a) {
            const { error } = await supabase.from("ai_pravila").update({ aktivno: false, updated_at: new Date().toISOString() }).eq("id", a.id);
            if (error) return { ok: false, poruka: "Nije obrisano: " + error.message };
            return { ok: true, poruka: "Pravilo #" + a.id + " više ne važi." };
        },
    },

    sacuvaj_templejt: {
        cita: false,
        opis: "Čuva nov templejt proizvoda u bazu proizvoda (isto kao dugme „Sačuvaj template” u Template Engine-u). Tipovi: folija, kesa, spulna, TABAK (dimenzije_tabaka), POLUCREVO (dimenzije_polucreva). MENJA BAZU — traži potvrdu.",
        ulaz: {
            naziv: { type: "string", description: "Naziv proizvoda" },
            tip: { type: "string", description: "folija | kesa | tabak | polucrevo | spulna" },
            kupac: { type: "string" },
            idealna_sirina: { type: "number", description: "Idealna širina materijala u mm (za tabak/polucrevo = širina matične rolne)" },
            dimenzije_tabaka: { type: "object", description: "Za TABAK: sirina (širina lista mm), duzina (dužina lista mm), sirinaMaterijala (širina matične rolne mm), kolicina (kom), skart, pakovanje" },
            dimenzije_polucreva: { type: "object", description: "Za POLUCREVO: sirina (širina polucreva mm), sirinaMaterijala (matična mm), imaVar (bool — uzdužni var), imaFalta (bool), falta (mm), kolicina (m), jedinicaUnosa ('m'|'kg'), skart, rezanje {suprotnaIvica:'otvor'|'var'}" },
            slojevi: {
                type: "array", description: "Slojevi materijala",
                items: { type: "object", properties: { vrsta: { type: "string" }, pod_vrsta: { type: "string" }, oznaka: { type: "string" }, debljina: { type: "number" } }, required: ["vrsta"] },
            },
            stampa: {
                type: "object", description: "Parametri štampe: masina, strana, brojBoja, boje (niz {naziv,tip}), obimValjka, precnikHilzne, smerOdmotavanja, stamparija, klise",
            },
            kasiranje: { type: "object", description: "Kaширanje: tipLepka, odnosLepka, nanosLepka, brojKasiranja, materijalABC" },
            lakiranje: { type: "object", description: "Lakiranje: tip, masina, strana, nanos, pokrivenost, susenje, napomena" },
            perforacija: { type: "object", description: "Perforacija/KPDF: tip, razmak, sirina, pozicija, smer, brojRupa" },
            rezanje: { type: "object", description: "Rezanje (folija): sirinaMaterijala, sirinaTrake, brojTraka, dorada, smerGP, sirineTraka, nacinPakovanja (npr. 'Kartonska kutija, 6 rolni/kutija, folirano na paleti')" },
            dimenzije_kese: {
                type: "object",
                description: "Za kesu. Dimenzije: sirina, duzina, klapna, falta, ban, takt, tolerancija, grafika, kolicina, skart. " +
                    "tipKese — TAČNO jedan ključ: flach (Flachbeutel/ravna) | klappen (Klappenbeutel/sa klapnom) | " +
                    "bodenfalten (Bodenfaltenbeutel/falta na dnu) | bodennaht (Bodennahtbeutel/var na dnu) | " +
                    "header (Headerbeutel/sa hederom-vešalicom) | banderole | rolle (na rolni) | brief (Briefhülle/koverta) | " +
                    "doppel (Doppeltasche/dupla) | easy (Easy-Opening) | flaschen (Flaschenbeutel/za flaše) | " +
                    "heiss (Heißgenadelte/vruće iglana) | kreuz (Kreuzboden/ukršteno dno) | mehr (Mehrkammer/više komora) | " +
                    "zweifarbig (dvobojna) | zweikammer (dvokomorna) | " +
                    "doypack (stojeća kesa — stojeće dno, falta = dubina dna) | " +
                    "seitenfalten (bočna falta — falta = dubina bočne falte) | " +
                    "vakuum (vakuum kesa — zaptivena sa 4 strane). " +
                    "options — objekat true/false po TAČNIM šiframa: duplofan, poz_duplofan, ukosena_klapna, perf_otkinuti, " +
                    "otvor_dno, falta_dno, var_dno, tolerancija_kol, stampa, povrsina, pozicija, motiv, eurozumba, utor, " +
                    "perf_igle, okrugla_zumba, velicina_pozicija, poprecna_perf, poprecni_var, hrana, anleger, pakovati. " +
                    "NE koristi druge šifre. Primer: { tipKese: \"header\", sirina: 180, duzina: 260, klapna: 25, options: { eurozumba: true, poprecna_perf: true } } " +
                    "Dodaj i orijentacija: 'sirina' (kesa po širini, dužina ×2 — podrazumevano) ili 'duzina' (po dužini, širina ×2). Duplo platno: falta ×2, klapna ×1.",
            }, dimenzije_spulne: { type: "object", description: "Za špulnu: W, T, D, Da, Di, G, C, sirinaMaterijala, maxMetara, sirinaHilzne, sideA, sideB, rolniPoPaleti, jedinicaUnosa, smer, kolicina, skart" },
            pis_broj: { type: "string", description: "Broj naloga iz PIS-a — prikazuje se u zaglavlju SVAKOG naloga (folija/kesa/špulna)." },
            napomena: { type: "string", description: "Globalna napomena (ide na SVE naloge)." },
            napomene: { type: "object", description: "Napomene PO OPERACIJI — svaka ide na nalog baš te operacije (crveno). Ključevi po tipu: folija → materijal, stampa, lakiranje, kasiranje, rezanje; kesa → materijal, stampa, kasiranje, kesa; spulna → materijal, formatiranje, spulna. Primer: { materijal: 'Samo iz LOT-a 2026-08', rezanje: 'Oštar nož' }" },
        },
        opisPlana: (a) => {
            const d = [];
            if (a.idealna_sirina) d.push(a.idealna_sirina + " mm");
            d.push((a.slojevi || []).length + " sloj/a");
            if (a.stampa && a.stampa.brojBoja) d.push(a.stampa.brojBoja + " boja");
            if (a.dimenzije_kese && a.dimenzije_kese.sirina) d.push(a.dimenzije_kese.sirina + "×" + (a.dimenzije_kese.duzina || "?") + " mm");
            if (a.perforacija) d.push("perforacija");
            return `Sačuvaj NOV templejt „${a.naziv}" (${a.tip || "folija"} · ${d.join(" · ")})`;
        },
        async izvrsi(a) {
            const naziv = T(a.naziv);
            if (!naziv) return { ok: false, poruka: "Templejt mora imati naziv." };
            const tip = (T(a.tip) || "folija").toLowerCase();
            // Template Engine čita i "oznaka" i "oznaka_materijala" — upisujemo oba,
            // plus gramažu, da se templejt ispravno otvori i računa kad ga korisnik otvori.
            const slojevi = (Array.isArray(a.slojevi) ? a.slojevi : []).map((l) => {
                const deb = N(l.debljina);
                const oz = T(l.oznaka || l.oznaka_materijala);
                const g = N(l.gm2) || (deb ? gm2Sloja({ vrsta: l.vrsta, debljina: deb }) : 0);
                return {
                    vrsta: T(l.vrsta), pod_vrsta: T(l.pod_vrsta),
                    oznaka: oz, oznaka_materijala: oz,
                    debljina: deb, deb: deb,
                    gm2: Math.round(g * 100) / 100,
                    koef: GUSTINE[UP(l.vrsta)] || 0.91,
                };
            }).filter((l) => l.vrsta);
            if (!slojevi.length) return { ok: false, poruka: "Templejt mora imati bar jedan sloj." };

            // Složi templejt istim oblikom koji Template Engine koristi.
            const grana = { layers: slojevi };
            if (a.stampa && typeof a.stampa === "object") grana.stampa = a.stampa;
            if (a.kasiranje && typeof a.kasiranje === "object") grana.kasiranje = a.kasiranje;
            if (a.lakiranje && typeof a.lakiranje === "object") grana.lakiranje = a.lakiranje;
            // Rezanje/perforacija/KPDF idu POD granu (Template Engine i nalog čitaju folija.rezanje,
            // folija.perforacija, folija.kpdf) — ne na top-level, inače se ne pročitaju na nalogu.
            if (tip === "folija") {
                if (a.rezanje && typeof a.rezanje === "object") grana.rezanje = a.rezanje;
                if (a.perforacija && typeof a.perforacija === "object") { grana.perforacija = a.perforacija; grana.kpdf = { enabled: true, ...a.perforacija }; }
            }
            if (tip === "kesa" && a.dimenzije_kese && typeof a.dimenzije_kese === "object") Object.assign(grana, a.dimenzije_kese);
            if (tip === "spulna" && a.dimenzije_spulne && typeof a.dimenzije_spulne === "object") Object.assign(grana, a.dimenzije_spulne);
            if (tip === "tabak" && a.dimenzije_tabaka && typeof a.dimenzije_tabaka === "object") Object.assign(grana, a.dimenzije_tabaka);
            if (tip === "polucrevo" && a.dimenzije_polucreva && typeof a.dimenzije_polucreva === "object") {
                Object.assign(grana, a.dimenzije_polucreva);
                if (a.rezanje && typeof a.rezanje === "object") grana.rezanje = { ...(grana.rezanje || {}), ...a.rezanje };
                if (a.perforacija && typeof a.perforacija === "object") grana.perforacija = a.perforacija;
            }

            // Napomene PO OPERACIJI — upisuju se u ista polja grane koja čita nalog (inline, kao folija).
            const nop = (a.napomene && typeof a.napomene === "object") ? a.napomene : {};
            const nap = (k) => T(nop[k]) || "";
            function setSt(v) { grana.stampa = { ...(grana.stampa || {}), napomena: v }; }
            if (tip === "folija") {
                if (nap("materijal")) grana.materijalNapomena = nap("materijal");
                if (nap("stampa")) setSt(nap("stampa"));
                if (nap("lakiranje")) grana.lakiranje = { ...(grana.lakiranje || {}), napomena: nap("lakiranje") };
                if (nap("kasiranje")) grana.kasiranje = { ...(grana.kasiranje || {}), napomena: nap("kasiranje") };
                if (nap("rezanje")) grana.rezanje = { ...(grana.rezanje || {}), napomena: nap("rezanje") };
            } else if (tip === "kesa") {
                if (nap("materijal")) grana.materijalNapomena = nap("materijal");
                if (nap("stampa")) setSt(nap("stampa"));
                if (nap("kasiranje")) grana.kasiranje = { ...(grana.kasiranje || {}), napomena: nap("kasiranje") };
                if (nap("kesa")) grana.izradaNapomena = nap("kesa");
            } else if (tip === "spulna") {
                if (nap("materijal")) grana.materijalNapomena = nap("materijal");
                if (nap("formatiranje")) grana.formatiranje = { ...(grana.formatiranje || {}), napomena: nap("formatiranje") };
                if (nap("spulna")) grana.napomena = nap("spulna");
            }

            // Tabak/polucrevo: idealna širina = širina matične rolne (iz dimenzija) kad nije eksplicitno data.
            const idealnaSir = N(a.idealna_sirina) || ((tip === "tabak" || tip === "polucrevo") ? N(grana.sirinaMaterijala) : 0) || null;
            const data = {
                sifra: null, naziv, kupac: T(a.kupac) || "", type: tip, tip,
                product_master_id: "PROD-AI-" + Date.now(),
                idealnaSirinaMaterijala: idealnaSir,
                pisBroj: T(a.pis_broj) || "",
                [tip]: grana,
                napomena: T(a.napomena) || "Kreirano preko AI agenta",
            };
            // Zadrži i top-level (kompatibilnost sa starijim čitačima), ali izvor istine je grana.
            if (a.perforacija && typeof a.perforacija === "object") { data.perforacija = a.perforacija; data.kpdf = { enabled: true, ...a.perforacija }; }
            if (a.rezanje && typeof a.rezanje === "object") data.rezanje = a.rezanje;
            const tplId = "TPL-" + Date.now();
            const { data: upisan, error, izbacene } = await insertOtporno("proizvodi", {
                tip, naziv, kupac: T(a.kupac) || null, status: "Aktivan",
                sir: idealnaSir,
                mats: slojevi, materijali_struktura: slojevi,
                res: { template: data, operacije: [] },
                template_id: tplId, template_version: "V1",
                sku: null, product_master_id: data.product_master_id,
                // Template Engine za IZMENU čita standardi.record.data — bez ovoga bi se
                // AI-templejt otvorio prazan. Zato upisujemo ceo templejt i tu.
                standardi: { tip, kupac: T(a.kupac) || null, template_version: "V1", izvor: "AI agent", record: { tip, naziv, data } },
                datum: new Date().toLocaleDateString("sr-RS"),
            }, "id");
            if (error) return { ok: false, poruka: "Templejt nije sačuvan: " + error.message };
            return {
                ok: true, poruka: `Templejt „${naziv}" sačuvan (${slojevi.length} sloj/a).` + (izbacene.length ? ` (preskočene kolone: ${izbacene.join(", ")})` : ""), template_id: tplId,
                ponistivo: upisan ? { tabela: "proizvodi", ids: [upisan.id] } : null,
            };
        },
    },

    azuriraj_templejt: {
        cita: false,
        opis: "Dodaje/menja podatke u POSTOJEĆEM templejtu proizvoda: parametri štampe, boje, širina štampe, cene boje/razređivača (za taj proizvod), lakiranje, kaширanje, perforacija/KPDF, rezanje, slojevi, napomene (globalna i po operaciji), PIS broj, idealna širina, naziv, kupac. MENJA BAZU — ide u PLAN i traži POTVRDU. SPAJA se sa postojećim templejtom: menja SAMO polja koja pošalješ, ostalo ostaje netaknuto. Prvo nađi proizvod (lista_templejta / detalji_templejta) pa prosledi proizvod_id (ili naziv ako je jedinstven). Za boje: `boje` zamenjuje CEO spisak; `boja_patch` menja pojedinačne (po oznaci npr. 'C' ili po rednom broju rb); `dodaj_boju` dodaje jednu; `obrisi_boju` briše. Koristi kad korisnik kaže: dodaj/izmeni podatak u templejtu, postavi pokrivenost/aniloks/širinu štampe, promeni napomenu, upiši PIS broj, izmeni cenu boje za taj proizvod.",
        ulaz: {
            proizvod_id: { type: "string", description: "ID proizvoda (najsigurnije)" },
            naziv: { type: "string", description: "Deo naziva za pretragu AKO nemaš proizvod_id (NE menja naziv)" },
            novi_naziv: { type: "string", description: "Ako hoćeš da PREIMENUJEŠ proizvod" },
            kupac: { type: "string" },
            pis_broj: { type: "string", description: "Broj iz PIS-a" },
            idealna_sirina: { type: "number", description: "Idealna širina materijala (mm)" },
            sirina_stampe: { type: "number", description: "Širina štampe (mm) za potrošnju boje" },
            stampa: { type: "object", description: "Merge u parametre štampe: masina, strana, brojBoja, obimValjka, klise, smerOdmotavanja, stamparija, precnikHilzne…" },
            boje: { type: "array", description: "ZAMENJUJE ceo spisak boja. Svaka: {oznaka, tip, aniloks, pokrivenost, odnos, hex, klise}", items: { type: "object" } },
            boja_patch: { type: "array", description: "Menja POJEDINAČNE boje. Svaka: {boja:'C' ili rb:1, + polja koja se menjaju: pokrivenost, aniloks, odnos, tip, oznaka, hex, klise}", items: { type: "object" } },
            dodaj_boju: { type: "object", description: "Dodaje jednu boju {oznaka,tip,aniloks,pokrivenost,odnos,hex}" },
            obrisi_boju: { type: "string", description: "Oznaka (npr. 'Bela') ili redni broj boje koju treba obrisati" },
            cene_boje: { type: "object", description: "Override cenovnika SAMO za ovaj proizvod: {cmyk,pantone,gold,bela,lak,razr}" },
            lakiranje: { type: "object" },
            kasiranje: { type: "object" },
            perforacija: { type: "object", description: "Perforacija/KPDF: tip, razmak, sirina, pozicija, smer, brojRupa" },
            rezanje: { type: "object" },
            slojevi: { type: "array", description: "ZAMENJUJE slojeve. Svaki: {vrsta, pod_vrsta, oznaka, debljina, gm2}", items: { type: "object" } },
            napomena: { type: "string", description: "Globalna napomena (ide na SVE naloge)" },
            napomene: { type: "object", description: "Napomene po operaciji: materijal, stampa, lakiranje, kasiranje, rezanje, kesa, formatiranje, spulna" },
        },
        opisPlana: (a) => {
            const ch = [];
            if (T(a.novi_naziv)) ch.push("naziv → " + a.novi_naziv);
            if (T(a.kupac)) ch.push("kupac → " + a.kupac);
            if (T(a.pis_broj)) ch.push("PIS " + a.pis_broj);
            if (N(a.idealna_sirina)) ch.push("šir. materijala " + a.idealna_sirina + " mm");
            if (N(a.sirina_stampe)) ch.push("šir. štampe " + a.sirina_stampe + " mm");
            if (a.stampa) ch.push("parametri štampe");
            if (Array.isArray(a.boje)) ch.push("boje (ceo spisak: " + a.boje.length + ")");
            if (Array.isArray(a.boja_patch)) ch.push("izmena " + a.boja_patch.length + " boje/a");
            if (a.dodaj_boju) ch.push("+ boja " + (a.dodaj_boju.oznaka || ""));
            if (T(a.obrisi_boju)) ch.push("− boja " + a.obrisi_boju);
            if (a.cene_boje) ch.push("cene boje");
            if (a.lakiranje) ch.push("lakiranje");
            if (a.kasiranje) ch.push("kaширanje");
            if (a.perforacija) ch.push("perforacija");
            if (a.rezanje) ch.push("rezanje");
            if (Array.isArray(a.slojevi)) ch.push("slojevi (" + a.slojevi.length + ")");
            if (T(a.napomena)) ch.push("napomena");
            if (a.napomene) ch.push("napomene po operaciji");
            const ko = a.proizvod_id ? ("#" + a.proizvod_id) : ("„" + (a.naziv || "?") + "”");
            return "Izmeni templejt " + ko + ": " + (ch.join(", ") || "(ništa)");
        },
        async izvrsi(a) {
            const normBoja = (b) => ({
                oznaka: T(b.oznaka || b.naziv), tip: T(b.tip) || "Spot (Pantone)",
                aniloks: b.aniloks != null ? b.aniloks : "", pokrivenost: b.pokrivenost != null ? b.pokrivenost : "",
                odnos: b.odnos != null ? b.odnos : "", klise: T(b.klise), hex: T(b.hex),
            });
            let row = null;
            if (a.proizvod_id) { const { data } = await supabase.from("proizvodi").select("*").eq("id", a.proizvod_id).maybeSingle(); row = data; }
            if (!row && T(a.naziv)) {
                const p = await sve("proizvodi");
                const f = p.filter((x) => sadrziSveReci((x.naziv || x.name || "") + " " + (x.kupac || ""), a.naziv));
                if (!f.length) return { ok: false, poruka: "Proizvod nije nađen: " + a.naziv };
                if (f.length > 1) {
                    const ex = f.find((x) => UP(x.naziv || x.name || "") === UP(a.naziv));
                    if (ex) row = ex;
                    else return { ok: false, poruka: "Više proizvoda odgovara „" + a.naziv + "” (" + f.length + "). Preciziraj ili daj proizvod_id.", kandidati: f.slice(0, 8).map((x) => ({ id: x.id, naziv: x.naziv || x.name })) };
                } else row = f[0];
            }
            if (!row) return { ok: false, poruka: "Navedi proizvod_id ili naziv postojećeg proizvoda." };

            const tip = String(row.tip || (row.res && row.res.template && row.res.template.tip) || "folija").toLowerCase();
            const base = (row.standardi && row.standardi.record && row.standardi.record.data) || (row.res && row.res.template) || {};
            const data = JSON.parse(JSON.stringify(base || {}));
            if (!data.tip && !data.type) { data.tip = tip; data.type = tip; }
            if (!data[tip] || typeof data[tip] !== "object") data[tip] = {};
            const grana = data[tip];
            if (!grana.layers && Array.isArray(data.layers)) grana.layers = data.layers;
            grana.stampa = (grana.stampa && typeof grana.stampa === "object") ? grana.stampa : {};

            const promene = [];
            if (T(a.novi_naziv)) { data.naziv = T(a.novi_naziv); promene.push("naziv"); }
            if (T(a.kupac)) { data.kupac = T(a.kupac); promene.push("kupac"); }
            if (T(a.pis_broj)) { data.pisBroj = T(a.pis_broj); promene.push("PIS broj"); }
            if (N(a.idealna_sirina)) { data.idealnaSirinaMaterijala = N(a.idealna_sirina); grana.idealnaSirinaMaterijala = N(a.idealna_sirina); promene.push("širina materijala"); }
            if (a.stampa && typeof a.stampa === "object") { Object.assign(grana.stampa, a.stampa); promene.push("parametri štampe"); }
            if (N(a.sirina_stampe)) { grana.stampa.sirinaStampe = N(a.sirina_stampe); promene.push("širina štampe"); }
            if (a.cene_boje && typeof a.cene_boje === "object") { grana.stampa.ceneBoje = Object.assign({}, grana.stampa.ceneBoje || {}, a.cene_boje); data.ceneBoje = Object.assign({}, data.ceneBoje || {}, a.cene_boje); promene.push("cene boje"); }

            if (Array.isArray(a.boje)) {
                grana.stampa.boje = a.boje.map(normBoja);
                grana.stampa.brojBoja = String(grana.stampa.boje.length);
                promene.push("boje (ceo spisak)");
            } else {
                grana.stampa.boje = Array.isArray(grana.stampa.boje) ? grana.stampa.boje : [];
                if (Array.isArray(a.boja_patch)) {
                    for (const p of a.boja_patch) {
                        let idx = -1;
                        if (p.rb != null) idx = N(p.rb) - 1;
                        else if (T(p.boja)) idx = grana.stampa.boje.findIndex((b) => UP(b.oznaka || b.naziv || "") === UP(p.boja));
                        if (idx < 0 || idx >= grana.stampa.boje.length) grana.stampa.boje.push(normBoja(p));
                        else {
                            const patch = {};
                            ["oznaka", "tip", "aniloks", "pokrivenost", "odnos", "hex", "klise"].forEach((k) => { if (p[k] != null && p[k] !== "") patch[k] = p[k]; });
                            grana.stampa.boje[idx] = Object.assign({}, grana.stampa.boje[idx], patch);
                        }
                    }
                    promene.push("izmena boja");
                }
                if (a.dodaj_boju && typeof a.dodaj_boju === "object") { grana.stampa.boje.push(normBoja(a.dodaj_boju)); promene.push("dodata boja"); }
                if (T(a.obrisi_boju)) {
                    const key = String(a.obrisi_boju).trim();
                    let idx = /^\d+$/.test(key) ? (parseInt(key, 10) - 1) : grana.stampa.boje.findIndex((b) => UP(b.oznaka || b.naziv || "") === UP(key));
                    if (idx >= 0 && idx < grana.stampa.boje.length) { grana.stampa.boje.splice(idx, 1); promene.push("obrisana boja"); }
                }
                if (a.boja_patch || a.dodaj_boju || a.obrisi_boju) grana.stampa.brojBoja = String(grana.stampa.boje.length);
            }

            if (a.lakiranje && typeof a.lakiranje === "object") { grana.lakiranje = Object.assign({}, grana.lakiranje || {}, a.lakiranje); promene.push("lakiranje"); }
            if (a.kasiranje && typeof a.kasiranje === "object") { grana.kasiranje = Object.assign({}, grana.kasiranje || {}, a.kasiranje); promene.push("kaширanje"); }
            if (a.perforacija && typeof a.perforacija === "object") { grana.perforacija = Object.assign({}, grana.perforacija || {}, a.perforacija); grana.kpdf = Object.assign({ enabled: true }, grana.kpdf || {}, a.perforacija); promene.push("perforacija"); }
            if (a.rezanje && typeof a.rezanje === "object") { grana.rezanje = Object.assign({}, grana.rezanje || {}, a.rezanje); promene.push("rezanje"); }

            let slojeviNovi = null;
            if (Array.isArray(a.slojevi)) {
                slojeviNovi = a.slojevi.map((l) => {
                    const deb = N(l.debljina), oz = T(l.oznaka || l.oznaka_materijala);
                    const g = N(l.gm2) || (deb ? gm2Sloja({ vrsta: l.vrsta, debljina: deb }) : 0);
                    return { vrsta: T(l.vrsta), pod_vrsta: T(l.pod_vrsta), oznaka: oz, oznaka_materijala: oz, debljina: deb, deb: deb, gm2: Math.round(g * 100) / 100, koef: GUSTINE[UP(l.vrsta)] || 0.91 };
                }).filter((l) => l.vrsta);
                grana.layers = slojeviNovi; data.layers = slojeviNovi; promene.push("slojevi");
            }

            if (T(a.napomena)) { data.napomena = T(a.napomena); promene.push("napomena"); }
            if (a.napomene && typeof a.napomene === "object") {
                const nop = a.napomene, nap = (k) => T(nop[k]);
                if (nap("stampa")) grana.stampa.napomena = nap("stampa");
                if (nap("materijal")) grana.materijalNapomena = nap("materijal");
                if (nap("lakiranje")) grana.lakiranje = Object.assign({}, grana.lakiranje || {}, { napomena: nap("lakiranje") });
                if (nap("kasiranje")) grana.kasiranje = Object.assign({}, grana.kasiranje || {}, { napomena: nap("kasiranje") });
                if (nap("rezanje")) grana.rezanje = Object.assign({}, grana.rezanje || {}, { napomena: nap("rezanje") });
                if (nap("kesa")) grana.izradaNapomena = nap("kesa");
                if (nap("formatiranje")) grana.formatiranje = Object.assign({}, grana.formatiranje || {}, { napomena: nap("formatiranje") });
                if (nap("spulna")) grana.napomena = nap("spulna");
                promene.push("napomene");
            }

            if (!promene.length) return { ok: false, poruka: "Ništa nije prosleđeno za izmenu." };

            data[tip] = grana;
            const newRes = Object.assign({}, row.res || {}, { template: data });
            const stdRec = Object.assign({}, (row.standardi && row.standardi.record) || {}, { tip, naziv: data.naziv || row.naziv, data });
            const newStd = Object.assign({}, row.standardi || {}, { record: stdRec });
            const upd = { res: newRes, standardi: newStd };
            if (T(a.novi_naziv)) upd.naziv = T(a.novi_naziv);
            if (T(a.kupac)) upd.kupac = T(a.kupac);
            if (N(a.idealna_sirina)) upd.sir = N(a.idealna_sirina);
            if (slojeviNovi) { upd.mats = slojeviNovi; upd.materijali_struktura = slojeviNovi; }

            const { error } = await supabase.from("proizvodi").update(upd).eq("id", row.id);
            if (error) return { ok: false, poruka: "Izmena nije sačuvana: " + error.message };
            return { ok: true, poruka: "Templejt „" + (data.naziv || row.naziv || row.id) + "” izmenjen: " + promene.join(", ") + ".", proizvod_id: row.id, promene };
        },
    },

    napravi_ponudu: {
        cita: false,
        opis: "Pravi ponudu u bazi (tabela ponude) sa cenom iz kalkulacije. Iz nje se kasnije mogu napraviti nalozi. MENJA BAZU — traži potvrdu.",
        ulaz: {
            kupac: { type: "string" },
            proizvod: { type: "string", description: "Naziv proizvoda" },
            tip: { type: "string", description: "folija | kesa | spulna" },
            kolicina: { type: "number" },
            jedinica: { type: "string", description: "m | kom | kg" },
            cena_jedinicna: { type: "number", description: "Cena po jedinici (npr. €/1000 m ili €/kom)" },
            vrednost_ukupno: { type: "number", description: "Ukupna vrednost ponude u €" },
            napomena: { type: "string", description: "Rok isporuke, uslovi plaćanja…" },
        },
        opisPlana: (a) => `Napravi ponudu za ${a.kupac || "kupca"} — ${a.proizvod || ""}, ${a.kolicina || "?"} ${a.jedinica || ""}${a.vrednost_ukupno ? " · " + a.vrednost_ukupno + " €" : ""}`,
        async izvrsi(a) {
            const kupac = T(a.kupac), proizvod = T(a.proizvod);
            if (!kupac || !proizvod) return { ok: false, poruka: "Ponuda mora imati kupca i proizvod." };
            const god = new Date().getFullYear();
            let redni = 1;
            try {
                const { data } = await supabase.from("ponude").select("broj").ilike("broj", "PON-" + god + "-%").limit(1000);
                let max = 0;
                (data || []).forEach((r) => { const m = String(r.broj || "").match(/-(\d{1,6})\s*$/); if (m) { const n = parseInt(m[1], 10); if (n > max) max = n; } });
                redni = max + 1;
            } catch (e) { }
            const broj = "PON-" + god + "-" + String(redni).padStart(4, "0");
            const tip = (T(a.tip) || "folija").toLowerCase();
            // KO JE NAPRAVIO ponudu (ulogovani korisnik preko AI) — da ponuda ima kreatora,
            // i da se taj „ko" kasnije vidi i na nalogu nastalom iz ponude.
            let kreatorAI = "AI agent";
            try {
                const { data: ures } = await supabase.auth.getUser();
                const uu = ures && ures.user;
                const metaIme = (uu && (uu.user_metadata?.ime || uu.user_metadata?.full_name || uu.user_metadata?.name)) || "";
                const ime = metaIme || (uu && uu.email ? imeKorisnika(uu.email) : "");
                if (ime) kreatorAI = ime + " (AI)";
            } catch (e) { }
            const { data: pon, error } = await insertOtporno("ponude", {
                broj, datum: new Date().toLocaleDateString("sr-RS"),
                kupac, naziv: proizvod, proizvod, tip, tip_proizvoda: tip,
                kol: N(a.kolicina) || null, kolicina: N(a.kolicina) || null,
                cena_ukorak: null, cena_ukupno: N(a.vrednost_ukupno) || null,
                status: "Nova",
                kreirao_ime: kreatorAI, kreirao: kreatorAI,
                nap: T(a.napomena) || "Kreirano preko AI agenta",
                podaci: {
                    jedinica: T(a.jedinica) || "m",
                    cena_jedinicna: N(a.cena_jedinicna) || null,
                    vrednost: N(a.vrednost_ukupno) || null,
                    izvor: "AI agent",
                },
            }, "id, broj");
            if (error) return { ok: false, poruka: "Ponuda nije kreirana: " + error.message };
            return {
                ok: true, poruka: `Ponuda ${(pon && pon.broj) || broj} napravljena za ${kupac} — ${proizvod}.`,
                broj: (pon && pon.broj) || broj,
                ponistivo: pon && pon.id ? { tabela: "ponude", ids: [pon.id] } : null,
            };
        },
    },

    // ── v52: PLAN PROIZVODNJE / MAŠINE ───────────────────────────────────────
    masine_i_plan: {
        cita: true,
        opis: "Mašinski park (štamparije Milinković i Topolastika, rezači, mašine za kese, špulne, kaširka) sa redom čekanja po mašini: ko je 1., 2., 3. na kojoj mašini, procena minuta po nalogu (setup + metri ÷ brzina) i zauzeće smene. Koristi za pitanja o rasporedu, zauzetosti mašina i 'kad će nalog na red'.",
        ulaz: { masina: { type: "string", description: "Opciono: samo jedna mašina, npr. 'Rezač 3' ili 'Milinković'" } },
        async izvrsi(a) {
            const [masine, plan] = await Promise.all([loadMachines(), loadProductionPlan()]);
            const ops = await sve("operativni_nalozi");
            const poBroju = {}; ops.forEach((o) => { const k = T(o.broj_naloga || o.broj || o.id); if (k) poBroju[k] = o; });
            const zavrsen = (o) => /^zavr/i.test(T(o && o.status));
            const statusiOp = mapaOperacija(ops);
            let lista = Array.isArray(masine) ? masine : [];
            if (a && a.masina) { const m = _nadjiMasinu(lista, a.masina); lista = m ? [m] : []; if (!lista.length) return { ok: false, poruka: "Ne nalazim mašinu '" + a.masina + "'." }; }
            const rezultat = lista.map((m) => {
                const red = ((plan && plan[m.id]) || []).map((id) => poBroju[id]).filter((o) => o && !zavrsen(o));
                let uk = 0;
                const stavke = red.map((o, i) => {
                    const metri = metriZaMasinu(o, opKljuc(o));
                    const min = procenaMinNaMasini(m, metri);
                    uk += min;
                    const blok = nadjiBlokadu(canonRef(T(o.broj_naloga || o.broj)), opKljuc(o), statusiOp);
                    return { pozicija: i + 1, broj: T(o.broj_naloga || o.broj), proizvod: T(o.proizvod || o.naziv), status: T(o.status), metri_masine: metri, procena_min: min, ceka_prethodnu: blok ? (OP_LABELE[blok] || blok) : null };
                });
                return { masina: m.name, code: m.code, grupa: m.group || m.type, status: m.status, brzina_m_min: N(m.speed), setup_min: N(m.setupMin), naloga_u_redu: stavke.length, ukupno_min: uk, red: stavke };
            });
            const uPlanu = new Set(Object.values(plan || {}).flat());
            const vanPlana = ops.filter((o) => !zavrsen(o) && /radi|toku|zastoj|pauz/i.test(T(o.status)) && !uPlanu.has(T(o.broj_naloga || o.broj || o.id)))
                .map((o) => ({ broj: T(o.broj_naloga || o.broj), status: T(o.status) }));
            return { masina_ukupno: (Array.isArray(masine) ? masine : []).length, masine: rezultat, aktivno_van_plana: vanPlana };
        },
    },

    // v55: AI PLAN — automatski rasporedi neraspoređene naloge na mašine PREMA ROKU.
    // ISTI raspoređivač kao dugme „AI plan" na ekranu Plan proizvodnje (autoRasporedPlan).
    napravi_plan_proizvodnje: {
        cita: false,
        opis: "Napravi/dopuni PLAN PROIZVODNJE: automatski rasporedi sve NERASPOREĐENE naloge na kompatibilne mašine prema roku isporuke (nedelja/datum kad proizvod mora biti gotov). Hitno ide prvo, pa raniji rok. Svaki nalog ide na mašinu svog tipa (štampa→štamparija, rezanje→rezač, tabak→tabak sekač, polucrevo→mašina za crevo, kese→mašina za kese, špulne→špulna) sa najmanje posla, i ubacuje se u red sortirano po roku. Već raspoređene naloge NE dira — dodaje samo ono što nije na mašinama. Posle korisnik može da koriguje red ▲▼ ili prevlačenjem. Koristi kad korisnik kaže „napravi plan“, „rasporedi naloge po mašinama“, „AI plan“, „isplaniraj proizvodnju“.",
        ulaz: {
            samo_tip: { type: "string", description: "Opciono: rasporedi samo jednu operaciju — stampa | rezanje | rezanje_tabaka | pravljenje_creva | kese | spulne | kasiranje | lakiranje" },
        },
        async izvrsi(a) {
            const [masine, planPostojeci] = await Promise.all([loadMachines(), loadProductionPlan()]);
            const park = Array.isArray(masine) ? masine : [];
            if (!park.length) return { ok: false, poruka: "Nema mašina u parku. Otvori ekran „Plan proizvodnje“ jednom da se park inicijalizuje." };
            const ops = await sve("operativni_nalozi");
            const uPlanu = new Set(Object.values(planPostojeci || {}).flat());
            // mapiraj SVE naloge (za čitanje roka onih u redu) i izdvoji neraspoređene za raspoređivanje
            const orderMap = {};
            const svi = (ops || []).map((o) => {
                const id = T(o.broj_naloga || o.broj || o.id);
                const opTip = tipMasineZaNalog(o);
                const ex = extraktNalog(o);
                const st = T(o.status).toLowerCase();
                const status = (st.indexOf("zavr") === 0 || st.indexOf("stiglo") >= 0) ? "zavrseno"
                    : (/radi|toku|poslato/.test(st) ? "u_radu" : "ceka");
                const width = N(o.sir || o.sirina || o.idealnaSirinaMaterijala) || ex.sirina || 0;
                // JEDAN izvor istine (kaширanje-prolazi + „mono se ne kašira"); bez curenja kom/kg kao metre.
                const metri = metriZaMasinu(o, opKljuc(o));
                const red = { id, opTip, type: opTip, metri, width, status,
                    rok: o.rok || o.rok_isporuke || o.datum_isporuke || ex.rok || "",
                    perforacija: imaPerforaciju(o),   // v56: perf-nalog → samo na rezač koji ume perforaciju
                    priority: o.prioritet || o.priority || "normalno" };
                if (id) orderMap[id] = red;
                return red;
            });
            let zaRaspored = svi.filter((r) => r.id && r.opTip !== "materijal" && r.status !== "zavrseno" && !uPlanu.has(r.id));
            if (a && a.samo_tip) { const tt = T(a.samo_tip).toLowerCase(); zaRaspored = zaRaspored.filter((r) => r.opTip === tt); }
            if (!zaRaspored.length) return { ok: true, poruka: "Nema neraspoređenih naloga — sve je već na mašinama.", postavljeno: 0, preskoceni: [] };

            // provera kompatibilnosti (tabak/polucrevo: tip+širina+status; ostali: canMachineRun iz erpMesCore)
            // v56: perf-rezač je označen rečju „perforacija"/„perf" u Mogućnostima; perf-nalog ide samo na njega
            // (tek kad je bar jedan rezač tako označen — dok nije, ne filtriramo).
            const umePerf = (m) => { if (!m || m.type !== "rezanje") return false; const c = (Array.isArray(m.capabilities) ? m.capabilities : []).join(" ").toLowerCase(); return /perfor|\bperf\b/.test(c); };
            const anyPerfRezac = (park || []).some(umePerf);
            const jeKompatibilna = (m, o) => {
                if (!m || !o) return { ok: false };
                if (o.opTip === "rezanje_tabaka" || o.opTip === "pravljenje_creva") {
                    if (m.type !== o.opTip) return { ok: false };
                    if (m.status && m.status !== "aktivna") return { ok: false };
                    const w = Number(o.width);
                    if (Number.isFinite(w) && w > 0) { const mn = Number(m.minWidth), mx = Number(m.maxWidth); if (Number.isFinite(mx) && mx > 0 && w > mx) return { ok: false }; if (Number.isFinite(mn) && mn > 0 && w < mn) return { ok: false }; }
                    return { ok: true };
                }
                if (o.opTip === "rezanje" && o.perforacija && anyPerfRezac && !umePerf(m)) return { ok: false };
                try { return canMachineRun(m, o) || { ok: true }; } catch (e) { return { ok: true }; }
            };
            const trajanje = (m, o) => procenaMinNaMasini(m, o.metri);

            const { plan: next, postavljeno, preskoceni } = autoRasporedPlan({
                machines: park, orders: zaRaspored, orderMap, planPostojeci, kompatibilna: jeKompatibilna, trajanje,
            });

            const r = await saveProductionPlan(next);
            if (r && r.conflict) return { ok: false, poruka: "Plan je neko upravo izmenio — osveži pa probaj ponovo." };
            try { await logTrace("ai_plan_generated", { postavljeno, preskoceni: preskoceni.length, izvor: "agent" }); } catch (e) { }

            // pregled: po mašini koji su nalozi dodati, sa procenom minuta
            const poMasini = park.map((m) => {
                const red = (next[m.id] || []).map((id) => orderMap[id]).filter((o) => o && o.status !== "zavrseno");
                if (!red.length) return null;
                let uk = 0; const stavke = red.map((o, i) => { const min = procenaMinNaMasini(m, o.metri); uk += min; return { pozicija: i + 1, broj: o.id, operacija: OP_LABELE[opKljuc({ broj_naloga: o.id })] || o.opTip, metri: o.metri, procena_min: min, rok: o.rok || "—" }; });
                return { masina: m.name, tip: m.type, naloga_u_redu: stavke.length, ukupno_min: uk, red: stavke };
            }).filter(Boolean);

            const preskoceniInfo = preskoceni.length ? { broj: preskoceni.length, nalozi: preskoceni.slice(0, 20), napomena: "Svaki nalog ima razlog (npr. „širina naloga prelazi max širinu mašine“, „mašina nije aktivna“, „nema mašine za tu operaciju“)." } : null;
            return {
                ok: true,
                poruka: `AI plan: raspoređeno ${postavljeno} naloga po roku${preskoceni.length ? `, ${preskoceni.length} bez kompatibilne mašine` : ""}. Plan je snimljen — koriguj red ▲▼ ili prevlačenjem na ekranu „Plan proizvodnje“.`,
                postavljeno, preskoceni: preskoceniInfo, raspored_po_masini: poMasini,
            };
        },
    },

    dnevni_pregled: {
        cita: true,
        opis: "Jutarnji/dnevni presek fabrike na jednom mestu: nalozi za DANAS i oni koji KASNE, materijal kog ima malo (alarm zaliha), mašine koje SAD stoje prazne, i rolne predugo u štampariji. Koristi kad korisnik kaže „jutarnji pregled“, „šta danas“, „daj mi presek“, „ima li nešto hitno“.",
        ulaz: {
            prag_zaliha_m: { type: "number", description: "Ispod koliko slobodnih metara materijal ulazi u alarm (podrazumevano 800)" },
            dana_stamparija: { type: "number", description: "Koliko dana u štampariji se smatra predugim (podrazumevano 10)" },
        },
        async izvrsi(a) {
            const danas = new Date(); danas.setHours(0, 0, 0, 0);
            const kraj = new Date(danas); kraj.setHours(23, 59, 59, 999);
            const rezultat = { datum: isoLokalno(danas) };

            // 1) Nalozi — kasne / danas / uskoro (≤2 dana)
            try {
                const [master, ops] = await Promise.all([sve("radni_nalozi"), sve("operativni_nalozi")]);
                const opPo = {}; ops.forEach((o) => { const k = canonRef(o.broj_naloga || o.broj); (opPo[k] = opPo[k] || []).push(o); });
                const zavrsen = (s) => /^zavr/i.test(T(s));
                const kasne = [], zaDanas = [], uskoro = [];
                master.forEach((m) => {
                    const mine = opPo[canonRef(m.broj_naloga)] || [];
                    if (!mine.length || mine.every((o) => zavrsen(o.status))) return;
                    const rok = parseDatum(extraktNalog(m).rok || m.rok || m.rok_isporuke);
                    if (!rok) return;
                    const red = { broj: m.broj_naloga, proizvod: T(m.proizvod || m.naziv), kupac: T(m.kupac), rok: isoLokalno(rok), preostalo_op: mine.filter((o) => !zavrsen(o.status)).length };
                    if (rok < danas) kasne.push({ ...red, kasni_dana: Math.round((danas - rok) / 86400000) });
                    else if (rok <= kraj) zaDanas.push(red);
                    else if ((rok - danas) / 86400000 <= 2) uskoro.push(red);
                });
                kasne.sort((x, y) => y.kasni_dana - x.kasni_dana);
                rezultat.nalozi = { kasne, danas: zaDanas, uskoro };
            } catch (e) { rezultat.nalozi = { greska: e.message || String(e) }; }

            // 2) Alarm zaliha — materijal ispod praga ili poslednja rolna
            try {
                const prag = N(a && a.prag_zaliha_m) || 800;
                const rolne = (await sve("magacin")).filter(naStanju);
                const g = {};
                rolne.forEach((r) => {
                    const k = [T(r.vrsta), T(r.pod_vrsta), T(r.oznaka_materijala), N(r.deb) ? N(r.deb) + "µ" : ""].filter(Boolean).join(" · ") || "NEPOZNATO";
                    g[k] = g[k] || { materijal: k, rolni: 0, slobodno_m: 0 };
                    g[k].rolni++; g[k].slobodno_m += slobodno(r);
                });
                const nisko = Object.values(g).map((x) => ({ ...x, slobodno_m: Math.round(x.slobodno_m) }))
                    .filter((x) => x.slobodno_m <= prag || x.rolni <= 1).sort((p, q) => p.slobodno_m - q.slobodno_m).slice(0, 20);
                rezultat.alarm_zaliha = { prag_m: prag, materijala: nisko.length, lista: nisko };
            } catch (e) { rezultat.alarm_zaliha = { greska: e.message || String(e) }; }

            // 3) Mašine koje sad stoje prazne (aktivne, prazan red)
            try {
                const [masine, plan] = await Promise.all([loadMachines(), loadProductionPlan()]);
                const ops = await sve("operativni_nalozi");
                const poBroju = {}; ops.forEach((o) => { const k = T(o.broj_naloga || o.broj || o.id); if (k) poBroju[k] = o; });
                const zavrsen = (o) => /^zavr/i.test(T(o && o.status));
                const prazne = (Array.isArray(masine) ? masine : []).filter((m) => T(m.status) === "aktivna").map((m) => {
                    const red = ((plan && plan[m.id]) || []).map((id) => poBroju[id]).filter((o) => o && !zavrsen(o));
                    return { masina: m.name, u_redu: red.length };
                }).filter((x) => x.u_redu === 0);
                rezultat.prazne_masine = { broj: prazne.length, masine: prazne };
            } catch (e) { rezultat.prazne_masine = { greska: e.message || String(e) }; }

            // 4) Rolne predugo u štampariji
            try {
                const danaS = N(a && a.dana_stamparija) || 10;
                const rolne = await sve("magacin");
                const uStampi = rolne.filter((r) => /[šs]tampar/i.test(T(r.status))).map((r) => {
                    const d = parseDatum(r.datum_stamparija || r.datum_izmene || r.updated_at || r.datum);
                    return { br_rolne: r.br_rolne, materijal: [T(r.vrsta), T(r.oznaka_materijala)].filter(Boolean).join(" "), stamparija: T(r.stamparija) || null, od_datuma: isoLokalno(d), dana: d ? Math.round((danas - d) / 86400000) : null };
                }).filter((x) => x.dana == null || x.dana >= danaS).sort((p, q) => (q.dana || 0) - (p.dana || 0));
                rezultat.stamparija_predugo = { prag_dana: danaS, rolni: uStampi.length, lista: uStampi.slice(0, 30) };
            } catch (e) { rezultat.stamparija_predugo = { greska: e.message || String(e) }; }

            rezultat.napomena = "Presek trenutnog stanja u bazi. Rokovi se svrstavaju samo za naloge koji imaju upisan rok isporuke.";
            return rezultat;
        },
    },

    lista_za_nabavku: {
        cita: true,
        opis: "Prolazi kroz SVE aktivne naloge, sabere potreban ulazni materijal po sloju (metri matične rolne × 1+rezerva), uporedi sa fizičkim stanjem magacina i da spisak ŠTA I KOLIKO treba naručiti i za koje naloge. Koristi kad korisnik pita „šta moram da naručim“, „ima li dovoljno materijala za sve naloge“, „napravi listu za nabavku“.",
        ulaz: { rezerva_pct: { type: "number", description: "Dodatak na potrebu za škart/rezervu u % (podrazumevano 10)" } },
        async izvrsi(a) {
            const rez = (N(a && a.rezerva_pct) || 10) / 100;
            const [master, ops] = await Promise.all([sve("radni_nalozi"), sve("operativni_nalozi")]);
            const opPo = {}; ops.forEach((o) => { const k = canonRef(o.broj_naloga || o.broj); (opPo[k] = opPo[k] || []).push(o); });
            const zavrsen = (s) => /^zavr/i.test(T(s));

            const layersIz = (m) => {
                let par = m.parametri; if (typeof par === "string") { try { par = JSON.parse(par); } catch (e) { par = {}; } } par = par || {};
                const tpl = par.template || {};
                const tip = (T(m.tip_proizvoda) || "").toLowerCase() || (tpl.folija ? "folija" : tpl.kesa ? "kesa" : tpl.spulna ? "spulna" : "folija");
                const grana = tpl[tip] || tpl.folija || tpl.kesa || tpl.spulna || {};
                const L = grana.layers || tpl.layers || [];
                return Array.isArray(L) ? L : [];
            };

            const potraznja = {}; const naloziBezMat = []; let aktivnih = 0;
            master.forEach((m) => {
                const mine = opPo[canonRef(m.broj_naloga)] || [];
                if (!mine.length || mine.every((o) => zavrsen(o.status))) return;
                aktivnih++;
                const metriMat = metriMasineNaloga(m);
                const L = layersIz(m);
                if (!metriMat || !L.length) { naloziBezMat.push({ broj: m.broj_naloga, razlog: !L.length ? "nema slojeve u templejtu" : "nema metražu (proveri količinu/jedinicu unosa)" }); return; }
                const potreba = Math.round(metriMat * (1 + rez));
                L.forEach((l) => {
                    const vrsta = T(l.vrsta); if (!vrsta) return;
                    const oznaka = T(l.oznaka || l.oznaka_materijala || l.komercijalnaOznaka);
                    const deb = N(l.debljina || l.deb);
                    const k = [UP(vrsta), UP(oznaka), deb || ""].join("|");
                    const g = potraznja[k] = potraznja[k] || { materijal: [vrsta, oznaka, deb ? deb + "µ" : ""].filter(Boolean).join(" · "), vrsta: UP(vrsta), oznaka: UP(oznaka), debljina: deb, treba_m: 0, nalozi: [] };
                    g.treba_m += potreba; g.nalozi.push(m.broj_naloga);
                });
            });

            const rolne = (await sve("magacin")).filter(naStanju);
            const stanjeZa = (g) => {
                let m = 0, rolni = 0;
                rolne.forEach((r) => {
                    if (UP(r.vrsta) !== g.vrsta) return;
                    if (g.oznaka && T(r.oznaka_materijala) && !UP(r.oznaka_materijala).includes(g.oznaka)) return;
                    if (g.debljina && N(r.deb ?? r.debljina) && Math.abs(N(r.deb ?? r.debljina) - g.debljina) > 1) return;
                    m += N(r.metraza_ost ?? r.metraza); rolni++;
                });
                return { m: Math.round(m), rolni };
            };

            const stavke = Object.values(potraznja).map((g) => {
                const s = stanjeZa(g);
                const fali = Math.max(0, Math.round(g.treba_m - s.m));
                return { materijal: g.materijal, treba_m: Math.round(g.treba_m), na_stanju_m: s.m, rolni_na_stanju: s.rolni, fali_m: fali, broj_naloga: [...new Set(g.nalozi)].slice(0, 12), pokriveno: fali === 0 };
            }).sort((x, y) => y.fali_m - x.fali_m);

            return {
                aktivnih_naloga: aktivnih,
                rezerva_pct: Math.round(rez * 100),
                za_narucivanje: stavke.filter((x) => x.fali_m > 0),
                pokriveno: stavke.filter((x) => x.fali_m === 0),
                nalozi_bez_podataka: naloziBezMat,
                napomena: "Potreba = metri matične rolne × (1 + rezerva), po svakom sloju. „Na stanju“ je FIZIČKO stanje tog materijala (sve širine, uključujući rezervisano). Širina se ovde NE proverava — za konkretan nalog i tačnu širinu koristi provera_materijala. Nalozi bez slojeva/metraže su izdvojeni u „nalozi_bez_podataka“.",
            };
        },
    },

    rokovi_naloga: {
        cita: true,
        opis: "Pregled ROKOVA i kašnjenja za sve aktivne naloge — ISTI proračun kao vizuelni Plan proizvodnje (2 smene/dan, subota 1 smena, čekanje prethodne operacije, povratak iz štamparije). Vraća naloge koji PROBIJAJU rok, planirani završetak svih aktivnih i one koji nisu ni na planu. Koristi za „šta kasni“, „hoću li stići“, „koji rokovi su u riziku“.",
        ulaz: {},
        async izvrsi() {
            const [masine, plan] = await Promise.all([loadMachines(), loadProductionPlan()]);
            const ops = await sve("operativni_nalozi");
            const radni = await sve("radni_nalozi");
            // Rok (datum/nedelja isporuke) stoji na GLAVNOM nalogu — mapiraj ga po master broju.
            const rokMap = {}, titleMap = {}, custMap = {};
            (radni || []).forEach((m) => {
                const k = canonRef(m.broj_naloga); if (!k) return;
                const rd = rokDatumNaloga(m); if (rd) rokMap[k] = rd;
                if (T(m.proizvod || m.naziv)) titleMap[k] = T(m.proizvod || m.naziv);
                if (T(m.kupac)) custMap[k] = T(m.kupac);
            });
            const norm = (st) => { const x = T(st).toLowerCase(); if (/^zavr/.test(x)) return "zavrseno"; if (/radi|toku|proizvodnj/.test(x)) return "u_radu"; return x || "ceka"; };
            const orderMap = {};
            ops.forEach((o) => {
                const id = T(o.broj_naloga || o.broj); if (!id) return;
                const rd = rokMap[canonRef(id)];
                orderMap[id] = {
                    id, opTip: opKljuc(o), metri: metriZaMasinu(o, opKljuc(o)),
                    trajanjeRucno: N(o.trajanje_min), durationMin: N(o.durationMin),
                    status: norm(o.status), statusRaw: T(o.status),
                    start_ts: o.start_ts || o.pocetak_ts || null,
                    rok: extraktNalog(o).rok || o.rok || (rd ? isoLokalno(rd) : null),
                    title: T(o.proizvod || o.naziv), customer: T(o.kupac || o.klijent),
                };
            });
            const opStatusi = mapaOperacija(ops);
            const sidro = radnoSada();
            const raspored = izracunajRaspored({ machines: Array.isArray(masine) ? masine : [], plan: plan || {}, orderMap, opStatusi, sidro });
            const fmt = (d) => (d instanceof Date && !Number.isNaN(d.getTime())) ? d.toLocaleString("sr-RS", { weekday: "short", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" }) : null;

            const po = {};
            raspored.forEach((s) => {
                const mk = canonRef(s.o.id);
                const g = po[mk] = po[mk] || { master: mk, title: s.o.title, customer: s.o.customer, rok: null, end: null, probija: false, kasniDana: 0 };
                if (s.o.rok && !g.rok) g.rok = s.o.rok;
                if (!g.end || s.end > g.end) g.end = s.end;
                if (s.probija) { g.probija = true; g.kasniDana = Math.max(g.kasniDana, N(s.kasniDana)); }
                if (!g.title && s.o.title) g.title = s.o.title;
                if (!g.customer && s.o.customer) g.customer = s.o.customer;
            });
            // Rok sa glavnog naloga + kašnjenje = planirani završetak vs rok (ne oslanjaj se samo na s.probija).
            Object.values(po).forEach((g) => {
                const rd = rokMap[g.master];
                if (!g.title && titleMap[g.master]) g.title = titleMap[g.master];
                if (!g.customer && custMap[g.master]) g.customer = custMap[g.master];
                if (rd) {
                    g.rok = isoLokalno(rd);
                    if (g.end) { const dd = kasnjenjeDana(g.end, rd); if (dd > 0) { g.probija = true; g.kasniDana = Math.max(g.kasniDana, dd); } }
                }
            });

            const svi = Object.values(po);
            const probijaju = svi.filter((g) => g.probija).map((g) => ({ nalog: g.master, proizvod: g.title, kupac: g.customer, rok: g.rok || null, zavrsetak_po_planu: fmt(g.end), kasni_dana: g.kasniDana })).sort((x, y) => y.kasni_dana - x.kasni_dana);
            const zavrseci = svi.map((g) => ({ nalog: g.master, proizvod: g.title, kupac: g.customer, rok: g.rok || null, zavrsetak_po_planu: fmt(g.end), rizik: g.probija })).sort((x, y) => (x.end || 0) - (y.end || 0)).slice(0, 40);

            const naPlanu = new Set(Object.keys(po));
            const opPo = {}; ops.forEach((o) => { const k = canonRef(o.broj_naloga || o.broj); (opPo[k] = opPo[k] || []).push(o); });
            const vanPlana = Object.keys(opPo).filter((k) => !naPlanu.has(k) && !opPo[k].every((o) => /^zavr/i.test(T(o.status))))
                .map((k) => ({ nalog: k, proizvod: T((opPo[k][0] || {}).proizvod || (opPo[k][0] || {}).naziv), kupac: T((opPo[k][0] || {}).kupac), preostalo_op: opPo[k].filter((o) => !/^zavr/i.test(T(o.status))).length })).slice(0, 30);

            return {
                probijaju_rok: probijaju,
                zavrsetak_po_planu: zavrseci,
                nisu_na_planu: vanPlana,
                napomena: "Rok se čita sa GLAVNOG naloga (datum isporuke ili nedelja/KW). „Probija rok“ = planirani završetak je posle roka (isti planer kao Gantt). Nalozi „nisu na planu“ nemaju nijednu operaciju na mašini — raspored ih ne vidi dok ih ne staviš u plan.",
            };
        },
    },

    plan_zavrsetak_naloga: {
        cita: true,
        opis: "Kalendarski raspored naloga po SADAŠNJEM planu proizvodnje: kad svaka operacija (štampa/kaширanje/rezanje...) počinje i završava i kad je ceo nalog gotov. Nalog se nađe po MP broju ILI po NAZIVU PROIZVODA / KUPCU (npr. „maxi spanać“). Koristi ISTI proračun kao vizuelni Plan proizvodnje (Gantt): 2 smene/dan, subota 1 smena, vikend stoji, čekanje prethodne operacije i povratak iz štamparije. NE čita tabelu plan_proizvodnje (ona je prazna) — računa termine iz reda čekanja po mašinama. Koristi kad korisnik pita 'kad će nalog biti gotov po planu', 'kad će maxi spanać', 'koji je termin', 'stiže li do roka'.",
        ulaz: { broj_naloga: { type: "string", description: "MP/operativni broj (MP-2026-0001) ILI naziv proizvoda / kupac (npr. „maxi spanać“)." } },
        async izvrsi(a) {
            const trazen = canonRef(T(a.broj_naloga));
            const [masine, plan] = await Promise.all([loadMachines(), loadProductionPlan()]);
            const ops = await sve("operativni_nalozi");
            const norm = (st) => { const x = T(st).toLowerCase(); if (/^zavr/.test(x)) return "zavrseno"; if (/radi|toku|proizvodnj/.test(x)) return "u_radu"; return x || "ceka"; };
            const orderMap = {};
            ops.forEach((o) => {
                const id = T(o.broj_naloga || o.broj); if (!id) return;
                orderMap[id] = {
                    id,
                    opTip: opKljuc(o),
                    metri: metriZaMasinu(o, opKljuc(o)),
                    trajanjeRucno: N(o.trajanje_min),
                    durationMin: N(o.durationMin),
                    status: norm(o.status),
                    statusRaw: T(o.status),
                    start_ts: o.start_ts || o.pocetak_ts || null,
                    rok: extraktNalog(o).rok || o.rok || null,
                    title: T(o.proizvod || o.naziv),
                    customer: T(o.kupac || o.klijent),
                };
            });
            const opStatusi = mapaOperacija(ops);
            const sidro = radnoSada();
            const raspored = izracunajRaspored({ machines: Array.isArray(masine) ? masine : [], plan: plan || {}, orderMap, opStatusi, sidro });
            const imeMasine = {}; (Array.isArray(masine) ? masine : []).forEach((m) => { imeMasine[m.id] = m.name || m.code; });
            const fmt = (d) => (d instanceof Date && !Number.isNaN(d.getTime())) ? d.toLocaleString("sr-RS", { weekday: "short", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" }) : null;
            // Ciljni nalozi: prvo tačan MP/operativni broj, pa po nazivu proizvoda / kupcu.
            const q = T(a.broj_naloga);
            let ciljevi = [...new Set(raspored.filter((s) => canonRef(s.o.id) === trazen).map((s) => s.o.id))];
            if (!ciljevi.length && q) {
                ciljevi = [...new Set(raspored.filter((s) => sadrziSveReci([s.o.title, s.o.customer, s.o.id].filter(Boolean).join(" "), q)).map((s) => s.o.id))];
            }
            if (!ciljevi.length) return { ok: false, poruka: "Nalog „" + q + "“ nije nađen na planu proizvodnje (ni po broju, ni po nazivu/kupcu) — možda nije raspoređen na mašine ili ne postoji." };
            if (ciljevi.length > 1) {
                const lista = ciljevi.slice(0, 15).map((id) => {
                    const segs = raspored.filter((s) => s.o.id === id);
                    const zav = segs.reduce((mx, s) => (s.end > mx ? s.end : mx), segs[0].end);
                    return { nalog: id, proizvod: segs[0].o.title || null, kupac: segs[0].o.customer || null, zavrsetak_celog_naloga: fmt(zav) };
                });
                return { ok: true, vise_naloga: ciljevi.length, napomena: "Više naloga odgovara „" + q + "“ — evo završetka za svaki:", nalozi: lista };
            }
            const ciljId = ciljevi[0];
            const mine = raspored.filter((s) => s.o.id === ciljId).sort((x, y) => x.start - y.start);
            if (!mine.length) return { ok: false, poruka: "Nalog " + T(a.broj_naloga) + " nije raspoređen na plan proizvodnje (nijedna operacija nije na mašini) ili ne postoji." };
            const operacije = mine.map((s) => {
                const r = { operacija: OP_LABELE[s.o.opTip] || s.o.opTip, masina: imeMasine[s.masinaId] || s.masinaId, start: fmt(s.start), kraj: fmt(s.end) };
                if (s.ceka) r.ceka_prethodnu = OP_LABELE[s.ceka] || s.ceka;
                if (s.pretpostavka) r.pretpostavljen_povratak_iz_stamparije = true;
                if (s.probija) r.probija_rok = "+" + s.kasniDana + " dana";
                return r;
            });
            const zavrsetak = mine.reduce((mx, s) => (s.end > mx ? s.end : mx), mine[0].end);
            // Rok (datum/nedelja isporuke) sa glavnog naloga + da li planirani završetak probija rok.
            const radni = await sve("radni_nalozi");
            const mRok = (radni || []).find((m) => canonRef(m.broj_naloga) === ciljId || T(m.broj_naloga) === ciljId);
            const rokD = mRok ? rokDatumNaloga(mRok) : null;
            const kasni = (rokD && zavrsetak) ? kasnjenjeDana(zavrsetak, rokD) : null;
            return {
                ok: true,
                nalog: ciljId,
                proizvod: mine[0].o.title || null,
                kupac: mine[0].o.customer || null,
                zavrsetak_celog_naloga: fmt(zavrsetak),
                rok: rokD ? isoLokalno(rokD) : null,
                probija_rok: kasni != null && kasni > 0,
                kasni_dana: (kasni != null && kasni > 0) ? kasni : 0,
                operacije,
                napomena: "Termini se računaju u letu iz plana (2 smene/dan, subota 1 smena, vikend stoji; štampa i eksterno lakiranje čekaju „stiglo iz štamparije\"). Rok se čita sa glavnog naloga (datum ili nedelja isporuke). Isti proračun kao vizuelni Plan proizvodnje.",
            };
        },
    },

    proceni_vreme_naloga: {
        cita: true,
        opis: "Proceni koliko traje jedan nalog na mašini/mašinama: matična rolna (metri ÷ broj traka) pa setup + metri ÷ brzina. Koristi kad korisnik pita 'koliko traje', 'stigne li do roka', 'na kojoj mašini je najbrže'.",
        ulaz: {
            broj_naloga: { type: "string", description: "Broj operativnog naloga, npr. MP-2026-0001-STAMPA" },
            masina: { type: "string", description: "Opciono: konkretna mašina; bez toga računa na svim mašinama odgovarajuće grupe" },
        },
        async izvrsi(a) {
            const broj = T(a.broj_naloga);
            const ops = await sve("operativni_nalozi");
            const o = ops.find((x) => T(x.broj_naloga || x.broj) === broj) || ops.find((x) => T(x.broj_naloga || x.broj).indexOf(broj) === 0);
            if (!o) return { ok: false, poruka: "Ne nalazim operativni nalog " + broj + "." };
            const metri = metriZaMasinu(o, opKljuc(o));
            if (!metri) return { ok: false, poruka: "Nalog " + broj + " nema količinu (metre) — proveri templejt/order_data.", metri_masine: 0 };
            const masine = await loadMachines();
            const tip = T(o.tip_naloga || o.vrsta).toLowerCase();
            const grupa = /stamp|štamp/.test(tip) ? "stampa" : /rez|perf/.test(tip) ? "rezanje" : /kaš|kas/.test(tip) ? "kasiranje" : /kes/.test(tip) ? "kese" : /špul|spul/.test(tip) ? "spulne" : "";
            let kandidati = Array.isArray(masine) ? masine : [];
            if (a.masina) { const m = _nadjiMasinu(kandidati, a.masina); kandidati = m ? [m] : []; }
            else if (grupa) kandidati = kandidati.filter((m) => T(m.type) === grupa);
            const procene = kandidati.map((m) => ({ masina: m.name, status: m.status, brzina_m_min: N(m.speed), setup_min: N(m.setupMin), procena_min: procenaMinNaMasini(m, metri) }))
                .filter((x) => x.procena_min > 0).sort((x, y) => x.procena_min - y.procena_min);
            return { broj, metri_masine: metri, formula: "setup + metri ÷ brzina (m/min)", procene };
        },
    },

    rasporedi_nalog: {
        cita: false,
        opis: "Stavlja nalog u red čekanja mašine u Planu proizvodnje (isto kao drag/drop u planeru). MENJA PLAN — traži potvrdu. Opciona pozicija u redu (1 = prvi).",
        ulaz: {
            broj_naloga: { type: "string", description: "Broj operativnog naloga, npr. MP-2026-0001-PERFORACIJA_REZANJE" },
            masina: { type: "string", description: "Ime ili šifra mašine, npr. 'Rezač 3', 'Milinković', 'ST-01'" },
            pozicija: { type: "number", description: "Opciono: mesto u redu (1 = prvi); bez toga ide na kraj" },
        },
        opisPlana: (a) => "RASPOREDI " + (a.broj_naloga || "?") + " na mašinu " + (a.masina || "?") + (a.pozicija ? " (pozicija " + a.pozicija + ")" : " (na kraj reda)"),
        async izvrsi(a) {
            const broj = T(a.broj_naloga);
            const masine = await loadMachines();
            const m = _nadjiMasinu(Array.isArray(masine) ? masine : [], a.masina);
            if (!m) return { ok: false, poruka: "Ne nalazim mašinu '" + T(a.masina) + "'." };
            if (T(m.status) !== "aktivna") return { ok: false, poruka: "Mašina " + m.name + " nije aktivna (status: " + T(m.status) + ")." };
            const ops = await sve("operativni_nalozi");
            const o = ops.find((x) => T(x.broj_naloga || x.broj) === broj);
            if (!o) return { ok: false, poruka: "Ne nalazim operativni nalog " + broj + "." };
            const plan = (await loadProductionPlan()) || {};
            const next = { ...plan };
            for (const k of Object.keys(next)) next[k] = (next[k] || []).filter((id) => id !== broj);
            const red = [...(next[m.id] || [])];
            const poz = N(a.pozicija);
            if (poz >= 1 && poz <= red.length) red.splice(poz - 1, 0, broj); else red.push(broj);
            next[m.id] = red;
            await saveProductionPlan(next);
            try { await logTrace("order_moved_to_machine", { orderId: broj, machineId: m.id, machine: m.name, izvor: "AI agent" }); } catch (e) { }
            const metri = metriZaMasinu(o, opKljuc(o));
            const min = procenaMinNaMasini(m, metri);
            const blok = nadjiBlokadu(canonRef(broj), opKljuc(o), mapaOperacija(ops));
            return { ok: true, poruka: "Nalog " + broj + " raspoređen na " + m.name + " — pozicija " + (red.indexOf(broj) + 1) + " od " + red.length + (min ? ", procena ≈" + min + " min (" + metri + " m)" : "") + "." + (blok ? " UPOZORENJE: prethodna operacija (" + (OP_LABELE[blok] || blok) + ") još nije završena — ne startovati pre nje." : "") };
        },
    },

    skini_nalog_sa_plana: {
        cita: false,
        opis: "Skida nalog sa svih mašina u Planu proizvodnje. MENJA PLAN — traži potvrdu.",
        ulaz: { broj_naloga: { type: "string", description: "Broj operativnog naloga" } },
        opisPlana: (a) => "SKINI " + (a.broj_naloga || "?") + " sa plana mašina",
        async izvrsi(a) {
            const broj = T(a.broj_naloga);
            const plan = (await loadProductionPlan()) || {};
            let bio = false;
            const next = { ...plan };
            for (const k of Object.keys(next)) { const pre = (next[k] || []).length; next[k] = (next[k] || []).filter((id) => id !== broj); if (next[k].length !== pre) bio = true; }
            if (!bio) return { ok: false, poruka: "Nalog " + broj + " nije ni bio na planu." };
            await saveProductionPlan(next);
            try { await logTrace("order_removed_from_plan", { orderId: broj, izvor: "AI agent" }); } catch (e) { }
            return { ok: true, poruka: "Nalog " + broj + " skinut sa plana mašina." };
        },
    },

    analiza_vremena_masina: {
        cita: true,
        opis: "Poredi PLANIRANO (setup + metri ÷ brzina) i STVARNO vreme završenih operacija (iz START/ZAVRŠI pečata radnika) po mašini, i predlaže korigovanu brzinu mašine. Koristi kad korisnik pita koliko su procene tačne ili zašto mašina kasni.",
        ulaz: { masina: { type: "string", description: "Opciono: samo jedna mašina" } },
        async izvrsi(a) {
            const [masine, plan] = await Promise.all([loadMachines(), loadProductionPlan()]);
            const ops = await sve("operativni_nalozi");
            const masinaZaBroj = {};
            Object.entries(plan || {}).forEach(([mid, ids]) => (ids || []).forEach((id) => { masinaZaBroj[id] = mid; }));
            const poId = {}; (Array.isArray(masine) ? masine : []).forEach((m) => { poId[m.id] = m; });
            const rez = {};
            ops.filter((o) => /^zavr/i.test(T(o.status)) && stvarnoMin(o) > 0).forEach((o) => {
                const broj = T(o.broj_naloga || o.broj);
                const m = poId[masinaZaBroj[broj]] || (o.masina ? (Array.isArray(masine) ? masine : []).find((x) => BEZKV(x.name) === BEZKV(o.masina)) : null);
                if (!m) return;
                if (a && a.masina && !_nadjiMasinu([m], a.masina)) return;
                const metri = metriZaMasinu(o, opKljuc(o));
                const stv = stvarnoMin(o);
                const proc = procenaMinNaMasini(m, metri);
                const g = (rez[m.id] = rez[m.id] || { masina: m.name, brzina_trenutna: N(m.speed), setup_min: N(m.setupMin), naloga: 0, ukupno_metri: 0, ukupno_stvarno_min: 0, ukupno_procena_min: 0, primeri: [] });
                g.naloga++; g.ukupno_metri += metri; g.ukupno_stvarno_min += stv; g.ukupno_procena_min += proc;
                if (g.primeri.length < 5) g.primeri.push({ broj, metri, procena_min: proc, stvarno_min: stv });
            });
            const lista = Object.values(rez).map((g) => {
                const cistoRadno = g.ukupno_stvarno_min - g.naloga * g.setup_min;
                const efektivna = cistoRadno > 0 ? Math.round(g.ukupno_metri / cistoRadno) : 0;
                return { ...g, odstupanje_pct: g.ukupno_procena_min > 0 ? Math.round((g.ukupno_stvarno_min / g.ukupno_procena_min - 1) * 100) : null, predlog_brzine_m_min: efektivna || null };
            });
            if (!lista.length) return { ok: true, poruka: "Još nema završenih operacija sa START/ZAVRŠI pečatima — čim radnici završe par naloga preko QR-a, analiza se puni sama.", masine: [] };
            return { ok: true, masine: lista, napomena: "predlog_brzine = metri ÷ (stvarno − setup). Brzinu menjaš na kartici mašine (Uredi) u Planu proizvodnje." };
        },
    },

    ucinak_radnika: {
        cita: true,
        opis: "Učinak radnika iz ZAVRŠENIH operacija (operativni_nalozi) + zastoja (nalog_zastoji): broj završenih faza, urađena količina (m), radno vreme (min) i efikasnost = rad/(rad+zastoji). Koristi za: ko je najviše uradio, koliko je neko završio, efikasnost po radniku.",
        ulaz: {
            radnik: { type: "string", description: "Opciono: samo jedan radnik (deo imena)." },
            dana: { type: "number", description: "Opciono: period unazad u danima (npr. 30). Bez toga — sve." },
        },
        async izvrsi({ radnik, dana } = {}) {
            const ops = await sve("operativni_nalozi");
            let zastoji = [];
            try { zastoji = await sve("nalog_zastoji"); } catch (e) { zastoji = []; }
            const odKad = dana ? Date.now() - N(dana) * 86400000 : null;
            const uPeriodu = (ts) => !odKad || (ts && new Date(ts).getTime() >= odKad);
            const map = {};
            const g0 = (ime) => (map[ime] = map[ime] || { radnik: ime, zavrseno: 0, kolicina_m: 0, radno_min: 0, zastoj_min: 0, masine: {} });
            ops.filter((o) => /^zavr/i.test(T(o.status))).forEach((o) => {
                if (!uPeriodu(o.stop_ts || o.start_ts || o.created_at)) return;
                const ime = T(o.radnik) || "Ručno / bez radnika";
                if (radnik && !BEZKV(ime).includes(BEZKV(radnik))) return;
                const g = g0(ime);
                g.zavrseno++; g.kolicina_m += N(o.uradjeno); g.radno_min += stvarnoMin(o);
                if (o.masina) g.masine[T(o.masina)] = (g.masine[T(o.masina)] || 0) + 1;
            });
            (Array.isArray(zastoji) ? zastoji : []).forEach((z) => {
                if (!uPeriodu(z.start_ts || z.created_at)) return;
                const ime = T(z.radnik || z.radnik_ime); if (!ime) return;
                if (radnik && !BEZKV(ime).includes(BEZKV(radnik))) return;
                g0(ime).zastoj_min += N(z.trajanje_min);
            });
            const lista = Object.values(map).map((g) => {
                const rad = Math.max(0, Math.round(g.radno_min - g.zastoj_min));
                const gross = rad + Math.round(g.zastoj_min);
                return {
                    radnik: g.radnik, zavrseno_faza: g.zavrseno, kolicina_m: Math.round(g.kolicina_m),
                    radno_min: Math.round(g.radno_min), zastoj_min: Math.round(g.zastoj_min),
                    efikasnost_pct: gross > 0 ? Math.min(100, Math.round((rad / gross) * 100)) : null,
                    masina: Object.entries(g.masine).sort((a, b) => b[1] - a[1]).map(([m]) => m)[0] || "—",
                };
            }).sort((a, b) => b.zavrseno_faza - a.zavrseno_faza || b.kolicina_m - a.kolicina_m);
            if (!lista.length) return { ok: true, poruka: "Nema završenih operacija" + (dana ? " u zadnjih " + dana + " dana" : "") + " (radnici se pune čim završe operaciju preko QR START/ZAVRŠI).", radnici: [] };
            return { ok: true, period_dana: dana || "sve", radnici: lista };
        },
    },

    dnevni_ucinak: {
        cita: true,
        opis: "DNEVNI IZVEŠTAJ po radniku: koliko je KO za jedan dan ZAVRŠIO operacija i na koliko RAZLIČITIH naloga, urađena količina (m) i VREDNOST naloga na kojima je radio (€). Podrazumevano danas; može i za zadati datum. Koristi za: 'ko je danas koliko uradio', 'dnevni izveštaj radnika', 'koliko vrednosti je danas odrađeno', 'ko je najviše uradio danas'.",
        ulaz: { datum: { type: "string", description: "YYYY-MM-DD (podrazumevano današnji dan)." } },
        async izvrsi(a) {
            const ops = await sve("operativni_nalozi");
            const radni = await sve("radni_nalozi");
            const rnPoId = {}, rnPoBroj = {};
            (radni || []).forEach((m) => { rnPoId[m.id] = m; const k = canonRef(m.broj_naloga); if (k) rnPoBroj[k] = m; });
            const cilj = (T(a.datum) && parseDatum(a.datum)) || new Date();
            const dstr = isoLokalno(cilj);
            const istiDan = (ts) => { const d = parseDatum(ts); return !!d && isoLokalno(d) === dstr; };
            const map = {};
            const g0 = (ime) => (map[ime] = map[ime] || { radnik: ime, operacija: 0, nalozi: new Set(), vrednosti: new Set(), kolicina_m: 0, vrednost: 0 });
            (ops || []).forEach((o) => {
                if (!/^zavr/i.test(T(o.status))) return;
                if (!istiDan(o.stop_ts || o.zavrseno_ts || o.updated_at || o.created_at)) return;
                const ime = T(o.radnik) || "Ručno / bez radnika";
                const g = g0(ime);
                g.operacija++; g.kolicina_m += N(o.uradjeno);
                const rn = rnPoId[o.glavni_nalog_id] || rnPoBroj[canonRef(o.broj_naloga || o.broj)];
                const kljuc = rn ? "RN" + rn.id : canonRef(o.broj_naloga || o.broj);
                g.nalozi.add(kljuc);
                if (rn && !g.vrednosti.has(rn.id)) { g.vrednosti.add(rn.id); g.vrednost += vrednostNalogaRN(rn); }
            });
            const lista = Object.values(map).map((g) => ({
                radnik: g.radnik, zavrseno_operacija: g.operacija, razlicitih_naloga: g.nalozi.size,
                kolicina_m: Math.round(g.kolicina_m), vrednost_eur: Math.round(g.vrednost),
            })).sort((x, y) => y.vrednost_eur - x.vrednost_eur || y.zavrseno_operacija - x.zavrseno_operacija);
            if (!lista.length) return { ok: true, datum: dstr, poruka: "Nema završenih operacija za " + dstr + " (radnici se pune čim završe operaciju preko QR START/ZAVRŠI).", radnici: [] };
            const uk = lista.reduce((s, x) => ({ op: s.op + x.zavrseno_operacija, v: s.v + x.vrednost_eur }), { op: 0, v: 0 });
            return {
                ok: true, datum: dstr,
                ukupno_operacija: uk.op, ukupno_vrednost_eur: uk.v,
                radnici: lista,
                napomena: "Datum = kad je operacija ZAVRŠENA (stop_ts). 'Vrednost' je vrednost naloga na kojima je radnik radio tog dana; ako su dva radnika radila isti nalog, vrednost se broji kod oba (nije podela prihoda).",
            };
        },
    },

    zastoji: {
        cita: true,
        opis: "Pregled zastoja (nalog_zastoji): ukupno zastoja i minuta, po mašini i po razlogu. Koristi za: koliko je bilo zastoja, koja mašina najviše stoji, glavni razlozi.",
        ulaz: {
            dana: { type: "number", description: "Opciono: period unazad u danima." },
            masina: { type: "string", description: "Opciono: samo jedna mašina (deo imena)." },
        },
        async izvrsi({ dana, masina } = {}) {
            let z = [];
            try { z = await sve("nalog_zastoji"); } catch (e) { return { ok: true, poruka: "Tabela nalog_zastoji nije dostupna ili je prazna.", zastoji: [] }; }
            const odKad = dana ? Date.now() - N(dana) * 86400000 : null;
            const filt = (Array.isArray(z) ? z : []).filter((x) => {
                const kada = x.start_ts || x.created_at;
                if (odKad && !(kada && new Date(kada).getTime() >= odKad)) return false;
                if (masina && !BEZKV(T(x.masina || x.masina_naziv)).includes(BEZKV(masina))) return false;
                return true;
            });
            const poMasini = {}, poRazlogu = {}; let ukMin = 0;
            filt.forEach((x) => {
                const m = T(x.masina || x.masina_naziv) || "—";
                const r = T(x.razlog || x.kategorija || x.opis) || "Nepoznato";
                const min = N(x.trajanje_min); ukMin += min;
                (poMasini[m] = poMasini[m] || { masina: m, broj: 0, min: 0 }); poMasini[m].broj++; poMasini[m].min += min;
                (poRazlogu[r] = poRazlogu[r] || { razlog: r, broj: 0, min: 0 }); poRazlogu[r].broj++; poRazlogu[r].min += min;
            });
            const srt = (o) => Object.values(o).map((x) => ({ ...x, min: Math.round(x.min) })).sort((a, b) => b.min - a.min);
            return {
                ok: true, period_dana: dana || "sve",
                ukupno_zastoja: filt.length, ukupno_min: Math.round(ukMin),
                po_masini: srt(poMasini).slice(0, 15), po_razlogu: srt(poRazlogu).slice(0, 15),
            };
        },
    },

    analiza_proizvodnje: {
        cita: true,
        opis: "MENADŽERSKA ANALIZA proizvodnje na jednom mestu: spaja OTPAD/potrošnju, ZASTOJE (koja mašina/razlog najviše stoji), KAŠNJENJA (nalozi koji probijaju rok), TAČNOST PROCENA (plan vs stvarno vreme po mašini), UČINAK radnika i ALARME ZALIHA (potrošni materijal ispod minimuma). Vraća rangirane NALAZE + predloge za poboljšanje i smanjenje gubitaka. Koristi kad korisnik traži da se analizira proizvodnja, gde se gubi, šta da se poboljša, kako smanjiti otpad/zastoje/kašnjenja, ili traži „presek kao menadžer proizvodnje“.",
        ulaz: {
            dana: { type: "number", description: "Period unazad za otpad/zastoje/radnike (podrazumevano 30)." },
            fokus: { type: "string", description: "Opciono: otpad | zastoji | rokovi | tacnost | radnici | zalihe | sve (podrazumevano sve)." },
        },
        async izvrsi(a) {
            const dana = N(a.dana) || 30;
            const fokus = BEZKV(a.fokus || "sve");
            const hoces = (k) => !fokus || fokus === "sve" || fokus.includes(k);
            const bezno = async (p) => { try { return await p; } catch (e) { return { greska: e && e.message || String(e) }; } };
            const detalji = {};
            const nalazi = [];
            const dodaj = (vaznost, oblast, nalaz, predlog) => nalazi.push({ vaznost, oblast, nalaz, predlog: predlog || null });

            // 1) KAŠNJENJA / ROKOVI
            if (hoces("rok")) {
                const r = await bezno(ALATI.rokovi_naloga.izvrsi({}));
                detalji.rokovi = r;
                const pr = (r && r.probijaju_rok) || [];
                if (pr.length) {
                    const naj = pr[0];
                    dodaj(10, "Rokovi", `${pr.length} nalog(a) probija rok. Najgori: ${naj.proizvod || naj.nalog} (+${naj.kasni_dana} dana).`,
                        "Preraspodeli red na mašinama (hitne prvo), ili razdvoji veliki nalog; proveri čeka li materijal/štampariju.");
                }
            }
            // 2) ZASTOJI
            if (hoces("zastoj")) {
                const z = await bezno(ALATI.zastoji.izvrsi({ dana }));
                detalji.zastoji = z;
                if (z && z.ukupno_min) {
                    const m = (z.po_masini || [])[0], razlog = (z.po_razlogu || [])[0];
                    dodaj(9, "Zastoji", `Ukupno ${Math.round(z.ukupno_min)} min zastoja (${z.ukupno_zastoja} zastoja) za ${dana} dana.`
                        + (m ? ` Najviše stoji: ${m.masina || m.kljuc || m.ime} (${Math.round(m.min || m.minuta || 0)} min).` : "")
                        + (razlog ? ` Glavni razlog: ${razlog.razlog || razlog.kljuc || razlog.ime}.` : ""),
                        "Napadni glavni razlog zastoja (najčešće setup/čekanje materijala/kvar) — to je najjeftiniji dobitak kapaciteta.");
                }
            }
            // 3) OTPAD / POTROŠNJA
            if (hoces("otpad")) {
                const o = await bezno(ALATI.analiza_otpada.izvrsi({ dana }));
                detalji.otpad = o;
                if (o && (o.ukupno_otpad_m || o.ukupno_skart_m || o.ukupno_utroseno_m)) {
                    const ot = N(o.ukupno_otpad_m || o.ukupno_skart_m);
                    const ut = N(o.ukupno_utroseno_m);
                    const pct = ut > 0 && ot > 0 ? Math.round((ot / ut) * 100) : null;
                    dodaj(8, "Otpad", `Za ${dana} dana utrošeno ~${Math.round(ut)} m` + (ot ? `, otpad ~${Math.round(ot)} m${pct != null ? ` (${pct}%)` : ""}.` : "."),
                        "Pogledaj naloge sa najvećom potrošnjom i širine matičnih rolni — formatiranje na tačnu širinu smanjuje ivični otpad.");
                }
            }
            // 4) TAČNOST PROCENA (plan vs stvarno)
            if (hoces("tacn")) {
                const t = await bezno(ALATI.analiza_vremena_masina.izvrsi({}));
                detalji.tacnost = t;
                const masine = (t && t.masine) || [];
                const odstupa = masine.filter((m) => m.odstupanje_pct != null && Math.abs(m.odstupanje_pct) >= 15)
                    .sort((x, y) => Math.abs(y.odstupanje_pct) - Math.abs(x.odstupanje_pct));
                if (odstupa.length) {
                    const m = odstupa[0];
                    dodaj(6, "Tačnost procena", `Procene vremena odstupaju na ${odstupa.length} mašin(a). Najviše: ${m.masina} (${m.odstupanje_pct > 0 ? "+" : ""}${m.odstupanje_pct}%).`,
                        `Podesi brzinu mašine ${m.masina}${m.predlog_brzine_m_min ? ` na ~${m.predlog_brzine_m_min} m/min` : ""} da plan proizvodnje bude realan.`);
                }
            }
            // 5) UČINAK RADNIKA
            if (hoces("radnic") || hoces("radnik")) {
                const u = await bezno(ALATI.ucinak_radnika.izvrsi({ dana }));
                detalji.radnici = u;
            }
            // 6) ALARMI ZALIHA (potrošni materijal)
            if (hoces("zalih")) {
                const p = await bezno(ALATI.potrosni_materijal.izvrsi({ samo_alarm: true }));
                detalji.zalihe_potrosni = p;
                if (p && p.nadjeno) dodaj(7, "Zalihe", `${p.nadjeno} potrošnih artikala ispod minimuma — treba naručiti.`,
                    "Naruči na vreme da zastoj ne nastane zbog nedostatka hilzni/kutija/etiketa.");
            }

            nalazi.sort((x, y) => y.vaznost - x.vaznost);
            return {
                period_dana: dana,
                fokus: fokus || "sve",
                broj_nalaza: nalazi.length,
                nalazi: nalazi.length ? nalazi : [{ vaznost: 0, oblast: "Sve", nalaz: "Nema upadljivih problema u izabranom periodu/fokusu.", predlog: null }],
                detalji,
                uputstvo_za_ai: "Na osnovu `nalazi` daj kratak menadžerski presek: 2–4 najveća problema, svaki sa konkretnim predlogom i očekivanim efektom. Budi konkretan (koji nalog, koja mašina, koliko). Ako treba dublje, pozovi ciljani alat (analiza_otpada, zastoji, analiza_vremena_masina, potrosnja_materijala, rokovi_naloga).",
            };
        },
    },

    // ─────────────────────────────────────────────────────────────────────
    // CRM PRODAJE — lead-ovi, pipeline, outreach (AI kao menadžer prodaje)
    // ─────────────────────────────────────────────────────────────────────
    lista_leadova: {
        cita: true,
        opis: "Spisak lead-ova / kupaca iz CRM-a prodaje. Filtrira po statusu, segmentu, zemlji ili slobodnoj reči (firma, kontakt, delatnost). Koristi za: „koje lead-ove imam“, „ko je u pregovorima“, „kupci iz Nemačke“, „nađi firmu X“, „ima li lead-ova za trake za koverte“.",
        ulaz: {
            status: { type: "string", description: "nov | kontaktiran | zainteresovan | ponuda_poslata | pregovori | kupac | odbijen | mrtav" },
            segment: { type: "string", description: "koverte_trake | ambalaza_hrana | hemija | petfood | kozmetika | poljoprivreda | release_liner | ostalo" },
            zemlja: { type: "string", description: "Deo naziva zemlje (Srbija, Nemačka…)" },
            trazi: { type: "string", description: "Deo naziva firme / kontakta / delatnosti / napomene." },
            koliko: { type: "number", description: "Koliko (podrazumevano 40)." },
        },
        async izvrsi(a) {
            const { data, error } = await supabase.from("prodaja_lead").select("*").order("id", { ascending: false }).limit(5000);
            if (error) {
                if (error.code === "42P01" || /does not exist|relation|schema cache/i.test(error.message || "")) return { nadjeno: 0, napomena: "CRM prodaje još nije postavljen u bazi (pokreni prodaja_crm_setup.sql)." };
                return { greska: "prodaja_lead: " + error.message };
            }
            let red = data || [];
            if (T(a.status)) red = red.filter((r) => BEZKV(r.status) === BEZKV(a.status));
            if (T(a.segment)) red = red.filter((r) => BEZKV(r.segment).includes(BEZKV(a.segment)));
            if (T(a.zemlja)) red = red.filter((r) => BEZKV(r.zemlja).includes(BEZKV(a.zemlja)));
            if (T(a.trazi)) red = red.filter((r) => sadrziSveReci([r.firma, r.kontakt_osoba, r.delatnost, r.email, r.web, r.proizvod_interes, r.napomena].filter(Boolean).join(" "), a.trazi));
            return {
                nadjeno: red.length,
                leadovi: red.slice(0, N(a.koliko) || 40).map((r) => ({
                    id: r.id, firma: r.firma, segment: r.segment || null, zemlja: r.zemlja || null, grad: r.grad || null,
                    status: r.status || "nov", potencijal: N(r.potencijal) || null,
                    proizvod_interes: r.proizvod_interes || null,
                    kontakt: [r.kontakt_osoba, r.email, r.telefon].filter(Boolean).join(" · ") || null,
                    web: r.web || null,
                    sledeca_akcija: r.sledeca_akcija || null, sledeca_akcija_datum: r.sledeca_akcija_datum || null,
                    zasto_lead: r.zasto_lead || null, napomena: r.napomena || null,
                })),
            };
        },
    },

    pipeline_prodaje: {
        cita: true,
        opis: "PRODAJNI PRESEK (pipeline): koliko lead-ova po fazi, KOGA DANAS treba kontaktirati (sledeća akcija je za danas ili ranije), ko ČEKA ODGOVOR (kontaktiran / poslata ponuda), i konverzija. Koristi za „šta danas u prodaji“, „koga da zovem/pišem“, „kako stoji pipeline“, „koliko je u pregovorima“.",
        ulaz: {},
        async izvrsi() {
            const { data, error } = await supabase.from("prodaja_lead").select("*").limit(5000);
            if (error) {
                if (error.code === "42P01" || /does not exist|relation|schema cache/i.test(error.message || "")) return { napomena: "CRM prodaje još nije postavljen u bazi (pokreni prodaja_crm_setup.sql)." };
                return { greska: "prodaja_lead: " + error.message };
            }
            const red = data || [];
            const danas = new Date(); danas.setHours(23, 59, 59, 999);
            const mrtvi = (s) => /kupac|odbij|mrtav/i.test(T(s));
            const po_statusu = {};
            red.forEach((r) => { const s = T(r.status) || "nov"; po_statusu[s] = (po_statusu[s] || 0) + 1; });
            const zaKontakt = red.filter((r) => !mrtvi(r.status) && r.sledeca_akcija_datum && new Date(r.sledeca_akcija_datum) <= danas)
                .sort((x, y) => new Date(x.sledeca_akcija_datum) - new Date(y.sledeca_akcija_datum))
                .slice(0, 30).map((r) => ({ id: r.id, firma: r.firma, status: r.status, akcija: r.sledeca_akcija || "—", rok: r.sledeca_akcija_datum }));
            const cekaOdgovor = red.filter((r) => /kontaktiran|ponuda_poslata/i.test(T(r.status)))
                .sort((x, y) => new Date(x.poslednji_kontakt || 0) - new Date(y.poslednji_kontakt || 0))
                .slice(0, 30).map((r) => ({ id: r.id, firma: r.firma, status: r.status, poslednji_kontakt: r.poslednji_kontakt ? String(r.poslednji_kontakt).slice(0, 10) : null }));
            const kupci = red.filter((r) => /kupac/i.test(T(r.status))).length;
            const konv = red.length ? Math.round((kupci / red.length) * 100) : 0;
            return {
                ukupno_leadova: red.length,
                po_statusu,
                za_kontakt_danas: { broj: zaKontakt.length, lista: zaKontakt },
                ceka_odgovor: { broj: cekaOdgovor.length, lista: cekaOdgovor },
                kupci, konverzija_pct: konv,
                uputstvo_za_ai: "Daj kratak presek: koga danas kontaktirati (prioritet), ko čeka odgovor (predloži follow-up), i gde je uska grla u pipeline-u. Za pisanje mejla pozovi pripremi_outreach.",
            };
        },
    },

    dodaj_lead: {
        cita: false,
        opis: "Dodaje NOV lead/kupca u CRM prodaje. MENJA BAZU — traži potvrdu.",
        ulaz: {
            firma: { type: "string", description: "Naziv firme (obavezno)." },
            segment: { type: "string", description: "koverte_trake | ambalaza_hrana | hemija | petfood | kozmetika | poljoprivreda | release_liner | ostalo" },
            delatnost: { type: "string", description: "Čime se firma bavi." },
            zemlja: { type: "string" }, grad: { type: "string" }, web: { type: "string" },
            kontakt_osoba: { type: "string" }, email: { type: "string" }, telefon: { type: "string" },
            proizvod_interes: { type: "string", description: "Koji NAŠ proizvod mu treba (folija, kese, trake za koverte, špulne…)." },
            izvor: { type: "string", description: "web | uvoz | preporuka | sajam | postojeci_kupac" },
            potencijal: { type: "number", description: "1..5" },
            zasto_lead: { type: "string", description: "Zašto je dobar lead (obrazloženje)." },
            sledeca_akcija: { type: "string" }, sledeca_akcija_datum: { type: "string", description: "YYYY-MM-DD" },
            napomena: { type: "string" },
        },
        opisPlana: (a) => `Dodaj lead: ${T(a.firma)}${T(a.zemlja) ? " (" + T(a.zemlja) + ")" : ""}`,
        async izvrsi(a) {
            if (!T(a.firma)) return { ok: false, poruka: "Naziv firme je obavezan." };
            const red = {
                firma: T(a.firma), segment: T(a.segment) || null, delatnost: T(a.delatnost) || null,
                zemlja: T(a.zemlja) || null, grad: T(a.grad) || null, web: T(a.web) || null,
                kontakt_osoba: T(a.kontakt_osoba) || null, email: T(a.email) || null, telefon: T(a.telefon) || null,
                proizvod_interes: T(a.proizvod_interes) || null, izvor: T(a.izvor) || "web",
                potencijal: N(a.potencijal) || null, zasto_lead: T(a.zasto_lead) || null,
                status: "nov", sledeca_akcija: T(a.sledeca_akcija) || null,
                sledeca_akcija_datum: T(a.sledeca_akcija_datum) || null, napomena: T(a.napomena) || null, kreirao: "AI",
            };
            const { data, error } = await insertOtporno("prodaja_lead", red);
            if (error) return { ok: false, poruka: "Lead nije dodat: " + (error.message || error) };
            return { ok: true, poruka: "Dodat lead: " + red.firma, id: data && data.id };
        },
    },

    uvezi_leadove: {
        cita: false,
        opis: "Uvozi VIŠE lead-ova odjednom (iz istraživanja/liste). MENJA BAZU — traži potvrdu. Preskače firme koje već postoje u bazi (po nazivu).",
        ulaz: {
            leadovi: {
                type: "array", description: "Niz lead-ova.",
                items: { type: "object", properties: {
                    firma: { type: "string" }, segment: { type: "string" }, delatnost: { type: "string" },
                    zemlja: { type: "string" }, grad: { type: "string" }, web: { type: "string" },
                    kontakt_osoba: { type: "string" }, email: { type: "string" }, telefon: { type: "string" },
                    proizvod_interes: { type: "string" }, potencijal: { type: "number" }, zasto_lead: { type: "string" },
                }, required: ["firma"] },
            },
        },
        opisPlana: (a) => `Uvezi ${(a.leadovi || []).length} lead-ova u CRM prodaje`,
        async izvrsi(a) {
            const ulaz = Array.isArray(a.leadovi) ? a.leadovi : [];
            if (!ulaz.length) return { ok: false, poruka: "Lista lead-ova je prazna." };
            const { data: post } = await supabase.from("prodaja_lead").select("firma").limit(5000);
            const postoje = new Set((post || []).map((r) => BEZKV(r.firma)));
            let dodato = 0, preskoceno = 0; const greske = [];
            for (const L of ulaz) {
                const firma = T(L.firma); if (!firma) { continue; }
                if (postoje.has(BEZKV(firma))) { preskoceno++; continue; }
                const red = {
                    firma, segment: T(L.segment) || null, delatnost: T(L.delatnost) || null,
                    zemlja: T(L.zemlja) || null, grad: T(L.grad) || null, web: T(L.web) || null,
                    kontakt_osoba: T(L.kontakt_osoba) || null, email: T(L.email) || null, telefon: T(L.telefon) || null,
                    proizvod_interes: T(L.proizvod_interes) || null, potencijal: N(L.potencijal) || null,
                    zasto_lead: T(L.zasto_lead) || null, izvor: "web", status: "nov", kreirao: "AI",
                };
                const { error } = await insertOtporno("prodaja_lead", red);
                if (error) greske.push(firma + ": " + (error.message || error));
                else { dodato++; postoje.add(BEZKV(firma)); }
            }
            return { ok: true, dodato, preskoceno_duplikata: preskoceno, greske: greske.slice(0, 10), poruka: `Uvezeno ${dodato}, preskočeno (duplikat) ${preskoceno}.` };
        },
    },

    azuriraj_lead: {
        cita: false,
        opis: "Ažurira lead u CRM-u (status, sledeća akcija, potencijal, kontakt) i upisuje interakciju u istoriju. MENJA BAZU — traži potvrdu. Koristi kad je lead kontaktiran, odgovorio, poslata ponuda, postao kupac ili odbio.",
        ulaz: {
            firma_ili_id: { type: "string", description: "ID lead-a ili naziv firme." },
            status: { type: "string", description: "nov | kontaktiran | zainteresovan | ponuda_poslata | pregovori | kupac | odbijen | mrtav" },
            sledeca_akcija: { type: "string" }, sledeca_akcija_datum: { type: "string", description: "YYYY-MM-DD" },
            potencijal: { type: "number", description: "1..5" },
            kontakt_osoba: { type: "string" }, email: { type: "string" }, telefon: { type: "string" },
            napomena: { type: "string" },
            interakcija_tip: { type: "string", description: "mejl_poslat | odgovor | poziv | sastanak | ponuda | napomena | status_promena" },
            interakcija_sazetak: { type: "string", description: "Šta je rečeno/urađeno (ide u istoriju)." },
        },
        opisPlana: (a) => `Ažuriraj lead ${T(a.firma_ili_id)}${T(a.status) ? " → " + T(a.status) : ""}`,
        async izvrsi(a) {
            const kljuc = T(a.firma_ili_id);
            if (!kljuc) return { ok: false, poruka: "Daj ID ili naziv firme." };
            const { data: svi, error: e0 } = await supabase.from("prodaja_lead").select("*").limit(5000);
            if (e0) return { ok: false, poruka: "prodaja_lead: " + e0.message };
            let lead = null;
            if (/^\d+$/.test(kljuc)) lead = (svi || []).find((r) => String(r.id) === kljuc);
            if (!lead) {
                const pog = (svi || []).filter((r) => BEZKV(r.firma) === BEZKV(kljuc)) ;
                const pog2 = pog.length ? pog : (svi || []).filter((r) => BEZKV(r.firma).includes(BEZKV(kljuc)));
                if (pog2.length > 1) return { ok: false, poruka: "Više firmi odgovara „" + kljuc + "“: " + pog2.slice(0, 8).map((r) => r.firma + " (id " + r.id + ")").join("; ") + ". Daj ID." };
                lead = pog2[0] || null;
            }
            if (!lead) return { ok: false, poruka: "Lead „" + kljuc + "“ nije nađen." };
            const izmene = { updated_at: new Date().toISOString() };
            if (T(a.status)) izmene.status = T(a.status);
            if (T(a.sledeca_akcija)) izmene.sledeca_akcija = T(a.sledeca_akcija);
            if (T(a.sledeca_akcija_datum)) izmene.sledeca_akcija_datum = T(a.sledeca_akcija_datum);
            if (N(a.potencijal)) izmene.potencijal = N(a.potencijal);
            if (T(a.kontakt_osoba)) izmene.kontakt_osoba = T(a.kontakt_osoba);
            if (T(a.email)) izmene.email = T(a.email);
            if (T(a.telefon)) izmene.telefon = T(a.telefon);
            if (T(a.napomena)) izmene.napomena = T(a.napomena);
            const imaInterakciju = T(a.interakcija_tip) || T(a.interakcija_sazetak);
            if (imaInterakciju) izmene.poslednji_kontakt = new Date().toISOString();
            const { error } = await supabase.from("prodaja_lead").update(izmene).eq("id", lead.id);
            if (error) return { ok: false, poruka: "Nije ažurirano: " + error.message };
            if (imaInterakciju) {
                await insertOtporno("prodaja_interakcije", {
                    lead_id: lead.id, firma: lead.firma, tip: T(a.interakcija_tip) || "napomena",
                    sazetak: T(a.interakcija_sazetak) || null, kreirao: "AI",
                });
            }
            return { ok: true, poruka: "Ažuriran lead: " + lead.firma + (izmene.status ? " (" + izmene.status + ")" : ""), id: lead.id };
        },
    },

    pripremi_outreach: {
        cita: true,
        opis: "Priprema sve za pisanje OUTREACH mejla jednom lead-u: podaci o firmi, segment, koji NAŠ proizvod mu odgovara i istorija ranijih kontakata. Ti (AI) onda napiši mejl spreman za slanje — korisnik ga sam šalje. Koristi kad korisnik kaže „napiši mejl za firmu X“, „pripremi prvi kontakt“, „follow-up za Y“.",
        ulaz: {
            firma_ili_id: { type: "string", description: "ID lead-a ili naziv firme." },
            tip: { type: "string", description: "prvi_kontakt | follow_up | odgovor_na_upit (podrazumevano prvi_kontakt)." },
        },
        async izvrsi(a) {
            const kljuc = T(a.firma_ili_id);
            if (!kljuc) return { greska: "Daj ID ili naziv firme." };
            const { data: svi, error } = await supabase.from("prodaja_lead").select("*").limit(5000);
            if (error) {
                if (error.code === "42P01" || /does not exist|relation|schema cache/i.test(error.message || "")) return { napomena: "CRM prodaje još nije postavljen (pokreni prodaja_crm_setup.sql)." };
                return { greska: "prodaja_lead: " + error.message };
            }
            let lead = /^\d+$/.test(kljuc) ? (svi || []).find((r) => String(r.id) === kljuc) : null;
            if (!lead) {
                const pog = (svi || []).filter((r) => BEZKV(r.firma) === BEZKV(kljuc));
                const pog2 = pog.length ? pog : (svi || []).filter((r) => BEZKV(r.firma).includes(BEZKV(kljuc)));
                if (pog2.length > 1) return { vise_pogodaka: pog2.slice(0, 8).map((r) => ({ id: r.id, firma: r.firma })) };
                lead = pog2[0] || null;
            }
            if (!lead) return { greska: "Lead „" + kljuc + "“ nije nađen." };
            const { data: hist } = await supabase.from("prodaja_interakcije").select("*").eq("lead_id", lead.id).order("id", { ascending: false }).limit(20);
            const PROIZVOD_PO_SEGMENTU = {
                koverte_trake: "silikonizirane i crvene trake za koverte (release liner za koverte/kurirske kese)",
                ambalaza_hrana: "fleksibilna ambalaža i kese (štampane folije, doy-pack, laminati)",
                hemija: "fleksibilna ambalaža i kese za kućnu hemiju",
                petfood: "štampane kese i folije za hranu za ljubimce",
                kozmetika: "fleksibilna ambalaža i doy-pack za kozmetiku",
                poljoprivreda: "folije i kese za poljoprivredne proizvode",
                release_liner: "silikonizirani papir / špulne (release liner za etikete i trake)",
            };
            return {
                lead: {
                    id: lead.id, firma: lead.firma, segment: lead.segment || null, delatnost: lead.delatnost || null,
                    zemlja: lead.zemlja || null, kontakt_osoba: lead.kontakt_osoba || null, email: lead.email || null,
                    web: lead.web || null, status: lead.status || "nov", proizvod_interes: lead.proizvod_interes || null,
                    zasto_lead: lead.zasto_lead || null, napomena: lead.napomena || null,
                },
                nas_proizvod_za_njih: lead.proizvod_interes || PROIZVOD_PO_SEGMENTU[BEZKV(lead.segment)] || "fleksibilna ambalaža po potrebi",
                istorija_kontakata: (hist || []).map((h) => ({ tip: h.tip, sazetak: h.sazetak, kada: h.datum ? String(h.datum).slice(0, 10) : (h.created_at ? String(h.created_at).slice(0, 10) : null) })),
                tip_mejla: BEZKV(a.tip) || "prvi_kontakt",
                uputstvo_za_ai: "Napiši KRATAK, poslovni mejl na jeziku firme (srpski za region, engleski/nemački za EU). Prvi kontakt: predstavi MAROPACK (proizvodnja fleksibilne ambalaže, Rakovac/Srbija), poveži se sa njihovom delatnošću, ponudi baš „nas_proizvod_za_njih“, i pozovi na kratak poziv/uzorak. Follow-up: podseti kratko i ljubazno, bez pritiska. NE izmišljaj cene — ponudu pravi tek na njihov upit. Mejl je spreman za kopiranje; korisnik ga sam šalje.",
            };
        },
    },

    sredi_nalog_ref: {
        cita: false,
        opis: "Sanira materijal_stavke: stavke upisane sa nazivom kupca/proizvoda umesto MP broja (duplikat iste rezervacije) dobijaju ispravan MP broj — analiza potrošnje prestaje da duplira metre. MENJA BAZU — traži potvrdu.",
        ulaz: {},
        opisPlana: () => "SREDI nalog_ref u materijal_stavke: stavke pod nazivom → MP broj (upar po rolni i količini)",
        async izvrsi() {
            const stavke = await sve("materijal_stavke");
            const rolnaK = (r) => T(r.qr || r.qr_rolne || r.rolna || r.rolna_id || r.roll_qr || r.rolna_qr);
            const potpis = (r) => (rolnaK(r) || [r.vrsta, r.pod_vrsta, r.oznaka, r.debljina].map((x) => x || "").join("|")) + "::" + N(r.alocirano_m);
            const mpPoPotpisu = {};
            stavke.filter((r) => jeMP(r.nalog_ref)).forEach((r) => { mpPoPotpisu[potpis(r)] = canonRef(r.nalog_ref); });
            let zaIspravku = stavke.filter((r) => r.nalog_ref && !jeMP(r.nalog_ref) && mpPoPotpisu[potpis(r)])
                .map((r) => ({ id: r.id, novi: mpPoPotpisu[potpis(r)] }));
            // Grupni prolaz: duplikat bez rolne/materijala — upar po UKUPNIM metrima i broju stavki grupe.
            const tot = {};
            stavke.forEach((r) => { const k = canonRef(r.nalog_ref) || "—"; const t = (tot[k] = tot[k] || { mp: jeMP(r.nalog_ref), plan: 0, cnt: 0 }); t.plan += N(r.alocirano_m); t.cnt++; });
            const vecIde = new Set(zaIspravku.map((x) => x.id));
            Object.entries(tot).forEach(([k, t]) => {
                if (t.mp) return;
                const par = Object.entries(tot).find(([k2, t2]) => t2.mp && t2.cnt === t.cnt && Math.abs(t2.plan - t.plan) <= 1);
                if (!par) return;
                stavke.filter((r) => (canonRef(r.nalog_ref) || "—") === k && !vecIde.has(r.id))
                    .forEach((r) => { zaIspravku.push({ id: r.id, novi: par[0] }); vecIde.add(r.id); });
            });
            if (!zaIspravku.length) return { ok: true, poruka: "Nema stavki za sanaciju — sve sa nazivom umesto MP broja ili nemaju MP para, ili ih nema." };
            let ispravljeno = 0; const greske = [];
            for (const x of zaIspravku) {
                const { error } = await supabase.from("materijal_stavke").update({ nalog_ref: x.novi }).eq("id", x.id);
                if (error) greske.push(error.message); else ispravljeno++;
            }
            ocistiKes();
            return { ok: ispravljeno > 0, poruka: "Ispravljeno " + ispravljeno + " od " + zaIspravku.length + " stavki (naziv → MP broj)." + (greske.length ? " Greške: " + greske.slice(0, 3).join("; ") : "") };
        },
    },

    upisi_izdato_zavrsenih: {
        cita: false,
        opis: "Naknadno upisuje izdavanje materijala za VEĆ ZAVRŠENE operacije MATERIJAL: stavkama tih naloga postavlja izdato_m = alocirano_m (samo gde je 0) i status 'izdato'. Koristi kad Analiza potrošnje pokazuje Izdato 0 m iako je materijal odavno izdat (operacije završene pre uvođenja automatskog upisa). MENJA BAZU — traži potvrdu.",
        ulaz: {},
        opisPlana: () => "UPIŠI izdavanje (izdato_m = alocirano_m) za stavke već završenih MATERIJAL operacija",
        async izvrsi() {
            const ops = await sve("operativni_nalozi");
            const gotoviMat = ops.filter((o) => opKljuc(o) === "materijal" && /^zavr/i.test(T(o.status)));
            if (!gotoviMat.length) return { ok: true, poruka: "Nema završenih MATERIJAL operacija." };
            const refovi = new Set();
            gotoviMat.forEach((o) => { const b = T(o.broj_naloga || o.broj); if (b) { refovi.add(b); refovi.add(canonRef(b)); } });
            const stavke = await sve("materijal_stavke");
            const zaUpis = stavke.filter((r) => refovi.has(T(r.nalog_ref)) && !(N(r.izdato_m) > 0));
            if (!zaUpis.length) return { ok: true, poruka: "Sve stavke završenih MATERIJAL operacija već imaju upisano izdavanje." };
            let ok = 0; const greske = [];
            for (const r of zaUpis) {
                const { error } = await supabase.from("materijal_stavke").update({ izdato_m: N(r.alocirano_m), status: "izdato" }).eq("id", r.id);
                if (error) greske.push(error.message); else ok++;
            }
            ocistiKes();
            return { ok: ok > 0, poruka: "Upisano izdavanje za " + ok + " od " + zaUpis.length + " stavki." + (greske.length ? " Greške: " + greske.slice(0, 3).join("; ") : "") };
        },
    },

    ponisti_radnju: {
        cita: false,
        opis: "Poništava prethodni upis — briše ono što je maločas napisano u bazu (rolne, nalog, ponudu, kalkulaciju, templejt). MENJA BAZU — traži potvrdu. Ne može da poništi brisanje naloga.",
        ulaz: {
            ponistivo: { type: "object", description: "Podatak koji je vratio prethodni alat u polju `ponistivo` — {tabela, ids}" },
        },
        opisPlana: (a) => {
            const p = a.ponistivo || {};
            const n = (p.ids || []).length;
            return `PONIŠTI prethodnu radnju — obriši ${n} zapis(a) iz ${p.tabela || "?"}`;
        },
        async izvrsi(a) {
            const p = a.ponistivo || {};
            const tabela = T(p.tabela), ids = Array.isArray(p.ids) ? p.ids : [];
            if (!tabela || !ids.length) return { ok: false, poruka: "Nema šta da se poništi (fali podatak o prethodnom upisu)." };

            const dozvoljene = ["magacin", "radni_nalozi", "operativni_nalozi", "ponude", "proizvodi",
                "kalkulacije_folije", "kalkulacije_kese", "kalkulacije_spulne", "magacin_istorija", "ai_pravila"];
            if (dozvoljene.indexOf(tabela) === -1) return { ok: false, poruka: "Ne mogu da poništim upis u tabelu " + tabela + "." };

            let obrisano = 0; const greske = [];
            // brišemo u komadima, da veliki spiskovi ne padnu
            for (let i = 0; i < ids.length; i += 100) {
                const deo = ids.slice(i, i + 100);
                const { data, error } = await supabase.from(tabela).delete().in("id", deo).select("id");
                if (error) greske.push(error.message); else obrisano += (data || []).length;
            }

            // ako je poništen nalog, obriši i njegove operacije
            if (tabela === "radni_nalozi" && obrisano) {
                try { await supabase.from("operativni_nalozi").delete().in("glavni_nalog_id", ids); } catch (e) { }
            }
            // ako su poništene rolne, obriši i tragove u istoriji
            if (tabela === "magacin" && obrisano) {
                try { await supabase.from("magacin_istorija").delete().in("rolna_id", ids); } catch (e) { }
            }

            ocistiKes();
            if (!obrisano) return { ok: false, poruka: "Ništa nije poništeno." + (greske.length ? " " + greske.join("; ") : "") };
            return { ok: true, poruka: `Poništeno — obrisano ${obrisano} zapis(a) iz ${tabela}.` + (greske.length ? " Greške: " + greske.join("; ") : "") };
        },
    },

    obrisi_nalog: {
        cita: false,
        opis: "Briše nalog i sve njegove operacije. MENJA BAZU — traži potvrdu.",
        ulaz: { broj_naloga: { type: "string", description: "Broj glavnog naloga, npr. MP-2026-0019" } },
        opisPlana: (a) => `OBRIŠI nalog ${a.broj_naloga} (sa svim operacijama)`,
        async izvrsi(a) {
            const broj = T(a.broj_naloga);
            const { data: m } = await supabase.from("radni_nalozi").select("id").eq("broj_naloga", broj).maybeSingle();
            let obrisano = 0;
            if (m?.id) {
                const r1 = await supabase.from("operativni_nalozi").delete().eq("glavni_nalog_id", m.id).select("id");
                obrisano += (r1.data || []).length;
            }
            const r2 = await supabase.from("operativni_nalozi").delete().ilike("broj_naloga", broj + "-%").select("id");
            obrisano += (r2.data || []).length;
            const r3 = await supabase.from("radni_nalozi").delete().eq("broj_naloga", broj).select("id");
            const masterObrisan = (r3.data || []).length;
            if (!masterObrisan) return { ok: false, poruka: `Operacije obrisane (${obrisano}), ali glavni nalog ${broj} je ostao — baza ne dozvoljava brisanje (RLS).` };
            return { ok: true, poruka: `Nalog ${broj} obrisan (${obrisano + masterObrisan} stavki).` };
        },
    },
};

// Pretvara spisak alata u oblik koji Claude razume
export function alatiZaClaude() {
    return Object.entries(ALATI).map(([ime, a]) => ({
        name: ime,
        description: a.opis,
        input_schema: {
            type: "object",
            properties: Object.fromEntries(Object.entries(a.ulaz || {}).map(([k, v]) => [k, v])),
            required: [],
        },
    }));
}

export function jeUpis(ime) {
    return ALATI[ime] ? ALATI[ime].cita === false : false;
}

export async function izvrsiAlat(ime, ulaz) {
    const a = ALATI[ime];
    if (!a) return { greska: "Nepoznat alat: " + ime };
    try {
        // Svaki upis menja bazu — posle njega keš više ne važi.
        if (a.cita === false) ocistiKes();
        const r = await a.izvrsi(ulaz || {});
        if (a.cita === false) ocistiKes();
        return r;
    } catch (e) {
        return { greska: (e && e.message) || String(e) };
    }
}

export function opisPlana(ime, ulaz, ctx) {
    const a = ALATI[ime];
    if (a && typeof a.opisPlana === "function") { try { return a.opisPlana(ulaz || {}, ctx); } catch (e) { } }
    return ime + " " + JSON.stringify(ulaz || {});
}