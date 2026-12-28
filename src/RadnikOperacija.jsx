// [build v52] mašina po operaciji iz spiska mašina; MATERIJAL bez mašine
import React, { useEffect, useMemo, useState } from "react";
import { supabase } from "./supabase";
// v2: tvrdi blok redosleda operacija — rezanje ne sme da krene pre štampe istog naloga.
// Ista logika kao planer / Live MES / AI agent (zajednički modul).
import { canonRef, opKljuc, mapaOperacija, nadjiBlokadu, OP_LABELE } from "./utils/nalogMetrika.js";
import { loadProductionPlan, loadMachines } from "./services/erpMesCore.js";

// =====================================================================
// RadnikOperacija — telefonska radnička strana za JEDNU operaciju.
// Otvara se skeniranjem QR-a operacije:  ...?opid=<id operacije>
// Tok: START -> U TOKU (tajmer) -> [PAUZA/ZASTOJ -> razlog] -> ZAVRŠETAK
// Status se čuva u operativni_nalozi (status/start_ts/...), zastoji u nalog_zastoji.
// =====================================================================

// Radnik upisuje SVOJE ime i prezime (nema logina na masini).
// Ime se pamti u telefonu, pa se ne kuca iznova za svaku operaciju.
const LS_RADNIK = "maropack_radnik_ime";
function ucitajRadnika() {
    try { return localStorage.getItem(LS_RADNIK) || ""; } catch { return ""; }
}
function zapamtiRadnika(v) {
    try { localStorage.setItem(LS_RADNIK, String(v || "").trim()); } catch { }
}
// Rezerva ako spisak mašina ne može da se učita (mreža) — grupisano po operaciji.
const MASINE_FALLBACK = {
    stampa: ["Milinković", "Topolastika", "Maropack Karint"],
    kasiranje: ["Kaširanje"],
    rezanje: ["Rezanje"],
    lakiranje: ["Lakiranje"],
    kesa: ["Kese"],
    spulna: ["Špulne"],
    formatiranje: ["Formatiranje"],
    operacija: [],
};
// Koje TIPOVE/grupe mašina nudi koja operacija (poklapa se sa Gantom / Mašine).
const TIP_MASINE_ZA_OP = {
    stampa: ["stampa", "štamp", "stamp", "štamparija", "stamparija"],
    kasiranje: ["kasiranje", "kaš", "kas", "laminac", "laminator"],
    rezanje: ["rezanje", "rezač", "rezac", "slitter", "perforac"],
    lakiranje: ["lakiranje", "lak"],
    kesa: ["kese", "kesa", "konfekc"],
    spulna: ["spulne", "spulna", "špul", "namot"],
    formatiranje: ["formatiranje", "format"],
};

const RAZLOZI = {
    tehnicki: { naziv: "TEHNIČKI", dot: "#60a5fa", lista: ["Kvar mašine", "Podešavanje", "Održavanje", "Struja/vazduh"] },
    materijal: { naziv: "MATERIJAL", dot: "#f59e0b", lista: ["Nema materijala", "Nema boje", "Zamena rolne", "Loš materijal"] },
    planirani: { naziv: "PLANIRANI", dot: "#34d399", lista: ["Ručak", "Kratka pauza"] },
};

function opMeta(n) {
    const x = String(n?.tip_naloga || n?.vrsta || n?.operacija || n?.naziv || n?.broj_naloga || "").toLowerCase();
    if (x.includes("mater")) return { key: "materijal", label: "MATERIJAL", ik: "📦", masina: "" };
    if (x.includes("štamp") || x.includes("stamp")) return { key: "stampa", label: "ŠTAMPA", ik: "🖨️", masina: "" };
    if (x.includes("kaš") || x.includes("kas")) return { key: "kasiranje", label: "KAŠIRANJE", ik: "🔗", masina: "" };
    if (x.includes("perf") || x.includes("rez")) return { key: "rezanje", label: "PERFORACIJA / REZANJE", ik: "✂️", masina: "" };
    if (x.includes("lak")) return { key: "lakiranje", label: "LAKIRANJE", ik: "✨", masina: "" };
    if (x.includes("kes")) return { key: "kesa", label: "KESA", ik: "🛍️", masina: "" };
    if (x.includes("format")) return { key: "formatiranje", label: "FORMATIRANJE", ik: "🎞️", masina: "" };
    if (x.includes("špul") || x.includes("spul")) return { key: "spulna", label: "ŠPULNA", ik: "🧵", masina: "" };
    return { key: "operacija", label: "OPERACIJA", ik: "🛠️", masina: "" };
}

function secBetween(a, b) {
    if (!a) return 0;
    const d1 = new Date(a).getTime();
    const d2 = b ? new Date(b).getTime() : Date.now();
    if (Number.isNaN(d1) || Number.isNaN(d2)) return 0;
    return Math.max(0, Math.floor((d2 - d1) / 1000));
}
function fmtHMS(sec) {
    const h = String(Math.floor(sec / 3600)).padStart(2, "0");
    const m = String(Math.floor((sec % 3600) / 60)).padStart(2, "0");
    const s = String(sec % 60).padStart(2, "0");
    return `${h}:${m}:${s}`;
}
function fmtMin(min) {
    const h = Math.floor(min / 60);
    const m = min % 60;
    return h > 0 ? `${h}h ${m}min` : `${m}min`;
}

export default function RadnikOperacija({ opid }) {
    const [op, setOp] = useState(null);
    // Skeniranje rolni pre START-a — da radnik ne uzme pogrešnu rolnu.
    const [skenirane, setSkenirane] = useState([]);   // br_rolne koje je radnik skenirao
    const [skenInput, setSkenInput] = useState("");
    const [skenGreska, setSkenGreska] = useState("");
    const [zastoji, setZastoji] = useState([]);
    const [loading, setLoading] = useState(true);
    const [err, setErr] = useState("");
    const [busy, setBusy] = useState(false);
    const [tick, setTick] = useState(0); // pokreće re-render svake sekunde
    // Blokada redosleda: ključ prethodne NEZAVRŠENE operacije istog naloga (npr. "stampa"), ili null.
    const [blokada, setBlokada] = useState(null);
    // Spisak svih mašina (iz Ganta / Mašine) — za padajući izbor po operaciji.
    const [masineList, setMasineList] = useState([]);

    // start-ekran izbori + završetak
    const [radnik, setRadnik] = useState(() => ucitajRadnika());
    const [masina, setMasina] = useState("");
    const [planMasina, setPlanMasina] = useState(""); // mašina na koju je nalog raspoređen (iz plana)
    const [zameniMasinu, setZameniMasinu] = useState(false); // radnik može da zameni mašinu iz plana drugom
    const [showRazlog, setShowRazlog] = useState(false);
    const [showFinish, setShowFinish] = useState(false);
    const [finMode, setFinMode] = useState("kraj"); // "kraj" = završi operaciju | "smena" = kraj smene (nastavlja sledeća)
    const [fin, setFin] = useState({ uradjeno: "", skart: "", jed: "m", napomena: "" });

    const meta = useMemo(() => opMeta(op), [op]);
    // MATERIJAL (magacin) nema mašinu — radnik samo upiše ime.
    const nemaMasinu = meta.key === "materijal";

    // Mašine koje pripadaju OVOJ operaciji (po tipu/grupi), iz pravog spiska mašina.
    const opcijeMasina = useMemo(() => {
        if (nemaMasinu) return [];
        const kljucevi = TIP_MASINE_ZA_OP[meta.key] || [];
        const lista = (Array.isArray(masineList) ? masineList : [])
            .filter((m) => {
                const t = String(m.type || "").toLowerCase();
                const g = String(m.group || "").toLowerCase();
                const n = String(m.name || "").toLowerCase();
                return kljucevi.some((k) => t.includes(k) || g.includes(k) || n.includes(k));
            })
            .map((m) => m.name || m.code)
            .filter(Boolean);
        // bez duplikata
        const seen = {};
        const uniq = lista.filter((x) => (seen[x] ? false : (seen[x] = true)));
        return uniq.length ? uniq : (MASINE_FALLBACK[meta.key] || []);
    }, [masineList, meta.key, nemaMasinu]);

    async function reload() {
        if (!opid) { setErr("Nedostaje opid u URL-u (…?opid=…)."); setLoading(false); return; }
        try {
            const { data: row, error } = await supabase
                .from("operativni_nalozi").select("*").eq("id", opid).maybeSingle();
            if (error) throw error;
            if (!row) { setErr("Operacija nije pronađena: " + opid); setOp(null); }
            else {
                setOp(row); setErr("");
                // Sestrinske operacije istog glavnog naloga → da li je prethodna u lancu gotova?
                // (materijal → štampa → lakiranje → kaширanje → rezanje; kesa/špulna svoj lanac)
                setBlokada(await proveriRedosled(row));
                // Mašina NA KOJU JE NALOG RASPOREĐEN (iz plana proizvodnje) — da radnik ne bira iz liste.
                try {
                    const [plan, masine] = await Promise.all([loadProductionPlan(), loadMachines()]);
                    setMasineList(Array.isArray(masine) ? masine : []);
                    const ref = String(row.broj_naloga || row.broj || row.id || "");
                    let mId = null;
                    for (const k of Object.keys(plan || {})) {
                        if ((plan[k] || []).some((x) => String(x) === ref)) { mId = k; break; }
                    }
                    if (mId) {
                        const m = (Array.isArray(masine) ? masine : []).find((mm) => mm.id === mId);
                        const ime = (m && (m.name || m.code)) || row.masina || "";
                        if (ime) { setPlanMasina(ime); setMasina(ime); }
                    }
                } catch (e) { /* ako plan ne može da se učita, ostaje ručni izbor */ }
            }

            const { data: z } = await supabase
                .from("nalog_zastoji").select("*").eq("opid", opid).order("start_ts", { ascending: true });
            setZastoji(z || []);
        } catch (e) {
            setErr("Greška pri učitavanju: " + (e.message || e));
        }
        setLoading(false);
    }
    useEffect(() => { reload(); /* eslint-disable-next-line */ }, [opid]);

    // sekundni tajmer (radi samo kad nešto teče)
    useEffect(() => {
        const live = op && (op.status === "radi" || op.status === "zastoj");
        if (!live) return;
        const t = setInterval(() => setTick((x) => x + 1), 1000);
        return () => clearInterval(t);
    }, [op?.status]);

    // postavi default mašinu prema operaciji (prva iz liste), osim za MATERIJAL
    useEffect(() => {
        if (nemaMasinu) { if (masina) setMasina(""); return; }
        if (!masina && !planMasina && opcijeMasina.length) setMasina(opcijeMasina[0]);
    }, [nemaMasinu, opcijeMasina, masina, planMasina]);

    const proteklo = op?.start_ts ? secBetween(op.start_ts, op.status === "zavrseno" ? op.stop_ts : null) : 0;
    const aktivanZastoj = useMemo(() => zastoji.find((z) => !z.stop_ts), [zastoji]);
    const zastojiMin = useMemo(() => {
        let s = 0;
        for (const z of zastoji) s += z.stop_ts ? Number(z.trajanje_min || 0) : Math.round(secBetween(z.start_ts, null) / 60);
        return s;
    }, [zastoji, tick]);
    const radMin = Math.max(0, Math.round(proteklo / 60) - zastojiMin);

    // ---- AKCIJE -------------------------------------------------------
    // Rezervisane rolne za ovu operaciju (iz naloga). Radnik mora sve da skenira pre START-a.
    const ocekivaneRolne = React.useMemo(() => {
        const p = op?.parametri || op?.parametri_operacije || {};
        const src = p.rezervisane_rolne || p.izabrane_rolne || op?.rezervisane_rolne || op?.izabrane_rolne || [];
        const lista = (Array.isArray(src) ? src : []).map(r => ({
            br: String(r.br_rolne || r.qr || r.qr_code || r.rolna_id || "").trim(),
            oznaka: r.snap_oznaka || r.oznaka || r.oznaka_materijala || "",
            vrsta: r.snap_vrsta || r.vrsta || "",
        })).filter(r => r.br);
        // ukloni duplikate po broju
        const vidjeno = {};
        return lista.filter(r => (vidjeno[r.br] ? false : (vidjeno[r.br] = true)));
    }, [op]);

    const trebaSkenirati = ocekivaneRolne.length > 0;
    const sveSkenirane = !trebaSkenirati || ocekivaneRolne.every(r => skenirane.includes(r.br));

    function skenirajRolnu(vrednost) {
        const v = String(vrednost || skenInput || "").trim();
        if (!v) return;
        setSkenGreska("");
        // izvuci broj rolne ako je skeniran URL/kod (npr. ...ROLNA-2026-123 ili ?rolna=)
        let br = v;
        const m = v.match(/ROLNA[-\w]*|R-?\d[\d-]*/i);
        if (m) br = m[0];
        const uParams = v.match(/[?&]rolna=([^&]+)/);
        if (uParams) br = decodeURIComponent(uParams[1]);
        // da li je među očekivanima?
        const nadjena = ocekivaneRolne.find(r => r.br === br || r.br === v || br.includes(r.br) || r.br.includes(br));
        if (!nadjena) {
            setSkenGreska("⚠ Rolna " + br + " ne pripada ovom nalogu! Ne koristi je.");
            setSkenInput("");
            return;
        }
        if (skenirane.includes(nadjena.br)) {
            setSkenGreska("Rolna " + nadjena.br + " je već skenirana.");
            setSkenInput("");
            return;
        }
        setSkenirane(prev => [...prev, nadjena.br]);
        setSkenInput("");
    }

    // Vraća ključ prethodne nezavršene operacije istog naloga, ili null ako sme START.
    // Ne blokira ako ne može da pročita sestre (mreža) — bolje pustiti nego zaključati pogon.
    async function proveriRedosled(row) {
        try {
            const broj = String(row?.broj_naloga || row?.broj || "").trim();
            const master = canonRef(broj);
            if (!master || master === broj && !/-/.test(broj)) { /* nema sufiksa — svejedno proveri po masteru */ }
            let sestre = [];
            if (master) {
                // select("*"): nabrajanje kolona puca ako neka ne postoji u šemi
                const r1 = await supabase.from("operativni_nalozi")
                    .select("*")
                    .ilike("broj_naloga", master + "-%");
                sestre = r1.data || [];
            }
            if (!sestre.length && row?.glavni_nalog_id) {
                const r2 = await supabase.from("operativni_nalozi")
                    .select("*")
                    .eq("glavni_nalog_id", row.glavni_nalog_id);
                sestre = r2.data || [];
            }
            if (!sestre.length) return null;
            return nadjiBlokadu(master, opKljuc(row), mapaOperacija(sestre));
        } catch (e) { return null; }
    }

    async function pocni() {
        const ime = String(radnik || "").trim().replace(/\s+/g, " ");
        // Trazimo IME I PREZIME — inace bi u evidenciji zavrsavalo "Marko", "M.", ""
        // i ne bi se znalo ko je radio.
        if (ime.split(" ").filter(Boolean).length < 2) { setErr("Upiši ime i prezime."); return; }
        // DELIMIČAN NALOG: dok fali materijal, operacija je zaključana ovde takođe (ne samo u UI).
        if (op && op.status === "ceka_materijal") { setErr("Operacija čeka materijal — administracija još nije dodelila sav materijal."); return; }
        // MATERIJAL (magacin) nema mašinu — mašina se traži samo za ostale operacije.
        if (!nemaMasinu && !masina) { setErr("Izaberi mašinu."); return; }
        if (trebaSkenirati && !sveSkenirane) { setErr("Skeniraj sve rezervisane rolne pre početka (da ne dođe do zamene)."); return; }
        // TVRDI BLOK: sveža provera redosleda BAŠ pre starta (status prethodne se mogao promeniti)
        setBusy(true);
        const blok = await proveriRedosled(op);
        setBlokada(blok);
        if (blok) {
            setBusy(false);
            setErr("STOP: operacija " + (OP_LABELE[blok] || blok) + " istog naloga još nije završena. Ova operacija ne sme da počne pre nje.");
            return;
        }
        setBusy(false);
        zapamtiRadnika(ime);
        setRadnik(ime);
        setBusy(true); setErr("");
        const { error } = await supabase.from("operativni_nalozi")
            .update({ status: "radi", radnik: ime, masina: nemaMasinu ? (op?.masina || "") : masina, start_ts: new Date().toISOString(), stop_ts: null, pauza_ts: null })
            .eq("id", opid);
        if (error) setErr("Start nije uspeo: " + error.message);
        else await otvoriRadSesiju(ime);   // počni novu radnu sesiju za ovog radnika
        setBusy(false); reload();
    }

    // ── RADNE SESIJE (segmenti rada po radniku/smeni) ───────────────────────
    // Otvara se na START i „Nastavi", zatvara na pauzu/zastoj/kraj smene/završetak.
    // Dashboard iz ovoga deli vreme tačno po radniku (važno kad se dvoje smenjuju
    // na istoj operaciji). Ako tabela ne postoji još, tiho se preskače (rad ne pada).
    async function otvoriRadSesiju(ime) {
        try {
            await supabase.from("rad_sesije").insert([{
                opid, glavni_nalog_id: op?.glavni_nalog_id || null, broj_naloga: op?.broj_naloga || null,
                radnik: (ime || radnik || op?.radnik || "").trim() || null,
                masina: op?.masina || masina || null, start_ts: new Date().toISOString(),
            }]);
        } catch (e) { /* tabela rad_sesije možda još ne postoji — ne ruši operaterski ekran */ }
    }
    // Zatvara tekuću (otvorenu) radnu sesiju. Ako se prosledi `ucinak`
    // ({uradjeno, skart, jed}) — upiše se KOLIKO je baš taj radnik uradio u toj smeni,
    // tako da se učinak vodi po osobi, a ukupno za operaciju je zbir svih smena.
    async function zatvoriRadSesiju(ucinak) {
        try {
            const { data } = await supabase.from("rad_sesije").select("id, start_ts")
                .eq("opid", opid).is("stop_ts", null).order("id", { ascending: false }).limit(1);
            if (data && data[0]) {
                const min = Math.max(1, Math.round(secBetween(data[0].start_ts, null) / 60));
                const patch = { stop_ts: new Date().toISOString(), trajanje_min: min };
                if (ucinak) {
                    patch.uradjeno = Number(ucinak.uradjeno || 0);
                    patch.skart = Number(ucinak.skart || 0);
                    patch.skart_jed = ucinak.jed === "kg" ? "kg" : "m";
                }
                let r = await supabase.from("rad_sesije").update(patch).eq("id", data[0].id);
                // Ako kolone učinka još ne postoje u bazi — bar upiši vreme (ne ruši završetak).
                if (r && r.error && ucinak && /(uradjeno|skart)/.test(String(r.error.message || ""))) {
                    await supabase.from("rad_sesije").update({ stop_ts: patch.stop_ts, trajanje_min: min }).eq("id", data[0].id);
                }
            }
        } catch (e) { }
    }

    // Zbir učinka svih smena/segmenata za ovu operaciju (ukupno urađeno + otpad po jedinici).
    async function sumirajUcinak(fallback) {
        try {
            const { data, error } = await supabase.from("rad_sesije").select("uradjeno, skart, skart_jed").eq("opid", opid);
            if (error) throw error;
            let u = 0, sM = 0, sKg = 0;
            (data || []).forEach((s) => {
                u += Number(s.uradjeno || 0);
                if ((s.skart_jed || "m") === "kg") sKg += Number(s.skart || 0);
                else sM += Number(s.skart || 0);
            });
            return { uradjeno: u, skartM: sM, skartKg: sKg };
        } catch (e) {
            // tabela/kolone još ne postoje — koristi samo trenutni unos
            const f = fallback || {};
            return { uradjeno: Number(f.uradjeno || 0), skartM: f.jed === "m" ? Number(f.skart || 0) : 0, skartKg: f.jed === "kg" ? Number(f.skart || 0) : 0 };
        }
    }

    async function otvoriZastoj(kategorija, razlog) {
        setBusy(true); setShowRazlog(false);
        await zatvoriRadSesiju();   // rad staje — zatvori tekuću radnu sesiju
        const ins = await supabase.from("nalog_zastoji").insert({
            opid, glavni_nalog_id: op.glavni_nalog_id || null, broj_naloga: op.broj_naloga || null,
            masina: op.masina || masina, radnik: op.radnik || radnik, kategorija, razlog, start_ts: new Date().toISOString(),
        });
        if (ins.error) { setErr("Zastoj nije upisan: " + ins.error.message); setBusy(false); return; }
        const { error } = await supabase.from("operativni_nalozi")
            .update({ status: "zastoj", pauza_ts: new Date().toISOString() }).eq("id", opid);
        if (error) setErr("Status nije promenjen: " + error.message);
        setBusy(false); reload();
    }

    async function nastavi() {
        setBusy(true);
        if (aktivanZastoj) {
            const min = Math.max(1, Math.round(secBetween(aktivanZastoj.start_ts, null) / 60));
            await supabase.from("nalog_zastoji")
                .update({ stop_ts: new Date().toISOString(), trajanje_min: min }).eq("id", aktivanZastoj.id);
        }
        // KO nastavlja: ako je u polju upisano ime (druga smena / drugi radnik), ono se
        // upiše na operaciju i otvara se nova radna sesija na to ime — da se rad druge
        // smene ispravno pripiše njoj, a ne prvom radniku.
        const imeNastavlja = (String(radnik || "").trim()) || op?.radnik || "";
        if (imeNastavlja) zapamtiRadnika(imeNastavlja);
        const promena = { status: "radi", pauza_ts: null };
        if (imeNastavlja) promena.radnik = imeNastavlja;
        const { error } = await supabase.from("operativni_nalozi")
            .update(promena).eq("id", opid);
        if (error) setErr("Nastavak nije uspeo: " + error.message);
        else await otvoriRadSesiju(imeNastavlja);   // nova radna sesija za onoga ko nastavlja
        setBusy(false); reload();
    }

    // „Završi smenu" i „Završi operaciju" sada OBE otvaraju isti ekran za unos učinka
    // (koliko je baš taj radnik uradio + njegov otpad). Razlika je samo u režimu.
    function zavrsiSmenu() { setFinMode("smena"); setErr(""); setFin((p) => ({ ...p, uradjeno: "", skart: "", napomena: "" })); setShowFinish(true); }

    // Potvrda: upiše MOJ učinak na tekuću radnu sesiju, sabere sve smene u UKUPNO za
    // operaciju, pa — zavisno od režima — ili zatvori smenu (nastavlja sledeća) ili
    // završi celu operaciju.
    async function potvrdiZavrsetak() {
        setBusy(true); setErr("");
        const mode = finMode;
        const jed = (fin.jed === "kg") ? "kg" : "m";
        const ucinakMoj = { uradjeno: Number(fin.uradjeno || 0), skart: Number(fin.skart || 0), jed };

        // zatvori aktivni zastoj (ako ga ima) pre upisa
        if (aktivanZastoj) {
            const min = Math.max(1, Math.round(secBetween(aktivanZastoj.start_ts, null) / 60));
            await supabase.from("nalog_zastoji")
                .update({ stop_ts: new Date().toISOString(), trajanje_min: min }).eq("id", aktivanZastoj.id);
        }
        // zatvori tekuću radnu sesiju i upiši MOJ deo (vodi se po radniku)
        await zatvoriRadSesiju(ucinakMoj);

        // UKUPNO za operaciju = zbir svih smena
        const uk = await sumirajUcinak(ucinakMoj);
        const ukupnoUradjeno = uk.uradjeno;
        const ukupnoSkartM = uk.skartM;
        const ukupnoSkartKg = uk.skartKg;
        // škart na operaciji: ako je sve u metrima → m; ako postoji kg → prikaži kg zbir
        const skartJedOp = (ukupnoSkartKg > 0 && ukupnoSkartM === 0) ? "kg" : "m";
        const skartOp = skartJedOp === "kg" ? ukupnoSkartKg : ukupnoSkartM;

        // ── REŽIM: KRAJ SMENE — operacija NIJE gotova, nastavlja je sledeća smena ──
        if (mode === "smena") {
            const sada = new Date().toISOString();
            await supabase.from("nalog_zastoji").insert([{
                opid, glavni_nalog_id: op?.glavni_nalog_id || null, broj_naloga: op?.broj_naloga || null,
                masina: op?.masina || masina, radnik: radnik || op?.radnik || null,
                kategorija: "smena", razlog: "Kraj smene", start_ts: sada,
            }]);
            // status "zastoj" (ne "pauza") da sledeća smena vidi ekran i može da NASTAVI
            let { error } = await supabase.from("operativni_nalozi")
                .update({ status: "zastoj", pauza_ts: sada, stop_ts: sada, uradjeno: ukupnoUradjeno, skart: skartOp, skart_jed: skartJedOp }).eq("id", opid);
            if (error && /skart_jed/.test(String(error.message || ""))) {
                ({ error } = await supabase.from("operativni_nalozi").update({ status: "zastoj", pauza_ts: sada, stop_ts: sada, uradjeno: ukupnoUradjeno, skart: skartOp }).eq("id", opid));
            }
            if (error) setErr("Završetak smene nije uspeo: " + error.message);
            setBusy(false); setShowFinish(false); setFin((p) => ({ ...p, uradjeno: "", skart: "", napomena: "" })); reload();
            return;
        }

        // ── REŽIM: KRAJ OPERACIJE ──
        const patch = {
            status: "zavrseno", stop_ts: new Date().toISOString(), pauza_ts: null,
            uradjeno: ukupnoUradjeno, skart: skartOp, skart_jed: skartJedOp, napomena: fin.napomena || "",
        };
        let { error } = await supabase.from("operativni_nalozi").update(patch).eq("id", opid);
        // Ako baza još nema kolonu skart_jed — skini je i probaj ponovo (ne blokira završetak).
        if (error && /skart_jed/.test(String(error.message || ""))) {
            const p2 = Object.assign({}, patch); delete p2.skart_jed;
            ({ error } = await supabase.from("operativni_nalozi").update(p2).eq("id", opid));
        }
        if (error) setErr("Završetak nije uspeo: " + error.message);
        // v2: upis u knjigu stavki materijala pri završetku operacije. Best-effort: ne blokira završetak.
        //  - MATERIJAL završen  → materijal je fizički IZDAT: izdato_m = alocirano_m (gde nije upisano)
        //  - skart sa BILO KOJE operacije → OTPAD materijala: raspoređuje se po stavkama
        //    srazmerno alociranim metrima (otpad se sabira kroz operacije)
        if (!error) {
            try {
                const broj = String(op.broj_naloga || "").trim();
                const master = canonRef(broj);
                const refovi = [broj, master].filter(Boolean);
                const { data: stavke } = await supabase.from("materijal_stavke")
                    .select("id, izdato_m, alocirano_m, otpad_m, status, nalog_ref")
                    .in("nalog_ref", refovi);
                const lista = stavke || [];
                if (opKljuc(op) === "materijal") {
                    for (const r of lista) {
                        if (Number(r.izdato_m) > 0) continue; // već izdato — ne diraj
                        await supabase.from("materijal_stavke")
                            .update({ izdato_m: Number(r.alocirano_m) || 0, status: "izdato" })
                            .eq("id", r.id);
                    }
                }
                // otpad_m se raspoređuje po UKUPNOM škartu u metrima (zbir svih smena)
                const skartM = ukupnoSkartM;
                if (skartM > 0 && lista.length) {
                    const uk = lista.reduce((s, r) => s + (Number(r.alocirano_m) || 0), 0);
                    for (const r of lista) {
                        const deo = uk > 0 ? Math.round(skartM * ((Number(r.alocirano_m) || 0) / uk) * 10) / 10 : Math.round(skartM / lista.length * 10) / 10;
                        if (deo > 0) await supabase.from("materijal_stavke")
                            .update({ otpad_m: (Number(r.otpad_m) || 0) + deo })
                            .eq("id", r.id);
                    }
                }
            } catch (e) { /* tiho — može se upisati i naknadno */ }
        }
        setBusy(false); setShowFinish(false); setFin((p) => ({ ...p, uradjeno: "", skart: "", napomena: "" })); reload();
    }

    // ---- STILOVI ------------------------------------------------------
    const wrap = { maxWidth: 440, margin: "0 auto", minHeight: "100vh", background: "#0a0d13", color: "#cbd5e1", fontFamily: "system-ui,-apple-system,Segoe UI,Roboto,sans-serif", padding: 14, boxSizing: "border-box" };
    const head = { background: "linear-gradient(180deg,#2f6bed,#2350cf)", borderRadius: 16, padding: "13px 15px", color: "#fff", marginBottom: 14 };
    const lbl = { display: "block", fontSize: 11, color: "#94a3b8", margin: "12px 2px 6px", fontWeight: 700 };
    const inp = { width: "100%", background: "#0f1622", border: "1px solid #243246", color: "#e2e8f0", borderRadius: 10, padding: "12px", fontSize: 14, boxSizing: "border-box", fontFamily: "inherit" };
    const btn = (bg, fg = "#fff") => ({ width: "100%", border: "none", borderRadius: 12, background: bg, color: fg, fontWeight: 900, fontSize: 16, padding: 16, cursor: busy ? "default" : "pointer", opacity: busy ? 0.6 : 1, marginTop: 12, boxShadow: "0 4px 12px rgba(0,0,0,.15)" });

    if (loading) return <div style={wrap}><div style={{ padding: 40, textAlign: "center", color: "#64748b" }}>Učitavam operaciju…</div></div>;
    if (err && !op) return <div style={wrap}><div style={{ ...head, background: "#7f1d1d" }}>⚠️ {err}</div></div>;

    const naziv = op?.broj_naloga || "—";
    const proizvod = op?.proizvod || op?.parametri?.proizvod || op?.parametri?.naziv || "";

    return (
        <div style={wrap}>
            <div style={head}>
                <div style={{ fontSize: 10, opacity: 0.85, fontWeight: 700 }}>{naziv}{nemaMasinu ? " · Magacin" : " · Mašina"}</div>
                <div style={{ fontSize: 19, fontWeight: 900, margin: "2px 0" }}>{meta.ik} {meta.label}</div>
                <div style={{ fontSize: 12, opacity: 0.9 }}>{proizvod}{op?.radnik ? ` · Radnik ${op.radnik}` : ""}{(!nemaMasinu && op?.masina) ? ` · ${op.masina}` : ""}</div>
            </div>

            {err && <div style={{ background: "#7f1d1d22", border: "1px solid #7f1d1d", color: "#fca5a5", borderRadius: 10, padding: 10, fontSize: 12, marginBottom: 12 }}>{err}</div>}

            {/* ---------- EKRAN: RAZLOG ZASTOJA ---------- */}
            {showRazlog && (
                <div>
                    <div style={{ fontSize: 15, fontWeight: 800, color: "#fff", marginBottom: 10 }}>⏸ Razlog zastoja</div>
                    {Object.entries(RAZLOZI).map(([k, g]) => (
                        <div key={k}>
                            <div style={{ fontSize: 10, color: "#64748b", fontWeight: 800, letterSpacing: 1, margin: "12px 2px 7px" }}>{g.naziv}</div>
                            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                                {g.lista.map((r) => (
                                    <button key={r} disabled={busy} onClick={() => otvoriZastoj(k, r)}
                                        style={{ background: "#0f1622", border: "1px solid #243246", color: "#cbd5e1", borderRadius: 9, padding: "11px 8px", fontSize: 12, fontWeight: 600, cursor: "pointer", display: "flex", alignItems: "center", gap: 7, textAlign: "left" }}>
                                        <span style={{ width: 7, height: 7, borderRadius: "50%", background: g.dot, flex: "0 0 auto" }} />{r}
                                    </button>
                                ))}
                            </div>
                        </div>
                    ))}
                    <button onClick={() => setShowRazlog(false)} style={{ ...btn("#1e293b"), marginTop: 16 }}>← Otkaži</button>
                </div>
            )}

            {/* ---------- EKRAN: ZAVRŠETAK ---------- */}
            {showFinish && !showRazlog && (
                <div>
                    <div style={{ fontSize: 15, fontWeight: 800, color: "#fff", marginBottom: 4 }}>{finMode === "smena" ? "🌙 Kraj smene" : "✓ Završetak operacije"}</div>
                    <div style={{ background: "#0ea5e922", border: "1px solid #0ea5e9", borderRadius: 10, padding: 10, fontSize: 12, color: "#bae6fd", margin: "6px 0 2px", lineHeight: 1.45 }}>
                        Upiši koliko si <b style={{ color: "#fff" }}>TI</b> uradio{finMode === "smena" ? " u ovoj smeni" : ""} i svoj otpad. Sistem sabira sve smene u ukupno za operaciju.
                    </div>
                    <label style={lbl}>Moj učinak — urađeno (m)</label>
                    <input style={inp} inputMode="numeric" value={fin.uradjeno} onChange={(e) => setFin((p) => ({ ...p, uradjeno: e.target.value }))} placeholder="npr. 50000" />
                    <label style={lbl}>Moj otpad / škart ({fin.jed === "m" ? "metara" : "kg"})</label>
                    <div style={{ display: "flex", gap: 8, alignItems: "stretch" }}>
                        <input style={{ ...inp, flex: 1, marginBottom: 0 }} inputMode="numeric" value={fin.skart} onChange={(e) => setFin((p) => ({ ...p, skart: e.target.value }))} placeholder="0" />
                        <div style={{ display: "flex", gap: 4 }}>
                            {["kg", "m"].map((u) => (
                                <button key={u} type="button" onClick={() => setFin((p) => ({ ...p, jed: u }))}
                                    style={{ minWidth: 48, borderRadius: 10, border: "1px solid " + (fin.jed === u ? "#f59e0b" : "#334155"), background: fin.jed === u ? "#f59e0b" : "#0f172a", color: fin.jed === u ? "#111827" : "#94a3b8", fontWeight: 900, fontSize: 14, cursor: "pointer" }}>
                                    {u}
                                </button>
                            ))}
                        </div>
                    </div>
                    <label style={lbl}>Napomena</label>
                    <input style={inp} value={fin.napomena} onChange={(e) => setFin((p) => ({ ...p, napomena: e.target.value }))} placeholder="opciono" />
                    <div style={{ background: "#1d4ed822", border: "1px solid #1d4ed8", borderRadius: 10, padding: 11, fontSize: 12, color: "#bfdbfe", margin: "14px 0 2px" }}>
                        ⏱ <b style={{ color: "#fff" }}>Rad: {fmtMin(radMin)}</b> · Zastoji: <b style={{ color: "#fff" }}>{fmtMin(zastojiMin)}</b>{zastoji.length ? ` (${zastoji.length} zastoja)` : ""}
                    </div>
                    <button disabled={busy} onClick={potvrdiZavrsetak} style={btn(finMode === "smena" ? "#7c3aed" : "#1d4ed8")}>{finMode === "smena" ? "🌙 POTVRDI KRAJ SMENE" : "✓ POTVRDI ZAVRŠETAK"}</button>
                    <button onClick={() => setShowFinish(false)} style={btn("#1e293b")}>← Nazad</button>
                </div>
            )}

            {/* ---------- EKRAN: ČEKA MATERIJAL (delimičan nalog) ---------- */}
            {!showRazlog && !showFinish && op && op.status === "ceka_materijal" && (
                <div style={{ background: "#2a1e05", border: "1px solid #a16207", borderRadius: 12, padding: 16, marginTop: 8 }}>
                    <div style={{ fontSize: 16, fontWeight: 900, color: "#fbbf24" }}>⏳ Čeka materijal</div>
                    <div style={{ fontSize: 13, color: "#fde68a", marginTop: 6, lineHeight: 1.5 }}>
                        Za ovu operaciju još nije dodeljen sav materijal (npr. drugi/treći sloj laminata). Administracija dodeljuje materijal kad stigne na stanje, a magacioner ga sprema — tek tada se operacija otključava. START je zaključan.
                    </div>
                </div>
            )}

            {/* ---------- EKRAN: START ---------- */}
            {!showRazlog && !showFinish && op && op.status !== "radi" && op.status !== "zastoj" && op.status !== "zavrseno" && op.status !== "ceka_materijal" && (op.status === "ceka" || op.status === "poslato_stampariji" || op.status === "stiglo_iz_stamparije" || !op.start_ts) && (
                <div>
                    <label style={lbl}>Radnik</label>
                    <input
                        style={inp}
                        value={radnik}
                        onChange={(e) => setRadnik(e.target.value)}
                        onBlur={(e) => zapamtiRadnika(e.target.value)}
                        placeholder="Ime i prezime"
                        autoComplete="name"
                    />
                    {/* MATERIJAL (magacin) nema mašinu — ostale operacije biraju iz spiska po operaciji. */}
                    {!nemaMasinu && (<>
                        <label style={lbl}>Mašina</label>
                        {(planMasina && !zameniMasinu)
                            ? <div style={{ ...inp, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", background: "#f0fdf4", border: "1px solid #16a34a", fontWeight: 800, color: "#166534" }}>
                                🏭 {planMasina} <span style={{ fontSize: 11, fontWeight: 600, color: "#15803d" }}>(iz plana)</span>
                                <button type="button" onClick={() => { setZameniMasinu(true); setMasina(planMasina); }} style={{ marginLeft: "auto", fontSize: 11.5, fontWeight: 800, color: "#1d4ed8", background: "#eff6ff", border: "1px solid #bfdbfe", borderRadius: 8, padding: "4px 10px", cursor: "pointer" }}>Zameni mašinu</button>
                            </div>
                            : <>
                                <select style={inp} value={masina} onChange={(e) => setMasina(e.target.value)}>
                                    {!masina && <option value="">— izaberi mašinu —</option>}
                                    {opcijeMasina.map((m) => <option key={m}>{m}</option>)}
                                    {planMasina && !opcijeMasina.includes(planMasina) && <option key={planMasina}>{planMasina}</option>}
                                </select>
                                {planMasina && <div style={{ fontSize: 11.5, color: "#64748b", marginTop: 4, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                                    <span>Po planu: <b style={{ color: "#166534" }}>{planMasina}</b>{masina && masina !== planMasina ? <span style={{ color: "#b45309" }}> · zamenjeno na „{masina}"</span> : null}</span>
                                    <button type="button" onClick={() => { setMasina(planMasina); setZameniMasinu(false); }} style={{ fontSize: 11.5, fontWeight: 800, color: "#15803d", background: "#f0fdf4", border: "1px solid #86efac", borderRadius: 8, padding: "3px 9px", cursor: "pointer" }}>↩ Vrati na plan</button>
                                </div>}
                            </>}
                    </>)}

                    {trebaSkenirati && (
                        <div style={{ marginTop: 16, background: "#0f1622", border: "1px solid #243246", borderRadius: 12, padding: 14 }}>
                            <div style={{ fontSize: 13, fontWeight: 900, color: "#e2e8f0", marginBottom: 4 }}>📷 Skeniraj rezervisane rolne</div>
                            <div style={{ fontSize: 11.5, color: "#94a3b8", marginBottom: 10 }}>Skeniraj (ili upiši broj) svake rolne pre početka — da ne dođe do zamene. Skenirano: {skenirane.length}/{ocekivaneRolne.length}</div>
                            {ocekivaneRolne.map((r) => {
                                const ok = skenirane.includes(r.br);
                                return (
                                    <div key={r.br} style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 0", borderTop: "1px solid #1a2536" }}>
                                        <span style={{ fontSize: 15 }}>{ok ? "✅" : "⬜"}</span>
                                        <div style={{ flex: 1, minWidth: 0 }}>
                                            <div style={{ fontSize: 12.5, fontWeight: 800, color: ok ? "#34d399" : "#e2e8f0", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{r.br}</div>
                                            <div style={{ fontSize: 10.5, color: "#64748b" }}>{r.vrsta} {r.oznaka}</div>
                                        </div>
                                    </div>
                                );
                            })}
                            <input
                                style={{ ...inp, marginTop: 10 }}
                                value={skenInput}
                                onChange={(e) => setSkenInput(e.target.value)}
                                onKeyDown={(e) => { if (e.key === "Enter") skenirajRolnu(); }}
                                placeholder="Skeniraj ili upiši broj rolne + Enter"
                                inputMode="text"
                                autoComplete="off"
                            />
                            <button disabled={busy} onClick={() => skenirajRolnu()} style={{ ...btn("#0ea5e9"), marginTop: 8, fontSize: 14, padding: 12 }}>➕ Dodaj skeniranu rolnu</button>
                            {skenGreska && <div style={{ marginTop: 8, fontSize: 12, fontWeight: 800, color: "#fca5a5" }}>{skenGreska}</div>}
                            {sveSkenirane && <div style={{ marginTop: 8, fontSize: 12.5, fontWeight: 800, color: "#34d399" }}>✓ Sve rolne skenirane — možeš početi.</div>}
                        </div>
                    )}

                    {blokada && (
                        <div style={{ marginTop: 14, background: "#2a1e05", border: "1px solid #a16207", borderRadius: 12, padding: 14 }}>
                            <div style={{ fontSize: 14, fontWeight: 900, color: "#fbbf24" }}>⏳ Čeka se: {OP_LABELE[blokada] || blokada}</div>
                            <div style={{ fontSize: 12, color: "#fde68a", marginTop: 4 }}>
                                Prethodna operacija ovog naloga još nije završena. START je zaključan dok se ona ne završi — osveži stranicu kad kolega završi.
                            </div>
                        </div>
                    )}
                    <button disabled={busy || blokada || (trebaSkenirati && !sveSkenirane)} onClick={pocni} style={{ ...btn(blokada ? "#64748b" : "#16a34a"), opacity: (busy || blokada || (trebaSkenirati && !sveSkenirane)) ? 0.5 : 1 }}>{blokada ? "🔒 ČEKA " + (OP_LABELE[blokada] || blokada) : "▶ POČNI OPERACIJU"}</button>
                </div>
            )}

            {/* ---------- EKRAN: U TOKU / ZASTOJ ---------- */}
            {!showRazlog && !showFinish && op && (op.status === "radi" || op.status === "zastoj") && op.start_ts && (
                <div>
                    {op.status === "zastoj" ? (
                        <div style={{ background: "rgba(220,38,38,.14)", border: "1px solid rgba(220,38,38,.5)", color: "#f87171", fontWeight: 700, fontSize: 13, borderRadius: 10, padding: 10, textAlign: "center", marginBottom: 14 }}>
                            ⏸ {aktivanZastoj?.kategorija === "smena" ? "KRAJ SMENE" : "ZASTOJ"} · {aktivanZastoj?.razlog || "—"}
                        </div>
                    ) : (
                        <div style={{ background: "rgba(34,197,94,.14)", border: "1px solid rgba(34,197,94,.45)", color: "#4ade80", fontWeight: 700, fontSize: 13, borderRadius: 10, padding: 10, textAlign: "center", marginBottom: 14 }}>● U TOKU</div>
                    )}
                    {op.status === "zastoj" && (
                        <div style={{ marginBottom: 6 }}>
                            <label style={lbl}>Ko nastavlja (ime i prezime)</label>
                            <input style={inp} value={radnik} onChange={(e) => setRadnik(e.target.value)} onBlur={(e) => zapamtiRadnika(e.target.value)} placeholder="Ime i prezime" autoComplete="name" />
                            <div style={{ fontSize: 10.5, color: "#64748b", margin: "6px 2px 0" }}>Ako preuzima druga smena — upiši svoje ime pre „Nastavi", da se rad pripiše tebi.</div>
                        </div>
                    )}
                    <div style={{ textAlign: "center", fontSize: 11, color: "#94a3b8", letterSpacing: 2, fontWeight: 600 }}>PROTEKLO</div>
                    <div style={{ textAlign: "center", fontSize: 42, fontWeight: 800, color: "#fff", fontVariantNumeric: "tabular-nums", margin: "4px 0 6px" }}>{fmtHMS(proteklo)}</div>
                    <div style={{ textAlign: "center", fontSize: 11, color: "#64748b", marginBottom: 18 }}>Rad {fmtMin(radMin)} · Zastoji {fmtMin(zastojiMin)}</div>

                    {op.status === "zastoj" ? (
                        <button disabled={busy} onClick={nastavi} style={btn("#16a34a")}>▶ NASTAVI RAD</button>
                    ) : (
                        <button disabled={busy} onClick={() => setShowRazlog(true)} style={btn("#f59e0b", "#3b2a00")}>⏸ PAUZA / ZASTOJ</button>
                    )}
                    <button disabled={busy} onClick={() => { setFinMode("kraj"); setErr(""); setFin((p) => ({ ...p, uradjeno: "", skart: "", napomena: "" })); setShowFinish(true); }} style={btn("#2563eb")}>✓ ZAVRŠI OPERACIJU</button>
                    {!aktivanZastoj && (
                        <button disabled={busy} onClick={zavrsiSmenu} style={btn("#7c3aed")}>🌙 ZAVRŠI SMENU (nastavlja se sledeća)</button>
                    )}
                </div>
            )}

            {/* ---------- EKRAN: ZAVRŠENO ---------- */}
            {!showRazlog && !showFinish && op?.status === "zavrseno" && (
                <div style={{ textAlign: "center", padding: "20px 0" }}>
                    <div style={{ fontSize: 44 }}>✅</div>
                    <div style={{ fontSize: 18, fontWeight: 800, color: "#fff", margin: "8px 0" }}>Operacija završena</div>
                    <div style={{ color: "#94a3b8", fontSize: 13 }}>Urađeno: {Number(op.uradjeno || 0).toLocaleString("sr-RS")} m · Škart: {Number(op.skart || 0)} {op.skart_jed === "kg" ? "kg" : "m"}</div>
                    <div style={{ color: "#64748b", fontSize: 12, marginTop: 6 }}>Rad {fmtMin(radMin)} · Zastoji {fmtMin(zastojiMin)}</div>
                </div>
            )}
        </div>
    );
}
