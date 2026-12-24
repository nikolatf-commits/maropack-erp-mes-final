import React, { useEffect, useMemo, useState, useRef } from "react";
import MaterialSelectorPRO, { MaterialText } from './components/MaterialSelectorPRO.jsx';
import { supabase } from "./supabase";
import { nadjiZamenske, zameniRolnu, zamenaDijag } from "./zamenaRolne.js";
import { buildTrajanjePoNalogu } from "./dashboardShared.js";
import EvidencijaTrajanjaCard from "./EvidencijaTrajanjaCard.jsx";
import NalogLayoutPRO from "./NalogLayoutPRO.jsx";
import { QRCodeSVG } from "qrcode.react";
import { enrichNalogForPrint } from "./utils/nalogDataLink";
import html2canvas from "html2canvas";
import jsPDF from "jspdf";

const TABOVI = [
    { tip: "materijal", naziv: "Potreba materijala", ik: "📦", boja: "#f59e0b" },
    { tip: "stampa", naziv: "Štampa", ik: "🖨️", boja: "#3b82f6" },
    { tip: "lakiranje", naziv: "Lakiranje", ik: "✨", boja: "#8b5cf6" },
    { tip: "kasiranje", naziv: "Kaširanje", ik: "🔗", boja: "#1d4ed8" },
    { tip: "perforacija_rezanje", naziv: "Perforacija i rezanje", ik: "✂️", boja: "#6366f1" },
    { tip: "kesa", naziv: "Kesa", ik: "🛍️", boja: "#b91c1c" },
    { tip: "formatiranje", naziv: "Formatiranje", ik: "🎞️", boja: "#7c3aed" },
    { tip: "spulna", naziv: "Špulna", ik: "🧵", boja: "#059669" },
];

function nalogType(n) {
    const x = String(n.tip_naloga || n.vrsta || n.tipOperacije || n.operacija || n.naziv || "").toLowerCase();
    if (x.includes("mater")) return "materijal";
    if (x.includes("štamp") || x.includes("stamp")) return "stampa";
    if (x.includes("lak")) return "lakiranje";
    if (x.includes("kaš") || x.includes("kas")) return "kasiranje";
    if (x.includes("rez") || x.includes("perf")) return "perforacija_rezanje";
    if (x.includes("kes")) return "kesa";
    if (x.includes("format")) return "formatiranje";
    if (x.includes("spul") || x.includes("špul")) return "spulna";
    return "materijal";
}

function productTabs(tipProizvoda) {
    const tip = String(tipProizvoda || "folija").toLowerCase();
    if (tip.includes("kes")) return ["materijal", "kasiranje", "kesa"];
    if (tip.includes("spul") || tip.includes("špul")) return ["materijal", "formatiranje", "spulna"];
    return ["materijal", "stampa", "kasiranje", "perforacija_rezanje"];
}

// Operativni nalozi imaju broj SA SUFIKSOM operacije ("MP-2026-0016-PERFORACIJA_REZANJE"),
// a glavni nalog u radni_nalozi ima CIST broj ("MP-2026-0016"). Bez skidanja sufiksa
// pretraga glavnog naloga ne nadje nista, lista operacija ostane prazna, tab padne na
// "materijal", a `find()` na osnovniNalog — pa se stampa naslov jedne operacije
// sa brojem i QR-om DRUGE. Radnik bi skenirao "materijal" a startovao rezanje.
const OP_SUFIKS = /-(MATERIJAL|STAMPA|LAKIRANJE|KASIRANJE|PERFORACIJA_REZANJE|FORMATIRANJE|KESA|SPULNA)$/i;
function skiniSufiks(b) { return String(b || "").trim().replace(OP_SUFIKS, ""); }

export default function PregledNalogaPRO({ brojNaloga, kalkulacijaId, nalozi: naloziProp = [], osnovniNalog = {}, onBack, onClose, onObrisan, onDopuniMaterijal }) {
    const [nalozi, setNalozi] = useState([]);
    const [loading, setLoading] = useState(false);
    // Da li je nalog STVARNO učitan (puni podaci stigli). Dok nije — prikazujemo
    // „Učitavam" umesto praznog tela (inače se vidi samo kupac pa podaci „nestanu").
    const [ucitano, setUcitano] = useState(false);
    const [statusBusy, setStatusBusy] = useState(false);
    const [finish, setFinish] = useState(null); // { radnik, uradjeno, skart } dijalog za ručni završetak
    // ── EVIDENCIJA TRAJANJA (QR tok) ──
    const [prikaziTraj, setPrikaziTraj] = useState(false);
    const [trajZastoji, setTrajZastoji] = useState([]);
    const [trajSesije, setTrajSesije] = useState([]);

    // ── IZOLACIJA NALOGA (ključno protiv mešanja prikaza) ─────────────────────────
    // naloziProp je CEO db.nalozi (sve operacije svih naloga). Ovaj pregled sme da
    // prikaže SAMO operacije OVOG naloga, pa uvek filtriramo STROGO:
    //  1) po glavni_nalog_id (najpouzdanije — sve operacije istog naloga dele isti id),
    //  2) ako njega nema — po TAČNOM master broju (bez labavog prefiks-poklapanja koje
    //     je znalo da uvuče operacije drugog naloga).
    const safeBrojKljuc = skiniSufiks(String(brojNaloga || "").replace(/[,()]/g, "").trim());
    const masterKljuc = (osnovniNalog && (osnovniNalog.glavni_nalog_id || osnovniNalog.master_nalog_id || (osnovniNalog.master_nalog && osnovniNalog.master_nalog.id))) || null;
    function pripadaNalogu(n) {
        if (!n) return false;
        if (masterKljuc && (n.glavni_nalog_id === masterKljuc || (n.master_nalog && n.master_nalog.id === masterKljuc))) return true;
        const b = skiniSufiks(String(n.broj_naloga || n.broj || "").replace(/[,()]/g, "").trim());
        return !!safeBrojKljuc && b === safeBrojKljuc;
    }

    // Osnovni upis statusa + vremenskih pečata (da i RUČNI tok puni Manager Dashboard).
    async function upisiStatus(noviStatus, extra = {}) {
        if (!aktivni || !aktivni.id) return;
        setStatusBusy(true);
        try {
            const patch = { status: noviStatus, ...extra };
            // vremenski pečati kao u QR toku (RadnikOperacija):
            if (noviStatus === "radi" && !aktivni.start_ts) patch.start_ts = new Date().toISOString();
            if (noviStatus === "zavrseno") patch.stop_ts = new Date().toISOString();
            // OTPORNO na nepoznate kolone (npr. uradjeno_jed/skart_jed ako baza još nema te kolone):
            // izbaci kolonu koju PostgREST prijavi kao nepoznatu i probaj ponovo — status se uvek upiše.
            let payload = { ...patch };
            let error = null;
            for (let i = 0; i < 6; i++) {
                const r = await supabase.from("operativni_nalozi").update(payload).eq("id", aktivni.id);
                error = r.error;
                if (!error) break;
                const m = String(error.message || "").match(/Could not find the '([^']+)' column|column "([^"]+)"/i);
                const col = m && (m[1] || m[2]);
                if (col && Object.prototype.hasOwnProperty.call(payload, col)) { delete payload[col]; continue; }
                break;
            }
            if (error) { alert("Status nije promenjen: " + error.message); }
            else { try { window.dispatchEvent(new CustomEvent("maropack:nalozi-changed")); } catch (e) { } }
        } catch (e) { alert("Greška: " + (e.message || e)); }
        setStatusBusy(false);
    }

    async function postaviStatus(noviStatus) {
        if (!aktivni || !aktivni.id) return;
        // Ručni "Završeno": otvori mali dijalog za "ko je završio" + "urađeno/škart" (opciono),
        // da faza na Manager Dashboardu ima nosioca, vreme i količinu.
        if (noviStatus === "zavrseno") {
            setFinish({ radnik: aktivni.radnik || "", uradjenoKom: "", uradjenoM: "", skartKg: "", skartM: "" });
            return;
        }
        await upisiStatus(noviStatus);
    }

    async function potvrdiZavrsetak() {
        const f = finish || {};
        const extra = {};
        const ime = String(f.radnik || "").trim();
        if (ime) extra.radnik = ime;
        // Urađeno: čita se ćelija koja je popunjena — kom ili metri (sa jedinicom).
        const uKom = String(f.uradjenoKom ?? "").trim();
        const uM = String(f.uradjenoM ?? "").trim();
        if (uKom !== "") { extra.uradjeno = Number(uKom) || 0; extra.uradjeno_jed = "kom"; }
        else if (uM !== "") { extra.uradjeno = Number(uM) || 0; extra.uradjeno_jed = "m"; }
        // Škart: čita se ćelija koja je popunjena — kg ili metri (sa jedinicom).
        const sKg = String(f.skartKg ?? "").trim();
        const sM = String(f.skartM ?? "").trim();
        if (sKg !== "") { extra.skart = Number(sKg) || 0; extra.skart_jed = "kg"; }
        else if (sM !== "") { extra.skart = Number(sM) || 0; extra.skart_jed = "m"; }
        setFinish(null);
        await upisiStatus("zavrseno", extra);
    }
    // Pocetni tab = operacija koju je korisnik STVARNO kliknuo (ranije uvek "materijal").
    const [tab, setTab] = useState(() => nalogType(osnovniNalog) || "materijal");
    // Ako se promeni kliknuta operacija (bez remounta), uskladi prikazani tab.
    useEffect(() => { const t = nalogType(osnovniNalog); if (t) setTab(t); }, [osnovniNalog?.id, osnovniNalog?.broj_naloga]);
    const [tplRow, setTplRow] = useState(null);
    const [rezRolne, setRezRolne] = useState([]);

    useEffect(() => {
        // Filtriraj na SAMO ovaj nalog — nikad ne postavljaj ceo spisak (to je pravilo mešanje).
        setNalozi((naloziProp || []).filter(pripadaNalogu).map(enrichNalogForPrint));
    }, [naloziProp, safeBrojKljuc, masterKljuc]);

    // Zastoji + radne sesije za OVAJ nalog (po opid-ovima operacija) — za evidenciju trajanja.
    useEffect(() => {
        let alive = true;
        (async () => {
            try {
                const ids = (nalozi || []).map((n) => n.id).filter((x) => x != null);
                if (!ids.length) { if (alive) { setTrajZastoji([]); setTrajSesije([]); } return; }
                const CH = 150;
                const z = [], s = [];
                for (let i = 0; i < ids.length; i += CH) {
                    const part = ids.slice(i, i + CH);
                    const [zr, sr] = await Promise.all([
                        supabase.from("nalog_zastoji").select("*").in("opid", part),
                        supabase.from("rad_sesije").select("*").in("opid", part),
                    ]);
                    if (zr && !zr.error && zr.data) z.push(...zr.data);
                    if (sr && !sr.error && sr.data) s.push(...sr.data);
                }
                if (alive) { setTrajZastoji(z); setTrajSesije(s); }
            } catch (e) { if (alive) { setTrajZastoji([]); setTrajSesije([]); } }
        })();
        return () => { alive = false; };
    }, [nalozi]);

    const trajNaloga = useMemo(() => {
        const arr = buildTrajanjePoNalogu(nalozi, trajZastoji, trajSesije);
        return arr && arr[0] ? arr[0] : null;
    }, [nalozi, trajZastoji, trajSesije]);

    const [refreshTick, setRefreshTick] = useState(0);

    // ── ZAMENA OŠTEĆENE ROLNE (admin) ──
    const [zamStara, setZamStara] = useState(null);  // izbor-stavka koja se menja
    const [zamKand, setZamKand] = useState([]);
    const [zamSelIds, setZamSelIds] = useState([]);   // VIŠE izabranih zamenskih rolni (redosled = prioritet)
    const [zamBusy, setZamBusy] = useState(false);
    const [zamLoad, setZamLoad] = useState(false);
    const [zamOpen, setZamOpen] = useState(false);
    const [zamBlokiraj, setZamBlokiraj] = useState(true);   // stara rolna: true → blokirana (oštećena); false → vrati na stanje
    const [zamDijag, setZamDijag] = useState("");           // dijagnostika kad nema kandidata
    const [zamQ, setZamQ] = useState("");                   // ručna pretraga zamenske rolne po broju (ceo magacin)
    const [zamQBusy, setZamQBusy] = useState(false);        // pretraga u toku
    const _znum = (v) => Number(String(v ?? "").replace(",", ".")) || 0;
    const _zfmt = (n) => { const x = Number(n || 0); return Number.isFinite(x) ? x.toLocaleString("sr-RS", { maximumFractionDigits: 0 }) : "—"; };

    // Nalog napravljen u templejtu se ranije nije video dok se stranica ne osveži.
    //
    // BUG (popravljen): kanal je imao FIKSNO ime i osvežavao se na SVAKU promenu bilo kog
    // naloga u bazi. Ako se komponenta montira više puta, kanali se sudaraju, a refetch
    // okida u rafalu → ekran treperi (belo/crno) i sve je sporo.
    //
    // Sada: jedinstveno ime kanala, filter SAMO na ovaj nalog, i odlaganje (debounce).
    useEffect(() => {
        if (!brojNaloga) return;
        let tajmer = null;
        const osvezi = () => {
            clearTimeout(tajmer);
            tajmer = setTimeout(() => setRefreshTick((t) => t + 1), 400);   // debounce
        };

        // Event iz templejta — osveži samo ako je nastao BAŠ ovaj nalog.
        const naEvent = (e) => {
            const broj = e?.detail?.broj;
            if (!broj || String(broj) === String(brojNaloga)) osvezi();
        };
        if (typeof window !== "undefined") window.addEventListener("maropack:nalozi-changed", naEvent);

        let ch = null;
        try {
            const ime = "nalozi-" + String(brojNaloga).replace(/[^\w-]/g, "") + "-" + Math.random().toString(36).slice(2, 8);
            ch = supabase.channel(ime)
                .on("postgres_changes",
                    { event: "*", schema: "public", table: "radni_nalozi", filter: "broj_naloga=eq." + brojNaloga },
                    osvezi)
                .on("postgres_changes",
                    { event: "*", schema: "public", table: "operativni_nalozi" },
                    (p) => {
                        // operativni nalozi imaju broj MP-2026-0008-MATERIJAL → poredi prefiks
                        const b = String(p?.new?.broj_naloga || p?.old?.broj_naloga || "");
                        if (b.startsWith(String(brojNaloga))) osvezi();
                    })
                .subscribe();
        } catch (e) { }

        return () => {
            clearTimeout(tajmer);
            if (typeof window !== "undefined") window.removeEventListener("maropack:nalozi-changed", naEvent);
            try { if (ch) supabase.removeChannel(ch); } catch (e) { }
        };
    }, [brojNaloga]);

    // Kad se promeni broj naloga (otvaranje druge kartice) — resetuj „učitano",
    // da se ne vidi prazno telo prethodnog/praznog naloga dok stignu puni podaci.
    useEffect(() => { setUcitano(false); }, [brojNaloga]);

    useEffect(() => {
        async function load() {
            if (!brojNaloga) { setUcitano(true); return; }
            const safeBroj = skiniSufiks(String(brojNaloga).replace(/[,()]/g, "").trim());

            // Ako su nalozi za ovaj broj VEĆ prosleđeni kroz props (db) — koristi ih ODMAH.
            // Podaci (uklj. parametri.template) su tu od kreiranja; nema potrebe za mrežnim
            // dovlačenjem koje pravi "Učitavam" i sporost pri prelasku kroz kartice.
            const vecImam = (naloziProp || []).filter(pripadaNalogu);
            // Koristi prosleđene (props) SAMO ako nose PUN templejt (parametri.res/template/slojevi).
            // Posle „lakih kolona" lista nema težak templejt, pa tada padamo na dovlačenje punih
            // podataka iz baze (ispod) — da pregled i štampa imaju sve dimenzije/slojeve.
            const imajuPun = vecImam.length > 0 && vecImam.every((n) => {
                const p = (n && typeof n.parametri === "object" && n.parametri) ? n.parametri : {};
                return !!(n.res || p.res || p.template || p.layers || p.folija || p.kesa || p.tabak || p.spulna || p.polucrevo);
            });
            if (imajuPun) {
                setNalozi(vecImam.map(enrichNalogForPrint));
                setUcitano(true);
                return;   // imamo pun templejt — bez dovlačenja, bez "Učitavam"
            }

            setLoading(true);
            try {
                // Novi izvor istine: radni_nalozi + operativni_nalozi.
                // 1) Prvo tražimo glavni nalog po broju.
                const masterResp = await supabase
                    .from("radni_nalozi")
                    .select("*")
                    .eq("broj_naloga", safeBroj)
                    .maybeSingle();

                if (masterResp.error && masterResp.error.code !== "PGRST116") throw masterResp.error;

                let ops = [];
                if (masterResp.data?.id) {
                    const { data, error } = await supabase
                        .from("operativni_nalozi")
                        .select("*")
                        .eq("glavni_nalog_id", masterResp.data.id)
                        .order("redosled", { ascending: true });
                    if (error) throw error;
                    ops = data || [];
                }

                // 2) Ako je otvoren direktno operativni broj, npr. 0000001/2026-MATERIJAL.
                if (!ops.length) {
                    const { data, error } = await supabase
                        .from("operativni_nalozi")
                        .select("*")
                        .eq("broj_naloga", safeBroj)
                        .order("redosled", { ascending: true });
                    if (error) throw error;
                    ops = data || [];
                }

                // 3) Ako je prosleđen samo osnovni broj, učitaj sve podnaloge sa tim prefiksom.
                if (!ops.length) {
                    const { data, error } = await supabase
                        .from("operativni_nalozi")
                        .select("*")
                        .ilike("broj_naloga", `${safeBroj}-%`)
                        .order("redosled", { ascending: true });
                    if (error) throw error;
                    ops = data || [];
                }

                const mapped = (ops || []).map(n => enrichNalogForPrint({
                    ...n,
                    ...(n.parametri || {}),
                    ...(n.parametri_operacije || {}),
                    master_nalog: masterResp.data || null,
                    ponBr: masterResp.data?.broj_naloga || String(n.broj_naloga || "").split("-")[0],
                    prod: n.proizvod || n.parametri?.proizvod || n.parametri?.naziv,
                    mats: n.parametri?.mats || n.parametri?.struktura || [],
                    res: n.parametri?.res || null,
                }));
                setNalozi(mapped);
            } catch (e) {
                console.error("Greška pri učitavanju naloga:", e);
            }
            setLoading(false);
            setUcitano(true);
        }
        load();
    }, [brojNaloga, refreshTick]);

    // Povuci originalni template iz `proizvodi` (dizajn na rolni, perforacija, broj traka…)
    const tplKey = useMemo(() => {
        const src = [...(nalozi || []), osnovniNalog || {}];
        for (const n of src) {
            const tid = n?.template_id || n?.product_template_id || n?.template?.template_id || n?.parametri?.template?.template_id;
            if (tid) return { by: "template_id", val: String(tid) };
        }
        for (const n of src) {
            const pid = n?.product_master_id || n?.template?.product_master_id || n?.parametri?.template?.product_master_id;
            if (pid) return { by: "product_master_id", val: String(pid) };
        }
        return null;
    }, [nalozi, osnovniNalog]);

    useEffect(() => {
        let alive = true;
        (async () => {
            if (!tplKey) { setTplRow(null); return; }
            try {
                const { data } = await supabase.from("proizvodi").select("*").eq(tplKey.by, tplKey.val).limit(1).maybeSingle();
                if (alive) setTplRow(data || null);
            } catch (e) { if (alive) setTplRow(null); }
        })();
        return () => { alive = false; };
    }, [tplKey?.by, tplKey?.val]);

    // Rezervisane rolne za ovaj nalog (magacin.dodeljeno_nalogu ~ broj glavnog naloga)
    const masterBroj = useMemo(() => {
        const raw = String(brojNaloga || (osnovniNalog && (osnovniNalog.master_broj || osnovniNalog.broj_naloga)) || "");
        return raw.replace(/-(MATERIJAL|STAMPA|KASIRANJE|PERFORACIJA_REZANJE|FORMATIRANJE|SPULNA|KESA)$/i, "").trim();
    }, [brojNaloga, osnovniNalog]);

    useEffect(() => {
        let alive = true;
        (async () => {
            if (!masterBroj) { setRezRolne([]); return; }
            try {
                const { data } = await supabase.from("magacin").select("*").ilike("dodeljeno_nalogu", "%" + masterBroj + "%").limit(60);
                if (!alive) return;
                setRezRolne((data || []).map((r) => ({
                    qr: r.br_rolne || r.qr_code || r.id,
                    rolna_id: r.id, br_rolne: r.br_rolne || r.qr_code,
                    // materijal rolne — da nalog ne ispadne bez vrste/oznake/debljine
                    // kad se koristi ovaj (magacinski) izvor umesto snapshota izbora.
                    vrsta: r.vrsta, pod_vrsta: r.pod_vrsta, oznaka: r.oznaka_materijala || r.oznaka,
                    deb: r.deb || r.debljina, debljina: r.deb || r.debljina, dobavljac: r.dobavljac,
                    lot: r.lot, lokacija: r.lokacija, palet: r.palet, sirina: r.sirina,
                    duzina: r.metraza_ost || r.metraza, metraza: r.metraza_ost || r.metraza,
                    kg: r.kg_neto, rezervisano: r.rezervisano, alocirano_m: r.rezervisano || null,
                    napomena: r.napomena, rezervisao: r.rezervisao,
                })));
            } catch (e) { if (alive) setRezRolne([]); }
        })();
        return () => { alive = false; };
    }, [masterBroj]);

    const tipProizvoda = nalozi[0]?.tip_proizvoda || nalozi[0]?.tip || osnovniNalog.tip_proizvoda || osnovniNalog.tip || "folija";

    const dostupni = useMemo(() => {
        const poNalogu = TABOVI.filter(t => nalozi.some(n => nalogType(n) === t.tip));
        if (poNalogu.length) return poNalogu;
        const dozvoljeni = productTabs(tipProizvoda);
        return TABOVI.filter(t => dozvoljeni.includes(t.tip));
    }, [nalozi, tipProizvoda]);

    useEffect(() => {
        if (dostupni.length && !dostupni.some(t => t.tip === tab)) setTab(dostupni[0].tip);
    }, [dostupni, tab]);

    // Fallback na osnovniNalog SAMO ako je to bas ta operacija. Ranije se slepo
    // uzimao bilo koji prosledjeni nalog, pa je papir dobijao naslov jedne operacije
    // i broj/QR druge (npr. "NALOG ZA MATERIJAL" sa brojem PERFORACIJA_REZANJE).
    function gradiAktivni(zaTab) {
        const nadjen = nalozi.find(n => nalogType(n) === zaTab)
            || (nalogType(osnovniNalog) === zaTab ? osnovniNalog : null);

        const aktivni = {
            ...enrichNalogForPrint(nadjen || {}),
            ponBr: skiniSufiks(brojNaloga) || osnovniNalog.ponBr,
            tip_proizvoda: tipProizvoda,
            tip_naloga: zaTab,
            naziv: TABOVI.find(t => t.tip === zaTab)?.naziv || "Radni nalog",
        };
        // Bez ovoga bi QR na papiru nosio opid pogresne operacije.
        if (!nadjen) { aktivni.id = null; aktivni.broj_naloga = ""; }

        // ODMAH dopuni folija/kesa/spulna iz parametri.template (upisano pri KREIRANJU naloga).
        // Time štampa/kaширanje/rezanje imaju SVE podatke bez čekanja na async tplRow —
        // pa se pri prelasku kroz kartice odmah vide pravi podaci, ne prazno/staro.
        if (nadjen) {
            try {
                var _pp = typeof nadjen.parametri === "string" ? JSON.parse(nadjen.parametri) : nadjen.parametri;
                var _tpl = (_pp && _pp.template) || nadjen.template || (nadjen.res && nadjen.res.template) || null;
                var _tf = _tpl && (_tpl.folija || (_tpl.data && _tpl.data.folija));
                if (_tf && (!aktivni.folija || !aktivni.folija.stampa || !aktivni.folija.stampa.masina)) {
                    var _nf = aktivni.folija || {};
                    aktivni.folija = {
                        ..._tf, ..._nf,
                        stampa: { ...(_tf.stampa || {}), ...(_nf.stampa || {}) },
                        kasiranje: { ...(_tf.kasiranje || {}), ...(_nf.kasiranje || {}) },
                        lakiranje: { ...(_tf.lakiranje || {}), ...(_nf.lakiranje || {}) },
                        perforacija: (_nf.perforacija && Object.keys(_nf.perforacija).length) ? _nf.perforacija : (_tf.perforacija || null),
                        rezanje: { ...(_tf.rezanje || {}), ...(_nf.rezanje || {}) },
                    };
                }
                var _tk = _tpl && (_tpl.kesa || (_tpl.data && _tpl.data.kesa));
                if (_tk && !aktivni.kesa) aktivni.kesa = _tk;
                var _ts = _tpl && (_tpl.spulna || (_tpl.data && _tpl.data.spulna));
                if (_ts && !aktivni.spulna) aktivni.spulna = _ts;
            } catch (e) { /* ignore */ }
        }

        // Dopuni nalog podacima iz originalnog template-a (dizajn na rolni, perforacija, broj traka),
        // ali vrednosti samog naloga imaju prednost.
        if (rezRolne && rezRolne.length && !(aktivni.rezervisane_rolne && aktivni.rezervisane_rolne.length)) {
            aktivni.rezervisane_rolne = rezRolne;
        }
        if (tplRow) {
            const tdata = tplRow.data || tplRow;
            const tf = (tdata && tdata.folija) || tplRow.folija || null;
            if (!aktivni.product_template && !aktivni.template) {
                aktivni.product_template = { ...tplRow, data: tdata };
            }
            if (tf) {
                const nf = aktivni.folija || {};
                aktivni.folija = {
                    ...tf,
                    ...nf,
                    stampa: { ...(tf.stampa || {}), ...(nf.stampa || {}), dizajn: (nf.stampa && nf.stampa.dizajn) || tf.stampa?.dizajn || null },
                    perforacija: (nf.perforacija && Object.keys(nf.perforacija).length) ? nf.perforacija : (tf.perforacija || null),
                    rezanje: { ...(tf.rezanje || {}), ...(nf.rezanje || {}) },
                    kpdf: { ...(tf.kpdf || {}), ...(nf.kpdf || {}) },
                };
            }
        }

        // Ako je OVA operacija rezanje/perforacija, a nalog ima formatiranje ISPRED —
        // prosledi ciljnu širinu formatiranja (izlaz, npr. 500) da je rezanje uzme kao ulaz,
        // umesto matične rolne. Ne dira naloge bez formatiranja.
        if (zaTab === "perforacija_rezanje" || zaTab === "rezanje") {
            try {
                const fN = (nalozi || []).find((n) => nalogType(n) === "formatiranje");
                if (fN) {
                    let fp = fN.parametri; if (typeof fp === "string") { try { fp = JSON.parse(fp); } catch (e) { fp = {}; } }
                    let plan = (fp && Array.isArray(fp.formatiranje)) ? fp.formatiranje
                        : (Array.isArray(fN.formatiranje) ? fN.formatiranje : []);
                    if (!plan.length && fN.parametri_operacije) {
                        let po = fN.parametri_operacije; if (typeof po === "string") { try { po = JSON.parse(po); } catch (e) { po = null; } }
                        if (po && Array.isArray(po.formatiranje)) plan = po.formatiranje;
                    }
                    const cilj = (plan && plan[0]) ? Number(plan[0].ciljna_sirina) : 0;
                    if (cilj > 0) aktivni._formatCiljna = cilj;
                }
            } catch (e) { /* bez prekida */ }
        }

        return aktivni;
    }

    const aktivni = gradiAktivni(tab);
    // Da li aktivna operacija ODLAZI u štampariju (pa joj treba "Poslato"/"Stiglo iz štamparije")?
    //  - štampa: UVEK eksterna
    //  - lakiranje: eksterno SAMO ako je tako čekirano u templejtu lakiranja
    // NAPOMENA: polje se čita tolerantno iz folija.lakiranje. Ako se kod tebe zove drugačije,
    // prilagodi imena ispod (npr. lak.eksterno / lak.mesto === 'stamparija' / lak.stamparija).
    function opEksterna(zaTab, akt) {
        if (zaTab === "stampa") return true;
        if (zaTab !== "lakiranje") return false;
        const lak = (akt && akt.folija && akt.folija.lakiranje) || {};
        if (lak.eksterno === true || lak.eksterna === true || lak.eksterno === "da") return true;
        if (lak.inhouse === true || lak.in_house === true || lak.inHouse === true) return false;
        const mesto = String(lak.mesto || lak.mesto_rada || lak.tip_rada || lak.lokacija || lak.gde || "").toLowerCase();
        if (/ekster|štampar|stampar/.test(mesto)) return true;
        if (/in.?house|kuc|kuć|intern/.test(mesto)) return false;
        // ako je uneta štamparija (naziv) a nije eksplicitno in-house → tretiraj kao eksterno
        if (lak.stamparija || lak.stamparija_naziv || lak.stampanja) return true;
        return false;
    }
    const aktivnaEksterna = opEksterna(tab, aktivni);
    const naslovBroj = brojNaloga || aktivni.ponBr || osnovniNalog.ponBr || "—";
    const closeFn = onBack || onClose;
    const [showQr, setShowQr] = useState(false);
    const masterIdGuess = (nalozi && nalozi[0] && (nalozi[0].glavni_nalog_id || (nalozi[0].master_nalog && nalozi[0].master_nalog.id))) || osnovniNalog.id || osnovniNalog.master_nalog_id || null;
    const masterBrojOf = (s) => String(s || "").replace(/[,()]/g, "").replace(/\s*[-–]\s*(MATERIJAL|MATERIAL|ŠTAMPA|STAMPA|KAŠIRANJE|KASIRANJE|PERFORACIJA[_ -]?REZANJE|PERFORACIJA|REZANJE|LAMINIRANJE|FORMATIRANJE)\b.*$/i, "").trim();

    async function obrisiNalog() {
        const masterBroj = masterBrojOf(naslovBroj);
        if (!confirm("Obrisati CEO nalog " + masterBroj + " (sve operacije za ovaj proizvod)? Ovo se ne može vratiti.")) return;
        // OPTIMISTIČNO: odmah skloni nalog iz liste i zatvori pregled (trenutan UX).
        // Brisanje u bazi ide u pozadini; ako baza odbije, lista se osveži (nalog se vrati).
        try { onObrisan && onObrisan(masterBroj); } catch (e) { }
        if (closeFn) closeFn();
        const reload = () => { try { window.dispatchEvent(new CustomEvent("maropack:nalozi-changed")); } catch (e) { } };
        try {
            // 1) Nađi master id (iz učitanih naloga, pa iz baze po broju, pa preko operacije)
            let masterId = masterIdGuess;
            if (!masterId) { try { const { data } = await supabase.from("radni_nalozi").select("id").eq("broj_naloga", masterBroj).maybeSingle(); if (data && data.id) masterId = data.id; } catch (e) { } }
            if (!masterId) { try { const { data } = await supabase.from("operativni_nalozi").select("glavni_nalog_id").ilike("broj_naloga", masterBroj + "-%").limit(1); if (data && data[0]) masterId = data[0].glavni_nalog_id; } catch (e) { } }

            let err = null, deleted = 0;
            const del = async (q) => { const r = await q.select("id"); if (r.error) err = r.error; else deleted += (r.data ? r.data.length : 0); };

            // 2) Obriši sve operacije (po master id, po prefiksu broja, po tačnom broju, po id-jevima)
            const ids = (nalozi || []).map(n => n.id).filter(Boolean);
            if (masterId) await del(supabase.from("operativni_nalozi").delete().eq("glavni_nalog_id", masterId));
            await del(supabase.from("operativni_nalozi").delete().ilike("broj_naloga", masterBroj + "-%"));
            await del(supabase.from("operativni_nalozi").delete().eq("broj_naloga", String(naslovBroj).trim()));
            if (ids.length) await del(supabase.from("operativni_nalozi").delete().in("id", ids));

            // 4) Obriši master
            if (masterId) await del(supabase.from("radni_nalozi").delete().eq("id", masterId));
            else await del(supabase.from("radni_nalozi").delete().eq("broj_naloga", masterBroj));

            if (err) { reload(); alert("Brisanje nije uspelo: " + (err.message || err)); return; }
            if (deleted === 0) {
                reload();   // baza nije obrisala (RLS) → vrati nalog u listu
                alert("Ništa nije obrisano. Najverovatnije baza ne dozvoljava brisanje (RLS politika). Treba dodati DELETE dozvolu u Supabase za tabele radni_nalozi i operativni_nalozi. Reci mi pa ti dam tačan SQL.");
                return;
            }
            // 5) USPEH → oslobodi rezervisane rolne SAMO ovog naloga (ne diraj druge naloge
            //    na istoj rolni), vrati rolnu na „Na stanju" ako je više niko ne drži, i
            //    obriši stavke iz ledgera (materijal_stavke). Tako ne moraš ručno da oslobađaš.
            try {
                // ČIST BROJ NALOGA. Rezervacija se čuva kao goli broj ("MP-2026-0008") i u
                // magacin.dodeljeno_nalogu ("MP-2026-0008 · NAZIV") i u materijal_stavke.nalog_ref.
                // masterBroj je nekad nosio i naziv proizvoda ("MP-2026-0008 SPANAC") → tada
                // ilike "%...SPANAC%" ne bi pogodio ništa i rolna bi tiho ostala rezervisana.
                // Zato izvučemo SAMO šifru naloga i po njoj tražimo.
                const kod = ((String(masterBroj).match(/[A-Za-zČĆŽŠĐ]*-?\d{3,4}-\d{2,6}/) || [])[0]
                    || String(masterBroj).split(/[·,(]/)[0].trim().split(/\s+/)[0]
                    || masterBroj).trim();

                // Ledger: koliko je i na kojoj rolni rezervisano za ovaj nalog.
                let stavke = [];
                try { const { data } = await supabase.from("materijal_stavke").select("rolna_id, alocirano_m").eq("nalog_ref", kod); stavke = data || []; } catch (e) { }
                if (!stavke.length) { try { const { data } = await supabase.from("materijal_stavke").select("rolna_id, alocirano_m").ilike("nalog_ref", "%" + kod + "%"); stavke = data || []; } catch (e) { } }
                const drziPoRolni = {};
                stavke.forEach(s => { if (s.rolna_id) drziPoRolni[s.rolna_id] = (drziPoRolni[s.rolna_id] || 0) + (Number(s.alocirano_m) || 0); });

                // Rolne za oslobađanje — tri nezavisna izvora (belt & suspenders):
                //   (a) magacin gde dodeljeno_nalogu sadrži šifru naloga,
                //   (b) rolne iz ledgera (materijal_stavke),
                //   (c) rolne iz izabranih rolni u samim operacijama (parametri.izabrane_rolne).
                const map = {};
                try { const { data } = await supabase.from("magacin").select("id, dodeljeno_nalogu, rezervisano").ilike("dodeljeno_nalogu", "%" + kod + "%"); (data || []).forEach(r => { map[r.id] = r; }); } catch (e) { }

                const rolnaIds = {};
                Object.keys(drziPoRolni).forEach(id => { rolnaIds[id] = 1; });
                (nalozi || []).forEach(n => {
                    let p = n && n.parametri; if (typeof p === "string") { try { p = JSON.parse(p); } catch (e) { p = null; } }
                    const arr = (p && (p.izabrane_rolne || p.rezervisane_rolne)) || [];
                    (Array.isArray(arr) ? arr : []).forEach(x => { if (x && x.rolna_id) rolnaIds[x.rolna_id] = 1; });
                });
                const nedostaju = Object.keys(rolnaIds).filter(id => !map[id]);
                if (nedostaju.length) { try { const { data } = await supabase.from("magacin").select("id, dodeljeno_nalogu, rezervisano").in("id", nedostaju); (data || []).forEach(r => { map[r.id] = r; }); } catch (e) { } }

                const rolne = Object.values(map);
                let greska = null;
                await Promise.all(rolne.map(r => {
                    // token pripada ovom nalogu ako sadrži njegovu šifru (npr. "MP-2026-0008 · SPANAC")
                    const tokens = String(r.dodeljeno_nalogu || "").split(",").map(x => x.trim()).filter(Boolean);
                    const ostali = tokens.filter(t => !t.includes(kod));   // zadrži druge naloge na rolni
                    const patch = { dodeljeno_nalogu: ostali.join(", ") || null };
                    if (!ostali.length) { patch.status = "Na stanju"; patch.rezervisano = null; }   // niko više ne drži rolnu
                    else { const skini = drziPoRolni[r.id] || 0; patch.rezervisano = (Math.max(0, (Number(r.rezervisano) || 0) - skini)) || null; }
                    return supabase.from("magacin").update(patch).eq("id", r.id).then(({ error }) => { if (error && !greska) greska = error; });
                }));
                await supabase.from("materijal_stavke").delete().eq("nalog_ref", kod);
                // Obriši i materijali_nalozi (nosi izbor rolni) — da stari izbor ne ostane
                // i ne „procuri" na novi nalog ako se isti broj ponovo iskoristi.
                try {
                    if (masterId) await supabase.from("materijali_nalozi").delete().filter("parametri->>glavni_nalog_id", "eq", String(masterId));
                    await supabase.from("materijali_nalozi").delete().filter("parametri->>broj_naloga", "eq", kod);
                } catch (e) { }

                // VERIFIKACIJA: pročitaj iste rolne i proveri da li ijedna JOŠ drži šifru naloga.
                // Ako da (a nije bilo greške), RLS je tiho odbio UPDATE (USING/WITH CHECK).
                let jos = 0;
                if (rolne.length) {
                    try {
                        const { data } = await supabase.from("magacin").select("id, dodeljeno_nalogu").in("id", rolne.map(r => r.id));
                        (data || []).forEach(r => { if (String(r.dodeljeno_nalogu || "").includes(kod)) jos += 1; });
                    } catch (e) { }
                }

                if (greska) {
                    alert("Nalog je obrisan, ali rolna NIJE oslobođena — baza je vratila grešku pri izmeni magacina (najčešće RLS). Pokreni SQL za UPDATE/DELETE dozvole na tabeli magacin, pa će oslobađanje raditi.\n\nDetalj: " + (greska.message || greska));
                } else if (rolne.length === 0) {
                    alert("Nalog „" + kod + "\" je obrisan, ali nije nađena NIJEDNA rezervisana rolna za oslobađanje.\n\nTraženo je po: dodeljeno_nalogu koje sadrži „" + kod + "\", po ledgeru (materijal_stavke) i po izabranim rolnama iz operacija — sve prazno.\n\nAko rolna i dalje stoji rezervisana, pošalji mi tačan tekst iz njene kolone „dodeljeno_nalogu\" da uskladim ključ.");
                } else if (jos > 0) {
                    alert("Nalog je obrisan i pronađeno je " + rolne.length + " rezervisanih rolni, ali baza NIJE primenila izmenu (rolna posle upisa i dalje drži šifru naloga). To je tiho odbijanje RLS UPDATE politike na tabeli magacin — treba dodati/ispraviti UPDATE policy (USING true, WITH CHECK true). Reci mi da ti dam tačan SQL.");
                }
                // potpun uspeh → bez poruke (rolna je oslobođena)
            } catch (e) { console.warn("Oslobađanje rolni pri brisanju:", e?.message || e); }

            reload();   // javi ostalim ekranima (brojači, magacin) da usklade stanje
        } catch (e) { reload(); alert("Greška pri brisanju: " + (e.message || e)); }
    }
    const [stampajSve, setStampajSve] = useState(false);
    const [pdfBusy, setPdfBusy] = useState(false);
    const printRef = useRef(null);
    function stampaj() { setStampajSve(false); if (typeof window !== "undefined") setTimeout(() => window.print(), 30); }
    function stampajSveNaloge() {
        setStampajSve(true);
        if (typeof window !== "undefined") setTimeout(() => { window.print(); setStampajSve(false); }, 120);
    }

    // Sačuvaj u PDF — svaka A4 strana naloga (.a4) ide na svoju stranu u PDF-u,
    // uklopljena da lepo stane na A4 (bez sečenja i bez razvlačenja).
    async function sacuvajPDF(sve) {
        try {
            setPdfBusy(true);
            setStampajSve(!!sve);
            // sačekaj da se DOM prerenda (posebno kod "svi nalozi")
            await new Promise(r => setTimeout(r, sve ? 450 : 200));
            const root = printRef.current;
            if (!root) { alert("Nema sadržaja za PDF."); setPdfBusy(false); if (sve) setStampajSve(false); return; }
            // Svaki nalog je jedan (ili više) .a4 element(a) — hvatamo svaki posebno
            const strane = Array.from(root.querySelectorAll(".a4"));
            const nodes = strane.length ? strane : [root];
            const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4", compress: true });
            const pageW = pdf.internal.pageSize.getWidth();   // 210
            const pageH = pdf.internal.pageSize.getHeight();  // 297
            const margin = 6;                                  // mm
            const maxW = pageW - margin * 2;
            const maxH = pageH - margin * 2;
            for (let i = 0; i < nodes.length; i++) {
                const node = nodes[i];
                // VAŽNO: .a4 ima overflow:hidden i min-height — ako je sadržaj viši, html2canvas
                // bi uhvatio samo vidljivi deo i "isekao pola naloga". Zato privremeno otključamo
                // prelom i hvatamo PUNU visinu elementa (scrollHeight), pa svaka operacija ide
                // CELA na svoju A4 stranu.
                const prevOverflow = node.style.overflow;
                const prevHeight = node.style.height;
                node.style.overflow = "visible";
                node.style.height = "auto";
                const fullW = Math.max(node.scrollWidth, node.offsetWidth, 794);
                const fullH = Math.max(node.scrollHeight, node.offsetHeight);
                const canvas = await html2canvas(node, {
                    scale: 2, useCORS: true, backgroundColor: "#ffffff",
                    width: fullW, height: fullH, windowWidth: fullW, windowHeight: fullH,
                    scrollX: 0, scrollY: 0, logging: false, imageTimeout: 0,
                });
                node.style.overflow = prevOverflow;
                node.style.height = prevHeight;
                const imgData = canvas.toDataURL("image/png");
                // Svaki nalog = TAČNO JEDNA A4 strana. Popuni punu širinu; ako je sadržaj viši
                // od strane, uklopi ga na jednu stranu (po visini) — ostaje cela operacija na 1 strani.
                const ratio = canvas.width / canvas.height;
                let w = maxW, h = w / ratio;
                if (h > maxH) { h = maxH; w = h * ratio; }   // viši od A4 → stani na jednu stranu
                const x = (pageW - w) / 2;
                const y = (pageH - h) / 2;
                if (i > 0) pdf.addPage();
                pdf.addImage(imgData, "PNG", x, y, w, h, undefined, "FAST");
            }
            // Ime fajla: BROJ_svi_nalozi_NAZIV-PROIZVODA_DATUM.pdf
            const san = (v) => String(v || "").trim().replace(/[^\wČĆŽŠĐčćžšđ\- ]+/g, "").replace(/\s+/g, "-");
            const baza = san(naslovBroj) || "nalog";
            const proizvod = san(
                nalozi[0]?.proizvod || nalozi[0]?.naziv_proizvoda || nalozi[0]?.naziv ||
                nalozi[0]?.parametri?.proizvod || nalozi[0]?.parametri?.naziv ||
                osnovniNalog.proizvod || osnovniNalog.naziv || aktivni?.prod || ""
            );
            let datum = "";
            try {
                const d = new Date(nalozi[0]?.created_at || osnovniNalog.created_at || nalozi[0]?.datum || osnovniNalog.datum || Date.now());
                if (!isNaN(d)) datum = d.toISOString().slice(0, 10); // YYYY-MM-DD
            } catch { }
            const ime = [baza + (sve ? "_svi_nalozi" : "_" + san(tab || "")), proizvod, datum].filter(Boolean).join("_");
            pdf.save(ime + ".pdf");
        } catch (e) {
            console.error("PDF greška:", e);
            alert("Greška pri pravljenju PDF-a: " + (e?.message || e));
        } finally {
            setPdfBusy(false);
            if (sve) setStampajSve(false);
        }
    }

    // ── ZAMENA OŠTEĆENE ROLNE: materijal-operacija nosi izabrane_rolne (alocirano/sloj/idealna širina) ──
    const matOp = useMemo(() => {
        return (nalozi || []).find((n) => String(n.tip_naloga || n.tip || "").toLowerCase() === "materijal") || null;
    }, [nalozi]);
    const matIzbor = useMemo(() => {
        const arr = matOp && (matOp.izabrane_rolne || matOp.rezervisane_rolne);
        return (Array.isArray(arr) ? arr : []).filter((x) => x && x.rolna_id != null && _znum(x.alocirano_m) > 0);
    }, [matOp]);

    // Slobodni metri rolne + raspodela po izabranim rolnama (svaka cela, poslednja koliko nedostaje).
    const _zslob = (r) => Math.max(0, _znum(r.metraza_ost ?? r.metraza) - _znum(r.rezervisano));
    function zamRaspodela(ids) {
        const potrebno = Math.round(_znum(zamStara && zamStara.alocirano_m));
        let preostalo = potrebno; const allocById = {};
        (ids || []).forEach((id) => {
            const r = zamKand.find((x) => String(x.id) === String(id)); if (!r) return;
            const a = Math.min(Math.max(0, Math.round(_zslob(r))), Math.max(0, preostalo));
            allocById[id] = a; preostalo -= a;
        });
        return { potrebno, pokriveno: potrebno - Math.max(0, preostalo), manjak: Math.max(0, preostalo), allocById };
    }
    function zamToggle(id) {
        setZamSelIds((prev) => prev.some((x) => String(x) === String(id))
            ? prev.filter((x) => String(x) !== String(id))
            : [...prev, id]);   // dodaje na kraj → redosled = prioritet punjenja
    }
    async function otvoriZamenu(stavka) {
        setZamStara(stavka); setZamSelIds([]); setZamKand([]); setZamOpen(true); setZamLoad(true); setZamBlokiraj(true); setZamDijag(""); setZamQ("");
        try {
            // PAGINACIJA: učitaj CEO magacin (ne samo prvih 3000) — inače novije rolne na stanju
            // ispadaju iz zamene iako postoje. Dovlači po 1000 dok ima.
            let data = [];
            {
                const PAGE = 1000;
                for (let od = 0; od < 200000; od += PAGE) {
                    const { data: d, error } = await supabase.from("magacin").select("*").neq("status", "obrisano").range(od, od + PAGE - 1);
                    if (error) break;
                    if (!d || !d.length) break;
                    data = data.concat(d);
                    if (d.length < PAGE) break;
                }
            }
            const kand = nadjiZamenske(data || [], stavka, { ideal: _znum(stavka.format_ciljna) || 0, trebaM: _znum(stavka.alocirano_m) });
            setZamKand(kand);
            // Predlog: automatski izaberi rolne redom dok se metraža ne pokrije.
            let pre = Math.round(_znum(stavka.alocirano_m)); const pred = [];
            for (const r of kand) { if (pre <= 0) break; const a = Math.min(Math.max(0, Math.round(_zslob(r))), pre); if (a <= 0) continue; pred.push(r.id); pre -= a; }
            setZamSelIds(pred);
            setZamDijag(kand.length ? "" : (zamenaDijag(data || [], stavka, { ideal: _znum(stavka.format_ciljna) || 0 }).tekst));
        } catch (e) { alert("Ne mogu da učitam zamenske rolne: " + (e?.message || e)); }
        setZamLoad(false);
    }

    // RUČNA PRETRAGA PO BROJU — traži u CELOM magacinu (direktno u bazi, ne samo učitane rolne),
    // pa dodaje nađenu rolnu kao zamensku (čak i ako je auto-filter nije našao).
    async function zamDodajPoBroju() {
        const q = String(zamQ || "").trim().replace(/[(),%]/g, "");
        if (!q) return;
        setZamQBusy(true);
        let r = null;
        try {
            // 1) tačan pogodak po broju / QR
            const { data: d1 } = await supabase.from("magacin").select("*").or(`br_rolne.eq.${q},qr_code.eq.${q},lot.eq.${q}`).neq("status", "obrisano").limit(3);
            r = (d1 || [])[0] || null;
            // 2) delimično poklapanje (ako nema tačnog)
            if (!r) {
                const { data: d2 } = await supabase.from("magacin").select("*").or(`br_rolne.ilike.%${q}%,qr_code.ilike.%${q}%`).neq("status", "obrisano").limit(8);
                const arr = d2 || [];
                if (arr.length > 1) { setZamQBusy(false); alert("Više rolni odgovara „" + q + "“ (" + arr.length + "). Unesi tačniji / ceo broj rolne."); return; }
                r = arr[0] || null;
            }
        } catch (e) { setZamQBusy(false); alert("Greška u pretrazi: " + (e?.message || e)); return; }
        setZamQBusy(false);
        if (!r) { alert("Rolna „" + q + "“ nije pronađena u magacinu."); return; }
        if (String(r.id) === String(zamStara && zamStara.rolna_id)) { alert("To je ista (stara) rolna koju menjaš."); return; }
        setZamKand((prev) => prev.some((x) => String(x.id) === String(r.id)) ? prev : [{ ...r, _rucno: true }, ...prev]);
        setZamSelIds((prev) => prev.some((x) => String(x) === String(r.id)) ? prev : [...prev, r.id]);
        setZamQ("");
    }
    async function potvrdiZamenu() {
        if (!zamStara || !zamSelIds.length) return;
        const nove = zamSelIds.map((id) => zamKand.find((x) => String(x.id) === String(id))).filter(Boolean);
        if (!nove.length) return;
        setZamBusy(true);
        try {
            await zameniRolnu({
                nalogRef: masterBroj,
                opId: (matOp && matOp.id) || null,
                materijaliNalogId: (matOp && matOp.materijali_nalog_id) || null,
                proizvodNaziv: osnovniNalog.proizvod || osnovniNalog.naziv || (matOp && matOp.naziv) || "",
                ideal: _znum(zamStara.format_ciljna) || _znum(zamStara.sirina) || 0,
                staraStavka: zamStara,
                nove,
                blokiraj: zamBlokiraj,
            });
            setZamOpen(false); setZamStara(null); setZamKand([]); setZamSelIds([]);
            setRefreshTick((t) => t + 1);
        } catch (e) { alert("Greška pri zameni: " + (e?.message || e)); }
        setZamBusy(false);
    }

    return (
        <div style={{ padding: 18 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
                <div>
                    <h2 style={{ margin: 0, fontSize: 22, fontWeight: 950 }}>📋 Pregled radnih naloga</h2>
                    <div style={{ fontSize: 12, color: "#64748b", marginTop: 4 }}>
                        Broj: <b>{naslovBroj}</b> · Tip proizvoda: <b>{String(tipProizvoda).toUpperCase()}</b> · {nalozi.length} naloga
                    </div>
                </div>
                <div className="no-print" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    {(() => {
                        // Delimičan nalog („čeka materijal") — dugme za dopunu (auto-dodela preostalih slojeva).
                        const delim = (nalozi || []).some(n => String(n.status || "").toLowerCase() === "ceka_materijal");
                        if (!delim || typeof onDopuniMaterijal !== "function") return null;
                        const mId = (nalozi.find(n => n.glavni_nalog_id) || {}).glavni_nalog_id || masterKljuc;
                        const br = skiniSufiks(naslovBroj || brojNaloga || "");
                        if (!mId) return null;
                        return <button onClick={() => onDopuniMaterijal({ id: mId, broj: br })} style={{ padding: "9px 14px", borderRadius: 10, border: "1px solid #d97706", background: "#d97706", color: "#fff", fontWeight: 900, cursor: "pointer" }}>⏳ Dopuni materijal</button>;
                    })()}
                    <button onClick={stampaj} style={{ padding: "9px 14px", borderRadius: 10, border: "1px solid #0f766e", background: "#0f766e", color: "#fff", fontWeight: 900, cursor: "pointer" }}>🖨️ Štampaj ovaj</button>
                    <button onClick={stampajSveNaloge} style={{ padding: "9px 14px", borderRadius: 10, border: "1px solid #1d4ed8", background: "#1d4ed8", color: "#fff", fontWeight: 900, cursor: "pointer" }}>🖨️ Štampaj sve ({dostupni.length})</button>
                    <button disabled={pdfBusy} onClick={() => sacuvajPDF(false)} style={{ padding: "9px 14px", borderRadius: 10, border: "1px solid #b91c1c", background: pdfBusy ? "#fca5a5" : "#b91c1c", color: "#fff", fontWeight: 900, cursor: pdfBusy ? "wait" : "pointer" }}>📄 PDF ovaj</button>
                    <button disabled={pdfBusy} onClick={() => sacuvajPDF(true)} style={{ padding: "9px 14px", borderRadius: 10, border: "1px solid #7c3aed", background: pdfBusy ? "#c4b5fd" : "#7c3aed", color: "#fff", fontWeight: 900, cursor: pdfBusy ? "wait" : "pointer" }}>{pdfBusy ? "⏳ Pravim PDF…" : `📄 PDF sve (${dostupni.length})`}</button>
                    <button onClick={obrisiNalog} style={{ padding: "9px 14px", borderRadius: 10, border: "1px solid #dc2626", background: "#fff", color: "#dc2626", fontWeight: 900, cursor: "pointer" }}>🗑️ Obriši</button>
                    {closeFn && (
                        <button onClick={closeFn} style={{ padding: "9px 14px", borderRadius: 10, border: "1px solid #2563eb", background: "#fff", color: "#1d4ed8", fontWeight: 900, cursor: "pointer" }}>← Nazad</button>
                    )}
                </div>
            </div>

            {loading && <div style={{ marginBottom: 12, color: "#64748b", fontWeight: 700 }}>Učitavam naloge...</div>}

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 14 }}>
                {dostupni.map(t => (
                    <button
                        key={t.tip}
                        onClick={() => setTab(t.tip)}
                        style={{
                            padding: "9px 13px",
                            borderRadius: 999,
                            border: tab === t.tip ? "2px solid " + t.boja : "1px solid #e2e8f0",
                            background: tab === t.tip ? t.boja : "#fff",
                            color: tab === t.tip ? "#fff" : "#334155",
                            fontWeight: 900,
                            cursor: "pointer",
                            boxShadow: tab === t.tip ? "0 8px 18px rgba(15,23,42,0.12)" : "none"
                        }}
                    >
                        {t.ik} {t.naziv}
                    </button>
                ))}
            </div>

            {/* ── REZERVISANE ROLNE — zameni oštećenu ── */}
            {matIzbor.length > 0 && (
                <div className="no-print" style={{ margin: "0 0 14px", padding: "12px 14px", background: "#fff", border: "1px solid #e2e8f0", borderRadius: 12 }}>
                    <div style={{ fontSize: 12, fontWeight: 900, color: "#334155", textTransform: "uppercase", letterSpacing: .5, marginBottom: 8 }}>🎞️ Rezervisane rolne — zameni oštećenu</div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                        {matIzbor.map((s, i) => (
                            <div key={(s.rolna_id || "") + "-" + (s.sloj || i)} style={{ display: "flex", alignItems: "center", gap: 10, border: "1px solid #e2e8f0", borderRadius: 10, padding: "9px 11px", background: "#f8fafc" }}>
                                <div style={{ flex: 1, minWidth: 0 }}>
                                    <div style={{ fontWeight: 900, fontSize: 13.5 }}>{s.br_rolne || "—"} <span style={{ fontSize: 11, fontWeight: 700, color: "#64748b" }}>· sloj {s.sloj || 1}</span></div>
                                    <div style={{ fontSize: 11.5, color: "#64748b", marginTop: 1 }}>{(s.snap_vrsta || s.materijal || "")}{s.snap_oznaka ? " · " + s.snap_oznaka : ""}{s.snap_debljina ? " · " + s.snap_debljina + "µ" : ""} · š {s.sirina || "—"} mm · planirano <b style={{ color: "#0f766e" }}>{_zfmt(s.alocirano_m)} m</b></div>
                                </div>
                                <button onClick={() => otvoriZamenu(s)} style={{ background: "#fff", border: "1.5px solid #fca5a5", color: "#b91c1c", borderRadius: 9, padding: "7px 12px", fontSize: 12.5, fontWeight: 800, cursor: "pointer", whiteSpace: "nowrap" }}>🔁 Zameni</button>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* ── MODAL: ZAMENA OŠTEĆENE ROLNE ── */}
            {zamOpen && (
                <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
                    onClick={() => { if (!zamBusy) setZamOpen(false); }}>
                    <div onClick={(e) => e.stopPropagation()} style={{ background: "#fff", borderRadius: 16, width: "100%", maxWidth: 580, maxHeight: "88vh", overflowY: "auto", padding: 18 }}>
                        <div style={{ fontWeight: 950, fontSize: 18, color: "#b91c1c" }}>🔁 Zameni oštećenu rolnu</div>
                        <div style={{ fontSize: 13, color: "#475569", marginTop: 4, marginBottom: 12 }}>
                            Stara: <b>{(zamStara && zamStara.br_rolne) || "—"}</b> · {(zamStara && (zamStara.snap_vrsta || zamStara.materijal)) || ""}{zamStara && zamStara.snap_debljina ? " · " + zamStara.snap_debljina + "µ" : ""} · š {(zamStara && zamStara.sirina) || "—"} mm · planirano <b style={{ color: "#0f766e" }}>{_zfmt(zamStara && zamStara.alocirano_m)} m</b>
                            <div style={{ color: "#94a3b8", marginTop: 2 }}>Nova rolna preuzima iste metre. Za staru rolnu izaberi gde ide:</div>
                        </div>
                        {/* IZBOR: gde ide STARA rolna (blokirana vs nazad na stanje) */}
                        <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
                            <button onClick={() => setZamBlokiraj(true)} style={{ flex: 1, padding: "9px 10px", borderRadius: 10, border: "2px solid " + (zamBlokiraj ? "#dc2626" : "#e2e8f0"), background: zamBlokiraj ? "#fef2f2" : "#fff", color: zamBlokiraj ? "#b91c1c" : "#64748b", fontWeight: 900, fontSize: 12.5, cursor: "pointer" }}>{zamBlokiraj ? "● " : "○ "}🚫 Blokiraj (oštećena)</button>
                            <button onClick={() => setZamBlokiraj(false)} style={{ flex: 1, padding: "9px 10px", borderRadius: 10, border: "2px solid " + (!zamBlokiraj ? "#16a34a" : "#e2e8f0"), background: !zamBlokiraj ? "#f0fdf4" : "#fff", color: !zamBlokiraj ? "#15803d" : "#64748b", fontWeight: 900, fontSize: 12.5, cursor: "pointer" }}>{!zamBlokiraj ? "● " : "○ "}✓ Vrati na stanje</button>
                        </div>
                        {/* RUČNA PRETRAGA PO BROJU — traži u CELOM magacinu i dodaj kao zamensku */}
                        <div style={{ marginBottom: 12 }}>
                            <div style={{ fontSize: 11, fontWeight: 900, color: "#64748b", textTransform: "uppercase", letterSpacing: .5, marginBottom: 5 }}>Ručno dodaj rolnu po broju (ceo magacin)</div>
                            <div style={{ display: "flex", gap: 7 }}>
                                <input value={zamQ} onChange={(e) => setZamQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") zamDodajPoBroju(); }}
                                    placeholder="🔎 Broj rolne / QR / LOT (ROLNA-2026-…)" style={{ flex: 1, border: "1.5px solid #cbd5e1", borderRadius: 10, padding: "9px 12px", fontSize: 13, fontWeight: 700 }} />
                                <button onClick={zamDodajPoBroju} disabled={zamQBusy || !zamQ.trim()} style={{ border: "none", borderRadius: 10, padding: "9px 16px", background: (zamQBusy || !zamQ.trim()) ? "#cbd5e1" : "#0f172a", color: "#fff", fontWeight: 900, fontSize: 13, cursor: "pointer", whiteSpace: "nowrap" }}>{zamQBusy ? "Tražim…" : "+ Dodaj"}</button>
                            </div>
                        </div>
                        {zamLoad ? (
                            <div style={{ textAlign: "center", padding: 24, color: "#64748b", fontWeight: 800 }}>⏳ Tražim zamenske rolne…</div>
                        ) : zamKand.length === 0 ? (
                            <div style={{ background: "#fef2f2", border: "1px solid #fecaca", color: "#b91c1c", borderRadius: 10, padding: "12px 14px", fontWeight: 800, fontSize: 13 }}>
                                Nema odgovarajuće zamenske rolne na stanju. Ništa nije promenjeno.
                                {zamDijag ? <div style={{ fontWeight: 700, fontSize: 11.5, color: "#7f1d1d", marginTop: 6 }}>{zamDijag}</div> : null}
                            </div>
                        ) : (() => {
                            const rasp = zamRaspodela(zamSelIds);
                            const pokrio = rasp.pokriveno >= rasp.potrebno - 1;
                            return (
                            <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                                <div style={{ fontSize: 11, fontWeight: 900, color: "#64748b", textTransform: "uppercase", letterSpacing: .5 }}>Izaberi jednu ili više rolni (pune se redom dok se metraža ne pokrije) · {zamKand.length} {zamKand.length === 1 ? "rolna" : "rolni"} na stanju odgovara</div>
                                <div style={{ borderRadius: 10, padding: "9px 12px", background: pokrio ? "#f0fdf4" : "#fff7ed", border: "1px solid " + (pokrio ? "#86efac" : "#fed7aa"), fontSize: 12.5, fontWeight: 900, color: pokrio ? "#15803d" : "#b45309" }}>
                                    {pokrio ? "✓ " : "⚠ "}Pokriveno <b>{_zfmt(rasp.pokriveno)} m</b> / potrebno <b>{_zfmt(rasp.potrebno)} m</b>{rasp.manjak > 0 ? <span> · nedostaje {_zfmt(rasp.manjak)} m — izaberi još rolni</span> : null}
                                </div>
                                {zamKand.map((r, i) => {
                                    const sel = zamSelIds.some((x) => String(x) === String(r.id));
                                    const slob = Math.max(0, _znum(r.metraza_ost ?? r.metraza) - _znum(r.rezervisano));
                                    const alloc = rasp.allocById[r.id] || 0;
                                    return (
                                        <div key={r.id} onClick={() => zamToggle(r.id)}
                                            style={{ border: "2px solid " + (sel ? "#16a34a" : "#e2e8f0"), background: sel ? "#f0fdf4" : "#fff", borderRadius: 11, padding: "10px 12px", cursor: "pointer" }}>
                                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                                                <div style={{ fontWeight: 900, fontSize: 13.5 }}>{sel ? "☑ " : "☐ "}{r.br_rolne || r.qr_code || "—"}{sel && alloc > 0 ? <span style={{ marginLeft: 7, fontSize: 10.5, fontWeight: 900, color: "#0f766e", background: "#ccfbf1", borderRadius: 999, padding: "2px 8px" }}>uzima {_zfmt(alloc)} m</span> : null}{i === 0 && !sel ? <span style={{ marginLeft: 7, fontSize: 10, fontWeight: 900, color: "#15803d", background: "#dcfce7", borderRadius: 999, padding: "2px 8px" }}>predlog</span> : null}{r._priblizno ? <span style={{ marginLeft: 7, fontSize: 10, fontWeight: 900, color: "#92400e", background: "#fef3c7", borderRadius: 999, padding: "2px 8px" }}>≈ približno{r._pribliznoRazlog ? " (" + r._pribliznoRazlog + ")" : ""}</span> : null}{r._rucno ? <span style={{ marginLeft: 7, fontSize: 10, fontWeight: 900, color: "#1d4ed8", background: "#dbeafe", borderRadius: 999, padding: "2px 8px" }}>✍ ručno</span> : null}</div>
                                                <div style={{ fontSize: 12, fontWeight: 900, color: "#0f766e" }}>slobodno {_zfmt(slob)} m</div>
                                            </div>
                                            <div style={{ fontSize: 11.5, color: "#64748b", marginTop: 2 }}>{(r.vrsta || "")}{r.oznaka_materijala ? " · " + r.oznaka_materijala : ""}{r.deb ? " · " + r.deb + "µ" : ""} · š {r.sirina || "—"} mm · 📍 {r.lokacija || r.palet || "—"}{r.lot ? " · LOT " + r.lot : ""}</div>
                                            {r.napomena ? <div style={{ fontSize: 11.5, color: "#b45309", background: "#fffbeb", border: "1px solid #fde68a", borderRadius: 7, padding: "4px 7px", marginTop: 4, fontWeight: 700, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>📝 {r.napomena}</div> : null}
                                        </div>
                                    );
                                })}
                                <div style={{ display: "flex", gap: 8, marginTop: 14, justifyContent: "flex-end" }}>
                                    <button disabled={zamBusy} onClick={() => setZamOpen(false)} style={{ padding: "10px 16px", borderRadius: 10, border: "1.5px solid #cbd5e1", background: "#fff", color: "#475569", fontWeight: 900, cursor: "pointer" }}>Otkaži</button>
                                    <button disabled={zamBusy || !zamSelIds.length || !pokrio} onClick={potvrdiZamenu} style={{ padding: "10px 16px", borderRadius: 10, border: "none", background: (zamBusy || !zamSelIds.length || !pokrio) ? "#cbd5e1" : "#16a34a", color: "#fff", fontWeight: 900, cursor: "pointer" }}>{zamBusy ? "Menjam…" : (zamSelIds.length > 1 ? "✓ Zameni (" + zamSelIds.length + " rolne)" : "✓ Zameni rolnu")}</button>
                                </div>
                            </div>
                            );
                        })()}
                        {(zamLoad || zamKand.length === 0) && (
                            <div style={{ display: "flex", gap: 8, marginTop: 14, justifyContent: "flex-end" }}>
                                <button disabled={zamBusy} onClick={() => setZamOpen(false)} style={{ padding: "10px 16px", borderRadius: 10, border: "1.5px solid #cbd5e1", background: "#fff", color: "#475569", fontWeight: 900, cursor: "pointer" }}>Zatvori</button>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {aktivni && aktivni.id && (
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", margin: "0 0 14px", padding: "10px 13px", background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 11 }}>
                    <span style={{ fontSize: 12, fontWeight: 800, color: "#475569" }}>Ručno postavi status:</span>
                    {[
                        { k: "ceka", l: "Čeka", boja: "#f59e0b" },
                        // "Poslato u štampariju" i "Stiglo iz štamparije" se prikazuju samo za
                        // EKSTERNE operacije: štampa (uvek) i lakiranje kad je čekirano eksterno.
                        // "Stiglo iz štamparije" je KRAJNJI korak (roba se vratila), pa stoji na kraju.
                        ...(aktivnaEksterna ? [{ k: "poslato_stampariji", l: "Poslato u štampariju", boja: "#7c3aed" }] : []),
                        { k: "radi", l: "U toku", boja: "#3b82f6" },
                        { k: "spremljeno", l: "Spremno", boja: "#10b981" },
                        { k: "zavrseno", l: "Završeno", boja: "#16a34a" },
                        ...(aktivnaEksterna ? [{ k: "stiglo_iz_stamparije", l: "Stiglo iz štamparije", boja: "#0891b2" }] : []),
                    ].map((st) => (
                        <button key={st.k} disabled={statusBusy} onClick={() => postaviStatus(st.k)}
                            style={{
                                border: "1px solid " + st.boja, borderRadius: 8, padding: "6px 12px", fontWeight: 800, fontSize: 12, cursor: "pointer",
                                background: String(aktivni.status).toLowerCase().indexOf(st.k) === 0 ? st.boja : "#fff",
                                color: String(aktivni.status).toLowerCase().indexOf(st.k) === 0 ? "#fff" : st.boja,
                            }}>
                            {st.l}
                        </button>
                    ))}
                    {statusBusy && <span style={{ fontSize: 12, color: "#64748b" }}>Menjam…</span>}
                </div>
            )}

            {finish && (
                <div onClick={() => setFinish(null)} style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 9999 }}>
                    <div onClick={(e) => e.stopPropagation()} style={{ background: "#fff", borderRadius: 14, padding: 22, width: 340, maxWidth: "92vw", boxShadow: "0 20px 50px rgba(0,0,0,.25)" }}>
                        <div style={{ fontSize: 16, fontWeight: 800, marginBottom: 4 }}>Završetak operacije</div>
                        <div style={{ fontSize: 12.5, color: "#64748b", marginBottom: 14 }}>Opciono — popuni da faza ima nosioca i količinu na dashboardu. Možeš i preskočiti.</div>
                        <label style={{ display: "block", fontSize: 11, fontWeight: 700, color: "#475569", margin: "0 0 4px" }}>Ko je završio?</label>
                        <input autoFocus value={finish.radnik} onChange={e => setFinish({ ...finish, radnik: e.target.value })} placeholder="Ime i prezime (opciono)" style={{ width: "100%", boxSizing: "border-box", padding: 10, border: "1px solid #cbd5e1", borderRadius: 8, marginBottom: 12, fontSize: 14 }} />
                        <div style={{ fontSize: 11.5, fontWeight: 800, color: "#334155", margin: "2px 0 5px" }}>Urađeno <span style={{ fontWeight: 600, color: "#64748b" }}>— upiši u kom ILI u metrima</span></div>
                        <div style={{ display: "flex", gap: 10, marginBottom: 12 }}>
                            <div style={{ flex: 1 }}>
                                <label style={{ display: "block", fontSize: 10.5, fontWeight: 700, color: "#64748b", margin: "0 0 4px" }}>kom</label>
                                <input type="number" value={finish.uradjenoKom} onChange={e => setFinish({ ...finish, uradjenoKom: e.target.value })} placeholder="0" style={{ width: "100%", boxSizing: "border-box", padding: 10, border: "1px solid #cbd5e1", borderRadius: 8, fontSize: 14 }} />
                            </div>
                            <div style={{ flex: 1 }}>
                                <label style={{ display: "block", fontSize: 10.5, fontWeight: 700, color: "#64748b", margin: "0 0 4px" }}>metri (m)</label>
                                <input type="number" value={finish.uradjenoM} onChange={e => setFinish({ ...finish, uradjenoM: e.target.value })} placeholder="0" style={{ width: "100%", boxSizing: "border-box", padding: 10, border: "1px solid #cbd5e1", borderRadius: 8, fontSize: 14 }} />
                            </div>
                        </div>
                        <div style={{ fontSize: 11.5, fontWeight: 800, color: "#334155", margin: "2px 0 5px" }}>Škart <span style={{ fontWeight: 600, color: "#64748b" }}>— upiši u kg ILI u metrima</span></div>
                        <div style={{ display: "flex", gap: 10 }}>
                            <div style={{ flex: 1 }}>
                                <label style={{ display: "block", fontSize: 10.5, fontWeight: 700, color: "#64748b", margin: "0 0 4px" }}>škart (kg)</label>
                                <input type="number" value={finish.skartKg} onChange={e => setFinish({ ...finish, skartKg: e.target.value })} placeholder="0" style={{ width: "100%", boxSizing: "border-box", padding: 10, border: "1px solid #cbd5e1", borderRadius: 8, fontSize: 14 }} />
                            </div>
                            <div style={{ flex: 1 }}>
                                <label style={{ display: "block", fontSize: 10.5, fontWeight: 700, color: "#64748b", margin: "0 0 4px" }}>škart (m)</label>
                                <input type="number" value={finish.skartM} onChange={e => setFinish({ ...finish, skartM: e.target.value })} placeholder="0" style={{ width: "100%", boxSizing: "border-box", padding: 10, border: "1px solid #cbd5e1", borderRadius: 8, fontSize: 14 }} />
                            </div>
                        </div>
                        <div style={{ display: "flex", gap: 10, marginTop: 18 }}>
                            <button disabled={statusBusy} onClick={potvrdiZavrsetak} style={{ flex: 1, border: "none", borderRadius: 8, padding: "11px 12px", background: "#16a34a", color: "#fff", fontWeight: 800, fontSize: 14, cursor: "pointer" }}>Završi operaciju</button>
                            <button disabled={statusBusy} onClick={() => setFinish(null)} style={{ border: "1px solid #cbd5e1", borderRadius: 8, padding: "11px 14px", background: "#fff", color: "#334155", fontWeight: 800, fontSize: 14, cursor: "pointer" }}>Otkaži</button>
                        </div>
                    </div>
                </div>
            )}

            {trajNaloga && (
                <div style={{ margin: "0 0 12px" }}>
                    <button onClick={() => setPrikaziTraj((v) => !v)} style={{ width: "100%", boxSizing: "border-box", border: "1px solid #cbd5e1", borderRadius: 10, padding: "11px 14px", background: prikaziTraj ? "#eff6ff" : "#fff", color: "#0f172a", fontWeight: 800, fontSize: 14, cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                        <span>⏱️ Evidencija trajanja naloga</span>
                        <span style={{ color: "#1d4ed8", fontWeight: 900 }}>{prikaziTraj ? "▾ sakrij" : "▸ prikaži"}</span>
                    </button>
                    {prikaziTraj && <div style={{ marginTop: 10 }}><EvidencijaTrajanjaCard t={trajNaloga} /></div>}
                </div>
            )}

            <div ref={printRef}>
                {(loading || !ucitano) && (nalozi || []).length === 0
                    ? <div style={{ padding: 40, textAlign: "center", color: "#64748b", fontWeight: 700 }}>⏳ Učitavam nalog…</div>
                    : ucitano && (nalozi || []).length === 0
                        ? <div style={{ padding: 40, textAlign: "center", color: "#94a3b8", fontWeight: 700 }}>Nema podataka za ovaj nalog.</div>
                        : stampajSve
                            ? dostupni.map(t => <NalogLayoutPRO key={"print::" + t.tip} nalog={gradiAktivni(t.tip)} activeTab={t.tip} />)
                            : <NalogLayoutPRO key={skiniSufiks(brojNaloga) + "::" + tab} nalog={aktivni} activeTab={tab} />}
            </div>
        </div>
    );
}


// V46_MATERIAL_MASTER_EVERYWHERE: ovaj fajl je pripremljen za MaterialSelectorPRO / MaterialText.


// V47_NALOG_FULL_MATERIAL_NAME: nalozi treba da prikazuju pun naziv materijala: VRSTA + OZNAKA + DEBLJINA, npr. BOPP FXCB 20µ.
