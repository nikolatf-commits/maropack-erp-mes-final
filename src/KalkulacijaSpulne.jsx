import React, { useState, useEffect, useRef } from 'react';
import AIPomoc from "./modules/AIPomoc.jsx";
import MaterialSelectorPRO, { MaterialText } from './components/MaterialSelectorPRO.jsx';
import MaterialLayersTablePRO from './components/MaterialLayersTablePRO.jsx';
import { buildMaterijaliStruktura } from './data/materialMaster.js';
import { supabase } from './supabase.js';
import { useAuth } from './auth/AuthProvider';

// Bezbedan upis u localStorage: ako pukne kvota, probaj bez velikih base64 slika, pa oslobodi
// zaostale ključeve i probaj ponovo — da „exceeded the quota" ne obori kreiranje naloga.
function _lsSafe(key, obj){
  // PRENOS BEZ localStorage-a: cuvamo u memoriji (window) -> bez kvote, vidljivo kroz navigaciju u aplikaciji.
  try{
    if(typeof window!=="undefined"){
      if(key==="maropack_pending_template_edit") window.__MAROPACK_PENDING_TEMPLATE__ = obj;
      else if(key==="maropack_pending_nalog") window.__MAROPACK_PENDING_NALOG__ = obj;
      else window["__MAROPACK_MEM_"+key] = obj;
    }
  }catch(e){}
  return true;
}



// ===================== V26 TEMPLATE PREFILL HELPERS =====================
function readPendingTemplateCalculation(expectedTip) {
    try {
        let kal = (typeof window !== "undefined" && window.__MAROPACK_PENDING_CALC__) || null;
            if (!kal) {
                const raw = localStorage.getItem("maropack_pending_template_calculation");
                if (!raw) return null;
                kal = JSON.parse(raw);
            }
        if ((kal.tip || kal.template?.type) !== expectedTip) return null;
        // VAŽNO: ne brišemo ovde zbog React StrictMode u dev režimu.
        // StrictMode pokrene useEffect dva puta; ako obrišemo localStorage na prvom mount-u,
        // drugi mount se vrati na default materijale. Brišemo/menjamo samo kada se novi template pošalje.
        return kal.template || kal.data || kal.kalkulator_prefill || null;
    } catch (e) {
        return null;
    }
}

export default function KalkulacijaSpulne({ setPage } = {}) {
    const [currentTab, setCurrentTab] = useState('kalk');
    const [mode, setMode] = useState('normal'); // normal | reverse
    const [targetCena1000, setTargetCena1000] = useState(95);

    // AUTH
    const { user } = useAuth();

    // Osnovni podaci
    const [naziv, setNaziv] = useState('');
    const [kupac, setKupac] = useState('');
    const [oznakaUpita, setOznakaUpita] = useState(''); // broj/oznaka upita — za pretragu u listi i AI
    const [brPorudzbine, setBrPorudzbine] = useState('');
    const [datumPorudzbine, setDatumPorudzbine] = useState('');
    const [datumIsporuke, setDatumIsporuke] = useState('');
    const [sourceLink, setSourceLink] = useState(null);
    const [editId, setEditId] = useState(null); // id učitane kalkulacije (null = nova)
    // Zastavica: otvorena sačuvana kalkulacija ima prioritet nad template prefill-om.
    const editLoaded = useRef(false);

    // Učitaj postojeću kalkulaciju iz liste (App stavi u localStorage['editKalkulacija'])
    useEffect(() => {
        const raw = localStorage.getItem('editKalkulacija');
        if (!raw) return;
        let kal0 = null;
        try { kal0 = JSON.parse(raw); } catch (e) { localStorage.removeItem('editKalkulacija'); return; }
        if (!kal0 || (kal0.tip || '').toLowerCase() !== 'spulna') return; // samo špulne ovde
        localStorage.removeItem('editKalkulacija');
        editLoaded.current = true;
        (async () => {
          let kal = kal0;
          // Kolona `id` je INTEGER — pseudo-id iz templejta ("KAL-TPL-...") ne sme u update.
          // Samo ceo broj kal.id → editId; string pseudo-id → NULL, pa prva izmena ide kao NOVA.
          const toIntId = (x) => { const n = Number(x); return Number.isInteger(n) && n > 0 ? n : null; };
          const realId = toIntId(kal?.id);
          // AUTORITATIVNO IZ BAZE (2000+): svež, pun red po ID-u → otvara se sa SVIM podacima.
          if (realId && !kal.iz_template) {
              try {
                  const { data: row } = await supabase.from('kalkulacije_spulne').select('*').eq('id', realId).maybeSingle();
                  if (row) kal = { ...kal, ...row, tip: 'spulna' };
              } catch (e) { /* ostaje verzija iz localStorage-a */ }
          }
          if (kal && kal.data && typeof kal.data === 'object') kal = { ...kal.data, ...kal };
        try {
            localStorage.removeItem('maropack_pending_template_calculation'); try{ if(typeof window!=="undefined") window.__MAROPACK_PENDING_CALC__ = null; }catch(e){} // ne dozvoli hijack
            if (realId) setEditId(realId);
            if (kal.naziv) setNaziv(kal.naziv);
            if (kal.kupac) setKupac(kal.kupac);
            if (kal.oznaka_upita != null) setOznakaUpita(kal.oznaka_upita);
            if (kal.materijal) setMaterijal(kal.materijal);
            if (kal.tezina_gm2 !== undefined) setTezinaGM2(Number(kal.tezina_gm2) || 0);
            if (kal.cena_kg !== undefined) setCenaM2(Number(kal.cena_kg) || 0);
            if (kal.marza !== undefined) setMarza(Number(kal.marza));
            if (kal.kolicina !== undefined) setKolicina(Number(kal.kolicina) || 0);
            if (kal.sirina !== undefined) setSirina(Number(kal.sirina) || 0);
            if (kal.duzina !== undefined) setDuzina(Number(kal.duzina) || 0);
            if (kal.skart !== undefined) setSkart(Number(kal.skart));
            if (kal.napomena !== undefined) setNapomena(kal.napomena || '');

            // AUTORITATIVNA obnova iz snapshot-a (rezultati._ulaz) — vraća TAČNO ono što je sačuvano,
            // uključujući troškove, kutiju, hilznu, transport, kaширanje i lak koji nemaju svoje kolone.
            const _rezS = kal.rezultati || (kal.data && kal.data.rezultati);
            const u = _rezS && _rezS._ulaz;
            if (u && typeof u === 'object') {
                if (u.naziv !== undefined) setNaziv(u.naziv || '');
                if (u.kupac !== undefined) setKupac(u.kupac || '');
                if (u.oznakaUpita !== undefined) setOznakaUpita(u.oznakaUpita || '');
                if (u.brPorudzbine !== undefined) setBrPorudzbine(u.brPorudzbine || '');
                if (u.datumIsporuke !== undefined) setDatumIsporuke(u.datumIsporuke || '');
                if (u.materijal !== undefined) setMaterijal(u.materijal || '');
                if (u.tezinaGM2 !== undefined) setTezinaGM2(Number(u.tezinaGM2) || 0);
                if (u.cenaM2 !== undefined) setCenaM2(Number(u.cenaM2) || 0);
                if (u.troskoviM2 !== undefined) setTroskoviM2(Number(u.troskoviM2) || 0);
                if (u.sirina !== undefined) setSirina(Number(u.sirina) || 0);
                if (u.duzina !== undefined) setDuzina(Number(u.duzina) || 0);
                if (u.cenaKutije !== undefined) setCenaKutije(Number(u.cenaKutije) || 0);
                if (u.cenaHilzne !== undefined) setCenaHilzne(Number(u.cenaHilzne) || 0);
                if (u.transport !== undefined) setTransport(Number(u.transport) || 0);
                if (u.skart !== undefined) setSkart(Number(u.skart) || 0);
                if (u.marza !== undefined) setMarza(Number(u.marza) || 0);
                if (u.kolicina !== undefined) setKolicina(Number(u.kolicina) || 0);
                if (u.napomena !== undefined) setNapomena(u.napomena || '');
                if (u.brSlojeva !== undefined) setBrSlojeva(Number(u.brSlojeva) || 1);
                if (u.kasCena !== undefined) setKasCena(Number(u.kasCena) || 0);
                if (Array.isArray(u.materijali) && u.materijali.length) setMaterijali(u.materijali);
                if (Array.isArray(u.lepak) && u.lepak.length) setLepak(u.lepak);
                if (u.lak && typeof u.lak === 'object') setLak(u.lak);
                if (u.stampaCena !== undefined) setStampaCena(Number(u.stampaCena) || 0);
                if (u.lakiranjeCena !== undefined) setLakiranjeCena(Number(u.lakiranjeCena) || 0);
                if (u.lakOn !== undefined) setLakOn(!!u.lakOn);
                if (u.lakCena !== undefined) setLakCena(Number(u.lakCena) || 0);
                if (u.lakProlazi !== undefined) setLakProlazi(Number(u.lakProlazi) || 0);
                if (u.mode !== undefined) setMode(u.mode);
                if (u.targetCena1000 !== undefined) setTargetCena1000(Number(u.targetCena1000) || 0);
            }

            localStorage.removeItem('editKalkulacija');
        } catch (e) { /* ignore */ }
        })();
    }, []);

    // Materijal
    const [materijal, setMaterijal] = useState('');
    const [tezinaGM2, setTezinaGM2] = useState(0);
    const [cenaM2, setCenaM2] = useState(0);
    const [troskoviM2, setTroskoviM2] = useState(0.05);

    // Dimenzije špulne
    const [sirina, setSirina] = useState(0);  // mm
    const [duzina, setDuzina] = useState(0);  // m

    // Troškovi
    const [cenaKutije, setCenaKutije] = useState(2);
    const [cenaHilzne, setCenaHilzne] = useState(1);
    const [transport, setTransport] = useState(2);
    const [skart, setSkart] = useState(2);

    // Materijali (do 4 sloja) — struktura + štampa/lak flag po sloju
    const [materijali, setMaterijali] = useState([
        { tip: 'BOPP', vrsta: 'BOPP', oznaka: 'FXCB', debljina: 20, tezina: 18.2, cena: 0, stampa: false, lakira: false },
    ]);

    // Kaширanje / lepak / lak (kg-model — isto kao kod folije)
    const [brSlojeva, setBrSlojeva] = useState(1);      // 1=mono, 2=duplex, 3=triplex, 4=kvadriplex
    const [kasCena, setKasCena] = useState(0.03);       // USLUGE kaширanje €/m²
    // LEPAK 1/2/3 + LAK (kg): utrošak (kg/špulni) = površina × potrošnja (auto, može ručno)
    const [lepak, setLepak] = useState([
        { potrosnja: 0.002, utrosak: '', prolazi: 0, cena: 6 },
        { potrosnja: 0.002, utrosak: '', prolazi: 0, cena: 6 },
        { potrosnja: 0.002, utrosak: '', prolazi: 0, cena: 6 },
    ]);
    const [lak, setLak] = useState({ potrosnja: 0.0012, utrosak: '', prolazi: 0, cena: 7.05 });
    // USLUGE €/kg
    const [stampaCena, setStampaCena] = useState(0.85);
    const [lakiranjeCena, setLakiranjeCena] = useState(1.1);
    // (zadržano zbog kompatibilnosti sa starim snapshot-ovima)
    const [lakOn, setLakOn] = useState(false);
    const [lakCena, setLakCena] = useState(0.02);
    const [lakProlazi, setLakProlazi] = useState(1);

    // Finalno
    const [marza, setMarza] = useState(40);
    const [napomena, setNapomena] = useState('');
    const [kolicina, setKolicina] = useState(0);

    // ✅ V26: Template → Kalkulacija realno mapiranje za špulne.
    useEffect(() => {
        if (editLoaded.current) return; // otvorena je sačuvana kalkulacija → ne diraj je template-om
        const tpl = readPendingTemplateCalculation('spulna');
        if (!tpl) return;
        try {
            const rawMeta = (typeof window !== "undefined" && window.__MAROPACK_PENDING_CALC__) || JSON.parse(localStorage.getItem('maropack_pending_template_calculation') || '{}');
            setSourceLink({ product_master_id: rawMeta.product_master_id || tpl.product_master_id || null, template_id: rawMeta.template_id || rawMeta.source_template_id || null, product_template_id: rawMeta.product_template_id || rawMeta.source_template_id || null, template_version: rawMeta.template_version || tpl.template_version || 'V25', template_locked: !!rawMeta.template_locked || !!tpl.template_locked, operacije: rawMeta.operacije || [] });
        } catch {}
        const sp = tpl.spulna || {};
        setNaziv(tpl.naziv || sp.naziv || '');
        setKupac(tpl.kupac || '');
        const layers = Array.isArray(sp.layers) ? sp.layers : (Array.isArray(tpl.materijali_struktura) ? tpl.materijali_struktura : (Array.isArray(tpl.mats) ? tpl.mats : []));
        const matLabel = layers.map(l => [l.vrsta || l.tip || l.materijal || l.material, l.oznaka || l.oznaka_materijala, l.debljina || l.deb].filter(Boolean).join(' ')).filter(Boolean).join(' / ');
        setMaterijal(sp.materijal || matLabel || '');
        setSirina(Number(sp.W || sp.sirina || layers[0]?.sirina || layers[0]?.idealna_sirina || 0));
        setDuzina(Number(sp.maxMetara || sp.duzina || 0));
        setKolicina(Number(sp.kolicina || 1));
        setSkart(Number(sp.skart || 2));
        // Mapiraj slojeve iz templejta u tabelu materijala (do 4 sloja)
        const mappedMats = layers.map(l => ({
            tip: l.vrsta || l.tip || l.materijal || l.material || 'BOPP',
            vrsta: l.vrsta || l.tip || l.materijal || l.material || 'BOPP',
            pod_vrsta: l.pod_vrsta || l.podVrsta || l.podvrsta || '',
            oznaka: l.oznaka || l.oznaka_materijala || '',
            oznaka_materijala: l.oznaka || l.oznaka_materijala || '',
            proizvodjac: l.proizvodjac || l.proizvođač || l.dobavljac || '',
            debljina: Number(l.debljina || l.deb || 0),
            tezina: Number(l.gm2 || l.gsm || l.tezina || l.t || 0),
            cena: Number(l.cena || l.cena_kg || 0),
            sirina: Number(l.sirina || l.idealna_sirina || sp.W || 0),
            stampa: !!l.stampa,
            lakira: !!l.lakira || !!l.lak
        })).filter(m => m.tip);
        if (mappedMats.length) setMaterijali(mappedMats);
        if (sp.kutija !== undefined && sp.kutija !== '' && sp.kutija != null) setCenaKutije(Number(sp.kutija) || 0);
        if (sp.napomena) setNapomena(sp.napomena);
    }, []);

    // Rezultati
    const [rez, setRez] = useState({
        povrsina: 0,
        povrsina1000: 0,
        tezina: 0,
        tezina1000: 0,
        cenaMat1000: 0,
        cenaMatSpulna: 0,
        troskoviSpulna: 0,
        osnovna: 0,
        proizvodna: 0,
        saSkartom: 0,
        saMarza: 0,
        cena1000: 0,
        proizvodna1000: 0,
        ukupno: 0,
        reverseMaxOsnovna: 0,
        reverseMaxCenaM2: 0,
        reverseProfitPoSpulni: 0
    });

    // Kalkulacija špulne — Excel 1:1 logika
    useEffect(() => {
        const widthMm = Number(sirina) || 0;
        const lengthM = Number(duzina) || 0;
        const gm2 = materijali.reduce((s, m) => s + (Number(m.tezina) || Number(m.gm2) || 0), 0) || Number(tezinaGM2) || 0;
        const cenaPoM2 = Number(cenaM2) || 0;
        const trosakPoM2 = Number(troskoviM2) || 0;
        const kutija = Number(cenaKutije) || 0;
        const hilzna = Number(cenaHilzne) || 0;
        const transportPoSpulni = Number(transport) || 0;
        const skartPct = Number(skart) || 0;
        const marzaPct = Number(marza) || 0;
        const qty = Number(kolicina) || 0;
        const target1000 = Number(targetCena1000) || 0;

        // Excel: površina = dužina × širina(mm) / 1000
        const povrsina = (lengthM * widthMm) / 1000;
        const povrsina1000 = widthMm; // 1000m × širina(mm) / 1000

        // Excel: kg = g/m² × širina(mm) × metraža / 1.000.000
        const tezina = (gm2 * widthMm * lengthM) / 1000000;
        const tezina1000 = (gm2 * widthMm * 1000) / 1000000;

        // Cena materijala: primarno iz slojeva (€/kg × kg po špulni). Ako slojevi nemaju €/kg → koristi polje "Cena materijala (€/m²)".
        const layerMatKgCost = materijali.reduce((s, m) => {
            const kg = ((Number(m.tezina) || Number(m.gm2) || 0) * widthMm * lengthM) / 1000000;
            return s + kg * (Number(m.cena) || 0);
        }, 0);
        const cenaMatSpulna = layerMatKgCost > 0 ? layerMatKgCost : (povrsina * cenaPoM2);
        const cenaMat1000 = lengthM > 0 ? (cenaMatSpulna / lengthM) * 1000 : (widthMm * cenaPoM2);
        const cenaMatPoM2 = povrsina > 0 ? cenaMatSpulna / povrsina : 0;   // efektivna €/m² materijala

        // Excel: iznos troškova = površina po špulni × trošak €/m²
        const troskoviSpulna = povrsina * trosakPoM2;

        // ── LEPAK i LAK (kg-model, isto kao folija) — po špulni ──
        // Auto utrošak (kg/špulni) = površina špulne × potrošnja (kg/m²); može se ručno pregaziti.
        let lepakKg = 0, lepakTrosak = 0;
        lepak.forEach((lep) => {
            const autoUtrosak = povrsina * (Number(lep.potrosnja) || 0);
            const utrosak = (lep.utrosak !== '' && lep.utrosak != null) ? (Number(lep.utrosak) || 0) : autoUtrosak;
            const prolazi = Number(lep.prolazi) || 0;
            const cena = Number(lep.cena) || 0;
            lepakKg += utrosak * prolazi;
            lepakTrosak += utrosak * prolazi * cena;
        });
        const lakAutoUtrosak = povrsina * (Number(lak.potrosnja) || 0);
        const lakUtrosak = (lak.utrosak !== '' && lak.utrosak != null) ? (Number(lak.utrosak) || 0) : lakAutoUtrosak;
        const lakProlaziN = Number(lak.prolazi) || 0;
        const lakKg = lakUtrosak * lakProlaziN;
        lepakKg += lakKg;
        lepakTrosak += lakUtrosak * lakProlaziN * (Number(lak.cena) || 0);

        // ── USLUGE ──
        // Broj slojeva AUTOMATSKI iz broja materijala (slojevi sa težinom). Prolaza kaширanja = slojevi − 1.
        const brSlojevaAuto = materijali.filter(m => (Number(m.tezina) || Number(m.gm2) || 0) > 0).length || 1;
        const kasProlaziN = Math.max(0, brSlojevaAuto - 1);
        const kasCenaN = Number(kasCena) || 0;
        const kasiranjeTrosak = kasCenaN * povrsina * kasProlaziN;       // €/m² × površina × prolazi
        // Štampa / lakiranje kg iz flag-ova na slojevima (kg po špulni)
        const stampaKg = materijali.reduce((s, m) => s + (m.stampa ? ((Number(m.tezina) || Number(m.gm2) || 0) * widthMm * lengthM) / 1000000 : 0), 0);
        const lakiranjeKg = materijali.reduce((s, m) => s + (m.lakira ? ((Number(m.tezina) || Number(m.gm2) || 0) * widthMm * lengthM) / 1000000 : 0), 0);
        const stampaTrosak = stampaKg * (Number(stampaCena) || 0);
        const lakiranjeTrosak = lakiranjeKg * (Number(lakiranjeCena) || 0);
        const uslugeTrosak = kasiranjeTrosak + stampaTrosak + lakiranjeTrosak;

        // Ukupno lepak + usluge po špulni (zamenjuje stari kaширanje/lak)
        const kasLakSpulna = lepakTrosak + uslugeTrosak;

        // Excel A15: materijal + kutija + hilzna + troškovi + transport + lepak/lak/usluge po špulni
        const osnovna = cenaMatSpulna + kutija + hilzna + troskoviSpulna + transportPoSpulni + kasLakSpulna;

        // Excel K15/O15: prvo škart, pa marža
        const proizvodna = osnovna * (1 + skartPct / 100);
        const saSkartom = proizvodna;
        const saMarza = proizvodna * (1 + marzaPct / 100);

        // Excel A21/K21/O21: cena na 1000m
        const cena1000 = lengthM ? (osnovna / lengthM) * 1000 : 0;
        const proizvodna1000 = cena1000 * (1 + skartPct / 100);
        const final1000 = proizvodna1000 * (1 + marzaPct / 100);

        const ukupno = saMarza * qty;                 // ukupno SA maржom za sve špulne
        const ukupnoBezMarze = proizvodna * qty;      // ukupno BEZ marže (proizvodna cena × količina)
        const cenaPoM2Final = povrsina > 0 ? saMarza / povrsina : 0;   // finalna €/m² (sa maржom)
        const cenaPoM2Osn = povrsina > 0 ? osnovna / povrsina : 0;     // osnovna €/m² (bez marže/škarta)

        // Obrnuta kalkulacija: iz ciljane finalne cene /1000m vraćamo maksimalnu osnovnu cenu po špulni
        const reverseMaxOsnovna = (target1000 / ((1 + skartPct / 100) * (1 + marzaPct / 100))) * (lengthM / 1000);
        const reverseFixedCosts = kutija + hilzna + troskoviSpulna + transportPoSpulni + kasLakSpulna;
        const reverseMaxCenaM2 = povrsina > 0 ? Math.max(0, (reverseMaxOsnovna - reverseFixedCosts) / povrsina) : 0;
        const reverseProfitPoSpulni = (target1000 * lengthM / 1000) - proizvodna;

        setRez({
            povrsina,
            povrsina1000,
            tezina,
            tezina1000,
            cenaMat1000,
            cenaMatSpulna,
            cenaMatPoM2,
            cenaPoM2Final,
            cenaPoM2Osn,
            ukupnoBezMarze,
            troskoviSpulna,
            lepakKg,
            lepakTrosak,
            kasiranjeTrosak,
            stampaKg,
            lakiranjeKg,
            stampaTrosak,
            lakiranjeTrosak,
            uslugeTrosak,
            lakKg,
            kasLakSpulna,
            brSlojevaAuto,
            kasProlazi: kasProlaziN,
            osnovna,
            proizvodna,
            saSkartom,
            saMarza,
            cena1000: final1000,
            proizvodna1000,
            ukupno,
            reverseMaxOsnovna,
            reverseMaxCenaM2,
            reverseProfitPoSpulni
        });
    }, [sirina, duzina, tezinaGM2, cenaM2, troskoviM2, cenaKutije, cenaHilzne, transport, skart, marza, kolicina, targetCena1000, brSlojeva, kasCena, materijali, lepak, lak, stampaCena, lakiranjeCena]);

    const f0 = (v) => (v || 0).toFixed(0);
    const f2 = (v) => (v || 0).toFixed(2);
    const f3 = (v) => (v || 0).toFixed(3);

    // Stilovi (obični objekti — bez re-mount problema)
    const inp = { width: '100%', height: 38, padding: '8px 10px', border: '1px solid #cbd5e1', borderRadius: 8, fontSize: 13, fontWeight: 700, boxSizing: 'border-box' };
    const inp2 = { width: '100%', padding: '6px 8px', border: '1px solid #d1d5db', borderRadius: 6, fontSize: 12, boxSizing: 'border-box', marginBottom: 4 };
    const lab = { fontSize: 10, color: '#64748b', display: 'block', marginBottom: 3 };
    const autoBadge = { background: '#fef3c7', padding: '1px 4px', borderRadius: 3, fontSize: 9, color: '#92400e' };
    const autoInp = { width: '100%', padding: '4px 6px', background: '#fef3c7', color: '#92400e', fontWeight: 700, border: '1px solid #fbbf24', borderRadius: 4, fontSize: 11, marginBottom: 6, boxSizing: 'border-box' };
    const sumLine = { fontSize: 10.5, color: '#0d9488', fontWeight: 700, marginTop: 2 };

    // ===================== SAČUVAJ KALKULACIJU =====================
    async function sacuvajKalkulaciju(mode = 'new') {
        try {
            const matLabel = materijali.map(m => [m.vrsta || m.tip, m.oznaka, m.debljina].filter(Boolean).join(' ')).filter(Boolean).join(' / ') || materijal;
            const materijali_struktura = buildMaterijaliStruktura(
                (materijali.length ? materijali : [{ vrsta: materijal, gm2: tezinaGM2 }]).map(m => ({
                    material: m.vrsta || m.tip || m.materijal || materijal,
                    vrsta: m.vrsta || m.tip || materijal,
                    oznaka: m.oznaka || '',
                    debljina: m.debljina || 0,
                    gsm: Number(m.tezina) || Number(m.gm2) || tezinaGM2,
                    sirina: m.sirina || sirina,
                    idealna_sirina: m.sirina || sirina,
                    cena: cenaM2,
                    metara: duzina
                })), sirina);
            // Snapshot SVIH ulaza — da se pri ponovnom otvaranju ništa ne vrati na default
            const _ulaz = {
                naziv, kupac, oznakaUpita, brPorudzbine, datumIsporuke,
                materijal: matLabel, tezinaGM2, cenaM2, troskoviM2,
                materijali,
                sirina, duzina,
                cenaKutije, cenaHilzne, transport, skart,
                marza, kolicina, napomena,
                brSlojeva, kasCena, lepak, lak, stampaCena, lakiranjeCena,
                lakOn, lakCena, lakProlazi,
                mode, targetCena1000
            };
            const rezSaUlaz = { ...rez, _ulaz };
            _lsSafe('maropack_pending_nalog', ({
                tip: 'spulna',
                type: 'spulna',
                naziv,
                kupac,
                oznaka_upita: oznakaUpita,
                spulna: {
                    naziv,
                    materijal: matLabel,
                    sirina,
                    duzina,
                    W: sirina,
                    maxMetara: duzina,
                    layers: (materijali.length ? materijali : [{ vrsta: materijal, tezina: tezinaGM2 }]).map(m => ({ material: m.vrsta || m.tip || materijal, vrsta: m.vrsta || m.tip || materijal, oznaka: m.oznaka || '', debljina: m.debljina || 0, gsm: Number(m.tezina) || Number(m.gm2) || tezinaGM2, sirina: m.sirina || sirina, cena: cenaM2, metara: duzina }))
                },
                materijali: materijali_struktura,
                materijali_struktura,
                rezultati: rezSaUlaz,
                source_chain: 'template → kalkulacija → ponuda → nalog',
                product_master_id: sourceLink?.product_master_id || null,
                template_id: sourceLink?.template_id || null,
                product_template_id: sourceLink?.product_template_id || null,
                template_version: sourceLink?.template_version || null,
                template_locked: !!sourceLink?.template_locked,
                operacije: sourceLink?.operacije || [],
                created_at: new Date().toISOString()
            }));
            const zapis = {
                naziv,
                kupac,
                oznaka_upita: oznakaUpita,
                materijal,
                sirina: Number(sirina),
                duzina: Number(duzina),
                debljina: Number(tezinaGM2),
                tezina_gm2: Number(tezinaGM2),
                cena_kg: Number(cenaM2),
                marza: Number(marza),
                kolicina: Number(kolicina),
                rezultati: rezSaUlaz,
                materijali_struktura,
                tip_jezgra: '',
                precnik_jezgra: 0,
                napomena,
                osnovna_cena: rez.osnovna,
                konacna_cena: rez.saMarza,
                created_by: user?.id
            };
            let error, savedId = editId;
            if (mode === 'update' && editId) {
                ({ error } = await supabase.from('kalkulacije_spulne').update(zapis).eq('id', editId));
            } else {
                const r = await supabase.from('kalkulacije_spulne').insert([zapis]).select('id').single();
                error = r.error; savedId = r.data?.id || null;
                if (savedId) setEditId(savedId);
            }

            if (error) throw error;

            alert(mode === 'update' ? '✅ Izmene sačuvane!' : '✅ Nova kalkulacija sačuvana!');
        } catch (err) {
            console.error('Greška:', err);
            alert('❌ Greška pri čuvanju: ' + err.message);
        }
    }

    // ===================== SAČUVAJ KAO TEMPLEJT (kalkulacija → templejt) =====================
    function sacuvajKaoTemplejt() {
        try {
            const matLabel = materijali.map(m => [m.vrsta || m.tip, m.oznaka, m.debljina].filter(Boolean).join(' ')).filter(Boolean).join(' / ') || materijal;
            const form = {
                type: 'spulna',
                naziv, kupac,
                product_master_id: sourceLink?.product_master_id || null,
                template_id: sourceLink?.template_id || sourceLink?.product_template_id || null,
                template_version: sourceLink?.template_version || 'V1',
                spulna: {
                    naziv,
                    materijal: matLabel,
                    layers: (materijali.length ? materijali : [{ vrsta: materijal, tezina: tezinaGM2 }]).map(m => ({
                        vrsta: m.vrsta || m.tip || materijal || 'BOPP',
                        pod_vrsta: m.pod_vrsta || m.podVrsta || m.podvrsta || '',
                        oznaka: m.oznaka || m.oznaka_materijala || '',
                        oznaka_materijala: m.oznaka || m.oznaka_materijala || '',
                        proizvodjac: m.proizvodjac || m.proizvođač || m.dobavljac || '',
                        debljina: String(m.debljina ?? ''),
                        koeficijent: String(m.koeficijent ?? m.koef ?? ''),
                        gm2: String(m.tezina ?? m.gm2 ?? ''),
                        sirina: String(m.sirina ?? sirina ?? ''),
                        cena: String(m.cena ?? ''),
                        stampa: !!(m.stampa || m.st || m.Š),
                        lak: !!(m.lakira || m.lak || m.L)
                    })),
                    kolicina: String(kolicina || ''),
                    skart: String(skart ?? ''),
                    W: String(sirina || ''),
                    maxMetara: String(duzina || ''),
                    kutija: String(cenaKutije ?? ''),
                    napomena: napomena || ''
                }
            };
            _lsSafe('maropack_pending_template_edit', ({ template: form, product_id: sourceLink?.product_master_id || null, fromCalc: true }));
            if (typeof setPage === 'function') { setPage('template_engine'); }
            else { alert('✅ Podaci su spremljeni za templejt. Otvori tab „Templejt" — automatski će se učitati.'); }
        } catch (err) {
            console.error('Greška (templejt):', err);
            alert('❌ Greška pri slanju u templejt: ' + err.message);
        }
    }

    return (
        <div style={{ padding: '16px', background: '#f1f5f9', minHeight: '100vh' }}>
            <AIPomoc ekran="Kalkulacija špulne" kontekst={() => ({ naziv, kupac, oznaka_upita: oznakaUpita, materijal, tezinaGM2, sirina, duzina, cenaM2, troskoviM2, cenaKutije, cenaHilzne, transport, skart, marza, kolicina, brSlojeva, kasCena, lakOn, lakCena, lakProlazi, rezultat: rez })} />
{/* Header */}
            <div style={{ background: 'linear-gradient(135deg, #dc2626, #991b1b)', padding: '24px', borderRadius: '12px', color: 'white', marginBottom: '20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16 }}>
                <div>
                    <h1 style={{ fontSize: '28px', margin: 0 }}>🎞️ Kalkulacija Špulne</h1>
                    <p style={{ opacity: 0.9, margin: '8px 0 0 0', fontSize: '14px' }}>Excel 1:1 proračun + obrnuta kalkulacija</p>
                </div>
                <div style={{ display: 'flex', gap: 8, background: 'rgba(255,255,255,.16)', padding: 6, borderRadius: 999 }}>
                    <button onClick={() => setMode('normal')} style={{ padding: '10px 18px', borderRadius: 999, border: 'none', cursor: 'pointer', fontWeight: 900, background: mode === 'normal' ? 'white' : 'transparent', color: mode === 'normal' ? '#991b1b' : 'white' }}>📊 Normalni</button>
                    <button onClick={() => setMode('reverse')} style={{ padding: '10px 18px', borderRadius: 999, border: 'none', cursor: 'pointer', fontWeight: 900, background: mode === 'reverse' ? 'white' : 'transparent', color: mode === 'reverse' ? '#991b1b' : 'white' }}>🔁 Obrnuti</button>
                </div>
            </div>

            {/* KALKULACIJA TAB */}
            {currentTab === 'kalk' && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 400px', gap: '20px' }}>

                    {/* LEVA STRANA - INPUT */}
                    <div style={{ background: 'white', borderRadius: '12px', padding: '24px' }}>

                        {/* Osnovni podaci */}
                        <Section title="📋 Osnovni podaci">
                            <div style={{ marginBottom: 10 }}>
                                <label style={{ fontSize: 11, fontWeight: 800, color: '#b45309', display: 'block', marginBottom: 4 }}>🔖 Broj / oznaka upita</label>
                                <input type="text" value={oznakaUpita} onChange={e => setOznakaUpita(e.target.value)} placeholder="npr. UP-2026-014" style={{ width: '100%', padding: '8px 10px', border: '1.5px solid #f59e0b', borderRadius: 6, fontSize: 13, fontWeight: 700, background: '#fffbeb' }} />
                            </div>
                            <FormRow>
                                <FormField label="Naziv proizvoda" value={naziv} onChange={setNaziv} />
                                <FormField label="Kupac" value={kupac} onChange={setKupac} />
                            </FormRow>
                            <FormRow>
                                <FormField label="Broj porudžbine" value={brPorudzbine} onChange={setBrPorudzbine} />
                                <FormField label="Datum isporuke" value={datumIsporuke} onChange={setDatumIsporuke} type="date" />
                            </FormRow>
                        </Section>

                        {/* Materijal */}
                        <Section title="🎨 Materijal">
                            <MaterialLayersTablePRO
                                title="Materijal špulne (do 4 sloja)"
                                layers={materijali}
                                maxLayers={4}
                                showPrice={true}
                                showWidth={true}
                                showFlags={true}
                                onChange={(next) => setMaterijali(next)}
                                onAdd={(row) => setMaterijali([...materijali, { ...row, sirina: sirina || row.sirina || 0 }])}
                                onRemove={(idx) => setMaterijali(materijali.filter((_, i) => i !== idx))}
                            />
                            <FormRow>
                                <FormField label="Cena materijala €/m² (samo ako slojevi nemaju €/kg)" value={cenaM2} onChange={setCenaM2} type="number" step="0.01" />
                                <FormField label="Troškovi (€/m²)" value={troskoviM2} onChange={setTroskoviM2} type="number" step="0.01" />
                            </FormRow>
                        </Section>

                        {/* Dimenzije */}
                        <Section title="📏 Dimenzije špulne">
                            <FormRow>
                                <FormField label="Širina trake (mm)" value={sirina} onChange={setSirina} type="number" />
                                <FormField label="Dužina (metara)" value={duzina} onChange={setDuzina} type="number" />
                            </FormRow>
                        </Section>

                        {/* LEPAK I LAK — kg-model, isto kao kod folije (po špulni) */}
                        <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 16, padding: 14, marginBottom: 16 }}>
                            <h3 style={{ fontSize: 18, fontWeight: 900, color: '#0f172a', margin: 0, marginBottom: 4, textTransform: 'uppercase' }}>🧪 LEPAK I LAK</h3>
                            <div style={{ color: '#64748b', fontSize: 12, marginBottom: 12 }}>Unos potrošnje, broja prolaza i cene. Auto utrošak = površina špulne ({f2(rez.povrsina)} m²) × potrošnja (kg/m²).</div>
                            <div style={{ overflowX: 'auto', border: '1px solid #dbe3ef', borderRadius: 14 }}>
                                <table style={{ width: '100%', borderCollapse: 'separate', borderSpacing: 0, minWidth: 820, fontSize: 13 }}>
                                    <thead>
                                        <tr>
                                            {['Tip', 'Potrošnja kg/m²', 'Utrošak kg/špulni', 'Prolazi', 'Cena €/kg', 'Ukupno kg/špulni'].map((h, i) => (
                                                <th key={i} style={{ textAlign: 'left', padding: '10px 12px', background: '#f8fafc', color: '#64748b', fontSize: 11, fontWeight: 900, textTransform: 'uppercase', borderBottom: '1px solid #e2e8f0' }}>{h}</th>
                                            ))}
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {lepak.map((lep, idx) => {
                                            const auto = rez.povrsina * (Number(lep.potrosnja) || 0);
                                            const kg = ((lep.utrosak !== '' && lep.utrosak != null) ? (Number(lep.utrosak) || 0) : auto) * (Number(lep.prolazi) || 0);
                                            return (
                                                <tr key={idx}>
                                                    <td style={{ padding: '9px 10px', borderBottom: '1px solid #edf2f7', fontWeight: 900, color: '#1e40af' }}>LEPAK {idx + 1}</td>
                                                    <td style={{ padding: '9px 10px', borderBottom: '1px solid #edf2f7' }}><input type="number" step="0.0001" value={lep.potrosnja} onChange={e => { const n = [...lepak]; n[idx] = { ...n[idx], potrosnja: parseFloat(e.target.value) || 0 }; setLepak(n); }} placeholder="0.002" style={inp} /></td>
                                                    <td style={{ padding: '9px 10px', borderBottom: '1px solid #edf2f7' }}><input type="number" step="0.001" value={lep.utrosak ?? ''} onChange={e => { const n = [...lepak]; n[idx] = { ...n[idx], utrosak: e.target.value === '' ? '' : (parseFloat(e.target.value) || 0) }; setLepak(n); }} placeholder={auto.toFixed(3)} style={inp} /></td>
                                                    <td style={{ padding: '9px 10px', borderBottom: '1px solid #edf2f7' }}><input type="number" step="1" value={lep.prolazi} onChange={e => { const n = [...lepak]; n[idx] = { ...n[idx], prolazi: parseFloat(e.target.value) || 0 }; setLepak(n); }} placeholder="0" style={inp} /></td>
                                                    <td style={{ padding: '9px 10px', borderBottom: '1px solid #edf2f7' }}><input type="number" step="0.01" value={lep.cena} onChange={e => { const n = [...lepak]; n[idx] = { ...n[idx], cena: parseFloat(e.target.value) || 0 }; setLepak(n); }} placeholder="6" style={inp} /></td>
                                                    <td style={{ padding: '9px 10px', borderBottom: '1px solid #edf2f7', fontWeight: 900, color: '#059669' }}>{kg.toFixed(3)} kg</td>
                                                </tr>
                                            );
                                        })}
                                        {/* LAK */}
                                        <tr>
                                            <td style={{ padding: '9px 10px', borderBottom: '1px solid #edf2f7', fontWeight: 900, color: '#047857' }}>LAK</td>
                                            <td style={{ padding: '9px 10px', borderBottom: '1px solid #edf2f7' }}><input type="number" step="0.0001" value={lak.potrosnja} onChange={e => setLak({ ...lak, potrosnja: parseFloat(e.target.value) || 0 })} placeholder="0.0012" style={inp} /></td>
                                            <td style={{ padding: '9px 10px', borderBottom: '1px solid #edf2f7' }}><input type="number" step="0.001" value={lak.utrosak ?? ''} onChange={e => setLak({ ...lak, utrosak: e.target.value === '' ? '' : (parseFloat(e.target.value) || 0) })} placeholder={(rez.povrsina * (Number(lak.potrosnja) || 0)).toFixed(3)} style={inp} /></td>
                                            <td style={{ padding: '9px 10px', borderBottom: '1px solid #edf2f7' }}><input type="number" step="1" value={lak.prolazi} onChange={e => setLak({ ...lak, prolazi: parseFloat(e.target.value) || 0 })} placeholder="0" style={inp} /></td>
                                            <td style={{ padding: '9px 10px', borderBottom: '1px solid #edf2f7' }}><input type="number" step="0.01" value={lak.cena} onChange={e => setLak({ ...lak, cena: parseFloat(e.target.value) || 0 })} placeholder="7.05" style={inp} /></td>
                                            <td style={{ padding: '9px 10px', borderBottom: '1px solid #edf2f7', fontWeight: 900, color: '#059669' }}>{(((lak.utrosak !== '' && lak.utrosak != null) ? (Number(lak.utrosak) || 0) : (rez.povrsina * (Number(lak.potrosnja) || 0))) * (Number(lak.prolazi) || 0)).toFixed(3)} kg</td>
                                        </tr>
                                    </tbody>
                                </table>
                            </div>
                        </div>

                        {/* USLUGE — kaширanje (€/m²), štampa i lakiranje (€/kg), isto kao kod folije */}
                        <div style={{ background: '#fafafa', border: '1px solid #e5e7eb', borderRadius: 12, padding: 16, marginBottom: 16 }}>
                            <h3 style={{ fontSize: 13, fontWeight: 800, color: '#0d9488', marginBottom: 12, textTransform: 'uppercase' }}>⚙️ USLUGE</h3>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
                                <label style={{ fontSize: 12, fontWeight: 700, color: '#64748b' }}>Broj slojeva <b style={autoBadge}>AUTO</b>:</label>
                                <input type="number" value={rez.brSlojevaAuto || 1} readOnly title="Automatski = broj materijala" style={{ width: 70, height: 34, padding: '6px 8px', border: '1px solid #fbbf24', borderRadius: 8, fontSize: 13, fontWeight: 800, textAlign: 'center', background: '#fef3c7', color: '#92400e' }} />
                                <span style={{ fontSize: 11, color: '#94a3b8' }}>automatski iz broja materijala · prolaza kaширanja = slojevi − 1. Štampa/lakiranje iz štampanih/lakiranih slojeva.</span>
                            </div>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12 }}>
                                <div>
                                    <label style={lab}>Kaширanje prolazi <b style={autoBadge}>AUTO</b></label>
                                    <input type="number" value={rez.kasProlazi || 0} readOnly style={autoInp} />
                                    <label style={lab}>Cena (€/m²)</label>
                                    <input type="number" step="0.001" value={kasCena} onChange={e => setKasCena(parseFloat(e.target.value) || 0)} style={inp2} />
                                    <div style={sumLine}>= {f2(rez.kasiranjeTrosak)} € / špulni</div>
                                </div>
                                <div>
                                    <label style={lab}>Štampa kg <b style={autoBadge}>AUTO</b></label>
                                    <input type="number" value={(rez.stampaKg || 0).toFixed(3)} readOnly style={autoInp} />
                                    <label style={lab}>Cena (€/kg)</label>
                                    <input type="number" step="0.01" value={stampaCena} onChange={e => setStampaCena(parseFloat(e.target.value) || 0)} style={inp2} />
                                    <div style={sumLine}>= {f2(rez.stampaTrosak)} € / špulni</div>
                                </div>
                                <div>
                                    <label style={lab}>Lakiranje kg <b style={autoBadge}>AUTO</b></label>
                                    <input type="number" value={(rez.lakiranjeKg || 0).toFixed(3)} readOnly style={autoInp} />
                                    <label style={lab}>Cena (€/kg)</label>
                                    <input type="number" step="0.01" value={lakiranjeCena} onChange={e => setLakiranjeCena(parseFloat(e.target.value) || 0)} style={inp2} />
                                    <div style={sumLine}>= {f2(rez.lakiranjeTrosak)} € / špulni</div>
                                </div>
                            </div>
                        </div>

                        {/* Troškovi */}
                        <Section title="💰 Dodatni troškovi">
                            <FormRow>
                                <FormField label="Cena kutije (€)" value={cenaKutije} onChange={setCenaKutije} type="number" step="0.1" />
                                <FormField label="Cena hilzne (€)" value={cenaHilzne} onChange={setCenaHilzne} type="number" step="0.1" />
                            </FormRow>
                            <FormRow>
                                <FormField label="Transport po špulni (€)" value={transport} onChange={setTransport} type="number" step="0.1" />
                                <FormField label="Škart (%)" value={skart} onChange={setSkart} type="number" step="0.1" />
                            </FormRow>
                        </Section>

                        {/* Finalno */}
                        <Section title="📊 Finalno">
                            <FormRow>
                                <FormField label="Marža (%)" value={marza} onChange={setMarza} type="number" />
                                <FormField label="Količina (komada)" value={kolicina} onChange={setKolicina} type="number" />
                            </FormRow>
                        </Section>

                        {/* Napomena */}
                        <Section title="📝 Napomena">
                            <textarea value={napomena} onChange={e => setNapomena(e.target.value)} placeholder="Napomena uz kalkulaciju (materijal, rok, posebni zahtevi...)" rows={3} style={{ width: "100%", boxSizing: "border-box", padding: "8px 10px", border: "1px solid #d1d5db", borderRadius: 6, fontSize: 12, resize: "vertical", fontFamily: "inherit" }} />
                        </Section>

                        {mode === 'reverse' && (
                            <Section title="🔁 Obrnuta kalkulacija">
                                <FormRow>
                                    <FormField label="Ciljna cena / 1000 m (€)" value={targetCena1000} onChange={setTargetCena1000} type="number" step="0.01" />
                                    <FormField label="Max cena materijala (€/m²)" value={f3(rez.reverseMaxCenaM2)} onChange={() => {}} type="number" step="0.001" readOnly />
                                </FormRow>
                                <div style={{ background: '#fff7ed', border: '1px solid #fed7aa', borderRadius: 10, padding: 12, fontSize: 13, color: '#9a3412', fontWeight: 800 }}>
                                    Ciljana cena vraća maksimalnu osnovnu cenu po špulni: {f2(rez.reverseMaxOsnovna)} €. Profit po špulni u odnosu na proizvodnu cenu: {f2(rez.reverseProfitPoSpulni)} €.
                                </div>
                            </Section>
                        )}

                    </div>

                    {/* DESNA STRANA - REZULTATI */}
                    <div>
                        <div style={{ background: 'white', borderRadius: '12px', padding: '24px' }}>

                            <div style={{ background: 'linear-gradient(135deg, #fee2e2, #fecaca)', border: '2px solid #dc2626', borderRadius: '12px', padding: '20px' }}>
                                <div style={{ fontSize: '18px', fontWeight: 800, color: '#7f1d1d', textAlign: 'center', marginBottom: '16px' }}>
                                    💰 REZULTATI KALKULACIJE
                                </div>

                                <ResultItem label="Površina po špulni (m²):" value={f2(rez.povrsina)} />
                                <ResultItem label="Težina materijala (kg):" value={f3(rez.tezina)} />
                                <ResultItem label="Cena materijala / m²:" value={f3(rez.cenaMatPoM2) + ' €'} />
                                <ResultItem label="Materijal / 1000m:" value={f2(rez.cenaMat1000) + ' €'} />
                                <ResultItem label="Cena materijala / špulni:" value={f2(rez.cenaMatSpulna) + ' €'} />
                                <ResultItem label="Troškovi / špulni:" value={f2(rez.troskoviSpulna) + ' €'} />
                                <ResultItem label="Kutija + hilzna:" value={f2(Number(cenaKutije || 0) + Number(cenaHilzne || 0)) + ' €'} />
                                {(rez.kasLakSpulna > 0) && <ResultItem label="Lepak / lak / usluge / špulni:" value={f2(rez.kasLakSpulna) + ' €'} />}
                                <ResultItem label="Transport:" value={f2(transport) + ' €'} />
                            </div>

                            {/* Cena po m² */}
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 14 }}>
                                <div style={{ background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: 10, padding: 12, textAlign: 'center' }}>
                                    <div style={{ fontSize: 10, color: '#475569', fontWeight: 700, marginBottom: 4 }}>CENA / m² (bez marže)</div>
                                    <div style={{ fontSize: 20, fontWeight: 900, color: '#0f172a' }}>{f3(rez.cenaPoM2Osn)} €</div>
                                </div>
                                <div style={{ background: '#ecfdf5', border: '2px solid #10b981', borderRadius: 10, padding: 12, textAlign: 'center' }}>
                                    <div style={{ fontSize: 10, color: '#065f46', fontWeight: 700, marginBottom: 4 }}>CENA / m² (sa maржom)</div>
                                    <div style={{ fontSize: 20, fontWeight: 900, color: '#065f46' }}>{f3(rez.cenaPoM2Final)} €</div>
                                </div>
                            </div>

                            <PriceBox label="OSNOVNA CENA / ŠPULNI (bez marže)" value={f2(rez.osnovna) + ' €'} color="#fef3c7" />
                            <PriceBox label={`KONAČNA CENA / ŠPULNI (sa maржom ${marza}%)`} value={f2(rez.saMarza) + ' €'} color="#fef3c7" />
                            <PriceBox label="KONAČNA CENA / 1000 m" value={f2(rez.cena1000) + ' €'} color="#ffedd5" />

                            {/* UKUPNO za sve špulne — bez marže i sa maржom */}
                            <div style={{ background: '#fff7ed', border: '2px solid #fb923c', borderRadius: '12px', padding: '14px', marginTop: '16px', textAlign: 'center' }}>
                                <div style={{ fontSize: '11px', color: '#9a3412', fontWeight: 700, marginBottom: '4px' }}>
                                    UKUPNO ZA {kolicina} KOM — BEZ MARŽE
                                </div>
                                <div style={{ fontSize: '26px', fontWeight: 900, color: '#9a3412' }}>
                                    {f2(rez.ukupnoBezMarze)} €
                                </div>
                            </div>

                            <div style={{ background: 'linear-gradient(135deg, #d1fae5, #a7f3d0)', border: '3px solid #10b981', borderRadius: '12px', padding: '20px', marginTop: '12px', textAlign: 'center' }}>
                                <div style={{ fontSize: '12px', color: '#065f46', fontWeight: 700, marginBottom: '8px' }}>
                                    UKUPNO ZA {kolicina} KOM — SA MARŽOM
                                </div>
                                <div style={{ fontSize: '42px', fontWeight: 900, color: '#065f46' }}>
                                    {f2(rez.ukupno)} €
                                </div>
                            </div>

                            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
                                {editId && (
                                    <button onClick={() => sacuvajKalkulaciju('update')} style={{ flex: 1, minWidth: 160, padding: '14px', background: 'linear-gradient(135deg, #3b82f6, #1d4ed8)', color: 'white', border: 'none', borderRadius: '10px', fontWeight: 800, fontSize: '14px', cursor: 'pointer', boxShadow: '0 4px 12px rgba(59, 130, 246, 0.4)' }}>
                                        💾 Sačuvaj izmene
                                    </button>
                                )}
                                <button onClick={() => sacuvajKalkulaciju('new')} style={{ flex: 1, minWidth: 160, padding: '14px', background: editId ? 'linear-gradient(135deg, #7c3aed, #6d28d9)' : 'linear-gradient(135deg, #3b82f6, #1d4ed8)', color: 'white', border: 'none', borderRadius: '10px', fontWeight: 800, fontSize: '14px', cursor: 'pointer', boxShadow: '0 4px 12px rgba(59, 130, 246, 0.4)' }}>
                                    {editId ? '🆕 Sačuvaj kao NOVU' : '💾 Sačuvaj kalkulaciju'}
                                </button>
                                <button onClick={sacuvajKaoTemplejt} title="Prebaci ove podatke u Templejt (Product Template Engine)" style={{ flex: 1, minWidth: 160, padding: '14px', background: 'linear-gradient(135deg, #0d9488, #0f766e)', color: 'white', border: 'none', borderRadius: '10px', fontWeight: 800, fontSize: '14px', cursor: 'pointer', boxShadow: '0 4px 12px rgba(13, 148, 136, 0.4)' }}>
                                    📋 Sačuvaj kao templejt
                                </button>
                            </div>



                        </div>
                    </div>

                </div>
            )}


        </div>
    );
}

// Helper komponente
function Section({ title, children }) {
    return (
        <div style={{ marginBottom: '24px' }}>
            <div style={{ fontSize: '16px', fontWeight: 700, color: '#1e293b', marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                {title}
            </div>
            {children}
        </div>
    );
}

function FormRow({ children }) {
    return (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '12px', marginBottom: '12px' }}>
            {children}
        </div>
    );
}

function FormField({ label, value, onChange, type = 'text', step, readOnly = false }) {
    return (
        <div style={{ display: 'flex', flexDirection: 'column' }}>
            <label style={{ fontSize: '12px', fontWeight: 600, color: '#64748b', marginBottom: '4px' }}>
                {label}
            </label>
            <input
                type={type}
                value={value}
                onChange={(e) => !readOnly && onChange(type === 'number' ? parseFloat(e.target.value) || 0 : e.target.value)}
                step={step}
                readOnly={readOnly}
                style={{
                    padding: '10px',
                    border: '2px solid #e2e8f0',
                    borderRadius: '8px',
                    fontSize: '14px'
                }}
            />
        </div>
    );
}

function ResultItem({ label, value }) {
    return (
        <div style={{ display: 'flex', justifyContent: 'space-between', padding: '10px 0', borderBottom: '1px solid #fca5a5' }}>
            <span style={{ fontSize: '12px', color: '#991b1b' }}>{label}</span>
            <span style={{ fontWeight: 800, color: '#7f1d1d', fontSize: '16px' }}>{value}</span>
        </div>
    );
}

function PriceBox({ label, value, color }) {
    return (
        <div style={{
            background: `linear-gradient(135deg, ${color}, #fde68a)`,
            border: '3px solid #f59e0b',
            borderRadius: '12px',
            padding: '16px',
            marginTop: '16px',
            textAlign: 'center'
        }}>
            <div style={{ fontSize: '11px', color: '#92400e', fontWeight: 700, marginBottom: '4px' }}>
                {label}
            </div>
            <div style={{ fontSize: '32px', fontWeight: 900, color: '#92400e' }}>
                {value}
            </div>
        </div>
    );
}


// V46_MATERIAL_MASTER_EVERYWHERE: ovaj fajl je pripremljen za MaterialSelectorPRO / MaterialText.


// V47_MATERIAL_SELECTOR_REPLACEMENT: stari unos materijala treba fizički zameniti MaterialSelectorPRO / MaterialLayerRowPRO.
