import React, { useState, useEffect, useMemo } from "react";
import { supabase } from "../supabase.js";

// ─────────────────────────────────────────────────────────────────────────
// KARTICA: PRODAJA / CRM
// Vizuelno vođenje lead-ova/kupaca. Iste tabele koje koristi i AI agent:
//   prodaja_lead        — lead-ovi (pipeline)
//   prodaja_interakcije — istorija kontakata po lead-u
// AI i ova kartica rade nad istim podacima — šta god jedno upiše, drugo vidi.
// ─────────────────────────────────────────────────────────────────────────

const STATUSI = [
    { k: "nov", l: "Nov", bg: "#e2e8f0", fg: "#334155" },
    { k: "kontaktiran", l: "Kontaktiran", bg: "#dbeafe", fg: "#1d4ed8" },
    { k: "zainteresovan", l: "Zainteresovan", bg: "#fef9c3", fg: "#854d0e" },
    { k: "ponuda_poslata", l: "Ponuda poslata", bg: "#e0e7ff", fg: "#4338ca" },
    { k: "pregovori", l: "Pregovori", bg: "#ffedd5", fg: "#9a3412" },
    { k: "kupac", l: "Kupac", bg: "#dcfce7", fg: "#166534" },
    { k: "odbijen", l: "Odbijen", bg: "#fee2e2", fg: "#991b1b" },
    { k: "mrtav", l: "Mrtav", bg: "#f1f5f9", fg: "#64748b" },
];
const STATUS_MAPA = Object.fromEntries(STATUSI.map((s) => [s.k, s]));

const SEGMENTI = [
    { k: "koverte_trake", l: "Trake za koverte" },
    { k: "ambalaza_hrana", l: "Ambalaža — hrana" },
    { k: "hemija", l: "Kućna hemija" },
    { k: "petfood", l: "Pet food" },
    { k: "kozmetika", l: "Kozmetika" },
    { k: "poljoprivreda", l: "Poljoprivreda" },
    { k: "release_liner", l: "Release liner (etikete/trake)" },
    { k: "ostalo", l: "Ostalo" },
];
const SEGMENT_LBL = Object.fromEntries(SEGMENTI.map((s) => [s.k, s.l]));

const TIPOVI_INTERAKCIJE = ["mejl_poslat", "odgovor", "poziv", "sastanak", "ponuda", "napomena", "status_promena"];

const PRAZAN = {
    firma: "", segment: "", delatnost: "", zemlja: "", grad: "", web: "",
    kontakt_osoba: "", email: "", telefon: "", proizvod_interes: "", izvor: "web",
    potencijal: "", zasto_lead: "", sledeca_akcija: "", sledeca_akcija_datum: "", napomena: "",
};

const danasISO = () => new Date().toISOString().slice(0, 10);
const fmtDatum = (d) => { try { return d ? new Date(d).toLocaleDateString("sr-RS") : ""; } catch (e) { return d || ""; } };

// ── stilovi ──
const polje = { width: "100%", padding: "8px 10px", border: "1px solid #e2e8f0", borderRadius: 8, fontSize: 13, boxSizing: "border-box", fontFamily: "inherit", background: "#fff" };
const lab = { fontSize: 11, fontWeight: 800, color: "#64748b", textTransform: "uppercase", letterSpacing: ".3px", marginBottom: 4, display: "block" };
const dugme = (bg, fg) => ({ padding: "8px 14px", borderRadius: 8, border: "none", background: bg, color: fg || "#fff", fontWeight: 800, fontSize: 12.5, cursor: "pointer" });
const chip = (bg, fg) => ({ display: "inline-block", padding: "3px 9px", borderRadius: 999, background: bg, color: fg, fontSize: 11, fontWeight: 800 });

function StatusBadge({ status }) {
    const s = STATUS_MAPA[status] || STATUS_MAPA.nov;
    return <span style={chip(s.bg, s.fg)}>{s.l}</span>;
}

export default function ProdajaCRM({ operater, msg }) {
    const [lista, setLista] = useState([]);
    const [loading, setLoading] = useState(true);
    const [nemaTabele, setNemaTabele] = useState(false);
    const [form, setForm] = useState(PRAZAN);
    const [formOtvoren, setFormOtvoren] = useState(false);
    const [cuva, setCuva] = useState(false);
    const [fStatus, setFStatus] = useState("sve");
    const [fSegment, setFSegment] = useState("sve");
    const [q, setQ] = useState("");
    const [prosiren, setProsiren] = useState(null);        // id lead-a čija je istorija otvorena
    const [istorija, setIstorija] = useState({});          // { lead_id: [interakcije] }
    const [inter, setInter] = useState({});                // forma za novu interakciju po lead-u

    useEffect(() => { load(); /* eslint-disable-next-line */ }, []);

    function tabelaFali(error) {
        return error && (error.code === "42P01" || /does not exist|relation|schema cache/i.test(error.message || ""));
    }

    async function load() {
        setLoading(true);
        try {
            const { data, error } = await supabase.from("prodaja_lead").select("*").order("id", { ascending: false });
            if (error) {
                if (tabelaFali(error)) { setNemaTabele(true); setLista([]); setLoading(false); return; }
                msg && msg("Greška pri učitavanju lead-ova: " + error.message, "err");
                setLista([]); setLoading(false); return;
            }
            setNemaTabele(false);
            setLista(data || []);
        } catch (e) { setLista([]); }
        setLoading(false);
    }

    const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

    async function dodajLead() {
        if (!form.firma.trim()) { msg && msg("Naziv firme je obavezan.", "err"); return; }
        setCuva(true);
        const red = {
            firma: form.firma.trim(), segment: form.segment || null, delatnost: form.delatnost.trim() || null,
            zemlja: form.zemlja.trim() || null, grad: form.grad.trim() || null, web: form.web.trim() || null,
            kontakt_osoba: form.kontakt_osoba.trim() || null, email: form.email.trim() || null, telefon: form.telefon.trim() || null,
            proizvod_interes: form.proizvod_interes.trim() || null, izvor: form.izvor || "web",
            potencijal: form.potencijal ? Number(form.potencijal) : null, zasto_lead: form.zasto_lead.trim() || null,
            status: "nov", sledeca_akcija: form.sledeca_akcija.trim() || null,
            sledeca_akcija_datum: form.sledeca_akcija_datum || null, napomena: form.napomena.trim() || null,
            kreirao: operater || "", created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        };
        try {
            const { data, error } = await supabase.from("prodaja_lead").insert([red]).select("*").single();
            if (error) { msg && msg("Nije sačuvano: " + error.message, "err"); setCuva(false); return; }
            setLista((l) => [data, ...l]);
            setForm(PRAZAN); setFormOtvoren(false);
            msg && msg("Dodat lead: " + red.firma, "ok");
        } catch (e) { msg && msg("Greška: " + (e.message || e), "err"); }
        setCuva(false);
    }

    async function azuriraj(id, patch) {
        const izmene = { ...patch, updated_at: new Date().toISOString() };
        setLista((l) => l.map((x) => x.id === id ? { ...x, ...izmene } : x));   // optimistično
        try {
            const { error } = await supabase.from("prodaja_lead").update(izmene).eq("id", id);
            if (error) { msg && msg("Nije sačuvano: " + error.message, "err"); load(); }
        } catch (e) { msg && msg("Greška: " + (e.message || e), "err"); load(); }
    }

    async function obrisi(id, firma) {
        if (!window.confirm("Obrisati lead „" + firma + "“? (briše se i istorija kontakata)")) return;
        try {
            const { error } = await supabase.from("prodaja_lead").delete().eq("id", id);
            if (error) { msg && msg("Nije obrisano: " + error.message, "err"); return; }
            setLista((l) => l.filter((x) => x.id !== id));
            msg && msg("Lead obrisan.", "ok");
        } catch (e) { msg && msg("Greška: " + (e.message || e), "err"); }
    }

    async function ucitajIstoriju(lead) {
        if (prosiren === lead.id) { setProsiren(null); return; }
        setProsiren(lead.id);
        if (istorija[lead.id]) return;
        try {
            const { data, error } = await supabase.from("prodaja_interakcije").select("*").eq("lead_id", lead.id).order("id", { ascending: false });
            if (!error) setIstorija((o) => ({ ...o, [lead.id]: data || [] }));
        } catch (e) { }
    }

    async function sacuvajInterakciju(lead) {
        const f = inter[lead.id] || {};
        const tip = f.tip || "napomena";
        const sazetak = (f.sazetak || "").trim();
        if (!sazetak && !f.noviStatus && !f.sledecaAkcija) { msg && msg("Upiši bar sažetak ili promenu.", "err"); return; }
        try {
            await supabase.from("prodaja_interakcije").insert([{
                lead_id: lead.id, firma: lead.firma, tip, sazetak: sazetak || null,
                kreirao: operater || "", datum: new Date().toISOString(), created_at: new Date().toISOString(),
            }]);
            const patch = { poslednji_kontakt: new Date().toISOString() };
            if (f.noviStatus) patch.status = f.noviStatus;
            if (f.sledecaAkcija) patch.sledeca_akcija = f.sledecaAkcija.trim();
            if (f.sledecaDatum) patch.sledeca_akcija_datum = f.sledecaDatum;
            await azuriraj(lead.id, patch);
            setIstorija((o) => ({ ...o, [lead.id]: undefined }));   // nateraj ponovno učitavanje
            setProsiren(lead.id);
            const { data } = await supabase.from("prodaja_interakcije").select("*").eq("lead_id", lead.id).order("id", { ascending: false });
            setIstorija((o) => ({ ...o, [lead.id]: data || [] }));
            setInter((o) => ({ ...o, [lead.id]: {} }));
            msg && msg("Zabeleženo.", "ok");
        } catch (e) { msg && msg("Greška: " + (e.message || e), "err"); }
    }

    // ── izvedeni podaci ──
    const brojPoStatusu = useMemo(() => {
        const m = {}; lista.forEach((r) => { const s = r.status || "nov"; m[s] = (m[s] || 0) + 1; }); return m;
    }, [lista]);

    const danas = danasISO();
    const zaDanas = useMemo(() => lista.filter((r) => !/kupac|odbij|mrtav/i.test(String(r.status)) && r.sledeca_akcija_datum && String(r.sledeca_akcija_datum).slice(0, 10) <= danas).length, [lista, danas]);

    const prikazani = useMemo(() => {
        let r = lista;
        if (fStatus !== "sve") r = r.filter((x) => (x.status || "nov") === fStatus);
        if (fSegment !== "sve") r = r.filter((x) => (x.segment || "") === fSegment);
        const t = q.trim().toLowerCase();
        if (t) r = r.filter((x) => [x.firma, x.kontakt_osoba, x.delatnost, x.email, x.web, x.zemlja, x.proizvod_interes, x.napomena].map((v) => String(v || "").toLowerCase()).join(" ").includes(t));
        return r;
    }, [lista, fStatus, fSegment, q]);

    const setInterF = (id, patch) => setInter((o) => ({ ...o, [id]: { ...(o[id] || {}), ...patch } }));

    if (loading) return <div style={{ padding: 24, color: "#64748b" }}>Učitavam prodaju…</div>;

    if (nemaTabele) return (
        <div style={{ padding: 24 }}>
            <h2 style={{ margin: "0 0 10px" }}>📈 Prodaja / CRM</h2>
            <div style={{ background: "#fef3c7", border: "1px solid #fde68a", color: "#854d0e", padding: 16, borderRadius: 10, fontWeight: 700, maxWidth: 640 }}>
                CRM prodaje još nije postavljen u bazi. Pokreni <b>prodaja_crm_setup.sql</b> u Supabase SQL editoru, pa osveži stranicu.
            </div>
        </div>
    );

    return (
        <div style={{ padding: 18, maxWidth: 1500, margin: "0 auto" }}>
            {/* Zaglavlje */}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12, marginBottom: 14 }}>
                <div>
                    <h2 style={{ margin: 0, fontSize: 22 }}>📈 Prodaja / CRM</h2>
                    <div style={{ fontSize: 13, color: "#64748b", fontWeight: 600, marginTop: 2 }}>
                        Lead-ovi i kupci. {zaDanas > 0 ? <b style={{ color: "#b45309" }}>🔔 {zaDanas} za kontakt danas</b> : "Nema zakazanih akcija za danas."}
                    </div>
                </div>
                <button style={dugme("#1d4ed8")} onClick={() => setFormOtvoren((v) => !v)}>{formOtvoren ? "✕ Zatvori" : "+ Nov lead"}</button>
            </div>

            {/* Forma za nov lead */}
            {formOtvoren && (
                <div style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 12, padding: 16, marginBottom: 16 }}>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 12 }}>
                        <div><label style={lab}>Firma *</label><input style={polje} value={form.firma} onChange={(e) => set("firma", e.target.value)} placeholder="npr. Koverta d.o.o." /></div>
                        <div><label style={lab}>Segment</label>
                            <select style={polje} value={form.segment} onChange={(e) => set("segment", e.target.value)}>
                                <option value="">—</option>
                                {SEGMENTI.map((s) => <option key={s.k} value={s.k}>{s.l}</option>)}
                            </select>
                        </div>
                        <div><label style={lab}>Delatnost</label><input style={polje} value={form.delatnost} onChange={(e) => set("delatnost", e.target.value)} placeholder="čime se bave" /></div>
                        <div><label style={lab}>Zemlja</label><input style={polje} value={form.zemlja} onChange={(e) => set("zemlja", e.target.value)} placeholder="Srbija / Nemačka…" /></div>
                        <div><label style={lab}>Grad</label><input style={polje} value={form.grad} onChange={(e) => set("grad", e.target.value)} /></div>
                        <div><label style={lab}>Sajt</label><input style={polje} value={form.web} onChange={(e) => set("web", e.target.value)} placeholder="www…" /></div>
                        <div><label style={lab}>Kontakt osoba</label><input style={polje} value={form.kontakt_osoba} onChange={(e) => set("kontakt_osoba", e.target.value)} /></div>
                        <div><label style={lab}>Email</label><input style={polje} value={form.email} onChange={(e) => set("email", e.target.value)} /></div>
                        <div><label style={lab}>Telefon</label><input style={polje} value={form.telefon} onChange={(e) => set("telefon", e.target.value)} /></div>
                        <div><label style={lab}>Šta im treba (naš proizvod)</label><input style={polje} value={form.proizvod_interes} onChange={(e) => set("proizvod_interes", e.target.value)} placeholder="folija, kese, trake za koverte…" /></div>
                        <div><label style={lab}>Potencijal (1–5)</label><input type="number" min="1" max="5" style={polje} value={form.potencijal} onChange={(e) => set("potencijal", e.target.value)} /></div>
                        <div><label style={lab}>Izvor</label>
                            <select style={polje} value={form.izvor} onChange={(e) => set("izvor", e.target.value)}>
                                {["web", "uvoz", "preporuka", "sajam", "postojeci_kupac"].map((x) => <option key={x} value={x}>{x}</option>)}
                            </select>
                        </div>
                        <div><label style={lab}>Sledeća akcija</label><input style={polje} value={form.sledeca_akcija} onChange={(e) => set("sledeca_akcija", e.target.value)} placeholder="npr. poslati prvi mejl" /></div>
                        <div><label style={lab}>Datum akcije</label><input type="date" style={polje} value={form.sledeca_akcija_datum} onChange={(e) => set("sledeca_akcija_datum", e.target.value)} /></div>
                    </div>
                    <div style={{ marginTop: 12 }}>
                        <label style={lab}>Zašto je dobar lead / napomena</label>
                        <textarea style={{ ...polje, minHeight: 60, resize: "vertical" }} value={form.zasto_lead} onChange={(e) => set("zasto_lead", e.target.value)} placeholder="obrazloženje, povod za kontakt…" />
                    </div>
                    <div style={{ marginTop: 12, display: "flex", gap: 8 }}>
                        <button style={dugme("#059669")} disabled={cuva} onClick={dodajLead}>{cuva ? "Čuvam…" : "✓ Sačuvaj lead"}</button>
                        <button style={dugme("#e2e8f0", "#334155")} onClick={() => { setForm(PRAZAN); setFormOtvoren(false); }}>Otkaži</button>
                    </div>
                </div>
            )}

            {/* Pipeline traka */}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 14 }}>
                <button onClick={() => setFStatus("sve")} style={{ ...chip(fStatus === "sve" ? "#1d4ed8" : "#f1f5f9", fStatus === "sve" ? "#fff" : "#334155"), cursor: "pointer", border: "none", padding: "7px 12px", fontSize: 12 }}>Sve ({lista.length})</button>
                {STATUSI.map((s) => (
                    <button key={s.k} onClick={() => setFStatus(s.k === fStatus ? "sve" : s.k)}
                        style={{ ...chip(fStatus === s.k ? s.fg : s.bg, fStatus === s.k ? "#fff" : s.fg), cursor: "pointer", border: "none", padding: "7px 12px", fontSize: 12, opacity: (brojPoStatusu[s.k] || 0) ? 1 : 0.5 }}>
                        {s.l} ({brojPoStatusu[s.k] || 0})
                    </button>
                ))}
            </div>

            {/* Filteri */}
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 12, alignItems: "center" }}>
                <input style={{ ...polje, maxWidth: 320 }} placeholder="🔎 traži (firma, kontakt, delatnost…)" value={q} onChange={(e) => setQ(e.target.value)} />
                <select style={{ ...polje, maxWidth: 220 }} value={fSegment} onChange={(e) => setFSegment(e.target.value)}>
                    <option value="sve">Svi segmenti</option>
                    {SEGMENTI.map((s) => <option key={s.k} value={s.k}>{s.l}</option>)}
                </select>
                <span style={{ fontSize: 12.5, color: "#64748b", fontWeight: 700 }}>{prikazani.length} prikazano</span>
            </div>

            {/* Tabela lead-ova */}
            {prikazani.length === 0 ? (
                <div style={{ padding: 24, color: "#64748b", textAlign: "center", background: "#f8fafc", borderRadius: 10 }}>Nema lead-ova za ovaj filter.</div>
            ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {prikazani.map((r) => {
                        const kasni = r.sledeca_akcija_datum && String(r.sledeca_akcija_datum).slice(0, 10) <= danas && !/kupac|odbij|mrtav/i.test(String(r.status));
                        const f = inter[r.id] || {};
                        return (
                            <div key={r.id} style={{ border: "1px solid #e2e8f0", borderRadius: 10, background: "#fff", overflow: "hidden" }}>
                                <div style={{ display: "grid", gridTemplateColumns: "1.6fr 1fr 1.1fr 1.3fr auto", gap: 10, alignItems: "center", padding: "10px 12px" }}>
                                    <div>
                                        <div style={{ fontWeight: 900, fontSize: 14.5 }}>{r.firma}</div>
                                        <div style={{ fontSize: 11.5, color: "#64748b" }}>
                                            {[SEGMENT_LBL[r.segment] || r.segment, [r.grad, r.zemlja].filter(Boolean).join(", ")].filter(Boolean).join(" · ")}
                                            {r.web ? <> · <a href={(/^https?:/.test(r.web) ? r.web : "https://" + r.web)} target="_blank" rel="noreferrer" style={{ color: "#1d4ed8" }}>sajt</a></> : null}
                                        </div>
                                        {r.proizvod_interes ? <div style={{ fontSize: 11.5, color: "#0f766e", marginTop: 2 }}>🎯 {r.proizvod_interes}</div> : null}
                                    </div>
                                    <div style={{ fontSize: 12 }}>
                                        {r.kontakt_osoba ? <div style={{ fontWeight: 700 }}>{r.kontakt_osoba}</div> : null}
                                        {r.email ? <div style={{ color: "#475569" }}>{r.email}</div> : null}
                                        {r.telefon ? <div style={{ color: "#475569" }}>{r.telefon}</div> : null}
                                    </div>
                                    <div>
                                        <select value={r.status || "nov"} onChange={(e) => azuriraj(r.id, { status: e.target.value })}
                                            style={{ ...polje, padding: "6px 8px", fontWeight: 800, color: (STATUS_MAPA[r.status] || STATUS_MAPA.nov).fg, background: (STATUS_MAPA[r.status] || STATUS_MAPA.nov).bg, border: "none" }}>
                                            {STATUSI.map((s) => <option key={s.k} value={s.k}>{s.l}</option>)}
                                        </select>
                                        {r.potencijal ? <div style={{ fontSize: 11, color: "#eab308", marginTop: 3 }}>{"★".repeat(Math.min(5, Number(r.potencijal)))}</div> : null}
                                    </div>
                                    <div style={{ fontSize: 12 }}>
                                        {r.sledeca_akcija ? <div style={{ fontWeight: 700, color: kasni ? "#b91c1c" : "#334155" }}>{r.sledeca_akcija}</div> : <span style={{ color: "#94a3b8" }}>—</span>}
                                        {r.sledeca_akcija_datum ? <div style={{ color: kasni ? "#b91c1c" : "#64748b", fontWeight: kasni ? 800 : 600 }}>{kasni ? "⚠ " : "🗓️ "}{fmtDatum(r.sledeca_akcija_datum)}</div> : null}
                                    </div>
                                    <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
                                        <button title="Zabeleži kontakt / promenu" style={dugme("#0891b2")} onClick={() => ucitajIstoriju(r)}>📝</button>
                                        <button title="Obriši" style={dugme("#fee2e2", "#991b1b")} onClick={() => obrisi(r.id, r.firma)}>🗑</button>
                                    </div>
                                </div>

                                {/* Prošireno: interakcija + istorija */}
                                {prosiren === r.id && (
                                    <div style={{ borderTop: "1px solid #e2e8f0", background: "#f8fafc", padding: 12 }}>
                                        <div style={{ fontWeight: 800, fontSize: 12.5, color: "#0e7490", marginBottom: 8 }}>Zabeleži kontakt / promenu</div>
                                        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px,1fr))", gap: 8, marginBottom: 8 }}>
                                            <div><label style={lab}>Tip</label>
                                                <select style={polje} value={f.tip || "mejl_poslat"} onChange={(e) => setInterF(r.id, { tip: e.target.value })}>
                                                    {TIPOVI_INTERAKCIJE.map((t) => <option key={t} value={t}>{t}</option>)}
                                                </select>
                                            </div>
                                            <div><label style={lab}>Novi status</label>
                                                <select style={polje} value={f.noviStatus || ""} onChange={(e) => setInterF(r.id, { noviStatus: e.target.value })}>
                                                    <option value="">(ne menjaj)</option>
                                                    {STATUSI.map((s) => <option key={s.k} value={s.k}>{s.l}</option>)}
                                                </select>
                                            </div>
                                            <div><label style={lab}>Sledeća akcija</label><input style={polje} value={f.sledecaAkcija || ""} onChange={(e) => setInterF(r.id, { sledecaAkcija: e.target.value })} placeholder="npr. follow-up" /></div>
                                            <div><label style={lab}>Datum</label><input type="date" style={polje} value={f.sledecaDatum || ""} onChange={(e) => setInterF(r.id, { sledecaDatum: e.target.value })} /></div>
                                        </div>
                                        <textarea style={{ ...polje, minHeight: 54, resize: "vertical" }} value={f.sazetak || ""} onChange={(e) => setInterF(r.id, { sazetak: e.target.value })} placeholder="šta je rečeno / urađeno…" />
                                        <div style={{ marginTop: 8, display: "flex", gap: 8 }}>
                                            <button style={dugme("#059669")} onClick={() => sacuvajInterakciju(r)}>✓ Zabeleži</button>
                                            <button style={dugme("#e2e8f0", "#334155")} onClick={() => setProsiren(null)}>Zatvori</button>
                                        </div>

                                        {/* Istorija */}
                                        <div style={{ marginTop: 12 }}>
                                            <div style={{ fontWeight: 800, fontSize: 12, color: "#475569", marginBottom: 6 }}>Istorija kontakata</div>
                                            {(istorija[r.id] || []).length === 0 ? (
                                                <div style={{ fontSize: 12, color: "#94a3b8" }}>Još nema zabeleženih kontakata.</div>
                                            ) : (
                                                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                                                    {(istorija[r.id] || []).map((h) => (
                                                        <div key={h.id} style={{ fontSize: 12, background: "#fff", border: "1px solid #e2e8f0", borderRadius: 8, padding: "6px 10px" }}>
                                                            <span style={chip("#e0f2fe", "#075985")}>{h.tip}</span>
                                                            <span style={{ color: "#64748b", marginLeft: 8 }}>{fmtDatum(h.datum || h.created_at)}</span>
                                                            {h.kreirao ? <span style={{ color: "#94a3b8", marginLeft: 8 }}>· {h.kreirao}</span> : null}
                                                            {h.sazetak ? <div style={{ marginTop: 3, color: "#334155" }}>{h.sazetak}</div> : null}
                                                        </div>
                                                    ))}
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}

            <div style={{ marginTop: 16, fontSize: 11.5, color: "#94a3b8" }}>
                Ista baza koju koristi i AI agent — što god ovde upišeš, AI vidi, i obrnuto.
            </div>
        </div>
    );
}
