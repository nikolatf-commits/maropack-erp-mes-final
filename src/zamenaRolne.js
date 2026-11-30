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
// Prednost imaju SLOJ-vrednosti (materijal/oznaka/debljina/proizvodjac/pod_vrsta); snapshot
// oštećene rolne služi samo kao rezerva kad stavka nema sloj-vrednost.
function istiMaterijal(r, stara) {
    const base = String(stara.materijal || stara.snap_vrsta || stara.vrsta || "").trim().split(" ")[0].toUpperCase();
    if (base && !String(r.vrsta || r.tip || "").toUpperCase().startsWith(base)) return false;                 // VRSTA
    const deb = num(stara.debljina || stara.snap_debljina);
    if (deb) { const rd = num(r.deb || r.debljina); if (!(rd > 0 && Math.abs(rd - deb) <= 3)) return false; } // DEBLJINA ±3µ
    const ozn = String(stara.oznaka || stara.snap_oznaka || "").trim();
    if (ozn) { const ro = String(rolnaOznaka(r)).trim(); if (!(ro && txtEq(ro, ozn))) return false; }         // OZNAKA
    const podv = String(stara.pod_vrsta || stara.snap_pod_vrsta || "").trim();
    if (podv) { const rp = String(rolnaPodVrsta(r)).trim(); if (!(rp && txtEq(rp, podv))) return false; }     // POD-VRSTA
    const proiz = String(stara.proizvodjac || stara.snap_dobavljac || "").trim();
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
    const list = (sveRolne || []).filter((r) => {
        if (!r || r.id == null) return false;
        if (String(r.id) === String(stara.rolna_id)) return false;          // ne sama stara
        if (ZAUZETO.test(String(r.status || ""))) return false;             // ne tvrdo zauzete/blokirane/oštećene
        if (slobodnoM(r) <= 1) return false;                                // mora imati SLOBODNIH metara (ukupno − rezervisano)
        if (ideal && sirRolne(r) + 1 < ideal) return false;                 // dovoljno široka (samo ako znamo idealnu)
        if (!istiMaterijal(r, stara)) return false;                         // isti materijal
        return true;
    });
    const refW = ideal || sirRolne(stara) || num(stara.sirina) || 0;
    return list.sort((a, b) => {
        // 1) prvo rolne sa DOVOLJNO metara, 2) najbliža (idealnoj/staroj) širina, 3) FIFO, 4) više slobodnih
        const am = (!trebaM || slobodnoM(a) >= trebaM - 1) ? 0 : 1;
        const bm = (!trebaM || slobodnoM(b) >= trebaM - 1) ? 0 : 1;
        if (am !== bm) return am - bm;
        if (refW) { const wa = Math.abs(sirRolne(a) - refW), wb = Math.abs(sirRolne(b) - refW); if (wa !== wb) return wa - wb; }
        const da = rolnaDatum(a), db = rolnaDatum(b);
        if (da !== db) return da - db;
        return slobodnoM(b) - slobodnoM(a);
    });
}

// ── DIJAGNOSTIKA: zašto nema kandidata (gde filter otpada) ──
// Vraća brojeve na svakom koraku + kratak tekst za prikaz u poruci „nema rolni".
export function zamenaDijag(sveRolne, stara, opts = {}) {
    const ideal = num(opts.ideal) || num(stara.format_ciljna) || 0;
    const ZAUZETO = /utros|utroš|iskoris|iskorišć|prodat|isporu|otpis|storn|obrisan|arhiv|zavrsen|završen|proizvodnj|u proizv|blokir|oštećen|ostecen|u štampar|u stampar|zamenjen/i;
    // Kumulativni lijevak po kriterijumu — da se vidi tačno gde lista „otpada".
    const base = String(stara.materijal || stara.snap_vrsta || stara.vrsta || "").trim().split(" ")[0].toUpperCase();
    const deb = num(stara.debljina || stara.snap_debljina);
    const ozn = String(stara.oznaka || stara.snap_oznaka || "").trim();
    const podv = String(stara.pod_vrsta || stara.snap_pod_vrsta || "").trim();
    const proiz = String(stara.proizvodjac || stara.snap_dobavljac || "").trim();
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
        const rpr = String(r.dobavljac || r.proizvodjac || "").trim(); if (proiz && !(rpr && txtEq(rpr, proiz))) return; okProiz++; // + proizvođač (strogo)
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
        staraStavka, nova, blokiraj = true,
    } = cfg || {};
    if (!staraStavka || staraStavka.rolna_id == null) throw new Error("Nedostaje stara rolna (rolna_id).");
    if (!nova || nova.id == null) throw new Error("Nedostaje zamenska rolna.");
    if (!nalogRef) throw new Error("Nedostaje broj naloga (nalogRef).");

    const alocM = Math.round(num(staraStavka.alocirano_m));
    const sloj = num(staraStavka.sloj) || 1;
    const idealW = num(cfg.ideal) || num(staraStavka.format_ciljna) || num(staraStavka.sirina);
    const oznaka = nalogRef + (proizvodNaziv ? " · " + proizvodNaziv : "");

    // 1) Nova izbor-stavka — ista struktura kao izborData (rezervacija)
    const ukupnoNova = rolnaMetraza(nova);
    const kgPoM = ukupnoNova > 0 ? (num(nova.kg_neto || nova.kg)) / ukupnoNova : 0;
    const novaStavka = {
        sloj,
        materijal: staraStavka.materijal || "",
        oznaka: staraStavka.oznaka || "",
        proizvodjac: staraStavka.proizvodjac || "",
        debljina: staraStavka.debljina || "",
        rucni: false,
        redni_rolne: staraStavka.redni_rolne || 1,
        br_rolne: nova.br_rolne || null,
        rolna_id: nova.id || null,
        sirina: num(nova.sirina) || null,
        snap_sirina: num(nova.sirina) || null,
        metraza: ukupnoNova,
        slobodno_m: slobodnoM(nova),
        rez_pre: num(nova.rezervisano),
        alocirano_m: alocM,
        format_trake: formatTrake(nova.sirina, idealW),
        format_ciljna: idealW || null,
        lokacija: nova.lokacija || nova.palet || null,
        palet: nova.palet || null,
        lot: nova.lot || null,
        snap_vrsta: nova.vrsta || nova.tip || staraStavka.snap_vrsta || "",
        snap_pod_vrsta: nova.pod_vrsta || staraStavka.snap_pod_vrsta || "",
        snap_oznaka: nova.oznaka_materijala || nova.oznaka || staraStavka.snap_oznaka || "",
        snap_debljina: num(nova.deb || nova.debljina) || staraStavka.snap_debljina || null,
        snap_dobavljac: nova.dobavljac || "",
        kg_po_m: kgPoM,
        zamenjena_rolna: staraStavka.br_rolne || staraStavka.rolna_id || null, // trag
    };

    // 2) MAGACIN — stara (oštećena)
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

    // 3) MAGACIN — nova (zamenska), isti metri
    {
        const { data: newRow } = await supabase.from("magacin")
            .select("metraza, metraza_ost, rezervisano, dodeljeno_nalogu").eq("id", nova.id).single();
        const ukupnoN = num(newRow && (newRow.metraza_ost ?? newRow.metraza)) || ukupnoNova;
        const newRez = Math.min(ukupnoN || Infinity, Math.round(num(newRow && newRow.rezervisano) + alocM));
        const punoRez = ukupnoN > 0 && newRez >= ukupnoN - 1;
        const newDod = dodajNalog(newRow && newRow.dodeljeno_nalogu, nalogRef, oznaka);
        const { error } = await supabase.from("magacin")
            .update({ status: punoRez ? "Rezervisano" : "Na stanju", rezervisano: newRez || null, dodeljeno_nalogu: newDod })
            .eq("id", nova.id);
        if (error) throw new Error("magacin (nova): " + error.message);
    }

    // 4) OPERATIVNI_NALOZI — izabrane_rolne (GLAVNI izvor za magacionera)
    if (opId) {
        const { data: opRow } = await supabase.from("operativni_nalozi")
            .select("parametri_operacije").eq("id", opId).single();
        const po = pj(opRow && opRow.parametri_operacije) || {};
        const arr = po.izabrane_rolne || po.rezervisane_rolne || [];
        const novi = zameniUIzboru(arr, staraStavka, novaStavka);
        const { error } = await supabase.from("operativni_nalozi")
            .update({ parametri_operacije: { ...po, izabrane_rolne: novi } }).eq("id", opId);
        if (error) throw new Error("operativni_nalozi: " + error.message);
    }

    // 5) MATERIJALI_NALOZI — izabrane_rolne (+ rezervisane_rolne)
    if (materijaliNalogId) {
        const { data: mn } = await supabase.from("materijali_nalozi")
            .select("parametri").eq("id", materijaliNalogId).single();
        const mp = pj(mn && mn.parametri) || {};
        const arr = mp.izabrane_rolne || mp.rezervisane_rolne || [];
        const novi = zameniUIzboru(arr, staraStavka, novaStavka);
        const { error } = await supabase.from("materijali_nalozi")
            .update({ parametri: { ...mp, izabrane_rolne: novi, rezervisane_rolne: novi } }).eq("id", materijaliNalogId);
        if (error) throw new Error("materijali_nalozi: " + error.message);
    }

    // 6) MATERIJAL_STAVKE — stara „zamenjeno", nova nov red „rezervisano"
    try {
        await supabase.from("materijal_stavke").update({ status: "zamenjeno" })
            .eq("nalog_ref", nalogRef).eq("rolna_id", staraStavka.rolna_id).eq("sloj", sloj);
        await supabase.from("materijal_stavke").insert([{
            nalog_ref: nalogRef,
            materijali_nalog_id: materijaliNalogId || null,
            rolna_id: nova.id || null,
            br_rolne: nova.br_rolne || null,
            sloj,
            vrsta: novaStavka.snap_vrsta || null,
            pod_vrsta: novaStavka.snap_pod_vrsta || null,
            oznaka: novaStavka.snap_oznaka || null,
            debljina: novaStavka.snap_debljina,
            dobavljac: novaStavka.snap_dobavljac || null,
            sirina: num(nova.sirina) || null,
            idealna_sirina: idealW || null,
            alocirano_m: alocM,
            kg_po_m: novaStavka.kg_po_m || 0,
            kg_alocirano: Math.round((novaStavka.kg_po_m || 0) * alocM * 100) / 100,
            status: "rezervisano",
        }]);
    } catch (e) {
        // Knjiga je za analize — ako padne, zamena je već upisana na glavnim mestima.
        if (typeof console !== "undefined") console.warn("materijal_stavke (zamena):", e && e.message);
    }

    // Obavesti ostale ekrane da osveže
    if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("maropack:nalozi-changed", { detail: { nalogRef } }));
    }
    return { ok: true, novaStavka };
}
