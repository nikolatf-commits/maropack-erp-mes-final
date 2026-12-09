import React, { useEffect, useMemo, useState } from "react";
import { supabase } from "../supabase.js";

const fmtDT = (t) => { try { return new Date(t).toLocaleString("sr-RS"); } catch { return String(t || ""); } };
const ms = (t) => { const v = new Date(t).getTime(); return isNaN(v) ? 0 : v; };
const norm = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");

export default function AIKoriscenje() {
    const [redovi, setRedovi] = useState([]);
    const [odgIzMemorije, setOdgIzMemorije] = useState([]); // iz ai_interakcije (pitanje+odgovor+created_at)
    const [loading, setLoading] = useState(true);
    const [err, setErr] = useState("");
    const [period, setPeriod] = useState("sve"); // sve | 7 | 30
    const [koFilter, setKoFilter] = useState("");
    const [q, setQ] = useState("");
    const [prosiren, setProsiren] = useState({}); // {rowId: true} — otvoren ceo odgovor

    async function load() {
        setLoading(true); setErr("");
        try {
            let query = supabase.from("ai_koriscenje").select("*").order("created_at", { ascending: false }).limit(2000);
            if (period !== "sve") { const d = new Date(); d.setDate(d.getDate() - Number(period)); query = query.gte("created_at", d.toISOString()); }
            const { data, error } = await query;
            if (error) throw error;
            setRedovi(data || []);
        } catch (e) { setErr(e.message || String(e)); }
        // Odgovori iz AI memorije (ai_interakcije) — da ih uparimo sa upitima iz ai_koriscenje.
        try {
            const { data: mem } = await supabase.from("ai_interakcije")
                .select("pitanje, odgovor, created_at").order("created_at", { ascending: false }).limit(2000);
            setOdgIzMemorije(mem || []);
        } catch (e) { /* memorija nije kritična */ }
        setLoading(false);
    }
    useEffect(() => { load(); }, [period]);

    // Indeks odgovora po normalizovanom pitanju → [{odgovor, t}]
    const odgovorIndeks = useMemo(() => {
        const m = {};
        (odgIzMemorije || []).forEach((x) => {
            const k = norm(x.pitanje);
            if (!k || !x.odgovor) return;
            (m[k] = m[k] || []).push({ odgovor: x.odgovor, t: ms(x.created_at) });
        });
        return m;
    }, [odgIzMemorije]);

    // Nađi odgovor za jedan upit:
    //  1) iz samog reda (ako ai_koriscenje ima kolonu „odgovor"),
    //  2) po ISTOM pitanju + najbližem vremenu,
    //  3) fallback: odgovor upisan neposredno POSLE pitanja (do 6 min) — jer se odgovor
    //     snima odmah nakon pitanja, pa je vreme pouzdano i kad se tekst malo razlikuje.
    function nadjiOdgovor(r) {
        if (r.odgovor) return r.odgovor;
        const tr = ms(r.created_at);
        const kand = odgovorIndeks[norm(r.pitanje)];
        if (kand && kand.length) {
            let best = kand[0], bestD = Math.abs(kand[0].t - tr);
            for (const c of kand) { const d = Math.abs(c.t - tr); if (d < bestD) { best = c; bestD = d; } }
            return best.odgovor || "";
        }
        let best = null, bestD = Infinity;
        const WIN = 6 * 60 * 1000;
        for (const x of (odgIzMemorije || [])) {
            if (!x.odgovor) continue;
            const d = ms(x.created_at) - tr;                 // odgovor dolazi posle pitanja
            if (d >= -60000 && d <= WIN && Math.abs(d) < bestD) { best = x; bestD = Math.abs(d); }
        }
        return best ? best.odgovor : "";
    }

    const poKorisniku = useMemo(() => {
        const m = {};
        redovi.forEach((r) => { const k = r.ko_ime || "—"; m[k] = (m[k] || 0) + 1; });
        return Object.entries(m).sort((a, b) => b[1] - a[1]);
    }, [redovi]);

    const filtrirano = useMemo(() => {
        const s = q.trim().toLowerCase();
        return redovi
            .map((r) => ({ ...r, _odgovor: nadjiOdgovor(r) }))
            .filter((r) =>
                (!koFilter || (r.ko_ime || "—") === koFilter) &&
                (!s || [r.pitanje, r.ekran, r.ko_ime, r._odgovor].join(" ").toLowerCase().includes(s))
            );
        // eslint-disable-next-line
    }, [redovi, koFilter, q, odgovorIndeks]);

    const saOdgovorom = useMemo(() => filtrirano.filter((r) => r._odgovor).length, [filtrirano]);

    const card = { background: "#fff", border: "1px solid #e2e8f0", borderRadius: 14, padding: 16, marginBottom: 14 };
    const th = { textAlign: "left", fontSize: 11, textTransform: "uppercase", color: "#64748b", padding: "8px 10px", borderBottom: "1px solid #e2e8f0", fontWeight: 800 };
    const td = { padding: "8px 10px", borderBottom: "1px solid #f1f5f9", fontSize: 13, verticalAlign: "top" };

    return (
        <div style={{ maxWidth: 1180, margin: "0 auto" }}>
            <div style={{ marginBottom: 14 }}>
                <h2 style={{ margin: 0, fontSize: 22, fontWeight: 900 }}>🤖 AI korišćenje</h2>
                <div style={{ color: "#64748b", fontSize: 13, marginTop: 4 }}>Ko koristi „Pitaj AI", koliko puta, šta pita — i šta je AI odgovorio.</div>
            </div>

            <div style={{ display: "flex", gap: 8, marginBottom: 14, flexWrap: "wrap", alignItems: "center" }}>
                {[["sve", "Sve"], ["7", "7 dana"], ["30", "30 dana"]].map(([k, l]) => (
                    <button key={k} onClick={() => setPeriod(k)} style={{ padding: "8px 14px", borderRadius: 9, fontWeight: 800, cursor: "pointer", border: period === k ? "2px solid #1d4ed8" : "1px solid #cbd5e1", background: period === k ? "#eff6ff" : "#fff", color: period === k ? "#1d4ed8" : "#475569" }}>{l}</button>
                ))}
                <button onClick={load} style={{ padding: "8px 14px", borderRadius: 9, fontWeight: 800, cursor: "pointer", border: "1px solid #cbd5e1", background: "#fff" }}>↻ Osveži</button>
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Pretraga (pitanje / odgovor / ekran / ko)..." style={{ flex: 1, minWidth: 200, padding: 9, border: "1px solid #cbd5e1", borderRadius: 9, fontSize: 14 }} />
            </div>

            {err ? <div style={{ ...card, background: "#fef2f2", border: "1px solid #fecaca", color: "#b91c1c", fontWeight: 700 }}>{err}<div style={{ fontSize: 12, marginTop: 6, fontWeight: 400 }}>Ako tabela ne postoji, pokreni SQL <code>ai_koriscenje.sql</code>.</div></div> : null}

            <div style={card}>
                <div style={{ fontWeight: 900, marginBottom: 10, color: "#0f766e" }}>📊 Po korisniku ({redovi.length} upita ukupno)</div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button onClick={() => setKoFilter("")} style={{ padding: "6px 12px", borderRadius: 999, fontWeight: 800, cursor: "pointer", border: !koFilter ? "2px solid #1d4ed8" : "1px solid #cbd5e1", background: !koFilter ? "#eff6ff" : "#fff" }}>Svi</button>
                    {poKorisniku.map(([ime, n]) => (
                        <button key={ime} onClick={() => setKoFilter(ime === koFilter ? "" : ime)} style={{ padding: "6px 12px", borderRadius: 999, fontWeight: 800, cursor: "pointer", border: koFilter === ime ? "2px solid #1d4ed8" : "1px solid #cbd5e1", background: koFilter === ime ? "#eff6ff" : "#f8fafc" }}>
                            👤 {ime} · <b style={{ color: "#1d4ed8" }}>{n}</b>
                        </button>
                    ))}
                    {poKorisniku.length === 0 && !loading && <span style={{ color: "#94a3b8", fontSize: 13 }}>Još nema zabeleženih upita.</span>}
                </div>
            </div>

            <div style={{ ...card, padding: 0, overflow: "hidden" }}>
                <div style={{ padding: "12px 16px", fontWeight: 900, color: "#0f766e", borderBottom: "1px solid #e2e8f0" }}>
                    📝 Upiti {koFilter ? `— ${koFilter}` : ""} ({filtrirano.length}) · <span style={{ color: "#64748b", fontWeight: 700 }}>sa odgovorom: {saOdgovorom}</span>
                </div>
                <div style={{ overflowX: "auto" }}>
                    <table style={{ width: "100%", borderCollapse: "collapse" }}>
                        <thead><tr><th style={th}>Kada</th><th style={th}>Ko</th><th style={th}>Ekran</th><th style={th}>Pitanje</th><th style={th}>Odgovor</th></tr></thead>
                        <tbody>
                            {filtrirano.map((r) => {
                                const otvoren = !!prosiren[r.id];
                                const odg = r._odgovor || "";
                                const kratko = odg.length > 160 ? odg.slice(0, 160) + "…" : odg;
                                return (
                                    <React.Fragment key={r.id}>
                                        <tr>
                                            <td style={{ ...td, whiteSpace: "nowrap", color: "#64748b" }}>{fmtDT(r.created_at)}</td>
                                            <td style={{ ...td, fontWeight: 800, whiteSpace: "nowrap" }}>👤 {r.ko_ime || "—"}</td>
                                            <td style={{ ...td, color: "#7c3aed", fontWeight: 700, whiteSpace: "nowrap" }}>{r.ekran || "—"}</td>
                                            <td style={{ ...td, minWidth: 240 }}>{r.pitanje || "—"}</td>
                                            <td style={{ ...td, minWidth: 260, color: odg ? "#0f172a" : "#94a3b8" }}>
                                                {odg ? (
                                                    <div>
                                                        <div style={{ whiteSpace: otvoren ? "pre-wrap" : "normal" }}>{otvoren ? odg : kratko}</div>
                                                        {odg.length > 160 && (
                                                            <button onClick={() => setProsiren((o) => ({ ...o, [r.id]: !otvoren }))}
                                                                style={{ marginTop: 4, padding: "2px 8px", borderRadius: 7, border: "1px solid #cbd5e1", background: "#f8fafc", cursor: "pointer", fontSize: 11, fontWeight: 800, color: "#1d4ed8" }}>
                                                                {otvoren ? "▲ sakrij" : "▼ ceo odgovor"}
                                                            </button>
                                                        )}
                                                    </div>
                                                ) : "—"}
                                            </td>
                                        </tr>
                                    </React.Fragment>
                                );
                            })}
                            {filtrirano.length === 0 && !loading && <tr><td colSpan={5} style={{ ...td, textAlign: "center", color: "#94a3b8", padding: 24 }}>Nema upita za izabrani filter.</td></tr>}
                        </tbody>
                    </table>
                </div>
                {loading && <div style={{ padding: 20, textAlign: "center", color: "#64748b" }}>Učitavam…</div>}
            </div>

            <div style={{ fontSize: 11.5, color: "#94a3b8", marginTop: 4 }}>
                Odgovori se uzimaju iz kolone „odgovor" (ako je ima u ai_koriscenje) ili iz AI memorije (ai_interakcije), upareni po pitanju i vremenu.
            </div>
        </div>
    );
}
