// =====================================================================
// zamenaRolne.js — ZAMENA OŠTEĆENE REZERVISANE ROLNE
// Jedan zajednički modul koji zovu i magacioner (telefon) i admin (Pregled naloga).
//
// Radi 1:1 kao rezervacija (ProductTemplateEngineV20) da NE dođe do mešanja:
//   • magacin — stara: −rezervisano, skloni nalog iz dodeljeno_nalogu, status „blokirana" (+napomena)
//   • magacin — nova:  +rezervisano (isti metri), dodaj nalog u dodeljeno_nalogu
//   • operativni_nalozi.parametri_operacije.izabrane_rolne  (GLAVNI izvor za magacionera)
//   • materijali_nalozi.parametri.izabrane_rolne (+ rezervisane_rolne)
//   • materijal_stavke: staroj rolni status „zamenjeno", nova rolna → nov red „rezervisano"
// =====================================================================
import { supabase } from "./supabase";

const num = (v) => Number(String(v ?? "").replace(",", ".")) || 0;
const normMat = (v) => String(v || "").toUpperCase().replace(/\s+/g, "").replace(/[-_].*$/, "");
function pj(v) { if (!v) return null; if (typeof v === "object") return v; try { return JSON.parse(v); } catch (e) { return null; } }

function rolnaMetraza(r) { return num(r.metraza_ost ?? r.metraza); }
function slobodnoM(r) { return Math.max(0, rolnaMetraza(r) - num(r.rezervisano)); }
// Širina rolne — čita iz više mogućih polja (kao rezervacija: sirina/sir/width).
function sirRolne(r) { return num(r && (r.sirina ?? r.sir ?? r.width ?? r.snap_sirina)); }
function rolnaDatum(r) { const t = Date.parse(r.datum_proizvodnje || r.datum || ""); return isNaN(t) ? Infinity : t; }
function formatTrake(w, ideal) { w = num(w); ideal = num(ideal); if (!ideal || w < ideal) return 1; return Math.max(1, Math.floor(w / ideal)); }

// ── Pomoćne — ISTO kao izbor materijala (ProductTemplateEngineV20.rangirajRolne) ──
const txtEq = (a, b) => String(a ?? "").trim().toUpperCase() === String(b ?? "").trim().toUpperCase();
// Prva NEprazna vrednost — VAŽNO: `??` ne preskače prazan string (""), pa je rolna sa
// oznaka_materijala="" vraćala "" umesto prave oznake iz polja `oznaka` → sve rolne su padale
// na poklapanju oznake. `prvi()` uzima prvu stvarno popunjenu vrednost.
const prvi = (...xs) => { for (const x of xs) { const s = String(x == null ? "" : x).trim(); if (s) return s; } return ""; };
const rolnaPodVrsta = (r) => prvi(r.pod_vrsta, r.podvrsta, r.pod_vrsta_materijala, r.snap_pod_vrsta);
const rolnaOznaka = (r) => prvi(r.oznaka_materijala, r.oznaka, r.grade, r.snap_oznaka);

// Kriterijum materijala — isti kao izbor materijala za naloge (vrsta/pod-vrsta/oznaka/debljina),
// ali poravnat sa REALNIM podacima u magacinu:
// Kriterijum su TAČNO polja koja su uneta u sloj (kao pri kreiranju naloga, rangirajRolne):
// svako UNETO polje se poštuje STROGO — rolna mora da ga zadovolji (rolna bez te vrednosti ili
// sa drugom se izbacuje). Polje koje NIJE uneto (prazno) se ne filtrira.
//   • VRSTA    — vrsta rolne počinje istom osnovom sloja (prva reč, npr. „MOPP").
//   • DEBLJINA — rolna mora imati debljinu u toleranciji ±3µ.
//   • POD-VRSTA— rolna mora imati TAČNO tu pod-vrstu.
//   • OZNAKA   — rolna mora imati TAČNO tu oznaku.
//   • PROIZVOĐAČ — rolna mora imati TAČNO tog proizvođača.
// Kriterijum se uzima ISKLJUČIVO iz templejt-sloja (materijal/pod_vrsta/oznaka/proizvodjac/
// debljina — kako je uneto pri kreiranju naloga). Snapshot KONKRETNE izabrane rolne (npr. FXCB)
// se NIKAD ne koristi kao kriterijum — zamena radi „po materijalu iz templejta, ne po rolni".
// Polje koje u templejtu NIJE uneto (prazno) se ne filtrira.
function istiMaterijal(r, stara) {
    const base = String(stara.materijal || "").trim().split(" ")[0].toUpperCase();
    if (base && !String(r.vrsta || r.tip || "").toUpperCase().startsWith(base)) return false;                 // VRSTA (iz templejta)
    const deb = num(stara.debljina);
    if (deb) { const rd = num(r.deb || r.debljina); if (!(rd > 0 && Math.abs(rd - deb) <= 3)) return false; } // DEBLJINA ±3µ
    const ozn = String(stara.oznaka || "").trim();
    if (ozn) { const ro = String(rolnaOznaka(r)).trim(); if (!(ro && txtEq(ro, ozn))) return false; }         // OZNAKA
    const podv = String(stara.pod_vrsta || "").trim();
    if (podv) { const rp = String(rolnaPodVrsta(r)).trim(); if (!(rp && txtEq(rp, podv))) return false; }     // POD-VRSTA
    const proiz = String(stara.proizvodjac || "").trim();
    if (proiz) { const rpr = String(r.dobavljac || r.proizvodjac || r.snap_dobavljac || "").trim(); if (!(rpr && txtEq(rpr, proiz))) return false; } // PROIZVOĐAČ
    return true;
}

// ── Kandidati za zamenu (rangirano: najbliža idealnoj širina → FIFO → više slobodnih m) ──
// sveRolne = rolne iz magacina (sa poljima: id, vrsta, deb/debljina, sirina, status,
//            metraza/metraza_ost, rezervisano, datum…). stara = izbor-stavka koja se menja.
export function nadjiZamenske(sveRolne, stara, opts = {}) {
    // VAŽNO: idealna širina NE pada na širinu STARE rolne (ona ume biti šira od idealne,
    // npr. 600 za idealnih 440) — to bi pogrešno izbacilo sve uže-ali-dovoljne rolne.
    const ideal = num(opts.ideal) || num(stara.format_ciljna) || 0;
    const trebaM = num(opts.trebaM) || num(stara.alocirano_m) || 0;
    // ISTI KRITERIJUM KAO REZERVACIJA (ProductTemplateEngineV20.rangirajRolne):
    // rolna se nudi dok NIJE „tvrdo zauzeta" (utrošena/prodata/otpisana/u proizvodnji/
    // blokirana/oštećena/u štampariji/zamenjena) I ima SLOBODNIH metara. „Rezervisano" i
    // „Delimično rezervisano" (za druge naloge) se I DALJE nude — za svoje SLOBODNE metre —
    // tako da rolne koje POSTOJE na stanju više ne „nestaju" iz zamene.
    const ZAUZETO = /utros|utroš|iskoris|iskorišć|prodat|isporu|otpis|storn|obrisan|arhiv|zavrsen|završen|proizvodnj|u proizv|blokir|oštećen|ostecen|u štampar|u stampar|zamenjen/i;

    // SUŠTINSKI (uvek obavezno — rolna fizički mora da odgovara): nije sama stara, nije tvrdo
    // zauzeta, ima slobodnih metara, dovoljno je široka, ista VRSTA i DEBLJINA (±3µ).
    const base = String(stara.materijal || "").trim().split(" ")[0].toUpperCase();
    const deb = num(stara.debljina);
    const pool = (sveRolne || []).filter((r) => {
        if (!r || r.id == null) return false;
        if (String(r.id) === String(stara.rolna_id)) return false;
        if (ZAUZETO.test(String(r.status || ""))) return false;
        if (slobodnoM(r) <= 1) return false;
        if (ideal && sirRolne(r) + 1 < ideal) return false;                 // dovoljno široka (ako znamo idealnu)
        if (base && !String(r.vrsta || r.tip || "").toUpperCase().startsWith(base)) return false;   // VRSTA
        if (deb) { const rd = num(r.deb || r.debljina); if (!(rd > 0 && Math.abs(rd - deb) <= 3)) return false; } // DEBLJINA ±3µ
        return true;
    });

    // POPUSTLJIVI kriterijumi (oznaka > pod-vrsta > proizvođač). Ako se tačna rolna ne nađe,
    // ponudi NAJBLIŽU i jasno je označi (_priblizno), umesto da vrati prazno.
    const ozn = String(stara.oznaka || "").trim();
    const podv = String(stara.pod_vrsta || "").trim();
    const proiz = String(stara.proizvodjac || "").trim();
    const miss = (r) => {
        let s = 0; const razl = [];
        if (ozn) { const ro = String(rolnaOznaka(r)).trim(); if (!(ro && txtEq(ro, ozn))) { s += 100; razl.push("druga oznaka"); } }
        if (podv) { const rp = String(rolnaPodVrsta(r)).trim(); if (!(rp && txtEq(rp, podv))) { s += 10; razl.push("druga pod-vrsta"); } }
        if (proiz) { const rpr = String(r.dobavljac || r.proizvodjac || r.snap_dobavljac || "").trim(); if (!(rpr && txtEq(rpr, proiz))) { s += 1; razl.push("drugi proizvođač"); } }
        return { s, razl };
    };
    const scored = pool.map((r) => { const m = miss(r); return { r, miss: m.s, razl: m.razl }; });
    // UVEK prikaži SVE ispravne rolne (ista vrsta + debljina ±3µ + dovoljna širina + slobodni metri):
    // tačne PRVE (bez oznake), pa približne (označene „≈ približno" sa razlogom). Tako rolna koja
    // POSTOJI na stanju nikad ne nestane — npr. rolna bliže idealnoj širini ali drugog proizvođača
    // se vidi UZ tačnu, i operater sam bira. (Ranije su se približne krile kad postoji tačna.)
    const use = scored;

    const refW = ideal || sirRolne(stara) || num(stara.sirina) || 0;
    use.sort((A, B) => {
        // 0) manje odstupanje od traženog materijala (tačne uvek pre približnih)
        if (A.miss !== B.miss) return A.miss - B.miss;
        const a = A.r, b = B.r;
        // 1) NAJBLIŽA idealnoj širini
        if (refW) { const wa = Math.abs(sirRolne(a) - refW), wb = Math.abs(sirRolne(b) - refW); if (wa !== wb) return wa - wb; }
        // 2) na istoj širini: rolna koja SAMA pokriva potrebu
        const am = (!trebaM || slobodnoM(a) >= trebaM - 1) ? 0 : 1;
        const bm = (!trebaM || slobodnoM(b) >= trebaM - 1) ? 0 : 1;
        if (am !== bm) return am - bm;
        // 3) FIFO (starija prva), 4) više slobodnih metara
        const da = rolnaDatum(a), db = rolnaDatum(b);
        if (da !== db) return da - db;
        return slobodnoM(b) - slobodnoM(a);
    });
    return use.map((x) => x.miss > 0 ? { ...x.r, _priblizno: true, _pribliznoRazlog: x.razl.join(", ") } : x.r);
}

// ── DIJAGNOSTIKA: zašto nema kandidata (gde filter otpada) ──
// Vraća brojeve na svakom koraku + kratak tekst za prikaz u poruci „nema rolni".
export function zamenaDijag(sveRolne, stara, opts = {}) {
    const ideal = num(opts.ideal) || num(stara.format_ciljna) || 0;
    const ZAUZETO = /utros|utroš|iskoris|iskorišć|prodat|isporu|otpis|storn|obrisan|arhiv|zavrsen|završen|proizvodnj|u proizv|blokir|oštećen|ostecen|u štampar|u stampar|zamenjen/i;
    // Kumulativni lijevak po kriterijumu — da se vidi tačno gde lista „otpada".
    const base = String(stara.materijal || "").trim().split(" ")[0].toUpperCase();
    const deb = num(stara.debljina);
    const ozn = String(stara.oznaka || "").trim();
    const podv = String(stara.pod_vrsta || "").trim();
    const proiz = String(stara.proizvodjac || "").trim();
    let ukupno = 0, slobodne = 0, okVrsta = 0, okDeb = 0, okOzn = 0, okPodv = 0, okProiz = 0, dovoljnoSir = 0;
    (sveRolne || []).forEach((r) => {
        if (!r || r.id == null || String(r.id) === String(stara.rolna_id)) return;
        if (ZAUZETO.test(String(r.status || ""))) return;
        ukupno++;                                                     // nije tvrdo zauzeta
        if (slobodnoM(r) <= 1) return; slobodne++;                    // ima slobodnih metara
        if (base && !String(r.vrsta || r.tip || "").toUpperCase().startsWith(base)) return; okVrsta++;   // vrsta
        const rd = num(r.deb || r.debljina); if (deb && !(rd > 0 && Math.abs(rd - deb) <= 3)) return; okDeb++;   // + debljina (strogo)
        const ro = String(rolnaOznaka(r)).trim(); if (ozn && !(ro && txtEq(ro, ozn))) return; okOzn++;   // + oznaka (strogo)
        const rp = String(rolnaPodVrsta(r)).trim(); if (podv && !(rp && txtEq(rp, podv))) return; okPodv++; // + pod-vrsta (strogo)
        const rpr = String(r.dobavljac || r.proizvodjac || r.snap_dobavljac || "").trim(); if (proiz && !(rpr && txtEq(rpr, proiz))) return; okProiz++; // + proizvođač (strogo) — ista polja kao istiMaterijal
        if (ideal && sirRolne(r) + 1 < ideal) return; dovoljnoSir++;  // + širina
    });
    const kriterijum = [base, podv, ozn, (deb ? deb + 'µ' : ''), proiz].filter(Boolean).join(' · ');
    const tekst = `Tražim: ${kriterijum}${ideal ? ' · širina ≥ ' + ideal + ' mm' : ''}. Od ${ukupno} rolni: ${slobodne} slobodnih → ${okVrsta} vrsta → ${okDeb} +deb → ${okOzn} +oznaka → ${okPodv} +pod-vrsta → ${okProiz} +proizvođač → ${dovoljnoSir} +širina.`;
    return { ukupno, slobodne, okVrsta, okDeb, okOzn, okPodv, okProiz, dovoljnoSir, ideal, tekst };
}

// ── dodeljeno_nalogu: string „MP-2026-0008 · NAZIV, MP-2026-0009 · NAZIV2" ──
function ukloniNalog(dodStr, nalogRef) {
    return String(dodStr || "").split(",").map((s) => s.trim()).filter(Boolean)
        .filter((p) => !p.startsWith(nalogRef)).join(", ");
}
function dodajNalog(dodStr, nalogRef, oznaka) {
    const parts = String(dodStr || "").split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.some((p) => p.startsWith(nalogRef))) return parts.join(", ");
    parts.push(oznaka);
    return parts.join(", ");
}

// Zameni stavku u nizu izabrane_rolne (po rolna_id + sloj). Ako je nema → dodaj novu.
function zameniUIzboru(arr, stara, nova) {
    const sloj = num(stara.sloj);
    let done = false;
    const out = (Array.isArray(arr) ? arr : []).map((x) => {
        if (!done && String(x.rolna_id) === String(stara.rolna_id) && num(x.sloj) === sloj) {
            done = true; return nova;
        }
        return x;
    });
    if (!done) out.push(nova);
    return out;
}

// Zameni staru stavku (po rolna_id + sloj) sa VIŠE novih stavki (pokrivanje metraže).
// Ukloni staru i dodaj sve nove na kraj; ostale stavke (drugih rolni/slojeva) ostaju netaknute.
function zameniUIzboruMulti(arr, stara, noveStavke) {
    const sloj = num(stara.sloj);
    const out = (Array.isArray(arr) ? arr : []).filter(
        (x) => !(String(x.rolna_id) === String(stara.rolna_id) && num(x.sloj) === sloj)
    );
    return out.concat(noveStavke);
}

// ── GLAVNA FUNKCIJA ────────────────────────────────────────────────────
// cfg = {
//   nalogRef,            // broj naloga, npr. "MP-2026-0008" (= materijal_stavke.nalog_ref)
//   opId,               // operativni_nalozi.id (operacija materijala) — GLAVNI izvor
//   materijaliNalogId,  // materijali_nalozi.id (nalog magacionera)
//   proizvodNaziv,      // za dodeljeno_nalogu „broj · naziv"
//   ideal,              // idealna širina materijala (mm)
//   staraStavka,        // izbor-stavka koja se menja (iz izabrane_rolne)
//   nova,               // izabrana zamenska rolna iz magacina (ceo red)
//   blokiraj,           // true → stara ide „blokirana" + napomena; false → vrati „Na stanju"
// }
export async function zameniRolnu(cfg) {
    const {
        nalogRef, opId = null, materijaliNalogId = null, proizvodNaziv = "",
        staraStavka, blokiraj = true,
    } = cfg || {};
    // VIŠE zamenskih rolni (pokrivanje metraže): cfg.nove = [rolna,…] (redosled = prioritet punjenja).
    // Kompatibilnost: cfg.nova (jedna rolna) i dalje radi kao pre.
    const noveRolne = (Array.isArray(cfg && cfg.nove) && cfg.nove.length) ? cfg.nove : ((cfg && cfg.nova) ? [cfg.nova] : []);
    if (!staraStavka || staraStavka.rolna_id == null) throw new Error("Nedostaje stara rolna (rolna_id).");
    if (!noveRolne.length || noveRolne.some((x) => !x || x.id == null)) throw new Error("Nedostaje zamenska rolna.");
    if (!nalogRef) throw new Error("Nedostaje broj naloga (nalogRef).");

    const alocM = Math.round(num(staraStavka.alocirano_m));
    const sloj = num(staraStavka.sloj) || 1;
    const idealW = num(cfg.ideal) || num(staraStavka.format_ciljna) || num(staraStavka.sirina);
    const oznaka = nalogRef + (proizvodNaziv ? " · " + proizvodNaziv : "");

    // 1) RASPODELA METARA: svaka rolna uzima CELU svoju slobodnu metražu dok se potreba ne
    //    pokrije; POSLEDNJA rolna samo koliko nedostaje → min(slobodno, preostalo) daje tačno to.
    //    Ako jedna rolna sama pokriva potrebu, uzme se samo koliko treba (kao i pre).
    let preostalo = alocM;
    const plan = [];
    for (const r of noveRolne) {
        if (preostalo <= 0) break;
        const slob = Math.max(0, Math.round(slobodnoM(r)));
        const alloc = Math.min(slob, preostalo);
        if (alloc <= 0) continue;
        plan.push({ rolna: r, alloc });
        preostalo -= alloc;
    }
    if (!plan.length) throw new Error("Zamenske rolne nemaju slobodnih metara.");
    const manjak = Math.max(0, preostalo); // > 0 ako ni sve izabrane rolne ne pokrivaju potrebu

    // 2) Nove izbor-stavke — jedna po rolni (ista struktura kao izborData pri rezervaciji).
    //    Kriterijum-polja (materijal/oznaka/pod_vrsta/proizvodjac/debljina) nose se iz TEMPLEJTA
    //    (staraStavka), a snap_* iz konkretne nove rolne.
    const noveStavke = plan.map((p, k) => {
        const nova = p.rolna;
        const ukupnoNova = rolnaMetraza(nova);
        const kgPoM = ukupnoNova > 0 ? (num(nova.kg_neto || nova.kg)) / ukupnoNova : 0;
        return {
            sloj,
            materijal: staraStavka.materijal || "",
            oznaka: staraStavka.oznaka || "",
            proizvodjac: staraStavka.proizvodjac || "",
            debljina: staraStavka.debljina || "",
            pod_vrsta: staraStavka.pod_vrsta || "",
            rucni: false,
            redni_rolne: k + 1,
            br_rolne: nova.br_rolne || null,
            rolna_id: nova.id || null,
            sirina: num(nova.sirina) || null,
            snap_sirina: num(nova.sirina) || null,
            metraza: ukupnoNova,
            slobodno_m: slobodnoM(nova),
            rez_pre: num(nova.rezervisano),
            alocirano_m: p.alloc,
            format_trake: formatTrake(nova.sirina, idealW),
            format_ciljna: idealW || null,
            lokacija: nova.lokacija || nova.palet || null,
            palet: nova.palet || null,
            lot: nova.lot || null,
            snap_vrsta: nova.vrsta || nova.tip || staraStavka.materijal || "",
            snap_pod_vrsta: nova.pod_vrsta || staraStavka.pod_vrsta || "",
            snap_oznaka: nova.oznaka_materijala || nova.oznaka || staraStavka.oznaka || "",
            snap_debljina: num(nova.deb || nova.debljina) || num(staraStavka.debljina) || null,
            snap_dobavljac: nova.dobavljac || "",
            kg_po_m: kgPoM,
            zamenjena_rolna: staraStavka.br_rolne || staraStavka.rolna_id || null, // trag
        };
    });

    // 3) MAGACIN — stara (oštećena): oslobodi SVU svoju alokaciju za ovaj nalog
    {
        const { data: oldRow } = await supabase.from("magacin")
            .select("rezervisano, dodeljeno_nalogu, napomena").eq("id", staraStavka.rolna_id).single();
        const oldRez = Math.max(0, Math.round(num(oldRow && oldRow.rezervisano) - alocM));
        const oldDod = ukloniNalog(oldRow && oldRow.dodeljeno_nalogu, nalogRef);
        const napBase = (oldRow && oldRow.napomena) ? String(oldRow.napomena).trim() : "";
        const napNova = "Oštećena — zamenjena na nalogu " + nalogRef;
        const upd = blokiraj
            ? { status: "blokirana", rezervisano: oldRez || null, dodeljeno_nalogu: oldDod || null, napomena: (napBase ? napBase + " · " : "") + napNova }
            : { status: oldRez > 0 ? "Rezervisano" : "Na stanju", rezervisano: oldRez || null, dodeljeno_nalogu: oldDod || null };
        const { error } = await supabase.from("magacin").update(upd).eq("id", staraStavka.rolna_id);
        if (error) throw new Error("magacin (stara): " + error.message);
    }

    // 4) MAGACIN — svaka nova (zamenska): rezerviši SVOJ deo metara
    for (const p of plan) {
        const nova = p.rolna;
        const { data: newRow } = await supabase.from("magacin")
            .select("metraza, metraza_ost, rezervisano, dodeljeno_nalogu").eq("id", nova.id).single();
        const ukupnoN = num(newRow && (newRow.metraza_ost ?? newRow.metraza)) || rolnaMetraza(nova);
        const newRez = Math.min(ukupnoN || Infinity, Math.round(num(newRow && newRow.rezervisano) + p.alloc));
        const punoRez = ukupnoN > 0 && newRez >= ukupnoN - 1;
        const newDod = dodajNalog(newRow && newRow.dodeljeno_nalogu, nalogRef, oznaka);
        const { error } = await supabase.from("magacin")
            .update({ status: punoRez ? "Rezervisano" : "Na stanju", rezervisano: newRez || null, dodeljeno_nalogu: newDod })
            .eq("id", nova.id);
        if (error) throw new Error("magacin (nova " + (nova.br_rolne || nova.id) + "): " + error.message);
    }

    // 5) OPERATIVNI_NALOZI — izabrane_rolne (GLAVNI izvor za magacionera)
    if (opId) {
        const { data: opRow } = await supabase.from("operativni_nalozi")
            .select("parametri_operacije").eq("id", opId).single();
        const po = pj(opRow && opRow.parametri_operacije) || {};
        const arr = po.izabrane_rolne || po.rezervisane_rolne || [];
        const novi = zameniUIzboruMulti(arr, staraStavka, noveStavke);
        const { error } = await supabase.from("operativni_nalozi")
            .update({ parametri_operacije: { ...po, izabrane_rolne: novi } }).eq("id", opId);
        if (error) throw new Error("operativni_nalozi: " + error.message);
    }

    // 6) MATERIJALI_NALOZI — izabrane_rolne (+ rezervisane_rolne)
    if (materijaliNalogId) {
        const { data: mn } = await supabase.from("materijali_nalozi")
            .select("parametri").eq("id", materijaliNalogId).single();
        const mp = pj(mn && mn.parametri) || {};
        const arr = mp.izabrane_rolne || mp.rezervisane_rolne || [];
        const novi = zameniUIzboruMulti(arr, staraStavka, noveStavke);
        const { error } = await supabase.from("materijali_nalozi")
            .update({ parametri: { ...mp, izabrane_rolne: novi, rezervisane_rolne: novi } }).eq("id", materijaliNalogId);
        if (error) throw new Error("materijali_nalozi: " + error.message);
    }

    // 7) MATERIJAL_STAVKE — stara „zamenjeno", + nov red „rezervisano" po svakoj novoj rolni
    try {
        await supabase.from("materijal_stavke").update({ status: "zamenjeno" })
            .eq("nalog_ref", nalogRef).eq("rolna_id", staraStavka.rolna_id).eq("sloj", sloj);
        const redovi = plan.map((p, k) => {
            const nova = p.rolna, st = noveStavke[k];
            return {
                nalog_ref: nalogRef,
                materijali_nalog_id: materijaliNalogId || null,
                rolna_id: nova.id || null,
                br_rolne: nova.br_rolne || null,
                sloj,
                vrsta: st.snap_vrsta || null,
                pod_vrsta: st.snap_pod_vrsta || null,
                oznaka: st.snap_oznaka || null,
                debljina: st.snap_debljina,
                dobavljac: st.snap_dobavljac || null,
                sirina: num(nova.sirina) || null,
                idealna_sirina: idealW || null,
                alocirano_m: p.alloc,
                kg_po_m: st.kg_po_m || 0,
                kg_alocirano: Math.round((st.kg_po_m || 0) * p.alloc * 100) / 100,
                status: "rezervisano",
            };
        });
        await supabase.from("materijal_stavke").insert(redovi);
    } catch (e) {
        // Knjiga je za analize — ako padne, zamena je već upisana na glavnim mestima.
        if (typeof console !== "undefined") console.warn("materijal_stavke (zamena):", e && e.message);
    }

    // Obavesti ostale ekrane da osveže
    if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("maropack:nalozi-changed", { detail: { nalogRef } }));
    }
    return { ok: true, noveStavke, manjak };
}
