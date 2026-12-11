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

    const filtrirani = useMemo(() => {
        const s = q.trim().toLowerCase();
        if (!s) return lista.slice(0, 50);
        return lista.filter(n => [n.broj_naloga, n.kupac, n.proizvod, n.naziv].filter(Boolean).join(" ").toLowerCase().includes(s)).slice(0, 50);
    }, [lista, q]);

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
            const porKg = porM * (sirina / 1000) * gsum / 1000;               // kg materijala (ceo)
            const skartPct = izvuciSkartPct(full);
            const potrM = porM * (1 + skartPct / 100);
            const potrKg = porKg * (1 + skartPct / 100);

            // UTROŠENO — iz povrata (stara − nova metraža) + cele iskorišćene rolne
            let pov = [];
            if (broj) {
                let rp = await supabase.from("povrati_magacin").select("*").eq("nalog_ref", broj);
                if ((!rp.data || !rp.data.length)) { const rp2 = await supabase.from("povrati_magacin").select("*").ilike("nalog_ref", broj + "%"); if (rp2.data) rp = rp2; }
                pov = rp.data || [];
            }
            let iskRolne = [];
            if (broj) {
                const rm = await supabase.from("magacin").select("br_rolne, sirina, vrsta, oznaka_materijala, oznaka, metraza, metraza_ost, kg_neto, kg, status, dodeljeno_nalogu")
                    .ilike("dodeljeno_nalogu", "%" + broj + "%");
                iskRolne = (rm.data || []).filter(r => /iskoris|iskorišć/i.test(String(r.status || "")));
            }

            // rolne (spoj povrata + cele iskorišćene)
            const rolne = [];
            pov.forEach(p => rolne.push({
                br: p.br_rolne || p.qr || "—",
                sirina: n2(p.sirina) || sirina,
                mat: [p.vrsta, p.oznaka].filter(Boolean).join(" ") || imeMaterijala(full),
                m: n2(p.potroseno_m),
                kg: n2(p.potroseno_kg),
                ostatak: n2(p.metri) > 0 ? (fmt(p.metri) + " m vraćeno") : "—",
                izvor: "povrat",
            }));
            iskRolne.forEach(r => rolne.push({
                br: r.br_rolne || "—",
                sirina: n2(r.sirina) || sirina,
                mat: [r.vrsta, r.oznaka_materijala || r.oznaka].filter(Boolean).join(" ") || imeMaterijala(full),
                m: n2(r.metraza) || n2(r.metraza_ost),
                kg: n2(r.kg_neto) || n2(r.kg),
                ostatak: "cela iskorišćena",
                izvor: "iskorišćeno",
            }));
            const utroM = rolne.reduce((a, r) => a + r.m, 0);
            const utroKg = rolne.reduce((a, r) => a + r.kg, 0);

            // ŠKART iz QR-a (operativni_nalozi.skart + skart_jed)
            let qrSkartM = 0, qrSkartKg = 0;
            const ro = await supabase.from("operativni_nalozi").select("skart, skart_jed").eq("glavni_nalog_id", full.id);
            (ro.data || []).forEach(o => {
                const v = n2(o.skart); if (!v) return;
                if (String(o.skart_jed || "").toLowerCase() === "kg") qrSkartKg += v; else qrSkartM += v;
            });
            // preračun QR škarta u drugu jedinicu (za prikaz)
            const kgPoM = sirina > 0 && gsum > 0 ? (sirina / 1000) * gsum / 1000 : 0;
            if (qrSkartM && !qrSkartKg && kgPoM) qrSkartKg = qrSkartM * kgPoM;
            if (qrSkartKg && !qrSkartM && kgPoM) qrSkartM = qrSkartKg / kgPoM;

            // OTPAD = utrošeno − poručeno
            const otpadKg = utroKg - porKg;
            const otpadM = utroM - porM;
            const otpadPct = porKg > 0 ? (otpadKg / porKg) * 100 : (porM > 0 ? (otpadM / porM) * 100 : 0);

            // po širini
            const poSirini = {};
            rolne.forEach(r => {
                const k = String(Math.round(r.sirina) || sirina);
                if (!poSirini[k]) poSirini[k] = { sirina: k, m: 0, kg: 0 };
                poSirini[k].m += r.m; poSirini[k].kg += r.kg;
            });

            setDet({
                broj, kupac: full.kupac || "", proizvod: full.proizvod || full.naziv || "", mat: imeMaterijala(full),
                sirina, skartPct,
                porM, porKg, potrM, potrKg, utroM, utroKg,
                otpadM, otpadKg, otpadPct,
                qrSkartM, qrSkartKg,
                rolne, poSirini: Object.values(poSirini),
                nemaUtroska: !rolne.length,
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
                            Nalog <b>{det.broj}</b>{det.proizvod ? " · " + det.proizvod : ""}{det.kupac ? " · " + det.kupac : ""} &nbsp;·&nbsp; {det.mat} &nbsp;·&nbsp; širina {fmt(det.sirina)} mm
                        </div>

                        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(200px,1fr))", gap: 12, marginBottom: 16 }}>
                            <T tl="Poručeno (materijal, bez škarta)" v={fmt(det.porM)} u="m" sub={fmt(det.porKg, 1) + " kg"} color="#1d4ed8" />
                            <T tl={"Potrebno (sa škartom " + fmt(det.skartPct) + "%)"} v={fmt(det.potrM)} u="m" sub={fmt(det.potrKg, 1) + " kg"} />
                            <T tl="Utrošeno (stvarno sa rolni)" v={fmt(det.utroM)} u="m" sub={fmt(det.utroKg, 1) + " kg · " + det.rolne.length + " rolni"} />
                            <T tl="Otpad (utrošeno − poručeno)" v={(det.otpadKg >= 0 ? "+" : "") + fmt(det.otpadKg, 1)} u="kg"
                                sub={(det.otpadM >= 0 ? "+" : "") + fmt(det.otpadM) + " m · " + fmt(det.otpadPct, 1) + "%"} color={otpBoja} />
                        </div>

                        <div style={{ fontSize: 12.5, padding: "9px 12px", borderRadius: 8, marginBottom: 16, background: prekoracenje ? "#fef2f2" : "#f0fdf4", color: prekoracenje ? "#991b1b" : "#14532d", borderLeft: "4px solid " + otpBoja }}>
                            <b>Stvarni otpad {fmt(det.otpadPct, 1)}%</b> vs planirani škart {fmt(det.skartPct)}% — {prekoracenje ? "probijanje plana" : "u okviru plana"}.
                            {(det.qrSkartM || det.qrSkartKg) ? <> &nbsp;·&nbsp; prijavljeni škart (QR): {fmt(det.qrSkartKg, 1)} kg / {fmt(det.qrSkartM)} m.</> : <> &nbsp;·&nbsp; QR škart nije prijavljen.</>}
                        </div>

                        <div style={{ fontSize: 12, fontWeight: 900, color: "#334155", textTransform: "uppercase", letterSpacing: ".3px", margin: "4px 0 6px" }}>Rolne korišćene na nalogu</div>
                        {det.nemaUtroska
                            ? <div style={{ padding: 16, color: "#b45309", background: "#fff7ed", borderRadius: 8, fontWeight: 700, fontSize: 12.5 }}>Nema zabeležene potrošnje (povrata ni iskorišćenih rolni) za ovaj nalog.</div>
                            : (
                                <div style={{ overflowX: "auto" }}>
                                    <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
                                        <thead><tr style={{ background: "#1d4ed80f", color: "#1d4ed8" }}>
                                            {["Br. rolne", "Vrsta / oznaka", "Širina", "Uzeto m", "Uzeto kg", "Povrat / ostatak"].map((h, i) =>
                                                <th key={i} style={{ textAlign: i < 2 ? "left" : "center", padding: "7px 8px", fontSize: 10, fontWeight: 800, textTransform: "uppercase", borderBottom: "1px solid #e6eaf0" }}>{h}</th>)}
                                        </tr></thead>
                                        <tbody>
                                            {det.rolne.map((r, i) => (
                                                <tr key={i} style={{ borderTop: "1px solid #eef1f5" }}>
                                                    <td style={{ padding: "7px 8px", fontWeight: 700 }}>{r.br}</td>
                                                    <td style={{ padding: "7px 8px" }}>{r.mat}</td>
                                                    <td style={{ padding: "7px 8px", textAlign: "center" }}>{fmt(r.sirina)} mm</td>
                                                    <td style={{ padding: "7px 8px", textAlign: "center" }}>{fmt(r.m)}</td>
                                                    <td style={{ padding: "7px 8px", textAlign: "center" }}>{fmt(r.kg, 1)}</td>
                                                    <td style={{ padding: "7px 8px", textAlign: "center", color: "#64748b" }}>{r.ostatak}</td>
                                                </tr>
                                            ))}
                                            <tr style={{ borderTop: "2px solid #c7d7f5", background: "#eef4ff", fontWeight: 900, color: "#1e3a8a" }}>
                                                <td colSpan={3} style={{ padding: "7px 8px", textAlign: "right" }}>UKUPNO UTROŠENO</td>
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
