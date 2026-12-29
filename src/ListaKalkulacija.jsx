import React, { useState, useEffect } from 'react';
import { supabase } from './supabase';

function fmt(v) {
    return Number(v || 0).toLocaleString('sr-RS', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });
}

export default function ListaKalkulacija({ setPage, onOtvoriKalkulaciju, onKreirajPonudu, onKreirajPonuduOdVise }) {
    const [kalkulacije, setKalkulacije] = useState([]);
    const [loading, setLoading] = useState(true);
    const [filter, setFilter] = useState('');
    const [tipFilter, setTipFilter] = useState('sve'); // 'sve', 'folija', 'kesa', 'spulna'
    const [sortBy, setSortBy] = useState('datum_desc'); // 'datum_desc', 'datum_asc', 'naziv', 'klijent', 'cena'
    // Režim izbora više kalkulacija za JEDNU ponudu (samo isti kupac).
    const [izborMode, setIzborMode] = useState(false);
    const [izabraneKeys, setIzabraneKeys] = useState([]);
    const kalKey = (k) => (k.tip || 'x') + '-' + (k.id ?? k.broj ?? k.naziv ?? '');
    const kalKupac = (k) => String(k?.klijent || k?.kupac || '').trim();
    const jeIzabrana = (k) => izabraneKeys.includes(kalKey(k));

    useEffect(() => {
        loadKalkulacije();
    }, []);

    async function loadKalkulacije() {
        setLoading(true);
        try {
            // Učitaj iz sve 3 tabele
            const [folije, kese, spulne] = await Promise.all([
                supabase.from('kalkulacije_folije').select('*').order('created_at', { ascending: false }),
                supabase.from('kalkulacije_kese').select('*').order('created_at', { ascending: false }),
                supabase.from('kalkulacije_spulne').select('*').order('created_at', { ascending: false })
            ]);

            // Dodaj tip i spoji sve + lokalne kalkulacije iz Product Template Engine-a
            let lokalneTemplateKalkulacije = [];
            try {
                lokalneTemplateKalkulacije = JSON.parse(localStorage.getItem('maropack_template_kalkulacije') || '[]');
            } catch (e) {
                lokalneTemplateKalkulacije = [];
            }

            const sveKalkulacije = [
                ...lokalneTemplateKalkulacije.map(k => ({ ...k, iz_template: true })),
                ...(folije.data || []).map(k => ({ ...k, tip: 'folija' })),
                // kalkulacije_kese sadrži kese, TABAK i POLUCREVO. Tabela često NEMA kolonu `tip`
                // (pa se pri upisu izbaci), ali tabak/polucrevo čuvaju pravi tip u rezultati._tip.
                // Zato: tip iz kolone → pa iz rezultati._tip → tek onda default 'kesa'.
                ...(kese.data || []).map(k => ({ ...k, tip: k.tip || (k.rezultati && k.rezultati._tip) || 'kesa' })),
                ...(spulne.data || []).map(k => ({ ...k, tip: 'spulna' }))
            ];

            setKalkulacije(sveKalkulacije);
        } catch (err) {
            console.error('Greška pri učitavanju:', err);
            alert('Greška pri učitavanju kalkulacija!');
        }
        setLoading(false);
    }

    async function obrisiKalkulaciju(kal) {
        if (!window.confirm('Da li ste sigurni da želite da obrišete ovu kalkulaciju?')) return;

        try {
            // LOKALNA kalkulacija iz templejta (iz_template / nebrojčani ID "KAL-TPL-...") —
            // ne postoji kao red u bazi, pa se briše iz localStorage, ne preko Supabase.
            const idNijeBroj = !/^\d+$/.test(String(kal.id ?? ''));
            if (kal.iz_template || idNijeBroj) {
                try {
                    const arr = JSON.parse(localStorage.getItem('maropack_template_kalkulacije') || '[]');
                    const novi = arr.filter(k => String(k.id) !== String(kal.id));
                    localStorage.setItem('maropack_template_kalkulacije', JSON.stringify(novi));
                } catch (e) { }
                setKalkulacije(kalkulacije.filter(k => !(String(k.id) === String(kal.id) && k.tip === kal.tip)));
                alert('Kalkulacija (iz templejta) uklonjena iz liste.');
                return;
            }

            // Odaberi pravu tabelu (tabak i polucrevo žive u kalkulacije_kese)
            const tabela = kal.tip === 'folija' ? 'kalkulacije_folije' :
                kal.tip === 'spulna' ? 'kalkulacije_spulne' :
                    'kalkulacije_kese';

            if (kal.id == null) { alert('Ne mogu da obrišem — kalkulacija nema ID.'); return; }

            const { data, error } = await supabase
                .from(tabela)
                .delete()
                .eq('id', kal.id)
                .select();   // vrati obrisane redove da znamo da li je stvarno obrisano

            if (error) throw error;

            // RLS ili već obrisano: delete prođe bez greške ali ne obriše nijedan red
            if (!data || data.length === 0) {
                alert('Kalkulacija NIJE obrisana (0 redova). Verovatno baza ne dozvoljava brisanje (RLS DELETE pravilo) za ovu tabelu: ' + tabela + '. Javi mi pa dodamo pravilo.');
                return;
            }

            setKalkulacije(kalkulacije.filter(k => !(k.id === kal.id && k.tip === kal.tip)));
            alert('Kalkulacija obrisana!');
        } catch (err) {
            console.error('Greška pri brisanju:', err);
            // FK veza (ponuda/nalog koristi ovu kalkulaciju) ili RLS — prikaži pravi razlog
            var m = String(err && (err.message || err.details || err.hint) || err);
            if (/foreign key|violates|referenced/i.test(m)) {
                alert('Ne mogu da obrišem — kalkulacija je povezana sa ponudom ili nalogom. Prvo obriši/odvoji ponudu/nalog, pa onda kalkulaciju.\n\nDetalj: ' + m);
            } else {
                alert('Greška pri brisanju: ' + m);
            }
        }
    }

    async function duplirajKalkulaciju(kal) {
        try {
            // Odaberi pravu tabelu (tabak i polucrevo žive u kalkulacije_kese)
            const tabela = kal.tip === 'folija' ? 'kalkulacije_folije' :
                kal.tip === 'spulna' ? 'kalkulacije_spulne' :
                    'kalkulacije_kese';

            // Kopiraj sve podatke sem id i created_at
            const { id, created_at, updated_at, ...ostalo } = kal;
            const nova = {
                ...ostalo,
                naziv: (kal.naziv || 'Kalkulacija') + ' (kopija)'
            };

            const { data, error } = await supabase
                .from(tabela)
                .insert([nova])
                .select()
                .single();

            if (error) throw error;

            setKalkulacije([{ ...data, tip: kal.tip }, ...kalkulacije]);
            alert('Kalkulacija duplicirana!');
        } catch (err) {
            console.error('Greška:', err);
            alert('Greška pri dupliciranju!');
        }
    }

    // Filtriranje
    let filtrirane = kalkulacije;

    // Filter po tipu
    if (tipFilter !== 'sve') {
        filtrirane = filtrirane.filter(k => k.tip === tipFilter);
    }

    // Filter po tekstu
    if (filter) {
        filtrirane = filtrirane.filter(k =>
            [k.naziv, k.klijent, k.kupac, k.oznaka_upita, k.tip].join(' ').toLowerCase().includes(filter.toLowerCase())
        );
    }

    // Sortiranje
    filtrirane = [...filtrirane].sort((a, b) => {
        switch (sortBy) {
            case 'datum_desc':
                return new Date(b.created_at) - new Date(a.created_at);
            case 'datum_asc':
                return new Date(a.created_at) - new Date(b.created_at);
            case 'naziv':
                return (a.naziv || '').localeCompare(b.naziv || '');
            case 'klijent':
                return (a.klijent || '').localeCompare(b.klijent || '');
            case 'cena':
                return (b.konacna_cena || 0) - (a.konacna_cena || 0);
            default:
                return 0;
        }
    });

    const izabraneKalk = () => (kalkulacije || []).filter((k) => izabraneKeys.includes(kalKey(k)));
    const izabraniKupac = () => { const s = [...new Set(izabraneKalk().map(kalKupac).filter(Boolean))]; return s[0] || ''; };
    function toggleIzbor(k) {
        const key = kalKey(k);
        setIzabraneKeys((prev) => {
            if (prev.includes(key)) return prev.filter((x) => x !== key);
            const trenKupci = new Set((kalkulacije || []).filter((x) => prev.includes(kalKey(x))).map(kalKupac).filter(Boolean));
            const kup = kalKupac(k);
            if (trenKupci.size && kup && !trenKupci.has(kup)) {
                alert('Ova kalkulacija je za drugog kupca (' + kup + '). Na jednu ponudu idu samo kalkulacije ISTOG kupca.');
                return prev;
            }
            return [...prev, key];
        });
    }
    function napraviZbirnuPonudu() {
        const sel = izabraneKalk();
        if (!sel.length) return;
        if (onKreirajPonuduOdVise) onKreirajPonuduOdVise(sel);
        setIzborMode(false); setIzabraneKeys([]);
    }

    return (
        <div style={{ padding: 20, maxWidth: 1400, margin: '0 auto', paddingBottom: izborMode ? 90 : 20 }}>
            {/* HEADER */}
            <div style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 24
            }}>
                <h1 style={{ margin: 0, fontSize: 28, fontWeight: 800 }}>
                    📋 Lista Kalkulacija
                </h1>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                    <button
                        onClick={() => { setIzborMode((v) => !v); setIzabraneKeys([]); }}
                        style={{ padding: '10px 16px', borderRadius: 10, border: 'none', fontWeight: 900, fontSize: 13, cursor: 'pointer', color: '#fff', background: izborMode ? '#0f766e' : '#1d4ed8' }}
                    >
                        {izborMode ? '✅ Izbor za ponudu: UKLJUČEN' : '☑️ Izbor za ponudu'}
                    </button>
                    <button
                        onClick={() => setPage('kalk_folija')}
                        style={btnPrimary}
                    >
                        ➕ Nova Folija
                    </button>
                    <button
                        onClick={() => setPage('kalk_kesa')}
                        style={btnPrimary}
                    >
                        ➕ Nova Kesa
                    </button>
                    <button
                        onClick={() => setPage('kalk_spulna')}
                        style={btnPrimary}
                    >
                        ➕ Nova Špulna
                    </button>
                    <button
                        onClick={() => setPage('kalk_tabak')}
                        style={btnPrimary}
                    >
                        ➕ Nov Tabak
                    </button>
                    <button
                        onClick={() => setPage('kalk_polucrevo')}
                        style={btnPrimary}
                    >
                        ➕ Novo Polucrevo
                    </button>
                </div>
            </div>

            {/* STATISTIKA */}
            <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                gap: 16,
                marginBottom: 24
            }}>
                <div style={statCard('#3b82f6')}>
                    <div style={statLabel}>Ukupno</div>
                    <div style={statValue}>{kalkulacije.length}</div>
                </div>
                <div style={statCard('#10b981')}>
                    <div style={statLabel}>Folija</div>
                    <div style={statValue}>{kalkulacije.filter(k => k.tip === 'folija').length}</div>
                </div>
                <div style={statCard('#f59e0b')}>
                    <div style={statLabel}>Kesa</div>
                    <div style={statValue}>{kalkulacije.filter(k => k.tip === 'kesa').length}</div>
                </div>
                <div style={statCard('#8b5cf6')}>
                    <div style={statLabel}>Špulna</div>
                    <div style={statValue}>{kalkulacije.filter(k => k.tip === 'spulna').length}</div>
                </div>
                <div style={statCard('#0ea5e9')}>
                    <div style={statLabel}>Tabak</div>
                    <div style={statValue}>{kalkulacije.filter(k => k.tip === 'tabak').length}</div>
                </div>
                <div style={statCard('#ec4899')}>
                    <div style={statLabel}>Polucrevo</div>
                    <div style={statValue}>{kalkulacije.filter(k => k.tip === 'polucrevo').length}</div>
                </div>
            </div>

            {/* FILTERI */}
            <div style={{
                background: 'white',
                padding: 20,
                borderRadius: 12,
                marginBottom: 20,
                boxShadow: '0 1px 3px rgba(0,0,0,0.1)'
            }}>
                <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr', gap: 12 }}>
                    {/* Pretraga */}
                    <input
                        type="text"
                        placeholder="🔍 Pretraži po nazivu, klijentu, oznaci upita..."
                        value={filter}
                        onChange={(e) => setFilter(e.target.value)}
                        style={{
                            padding: 12,
                            borderRadius: 8,
                            border: '2px solid #e2e8f0',
                            fontSize: 14,
                            outline: 'none'
                        }}
                    />

                    {/* Filter po tipu */}
                    <select
                        value={tipFilter}
                        onChange={(e) => setTipFilter(e.target.value)}
                        style={{
                            padding: 12,
                            borderRadius: 8,
                            border: '2px solid #e2e8f0',
                            fontSize: 14,
                            outline: 'none'
                        }}
                    >
                        <option value="sve">Svi tipovi</option>
                        <option value="folija">🧮 Folija</option>
                        <option value="kesa">🛍️ Kesa</option>
                        <option value="spulna">🎞️ Špulna</option>
                        <option value="tabak">📄 Tabak</option>
                        <option value="polucrevo">➰ Polucrevo</option>
                    </select>

                    {/* Sortiranje */}
                    <select
                        value={sortBy}
                        onChange={(e) => setSortBy(e.target.value)}
                        style={{
                            padding: 12,
                            borderRadius: 8,
                            border: '2px solid #e2e8f0',
                            fontSize: 14,
                            outline: 'none'
                        }}
                    >
                        <option value="datum_desc">📅 Najnovije prvo</option>
                        <option value="datum_asc">📅 Najstarije prvo</option>
                        <option value="naziv">🔤 Po nazivu</option>
                        <option value="klijent">👤 Po klijentu</option>
                        <option value="cena">💰 Po ceni</option>
                    </select>
                </div>
            </div>

            {/* LOADING */}
            {loading && (
                <div style={{ textAlign: 'center', padding: 60, color: '#94a3b8' }}>
                    ⏳ Učitavam kalkulacije...
                </div>
            )}

            {/* PRAZNO */}
            {!loading && filtrirane.length === 0 && (
                <div style={{
                    textAlign: 'center',
                    padding: 60,
                    background: 'white',
                    borderRadius: 12,
                    border: '2px dashed #e2e8f0'
                }}>
                    <div style={{ fontSize: 48, marginBottom: 16 }}>📋</div>
                    <div style={{ fontSize: 18, fontWeight: 700, color: '#64748b', marginBottom: 8 }}>
                        Nema kalkulacija
                    </div>
                    <div style={{ fontSize: 14, color: '#94a3b8' }}>
                        Kreirajte novu kalkulaciju pomoću dugmadi iznad
                    </div>
                </div>
            )}

            {/* LISTA */}
            {!loading && filtrirane.length > 0 && (
                <div style={{ display: 'grid', gap: 12 }}>
                    {filtrirane.map((kal, i) => (
                        <div
                            key={(kal.iz_template ? 'tpl-' : '') + (kal.tip || 'x') + '-' + (kal.id ?? i)}
                            onClick={izborMode ? () => toggleIzbor(kal) : undefined}
                            style={{
                                position: 'relative',
                                cursor: izborMode ? 'pointer' : 'default',
                                background: (izborMode && jeIzabrana(kal)) ? '#f5f9ff' : 'white',
                                border: (izborMode && jeIzabrana(kal)) ? '2px solid #1d4ed8' : '1px solid #e2e8f0',
                                borderRadius: 12,
                                padding: 20,
                                boxShadow: (izborMode && jeIzabrana(kal)) ? '0 8px 22px rgba(29,78,216,0.15)' : '0 2px 8px rgba(0,0,0,0.04)',
                                transition: 'all 0.2s'
                            }}
                            onMouseEnter={(e) => {
                                e.currentTarget.style.boxShadow = '0 4px 16px rgba(0,0,0,0.08)';
                                e.currentTarget.style.transform = 'translateY(-2px)';
                            }}
                            onMouseLeave={(e) => {
                                e.currentTarget.style.boxShadow = '0 2px 8px rgba(0,0,0,0.04)';
                                e.currentTarget.style.transform = 'translateY(0)';
                            }}
                        >
                            {izborMode && (
                                <div style={{ position: 'absolute', top: 12, right: 12, width: 28, height: 28, borderRadius: 8, border: jeIzabrana(kal) ? '2px solid #1d4ed8' : '2px solid #cbd5e1', background: jeIzabrana(kal) ? '#1d4ed8' : '#fff', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 900, fontSize: 16 }}>
                                    {jeIzabrana(kal) ? '✓' : ''}
                                </div>
                            )}
                            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 20 }}>
                                {/* LEVO */}
                                <div style={{ flex: 1 }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 8 }}>
                                        <span style={{ fontSize: 24 }}>
                                            {kal.tip === 'folija' ? '🧮' : kal.tip === 'kesa' ? '🛍️' : kal.tip === 'tabak' ? '📄' : kal.tip === 'polucrevo' ? '➰' : '🎞️'}
                                        </span>
                                        <div>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                                <div style={{ fontSize: 18, fontWeight: 800, color: '#1e293b' }}>
                                                    {kal.naziv || 'Bez naziva'}
                                                </div>
                                                {kal.oznaka_upita ? (
                                                    <span style={{ fontSize: 12, fontWeight: 800, color: '#b45309', background: '#fffbeb', border: '1px solid #f59e0b', borderRadius: 6, padding: '2px 8px' }}>🔖 {kal.oznaka_upita}</span>
                                                ) : null}
                                            </div>
                                            <div style={{ fontSize: 13, color: '#64748b', marginTop: 2 }}>
                                                {kal.kupac || kal.klijent ? `Klijent: ${kal.kupac || kal.klijent}` : 'Bez klijenta'}
                                            </div>
                                        </div>
                                    </div>

                                    <div style={{ display: 'flex', gap: 16, marginTop: 12 }}>
                                        <div style={infoBox}>
                                            <span style={infoLabel}>Tip:</span>
                                            <span style={infoBadge(getTipColor(kal.tip))}>
                                                {kal.tip.toUpperCase()}
                                            </span>
                                        </div>
                                        <div style={infoBox}>
                                            <span style={infoLabel}>Količina:</span>
                                            <span style={infoValue}>
                                                {(() => {
                                                    const q = Number(kal.kolicina ?? kal.rezultati?.kolicina ?? 0);
                                                    if (kal.tip === 'folija') {
                                                        // folija: količina je broj × 1000m
                                                        return (q * 1000).toLocaleString('sr-RS') + ' m (' + q.toLocaleString('sr-RS') + '×1000m)';
                                                    }
                                                    if (kal.tip === 'spulna') return q.toLocaleString('sr-RS') + ' špulni';
                                                    return q.toLocaleString('sr-RS') + ' kom';
                                                })()}
                                            </span>
                                        </div>
                                        <div style={infoBox}>
                                            <span style={infoLabel}>Datum:</span>
                                            <span style={infoValue}>
                                                {new Date(kal.created_at).toLocaleDateString('sr-RS')}
                                            </span>
                                        </div>
                                        {kal.verzija > 1 && (
                                            <div style={infoBox}>
                                                <span style={infoLabel}>Verzija:</span>
                                                <span style={infoValue}>v{kal.verzija}</span>
                                            </div>
                                        )}
                                    </div>
                                </div>

                                {/* DESNO */}
                                {(() => {
                                    const broj = Number(kal.kolicina ?? kal.rezultati?.kolicina ?? 0);
                                    const po1000Marza = Number(kal.konacna_cena ?? kal.rezultati?.konacnaCena ?? 0);
                                    const po1000Osnovna = Number(kal.osnovna_cena ?? kal.rezultati?.osnovnaCena ?? 0);
                                    const poKgMarza = Number(kal.rezultati?.cenaPoKgSaMarza ?? kal.cena_kg ?? 0);
                                    // osnovna po kg: koristi sačuvanu ako postoji, inače izvedi iz istog markupa kao po 1000m
                                    const poKgOsnovna = Number(
                                        kal.rezultati?.cenaPoKgOsnovna ??
                                        (po1000Marza > 0 ? poKgMarza * (po1000Osnovna / po1000Marza) : 0)
                                    );
                                    // UKUPNO NALOG: koristi sačuvani total ako postoji, inače ga izvedi.
                                    // Jedinice cene po tipu:
                                    //  • kesa  → €/1000 kom, a `broj` je u KOMADIMA  → × broj/1000
                                    //  • špulna → € PO ŠPULNI, `broj` je broj špulni  → × broj
                                    //  • folija → €/1000 m, `broj` je broj ×1000 m     → × broj
                                    const faktorUk = kal.tip === 'kesa' ? (broj / 1000) : broj;
                                    const ukupnoNalog = Number(
                                        kal.rezultati?.ukupnoNalog ?? kal.ukupno_nalog ?? (po1000Marza * faktorUk)
                                    );
                                    const ukupnoOsnovna = Number(
                                        kal.rezultati?.ukupnoOsnovno ?? kal.ukupno_osnovno ?? (po1000Osnovna * faktorUk)
                                    );
                                    return (
                                        <div style={{ textAlign: 'right', minWidth: 220 }}>
                                            {/* KONAČNA CENA = UKUPNO ZA CEO NALOG */}
                                            <div style={{ paddingBottom: 10, marginBottom: 10, borderBottom: '1px solid #e2e8f0' }}>
                                                <div style={{ fontSize: 12, color: '#64748b', marginBottom: 2 }}>
                                                    Konačna cena — ukupno nalog
                                                </div>
                                                <div style={{ fontSize: 28, fontWeight: 900, color: '#10b981', lineHeight: 1.15 }}>
                                                    {fmt(ukupnoNalog)} €
                                                </div>
                                                <div style={{ fontSize: 11, color: '#94a3b8' }}>
                                                    osnovna: {fmt(ukupnoOsnovna)} €
                                                </div>
                                            </div>

                                            {/* CENA PO KG */}
                                            <div style={{ marginBottom: 8 }}>
                                                <div style={{ fontSize: 10, color: '#94a3b8', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 2 }}>
                                                    Cena po kg
                                                </div>
                                                {poKgOsnovna > 0 && (
                                                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: '#94a3b8' }}>
                                                        <span>Osnovna</span>
                                                        <span style={{ fontWeight: 700 }}>{fmt(poKgOsnovna)} €/kg</span>
                                                    </div>
                                                )}
                                                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14, color: '#475569' }}>
                                                    <span>Sa maržom</span>
                                                    <span style={{ fontWeight: 800, color: '#0891b2' }}>{fmt(poKgMarza)} €/kg</span>
                                                </div>
                                            </div>

                                            {/* CENA NA 1000m (folija) / 1000 kom (kesa) / po špulni (špulna) */}
                                            {(po1000Marza > 0 || po1000Osnovna > 0) && (
                                                <div>
                                                    <div style={{ fontSize: 10, color: '#94a3b8', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 2 }}>
                                                        {kal.tip === 'folija' ? 'Cena na 1000m' : kal.tip === 'spulna' ? 'Cena po špulni' : 'Cena na 1000 kom'}
                                                    </div>
                                                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: '#94a3b8' }}>
                                                        <span>Osnovna</span>
                                                        <span style={{ fontWeight: 700 }}>{fmt(po1000Osnovna)} €</span>
                                                    </div>
                                                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14, color: '#475569' }}>
                                                        <span>Sa maržom</span>
                                                        <span style={{ fontWeight: 800, color: '#10b981' }}>{fmt(po1000Marza)} €</span>
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    );
                                })()}
                            </div>

                            {/* AKCIJE */}
                            <div onClick={(e) => e.stopPropagation()} style={{ display: 'flex', gap: 8, marginTop: 16, flexWrap: 'wrap' }}>
                                <button
                                    onClick={() => onOtvoriKalkulaciju && onOtvoriKalkulaciju(kal)}
                                    style={actionBtn('#3b82f6')}
                                >
                                    📝 Otvori
                                </button>
                                <button
                                    onClick={() => onKreirajPonudu && onKreirajPonudu(kal)}
                                    style={actionBtn('#10b981')}
                                >
                                    📄 Kreiraj Ponudu
                                </button>
                                <button
                                    onClick={() => duplirajKalkulaciju(kal)}
                                    style={actionBtn('#8b5cf6')}
                                >
                                    📋 Dupliraj
                                </button>
                                <button
                                    onClick={() => obrisiKalkulaciju(kal)}
                                    style={actionBtn('#ef4444')}
                                >
                                    🗑️ Obriši
                                </button>
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {/* DONJA TRAKA — zbirna ponuda od izabranih kalkulacija */}
            {izborMode && izabraneKeys.length > 0 && (
                <div style={{ position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 9000, background: '#0f172a', color: '#fff', padding: '12px 16px', boxShadow: '0 -8px 26px rgba(0,0,0,0.2)' }}>
                    <div style={{ maxWidth: 1400, margin: '0 auto', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                        <div style={{ fontSize: 13.5, fontWeight: 700 }}>
                            <b>{izabraneKeys.length}</b> izabrano{izabraniKupac() ? <> · kupac: <b>{izabraniKupac()}</b></> : null}
                        </div>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            <button onClick={() => setIzabraneKeys([])} style={{ background: 'transparent', color: '#cbd5e1', border: '1px solid #334155', borderRadius: 10, padding: '10px 14px', fontWeight: 800, fontSize: 12.5, cursor: 'pointer' }}>Očisti</button>
                            <button onClick={napraviZbirnuPonudu} style={{ background: 'linear-gradient(135deg,#22c55e,#16a34a)', color: '#fff', border: 'none', borderRadius: 10, padding: '11px 16px', fontWeight: 900, fontSize: 13, cursor: 'pointer' }}>📄 Napravi ponudu od izabranih ({izabraneKeys.length})</button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}

// ========== HELPERS ==========

function getTipColor(tip) {
    switch (tip) {
        case 'folija': return '#10b981';
        case 'kesa': return '#f59e0b';
        case 'spulna': return '#8b5cf6';
        default: return '#64748b';
    }
}

// ========== STYLES ==========

const btnPrimary = {
    padding: '12px 20px',
    background: 'linear-gradient(135deg, #3b82f6 0%, #2563eb 100%)',
    color: 'white',
    border: 'none',
    borderRadius: 10,
    fontSize: 14,
    fontWeight: 700,
    cursor: 'pointer',
    boxShadow: '0 4px 12px rgba(59, 130, 246, 0.3)',
    transition: 'all 0.2s'
};

const statCard = (color) => ({
    background: `linear-gradient(135deg, ${color}15 0%, ${color}05 100%)`,
    border: `2px solid ${color}30`,
    borderRadius: 12,
    padding: 20,
    textAlign: 'center'
});

const statLabel = {
    fontSize: 12,
    fontWeight: 600,
    color: '#64748b',
    textTransform: 'uppercase',
    letterSpacing: '0.5px',
    marginBottom: 8
};

const statValue = {
    fontSize: 32,
    fontWeight: 900,
    color: '#1e293b'
};

const infoBox = {
    display: 'flex',
    alignItems: 'center',
    gap: 6
};

const infoLabel = {
    fontSize: 12,
    color: '#94a3b8',
    fontWeight: 600
};

const infoValue = {
    fontSize: 13,
    color: '#475569',
    fontWeight: 700
};

const infoBadge = (color) => ({
    fontSize: 11,
    fontWeight: 800,
    color: color,
    background: `${color}15`,
    padding: '3px 8px',
    borderRadius: 6,
    letterSpacing: '0.5px'
});

const actionBtn = (color) => ({
    padding: '8px 14px',
    background: color,
    color: 'white',
    border: 'none',
    borderRadius: 8,
    fontSize: 13,
    fontWeight: 700,
    cursor: 'pointer',
    transition: 'all 0.2s'
});
