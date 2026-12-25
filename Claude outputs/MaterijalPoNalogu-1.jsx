import React, { useEffect, useMemo, useState } from "react";
import { supabase } from "../../supabase.js";
import { extraktNalog, gustinaMaterijala, num2 } from "../../utils/nalogMetrika.js";

// ───────────────────────── pomoćne ─────────────────────────
const n2 = (v) => num2(v);
const fmt = (v, d = 0) => (Number(v) || 0).toLocaleString("sr-RS", { minimumFractionDigits: d, maximumFractionDigits: d });

// g/m² jednog sloja (isti model kao štampani nalog / extraktNalog)
function gm2Sloja(l) {
    const g = n2(l.gm2 || l.gsm || l.tezina);
    if (g > 0) return g;
    const deb = n2(l.debljina ?? l.deb ?? l.u);
    if (deb <= 0) return 0;
    const koef = n2(l.koef ?? l.koeficijent);
    if (koef > 0.3) return deb * koef;
    return deb * gustinaMaterijala(l.vrsta || l.materijal || l.material || l.naziv || l.n);
}

function _tpl(full) {
    const par = (full && typeof full.parametri === "object" && full.parametri) || {};
    const res = (full && typeof full.res === "object" && full.res) || {};
    return par.template || res.template || (par.res && par.res.template) || {};
}
function _tip(full) {
    const tpl = _tpl(full);
    return String(full.tip_proizvoda || full.tip || tpl.type || tpl.tip || "folija").toLowerCase();
}
function izvuciSlojeve(full) {
    const tpl = _tpl(full), tip = _tip(full);
    const grana = tpl[tip] || tpl.folija || {};
    const layers = grana.layers || tpl.layers || full.materijali_struktura || full.mats || [];
    return Array.isArray(layers) ? layers : [];
}
// škart % sa naloga (koji je unet: 5, 10...) — ne pretpostavljamo fiksno
function izvuciSkartPct(full) {
    const par = (full && typeof full.parametri === "object" && full.parametri) || {};
    const tpl = _tpl(full), tip = _tip(full);
    const grana = tpl[tip] || tpl.folija || {};
    const cand = n2(par.skart ?? par.skart_pct ?? par.skartPct ?? tpl.folijaSkart ?? tpl.skart ?? grana.skart ?? (grana.rezanje && grana.rezanje.skart));
    return cand > 0 ? cand : 5;
}
function imeMaterijala(full) {
    const sloj = izvuciSlojeve(full)[0] || {};
    return [sloj.vrsta || sloj.materijal || sloj.material, sloj.oznaka || sloj.oznaka_materijala, sloj.debljina ? (sloj.debljina + "µ") : ""]
        .filter(Boolean).join(" ") || "—";
}

// ───────────────────────── komponenta ─────────────────────────
export default function MaterijalPoNalogu({ msg }) {
    const [lista, setLista] = useState([]);
    const [q, setQ] = useState("");
    const [godina, setGodina] = useState(String(new Date().getFullYear()));   // filter po godini — da lista ne bude ogromna
    const [izabranId, setIzabranId] = useState("");
    const [det, setDet] = useState(null);
    const [loading, setLoading] = useState(false);

    // lagana lista naloga za izbor (bez teškog parametri)
    useEffect(() => {
        let ziv = true;
        (async () => {
            let r = await supabase.from("radni_nalozi")
                .select("id, broj_naloga, kupac, proizvod, naziv, created_at")
                .order("created_at", { ascending: false });
            if (r.error) r = await supabase.from("radni_nalozi").select("id, broj_naloga, kupac").order("id", { ascending: false });
            if (ziv && !r.error) setLista(Array.isArray(r.data) ? r.data : []);
        })();
        return () => { ziv = false; };
    }, []);

    // Godina naloga — iz created_at, rezerva iz broja naloga (MP-2026-…).
    const godOf = (n) => {
        try { if (n.created_at) { const y = new Date(n.created_at).getFullYear(); if (y) return String(y); } } catch (e) { }
        const m = String(n.broj_naloga || "").match(/(20\d{2})/); return m ? m[1] : "";
    };
    const godineOpts = useMemo(() => {
        const set = new Set([String(new Date().getFullYear())]);
        lista.forEach(n => { const g = godOf(n); if (g) set.add(g); });
        return Array.from(set).sort((a, b) => b.localeCompare(a));
    }, [lista]);

    const filtrirani = useMemo(() => {
        const s = q.trim().toLowerCase();
        let arr = lista;
        if (godina && godina !== "sve") arr = arr.filter(n => godOf(n) === godina);   // samo izabrana godina
        if (s) arr = arr.filter(n => [n.broj_naloga, n.kupac, n.proizvod, n.naziv].filter(Boolean).join(" ").toLowerCase().includes(s));
        return arr;
    }, [lista, q, godina]);

    async function izaberi(id) {
        setIzabranId(id);
        if (!id) { setDet(null); return; }
        setLoading(true);
        try {
            const { data: full } = await supabase.from("radni_nalozi").select("*").eq("id", id).single();
            if (!full) { setDet(null); setLoading(false); return; }
            const broj = String(full.broj_naloga || full.broj || "").trim();

            // POTREBNO (iz templejta × količina)
            const ex = extraktNalog(full);
            const sirina = n2(ex.sirina) || n2(full.sirina);
            const porM = n2(ex.metriMasine);                                   // materijal m, bez škarta
            const layers = izvuciSlojeve(full);
            const gsum = layers.reduce((a, l) => a + gm2Sloja(l), 0);          // g/m² svih slojeva
            // MATIČNA (materijalna) širina — za kesu „sirina" proizvoda je 0, ali matična širina
            // postoji u templejtu (sirinaMaterijala / idealnaSirinaMaterijala). Nju koristimo za kg,
            // pa kg radi i za kese (kg = matična m × matična širina × g/m²), isto kao folija.
            const _tplO = _tpl(full), _tipO = _tip(full), _granaO = _tplO[_tipO] || _tplO.folija || {};
            const sirMat = sirina || n2(_granaO.sirinaMaterijala) || n2(_tplO.idealnaSirinaMaterijala) || n2(_granaO.idealnaSirinaMaterijala) || 0;
            const porKg = porM * (sirMat / 1000) * gsum / 1000;               // kg materijala (ceo)
            const skartPct = izvuciSkartPct(full);
            const potrM = porM * (1 + skartPct / 100);
            const potrKg = porKg * (1 + skartPct / 100);

            // ROLNE VEZANE ZA NALOG — glavni izvor je materijal_stavke (rezervisano/izdato po rolni).
            const STAVKE_COLS = "rolna_id, br_rolne, sirina, alocirano_m, izdato_m, otpad_m, kg_po_m, sloj, status";
            let stavke = [];
            if (broj) {
                let rs = await supabase.from("materijal_stavke").select(STAVKE_COLS).eq("nalog_ref", broj);
                if (!rs.data || !rs.data.length) { const rs2 = await supabase.from("materijal_stavke").select(STAVKE_COLS).ilike("nalog_ref", broj + "%"); if (rs2.data) rs = rs2; }
                stavke = rs.data || [];
            }
            // detalji rolni iz magacina (po rolna_id)
            // Detalji rolni iz magacina — spajamo i po rolna_id I po br_rolne (jer u materijal_stavke
            // rolna_id ume da bude prazan), a select pada na "*" ako neka kolona fali u šemi.
            const rids = Array.from(new Set(stavke.map(s => s.rolna_id).filter(x => x != null)));
            const brs = Array.from(new Set(stavke.map(s => s.br_rolne).filter(Boolean)));
            const magById = {}, magByBr = {};
            const upisiMag = (arr) => (arr || []).forEach(m => { magById[String(m.id)] = m; if (m.br_rolne) magByBr[String(m.br_rolne)] = m; });
            async function povuciMag(kol, vals) {
                if (!vals.length) return;
                let r = await supabase.from("magacin").select("id, br_rolne, sirina, vrsta, oznaka_materijala, metraza, metraza_ost, kg_neto, kg_bruto, status").in(kol, vals);
                if (r.error) r = await supabase.from("magacin").select("*").in(kol, vals);
                if (!r.error) upisiMag(r.data);
            }
            await povuciMag("id", rids);
            await povuciMag("br_rolne", brs);
            // POVRATI (stvarno potrošeno) — po nalogu, grupisano po rolni
            let pov = [];
            if (broj) {
                const PCOLS = "rolna_id, br_rolne, sirina, vrsta, oznaka, potroseno_m, potroseno_kg, metri";
                let rp = await supabase.from("povrati_magacin").select(PCOLS).eq("nalog_ref", broj);
                if (!rp.data || !rp.data.length) { const rp2 = await supabase.from("povrati_magacin").select(PCOLS).ilike("nalog_ref", broj + "%"); if (rp2.data) rp = rp2; }
                pov = rp.data || [];
            }
            const povById = {};
            pov.forEach(p => { const k = p.rolna_id != null ? String(p.rolna_id) : ("br:" + (p.br_rolne || "")); if (!povById[k]) povById[k] = { m: 0, kg: 0 }; povById[k].m += n2(p.potroseno_m); povById[k].kg += n2(p.potroseno_kg); });

            // agregiraj materijal_stavke po rolni (više slojeva istog naloga može da deli rolnu)
            const poRolni = {};
            stavke.forEach((s, i) => {
                const k = s.rolna_id != null ? String(s.rolna_id) : ("br:" + (s.br_rolne || i));
                if (!poRolni[k]) poRolni[k] = { key: k, rolna_id: s.rolna_id, br: s.br_rolne, sirina: n2(s.sirina), kgPoM: n2(s.kg_po_m), aloc: 0, izd: 0, otp: 0 };
                poRolni[k].aloc += n2(s.alocirano_m); poRolni[k].izd += n2(s.izdato_m); poRolni[k].otp += n2(s.otpad_m);
                if (!poRolni[k].kgPoM) poRolni[k].kgPoM = n2(s.kg_po_m);
            });
            // ako nema materijal_stavke ali ima povrata — prikaži bar povraćene rolne
            if (!Object.keys(poRolni).length && pov.length) {
                pov.forEach((p, i) => { const k = p.rolna_id != null ? String(p.rolna_id) : ("br:" + (p.br_rolne || i)); poRolni[k] = { key: k, rolna_id: p.rolna_id, br: p.br_rolne, sirina: n2(p.sirina), kgPoM: 0, aloc: 0, izd: 0, otp: 0 }; });
            }

            const rolne = Object.keys(poRolni).map(k => {
                const r = poRolni[k];
                const mag = (r.rolna_id != null && magById[String(r.rolna_id)]) || (r.br && magByBr[String(r.br)]) || null;
                const pv = povById[k] || povById["br:" + (r.br || "")] || null;
                const magStatus = mag ? String(mag.status || "").toLowerCase() : "";
                const jeIskoriscena = /iskoris|iskorišć/.test(magStatus);
                // Potrošnja (prioritet): 1) povrat (stara−nova), 2) izdato_m iz ledgera,
                // 3) rolna označena „Iskorišćeno" u magacinu → potrošena JE njena rezervisana količina za ovaj nalog.
                let utro_m, utro_kg, status;
                if (pv && pv.m > 0) { utro_m = pv.m; utro_kg = pv.kg; status = "vraćeno / utrošeno"; }
                else if (r.izd > 0) { utro_m = r.izd; utro_kg = r.izd * (r.kgPoM || 0); status = "izdato"; }
                else if (jeIskoriscena) { utro_m = r.aloc; utro_kg = r.aloc * (r.kgPoM || 0); status = "iskorišćeno"; }
                else { utro_m = 0; utro_kg = 0; status = "rezervisano"; }
                return {
                    br: r.br || (mag && mag.br_rolne) || "—",
                    sirina: r.sirina || (mag && n2(mag.sirina)) || sirina,
                    mat: (mag ? [mag.vrsta, mag.oznaka_materijala || mag.oznaka].filter(Boolean).join(" ") : "") || imeMaterijala(full),
                    rez: r.aloc,
                    rezKg: r.aloc * (r.kgPoM || 0),
                    m: utro_m,
                    kg: utro_kg,
                    status,
                };
            });
            const utroM = rolne.reduce((a, r) => a + r.m, 0);
            const utroKg = rolne.reduce((a, r) => a + r.kg, 0);
            const rezM = rolne.reduce((a, r) => a + r.rez, 0);
            const rezKg = rolne.reduce((a, r) => a + (r.rezKg || 0), 0);
            const imaPotrosnje = utroM > 0 || utroKg > 0;

            // ŠKART iz QR-a (operativni_nalozi.skart + skart_jed)
            let qrSkartM = 0, qrSkartKg = 0;
            const ro = await supabase.from("operativni_nalozi").select("skart, skart_jed").eq("glavni_nalog_id", full.id);
            (ro.data || []).forEach(o => {
                const v = n2(o.skart); if (!v) return;
                if (String(o.skart_jed || "").toLowerCase() === "kg") qrSkartKg += v; else qrSkartM += v;
            });
            const kgPoM = sirMat > 0 && gsum > 0 ? (sirMat / 1000) * gsum / 1000 : 0;
            if (qrSkartM && !qrSkartKg && kgPoM) qrSkartKg = qrSkartM * kgPoM;
            if (qrSkartKg && !qrSkartM && kgPoM) qrSkartM = qrSkartKg / kgPoM;

            // OTPAD = utrošeno − poručeno, ALI ima smisla tek kad je proizvodnja gotova
            // (utrošeno ≥ poručeno). Dok je utrošeno manje → nalog je U TOKU, pa prikazujemo
            // „preostalo do poručenog", ne lažni negativni otpad.
            const zavrsen = imaPotrosnje && utroKg >= porKg - 0.0001;
            const otpadKg = zavrsen ? (utroKg - porKg) : 0;
            const otpadM = zavrsen ? (utroM - porM) : 0;
            const otpadPct = (zavrsen && porKg > 0) ? (otpadKg / porKg) * 100 : 0;
            const preostaloKg = Math.max(0, porKg - utroKg);
            const preostaloM = Math.max(0, porM - utroM);

            // po širini (utrošeno)
            const poSirini = {};
            rolne.forEach(r => {
                const k = String(Math.round(r.sirina) || sirina);
                if (!poSirini[k]) poSirini[k] = { sirina: k, m: 0, kg: 0, rez: 0 };
                poSirini[k].m += r.m; poSirini[k].kg += r.kg; poSirini[k].rez += r.rez;
            });

            setDet({
                broj, kupac: full.kupac || "", proizvod: full.proizvod || full.naziv || "", mat: imeMaterijala(full),
                sirina, sirMat, skartPct,
                porM, porKg, potrM, potrKg, utroM, utroKg, rezM, rezKg, imaPotrosnje, zavrsen,
                otpadM, otpadKg, otpadPct, preostaloKg, preostaloM,
                qrSkartM, qrSkartKg,
                rolne, poSirini: Object.values(poSirini),
                nemaRolni: !rolne.length,
            });
        } catch (e) {
            msg && msg("Greška pri učitavanju materijala naloga: " + (e?.message || e), "err");
            setDet(null);
        }
        setLoading(false);
    }

    return (
        <div>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", marginBottom: 14 }}>
                <select value={godina} onChange={e => setGodina(e.target.value)} title="Godina"
                    style={{ padding: "10px 12px", border: "1px solid #cbd5e1", borderRadius: 10, fontWeight: 800, background: "#f8fafc" }}>
                    {godineOpts.map(g => <option key={g} value={g}>{g}</option>)}
                    <option value="sve">Sve godine</option>
                </select>
                <input value={q} onChange={e => setQ(e.target.value)} placeholder="🔍 Pretraži nalog (broj, kupac, proizvod)…"
                    style={{ flex: 1, minWidth: 220, padding: "10px 12px", border: "1px solid #cbd5e1", borderRadius: 10, fontWeight: 700 }} />
                <select value={izabranId} onChange={e => izaberi(e.target.value)}
                    style={{ minWidth: 260, padding: "10px 12px", border: "1px solid #cbd5e1", borderRadius: 10, fontWeight: 800, background: "#f8fafc" }}>
                    <option value="">— izaberi nalog —</option>
                    {filtrirani.map(n => <option key={n.id} value={n.id}>{(n.broj_naloga || n.id) + " · " + (n.proizvod || n.naziv || "") + (n.kupac ? " · " + n.kupac : "")}</option>)}
                </select>
            </div>

            {loading && <div style={{ padding: 24, textAlign: "center", color: "#64748b", fontWeight: 800 }}>Učitavam…</div>}

            {!loading && !det && <div style={{ padding: 30, textAlign: "center", color: "#94a3b8", fontWeight: 800 }}>Izaberi nalog da vidiš potrebno, utrošeno, rolne i otpad.</div>}

            {!loading && det && (() => {
                const prekoracenje = det.otpadPct > det.skartPct + 0.001;
                const otpBoja = prekoracenje ? "#b91c1c" : "#15803d";
                // Poređenje je pouzdano samo ako je poručeno izračunato (ima širinu i gramažu/kg).
                // Npr. kesa često ima širinu 0 → poručeno kg = 0, pa „otpad" ispadne besmislen (+kg a −m).
                const poredivo = det.porM > 0 && det.porKg > 0;
                const T = ({ tl, v, u, sub, color }) => (
                    <div style={{ border: "1px solid #e6eaf0", borderRadius: 12, padding: "12px 14px", background: "#fbfdff" }}>
                        <div style={{ fontSize: 10.5, fontWeight: 800, textTransform: "uppercase", letterSpacing: ".3px", color: "#64748b" }}>{tl}</div>
                        <div style={{ fontSize: 22, fontWeight: 950, marginTop: 4, color: color || "#0f172a" }}>{v} <span style={{ fontSize: 12, fontWeight: 800, color: "#94a3b8" }}>{u}</span></div>
                        <div style={{ fontSize: 11, color: "#64748b", marginTop: 3 }}>{sub}</div>
                    </div>
                );
                return (
                    <div>
                        <div style={{ fontSize: 13, color: "#334155", fontWeight: 800, marginBottom: 10 }}>
                            Nalog <b>{det.broj}</b>{det.proizvod ? " · " + det.proizvod : ""}{det.kupac ? " · " + det.kupac : ""} &nbsp;·&nbsp; {det.mat} &nbsp;·&nbsp; {det.sirina > 0 ? "širina " + fmt(det.sirina) + " mm" : (det.sirMat > 0 ? "matična širina " + fmt(det.sirMat) + " mm" : "širina —")}
                        </div>

                        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(200px,1fr))", gap: 12, marginBottom: 16 }}>
                            <T tl="Poručeno (materijal, bez škarta)" v={fmt(det.porM)} u="m" sub={det.porKg > 0 ? fmt(det.porKg, 1) + " kg" : "kg nedostupan (nema širine/gramaže)"} color="#1d4ed8" />
                            <T tl={"Potrebno (sa škartom " + fmt(det.skartPct) + "%)"} v={fmt(det.potrM)} u="m" sub={det.potrKg > 0 ? fmt(det.potrKg, 1) + " kg" : "kg nedostupan"} />
                            <T tl="Utrošeno (stvarno sa rolni)" v={det.imaPotrosnje ? fmt(det.utroM) : "0"} u="m"
                                sub={det.imaPotrosnje ? (fmt(det.utroKg, 1) + " kg · " + det.rolne.length + " rolni") : (det.rolne.length ? (det.rolne.length + " rolni rezervisano · još bez potrošnje") : "nema vezanih rolni")} />
                            {!poredivo
                                ? <T tl="Otpad / razlika" v="—" u="" sub="nije uporedivo (nema širine/gramaže za ovaj tip)" color="#94a3b8" />
                                : det.zavrsen
                                    ? <T tl={(det.otpadKg >= 0 ? "Otpad (višak)" : "Manjak") + " vs poručeno"} v={(det.otpadKg >= 0 ? "+" : "") + fmt(det.otpadKg, 1)} u="kg"
                                        sub={(det.otpadM >= 0 ? "+" : "") + fmt(det.otpadM) + " m · " + fmt(det.otpadPct, 1) + "%"} color={otpBoja} />
                                    : det.imaPotrosnje
                                        ? <T tl="Preostalo do poručenog" v={fmt(det.preostaloKg, 1)} u="kg"
                                            sub={fmt(det.preostaloM) + " m · nalog u toku"} color="#1d4ed8" />
                                        : <T tl="Otpad / razlika" v="—" u=""
                                            sub="nalog još nije u potrošnji" color="#94a3b8" />}
                        </div>

                        {!poredivo ? (
                            <div style={{ fontSize: 12.5, padding: "9px 12px", borderRadius: 8, marginBottom: 16, background: "#fff7ed", color: "#9a3412", borderLeft: "4px solid #f59e0b" }}>
                                Za ovaj nalog nema pouzdane <b>poručene količine u kg</b> (širina {fmt(det.sirina)} mm / gramaža nisu dostupne — čest slučaj kod kesa). Zato ne prikazujemo „otpad" (bio bi besmislen). Prikazano je <b>stvarno utrošeno sa rolni: {fmt(det.utroKg, 1)} kg · {fmt(det.utroM)} m</b>{det.rolne.length ? " (" + det.rolne.length + " rolni)" : ""}.
                            </div>
                        ) : det.zavrsen ? (
                            <div style={{ fontSize: 12.5, padding: "9px 12px", borderRadius: 8, marginBottom: 16, background: prekoracenje ? "#fef2f2" : "#f0fdf4", color: prekoracenje ? "#991b1b" : "#14532d", borderLeft: "4px solid " + otpBoja }}>
                                <b>Stvarni otpad {fmt(det.otpadPct, 1)}%</b> vs planirani škart {fmt(det.skartPct)}% — {prekoracenje ? "probijanje plana" : "u okviru plana"}.
                                {(det.qrSkartM || det.qrSkartKg) ? <> &nbsp;·&nbsp; prijavljeni škart (QR): {fmt(det.qrSkartKg, 1)} kg / {fmt(det.qrSkartM)} m.</> : <> &nbsp;·&nbsp; QR škart nije prijavljen.</>}
                            </div>
                        ) : det.imaPotrosnje ? (
                            <div style={{ fontSize: 12.5, padding: "9px 12px", borderRadius: 8, marginBottom: 16, background: "#eff6ff", color: "#1e3a8a", borderLeft: "4px solid #60a5fa" }}>
                                Zabeleženo utrošeno (<b>{fmt(det.utroKg, 1)} kg / {fmt(det.utroM)} m</b>) je manje od poručenog (<b>{fmt(det.porKg, 1)} kg / {fmt(det.porM)} m</b>) — nalog je <b>u toku</b> ili nije sva potrošnja uneta (neizdate rolne, zamena na drugom nalogu…). Otpad se računa tek kad potrošnja dostigne poručeno.
                            </div>
                        ) : (
                            <div style={{ fontSize: 12.5, padding: "9px 12px", borderRadius: 8, marginBottom: 16, background: "#eff6ff", color: "#1e3a8a", borderLeft: "4px solid #60a5fa" }}>
                                Nalog još nema zabeleženu potrošnju (rolne su rezervisane/izdate, ali nema povrata ni iskorišćenih rolni). Otpad će se izračunati čim se uradi povrat ili se rolna zatvori.
                            </div>
                        )}

                        <div style={{ fontSize: 12, fontWeight: 900, color: "#334155", textTransform: "uppercase", letterSpacing: ".3px", margin: "4px 0 6px" }}>Rolne vezane za nalog</div>
                        {det.nemaRolni
                            ? <div style={{ padding: 16, color: "#b45309", background: "#fff7ed", borderRadius: 8, fontWeight: 700, fontSize: 12.5 }}>Nema rolni vezanih za ovaj nalog (ni rezervisanih ni utrošenih). Rolne se vežu u koraku „Materijal za naloge" / rezervacijom.</div>
                            : (
                                <div style={{ overflowX: "auto" }}>
                                    <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
                                        <thead><tr style={{ background: "#1d4ed80f", color: "#1d4ed8" }}>
                                            {["Br. rolne", "Vrsta / oznaka", "Širina", "Rezervisano m", "Rezervisano kg", "Utrošeno m", "Utrošeno kg", "Status"].map((h, i) =>
                                                <th key={i} style={{ textAlign: i < 2 ? "left" : "center", padding: "7px 8px", fontSize: 10, fontWeight: 800, textTransform: "uppercase", borderBottom: "1px solid #e6eaf0" }}>{h}</th>)}
                                        </tr></thead>
                                        <tbody>
                                            {det.rolne.map((r, i) => (
                                                <tr key={i} style={{ borderTop: "1px solid #eef1f5" }}>
                                                    <td style={{ padding: "7px 8px", fontWeight: 700 }}>{r.br}</td>
                                                    <td style={{ padding: "7px 8px" }}>{r.mat}</td>
                                                    <td style={{ padding: "7px 8px", textAlign: "center" }}>{fmt(r.sirina)} mm</td>
                                                    <td style={{ padding: "7px 8px", textAlign: "center" }}>{r.rez ? fmt(r.rez) : "—"}</td>
                                                    <td style={{ padding: "7px 8px", textAlign: "center" }}>{r.rezKg ? fmt(r.rezKg, 1) : "—"}</td>
                                                    <td style={{ padding: "7px 8px", textAlign: "center" }}>{r.m ? fmt(r.m) : "—"}</td>
                                                    <td style={{ padding: "7px 8px", textAlign: "center" }}>{r.kg ? fmt(r.kg, 1) : "—"}</td>
                                                    <td style={{ padding: "7px 8px", textAlign: "center", color: "#64748b" }}>{r.status}</td>
                                                </tr>
                                            ))}
                                            <tr style={{ borderTop: "2px solid #c7d7f5", background: "#eef4ff", fontWeight: 900, color: "#1e3a8a" }}>
                                                <td colSpan={3} style={{ padding: "7px 8px", textAlign: "right" }}>UKUPNO</td>
                                                <td style={{ padding: "7px 8px", textAlign: "center" }}>{fmt(det.rezM)}</td>
                                                <td style={{ padding: "7px 8px", textAlign: "center" }}>{fmt(det.rezKg, 1)}</td>
                                                <td style={{ padding: "7px 8px", textAlign: "center" }}>{fmt(det.utroM)}</td>
                                                <td style={{ padding: "7px 8px", textAlign: "center" }}>{fmt(det.utroKg, 1)}</td>
                                                <td></td>
                                            </tr>
                                        </tbody>
                                    </table>
                                </div>
                            )}

                        {det.poSirini.length > 0 && (
                            <>
                                <div style={{ fontSize: 12, fontWeight: 900, color: "#334155", textTransform: "uppercase", letterSpacing: ".3px", margin: "16px 0 6px" }}>Po širini materijala</div>
                                <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                                    {det.poSirini.map((w, i) => (
                                        <div key={i} style={{ border: "1px solid #e6eaf0", borderRadius: 10, padding: "9px 12px", minWidth: 180, background: "#fff" }}>
                                            <div style={{ fontSize: 10.5, fontWeight: 800, textTransform: "uppercase", color: "#64748b" }}>Širina {w.sirina} mm</div>
                                            <div style={{ fontSize: 16, fontWeight: 950 }}>utrošeno {fmt(w.kg, 1)} kg · {fmt(w.m)} m</div>
                                            <div style={{ fontSize: 11, color: "#64748b" }}>poručeno {fmt(det.porKg, 1)} kg · {fmt(det.porM)} m</div>
                                        </div>
                                    ))}
                                </div>
                            </>
                        )}
                    </div>
                );
            })()}
        </div>
    );
}
