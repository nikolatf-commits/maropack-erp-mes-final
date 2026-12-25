import React, { useEffect, useRef, useState } from "react";
import { pokreniAgenta, potvrdiPlan, ponistiRadnje } from "../services/aiAgentLLM.js";
import { supabase } from "../supabase.js";

// ─────────────────────────────────────────────────────────────────────────────
//  AI POMOĆ — mali plutajući panel koji se ubacuje u bilo koji ekran.
//
//  Upotreba (jedna linija u ekranu):
//     <AIPomoc ekran="Kalkulacija folije" kontekst={() => ({ sirina, marza, ... })} />
//
//  `kontekst` je funkcija — poziva se TEK kad korisnik otvori panel, pa uvek
//  šalje trenutno stanje ekrana, a ne ono od pre.
//  Sve što menja bazu i ovde traži potvrdu, isto kao u Command Center-u.
// ─────────────────────────────────────────────────────────────────────────────

const INK = "#0f172a", MUT = "#64748b", LINE = "#e8edf3", PLAVA = "#0d9488";
// MODERAN IZGLED — brend teal→green
const TEAL = "#0d9488", TEAL_D = "#0f766e", GREEN = "#16a34a";
const GRAD = "linear-gradient(135deg,#0b3b36 0%,#0d9488 55%,#16a34a 120%)";
const GRAD_BTN = "linear-gradient(135deg,#0d9488,#16a34a)";
const btn = { border: 0, borderRadius: 11, padding: "9px 13px", fontWeight: 800, cursor: "pointer", fontSize: 13, fontFamily: "inherit" };

function opisKonteksta(ekran, k) {
    if (!k) return "Korisnik je na ekranu: " + ekran + ".";
    let telo;
    try { telo = typeof k === "string" ? k : JSON.stringify(k, null, 1); } catch (e) { telo = String(k); }
    if (telo.length > 6000) telo = telo.slice(0, 6000) + "…";
    return "Korisnik je na ekranu „" + ekran + "”. Trenutno stanje tog ekrana:\n" + telo +
        "\n\nOdgovaraj u vezi sa ovim što je pred njim. Ako nešto nije popunjeno, reci šta fali.";
}

// ── Dugme za kopiranje odgovora ─────────────────────────────────────────────
function Kopiraj({ tekst }) {
    const [ok, setOk] = React.useState(false);
    return (
        <button
            onClick={() => {
                try {
                    navigator.clipboard.writeText(String(tekst || ""));
                    setOk(true); setTimeout(() => setOk(false), 1600);
                } catch (e) { }
            }}
            title="Kopiraj odgovor"
            style={{ border: "1px solid #e2e8f0", background: ok ? "#dcfce7" : "#fff", color: ok ? "#15803d" : "#64748b", borderRadius: 7, padding: "3px 9px", fontSize: 11, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>
            {ok ? "Kopirano" : "Kopiraj"}
        </button>
    );
}

// ── Dug odgovor se sažima, da tabela od 36 redova ne pojede ceo ekran ───────
function MozdaSazeto({ tekst, granica = 1400 }) {
    const dug = String(tekst || "").length > granica || String(tekst || "").split("\n").length > 22;
    const [ceo, setCeo] = React.useState(false);
    if (!dug || ceo) {
        return (
            <div>
                <Formatirano tekst={tekst} />
                {dug && (
                    <button onClick={() => setCeo(false)}
                        style={{ border: 0, background: "transparent", color: "#1d4ed8", fontWeight: 700, fontSize: 11.5, cursor: "pointer", padding: "6px 0 0", fontFamily: "inherit" }}>
                        Sažmi
                    </button>
                )}
            </div>
        );
    }
    const kratko = String(tekst).split("\n").slice(0, 12).join("\n");
    return (
        <div>
            <div style={{ position: "relative", maxHeight: 300, overflow: "hidden" }}>
                <Formatirano tekst={kratko} />
                <div style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 60, background: "linear-gradient(transparent,#fff)" }} />
            </div>
            <button onClick={() => setCeo(true)}
                style={{ border: "1px solid #e2e8f0", background: "#f8fafc", color: "#1d4ed8", fontWeight: 700, fontSize: 11.5, cursor: "pointer", padding: "5px 11px", borderRadius: 8, marginTop: 6, fontFamily: "inherit" }}>
                Prikaži ceo odgovor
            </button>
        </div>
    );
}

// ── Razrađen prikaz onoga što će se upisati (u žutoj kartici) ───────────────
function DetaljiPlana({ stavka }) {
    const [otvoren, setOtvoren] = React.useState(false);
    const u = stavka.ulaz || {};

    // nađi najveći niz u ulazu — to je ono što se masovno upisuje (rolne, matice…)
    let niz = null, imeNiza = "";
    Object.keys(u).forEach((k) => {
        if (Array.isArray(u[k]) && u[k].length && (!niz || u[k].length > niz.length)) { niz = u[k]; imeNiza = k; }
    });

    if (!niz) {
        const parovi = Object.keys(u).filter((k) => u[k] !== null && u[k] !== undefined && u[k] !== "" && typeof u[k] !== "object");
        if (!parovi.length) return null;
        return (
            <div style={{ marginTop: 7 }}>
                <button onClick={() => setOtvoren(!otvoren)} style={{ border: 0, background: "transparent", color: "#b45309", fontWeight: 700, fontSize: 11.5, cursor: "pointer", padding: 0, fontFamily: "inherit" }}>
                    {otvoren ? "Sakrij detalje" : "Prikaži detalje"}
                </button>
                {otvoren && (
                    <div style={{ marginTop: 6, fontSize: 12, color: "#475569", display: "grid", gap: 3 }}>
                        {parovi.map((k) => <div key={k}><b>{k}:</b> {String(u[k])}</div>)}
                    </div>
                )}
            </div>
        );
    }

    const objekti = typeof niz[0] === "object" && niz[0] !== null;
    const kolone = objekti ? Array.from(new Set(niz.flatMap((r) => Object.keys(r)))).filter((k) => niz.some((r) => r[k] !== null && r[k] !== undefined && r[k] !== "")).slice(0, 10) : [];

    return (
        <div style={{ marginTop: 8 }}>
            <button onClick={() => setOtvoren(!otvoren)}
                style={{ border: "1px solid #fbbf24", background: "#fff", color: "#b45309", fontWeight: 800, fontSize: 11.5, cursor: "pointer", padding: "5px 10px", borderRadius: 8, fontFamily: "inherit" }}>
                {otvoren ? "Sakrij spisak" : "Prikaži svih " + niz.length + " (" + imeNiza + ")"}
            </button>
            {otvoren && (
                <div style={{ marginTop: 8, maxHeight: 300, overflow: "auto", border: "1px solid #fde68a", borderRadius: 8, background: "#fff" }}>
                    {objekti ? (
                        <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 11.5 }}>
                            <thead><tr style={{ position: "sticky", top: 0, background: "#fffbeb" }}>
                                <th style={{ padding: "6px 8px", textAlign: "left", color: "#92400e", borderBottom: "1px solid #fde68a" }}>#</th>
                                {kolone.map((k) => <th key={k} style={{ padding: "6px 8px", textAlign: "left", color: "#92400e", borderBottom: "1px solid #fde68a", whiteSpace: "nowrap" }}>{k}</th>)}
                            </tr></thead>
                            <tbody>
                                {niz.map((r, i) => (
                                    <tr key={i}>
                                        <td style={{ padding: "4px 8px", borderBottom: "1px solid #f8fafc", color: "#94a3b8" }}>{i + 1}</td>
                                        {kolone.map((k) => <td key={k} style={{ padding: "4px 8px", borderBottom: "1px solid #f8fafc", whiteSpace: "nowrap" }}>{r[k] === null || r[k] === undefined ? "" : String(typeof r[k] === "object" ? JSON.stringify(r[k]).slice(0, 40) : r[k])}</td>)}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    ) : (
                        <div style={{ padding: 9, fontSize: 12, display: "grid", gap: 3 }}>
                            {niz.map((x, i) => <div key={i}>{i + 1}. {String(x)}</div>)}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}

// ── Lagano formatiranje odgovora: podebljano, naslovi, liste, tabele ─────────
function Formatirano({ tekst }) {
    const linije = String(tekst || "").split("\n");
    const delovi = [];
    let i = 0;
    const jak = (t, kljuc) => {
        const komadi = String(t).split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter(Boolean);
        return komadi.map((c, k) => {
            if (c.startsWith("**") && c.endsWith("**")) return <b key={k}>{c.slice(2, -2)}</b>;
            if (c.startsWith("`") && c.endsWith("`")) return <code key={k} style={{ background: "#f1f5f9", padding: "1px 5px", borderRadius: 4, fontSize: "0.92em" }}>{c.slice(1, -1)}</code>;
            return <span key={k}>{c}</span>;
        });
    };
    while (i < linije.length) {
        const l = linije[i];
        // tabela
        if (/^\s*\|.*\|\s*$/.test(l) && i + 1 < linije.length && /^\s*\|[\s:|-]+\|\s*$/.test(linije[i + 1])) {
            const zag = l.split("|").slice(1, -1).map((x) => x.trim());
            i += 2;
            const redovi = [];
            while (i < linije.length && /^\s*\|.*\|\s*$/.test(linije[i])) {
                redovi.push(linije[i].split("|").slice(1, -1).map((x) => x.trim()));
                i++;
            }
            delovi.push(
                <div key={delovi.length} style={{ overflowX: "auto", margin: "8px 0" }}>
                    <table style={{ borderCollapse: "collapse", fontSize: "0.92em", width: "100%" }}>
                        <thead><tr>{zag.map((h, k) => <th key={k} style={{ textAlign: "left", padding: "6px 9px", borderBottom: "2px solid #cbd5e1", color: "#475569", whiteSpace: "nowrap" }}>{jak(h)}</th>)}</tr></thead>
                        <tbody>{redovi.map((r, k) => <tr key={k}>{r.map((c, j) => <td key={j} style={{ padding: "5px 9px", borderBottom: "1px solid #e2e8f0" }}>{jak(c)}</td>)}</tr>)}</tbody>
                    </table>
                </div>
            );
            continue;
        }
        // naslov
        const n = l.match(/^(#{1,4})\s+(.*)$/);
        if (n) { delovi.push(<div key={delovi.length} style={{ fontWeight: 800, fontSize: "1.05em", margin: "10px 0 4px" }}>{jak(n[2])}</div>); i++; continue; }
        // crta
        if (/^\s*---+\s*$/.test(l)) { delovi.push(<hr key={delovi.length} style={{ border: 0, borderTop: "1px solid #e2e8f0", margin: "10px 0" }} />); i++; continue; }
        // lista
        if (/^\s*[-•]\s+/.test(l)) {
            const st = [];
            while (i < linije.length && /^\s*[-•]\s+/.test(linije[i])) { st.push(linije[i].replace(/^\s*[-•]\s+/, "")); i++; }
            delovi.push(<ul key={delovi.length} style={{ margin: "5px 0", paddingLeft: 20 }}>{st.map((x, k) => <li key={k} style={{ marginBottom: 2 }}>{jak(x)}</li>)}</ul>);
            continue;
        }
        // običan red
        delovi.push(<div key={delovi.length} style={{ minHeight: l.trim() ? undefined : "0.6em" }}>{jak(l)}</div>);
        i++;
    }
    return <div>{delovi}</div>;
}

// ── SAMO JEDNO "Pitaj AI" DUGME NA EKRANU ────────────────────────────────────
// AIPomoc je sada montiran i GLOBALNO (App.jsx, na svim ekranima) i lokalno u
// pojedinim modulima (npr. Magacin, sa bogatijim kontekstom ekrana). Da se ne
// pojave dva dugmeta jedno preko drugog: registar živih instanci — prikazuje se
// samo PRVA montirana (lokalna se montira dublje u stablu pa ima prednost na
// svom ekranu); kad se ona demontira, globalna se automatski pojavi.
const _registar = { lista: [], subs: new Set() };
function useJedinaInstanca() {
    const id = useRef(null);
    if (id.current === null) id.current = Symbol("aipomoc");
    const [, osvezi] = useState(0);
    useEffect(() => {
        _registar.lista.push(id.current);
        const f = () => osvezi((x) => x + 1);
        _registar.subs.add(f);
        _registar.subs.forEach((fn) => fn());
        return () => {
            _registar.lista = _registar.lista.filter((x) => x !== id.current);
            _registar.subs.delete(f);
            _registar.subs.forEach((fn) => fn());
        };
    }, []);
    return _registar.lista.length === 0 || _registar.lista[0] === id.current;
}

// ── DELJENO + TRAJNO PAMĆENJE RAZGOVORA ─────────────────────────────────────
// Sve instance „AI pomoći" (globalna + lokalne po ekranima) dele JEDNO pamćenje,
// pa razgovor i ono što je ukucano preživljavaju prelazak između kartica, a uz
// localStorage i osvežavanje stranice. („otvoren" se NE pamti kroz osvežavanje —
// posle refresh-a panel je zatvoren, ali je razgovor tu čim ga ponovo otvoriš.)
let _zadnjeIzgovoreno = "";
const _CHAT_KEY = "maropack_aipomoc_chat";
const _chatStore = {
    state: { poruke: [], istorija: [], unos: "", otvoren: false, plan: [], ponisti: [], siri: false, citajNaglas: false },
    subs: new Set(),
    _ucitaj() {
        try {
            const raw = (typeof localStorage !== "undefined") && localStorage.getItem(_CHAT_KEY);
            if (raw) { const s = JSON.parse(raw); if (s && typeof s === "object") this.state = { ...this.state, ...s, otvoren: false }; }
        } catch (e) { }
        try { const la = [...(this.state.poruke || [])].reverse().find((p) => p && p.od === "ai"); _zadnjeIzgovoreno = la ? String(la.tekst || "") : ""; } catch (e) { }
    },
    _sacuvaj() {
        try {
            if (typeof localStorage === "undefined") return;
            const { poruke, istorija, unos, plan, ponisti, siri, citajNaglas } = this.state; // bez `otvoren`
            localStorage.setItem(_CHAT_KEY, JSON.stringify({ poruke, istorija, unos, plan, ponisti, siri, citajNaglas }));
        } catch (e) { }
    },
    set(patch) { this.state = { ...this.state, ...patch }; this._sacuvaj(); this.subs.forEach((f) => { try { f(); } catch (e) { } }); },
};
_chatStore._ucitaj();

export default function AIPomoc({ ekran = "Aplikacija", kontekst = null, naslov = "Pitaj AI", naviguj = null }) {
    const prikazi = useJedinaInstanca();
    // Deljeno + trajno (preko _chatStore) — isti razgovor na svim ekranima.
    const [, _osveziChat] = useState(0);
    useEffect(() => { const f = () => _osveziChat((x) => x + 1); _chatStore.subs.add(f); return () => { _chatStore.subs.delete(f); }; }, []);
    const _s = _chatStore.state;
    const mk = (key) => (v) => _chatStore.set({ [key]: typeof v === "function" ? v(_chatStore.state[key]) : v });
    const otvoren = _s.otvoren, setOtvoren = mk("otvoren");
    const poruke = _s.poruke, setPoruke = mk("poruke");
    const unos = _s.unos, setUnos = mk("unos");
    const ponisti = _s.ponisti, setPonisti = mk("ponisti");
    const siri = _s.siri, setSiri = mk("siri");
    const plan = _s.plan, setPlan = mk("plan");
    const istorija = _s.istorija, setIstorija = mk("istorija");
    const citajNaglas = _s.citajNaglas, setCitajNaglas = mk("citajNaglas");
    // Prolazno (vezano za trenutni zahtev / instancu) — ostaje lokalno
    const [busy, setBusy] = useState(false);
    const [korak, setKorak] = useState("");
    const [prilozi, setPrilozi] = useState([]);
    const [greska, setGreska] = useState("");
    const [slusa, setSlusa] = useState(false);
    const recRef = useRef(null);
    const rucnoStopRef = useRef(false);   // da auto-restart diktiranja zna da li si ti ručno stao
    const dno = useRef(null);

    useEffect(() => { if (otvoren) dno.current?.scrollIntoView({ behavior: "smooth" }); }, [poruke, plan, busy, otvoren]);

    // 🔊 Čitanje odgovora naglas (besplatan ugrađeni glas). Čita samo poslednji AI odgovor, jednom.
    // Radi samo u prikazanoj instanci (`prikazi`) da se ne izgovori dvaput.
    useEffect(() => {
        if (!prikazi || !citajNaglas || typeof window === "undefined" || !window.speechSynthesis) return;
        const last = poruke[poruke.length - 1];
        if (!last || last.od !== "ai" || !last.tekst) return;
        const tekst = String(last.tekst);
        if (_zadnjeIzgovoreno === tekst) return;
        _zadnjeIzgovoreno = tekst;
        try {
            const u = new SpeechSynthesisUtterance(tekst);
            u.lang = "sr-RS"; u.rate = 1; u.pitch = 1;
            const vs = window.speechSynthesis.getVoices() || [];
            const v = vs.find((x) => /(^|[-_])(sr|hr|bs|sl)([-_]|$)/i.test(x.lang)) || vs.find((x) => /serb|croat|srpsk|hrvats/i.test(x.name));
            if (v) u.voice = v;
            window.speechSynthesis.cancel();
            window.speechSynthesis.speak(u);
        } catch (e) { /* govor nije dostupan */ }
    }, [poruke, citajNaglas, prikazi]);

    // Ugasi govor kad se isključi čitanje ili zatvori panel.
    useEffect(() => {
        if ((!citajNaglas || !otvoren) && typeof window !== "undefined" && window.speechSynthesis) {
            try { window.speechSynthesis.cancel(); } catch (e) { }
        }
    }, [citajNaglas, otvoren]);

    // 🎤 Govor → tekst (besplatno, Web Speech API). Puni polje za unos; ti pregledaš i pošalješ.
    function toggleMic() {
        const SR = typeof window !== "undefined" && (window.SpeechRecognition || window.webkitSpeechRecognition);
        if (!SR) { setGreska("Govor nije podržan u ovom browseru — koristi Chrome."); return; }
        if (slusa) { rucnoStopRef.current = true; try { recRef.current && recRef.current.stop(); } catch (e) { } setSlusa(false); return; }
        try {
            const rec = new SR();
            // continuous = ne prekida posle jedne rečenice (duži diktat ne ispada); maxAlternatives veći = bolji izbor.
            rec.lang = "sr-RS"; rec.interimResults = true; rec.continuous = true; rec.maxAlternatives = 3;
            rucnoStopRef.current = false;
            let bazno = (_chatStore.state.unos || "");
            if (bazno && !/\s$/.test(bazno)) bazno += " ";
            let fin = "";
            rec.onresult = (e) => {
                let interim = "";
                for (let i = e.resultIndex; i < e.results.length; i++) {
                    const t = e.results[i][0].transcript;
                    if (e.results[i].isFinal) fin += t + " "; else interim += t;
                }
                setUnos((bazno + fin + interim).replace(/\s+/g, " ").replace(/^\s+/, ""));
            };
            rec.onerror = (e) => {
                const err = e && e.error;
                if (err === "no-speech" || err === "aborted") return;   // tranzijentno — pusti auto-restart
                if (err === "not-allowed" || err === "service-not-allowed") { rucnoStopRef.current = true; setGreska("Mikrofon je blokiran — dozvoli pristup mikrofonu za ovaj sajt (katanac pored adrese)."); }
                else if (err === "language-not-supported" || err === "network") { rucnoStopRef.current = true; setGreska("Prepoznavanje srpskog je trenutno zakazalo (čest slučaj u Brave) — probaj u Chrome-u ili dozvoli Google servise u Brave."); }
                setSlusa(false);
            };
            // Kad engine stane zbog tišine, a ti nisi ručno prekinuo — nastavi da slušaš (duži diktat bez prekida).
            rec.onend = () => { if (!rucnoStopRef.current) { try { rec.start(); return; } catch (e) { } } setSlusa(false); };
            recRef.current = rec;
            rec.start(); setSlusa(true); setGreska("");
        } catch (e) { setSlusa(false); setGreska("Ne mogu da pokrenem mikrofon."); }
    }

    function citajFajl(file) {
        return new Promise((res, rej) => {
            const r = new FileReader();
            const ime = file.name || "fajl";
            const mime = file.type || "";
            const jePdf = /pdf$/i.test(mime) || /\.pdf$/i.test(ime);
            const jeSlika = /^image\//.test(mime) || /\.(png|jpe?g|webp|gif)$/i.test(ime);
            r.onerror = () => rej(new Error("Ne mogu da pročitam " + ime));
            if (jePdf || jeSlika) {
                r.onload = () => res({ naziv: ime, kind: jePdf ? "pdf" : "image", mime: jeSlika ? (mime || "image/jpeg") : "application/pdf", base64: String(r.result).split(",")[1] });
                r.readAsDataURL(file);
            } else {
                r.onload = () => res({ naziv: ime, kind: "text", tekst: String(r.result) });
                r.readAsText(file);
            }
        });
    }

    async function dodajFajlove(files) {
        const lista = Array.from(files || []);
        if (!lista.length) return;
        setGreska("");
        try {
            const ucitani = await Promise.all(lista.map(citajFajl));
            setPrilozi((p) => [...p, ...ucitani]);
        } catch (e) { setGreska(e.message || String(e)); }
    }

    // Kratak opis onoga što je pokupljeno sa ekrana — da korisnik zna da agent stvarno vidi.
    function sazetakKonteksta() {
        try {
            const k = typeof kontekst === "function" ? kontekst() : kontekst;
            if (!k || typeof k !== "object") return "";
            const delovi = [];
            if (k.naziv) delovi.push(String(k.naziv));
            if (k.kupac) delovi.push(String(k.kupac));
            if (Array.isArray(k.materijali) && k.materijali.length) delovi.push(k.materijali.length + " sloj/a");
            if (Array.isArray(k.slojevi) && k.slojevi.length) delovi.push(k.slojevi.length + " sloj/a");
            if (k.sirina) delovi.push(k.sirina + " mm");
            if (k.marza) delovi.push("marža " + k.marza + "%");
            return delovi.slice(0, 4).join(" · ");
        } catch (e) { return ""; }
    }

    function uzmiKontekst() {
        try { return typeof kontekst === "function" ? kontekst() : kontekst; }
        catch (e) { return null; }
    }

    async function posalji(tekst) {
        const q = (tekst || unos).trim();
        if (!q || busy) return;
        setUnos(""); setGreska(""); setPlan([]);
        const opisP = prilozi.length ? "\n\n[priloženo: " + prilozi.map((f) => f.naziv).join(", ") + "]" : "";
        setPoruke((p) => [...p, { od: "ja", tekst: q + opisP }]);
        setBusy(true);
        try {
            // Kontekst ekrana ide samo uz PRVO pitanje — dalje ga model već zna iz razgovora.
            const pitanje = istorija.length ? q : opisKonteksta(ekran, uzmiKontekst()) + "\n\nPITANJE: " + q;
            const r = await pokreniAgenta(pitanje, istorija, prilozi, setKorak);
            setPrilozi([]);
            setPoruke((p) => [...p, { od: "ai", tekst: r.odgovor, koraci: r.koraci }]);
            setIstorija(r.messages || []);
            if (r.plan?.length) setPlan(r.plan);
            // „OTVORI EKRAN" namera iz AI-ja: ubaci podatke u memoriju (čitači ekrana ih prvo gledaju)
            // i prebaci korisnika na taj ekran, da gleda popunjen templejt/kalkulaciju.
            if (r.navigacija && r.navigacija.page) {
                try { if (r.navigacija.pending_template) window.__MAROPACK_PENDING_TEMPLATE__ = r.navigacija.pending_template; } catch (e) { }
                try { if (r.navigacija.pending_calc) window.__MAROPACK_PENDING_CALC__ = r.navigacija.pending_calc; } catch (e) { }
                try { if (r.navigacija.pending_magacin) window.__MAROPACK_PENDING_MAGACIN__ = r.navigacija.pending_magacin; } catch (e) { }
                try { if (typeof naviguj === "function") naviguj(r.navigacija.page); } catch (e) { }
            }
            // Logovanje korišćenja AI-ja (ko / kada / šta pita / na kom ekranu).
            try {
                let ime = "";
                try { const { data } = await supabase.auth.getUser(); ime = data?.user?.user_metadata?.ime || data?.user?.email || ""; } catch (e) { }
                await supabase.from("ai_koriscenje").insert([{
                    ko_ime: ime || "—",
                    ekran: String(ekran || ""),
                    pitanje: q.slice(0, 2000),
                    duzina_odgovora: (r.odgovor || "").length,
                    broj_koraka: (r.koraci || []).length,
                }]);
            } catch (e) { /* logovanje ne sme da ruši chat */ }
        } catch (e) {
            setGreska(e.message || String(e));
        } finally { setBusy(false); setKorak(""); }
    }

    async function izvrsi() {
        setBusy(true); setGreska("");
        try {
            const r = await potvrdiPlan(plan, istorija);
            setPonisti(r.zaPonistiti || []);
            setPoruke((p) => [...p, { od: "ai", tekst: r.izvrseno.map((x) => (x.ok ? "✓ " : "✗ ") + x.poruka).join("\n") + (r.zakljucak ? "\n\n" + r.zakljucak : "") }]);
            setPlan([]);
            try { window.dispatchEvent(new CustomEvent("maropack:nalozi-changed")); } catch (e) { }
        } catch (e) { setGreska(e.message || String(e)); }
        finally { setBusy(false); }
    }

    if (!prikazi) return null; // već postoji lokalno "Pitaj AI" na ovom ekranu

    if (!otvoren) {
        return (
            <button onClick={() => setOtvoren(true)} title={naslov}
                style={{
                    position: "fixed", right: 22, bottom: 22, zIndex: 9998,
                    background: GRAD_BTN, color: "#fff",
                    border: 0, borderRadius: 999, padding: "11px 17px", fontWeight: 800, fontSize: 13,
                    cursor: "pointer", boxShadow: "0 12px 30px rgba(13,148,136,.4)", fontFamily: "inherit",
                    display: "flex", alignItems: "center", gap: 8,
                }}>
                <span style={{ fontSize: 15 }}>✨</span> {naslov}
            </button>
        );
    }

    return (
        <div style={{
            position: "fixed", right: 0, top: 0, bottom: 0, width: siri ? "min(820px, 100vw)" : "min(460px, 100vw)", zIndex: 9999,
            background: "#fff", borderLeft: "1px solid " + LINE, boxShadow: "-12px 0 32px rgba(15,23,42,.12)",
            display: "flex", flexDirection: "column", fontFamily: "inherit",
        }}>
            <div style={{ background: GRAD, color: "#fff", padding: "15px 16px 14px", position: "relative", overflow: "hidden" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 11 }}>
                    <div style={{ width: 40, height: 40, borderRadius: 13, background: "rgba(255,255,255,.18)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 20, boxShadow: "inset 0 0 0 1px rgba(255,255,255,.25)" }}>✨</div>
                    <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 900, fontSize: 16.5, letterSpacing: .2 }}>AI Pomoćnik</div>
                        <div style={{ fontSize: 11.5, color: "#d1fae5" }}>Reci šta treba — uradiću, uz tvoju potvrdu.</div>
                    </div>
                    <div style={{ marginLeft: "auto", display: "flex", gap: 7 }}>
                        <button onClick={() => setCitajNaglas(!citajNaglas)} title={citajNaglas ? "Isključi čitanje naglas" : "Čitaj odgovore naglas"}
                            style={{ ...btn, background: citajNaglas ? "#fff" : "rgba(255,255,255,.16)", color: citajNaglas ? TEAL_D : "#fff", padding: "8px 11px", borderRadius: 10 }}>🔊</button>
                        <button onClick={() => setSiri(!siri)} title={siri ? "Suzi" : "Proširi"}
                            style={{ ...btn, background: "rgba(255,255,255,.16)", color: "#fff", padding: "8px 11px", borderRadius: 10 }}>{siri ? "⤡" : "⤢"}</button>
                        <button onClick={() => setOtvoren(false)} title="Zatvori" style={{ ...btn, background: "rgba(255,255,255,.16)", color: "#fff", padding: "8px 12px", borderRadius: 10 }}>✕</button>
                    </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 12, background: "rgba(255,255,255,.14)", border: "1px solid rgba(255,255,255,.2)", borderRadius: 11, padding: "8px 11px", fontSize: 12, fontWeight: 700 }}>
                    <span style={{ width: 8, height: 8, borderRadius: "50%", background: "#4ade80", boxShadow: "0 0 0 3px rgba(74,222,128,.3)" }} />
                    <span>Vidim ekran: <span style={{ color: "#d1fae5", fontWeight: 600 }}>{ekran}{sazetakKonteksta() ? " · " + sazetakKonteksta() : ""}</span></span>
                </div>
            </div>

            <div style={{ flex: 1, overflowY: "auto", padding: 14, background: "#f8fafc" }}>
                {!poruke.length && (
                    <div>
                        <div style={{ color: MUT, fontSize: 12.5, lineHeight: 1.6, marginBottom: 12 }}>
                            Pitaj u vezi sa ovim ekranom. Sve što menja podatke prvo ti pokažem na potvrdu.
                        </div>
                        <div style={{ display: "grid", gap: 7 }}>
                            {(ekran.indexOf("Kalkulacija") === 0
                                ? ["Je li ova marža realna za ovog kupca?", "Koliko materijala mi treba za ovu količinu?", "Imam li taj materijal na stanju?", "Sačuvaj ovu kalkulaciju"]
                                : ekran.indexOf("Magacin") === 0
                                    ? ["Šta mi je najstarije na stanju?", "Priložiću pakcing listu — pripremi rolne za unos", "Predloži formatiranje za 460 mm", "Ima li spoj rolna za PET//LDPE?"]
                                    : ["Da li mi ova struktura odgovara za masnu hranu?", "Koliko materijala treba za 20.000 m?", "Imam li sve slojeve na stanju?", "Sačuvaj ovaj templejt"]
                            ).map((x) => (
                                <button key={x} onClick={() => posalji(x)} disabled={busy}
                                    style={{ textAlign: "left", background: "#fff", border: "1px solid " + LINE, borderRadius: 12, padding: "10px 12px", fontSize: 12.5, fontWeight: 700, color: "#334155", cursor: "pointer", fontFamily: "inherit", boxShadow: "0 2px 8px rgba(15,23,42,.05)" }}>
                                    {x}
                                </button>
                            ))}
                        </div>
                    </div>
                )}
                {poruke.map((p, i) => (
                    <div key={i} style={{ display: "flex", gap: 9, alignItems: "flex-start", justifyContent: p.od === "ja" ? "flex-end" : "flex-start", marginBottom: 12 }}>
                        {p.od !== "ja" && <div style={{ width: 30, height: 30, borderRadius: 9, flex: "0 0 30px", background: GRAD_BTN, display: "flex", alignItems: "center", justifyContent: "center", color: "#fff", fontSize: 15, marginTop: 1 }}>✨</div>}
                        <div style={{
                            maxWidth: p.od === "ja" ? "85%" : "90%", padding: "11px 14px",
                            borderRadius: p.od === "ja" ? "15px 15px 5px 15px" : "15px 15px 15px 5px",
                            fontSize: 13.5, lineHeight: 1.6, whiteSpace: p.od === "ja" ? "pre-wrap" : "normal", wordBreak: "break-word",
                            background: p.od === "ja" ? GRAD_BTN : "#fff", color: p.od === "ja" ? "#fff" : INK,
                            border: p.od === "ja" ? "none" : "1px solid " + LINE,
                            boxShadow: "0 2px 10px rgba(15,23,42,.06)",
                        }}>
                            {p.od === "ja" ? p.tekst : <MozdaSazeto tekst={p.tekst} />}
                            {p.od !== "ja" && (
                                <div style={{ marginTop: 8, display: "flex", justifyContent: "flex-end" }}><Kopiraj tekst={p.tekst} /></div>
                            )}
                            {!!(p.koraci && p.koraci.length) && (
                                <div style={{ marginTop: 8, paddingTop: 7, borderTop: "1px solid " + LINE, fontSize: 10.5, color: MUT }}>
                                    Proverio: {p.koraci.map((k) => k.alat).join(" · ")}
                                </div>
                            )}
                        </div>
                    </div>
                ))}
                {busy && <div style={{ color: MUT, fontSize: 12.5, fontStyle: "italic" }}>{korak || "Agent radi…"}</div>}
                <div ref={dno} />
            </div>

            {ponisti.length > 0 && plan.length === 0 && (
                <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 11, padding: "10px 13px", margin: "0 0 11px", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                    <div style={{ fontSize: 12.5, color: "#7f1d1d" }}>Upisano u bazu. Ako nešto nije kako treba, možeš odmah da vratiš.</div>
                    <button onClick={async () => {
                        if (!window.confirm("Poništiti poslednju radnju? Upisani zapisi će biti obrisani.")) return;
                        setBusy(true);
                        try {
                            const r = await ponistiRadnje(ponisti);
                            setPoruke((p) => [...p, { od: "ai", tekst: r.map((x) => (x.ok ? "↩ " : "✗ ") + x.poruka).join("\n") }]);
                            setPonisti([]);
                            try { window.dispatchEvent(new CustomEvent("maropack:nalozi-changed")); } catch (e) { }
                        } catch (e) { setGreska(e.message || String(e)); }
                        finally { setBusy(false); }
                    }} disabled={busy} style={{ ...btn, background: "#fff", color: "#b91c1c", border: "1px solid #fecaca", fontSize: 12.5, padding: "7px 13px" }}>
                        Poništi poslednju radnju
                    </button>
                </div>
            )}
            {plan.length > 0 && (
                <div style={{ background: "#fffbeb", borderTop: "1px solid #fbbf24", padding: 14 }}>
                    <div style={{ fontWeight: 900, color: "#92400e", fontSize: 12, marginBottom: 8 }}>ČEKA POTVRDU — menja podatke</div>
                    {plan.map((s, i) => (
                        <div key={i} style={{ background: "#fff", border: "1px solid #fde68a", borderRadius: 9, padding: "9px 11px", fontSize: 13, marginBottom: 6 }}>
                            <b style={{ color: "#b45309", marginRight: 6 }}>{i + 1}.</b>{s.opis}
                            <DetaljiPlana stavka={s} />
                        </div>
                    ))}
                    <div style={{ display: "flex", gap: 8, marginTop: 9 }}>
                        <button onClick={izvrsi} disabled={busy} style={{ ...btn, background: "#16a34a", color: "#fff", opacity: busy ? .6 : 1 }}>
                            {busy ? "Izvršavam…" : "Potvrdi i izvrši"}
                        </button>
                        <button onClick={() => { setPlan([]); setPoruke((p) => [...p, { od: "ai", tekst: "Otkazano — ništa nije promenjeno." }]); }}
                            disabled={busy} style={{ ...btn, background: "#fff", color: "#b91c1c", border: "1px solid #fecaca" }}>Otkaži</button>
                    </div>
                </div>
            )}

            {greska && <div style={{ background: "#fef2f2", borderTop: "1px solid #fecaca", color: "#b91c1c", padding: "10px 14px", fontSize: 12.5 }}>{greska}</div>}

            <div style={{ borderTop: "1px solid " + LINE, padding: 12, background: "#fff" }}>
                {prilozi.length > 0 && (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 9 }}>
                        {prilozi.map((f, i) => (
                            <span key={i} style={{ display: "inline-flex", alignItems: "center", gap: 6, background: "#eff6ff", border: "1px solid #bfdbfe", color: PLAVA, borderRadius: 8, padding: "4px 9px", fontSize: 11.5, fontWeight: 700 }}>
                                {f.naziv}
                                <button onClick={() => setPrilozi((p) => p.filter((_, k) => k !== i))}
                                    style={{ border: 0, background: "transparent", color: PLAVA, cursor: "pointer", fontWeight: 900, fontSize: 13, lineHeight: 1, padding: 0 }}>×</button>
                            </span>
                        ))}
                    </div>
                )}
                <div style={{ border: "1.5px solid " + LINE, borderRadius: 16, padding: "8px 8px 8px 14px", display: "flex", alignItems: "flex-end", gap: 8, background: "#fff" }}>
                    <textarea value={unos} onChange={(e) => setUnos(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); posalji(); } }}
                        rows={1} placeholder="Pitaj ili reci šta da uradim…"
                        style={{ flex: 1, border: "none", outline: "none", resize: "none", fontSize: 13.5, lineHeight: 1.45, maxHeight: 92, overflowY: "auto", padding: "6px 0", background: "transparent", color: INK, fontFamily: "inherit" }} />
                    <label title="Dodaj PDF / sliku" style={{ height: 38, minWidth: 38, flex: "0 0 38px", borderRadius: 11, cursor: "pointer", fontSize: 17, display: "flex", alignItems: "center", justifyContent: "center", background: "#f1f5f9", color: "#334155" }}>
                        ＋
                        <input type="file" multiple accept=".pdf,.csv,.txt,image/*" style={{ display: "none" }}
                            onChange={(e) => { dodajFajlove(e.target.files); e.target.value = ""; }} />
                    </label>
                    <button onClick={toggleMic} title={slusa ? "Zaustavi diktiranje" : "Govori (diktiraj pitanje)"}
                        style={{ height: 38, minWidth: 38, flex: "0 0 38px", borderRadius: 11, border: "none", cursor: "pointer", fontSize: 15, display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "inherit", background: slusa ? "#ef4444" : "#fef2f2", color: slusa ? "#fff" : "#dc2626" }}>{slusa ? "⏹" : "🎤"}</button>
                    <button onClick={() => posalji()} disabled={busy || !unos.trim()} title="Pošalji"
                        style={{ height: 38, minWidth: 38, flex: "0 0 38px", borderRadius: 11, border: "none", cursor: "pointer", fontSize: 15, display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "inherit", background: GRAD_BTN, color: "#fff", opacity: busy || !unos.trim() ? .5 : 1 }}>➤</button>
                </div>
                <div style={{ marginTop: 8, fontSize: 11, color: "#94a3b8", fontWeight: 600, textAlign: "center" }}>{slusa ? "🎤 Slušam… govori pa zastani" : "Izmene uvek tražim na potvrdu · Enter šalje"}</div>
            </div>
        </div>
    );
}
