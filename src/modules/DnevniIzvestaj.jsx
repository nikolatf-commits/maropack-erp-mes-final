import React, { useMemo, useState } from 'react';

// ───────────────────────────── helpers ─────────────────────────────
function n(v) { const x = Number(String(v == null ? 0 : v).replace(/\s/g, '').replace(',', '.')); return Number.isFinite(x) ? x : 0; }
function T(v) { return String(v == null ? '' : v).trim(); }
function zavr(s) { return /^zavr/i.test(T(s)); }
// „u radu" = operacija je započeta a nije završena: status radi / zastoj (pauza-smena) / „u toku"
function uToku(s) { const t = T(s).toLowerCase().trim(); if (/zavr/.test(t)) return false; return /(\bradi\b|zastoj|u ?toku|u_?toku|izrada|proizvodnj)/.test(t); }

function parseD(v) {
    if (!v) return null;
    if (v instanceof Date) return isNaN(v) ? null : v;
    const s = String(v).trim();
    let d = new Date(s);
    if (!isNaN(d)) return d;
    const m = s.match(/(\d{1,2})[.\/-](\d{1,2})[.\/-](\d{2,4})/);
    if (m) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return new Date(+y, +m[2] - 1, +m[1]); }
    return null;
}
function sameDay(v, ref) {
    const d = parseD(v); if (!d) return false;
    return d.getFullYear() === ref.getFullYear() && d.getMonth() === ref.getMonth() && d.getDate() === ref.getDate();
}
function isoDan(d) {
    const dd = d instanceof Date ? d : new Date();
    return dd.getFullYear() + '-' + String(dd.getMonth() + 1).padStart(2, '0') + '-' + String(dd.getDate()).padStart(2, '0');
}
function vreme(v) { const d = parseD(v); if (!d) return ''; return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }

// vreme završetka operacije (isti redosled kao u ostatku sistema)
function compTs(o) { return o.stop_ts || o.end_time || o.zavrseno_ts || o.end_ts || o.updated_at || o.created_at; }
// osnovni broj naloga bez sufiksa operacije (MATERIJAL/ŠTAMPA/...)
function canonBroj(s) {
    return T(s).replace(/\s*[-–]\s*(MATERIJAL|MATERIAL|ŠTAMPA|STAMPA|KAŠIRANJE|KASIRANJE|LAMINIRANJE|LAKIRANJE|PERFORACIJA[_ -]?REZANJE|PERFORACIJA|REZANJE|FORMATIRANJE|KESA|SPULNA|ŠPULNA)\b.*$/i, '').trim();
}

const fmtKol = (obj) => {
    const parts = [];
    Object.keys(obj).forEach((jed) => { if (obj[jed] > 0) parts.push(Math.round(obj[jed]).toLocaleString('sr-RS') + ' ' + jed); });
    return parts.length ? parts.join(' · ') : '0';
};

// ───────────────────────────── UI komadići ─────────────────────────────
function Kpi({ ikona, boja, broj, naslov, pod }) {
    return (
        <div style={{ flex: '1 1 160px', minWidth: 160, background: '#fff', border: '1px solid #e2e8f0', borderTop: '3px solid ' + boja, borderRadius: 12, padding: '14px 16px', boxShadow: '0 1px 2px rgba(0,0,0,.04)' }}>
            <div style={{ fontSize: 22, marginBottom: 4 }}>{ikona}</div>
            <div style={{ fontSize: 26, fontWeight: 800, color: '#0f172a', lineHeight: 1.1 }}>{broj}</div>
            <div style={{ fontSize: 12, fontWeight: 700, color: '#475569', marginTop: 2 }}>{naslov}</div>
            {pod ? <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 3 }}>{pod}</div> : null}
        </div>
    );
}

function Sekcija({ ikona, naslov, boja, prazno, children }) {
    return (
        <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: 0, overflow: 'hidden', boxShadow: '0 1px 2px rgba(0,0,0,.04)' }}>
            <div style={{ padding: '10px 14px', borderBottom: '1px solid #f1f5f9', fontWeight: 800, fontSize: 13, color: boja || '#0f172a', display: 'flex', alignItems: 'center', gap: 8 }}>
                <span>{ikona}</span><span>{naslov}</span>
            </div>
            {prazno
                ? <div style={{ padding: '18px 14px', color: '#94a3b8', fontSize: 13 }}>{prazno}</div>
                : <div style={{ padding: 0 }}>{children}</div>}
        </div>
    );
}

// ───────────────────────────── glavni ekran ─────────────────────────────
export default function DnevniIzvestaj({ db = {} }) {
    const [dan, setDan] = useState(isoDan(new Date()));
    const refDan = useMemo(() => { const d = parseD(dan) || new Date(); d.setHours(0, 0, 0, 0); return d; }, [dan]);
    const danas0 = useMemo(() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }, []);
    const jeDanas = isoDan(refDan) === isoDan(danas0);

    const operacije = useMemo(() => (db.nalozi || []), [db]);        // operativni_nalozi
    const glavni = useMemo(() => (db.master_nalozi || []), [db]);    // radni_nalozi

    // mapiranje operacija po matičnom nalogu
    const opPoNalogu = useMemo(() => {
        const g = {};
        operacije.forEach((o) => {
            const k = canonBroj(o.broj_naloga || o.broj) || ('gid:' + (o.glavni_nalog_id ?? o.master_nalog_id ?? o.id));
            (g[k] = g[k] || []).push(o);
        });
        return g;
    }, [operacije]);

    // matični nalozi koji stvarno imaju operacije (da se ne broje siročići)
    const brojeviSaOp = useMemo(() => {
        const s = new Set();
        operacije.forEach((o) => { const b = canonBroj(o.broj_naloga || o.broj); if (b) s.add(b); });
        return s;
    }, [operacije]);

    const R = useMemo(() => {
        // 1) NAPRAVLJENO (kreirano) na izabrani dan
        const napravljeni = glavni
            .filter((m) => brojeviSaOp.size === 0 || brojeviSaOp.has(canonBroj(m.broj_naloga)))
            .filter((m) => sameDay(m.created_at || m.datum, refDan))
            .map((m) => ({ broj: m.broj_naloga, proizvod: T(m.proizvod || m.naziv), kupac: T(m.kupac), kad: vreme(m.created_at || m.datum) }))
            .sort((a, b) => (a.kad < b.kad ? 1 : -1));

        // 2) ZAVRŠENO na izabrani dan — po operacijama
        const zavOp = operacije
            .filter((o) => zavr(o.status) && sameDay(compTs(o), refDan))
            .map((o) => ({
                broj: o.broj_naloga || o.broj, naziv: T(o.naziv || o.proizvod), kupac: T(o.kupac),
                uradjeno: n(o.uradjeno), jed: T(o.uradjeno_jed) || 'm', skart: n(o.skart),
                radnik: T(o.radnik || o.kreirao_ime), kad: vreme(compTs(o))
            }))
            .sort((a, b) => (a.kad < b.kad ? 1 : -1));

        const uradjenoPoJed = {};
        zavOp.forEach((o) => { if (o.uradjeno > 0) uradjenoPoJed[o.jed] = (uradjenoPoJed[o.jed] || 0) + o.uradjeno; });

        // matični nalozi koji su u celosti završeni, i to baš na izabrani dan
        let zavNaloga = 0;
        Object.keys(opPoNalogu).forEach((k) => {
            const ops = opPoNalogu[k];
            if (ops.length && ops.every((o) => zavr(o.status))) {
                const zadnji = ops.map((o) => parseD(compTs(o))).filter(Boolean).sort((a, b) => b - a)[0];
                if (zadnji && sameDay(zadnji, refDan)) zavNaloga++;
            }
        });

        // 3) U RADU sada (nezavisno od datuma — trenutno stanje)
        const uraduMap = {};
        operacije.forEach((o) => {
            if (!uToku(o.status)) return;
            const k = canonBroj(o.broj_naloga || o.broj);
            (uraduMap[k] = uraduMap[k] || { broj: o.broj_naloga || o.broj, kupac: T(o.kupac), proizvod: T(o.naziv || o.proizvod), faze: [] });
            uraduMap[k].faze.push(T(o.naziv || o.status));
        });
        const uRadu = Object.values(uraduMap);

        // 4) KASNE — matični nalog sa prošlim rokom i bar jednom nezavršenom operacijom (u odnosu na STVARNO danas)
        const kasne = [];
        glavni.forEach((m) => {
            const k = canonBroj(m.broj_naloga);
            const ops = opPoNalogu[k] || [];
            if (!ops.length) return;
            if (ops.every((o) => zavr(o.status))) return;         // gotovo — ne kasni
            const rok = parseD(m.rok_isporuke || m.rok || (m.p_datum_isporuke));
            if (!rok) return;
            rok.setHours(0, 0, 0, 0);
            if (rok < danas0) {
                kasne.push({
                    broj: m.broj_naloga, proizvod: T(m.proizvod || m.naziv), kupac: T(m.kupac),
                    rok: isoDan(rok), kasni: Math.round((danas0 - rok) / 86400000),
                    preostalo: ops.filter((o) => !zavr(o.status)).length
                });
            }
        });
        kasne.sort((a, b) => b.kasni - a.kasni);

        return { napravljeni, zavOp, uradjenoPoJed, zavNaloga, uRadu, kasne };
    }, [glavni, operacije, opPoNalogu, brojeviSaOp, refDan, danas0]);

    const td = { padding: '8px 12px', fontSize: 12.5, color: '#334155', borderBottom: '1px solid #f1f5f9' };
    const th = { padding: '7px 12px', fontSize: 10.5, textTransform: 'uppercase', letterSpacing: .3, color: '#94a3b8', textAlign: 'left', borderBottom: '1px solid #e2e8f0', background: '#f8fafc' };

    return (
        <div style={{ padding: 16, fontFamily: 'system-ui, -apple-system, Segoe UI, sans-serif', background: '#f1f5f9', minHeight: '100vh' }}>
            {/* zaglavlje */}
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, marginBottom: 16 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <div style={{ width: 42, height: 42, borderRadius: 11, background: 'linear-gradient(135deg,#0d9488,#059669)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 22 }}>📅</div>
                    <div>
                        <div style={{ fontSize: 18, fontWeight: 800, color: '#0f172a' }}>Dnevni izveštaj</div>
                        <div style={{ fontSize: 12, color: '#64748b' }}>{jeDanas ? 'Danas' : 'Izabrani dan'} · {new Date(refDan).toLocaleDateString('sr-RS', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</div>
                    </div>
                </div>
                <div style={{ flex: 1 }} />
                <label style={{ fontSize: 12, color: '#64748b', fontWeight: 600 }}>Dan:&nbsp;
                    <input type="date" value={dan} max={isoDan(new Date())} onChange={(e) => setDan(e.target.value)}
                        style={{ padding: '7px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }} />
                </label>
                {!jeDanas ? <button onClick={() => setDan(isoDan(new Date()))} style={{ padding: '7px 12px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#fff', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>↩︎ Danas</button> : null}
                <button onClick={() => window.print()} style={{ padding: '7px 12px', borderRadius: 8, border: 'none', background: '#0d9488', color: '#fff', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>🖨️ Štampaj</button>
            </div>

            {/* KPI kartice */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginBottom: 16 }}>
                <Kpi ikona="🆕" boja="#2563eb" broj={R.napravljeni.length} naslov="Napravljeno naloga" pod={jeDanas ? 'danas' : 'tog dana'} />
                <Kpi ikona="✅" boja="#059669" broj={R.zavOp.length} naslov="Završeno operacija" pod={R.zavNaloga + ' naloga u celosti'} />
                <Kpi ikona="📦" boja="#0d9488" broj={fmtKol(R.uradjenoPoJed)} naslov="Urađeno" pod="završene operacije tog dana" />
                <Kpi ikona="🏭" boja="#d97706" broj={R.uRadu.length} naslov="U radu sada" pod="nalozi u izradi" />
                <Kpi ikona="⏰" boja="#dc2626" broj={R.kasne.length} naslov="Kasne" pod="prošao rok isporuke" />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(320px,1fr))', gap: 14 }}>
                {/* KASNE prvo — najvažnije */}
                <Sekcija ikona="⏰" naslov={'Kasne (' + R.kasne.length + ')'} boja="#dc2626" prazno={R.kasne.length ? null : 'Nijedan nalog ne kasni. 👍'}>
                    {R.kasne.length ? (
                        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                            <thead><tr><th style={th}>Nalog</th><th style={th}>Kupac</th><th style={th}>Rok</th><th style={Object.assign({}, th, { textAlign: 'right' })}>Kasni</th></tr></thead>
                            <tbody>{R.kasne.map((x, i) => (
                                <tr key={i}>
                                    <td style={td}><b>{x.broj}</b><div style={{ color: '#94a3b8', fontSize: 11 }}>{x.proizvod}</div></td>
                                    <td style={td}>{x.kupac || '—'}</td>
                                    <td style={td}>{x.rok}</td>
                                    <td style={Object.assign({}, td, { textAlign: 'right' })}><span style={{ color: '#dc2626', fontWeight: 800 }}>{x.kasni} d</span><div style={{ color: '#94a3b8', fontSize: 11 }}>{x.preostalo} op.</div></td>
                                </tr>))}</tbody>
                        </table>
                    ) : null}
                </Sekcija>

                {/* U RADU */}
                <Sekcija ikona="🏭" naslov={'U radu sada (' + R.uRadu.length + ')'} boja="#d97706" prazno={R.uRadu.length ? null : 'Trenutno nema naloga u izradi.'}>
                    {R.uRadu.length ? (
                        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                            <thead><tr><th style={th}>Nalog</th><th style={th}>Kupac</th><th style={th}>Faze</th></tr></thead>
                            <tbody>{R.uRadu.map((x, i) => (
                                <tr key={i}>
                                    <td style={td}><b>{x.broj}</b><div style={{ color: '#94a3b8', fontSize: 11 }}>{x.proizvod}</div></td>
                                    <td style={td}>{x.kupac || '—'}</td>
                                    <td style={td}>{x.faze.join(', ')}</td>
                                </tr>))}</tbody>
                        </table>
                    ) : null}
                </Sekcija>

                {/* NAPRAVLJENO */}
                <Sekcija ikona="🆕" naslov={'Napravljeno ' + (jeDanas ? 'danas' : 'tog dana') + ' (' + R.napravljeni.length + ')'} boja="#2563eb" prazno={R.napravljeni.length ? null : 'Nijedan nalog nije napravljen tog dana.'}>
                    {R.napravljeni.length ? (
                        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                            <thead><tr><th style={th}>Nalog</th><th style={th}>Kupac</th><th style={Object.assign({}, th, { textAlign: 'right' })}>Vreme</th></tr></thead>
                            <tbody>{R.napravljeni.map((x, i) => (
                                <tr key={i}>
                                    <td style={td}><b>{x.broj}</b><div style={{ color: '#94a3b8', fontSize: 11 }}>{x.proizvod}</div></td>
                                    <td style={td}>{x.kupac || '—'}</td>
                                    <td style={Object.assign({}, td, { textAlign: 'right', color: '#64748b' })}>{x.kad}</td>
                                </tr>))}</tbody>
                        </table>
                    ) : null}
                </Sekcija>

                {/* ZAVRŠENO */}
                <Sekcija ikona="✅" naslov={'Završeno ' + (jeDanas ? 'danas' : 'tog dana') + ' (' + R.zavOp.length + ' op.)'} boja="#059669" prazno={R.zavOp.length ? null : 'Nijedna operacija nije završena tog dana.'}>
                    {R.zavOp.length ? (
                        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                            <thead><tr><th style={th}>Nalog / operacija</th><th style={th}>Radnik</th><th style={Object.assign({}, th, { textAlign: 'right' })}>Urađeno</th></tr></thead>
                            <tbody>{R.zavOp.map((x, i) => (
                                <tr key={i}>
                                    <td style={td}><b>{x.broj}</b><div style={{ color: '#94a3b8', fontSize: 11 }}>{x.naziv}{x.kupac ? ' · ' + x.kupac : ''}</div></td>
                                    <td style={td}>{x.radnik || '—'}<div style={{ color: '#94a3b8', fontSize: 11 }}>{x.kad}</div></td>
                                    <td style={Object.assign({}, td, { textAlign: 'right' })}><b>{x.uradjeno ? Math.round(x.uradjeno).toLocaleString('sr-RS') + ' ' + x.jed : '—'}</b>{x.skart ? <div style={{ color: '#f59e0b', fontSize: 11 }}>škart {Math.round(x.skart)} {x.jed}</div> : null}</td>
                                </tr>))}</tbody>
                        </table>
                    ) : null}
                </Sekcija>
            </div>

            <div style={{ marginTop: 14, fontSize: 11, color: '#94a3b8', lineHeight: 1.5 }}>
                „Napravljeno" i „Završeno" se računaju za izabrani dan; „U radu" i „Kasne" pokazuju trenutno stanje (rokovi se mere u odnosu na današnji dan). Prikazuju se samo nalozi koji imaju bar jednu operaciju.
            </div>
        </div>
    );
}
