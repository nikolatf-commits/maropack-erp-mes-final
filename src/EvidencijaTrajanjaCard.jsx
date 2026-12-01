import React from "react";

// Samostalna kartica „Evidencija trajanja naloga".
// Prima `t` = jedan nalog iz buildTrajanjePoNalogu(...) (dashboardShared.js):
//   { nalog, proizvod, kupac, ops:[{faza,masina,radnik,start,stop,brutoMin,zastojMin,netoMin,zastoji[],uradjeno,...}],
//     firstStart, lastStop, kalendarMin, zastojMin, netoMin, brojFaza, sveZavrseno }
// Nema spoljnih zavisnosti osim React-a (da radi iz bilo kog foldera).

function fmtTrajanje(min) {
    const m = Math.max(0, Math.round(Number(min) || 0));
    const h = Math.floor(m / 60), r = m % 60;
    return h > 0 ? `${h}h ${String(r).padStart(2, "0")}m` : `${r}m`;
}
function fmtDT(d) {
    if (!d) return "—";
    try { const x = new Date(d); if (isNaN(x)) return "—"; return x.toLocaleDateString("sr-RS", { day: "2-digit", month: "2-digit" }) + " " + x.toLocaleTimeString("sr-RS", { hour: "2-digit", minute: "2-digit" }); } catch (e) { return "—"; }
}
function fmtBroj(v, suf) {
    const n = Number(v); if (!isFinite(n) || n === 0) return "—";
    return n.toLocaleString("sr-RS", { maximumFractionDigits: 2 }) + (suf ? " " + suf : "");
}

export default function EvidencijaTrajanjaCard({ t, naslov = "⏱️ Evidencija trajanja naloga" }) {
    if (!t || !Array.isArray(t.ops) || t.ops.length === 0) {
        return <div style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 14, padding: 16, color: "#64748b", fontWeight: 700 }}>
            {naslov}: nema evidencije trajanja za ovaj nalog (pojavi se čim se operacije rade preko QR-a: START → ZAVRŠI).
        </div>;
    }
    const th = { textAlign: "left", padding: "8px 9px", fontSize: 10, textTransform: "uppercase", color: "#475569", fontWeight: 800, borderBottom: "1px solid #e2e8f0", background: "#f1f5f9", whiteSpace: "nowrap" };
    const td = { padding: "8px 9px", borderBottom: "1px solid #f1f5f9", fontWeight: 600, fontSize: 12.5, verticalAlign: "top", whiteSpace: "nowrap" };
    const net = { background: "#f0fdf4", color: "#15803d", border: "1px solid #86efac", borderRadius: 7, padding: "1px 7px", fontWeight: 800, fontSize: 11.5 };
    const amb = { color: "#b45309", fontWeight: 800 };
    const topTot = { borderTop: "2px solid #0f172a", fontWeight: 900 };

    return (
        <div style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 14, padding: 16 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 12 }}>
                <div style={{ fontSize: 16, fontWeight: 900 }}>{naslov}</div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <span style={{ background: "#eff6ff", border: "1px solid #bfdbfe", color: "#1d4ed8", borderRadius: 10, padding: "6px 10px", fontSize: 12.5, fontWeight: 800 }}>Kalendarsko: <b>{fmtTrajanje(t.kalendarMin)}</b></span>
                    <span style={{ background: "#f0fdf4", border: "1px solid #86efac", color: "#15803d", borderRadius: 10, padding: "6px 10px", fontSize: 12.5, fontWeight: 800 }}>Neto rad: <b>{fmtTrajanje(t.netoMin)}</b></span>
                    <span style={{ background: "#fffbeb", border: "1px solid #fde68a", color: "#b45309", borderRadius: 10, padding: "6px 10px", fontSize: 12.5, fontWeight: 800 }}>Zastoji: <b>{fmtTrajanje(t.zastojMin)}</b></span>
                </div>
            </div>

            <div style={{ fontSize: 12, fontWeight: 900, color: "#475569", margin: "2px 0 8px" }}>Vreme po operaciji</div>
            <div style={{ overflowX: "auto", border: "1px solid #e2e8f0", borderRadius: 10 }}>
                <table style={{ width: "100%", borderCollapse: "collapse" }}>
                    <thead><tr>{["Operacija", "Mašina / Radnik", "Start", "Stop", "Bruto", "Zastoji", "Neto"].map((h) => <th key={h} style={th}>{h}</th>)}</tr></thead>
                    <tbody>
                        {t.ops.map((o, j) => (
                            <React.Fragment key={o.id || j}>
                                <tr>
                                    <td style={{ ...td, fontWeight: 900 }}>{o.faza}</td>
                                    <td style={td}>{o.masina ? "🏭 " + o.masina : "Magacin"}{o.radnik ? <div style={{ fontSize: 11, color: "#94a3b8" }}>{o.radnik}</div> : null}</td>
                                    <td style={td}>{fmtDT(o.start)}</td>
                                    <td style={td}>{o.stop ? fmtDT(o.stop) : <span style={amb}>u toku</span>}</td>
                                    <td style={td}>{fmtTrajanje(o.brutoMin)}</td>
                                    <td style={{ ...td, ...(o.zastojMin ? amb : {}) }}>{o.zastojMin ? fmtTrajanje(o.zastojMin) : "—"}</td>
                                    <td style={td}><span style={net}>{fmtTrajanje(o.netoMin)}</span></td>
                                </tr>
                                {(o.zastoji || []).map((z, k) => (
                                    <tr key={"z" + k}><td style={{ ...td, borderBottom: "1px dashed #e2e8f0" }}></td><td colSpan={6} style={{ ...td, borderBottom: "1px dashed #e2e8f0", fontWeight: 600, color: "#b45309", whiteSpace: "normal" }}>⏸ {z.kategorija || "Zastoj"}{z.razlog ? " · " + z.razlog : ""} · {fmtDT(z.start)} → {z.stop ? fmtDT(z.stop) : "…"} · <b>{fmtTrajanje(z.min)}</b></td></tr>
                                ))}
                            </React.Fragment>
                        ))}
                        <tr>
                            <td style={{ ...td, ...topTot }}>UKUPNO</td>
                            <td style={{ ...td, ...topTot }}></td>
                            <td style={{ ...td, ...topTot }}>{fmtDT(t.firstStart)}</td>
                            <td style={{ ...td, ...topTot }}>{fmtDT(t.lastStop)}</td>
                            <td style={{ ...td, ...topTot }}>{fmtTrajanje(t.kalendarMin)}</td>
                            <td style={{ ...td, ...topTot, ...amb }}>{fmtTrajanje(t.zastojMin)}</td>
                            <td style={{ ...td, ...topTot, color: "#15803d" }}>{fmtTrajanje(t.netoMin)}</td>
                        </tr>
                    </tbody>
                </table>
            </div>

            <div style={{ fontSize: 12, fontWeight: 900, color: "#475569", margin: "14px 0 8px" }}>Učinak po operaciji</div>
            <div style={{ overflowX: "auto", border: "1px solid #e2e8f0", borderRadius: 10 }}>
                <table style={{ width: "100%", borderCollapse: "collapse" }}>
                    <thead><tr>{["Operacija", "Urađeno", "Škart"].map((h) => <th key={h} style={th}>{h}</th>)}</tr></thead>
                    <tbody>
                        {t.ops.map((o, j) => (
                            <tr key={"u" + (o.id || j)}>
                                <td style={{ ...td, fontWeight: 900 }}>{o.faza}</td>
                                <td style={td}>{fmtBroj(o.uradjeno, o.uradjeno_jed || "")}</td>
                                <td style={{ ...td, color: "#b45309", fontWeight: 800 }}>{fmtBroj(o.skart, o.skart_jed || "")}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            <div style={{ fontSize: 10.5, color: "#94a3b8", marginTop: 8 }}>Kalendarsko = od prvog START-a do poslednjeg ZAVRŠI-a · Neto = bruto − zastoji · izvor: operativni_nalozi, nalog_zastoji, rad_sesije.</div>
        </div>
    );
}
