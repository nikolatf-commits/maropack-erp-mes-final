// [build v53] MachineSchedulerPRO — čita naloge iz db, grupiše po master broju
// v52: + štamparije Milinković i Topolastika (uvek u parku, i posle reseta)
//      + trajanje naloga se računa PO MAŠINI: setup + metri/brzina (promeni brzinu → sve se preračuna)
//      + numerisan red čekanja po mašini (1., 2., 3...) sa ▲▼ za redosled
// v53: zajednički modul utils/nalogMetrika.js + bedževi "⚠️ probija rok" i "⏳ čeka prethodnu operaciju"
// v56: preglednost — jedna „pločica naloga" (kupac·proizvod → operacija·pun kod → metri) u listi i na mašini;
//      rok UVEK nosi nedelju (KW) + datum kad je unet; rezime mašine A/B/C/D (prekidač, A podrazumevan, pamti se)
import React, { useEffect, useMemo, useState } from 'react';
import { DEFAULT_MACHINES, ORDER_STATUSES, canMachineRun, getTraceLog, loadMachines, loadProductionPlan, saveMachines, saveProductionPlan, subscribeProductionPlan, statusByKey, logTrace } from '../services/erpMesCore.js';
// v53: zajednička logika naloga (količina/matična rolna/vreme/redosled operacija) — jedan izvor istine
import { extraktNalog, procenaMinNaMasini, mapaOperacija, nadjiBlokadu, OP_LABELE, canonRef, autoRasporedPlan, metriZaMasinu, imaPerforaciju, izracunajPlanMeta, safeJson } from '../utils/nalogMetrika.js';
// v54: tab "Kalendar" — Gantt po mašinama sa datumima (isti plan, ista drag/drop logika)
import GanttPlanPRO from './GanttPlanPRO.jsx';
// v54.1: živo osvežavanje naloga — kad radnik preko QR-a startuje/završi operaciju
// na SVOM telefonu, planerov ekran to vidi za par sekundi (Supabase realtime).
import { supabase } from '../supabase.js';

// v55: keš naloga na nivou modula — kad se vratiš u plan, odmah pokaže poslednje
// učitane naloge (instant), pa u pozadini osveži. Preživi mount/unmount komponente.
let _naloziCache = null;

// v57: LAGANO učitavanje plana — ne povlači teške kolone (parametri/templejt) za svaki
// nalog, nego samo lagane kolone + plan_meta (izračunat rezime). Teške kolone se čitaju
// samo za naloge koji JOŠ nemaju plan_meta (novi nalozi), i to ciljano.
const _PM_TESKE = ['parametri', 'res', 'rezultati', 'order_data', 'product_template', 'template', 'templateData'];
const _planMetaUradjeno = new Set();   // id-evi za koje smo već upisali plan_meta (anti-petlja)
function _citajLightCols() { try { return localStorage.getItem('mp_plan_lightcols') || null; } catch (e) { return null; } }
function _upisiLightCols(c) { try { if (c) localStorage.setItem('mp_plan_lightcols', c); else localStorage.removeItem('mp_plan_lightcols'); } catch (e) { } }
function _imaPM(n) { const p = safeJson(n && n.plan_meta, null); return !!(p && p.__v === 3 && p.metriMasine != null); }

// v52: boje operacija na jednom mestu (koristi ih i OrderCard i red čekanja na mašini)
const OP_BOJA = { stampa: '#2563eb', lakiranje: '#7c3aed', kasiranje: '#0891b2', rezanje: '#dc2626', rezanje_tabaka: '#0d9488', pravljenje_creva: '#4338ca', formatiranje: '#ea580c', kese: '#16a34a', spulne: '#9333ea' };

// v55: ljudske etikete tipova mašina (za grupisanje i filter dugmad u novom rasporedu)
const TIP_LABELE = { stampa: '🖨️ Štamparije', rezanje: '✂️ Rezači', rezanje_tabaka: '📄 Mašine za tabak', pravljenje_creva: '➰ Mašine za polucrevo', kese: '🛍️ Mašine za kese', spulne: '🧵 Špulne', kasiranje: '📚 Kaширка', formatiranje: '📐 Formatiranje', ostalo: '⚙️ Ostalo' };
// Redosled sekcija mašina u desnoj koloni (prati tok proizvodnje).
const TIP_REDOSLED = ['stampa', 'lakiranje', 'kasiranje', 'formatiranje', 'rezanje', 'rezanje_tabaka', 'pravljenje_creva', 'kese', 'spulne', 'ostalo'];

// v52: dve štamparije — dodaju se ako ih nema u sačuvanom parku (i posle "Reset mašina").
// Karakteristike (širina, brzina, setup...) menjaš klikom na karticu → "Uredi".
const STAMPA_MASINE = [
    { id: 'stampa-milinkovic', code: 'ST-01', name: 'Milinković', group: 'Štamparija', type: 'stampa', status: 'aktivna', minWidth: 200, maxWidth: 1300, maxDiameter: 800, core: 76, speed: 150, setupMin: 45, capabilities: ['flekso štampa', 'do 8 boja'], note: '' },
    { id: 'stampa-topolastika', code: 'ST-02', name: 'Topolastika', group: 'Štamparija', type: 'stampa', status: 'aktivna', minWidth: 200, maxWidth: 1300, maxDiameter: 800, core: 76, speed: 120, setupMin: 45, capabilities: ['flekso štampa'], note: '' },
    { id: 'stampa-maropack-karint', code: 'ST-03', name: 'Maropack Karint', group: 'Štamparija', type: 'stampa', status: 'aktivna', minWidth: 200, maxWidth: 1300, maxDiameter: 800, core: 76, speed: 150, setupMin: 45, capabilities: ['flekso štampa', 'do 8 boja', 'lakiranje'], note: 'Radi i štampu i lakiranje' },
];
// v55: mašine za TABAK (sečenje na tabake) i POLUCREVO (pravljenje creva).
// Dodaju se u park ako ih nema (isto kao štamparije), i posle „Reset mašina".
// Tip 'rezanje_tabaka' / 'pravljenje_creva' spaja ih sa nalozima te operacije.
const TABAK_MASINE = [
    { id: 'tabak-rezac-1', code: 'TB-01', name: 'Tabak sekač 1', group: 'Tabaci', type: 'rezanje_tabaka', status: 'aktivna', minWidth: 150, maxWidth: 1400, maxDiameter: 800, core: 76, speed: 120, setupMin: 30, capabilities: ['sečenje na tabake', 'format na meru'], note: '' },
    { id: 'tabak-rezac-2', code: 'TB-02', name: 'Tabak sekač 2', group: 'Tabaci', type: 'rezanje_tabaka', status: 'aktivna', minWidth: 150, maxWidth: 1200, maxDiameter: 800, core: 76, speed: 100, setupMin: 30, capabilities: ['sečenje na tabake'], note: '' },
];
const POLUCREVO_MASINE = [
    { id: 'crevo-1', code: 'PC-01', name: 'Mašina za crevo 1', group: 'Polucrevo', type: 'pravljenje_creva', status: 'aktivna', minWidth: 100, maxWidth: 1600, maxDiameter: 800, core: 76, speed: 140, setupMin: 40, capabilities: ['presavijanje', 'uzdužni var', 'falta'], note: '' },
    { id: 'crevo-2', code: 'PC-02', name: 'Mašina za crevo 2', group: 'Polucrevo', type: 'pravljenje_creva', status: 'aktivna', minWidth: 100, maxWidth: 1400, maxDiameter: 800, core: 76, speed: 120, setupMin: 40, capabilities: ['presavijanje', 'falta'], note: '' },
];
// Sve dopunske mašine koje garantujemo u parku (štamparije + tabak + polucrevo).
const DOP_MASINE = [...STAMPA_MASINE, ...TABAK_MASINE, ...POLUCREVO_MASINE];
function ensureStampa(list) {
    const arr = Array.isArray(list) ? list : [];
    const fali = DOP_MASINE.filter(sm => !arr.some(m => m.id === sm.id || String(m.name || '').trim().toLowerCase() === sm.name.toLowerCase()));
    return fali.length ? [...fali, ...arr] : list;
}
// Maropack Karint radi i ŠTAMPU i LAKIRANJE: osiguraj da (i već sačuvana) mašina ima „lakiranje"
// u Mogućnostima, da lakirni nalozi mogu na nju. Ne dira ostale mašine i ne briše postojeće mogućnosti.
function ensureLakKarint(list) {
    return (Array.isArray(list) ? list : []).map(m => {
        const jeKarint = String(m && m.id || '').toLowerCase().includes('maropack-karint')
            || String(m && m.name || '').trim().toLowerCase() === 'maropack karint';
        if (!jeKarint) return m;
        const caps = Array.isArray(m.capabilities) ? m.capabilities.slice() : [];
        if (!/lak/.test(caps.join(' ').toLowerCase())) caps.push('lakiranje');
        return { ...m, capabilities: caps };
    });
}

// v55: provera da li nalog sme na mašinu. Za tabak/polucrevo (koje erpMesCore ne poznaje)
// sudimo lokalno po tipu; za ostale operacije i dalje važi canMachineRun iz erpMesCore.
// v56: rezač koji ume PERFORACIJU — označava se rečju „perforacija"/„perf" u polju Mogućnosti
// na kartici mašine. Perforirani nalozi idu samo na takav rezač.
function masinaUmePerforaciju(m) {
    if (!m || m.type !== 'rezanje') return false;
    const caps = (Array.isArray(m.capabilities) ? m.capabilities : []).join(' ').toLowerCase();
    return /perfor|\bperf\b/.test(caps);
}
// Mašina radi LAKIRANJE ako joj „Mogućnosti" sadrže „lak" (npr. Maropack Karint — i štampa i lakiranje).
function masinaUmeLak(m) {
    const caps = (Array.isArray(m && m.capabilities) ? m.capabilities : []).join(' ').toLowerCase();
    return /lak/.test(caps);
}
function jeKompatibilna(machine, order, opts = {}) {
    if (!machine || !order) return { ok: false, reason: '—' };
    if (order.opTip === 'rezanje_tabaka' || order.opTip === 'pravljenje_creva') {
        if (machine.type !== order.opTip) return { ok: false, reason: 'Mašina nije za ' + String(order.opLabel || '').toLowerCase() };
        if (machine.status && machine.status !== 'aktivna') return { ok: false, reason: 'Mašina je zaustavljena' };
        // radna širina mašine (min/max) poštuje se isto kao kod ostalih mašina —
        // izmeniš li „Min/Max širina mm" na kartici, AI i ručna dodela to odmah uzimaju u obzir.
        const w = Number(order.width);
        if (Number.isFinite(w) && w > 0) {
            const minW = Number(machine.minWidth), maxW = Number(machine.maxWidth);
            if (Number.isFinite(maxW) && maxW > 0 && w > maxW) return { ok: false, reason: `Širina ${w} mm > max ${maxW} mm` };
            if (Number.isFinite(minW) && minW > 0 && w < minW) return { ok: false, reason: `Širina ${w} mm < min ${minW} mm` };
        }
        return { ok: true };
    }
    // v56: perforirani nalog ide SAMO na rezač koji ume perforaciju — tek kad je bar jedan rezač
    // tako označen (dok nije, ne filtriramo, da se postojeći plan ne polomi).
    if (order.opTip === 'rezanje' && order.perforacija && opts.anyPerfRezac && !masinaUmePerforaciju(machine)) {
        return { ok: false, reason: 'Nalog ima perforaciju — ovaj rezač je ne radi' };
    }
    // LAKIRANJE: ide na mašinu koja u „Mogućnosti" ima „lakiranje" (Maropack Karint radi i štampu i lak),
    // bez obzira na njen osnovni tip. Poštuje se status i radna širina kao i za ostale operacije.
    if (order.opTip === 'lakiranje') {
        if (!masinaUmeLak(machine)) return { ok: false, reason: 'Mašina ne radi lakiranje (dodaj „lakiranje" u Mogućnosti kartice)' };
        if (machine.status && machine.status !== 'aktivna') return { ok: false, reason: 'Mašina je zaustavljena' };
        const w = Number(order.width);
        if (Number.isFinite(w) && w > 0) {
            const minW = Number(machine.minWidth), maxW = Number(machine.maxWidth);
            if (Number.isFinite(maxW) && maxW > 0 && w > maxW) return { ok: false, reason: `Širina ${w} mm > max ${maxW} mm` };
            if (Number.isFinite(minW) && minW > 0 && w < minW) return { ok: false, reason: `Širina ${w} mm < min ${minW} mm` };
        }
        return { ok: true };
    }
    try { return canMachineRun(machine, order) || { ok: true }; } catch (e) { return { ok: true }; }
}

// v54: RADNE SMENE PO MAŠINI.
// Standardno: radnim danom (pon–pet) 2 smene, vikendom 0 (mašina ne radi).
// Izuzetak — KAŠIRKA i štampa „Maropack Karint" rade SAMO vikendom (subota+nedelja) po 2 smene,
//            a radnim danom (pon–pet) ne rade (0 smena).
// Sve se može izmeniti klikom na karticu mašine → „Uredi" (polja Smene radni dan / Smene vikend).
const DEF_SMENE_RADNIM = 2;             // sve mašine rade 2 smene dnevno
const DEF_SMENE_VIKEND = 0;             // vikendom po defaultu ne rade (osim izuzetaka)
// 1 smena = 8h, ali svaka smena ima 1h pauze → efektivan rad 7h = 420 min.
// Dakle dnevni kapacitet = 2 smene × 420 = 840 min (14h).
const SMENA_MIN = 420;
function jeVikendMasina(m) {
    const id = String(m && m.id || '').toLowerCase();
    const naziv = String(m && m.name || '').toLowerCase();
    return (m && m.type === 'kasiranje') || id.includes('maropack') || naziv.includes('maropack');
}
// Popuni podrazumevane smene ako nisu zadate (ne gazi ručno sačuvane vrednosti).
function primeniSmene(list) {
    return (Array.isArray(list) ? list : []).map(m => {
        const o = { ...m };
        const vikendOnly = jeVikendMasina(o);   // Maropack Karint + kaширka: samo vikendom
        if (o.smeneRadnim === undefined || o.smeneRadnim === null || o.smeneRadnim === '') o.smeneRadnim = vikendOnly ? 0 : DEF_SMENE_RADNIM;
        if (o.smeneVikend === undefined || o.smeneVikend === null || o.smeneVikend === '') o.smeneVikend = vikendOnly ? 2 : DEF_SMENE_VIKEND;
        return o;
    });
}
// Broj smena za dati dan: vikend (ned=0, sub=6) → smeneVikend, radni dan → smeneRadnim.
function smeneZaDan(machine, date) {
    const dow = date.getDay();
    const vikend = dow === 0 || dow === 6;
    const r = Number(vikend ? (machine && machine.smeneVikend) : (machine && machine.smeneRadnim));
    if (Number.isFinite(r) && r >= 0) return r;
    return vikend ? DEF_SMENE_VIKEND : DEF_SMENE_RADNIM;
}
// Raspoložive smene na toj mašini od danas do roka (uključivo), po kalendaru (vikend/radni).
function brojSmenaDoRoka(machine, rokDate) {
    if (!rokDate || Number.isNaN(rokDate.getTime())) return null;
    const d = new Date(); d.setHours(0, 0, 0, 0);
    const kraj = new Date(rokDate); kraj.setHours(0, 0, 0, 0);
    if (kraj < d) return 0;
    let smene = 0, guard = 0;
    for (let cur = new Date(d); cur <= kraj && guard < 3660; cur.setDate(cur.getDate() + 1), guard++) smene += smeneZaDan(machine, cur);
    return smene;
}

// Redosled faza jednog naloga (štampa → lakiranje → kaширanje → formatiranje → rezanje …).
const REDOSLED_FAZA = { stampa: 1, lakiranje: 2, kasiranje: 3, formatiranje: 4, rezanje: 5, rezanje_tabaka: 5, pravljenje_creva: 6, kese: 6, spulne: 7, ostalo: 9 };
// Kad se faza završi: krećući od datuma „od", troši dnevni kapacitet mašine (smene × 420),
// preskačući dane kad mašina ne radi (npr. kaширka radnim danom). Vraća datum završetka ili null.
function zavrsiFazu(machine, minuti, odDatuma) {
    const cur = new Date(odDatuma); cur.setHours(0, 0, 0, 0);
    let preostalo = Math.max(0, Number(minuti) || 0);
    if (preostalo <= 0) return cur;
    let guard = 0;
    while (preostalo > 0 && guard < 4000) {
        const kap = smeneZaDan(machine, cur) * SMENA_MIN;
        if (kap > 0) { preostalo -= kap; if (preostalo <= 0) return new Date(cur); }
        cur.setDate(cur.getDate() + 1); guard++;
    }
    return null;   // mašina nikad ne radi — ne može se završiti
}

// v52: TRAJANJE NALOGA NA KONKRETNOJ MAŠINI.
// Formula: setup mašine (min) + metri / brzina mašine (m/min).
// Ako nalog ima ručno uneto trajanje (trajanje_min u bazi), ono ima prednost.
// Promeniš li brzinu/setup na kartici mašine — sva vremena i zauzeće smene se preračunaju.
function calcDurationMin(machine, order) {
    if (!order) return 0;
    const rucno = Number(order.trajanjeRucno || 0);
    if (rucno > 0) return rucno;                                   // ručno uneto ima prednost
    // KESE: prave se po KOMADIMA, ne po metrima → metraža im je 0 pa su svi padali na 30 min.
    // Ispravno: vreme = setup + broj_komada / (brzina × BAN). „Ban" = koliko kesa ide popreko
    // (2 trake → 2 kese po taktu → upola kraće vreme). Brzina kese je u KOMADIMA/min (po traci).
    if (['kese', 'kesa'].includes(String(order.opTip || order.type || '').toLowerCase())) {
        const kom = Number(order.komada || order.kom || order.kolicinaUkupno || 0);
        const ban = Math.max(1, Number(order.ban) || 1);
        const speed = Number(machine && machine.speed) || 0;
        const setup = Number(machine && machine.setupMin) || 0;
        if (kom > 0 && speed > 0) return Math.max(10, Math.round(setup + kom / (speed * ban)));
    }
    return procenaMinNaMasini(machine, order.metri) || Number(order.durationMin || 60);
}

const styles = {
    page: { padding: 24, background: '#f1f5f9', minHeight: '100vh', fontFamily: 'Inter, system-ui, sans-serif' },
    hero: { background: 'linear-gradient(135deg,#0f172a,#1e3a8a)', color: 'white', borderRadius: 24, padding: 24, boxShadow: '0 14px 35px rgba(15,23,42,.18)' },
    card: { background: 'white', border: '1px solid #e2e8f0', borderRadius: 18, boxShadow: '0 8px 25px rgba(15,23,42,.06)' },
    btn: { border: 0, borderRadius: 12, padding: '10px 14px', fontWeight: 800, cursor: 'pointer' },
    input: { width: '100%', border: '1px solid #cbd5e1', borderRadius: 10, padding: '9px 10px', fontWeight: 700, color: '#0f172a', background: '#fff' }
};

function KPI({ label, value, sub }) {
    return <div style={{ ...styles.card, padding: 16 }}>
        <div style={{ fontSize: 12, color: '#64748b', fontWeight: 900, textTransform: 'uppercase' }}>{label}</div>
        <div style={{ fontSize: 28, fontWeight: 950, color: '#0f172a', marginTop: 8 }}>{value}</div>
        <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 3 }}>{sub}</div>
    </div>;
}

function Badge({ children, color = '#0f172a' }) {
    return <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 8px', borderRadius: 999, background: color + '15', color, fontSize: 11, fontWeight: 900, border: `1px solid ${color}30` }}>{children}</span>;
}

function OrderCard({ order, onDragStart, compact = false }) {
    const s = statusByKey(order.status);
    const opBoja = OP_BOJA[order.opTip] || '#64748b';
    return <div draggable onDragStart={e => onDragStart(e, order.id)} style={{ background: '#fff', border: '1px solid #dbeafe', borderLeft: `5px solid ${opBoja}`, borderRadius: 14, padding: compact ? 10 : 12, marginBottom: 10, cursor: 'grab', boxShadow: '0 6px 14px rgba(15,23,42,.05)' }}>
        {/* Tip operacije — istaknuto, da znaš na koju mašinu ide */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, background: opBoja, color: '#fff', borderRadius: 999, padding: '4px 11px', fontSize: 12, fontWeight: 950 }}>{order.opIkona} {order.opLabel}</span>
            <Badge color={s.color}>{s.label}</Badge>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'start' }}>
            <div>
                <div style={{ fontWeight: 950, color: '#0f172a', fontSize: 13 }}>{order.id}</div>
                <div style={{ fontSize: 13, fontWeight: 800, color: '#334155', marginTop: 2 }}>{order.title}</div>
            </div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6, marginTop: 10, fontSize: 12 }}>
            <div><b>{['kese', 'kesa'].includes(String(order.opTip || order.type || '').toLowerCase()) ? (Number(order.komada || order.kom || 0).toLocaleString('sr-RS') + ' kom') : (order.metri ? order.metri.toLocaleString('sr-RS') + ' m' : '—')}</b><br /><span style={{ color: '#64748b' }}>{['kese', 'kesa'].includes(String(order.opTip || order.type || '').toLowerCase()) ? 'komada' : (order.brojTraka > 1 ? 'matična rolna' : 'količina')}</span></div>
            <div><b>{order.width} mm</b><br /><span style={{ color: '#64748b' }}>širina</span></div>
            <div><b>{order.rok ? new Date(order.rok).toLocaleDateString('sr-RS') : '—'}</b><br /><span style={{ color: '#64748b' }}>rok</span></div>
        </div>
        {/* v52.1: dodatni podaci — da planer vidi sve bitno bez otvaranja naloga */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 8 }}>
            {order.brojTraka > 1 && <Badge color="#dc2626">{order.brojTraka} traka · uk. {Number(order.kolicinaUkupno || 0).toLocaleString('sr-RS')} m</Badge>}
            {order.kom > 0 && <Badge color="#0891b2">{Number(order.kom).toLocaleString('sr-RS')} kom</Badge>}
            {order.brojBoja > 0 && <Badge color="#7c3aed">{order.brojBoja} boja</Badge>}
            {order.tipProizvoda && <Badge color="#334155">{order.tipProizvoda}</Badge>}
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 8, fontSize: 11.5, color: '#64748b' }}>
            <span>👤 {order.customer || '—'}</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 900, color: order.priority === 'hitno' ? '#dc2626' : order.priority === 'visok' ? '#ea580c' : '#16a34a' }}>
                {order.priority === 'hitno' ? '🔴' : order.priority === 'visok' ? '🟠' : '🟢'} {order.priority}
            </span>
        </div>
    </div>;
}

// ─────────────────────────────────────────────────────────────────────────────
// v56: PREGLEDNOST — jedna „pločica naloga" (kupac · proizvod → 🖨 operacija · pun kod
//      → metri) + rok koji UVEK nosi nedelju (KW), a datum dodatno kad je unet u templejtu.
//      Koristi se u listi „Nalozi za raspored" i u redu čekanja na mašini.
// ─────────────────────────────────────────────────────────────────────────────
function isoNedelja(d) {
    if (!d || Number.isNaN(d.getTime())) return '';
    const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    const day = (t.getUTCDay() + 6) % 7;            // pon=0 … ned=6
    t.setUTCDate(t.getUTCDate() - day + 3);          // četvrtak te ISO-nedelje
    const first = new Date(Date.UTC(t.getUTCFullYear(), 0, 4));
    const week = 1 + Math.round(((t - first) / 86400000 - 3 + ((first.getUTCDay() + 6) % 7)) / 7);
    return 'KW ' + week;
}
// Rok: nedelja (KW) je obavezna — iz templejta (order.nedelja) ili izračunata iz datuma.
// Datum se prikazuje samo kad postoji. Boja po hitnosti (crveno <2 dana, žuto ≤7, zeleno dalje).
function rokInfo(order) {
    const d = order && order.rok ? new Date(order.rok) : null;
    const imaDatum = d && !Number.isNaN(d.getTime());
    const kw = (order && order.nedelja) || (imaDatum ? isoNedelja(d) : '');
    const dStr = imaDatum ? d.toLocaleDateString('sr-RS', { day: 'numeric', month: 'numeric' }) : '';
    let dana = null;
    if (imaDatum) { const now = new Date(); now.setHours(0, 0, 0, 0); dana = Math.round((d.getTime() - now.getTime()) / 86400000); }
    const boja = dana == null ? { bg: '#dcfce7', fg: '#16a34a' }
        : dana < 2 ? { bg: '#fee2e2', fg: '#dc2626' }
            : dana <= 7 ? { bg: '#fef3c7', fg: '#b45309' }
                : { bg: '#dcfce7', fg: '#16a34a' };
    let txt = 'rok';
    if (kw) txt += ' ' + kw;
    if (dStr) txt += (kw ? ' · ' : ' ') + dStr;
    if (!kw && !dStr) txt = 'rok —';
    return { txt, boja };
}
function RokChip({ order }) {
    const { txt, boja } = rokInfo(order);
    return <span style={{ fontSize: 11, fontWeight: 800, padding: '3px 8px', borderRadius: 999, whiteSpace: 'nowrap', background: boja.bg, color: boja.fg }}>{txt}</span>;
}
// Pločica naloga — ista svuda. durMin = vreme baš na toj mašini (null → bez vremena, npr. u listi).
function Plocica({ order, durMin = null, celoNalog = '', selected = false, onClick = null, onDragStart = null }) {
    const op = OP_BOJA[order.opTip] || '#64748b';
    return <div onClick={onClick || undefined} draggable={!!onDragStart} onDragStart={onDragStart || undefined}
        style={{ display: 'flex', alignItems: 'stretch', background: selected ? '#ecfdf5' : '#fff', border: '1px solid ' + (selected ? '#16a34a' : '#e2e8f0'), borderRadius: 12, overflow: 'hidden', cursor: onClick ? 'pointer' : (onDragStart ? 'grab' : 'default'), boxShadow: '0 2px 6px rgba(15,23,42,.05)', minWidth: 0 }}>
        <div style={{ width: 5, flex: '0 0 5px', background: op }} />
        <div style={{ flex: 1, minWidth: 0, padding: '8px 11px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, fontWeight: 900, fontSize: 13, color: '#0f172a' }}>
                <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flex: '0 1 auto' }}>{order.customer || '—'}</span>
                <span style={{ color: '#94a3b8' }}>·</span>
                <span style={{ color: '#475569', fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flex: '1 1 auto', minWidth: 0 }}>{order.title}</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 3, minWidth: 0 }} title={order.id}>
                <span style={{ fontWeight: 900, color: op, fontSize: 11, textTransform: 'uppercase', letterSpacing: .3, whiteSpace: 'nowrap' }}>{order.opIkona} {order.opLabel}</span>
                <span style={{ color: '#94a3b8' }}>·</span>
                <span style={{ fontFamily: 'ui-monospace,Menlo,Consolas,monospace', fontWeight: 700, fontSize: 11, color: '#475569', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>{order.id}</span>
            </div>
            <div style={{ fontSize: 11.5, color: '#94a3b8', marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {['kese', 'kesa'].includes(String(order.opTip || order.type || '').toLowerCase()) ? (Number(order.komada || order.kom || 0).toLocaleString('sr-RS') + ' kom') : (order.metri ? order.metri.toLocaleString('sr-RS') + ' m' : '—')}{order.brojBoja > 0 ? ' · ' + order.brojBoja + ' boja' : ''}{order.brojTraka > 1 ? ' · ' + order.brojTraka + ' trake' : ''}{order.perforacija ? ' · ✂️ perf' : ''}{celoNalog ? '  ·  ' + celoNalog : ''}
            </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', justifyContent: 'center', gap: 5, padding: '8px 10px', borderLeft: '1px solid #f1f5f9' }}>
            {durMin != null && <div style={{ fontSize: 15, fontWeight: 900, color: '#0f172a', whiteSpace: 'nowrap', textAlign: 'right' }}>≈{durMin} min<div style={{ fontSize: 9, fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: .3 }}>na mašini</div></div>}
            <RokChip order={order} />
        </div>
    </div>;
}
// Rezime mašine (zaglavlje kartice) u 4 stila — prekidač A/B/C/D iznad. A je podrazumevani.
function MasinaRezime({ machine, naloga, loadMin, kapDan, stil }) {
    const z = kapDan > 0 ? Math.min(100, Math.round(loadMin / kapDan * 100)) : 0;
    const h = loadMin / 60;
    const hStr = (h >= 10 ? h.toFixed(0) : h.toFixed(1)) + ' h';
    const dana = kapDan > 0 ? Math.ceil(loadMin / kapDan) : 0;
    const danLbl = dana === 1 ? 'dan' : 'dana';
    const boja = z >= 90 ? '#dc2626' : z >= 60 ? '#2563eb' : '#16a34a';
    if (stil === 'B') {
        return <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 10 }}>
            <div style={{ position: 'relative', width: 54, height: 54, borderRadius: '50%', flex: '0 0 auto', background: 'conic-gradient(' + boja + ' ' + z + '%, #e2e8f0 0)' }}>
                <div style={{ position: 'absolute', inset: 6, borderRadius: '50%', background: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 900, fontSize: 13 }}>{z}%</div>
            </div>
            <div style={{ fontSize: 12, color: '#475569' }}>
                <div style={{ fontWeight: 900, color: '#0f172a', fontSize: 13 }}>{naloga} naloga · {hStr}</div>
                <div>≈ {dana} {danLbl} posla</div>
            </div>
        </div>;
    }
    if (stil === 'C') {
        return <div style={{ marginTop: 10, borderRadius: 12, overflow: 'hidden', border: '1px solid #e2e8f0' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', background: 'linear-gradient(135deg,#0f172a,#1e3a8a)', color: '#fff' }}>
                <div style={{ fontWeight: 900 }}>{naloga} naloga</div>
                <div style={{ marginLeft: 'auto', textAlign: 'right' }}><div style={{ fontSize: 18, fontWeight: 900, lineHeight: 1 }}>{z}%</div><div style={{ fontSize: 9, opacity: .8 }}>zauzetost</div></div>
            </div>
            <div style={{ padding: '8px 12px', fontSize: 12, color: '#475569', display: 'flex', gap: 14 }}>
                <span><b style={{ color: '#0f172a' }}>{hStr}</b> ukupno</span><span>≈ <b style={{ color: '#0f172a' }}>{dana}</b> {danLbl}</span>
            </div>
        </div>;
    }
    if (stil === 'D') {
        return <div style={{ marginTop: 10 }}>
            <div style={{ display: 'flex', height: 16, borderRadius: 8, overflow: 'hidden', border: '1px solid #e2e8f0', background: 'repeating-linear-gradient(135deg,#f8fafc,#f8fafc 6px,transparent 6px,transparent 12px)' }}>
                <div style={{ width: z + '%', background: boja }} />
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: '#64748b', marginTop: 4, fontWeight: 700 }}>
                <span>{naloga} naloga · {hStr}</span><span>{z}% dana · ≈{dana} {danLbl}</span>
            </div>
        </div>;
    }
    // A — kompakt traka (podrazumevano)
    return <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 10, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 140 }}>
            <div style={{ height: 8, borderRadius: 999, background: '#e2e8f0', overflow: 'hidden' }}><div style={{ width: z + '%', height: '100%', background: boja }} /></div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: '#64748b', marginTop: 4, fontWeight: 700 }}><span>zauzetost {z}%</span><span>{naloga} naloga · {hStr}</span></div>
        </div>
        <span style={{ fontSize: 10.5, fontWeight: 800, borderRadius: 999, padding: '3px 9px', background: '#f1f5f9', color: '#475569', whiteSpace: 'nowrap' }}>≈ {dana} {danLbl} posla</span>
    </div>;
}

function MachineEditModal({ machine, onClose, onSave }) {
    const [m, setM] = useState(machine || {});
    React.useEffect(() => { setM(machine || {}); }, [machine]);
    if (!machine) return null;
    const set = (k, v) => setM(prev => ({ ...prev, [k]: v }));
    return <div style={{ position: 'fixed', inset: 0, zIndex: 50, background: 'rgba(15,23,42,.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
        <div style={{ ...styles.card, width: 'min(760px, 96vw)', padding: 20 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                <div><div style={{ fontSize: 12, color: '#64748b', fontWeight: 900 }}>KARTICA MAŠINE</div><h2 style={{ margin: 0, fontSize: 24 }}>{m.name}</h2></div>
                <button style={{ ...styles.btn, background: '#f1f5f9' }} onClick={onClose}>×</button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 12 }}>
                {[['name', 'Naziv'], ['code', 'Šifra'], ['status', 'Status'], ['maxWidth', 'Max širina mm'], ['minWidth', 'Min širina mm'], ['maxDiameter', 'Max Ø mm'], ['core', 'Hilzna'], ['speed', 'Brzina'], ['setupMin', 'Setup min'], ['smeneRadnim', 'Smene radni dan'], ['smeneVikend', 'Smene vikend (sub+ned)']].map(([k, l]) => <label key={k} style={{ fontSize: 12, color: '#64748b', fontWeight: 900 }}>{l}<input style={styles.input} value={m[k] ?? ''} onChange={e => set(k, e.target.value)} /></label>)}
            </div>
            <div style={{ marginTop: 8, fontSize: 11.5, color: '#64748b' }}>Smene po danu: radnim danom „Smene radni dan", subotom i nedeljom „Smene vikend". 1 smena = 8h sa 1h pauze → efektivan rad 7h (420 min). 2 smene = 14h dnevno. Vikend = 0 znači da mašina vikendom ne radi.</div>
            <label style={{ display: 'block', marginTop: 12, fontSize: 12, color: '#64748b', fontWeight: 900 }}>Mogućnosti / karakteristike<textarea style={{ ...styles.input, minHeight: 80 }} value={(m.capabilities || []).join(', ')} onChange={e => set('capabilities', e.target.value.split(',').map(x => x.trim()).filter(Boolean))} /></label>
            <label style={{ display: 'block', marginTop: 12, fontSize: 12, color: '#64748b', fontWeight: 900 }}>Napomena<textarea style={{ ...styles.input, minHeight: 80 }} value={m.note || ''} onChange={e => set('note', e.target.value)} /></label>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 16 }}>
                <button style={{ ...styles.btn, background: '#f1f5f9' }} onClick={onClose}>Odustani</button>
                <button style={{ ...styles.btn, background: '#0f172a', color: 'white' }} onClick={() => onSave(m)}>Sačuvaj mašinu</button>
            </div>
        </div>
    </div>;
}

export default function MachineSchedulerPRO({ db = {}, msg }) {
    const [machines, setMachines] = useState(DEFAULT_MACHINES);
    // Pravi nalozi iz baze (db.master_nalozi / db.nalozi) → format koji scheduler koristi.
    // ⚠ REDOSLED BITAN: naloziZivi MORA biti deklarisan PRE orders memo-a koji ga čita —
    // obrnuto u produkcijskom (minifikovanom) buildu baca "Cannot access before initialization".
    // v54.1: sveži operativni nalozi nezavisno od parenta — radnikov START/ZAVRŠI sa
    // telefona menja bazu, a ovaj kanal povuče promenu i kalendar se ODMAH preračuna.
    const [naloziZivi, setNaloziZivi] = useState(_naloziCache);  // v55: instant iz keša na povratku
    useEffect(() => {
        let ziv = true;
        const prikazi = (arr) => { _naloziCache = arr; if (ziv) setNaloziZivi(arr); };
        // Upis plan_meta za naloge kojima fali (novi nalozi / prvo punjenje). Menja SAMO
        // kolonu plan_meta (ne dira ništa drugo). Anti-petlja: svaki id obradimo jednom.
        const backfillPM = (redovi) => {
            try {
                const upis = [];
                for (const n of (redovi || [])) {
                    if (!n || n.id == null || _planMetaUradjeno.has(n.id)) continue;
                    if (_imaPM(n)) { _planMetaUradjeno.add(n.id); continue; }
                    const pm = izracunajPlanMeta(n);
                    if (pm) { upis.push({ id: n.id, pm }); _planMetaUradjeno.add(n.id); }
                }
                if (!upis.length) return;
                (async () => {
                    for (let i = 0; i < upis.length; i += 20) {
                        const grupa = upis.slice(i, i + 20);
                        try { await Promise.all(grupa.map(u => supabase.from('operativni_nalozi').update({ plan_meta: u.pm }).eq('id', u.id))); } catch (e) { }
                    }
                })();
            } catch (e) { }
        };
        const obradi = (data, puno) => {
            // Prvi put (pun select) — zapamti lagane kolone za sledeća učitavanja.
            if (puno && data.length) {
                const cols = Object.keys(data[0]).filter(c => !_PM_TESKE.includes(c));
                if (!cols.includes('plan_meta')) cols.push('plan_meta');
                _upisiLightCols(cols.join(','));
            }
            const bez = data.filter(n => n && n.id != null && !_imaPM(n));
            if (bez.length && !puno) {
                // Lagano učitani nalozi bez keša (novi) → ciljano povuci PUN red za njih i spoji,
                // da metraža/perforacija budu tačni; ostali su već tačni preko plan_meta keša.
                const ids = bez.map(n => n.id);
                supabase.from('operativni_nalozi').select('*').in('id', ids).then((r) => {
                    const full = r.data || []; const m = {}; full.forEach(x => { m[x.id] = x; });
                    prikazi(data.map(n => m[n.id] || n));
                    backfillPM(full);
                }).catch(() => { });
            } else if (bez.length && puno) {
                backfillPM(bez);   // već imamo pune redove — samo upis keša
            }
            prikazi(data);
        };
        async function sveziNalozi() {
            try {
                const lightCols = _citajLightCols();
                const puno = !lightCols;
                const sel = lightCols || '*';
                const { data, error } = await supabase.from('operativni_nalozi').select(sel).limit(2000);
                if (error) {
                    // Lagane kolone možda zastarele (promena šeme) → očisti i padni na pun select.
                    if (!puno) { _upisiLightCols(''); const r2 = await supabase.from('operativni_nalozi').select('*').limit(2000); if (Array.isArray(r2.data)) obradi(r2.data, true); }
                    return;
                }
                if (Array.isArray(data)) obradi(data, puno);
            } catch (e) { /* zadrži poslednje poznato */ }
        }
        sveziNalozi();   // INICIJALNO učitavanje ODMAH na otvaranju plana.
        let debT = null;
        const sveziDeb = () => { clearTimeout(debT); debT = setTimeout(sveziNalozi, 700); };  // sažmi navalu promena (realtime echo)
        const ch = supabase.channel('plan-nalozi-' + Math.random().toString(36).slice(2))
            .on('postgres_changes', { event: '*', schema: 'public', table: 'operativni_nalozi' }, () => sveziDeb())
            .subscribe();
        const onEvt = () => sveziDeb();
        window.addEventListener('maropack:nalozi-changed', onEvt);
        // i plan od kolega u drugom tabu/računaru (prevučen nalog) — na 20s
        const t = setInterval(async () => { try { setPlan(await loadProductionPlan()); } catch (e) { } }, 20000);
        return () => { ziv = false; clearTimeout(debT); try { supabase.removeChannel(ch); } catch (e) { } window.removeEventListener('maropack:nalozi-changed', onEvt); clearInterval(t); };
    }, []);

    const orders = useMemo(() => {
        // Jedna kartica PO OPERACIJI (štampa, rezanje, kaширanje...) — svaka ide na svoju mašinu.
        // Materijal se preskače (ne raspoređuje se na mašinu za štampu/rez).
        const izvor = (Array.isArray(naloziZivi) && naloziZivi.length) ? naloziZivi : (Array.isArray(db.nalozi) && db.nalozi.length ? db.nalozi : (db.master_nalozi || []));
        const tipOperacije = (n) => {
            const t = String(n.tip_naloga || n.vrsta || n.naziv || "").toLowerCase();
            if (t.includes("štamp") || t.includes("stamp")) return { k: "stampa", l: "ŠTAMPA", ikona: "🖨️" };
            if (t.includes("lak")) return { k: "lakiranje", l: "LAKIRANJE", ikona: "✨" };
            if (t.includes("kaš") || t.includes("kas")) return { k: "kasiranje", l: "KAŠIRANJE", ikona: "📚" };
            if (t.includes("tabak") || t.includes("tabac")) return { k: "rezanje_tabaka", l: "REZANJE TABAKA", ikona: "📄" };
            if (t.includes("crev") || t.includes("polucrev")) return { k: "pravljenje_creva", l: "PRAVLJENJE CREVA", ikona: "➰" };
            if (t.includes("perf") || t.includes("rez")) return { k: "rezanje", l: "REZANJE", ikona: "✂️" };
            if (t.includes("format")) return { k: "formatiranje", l: "FORMATIRANJE", ikona: "📐" };
            if (t.includes("kes")) return { k: "kese", l: "KESE", ikona: "🛍️" };
            if (t.includes("špul") || t.includes("spul")) return { k: "spulne", l: "ŠPULNE", ikona: "🧵" };
            if (t.includes("mater")) return { k: "materijal", l: "MATERIJAL", ikona: "📦" };
            return { k: "ostalo", l: "OPERACIJA", ikona: "⚙️" };
        };
        const out = [];
        (izvor || []).forEach((n) => {
            const op = tipOperacije(n);
            if (op.k === "materijal") return;   // materijal se ne raspoređuje na mašinu
            const st = String(n.status || "ceka").toLowerCase();
            // "stiglo iz štamparije" = štampa je gotova (materijal se vratio) → tretira se kao ZAVRŠENO,
            // pa se štampa ne prikazuje kao "čeka" i ne blokira kaширanje/rezanje.
            // "poslato u štampariju" = radi se eksterno (u toku), ne "čeka".
            const status = (st.indexOf("zavr") === 0 || st.indexOf("stiglo") >= 0) ? "zavrseno"
                : (st.indexOf("radi") === 0 || st.indexOf("toku") >= 0 || st.indexOf("poslato") >= 0) ? "u_radu"
                    : "ceka";
            const ex = extraktNalog(n);
            // JEDAN izvor istine za metražu na mašini (uključuje kaширanje-prolaze i „mono se ne kašira";
            // NE pušta broj komada/kg da procuri kao metre). Isti proračun koristi i „gotov ~" u listi.
            const metri = metriZaMasinu(n, op.k);
            out.push({
                id: String(n.broj_naloga || n.broj || n.id || ""),
                opTip: op.k, opLabel: op.l, opIkona: op.ikona, type: op.k,
                title: n.proizvod || n.naziv || n.prod || "Nalog",
                customer: n.kupac || "",
                width: Number(n.sir || n.sirina || n.idealnaSirinaMaterijala || 0) || ex.sirina || "—",
                metri,
                kolicinaUkupno: ex.kolicina, brojTraka: ex.brojTraka, kom: ex.kom, komada: ex.komada, ban: ex.ban, brojBoja: ex.brojBoja, tipProizvoda: ex.tipProizvoda,
                rok: n.rok || n.rok_isporuke || n.datum_isporuke || n.deadline || ex.rok || "",
                // Nedelja isporuke (KW) — obavezna za prikaz roka; iz templejta, ili se izračuna iz datuma.
                nedelja: (function () { try { if (ex && ex.nedeljaIsporuke != null && ex.nedeljaIsporuke !== "") return ex.nedeljaIsporuke; const t = (n.parametri && n.parametri.template) || n.template || {}; return n.nedelja_isporuke || n.nedeljaIsporuke || t.nedeljaIsporuke || t.nedelja_isporuke || ""; } catch (e) { return ""; } })(),
                perforacija: (ex && ex.perforacija != null) ? ex.perforacija : imaPerforaciju(n),   // v56: za rutiranje na rezač; v57: iz keša kad postoji
                trajanjeRucno: Number(n.trajanje_min || n.durationMin || 0),   // ručno uneto ima prednost
                durationMin: Math.max(30, Math.round(metri / 100)) || 60,        // fallback kad mašina nema brzinu
                priority: n.prioritet || n.priority || "normalno",
                status,
                statusRaw: st,                                    // sirovi status (poslato_stampariji...)
                start_ts: n.start_ts || n.pocetak_ts || null,     // za preostalo vreme naloga u radu
            });
        });
        return out;
    }, [db.master_nalozi, db.nalozi, naloziZivi]);  // v57: osveži kad stigne sveža/dopunjena lista
    // v53: status svake operacije po glavnom nalogu — da red čekanja pokaže
    // "⏳ čeka ŠTAMPU" kad prethodna operacija istog naloga nije završena.
    const opStatusi = useMemo(() => mapaOperacija((Array.isArray(naloziZivi) && naloziZivi.length) ? naloziZivi : (Array.isArray(db.nalozi) && db.nalozi.length ? db.nalozi : (db.master_nalozi || []))), [db.nalozi, db.master_nalozi, naloziZivi]);
    const [plan, setPlan] = useState({});
    const [filter, setFilter] = useState('sve');
    const [prikaz, setPrikaz] = useState('masine'); // 'masine' | 'kalendar'
    const [editing, setEditing] = useState(null);
    const [trace, setTrace] = useState([]);
    const [dragOrder, setDragOrder] = useState(null);
    // v55: „izaberi nalog → dodeli na mašinu" (umesto samo drag/drop) + pretraga/filter naloga + mobilni panel
    const [selId, setSelId] = useState(null);       // izabrani nalog za dodelu
    const [pretraga, setPretraga] = useState('');    // pretraga naloga levo
    const [opFilter, setOpFilter] = useState('sve'); // filter naloga po operaciji
    const [panelOpen, setPanelOpen] = useState(false); // mobilni panel „Nalozi za raspored"
    // v56: stil kartice mašine (A/B/C/D) — prekidač iznad, izbor se pamti po korisniku.
    const [stilKartice, setStilKartice] = useState(() => { try { return localStorage.getItem('mp_stil_masine') || 'A'; } catch (e) { return 'A'; } });
    const promeniStil = (s) => { setStilKartice(s); try { localStorage.setItem('mp_stil_masine', s); } catch (e) { } };

    useEffect(() => {
        (async () => {
            const ucitane = await loadMachines();
            const sve = primeniSmene(ensureLakKarint(ensureStampa(ucitane)));
            if (JSON.stringify(sve) !== JSON.stringify(ucitane)) await saveMachines(sve);   // štamparije + smene upisane trajno
            setMachines(sve);
            setPlan(await loadProductionPlan()); setTrace(getTraceLog());
        })();
    }, []);

    const orderMap = useMemo(() => Object.fromEntries(orders.map(o => [o.id, o])), [orders]);
    // v56: da li je ijedan rezač označen kao perf-sposoban; ako nije, perf-filter se ne primenjuje.
    const anyPerfRezac = useMemo(() => (machines || []).some(masinaUmePerforaciju), [machines]);
    const kompatibilna = (m, o) => jeKompatibilna(m, o, { anyPerfRezac });
    const plannedIds = useMemo(() => new Set(Object.values(plan).flat()), [plan]);
    // Koja operacija je na kojoj mašini (za računanje vremena po nalogu)
    const orderMachine = useMemo(() => { const m = {}; Object.entries(plan).forEach(([mid, ids]) => (ids || []).forEach(id => { m[id] = mid; })); return m; }, [plan]);
    const machineById = useMemo(() => Object.fromEntries(machines.map(m => [m.id, m])), [machines]);
    // Predstavnik po tipu operacije — za neraspoređenu fazu uzmemo prvu mašinu tog tipa
    // (zbog njenog rasporeda smena: npr. kaширka radi samo vikendom).
    const machineByType = useMemo(() => { const m = {}; machines.forEach(x => { if (!m[x.type]) m[x.type] = x; }); return m; }, [machines]);
    // UKUPNO VREME I PROJEKCIJA ZAVRŠETKA PO NALOGU.
    // Faze idu REDOM (štampa → kaширanje → rezanje), svaka na svojoj mašini sa svojim smenama.
    // Ne sabira se samo zbir minuta: kaширanje može da napreduje tek vikendom, pa „gotov"
    // zavisi od redosleda i kalendara smena svake mašine. Rezultat: ukupno min, broj faza, datum „gotov".
    const nalogUkupno = useMemo(() => {
        const danas = new Date(); danas.setHours(0, 0, 0, 0);
        const grupe = {};
        orders.forEach(o => {
            if (o.status === 'zavrseno') return;                 // završene faze se ne računaju
            const ref = canonRef(o.id);
            (grupe[ref] = grupe[ref] || []).push(o);
        });
        const acc = {};
        Object.entries(grupe).forEach(([ref, ops]) => {
            const sorted = [...ops].sort((a, b) => (REDOSLED_FAZA[a.opTip] || 9) - (REDOSLED_FAZA[b.opTip] || 9));
            let cursor = new Date(danas), min = 0, faza = 0, gotov = new Date(danas), ok = true;
            sorted.forEach(o => {
                const mach = machineById[orderMachine[o.id]] || machineByType[o.opTip] || null;
                const d = calcDurationMin(mach, o);
                min += d; faza += 1;
                if (!ok) return;
                const kraj = zavrsiFazu(mach, d, cursor);        // završetak ove faze (po kalendaru mašine)
                if (!kraj) { ok = false; gotov = null; return; }
                gotov = kraj;
                cursor = new Date(kraj); cursor.setDate(cursor.getDate() + 1);   // sledeća faza kreće sutradan
            });
            acc[ref] = { min, faza, gotovDatum: gotov };
        });
        return acc;
    }, [orders, orderMachine, machineById, machineByType]);
    // FIX: iz "Nalozi za raspored" izbaci i ZAVRŠENE naloge (ne samo one koji su na mašini) —
    // završena operacija se više ne raspoređuje, pa ne treba da visi u bazenu.
    const unplanned = orders.filter(o => !plannedIds.has(o.id) && o.status !== 'zavrseno');
    const shownMachines = machines.filter(m => filter === 'sve' || m.type === filter);
    const totals = useMemo(() => {
        const poId = Object.fromEntries(machines.map(m => [m.id, m]));
        let minutes = 0;
        Object.entries(plan).forEach(([mid, ids]) => (ids || []).forEach(id => { const o = orderMap[id]; if (o && o.status !== 'zavrseno') minutes += calcDurationMin(poId[mid], o); }));
        return { machines: machines.length, active: machines.filter(m => m.status === 'aktivna').length, planned: plannedIds.size, minutes };
    }, [machines, plannedIds, plan, orderMap]);

    // Snimi plan; ako je neko drugi u međuvremenu izmenio, osveži i javi (bez pregaza).
    async function snimiPlan(next) {
        const r = await saveProductionPlan(next);
        if (r && r.conflict) { const svez = await loadProductionPlan(); setPlan(svez); msg?.('⚠️ Plan je neko upravo izmenio — učitao sam najnoviju verziju, probaj ponovo.', 'err'); return false; }
        return true;
    }
    const dragStart = (e, orderId) => { setDragOrder(orderId); e.dataTransfer.setData('text/plain', orderId); };
    const dropToMachine = async (machineId, e) => {
        e.preventDefault();
        const orderId = e.dataTransfer.getData('text/plain') || dragOrder;
        const order = orderMap[orderId];
        const machine = machines.find(m => m.id === machineId);
        const check = kompatibilna(machine, order);
        if (!check.ok) { msg?.(`⚠️ ${check.reason}`, 'err'); return; }
        const next = { ...plan };
        for (const key of Object.keys(next)) next[key] = next[key].filter(id => id !== orderId);
        next[machineId] = [...(next[machineId] || []), orderId];
        setPlan(next);
        await snimiPlan(next);
        await logTrace('order_moved_to_machine', { orderId, machineId, machine: machine.name });
        setTrace(getTraceLog());
        msg?.(`✅ ${orderId} prebačen na ${machine.name}`);
    };
    // v55: dodela izabranog naloga klikom na mašinu (mobilni tok „izaberi → dodeli ovde").
    const assignToMachine = async (machineId) => {
        if (!selId) return;
        const order = orderMap[selId];
        const machine = machines.find(m => m.id === machineId);
        const check = kompatibilna(machine, order);
        if (!check.ok) { msg?.(`⚠️ ${check.reason}`, 'err'); return; }
        const next = { ...plan };
        for (const key of Object.keys(next)) next[key] = next[key].filter(id => id !== selId);
        next[machineId] = [...(next[machineId] || []), selId];
        setPlan(next); setSelId(null); setPanelOpen(false);
        await snimiPlan(next);
        await logTrace('order_moved_to_machine', { orderId: selId, machineId, machine: machine.name });
        setTrace(getTraceLog());
        msg?.(`✅ ${selId} dodeljen na ${machine.name}`);
    };
    // v52: pomeri nalog gore/dole u redu čekanja iste mašine
    const moveInQueue = async (machineId, index, dir) => {
        const lista = [...(plan[machineId] || [])];
        const j = index + dir;
        if (j < 0 || j >= lista.length) return;
        [lista[index], lista[j]] = [lista[j], lista[index]];
        const next = { ...plan, [machineId]: lista };
        setPlan(next); await snimiPlan(next);
        await logTrace('queue_reordered', { machineId, orderId: lista[j], from: index + 1, to: j + 1 });
        setTrace(getTraceLog());
    };
    const removeFromMachine = async (orderId) => {
        const next = { ...plan };
        for (const key of Object.keys(next)) next[key] = next[key].filter(id => id !== orderId);
        setPlan(next); await snimiPlan(next); await logTrace('order_removed_from_plan', { orderId }); setTrace(getTraceLog());
    };
    const saveMachine = async (m) => {
        const next = machines.map(x => x.id === m.id ? { ...m, maxWidth: Number(m.maxWidth), minWidth: Number(m.minWidth), maxDiameter: Number(m.maxDiameter), speed: Number(m.speed), setupMin: Number(m.setupMin) } : x);
        setMachines(next); await saveMachines(next); await logTrace('machine_updated', { machineId: m.id, machine: m.name }); setEditing(null); setTrace(getTraceLog()); msg?.('✅ Mašina sačuvana');
    };
    const resetMachines = async () => { const next = primeniSmene(ensureLakKarint(ensureStampa(DEFAULT_MACHINES))); setMachines(next); await saveMachines(next); msg?.('✅ Vraćen standardni park + 3 štamparije + smene'); };

    // v55: očisti ceo plan (skloni sve naloge sa mašina) — da AI može da rasporedi ispočetka.
    const ocistiPlan = async () => {
        setPlan({}); setSelId(null); await snimiPlan({}); await logTrace('plan_cleared', {}); setTrace(getTraceLog());
        msg?.('🧹 Plan je očišćen — mašine su prazne.');
    };

    // v55: AI PLAN — automatski rasporedi sve neraspoređene naloge na mašine PREMA ROKU.
    // Logika (deterministički „pametni" raspored, pa ga posle ručno koriguješ ▲▼ / drag-drop):
    //  1) sortiraj naloge: hitno pre svih → raniji rok → veći metri (veći poslovi prvi u istom danu),
    //  2) svaki nalog ide na KOMPATIBILNU aktivnu mašinu sa NAJMANJE opterećenja (balans mašina istog tipa),
    //  3) unutar reda čekanja mašine ubaci ga tako da red ostane sortiran po roku (ranije gotovo → prvo radi).
    // Već raspoređene naloge NE dira — dodaje samo one iz „Nalozi za raspored".
    const aiRaspored = async () => {
        const zaRaspored = [...unplanned];
        if (!zaRaspored.length) { msg?.('ℹ️ Nema neraspoređenih naloga — sve je već na mašinama.', 'err'); return; }
        // ISTI deljeni raspoređivač kao AI agent (utils/nalogMetrika.autoRasporedPlan) — jedan izvor istine.
        const { plan: next, postavljeno, preskoceni } = autoRasporedPlan({
            machines, orders: zaRaspored, orderMap, planPostojeci: plan,
            kompatibilna: kompatibilna, trajanje: calcDurationMin,
        });
        setPlan(next); setSelId(null);
        await snimiPlan(next);
        await logTrace('ai_plan_generated', { postavljeno, preskoceni: preskoceni.length });
        setTrace(getTraceLog());
        const dodatak = preskoceni.length ? ` · ⚠️ ${preskoceni.length} bez mašine: ${preskoceni.slice(0, 4).map(p => `${p.id} (${p.razlog})`).join('; ')}${preskoceni.length > 4 ? '…' : ''}` : '';
        msg?.(`🤖 AI plan: raspoređeno ${postavljeno} naloga po roku${dodatak}. Proveri „⚠️ probija rok" i koriguj ▲▼.`);
    };

    return <div style={styles.page}>
        <div style={styles.hero}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16, alignItems: 'center' }}>
                <div><div style={{ opacity: .8, fontWeight: 900, letterSpacing: 1 }}>FAZA 1 · CORE ERP/MES</div><h1 style={{ margin: '6px 0 0', fontSize: 32 }}>Mašine + Plan proizvodnje PRO</h1><p style={{ margin: '8px 0 0', color: '#dbeafe' }}>3 štamparije · 10 rezača · 2 tabak sekača · 2 mašine za polucrevo · 15 mašina za kese · 2 špulne · 1 kaширка · izaberi nalog → dodeli na mašinu (ili drag/drop).</p></div>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                    <button style={{ ...styles.btn, background: '#16a34a', color: 'white', fontWeight: 950, boxShadow: '0 6px 18px rgba(22,163,74,.4)' }} onClick={aiRaspored} title="Automatski rasporedi sve neraspoređene naloge na mašine prema roku">🤖 AI plan ({unplanned.length})</button>
                    <button style={{ ...styles.btn, background: 'rgba(255,255,255,.15)', color: 'white', border: '1px solid rgba(255,255,255,.4)' }} onClick={ocistiPlan} title="Skloni sve naloge sa mašina">🧹 Očisti plan</button>
                    <button style={{ ...styles.btn, background: 'white', color: '#0f172a' }} onClick={resetMachines}>Reset mašina</button>
                    <button style={{ ...styles.btn, background: '#2563eb', color: 'white' }} onClick={() => msg?.('Plan je sačuvan')}>Sačuvaj plan</button>
                </div>
            </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: 14, marginTop: 16 }}>
            <KPI label="Mašina ukupno" value={totals.machines} sub="štamparije + rezači + tabak + polucrevo + kese + špulne + kaширка" />
            <KPI label="Aktivno" value={totals.active} sub="spremno za planiranje" />
            <KPI label="Planirano naloga" value={totals.planned} sub="drag/drop raspored" />
            <KPI label="Planirano vreme" value={`${Math.round(totals.minutes / 60)} h`} sub={`${totals.minutes} minuta ukupno`} />
        </div>

        <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
            {[['masine', '🏭 Mašine'], ['kalendar', '📅 Kalendar']].map(([k, l]) =>
                <button key={k} onClick={() => setPrikaz(k)} style={{ ...styles.btn, padding: '10px 18px', background: prikaz === k ? '#0f172a' : '#fff', color: prikaz === k ? '#fff' : '#334155', border: prikaz === k ? 'none' : '1px solid #cbd5e1' }}>{l}</button>)}
        </div>

        {prikaz === 'kalendar' && <div style={{ marginTop: 14 }}>
            <GanttPlanPRO machines={machines} plan={plan} orderMap={orderMap} opStatusi={opStatusi} dragStart={dragStart} dropToMachine={dropToMachine} />
        </div>}

        {prikaz === 'masine' && <>

            <style>{`
              .mspWrap{display:grid;grid-template-columns:340px 1fr;gap:16px;margin-top:16px;align-items:start}
              .mspLeft{position:sticky;top:12px;align-self:start;max-height:calc(100vh - 24px);overflow:auto;display:grid;gap:14px;align-content:start}
              .mspFab{display:none}
              .mspBackdrop{display:none}
              @media(max-width:860px){
                .mspWrap{grid-template-columns:1fr}
                .mspLeft{position:fixed;left:0;right:0;bottom:0;top:auto;z-index:60;max-height:82vh;border-radius:20px 20px 0 0;box-shadow:0 -14px 50px rgba(2,6,23,.3);background:#f8fafc;padding:14px;transform:translateY(102%);transition:transform .25s ease}
                .mspLeft.open{transform:translateY(0)}
                .mspFab{display:inline-flex}
                .mspBackdrop.open{display:block;position:fixed;inset:0;background:rgba(2,6,23,.4);z-index:55}
              }
              .mspMcard{transition:box-shadow .15s, opacity .15s}
              /* v56: UVEK tačno 2 kartice mašine po redu — da natpisi stanu celi (osim vrlo uskog telefona) */
              .mspMgrid{display:grid;gap:14px;grid-template-columns:repeat(2,minmax(0,1fr))}
              @media(max-width:520px){.mspMgrid{grid-template-columns:1fr}}
              .mspSel .mspMcard.kompat{box-shadow:0 0 0 3px #16a34a,0 10px 26px rgba(22,163,74,.22)}
              .mspSel .mspMcard.nekompat{opacity:.4}
            `}</style>

            {/* mobilno: plutajuće dugme koje otvara panel sa nalozima */}
            <button className="mspFab" onClick={() => setPanelOpen(true)} style={{ position: 'fixed', right: 16, bottom: 16, zIndex: 50, ...styles.btn, background: '#0f172a', color: '#fff', boxShadow: '0 10px 30px rgba(2,6,23,.35)', alignItems: 'center', gap: 8 }}>📋 Nalozi ({unplanned.length}){selId ? ' · izabran' : ''}</button>
            <div className={'mspBackdrop' + (panelOpen ? ' open' : '')} onClick={() => setPanelOpen(false)} />

            <div className="mspWrap">
                <div className={'mspLeft' + (panelOpen ? ' open' : '')}>
                    <div style={{ ...styles.card, padding: 16 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                            <h3 style={{ margin: 0 }}>Nalozi za raspored <span style={{ color: '#64748b', fontWeight: 800 }}>({unplanned.length})</span></h3>
                            <button className="mspFab" onClick={() => setPanelOpen(false)} style={{ border: '1px solid #cbd5e1', background: '#fff', borderRadius: 8, padding: '4px 10px', fontWeight: 800, cursor: 'pointer' }}>Zatvori</button>
                        </div>
                        <p style={{ margin: '6px 0 10px', color: '#64748b', fontSize: 13 }}>Klikni nalog pa klikni zelenu mašinu desno (<b>⬇ dodeli ovde</b>) — ili prevuci nalog na mašinu.</p>
                        {selId && orderMap[selId] && <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: 12, padding: '8px 10px', marginBottom: 10 }}>
                            <span style={{ fontSize: 12, fontWeight: 900, color: '#047857' }}>✓ Izabran: {orderMap[selId].opIkona} {orderMap[selId].id}</span>
                            <button onClick={() => setSelId(null)} style={{ marginLeft: 'auto', border: 0, background: '#d1fae5', color: '#047857', borderRadius: 8, padding: '3px 9px', fontWeight: 900, cursor: 'pointer' }}>poništi</button>
                        </div>}
                        <input value={pretraga} onChange={e => setPretraga(e.target.value)} placeholder="🔎 traži nalog, kupca, proizvod…" style={{ ...styles.input, marginBottom: 10 }} />
                        {(() => {
                            const opovi = Array.from(new Set(unplanned.map(o => o.opTip)));
                            return <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
                                {[['sve', 'Sve', '📋'], ...opovi.map(k => [k, (TIP_LABELE[k] || k).replace(/^[^ ]+ /, ''), (unplanned.find(o => o.opTip === k) || {}).opIkona || '⚙️'])].map(([k, l, ik]) => <button key={k} onClick={() => setOpFilter(k)} style={{ border: '1px solid ' + (opFilter === k ? '#0f172a' : '#e2e8f0'), background: opFilter === k ? '#0f172a' : '#fff', color: opFilter === k ? '#fff' : '#334155', borderRadius: 999, padding: '4px 10px', fontSize: 12, fontWeight: 800, cursor: 'pointer' }}>{ik} {l}</button>)}
                            </div>;
                        })()}
                        {unplanned.length === 0 && <div style={{ padding: 14, borderRadius: 12, background: '#ecfdf5', color: '#047857', fontWeight: 900 }}>Svi nalozi su raspoređeni.</div>}
                        {(() => {
                            const q = pretraga.trim().toLowerCase();
                            const vidljivi = unplanned.filter(o => (opFilter === 'sve' || o.opTip === opFilter) && (!q || (o.id + ' ' + o.title + ' ' + (o.customer || '')).toLowerCase().includes(q)));
                            if (unplanned.length && !vidljivi.length) return <div style={{ color: '#94a3b8', fontWeight: 800, padding: 10 }}>Nema naloga za ovaj filter/pretragu.</div>;
                            const grupe = {};
                            vidljivi.forEach(o => (grupe[o.opTip] = grupe[o.opTip] || []).push(o));
                            return Object.entries(grupe).map(([tip, lst]) => <div key={tip} style={{ marginBottom: 12 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, margin: '0 0 7px', fontSize: 11.5, fontWeight: 950, color: OP_BOJA[tip] || '#334155', textTransform: 'uppercase', letterSpacing: .4 }}>{lst[0].opIkona} {lst[0].opLabel} <span style={{ color: '#94a3b8' }}>· {lst.length}</span></div>
                                {lst.map(o => { const sel = selId === o.id; return <div key={o.id} style={{ marginBottom: 7 }}><Plocica order={o} selected={sel} onClick={() => setSelId(sel ? null : o.id)} onDragStart={e => dragStart(e, o.id)} /></div>; })}
                            </div>);
                        })()}
                    </div>
                    <div style={{ ...styles.card, padding: 16 }}>
                        <h3 style={{ margin: 0 }}>Workflow statusi naloga</h3>
                        <div style={{ display: 'grid', gap: 7, marginTop: 12 }}>{ORDER_STATUSES.map(s => <Badge key={s.key} color={s.color}>{s.label}</Badge>)}</div>
                    </div>
                    <div style={{ ...styles.card, padding: 16 }}>
                        <h3 style={{ margin: 0 }}>Traceability</h3>
                        <div style={{ marginTop: 12, maxHeight: 220, overflow: 'auto' }}>{trace.slice(0, 8).map((t, i) => <div key={i} style={{ borderBottom: '1px solid #e2e8f0', padding: '8px 0', fontSize: 12 }}><b>{t.event_type}</b><br /><span style={{ color: '#64748b' }}>{new Date(t.created_at).toLocaleString('sr-RS')}</span></div>)}</div>
                    </div>
                </div>

                <div className={selId ? 'mspSel' : ''}>
                    <div style={{ ...styles.card, padding: 12, marginBottom: 14, display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>{[['sve', 'Sve'], ['stampa', 'Štamparije'], ['rezanje', 'Rezači'], ['rezanje_tabaka', 'Tabaci'], ['pravljenje_creva', 'Polucrevo'], ['kese', 'Kese'], ['spulne', 'Špulne'], ['kasiranje', 'Kaширка']].map(([k, l]) => <button key={k} onClick={() => setFilter(k)} style={{ ...styles.btn, background: filter === k ? '#0f172a' : '#f1f5f9', color: filter === k ? 'white' : '#334155' }}>{l}</button>)}</div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                <span style={{ fontSize: 11, fontWeight: 800, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: .3 }}>Kartica</span>
                                {[['A', 'Kompakt'], ['B', 'Merač'], ['C', 'Panel'], ['D', 'Dnevna']].map(([s, l]) => <button key={s} title={l} onClick={() => promeniStil(s)} style={{ border: '1px solid ' + (stilKartice === s ? '#2563eb' : '#e2e8f0'), background: stilKartice === s ? '#2563eb' : '#fff', color: stilKartice === s ? '#fff' : '#475569', borderRadius: 8, padding: '4px 10px', fontWeight: 900, fontSize: 12, cursor: 'pointer' }}>{s}</button>)}
                            </div>
                            <div style={{ color: '#64748b', fontWeight: 800, fontSize: 13 }}>{selId ? '👉 Klikni zelenu mašinu (⬇ dodeli ovde)' : 'Klikni karticu mašine za unos karakteristika.'}</div>
                        </div>
                    </div>

                    <div style={{ display: 'grid', gap: 18 }}>
                        {[...TIP_REDOSLED, ...Array.from(new Set(shownMachines.map(m => m.type)))].filter((t, i, a) => a.indexOf(t) === i).map(tip => {
                            const grupa = shownMachines.filter(m => m.type === tip);
                            if (!grupa.length) return null;
                            return <div key={tip}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '0 0 10px', paddingBottom: 6, borderBottom: '2px solid #e2e8f0' }}>
                                    <span style={{ fontSize: 15, fontWeight: 950, color: '#0f172a' }}>{TIP_LABELE[tip] || tip}</span>
                                    <span style={{ fontSize: 12, fontWeight: 900, color: '#64748b', background: '#f1f5f9', borderRadius: 999, padding: '2px 9px' }}>{grupa.length}</span>
                                </div>
                                <div className="mspMgrid">
                                    {grupa.map(machine => {
                            // ZAVRŠENE operacije se SKLANJAJU sa trake mašine (klik „Završeno" ili QR) —
                            // ne prikazuju se i ne ulaze u opterećenje smene.
                            const assigned = (plan[machine.id] || []).map(id => orderMap[id]).filter(o => o && o.status !== 'zavrseno');
                            const load = assigned.reduce((s, o) => s + calcDurationMin(machine, o), 0);
                            // Dnevni kapacitet = smene na RADNOM danu mašine × 420 min.
                            // Za vikend-mašine (rade samo sub+ned) uzima se vikend broj smena.
                            const smeneDan = Math.max(Number(machine.smeneRadnim ?? DEF_SMENE_RADNIM), Number(machine.smeneVikend ?? DEF_SMENE_VIKEND));
                            const kapDan = Math.max(1, smeneDan) * SMENA_MIN;
                            const kompat = selId ? kompatibilna(machine, orderMap[selId]).ok : null;
                            return <div key={machine.id} className={'mspMcard' + (kompat === true ? ' kompat' : kompat === false ? ' nekompat' : '')} onDragOver={e => e.preventDefault()} onDrop={e => dropToMachine(machine.id, e)} style={{ ...styles.card, padding: 14, minHeight: 260, borderTop: `5px solid ${machine.status === 'aktivna' ? '#16a34a' : '#f59e0b'}` }}>
                                {kompat === true && orderMap[selId] && <button onClick={() => assignToMachine(machine.id)} style={{ width: '100%', marginBottom: 10, border: 0, borderRadius: 12, background: '#16a34a', color: '#fff', fontWeight: 950, fontSize: 14, padding: '10px', cursor: 'pointer', boxShadow: '0 4px 14px rgba(22,163,74,.3)' }}>⬇ Dodeli „{orderMap[selId].id}" ovde</button>}
                                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'start' }}>
                                    <div onClick={() => setEditing(machine)} style={{ cursor: 'pointer', flex: 1 }}><div style={{ fontSize: 12, color: '#64748b', fontWeight: 950 }}>{machine.code} · {machine.group}</div><h3 style={{ margin: '2px 0 0', color: '#0f172a' }}>{machine.name}</h3></div>
                                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                                        <Badge color={machine.status === 'aktivna' ? '#16a34a' : '#f59e0b'}>{machine.status}</Badge>
                                        <button onClick={() => setEditing(machine)} style={{ border: '1px solid #cbd5e1', background: '#fff', borderRadius: 8, padding: '5px 9px', fontWeight: 800, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap' }}>✏️ Uredi</button>
                                    </div>
                                </div>
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: 6, marginTop: 12, fontSize: 12 }}>
                                    <div style={{ background: '#f8fafc', borderRadius: 10, padding: 8 }}><b>{machine.minWidth}-{machine.maxWidth}</b><br /><span style={{ color: '#64748b' }}>mm</span></div>
                                    <div style={{ background: '#f8fafc', borderRadius: 10, padding: 8 }}><b>Ø {machine.maxDiameter}</b><br /><span style={{ color: '#64748b' }}>max</span></div>
                                    <div style={{ background: '#f8fafc', borderRadius: 10, padding: 8 }}><b>{machine.speed}</b><br /><span style={{ color: '#64748b' }}>brzina</span></div>
                                    <div style={{ background: '#f8fafc', borderRadius: 10, padding: 8 }}><b>{machine.setupMin}</b><br /><span style={{ color: '#64748b' }}>setup</span></div>
                                </div>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10, alignItems: 'center' }}>{(machine.capabilities || []).slice(0, 4).map(c => <Badge key={c} color="#2563eb">{c}</Badge>)}
                                    {(() => { const sr = Number(machine.smeneRadnim ?? DEF_SMENE_RADNIM); const sv = Number(machine.smeneVikend ?? DEF_SMENE_VIKEND); return <span style={{ fontSize: 10.5, fontWeight: 900, borderRadius: 6, padding: '2px 7px', background: sv > 0 ? '#ecfeff' : '#f1f5f9', color: sv > 0 ? '#0e7490' : '#475569', border: '1px solid ' + (sv > 0 ? '#a5f3fc' : '#e2e8f0') }}>🕑 smene (8h/1h pauza): radni {sr > 0 ? sr : '—'} · vikend {sv > 0 ? sv : '—'}</span>; })()}
                                </div>
                                <MasinaRezime machine={machine} naloga={assigned.length} loadMin={load} kapDan={kapDan} stil={stilKartice} />
                                <div style={{ marginTop: 12, padding: 10, borderRadius: 14, background: '#f8fafc', border: '1px dashed #cbd5e1', minHeight: 90 }}>
                                    {assigned.length === 0 && <div style={{ color: '#94a3b8', fontWeight: 900, textAlign: 'center', padding: 22 }}>Prevuci nalog ovde</div>}
                                    {/* v52: numerisan RED ČEKANJA — vidi se ko je 1., 5., 10. na mašini; ▲▼ menja redosled */}
                                    {(() => {
                                        let cum = 0; return assigned.map((o, i) => {
                                            const dur = calcDurationMin(machine, o);
                                            cum += dur;
                                            // v54: rok vs kapacitet — koliko SMENA (po 420 efektivnih min) treba
                                            // za ceo nalog, prema raspoloživim smenama do roka (uz vikend raspored).
                                            const rokD = o.rok ? new Date(o.rok) : null;
                                            // v54: „gotov" za CEO nalog = projekcija kroz sve faze REDOM, svaka na svojoj mašini.
                                            const uk = nalogUkupno[canonRef(o.id)] || { min: dur, faza: 1, gotovDatum: null };
                                            const gotovD = uk.gotovDatum || null;
                                            const fmtD = (dt) => dt ? dt.toLocaleDateString('sr-RS') : '—';
                                            const probijaRok = (() => {
                                                if (!rokD || Number.isNaN(rokD.getTime())) return false;
                                                if (!gotovD) return true;                 // ne može da se završi (mašina ne radi)
                                                const r = new Date(rokD); r.setHours(0, 0, 0, 0);
                                                return gotovD.getTime() > r.getTime();     // projektovan završetak posle roka
                                            })();
                                            // v53: blokada redosleda — prethodna operacija istog naloga nije gotova
                                            const blokada = nadjiBlokadu(canonRef(o.id), o.opTip === 'rezanje' ? 'perforacija_rezanje' : (o.opTip === 'kese' ? 'kesa' : (o.opTip === 'spulne' ? 'spulna' : o.opTip)), opStatusi);
                                            const b = OP_BOJA[o.opTip] || '#64748b';
                                            const qb = { border: '1px solid #cbd5e1', background: '#fff', borderRadius: 6, width: 20, height: 15, fontSize: 9, fontWeight: 900, cursor: 'pointer', lineHeight: '11px', padding: 0, color: '#334155' };
                                            return <div key={o.id} draggable onDragStart={e => dragStart(e, o.id)} style={{ position: 'relative', display: 'flex', alignItems: 'stretch', gap: 8, marginBottom: 12, cursor: 'grab' }}>
                                                <span style={{ flex: '0 0 24px', borderRadius: 7, background: b, color: '#fff', fontSize: 11, fontWeight: 950, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{i + 1}</span>
                                                <div style={{ flex: 1, minWidth: 0 }}>
                                                    <Plocica order={o} durMin={dur} celoNalog={'ceo nalog ≈ ' + uk.min.toLocaleString('sr-RS') + ' min · gotov ' + fmtD(gotovD)} />
                                                </div>
                                                <div style={{ display: 'flex', flexDirection: 'column', gap: 2, justifyContent: 'center' }}>
                                                    <button onClick={() => moveInQueue(machine.id, i, -1)} disabled={i === 0} style={{ ...qb, opacity: i === 0 ? .35 : 1 }}>▲</button>
                                                    <button onClick={() => moveInQueue(machine.id, i, 1)} disabled={i === assigned.length - 1} style={{ ...qb, opacity: i === assigned.length - 1 ? .35 : 1 }}>▼</button>
                                                    <button onClick={() => removeFromMachine(o.id)} style={{ ...qb, color: '#b91c1c', borderColor: '#fecaca', background: '#fee2e2' }}>×</button>
                                                </div>
                                                {(probijaRok || blokada) && <div style={{ position: 'absolute', right: 8, bottom: -7, display: 'flex', gap: 4 }}>
                                                    {probijaRok && <span style={{ fontSize: 9, fontWeight: 900, background: '#fee2e2', color: '#b91c1c', border: '1px solid #fecaca', borderRadius: 6, padding: '1px 6px' }}>⚠️ probija rok (gotov ~ {fmtD(gotovD)})</span>}
                                                    {blokada && <span style={{ fontSize: 9, fontWeight: 900, background: '#fef3c7', color: '#92400e', border: '1px solid #fde68a', borderRadius: 6, padding: '1px 6px' }}>⏳ čeka {OP_LABELE[blokada] || blokada}</span>}
                                                </div>}
                                            </div>;
                                        });
                                    })()}
                                </div>
                                <div style={{ marginTop: 10, height: 8, borderRadius: 999, background: '#e2e8f0', overflow: 'hidden' }}><div style={{ width: `${Math.min(100, load / kapDan * 100)}%`, height: '100%', background: load > kapDan ? '#dc2626' : '#2563eb' }} /></div>
                                <div style={{ marginTop: 5, fontSize: 12, color: '#64748b', fontWeight: 800 }}>{load} min planirano / dan {kapDan} min ({Math.max(1, smeneDan)} smene × 7h{smeneDan && Number(machine.smeneRadnim ?? DEF_SMENE_RADNIM) === 0 ? ' · samo vikend' : ''}) · {machine.speed || '—'} m/min + setup {machine.setupMin || 0} min</div>
                            </div>;
                                    })}
                                </div>
                            </div>;
                        })}
                    </div>
                </div>
            </div>
        </>}

        <MachineEditModal machine={editing} onClose={() => setEditing(null)} onSave={saveMachine} />
    </div>;
}
