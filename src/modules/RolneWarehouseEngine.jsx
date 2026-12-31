import React, { useEffect, useMemo, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { supabase } from "../supabase.js";
import MaterijalZaNaloge from "./MaterijalZaNaloge.jsx";
import NarudzbineTab from "./NarudzbineTab.jsx";
import AIPomoc from "./AIPomoc.jsx";
import { logMagacinIstorija, mapIstorijaRow, loadOperateriMap } from "../utils/magacinIstorija.js";
import { useAuth } from "../auth/AuthProvider";
import {
    getVrsteMaterijala,
    getOznakeZaVrstu,
    getDebljineZaMaterijal,
    getKoeficijent as mmKoeficijent,
    calculateGm2 as mmCalculateGm2,
    buildMaterialName as mmBuildMaterialName
} from "../data/materialMaster.js";

const LS_MATERIJALI = "maropack_baza_materijala_v30";
const LS_ROLNE = "maropack_rolne_magacin";
const LS_HISTORY = "maropack_rolne_istorija";
const LS_POVRAT = "maropack_povrat_istorija";
const LS_OPERATER = "maropack_operater";
const HISTORY_SYNC_LIMIT = 2000;
const HISTORY_TABLE = "magacin_istorija";
// Magacioneri sa prijavom (email + šifra). Izmeni mejlove i šifre po potrebi.
const MAGACIONERI = [
    { ime: "Magacioner 1", email: "magacioner1@maropack.rs", sifra: "1111" },
    { ime: "Magacioner 2", email: "magacioner2@maropack.rs", sifra: "2222" },
    { ime: "Magacioner 3", email: "magacioner3@maropack.rs", sifra: "3333" },
];
// Prijava ide preko Supabase Authentication (Users). Ime za istoriju mapiramo iz mejla.
const OPERATER_IMENA = {
    "admin@maropack.rs": "Admin",
    "magacin@maropack.rs": "Đorđe",
    "magacin2@maropack.rs": "Mirza M",
    "magacin3@maropack.rs": "Dejan",
    "magacin4@maropack.rs": "Dejan T.",
    "magacin5@maropack.rs": "Jovan M",
};
// Pun pristup (vide sve: Predlog za nalog, Backup, Reset, brisanje). Samo magacin2/magacin3 su ograničeni.
const ADMIN_EMAILS = ["admin@maropack.rs", "magacin@maropack.rs"];
function imeFromEmail(email) {
    const em = String(email || "").trim().toLowerCase();
    return OPERATER_IMENA[em] || em || "—";
}
// Ime trenutno prijavljenog magacionera — da i top-level upisi istorije (ULAZ, UVOZ) hvataju ime.
let _operaterIme = "—";
const LS_PENDING_RESERVATION = "maropack_pending_roll_reservation";
const WAREHOUSE_OPTIONS = ["A", "B", "C", "D", "E", "F", "G", "H"];

const FALLBACK_MATERIAL_DROPDOWNS = {
    vrste: ["BOPP", "PET", "BOPA", "CPP", "PE", "LDPE", "HDPE", "BOPE", "ALU", "PAPIR", "BIOFOLIJA", "ADHESIVE", "LAK", "BOJA", "OSTALO"],
    podVrste: ["Transparent", "Pearl", "White", "Metalized", "Matt", "Gloss", "Coex", "Plain", "AntiFog", "Heat Seal", "Cold Seal", "Release", "Barrier", "Cellulose", "Retort", "Easy Peel", "Kraft", "SigmaKraft", "Glassine", "Pergamin", "Siliconized", "MG"],
    oznake: ["FXC", "FXA", "FXM", "FXPMT", "FXCWP", "FXCW", "FXP", "FXT", "NTSS", "NVS", "NATIVIA", "EXT", "RAYOFACE", "DERPROSA", "RBT", "KUNSHAN", "PET HS", "CPP HS", "CPP RETORT"],
    debljine: [7, 8, 9, 10, 12, 15, 18, 20, 23, 25, 28, 30, 35, 36, 40, 50, 55, 60, 62, 65, 70, 75, 80, 90, 100, 120, 125, 150],
    proizvodjaci: ["Plastchim", "Taghleef", "Rossella", "Inter Gradex", "Jindal", "Cosmo", "Treofan", "Innovia", "Uflex", "Polyplex", "Toray", "Mitsubishi"],
};

// Supabase/PostgREST vraca najvise 1000 redova po upitu. Sve sto cita celu
// tabelu MORA da ide kroz paginaciju, inace se podaci tiho seku.
// Privremene mrežne greške (Failed to fetch, timeout, reset) su čest uzrok
// „ne mogu da učitam stanje rolni" — dovoljan je jedan zastoj Wi-Fi/5G usred
// paginacije. Zato svaku stranicu probamo više puta sa malim razmakom; prava
// greška (npr. kolona ne postoji) se NE ponavlja i odmah se javi.
function _jePrivremena(e) {
    const m = String((e && (e.message || e.msg)) || e || "").toLowerCase();
    return m.includes("failed to fetch") || m.includes("load failed") || m.includes("networkerror")
        || m.includes("network error") || m.includes("timeout") || m.includes("timed out")
        || m.includes("connection") || m.includes("econn") || m.includes("fetch");
}
async function fetchAllRows(client, table, tweak) {
    const PAGE = 1000;
    const all = [];
    for (let od = 0; ; od += PAGE) {
        let data = null, error = null;
        for (let pok = 0; pok < 4; pok++) {
            try {
                let q = client.from(table).select("*");
                if (typeof tweak === "function") q = tweak(q);
                const res = await q.range(od, od + PAGE - 1);
                data = res.data; error = res.error;
            } catch (ex) { error = ex; data = null; }
            if (!error) break;                         // uspeh
            if (!_jePrivremena(error) || pok === 3) break; // prava greška ili iscrpljeni pokušaji
            await new Promise((r) => setTimeout(r, 400 * (pok + 1))); // 0.4s → 0.8s → 1.2s
        }
        if (error) throw error;
        if (!data || data.length === 0) break;
        all.push(...data);
        if (data.length < PAGE) break;
        if (od > 100000) break; // sigurnosna kocnica
    }
    return all;
}

function uniqSorted(values, fallback = []) {
    const merged = [...(Array.isArray(values) ? values : []), ...(Array.isArray(fallback) ? fallback : [])]
        .map((v) => typeof v === "number" ? v : String(v ?? "").trim())
        .filter((v) => v !== "" && v !== null && v !== undefined);
    return Array.from(new Set(merged)).sort((a, b) => {
        const na = Number(a); const nb = Number(b);
        if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
        return String(a).localeCompare(String(b), "sr");
    });
}


function uniqMaterialValues(rows, field, fallback = []) {
    const vals = (Array.isArray(rows) ? rows : [])
        .map((x) => x?.[field])
        .filter((v) => v !== null && v !== undefined && String(v).trim() !== "");
    return uniqSorted(vals, fallback);
}
function normalizeMasterMaterialRow(row = {}) {
    const debljina = number(row.debljina);
    const koeficijent = number(row.koeficijent);
    const gsm = number(row.gsm) || (debljina && koeficijent ? round2(debljina * koeficijent) : 0);
    return {
        ...row,
        id: row.id || makeId("MAT"),
        vrsta: String(row.vrsta || "").trim(),
        pod_vrsta: String(row.pod_vrsta || "").trim(),
        oznaka: String(row.oznaka || row.oznaka_materijala || "").trim(),
        oznaka_materijala: String(row.oznaka || row.oznaka_materijala || "").trim(),
        komercijalnaOznaka: String(row.oznaka || row.oznaka_materijala || "").trim(),
        proizvodjac: String(row.proizvodjac || "").trim(),
        debljina,
        koeficijent,
        gsm,
        cenaKg: number(row.cena_kg ?? row.cenaKg),
        minimalna_zaliha: number(row.minimalna_zaliha),
        aktivan: row.aktivan !== false,
        jedinica: String(row.vrsta || "").toUpperCase() === "PAPIR" ? "g/m²" : "µ",
    };
}
function materialDisplayName(m = {}) {
    return [m.vrsta, m.pod_vrsta, m.oznaka, m.debljina ? (String(m.vrsta).toUpperCase() === "PAPIR" ? `${m.debljina}g` : `${m.debljina}µ`) : ""]
        .filter(Boolean)
        .join(" · ");
}
function normKey(v) { return String(v ?? "").trim().toUpperCase().replace(/\s+/g, " "); }
function normMaterialCode(v) { return normKey(v).replace(/[^A-Z0-9]+/g, ""); }
function findBestMasterMaterial(row = {}, masterRows = []) {
    if (!Array.isArray(masterRows) || masterRows.length === 0) return null;
    const vrsta = normKey(row.vrsta || row.tip || row.materijal);
    const pod = normKey(row.pod_vrsta || row.podvrsta || row.subtype || "");
    const ozn = normMaterialCode(row.oznaka || row.oznaka_materijala || row.komercijalnaOznaka || row.komercijalna_oznaka);
    const deb = number(row.debljina ?? row.deb ?? row.gsm);

    let candidates = masterRows.filter((m) => {
        if (vrsta && normKey(m.vrsta) !== vrsta) return false;
        if (pod && normKey(m.pod_vrsta) !== pod) return false;
        if (ozn && normMaterialCode(m.oznaka) !== ozn) return false;
        if (deb && Number(m.debljina) !== Number(deb)) return false;
        return true;
    });

    // Parseri često vrate oznaku sa debljinom, npr. FXC15, a master čuva FXC + deb=15.
    if (!candidates.length && ozn) {
        candidates = masterRows.filter((m) => {
            const mo = normMaterialCode(m.oznaka);
            if (vrsta && normKey(m.vrsta) !== vrsta) return false;
            if (deb && Number(m.debljina) !== Number(deb)) return false;
            return ozn === mo || ozn.startsWith(mo) || mo.startsWith(ozn);
        });
    }

    if (!candidates.length && deb && vrsta) {
        candidates = masterRows.filter((m) => normKey(m.vrsta) === vrsta && Number(m.debljina) === Number(deb));
    }

    return candidates[0] || null;
}

function magacinCodeFromLocation(value) {
    const v = String(value || "").trim().toUpperCase();
    if (!v) return "";
    const m = v.match(/^(?:MAGACIN\s*)?([A-H])(?:-|\b)/i);
    return m ? m[1].toUpperCase() : "";
}
function isLocationInMagacin(location, magacinCode) {
    return magacinCodeFromLocation(location) === String(magacinCode || "").trim().toUpperCase();
}
function locationLabel(value) {
    const v = String(value || "").trim();
    return v || "Bez lokacije";
}
function parseLocationQr(value) {
    const orig = String(value || "").trim();
    const raw = orig.toUpperCase();
    if (!raw) return null;
    // Direktna lokacija u jednom skeniranju: "LOK:Magacin A1" ili "MAROPACK|LOK|Magacin A1"
    const dm = orig.match(/^\s*(?:MAROPACK\s*\|\s*)?(?:LOK|LOKACIJA)\s*[:|]\s*(.+)$/i);
    if (dm && dm[1].trim()) return { direct: true, value: dm[1].trim() };
    const parts = raw.split("|").map((x) => x.trim());
    if (parts[0] === "MAROPACK" && parts.length >= 3) {
        const type = parts[1];
        const val = parts.slice(2).join("|").trim();
        if (type === "MAGACIN" && /^[A-H]$/.test(val)) return { key: "magacin", value: val };
        if (type === "RED" && /^(0[1-5]|[1-5])$/.test(val)) return { key: "red", value: val.padStart(2, "0") };
        if (type === "POLICA" && /^[A-D]$/.test(val)) return { key: "polica", value: val };
        if (type === "POZICIJA" && /^(0[1-4]|[1-4])$/.test(val)) return { key: "pozicija", value: val.padStart(2, "0") };
    }
    if (/^[A-H]$/.test(raw)) return { key: "magacin", value: raw };
    if (/^(0[1-5]|[1-5])$/.test(raw)) return { key: "red", value: raw.padStart(2, "0") };
    const polica = raw.match(/^POLICA[\s:-]*([A-D])$/);
    if (polica) return { key: "polica", value: polica[1] };
    const pozicija = raw.match(/^POZICIJA[\s:-]*(0[1-4]|[1-4])$/);
    if (pozicija) return { key: "pozicija", value: pozicija[1].padStart(2, "0") };
    return null;
}
// Pretvara ručno unet datum (DD.MM.GGGG, DD/MM/GGGG, GGGG-MM-DD) u ISO (YYYY-MM-DD); nečitljivo → null (da ne sruši upis).
function toIsoDateOrNull(s) {
    const v = String(s || "").trim();
    if (!v) return null;
    let m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (m) return `${m[1]}-${String(m[2]).padStart(2, "0")}-${String(m[3]).padStart(2, "0")}`;
    m = v.match(/^(\d{1,2})[.\/-](\d{1,2})[.\/-](\d{4})\.?$/);
    if (m) return `${m[3]}-${String(m[2]).padStart(2, "0")}-${String(m[1]).padStart(2, "0")}`;
    return null;
}

function buildLocationCode(parts = {}) {
    const magacin = String(parts.magacin || "").toUpperCase().trim();
    const red = String(parts.red || "").trim();
    const polica = String(parts.polica || "").toUpperCase().trim();
    const pozicija = String(parts.pozicija || "").trim();
    if (!magacin || !red || !polica || !pozicija) return "";
    return `${magacin}-${red.padStart(2, "0")}-${polica}-${pozicija.padStart(2, "0")}`;
}
function locationProgressLabel(parts = {}) {
    return `Magacin ${parts.magacin || "—"} · Red ${parts.red || "—"} · Polica ${parts.polica || "—"} · Pozicija ${parts.pozicija || "—"}`;
}

const DEFAULT_MATERIALS = [
    { id: "MAT-BOPP-20", vrsta: "BOPP", komercijalnaOznaka: "BOPP transparent 20µ", proizvodjac: "Generički", debljina: 20, koeficijent: 0.91, gsm: 18.2, jedinica: "µ", cenaKg: 3.1, napomena: "Standardni BOPP film" },
    { id: "MAT-BOPP-MAT-20", vrsta: "BOPP", komercijalnaOznaka: "BOPP MAT 20µ", proizvodjac: "Generički", debljina: 20, koeficijent: 0.91, gsm: 18.2, jedinica: "µ", cenaKg: 3.25, napomena: "Mat BOPP" },
    { id: "MAT-CPP-35", vrsta: "CPP", komercijalnaOznaka: "CPP transparent 35µ", proizvodjac: "Generički", debljina: 35, koeficijent: 0.91, gsm: 31.85, jedinica: "µ", cenaKg: 2.2, napomena: "CPP za kaširanje" },
    { id: "MAT-PET-12", vrsta: "PET", komercijalnaOznaka: "PET 12µ", proizvodjac: "Generički", debljina: 12, koeficijent: 1.4, gsm: 16.8, jedinica: "µ", cenaKg: 3.5, napomena: "PET film" },
    { id: "MAT-PET-50", vrsta: "PET", komercijalnaOznaka: "PET 50µ (CT / Sumilon)", proizvodjac: "Sumilon", debljina: 50, koeficijent: 1.4, gsm: 70, jedinica: "µ", cenaKg: 3.5, napomena: "CT PET FILM 50 MIC — Sumilon" },
    { id: "MAT-ALU-7", vrsta: "ALU", komercijalnaOznaka: "Aluminijum 7µ", proizvodjac: "Generički", debljina: 7, koeficijent: 2.71, gsm: 18.97, jedinica: "µ", cenaKg: 7.5, napomena: "Alu folija" },
    { id: "MAT-PE-50", vrsta: "LDPE", komercijalnaOznaka: "LDPE 50µ", proizvodjac: "Generički", debljina: 50, koeficijent: 0.925, gsm: 46.25, jedinica: "µ", cenaKg: 1.8, napomena: "PE film" },
    { id: "MAT-PAPIR-60", vrsta: "PAPIR", komercijalnaOznaka: "Papir 60 g/m²", proizvodjac: "Rossella", debljina: 0, koeficijent: 0, gsm: 60, jedinica: "g/m²", cenaKg: 1.4, napomena: "Papir, ručni unos gsm" },
    { id: "MAT-PAPIR-55", vrsta: "PAPIR", komercijalnaOznaka: "Papir 55 g/m²", proizvodjac: "Rossella", debljina: 0, koeficijent: 0, gsm: 55, jedinica: "g/m²", cenaKg: 1.4, napomena: "Papir, ručni unos gsm" },
];

function safeRead(key, fallback) {
    try {
        const raw = localStorage.getItem(key);
        if (!raw) return fallback;
        const parsed = JSON.parse(raw);
        return Array.isArray(fallback) && !Array.isArray(parsed) ? fallback : parsed;
    } catch {
        return fallback;
    }
}
function safeWrite(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { }
}
function now() { return new Date().toLocaleString("sr-RS"); }
function uLokalno(v) { if (!v) return ""; let s = String(v); if (!/[zZ]|[+-]\d\d:?\d\d$/.test(s)) s = s.replace(" ", "T") + "Z"; const d = new Date(s); return isNaN(d.getTime()) ? String(v) : d.toLocaleString("sr-RS"); }
function makeId(prefix = "ID") { return `${prefix}-${new Date().getFullYear()}-${Date.now().toString().slice(-7)}${Math.floor(Math.random() * 90 + 10)}`; }

function Pager({ page, pages, onGo, info }) {
    if (pages <= 1) return info ? <div style={{ textAlign: "center", fontSize: 12, color: "#94a3b8", padding: "8px 0", fontWeight: 700 }}>{info}</div> : null;
    const win = [];
    for (let p = 1; p <= pages; p++) { if (p === 1 || p === pages || Math.abs(p - page) <= 1) win.push(p); else if (win[win.length - 1] !== "…") win.push("…"); }
    const b = (extra) => ({ minWidth: 34, height: 34, borderRadius: 8, border: "1px solid #cbd5e1", background: "#fff", fontWeight: 800, fontSize: 13, cursor: "pointer", padding: "0 8px", ...extra });
    return (
        <div>
            {info && <div style={{ textAlign: "center", fontSize: 12, color: "#94a3b8", paddingTop: 8, fontWeight: 700 }}>{info}</div>}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 6, flexWrap: "wrap", padding: 12 }}>
                <button style={b(page <= 1 ? { opacity: .4, cursor: "default" } : {})} disabled={page <= 1} onClick={() => onGo(page - 1)}>‹</button>
                {win.map((p, i) => p === "…" ? <span key={"e" + i} style={{ padding: "0 4px", color: "#94a3b8" }}>…</span> : <button key={p} style={b(p === page ? { background: "#0f172a", color: "#fff", borderColor: "#0f172a" } : {})} onClick={() => onGo(p)}>{p}</button>)}
                <button style={b(page >= pages ? { opacity: .4, cursor: "default" } : {})} disabled={page >= pages} onClick={() => onGo(page + 1)}>›</button>
            </div>
        </div>
    );
}
function number(v) { const n = Number(String(v ?? "").replace(",", ".")); return Number.isFinite(n) ? n : 0; }
function round2(v) { return Math.round(number(v) * 100) / 100; }
function fmt(v, dec = 2) { return number(v).toLocaleString("sr-RS", { minimumFractionDigits: dec, maximumFractionDigits: dec }); }
function formatDateLabel(v) { if (!v) return ""; const d = new Date(v); if (Number.isNaN(d.getTime())) return String(v); return d.toLocaleDateString("sr-RS"); }
function calcGsm(m) {
    const gsm = number(m?.gsm);
    if (gsm > 0) return round2(gsm);
    return round2(number(m?.debljina) * number(m?.koeficijent));
}
function kgFromMeters({ sirinaMm, duzinaM, gsm }) {
    const sirinaM = number(sirinaMm) / 1000;
    return round2((sirinaM * number(duzinaM) * number(gsm)) / 1000);
}
function metersFromKg({ sirinaMm, kg, gsm }) {
    const sirinaM = number(sirinaMm) / 1000;
    const g = number(gsm);
    if (!sirinaM || !g) return 0;
    return round2((number(kg) * 1000) / (sirinaM * g));
}
function normalizeStatus(status) {
    const s = String(status || "").trim();
    const lower = s.toLowerCase();
    if (!s) return "dostupna";
    if (["na stanju", "dostupna", "available", "slobodna"].includes(lower)) return "dostupna";
    if (["rezervisano", "rezervisana", "reserved"].includes(lower)) return "rezervisana";
    // Delimično rezervisana rolna: deo metraže je rezervisan za nalog, ostatak je SLOBODAN
    // i sme da se koristi za druge naloge. Mora ostati vidljiva na stanju.
    if (["delimično rezervisano", "delimicno rezervisano", "delimično rezervisana", "delimicno rezervisana", "partially reserved"].includes(lower)) return "delimicno";
    if (["iskorišćeno", "iskorisceno", "potrošena", "potrosena", "potroseno", "potrošeno", "used"].includes(lower)) return "potrosena";
    if (["u proizvodnji", "u_proizvodnji", "proizvodnja", "wip"].includes(lower)) return "proizvodnja";
    if (["u štampariji", "u stampariji", "poslato u štampariju", "poslato u stampariju", "stamparija"].includes(lower)) return "stamparija";
    if (["vraćeno iz štamparije", "vraceno iz stamparije", "vraćeno iz stamparije", "vraceno iz štamparije"].includes(lower)) return "vraceno_stamp";
    if (["formatirana", "formatirano"].includes(lower)) return "formatirana";
    if (["blokirana", "blokirano"].includes(lower)) return "blokirana";
    return lower;
}
function displayStatus(status) {
    const st = normalizeStatus(status);
    if (st === "dostupna") return "Na stanju";
    if (st === "rezervisana") return "Rezervisano";
    if (st === "delimicno") return "Delimično rezervisano";
    if (st === "potrosena") return "Iskorišćeno";
    if (st === "proizvodnja") return "U proizvodnji";
    if (st === "stamparija") return "U štampariji";
    if (st === "vraceno_stamp") return "Vraćeno iz štamparije";
    if (st === "formatirana") return "Formatirana";
    if (st === "blokirana") return "Blokirana";
    return status || "Na stanju";
}
function toDbStatus(status) {
    const st = normalizeStatus(status);
    if (st === "dostupna") return "Na stanju";
    if (st === "rezervisana") return "Rezervisano";
    if (st === "delimicno") return "Delimično rezervisano";
    if (st === "potrosena") return "Iskorišćeno";
    if (st === "formatirana") return "Formatirana";
    if (st === "blokirana") return "Blokirana";
    if (st === "stamparija") return "U štampariji";
    if (st === "vraceno_stamp") return "Vraćeno iz štamparije";
    return status || "Na stanju";
}
function isRollVisibleOnStock(r) {
    const st = normalizeStatus(r?.status);
    // "delimicno" MORA biti ovde — inače rolna sa delimičnom rezervacijom nestane
    // i sa stanja i sa rezervisanih (postoji u bazi, ali je nigde ne vidiš).
    // "stamparija"/"vraceno_stamp" — rezervisan materijal koji je otišao/vratio se; ostaje vidljiv.
    return ["dostupna", "rezervisana", "delimicno", "formatirana", "stamparija", "vraceno_stamp"].includes(st) && number(r?.metraza_ost ?? r?.duzina ?? r?.metraza) > 0;
}

// Slobodni metri rolne = ukupna metraža − već rezervisano (za druge naloge).
function slobodnoNaRolni(r) {
    const uk = number(r?.metraza_ost ?? r?.duzina ?? r?.metraza);
    return Math.max(0, uk - number(r?.rezervisano));
}
function statusColor(s) {
    const st = normalizeStatus(s);
    if (st === "rezervisana") return "#f59e0b";
    if (st === "potrosena") return "#ef4444";
    if (st === "proizvodnja") return "#7c3aed";
    if (st === "stamparija") return "#7c3aed";
    if (st === "vraceno_stamp") return "#0ea5e9";
    if (st === "formatirana") return "#2563eb";
    if (st === "blokirana") return "#6d28d9";
    return "#059669";
}
function ensureMaterials() {
    const current = safeRead(LS_MATERIJALI, null);
    if (!Array.isArray(current) || current.length === 0) {
        safeWrite(LS_MATERIJALI, DEFAULT_MATERIALS);
        return DEFAULT_MATERIALS;
    }
    return current;
}
function normalizeMaterial(m) {
    const gsm = calcGsm(m);
    return {
        id: m.id || makeId("MAT"),
        vrsta: m.vrsta || "BOPP",
        komercijalnaOznaka: m.komercijalnaOznaka || m.naziv || "Novi materijal",
        proizvodjac: m.proizvodjac || "",
        debljina: number(m.debljina),
        koeficijent: number(m.koeficijent),
        gsm,
        jedinica: m.jedinica || (number(m.gsm) > 0 && !number(m.debljina) ? "g/m²" : "µ"),
        cenaKg: number(m.cenaKg),
        napomena: m.napomena || "",
    };
}
function materialLabel(m) {
    if (!m) return "—";
    const dim = m.jedinica === "g/m²" || !number(m.debljina) ? `${fmt(m.gsm, 1)} g/m²` : `${m.debljina}µ / ${fmt(calcGsm(m), 1)} g/m²`;
    const oznaka = m.oznaka || m.oznaka_materijala || m.komercijalnaOznaka || "—";
    return `${m.vrsta} · ${oznaka} · ${m.proizvodjac || "—"} · ${dim}`;
}
function cleanOznaka(value, vrsta = "") {
    let v = String(value || "").trim();
    const t = String(vrsta || "").trim();
    if (t && v.toLowerCase().startsWith(t.toLowerCase() + " ")) v = v.slice(t.length).trim();
    return v;
}
function rollOznaka(r) {
    return cleanOznaka(r?.oznaka_materijala || r?.oznaka || r?.komercijalnaOznaka || r?.materijal || "", r?.vrsta);
}
function crevoLabel(r) {
    const n = String(r?.napomena || "");
    const tag = n.match(/⟨CREVO×(\d+)⟩/i);
    if (tag) return "CREVO ×" + tag[1];
    if (/crevo/i.test(n)) { const m = n.match(/×\s*(\d+)/); return m ? ("CREVO ×" + m[1]) : "CREVO"; }
    return null;
}
function napomenaText(r) {
    return String(r?.napomena || "").replace(/\s*⟨CREVO×\d+⟩\s*/gi, "").trim();
}
// Dodaje NOVU napomenu na postojeće (ne pregazi). Svaka linija: [datum · akcija] tekst.
// Tako se sve napomene akumuliraju — istorija napomena na rolni.
function dodajNapomenu(staraNapomena, novaNapomena, akcija) {
    const nova = String(novaNapomena || "").trim();
    if (!nova) return staraNapomena || "";
    const datum = new Date().toLocaleString("sr-RS");
    const prefiks = akcija ? `[${datum} · ${akcija}]` : `[${datum}]`;
    const red = `${prefiks} ${nova}`;
    const staro = String(staraNapomena || "").trim();
    return staro ? (staro + "\n" + red) : red;
}
function rolnaUkupnoM(r) { return number(r?.duzina ?? r?.metraza_ost ?? r?.metraza) || 0; }
function rolnaRezM(r) { return number(r?.rezervisano) || 0; }
function rolnaSlobodnoM(r) { return Math.max(0, rolnaUkupnoM(r) - rolnaRezM(r)); }
// EFEKTIVNI (prikazani) status rolne — isti kao badge u tabeli: rolna koja ima
// i rezervisanih i SLOBODNIH metara prikazuje se kao „Delimično" bez obzira na
// upisani r.status. Filter mora da gleda ovo, inače „Delimično rezervisano“
// ne nalazi rolne čiji je status u bazi npr. „Na stanju“.
function efektivniStatus(r) {
    const base = normalizeStatus(r?.status);
    // Statusi sa posebnim badge-om (ne računaju „Delimično“) — status je merodavan.
    // „blokirana" (npr. oštećena/zamenjena) UVEK ostaje blokirana, bez obzira na metre,
    // da se vidi u tabeli i nađe filterom „Blokirana".
    if (["proizvodnja", "stamparija", "vraceno_stamp", "blokirana"].includes(base)) return base;
    const total = rolnaUkupnoM(r);
    let rez = Math.min(total, rolnaRezM(r));
    if (rez === 0 && base === "rezervisana") rez = total; // starija puna rezervacija bez metara
    const slob = Math.max(0, total - rez);
    if (rez > 0 && slob > 0) return "delimicno";
    return base;
}
const CREVO_BADGE = { display: "inline-block", background: "#faf5ff", color: "#6d28d9", border: "1px solid #e9d5ff", borderRadius: 6, padding: "1px 7px", fontSize: 10, fontWeight: 900, marginLeft: 6, verticalAlign: "middle", whiteSpace: "nowrap" };
function mapDbRollToEngine(r = {}) {
    const vrsta = r.vrsta || r.tip || r.materijal || "Nedefinisano";
    const oznaka = cleanOznaka(r.oznaka_materijala || r.oznaka || r.komercijalnaOznaka || "", vrsta);
    return {
        ...r,
        qr: r.qr || r.qr_code || r.br_rolne || r.broj_rolne || String(r.id || ""),
        vrsta,
        pod_vrsta: r.pod_vrsta || r.podvrsta || "",
        oznaka_materijala: oznaka,
        materijal: vrsta,
        komercijalnaOznaka: oznaka,
        proizvodjac: r.proizvodjac || r.dobavljac || "",
        debljina: r.debljina ?? r.deb ?? 0,
        sirina: r.sirina ?? 0,
        duzina: r.metraza_ost ?? r.metraza ?? r.duzina ?? 0,
        kg: r.kg_neto ?? r.kg ?? r.kg_bruto ?? 0,
        datum: r.datum_prijema || r.datum || r.created_at || "",
        datum_ulaza: r.datum_prijema || r.datum || r.created_at || "",
        datum_proizvodnje: r.datum_proizvodnje || "",
        status: r.status || "Na stanju",
        lokacija: r.lokacija || "Magacin",
        cenaKg: number(r.cena_kg),
        cena_kg: number(r.cena_kg),
        vrednost: number(r.vrednost) || (number(r.kg_neto ?? r.kg ?? r.kg_bruto) * number(r.cena_kg)),
    };
}
function rollQrPayload(r) {
    // QR etiketa nosi stabilan MAROPACK format.
    // U QR-u je samo ključ rolne, a podaci se posle skeniranja čitaju iz Supabase magacin tabele.
    const code = String(r?.qr || r?.qr_code || r?.br_rolne || r?.broj_rolne || r?.id || "").trim();
    return code ? `MAROPACK|ROLNA|${code}` : "";
}

function pick(row = {}, keys = []) {
    if (!row || typeof row !== "object") return "";
    const entries = Object.entries(row);
    for (const key of keys) {
        const wanted = String(key || "").trim().toLowerCase();
        const exact = entries.find(([k]) => String(k || "").trim().toLowerCase() === wanted);
        if (exact && exact[1] !== undefined && exact[1] !== null && String(exact[1]).trim() !== "") return exact[1];
    }
    for (const key of keys) {
        const wanted = String(key || "").trim().toLowerCase();
        const partial = entries.find(([k]) => String(k || "").trim().toLowerCase().includes(wanted));
        if (partial && partial[1] !== undefined && partial[1] !== null && String(partial[1]).trim() !== "") return partial[1];
    }
    return "";
}

function normalizePackingRow(row = {}) {
    const br = String(pick(row, ["br_rolne", "broj rolne", "roll no", "roll_no", "reel", "reel code", "qr"])).trim();
    const qr = String(pick(row, ["qr", "br_rolne", "broj rolne", "roll no", "roll_no", "reel code"])).trim();
    return {
        ...row,
        br_rolne: br,
        qr: qr || br,
        vrsta: pick(row, ["vrsta", "type", "material", "materijal"]),
        pod_vrsta: pick(row, ["pod vrsta", "pod_vrsta", "podvrsta", "subtype", "podtip"]),
        oznaka_materijala: pick(row, ["oznaka_materijala", "oznaka materijala", "oznaka", "material code", "code"]),
        komercijalnaOznaka: pick(row, ["komercijalnaOznaka", "oznaka_materijala", "oznaka materijala", "komercijalna oznaka", "oznaka", "commercial name", "naziv", "materijal"]),
        proizvodjac: pick(row, ["proizvodjac", "proizvođač", "manufacturer", "supplier", "dobavljac", "dobavljač"]),
        debljina: number(pick(row, ["debljina", "deb", "thickness", "mic", "µ"])),
        koeficijent: number(pick(row, ["koeficijent", "gustina", "density"])),
        gsm: number(pick(row, ["gsm", "g/m2", "g/m²", "gramatura"])),
        sirina: number(pick(row, ["sirina", "širina", "width", "sirina mm", "width mm"])),
        duzina: number(pick(row, ["duzina", "dužina", "m", "metara", "length", "meter", "meters"])),
        kg: number(pick(row, ["kg", "kilograma", "net weight", "net", "weight", "tezina", "težina"])),
        kg_bruto: number(pick(row, ["kg_bruto", "gross weight", "gross", "bruto"])),
        palet: String(pick(row, ["palet", "pallet", "pallet no", "plt.no"])).trim(),
        lot: String(pick(row, ["lot", "batch", "sarza", "šarža", "serija"])).trim(),
        lokacija: String(pick(row, ["lokacija", "location", "skladiste", "magacin"])).trim(),
        datum: String(pick(row, ["datum", "date", "datum ulaza"])).trim(),
        datum_proizvodnje: String(pick(row, ["datum_proizvodnje", "datum proizvodnje", "production date", "date of production"])).trim(),
        hilzna_mm: number(pick(row, ["hilzna_mm", "id", "diam ins", "diam. ins", "inner", "core"])),
        spoljasnji_precnik_mm: number(pick(row, ["spoljasnji_precnik_mm", "od", "diam outs", "diam. outs", "outer"])),
    };
}

function parsePackingText(text = "") {
    const lines = String(text || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) return [];
    const sep = lines[0].includes(";") ? ";" : lines[0].includes("\t") ? "\t" : ",";
    const headers = lines[0].split(sep).map((h) => h.trim());
    return lines.slice(1).map((line) => {
        const parts = line.split(sep).map((x) => x.trim());
        const obj = {};
        headers.forEach((h, i) => { obj[h] = parts[i] || ""; });
        return normalizePackingRow(obj);
    }).filter((r) => r.vrsta || r.komercijalnaOznaka || r.sirina || r.duzina || r.kg);
}

function parseNumSmart(value) {
    let v = String(value ?? "").trim().replace(/\s+/g, "");
    if (!v) return 0;
    // 1.020 u italijanskim/rossella dokumentima je 1020, dok 904,0 znači 904.0
    if (v.includes(",")) return Number(v.replace(/\./g, "").replace(",", ".")) || 0;
    if (/^\d{1,3}\.\d{3}$/.test(v)) return Number(v.replace(".", "")) || 0;
    return Number(v) || 0;
}
function detectVrstaFromText(text, fallback = "") {
    const t = String(text || fallback || "").toUpperCase();
    if (t.includes("BOPA")) return "BOPA";
    if (t.includes("BOPP")) return "BOPP";
    if (t.includes("PET")) return "PET";
    if (t.includes("CPP")) return "CPP";
    if (t.includes("CLAY COATED") || t.includes("PAPIR") || t.includes("PAPER")) return "PAPIR";
    if (t.includes("LDPE") || t.includes("PE")) return "LDPE";
    return fallback || "Nedefinisano";
}
function coeffByVrsta(vrsta) {
    const v = String(vrsta || "").toUpperCase();
    if (v.includes("BOPA") || v.includes("OPA") || v.includes("PA")) return 1.14;
    if (v.includes("PET")) return 1.4;
    if (v.includes("ALU")) return 2.71;
    if (v.includes("PE") || v.includes("LDPE")) return 0.925;
    return 0.91;
}
function calcMetersFromKgFallback({ kg, sirina, debljina, vrsta, gsm }) {
    const g = number(gsm) || number(debljina) * coeffByVrsta(vrsta);
    return metersFromKg({ sirinaMm: sirina, kg, gsm: g });
}
function parsePlastchimPacking(text = "") {
    const rows = [];
    const t = String(text || "");
    const date = (t.match(/Packing list Date:\s*([0-9.]+)/i) || [])[1] || "";
    const product = (t.match(/PRODUCT:\s*([^\n]+)/i) || [])[1] || "BOPP film";
    const vrsta = detectVrstaFromText(product, "BOPP");

    // pod-vrsta kako je u našoj centralnoj listi (Transparent/Matt/Pearl/White/Metalized)
    const podVrstaFromCode = (v, code) => {
        const c = String(code || "").toUpperCase();
        if (/M$/.test(c) || c.includes("MAT")) return "Matt";
        if (c.includes("PEARL") || c.includes("SEDEF")) return "Pearl";
        if (c.includes("WHITE") || c.includes("BEL")) return "White";
        if (c.includes("MET")) return "Metalized";
        return "Transparent";
    };

    // PDF često lomi red usred kolona — zato spljoštimo CEO tekst i hvatamo
    // rolne globalno, ankerisani na hilznu 152 (brojevi mogu imati razmake "1 260" / "16 757").
    // 7655563 138036.1 FXCAF 25 1 260 152 772 16 757 477.00 506.00
    const flat = t.replace(/\s+/g, " ");
    // mapa: narudžbenica (6 cifara) -> referentni datum iz "Reff.Doc.: 138036 0056/2026-14.04.2026"
    const orderDate = {};
    const od = /(\d{6})\s+\d{2,4}\/\d{4}-(\d{2}\.\d{2}\.\d{4})/g;
    let dm;
    while ((dm = od.exec(flat))) orderDate[dm[1]] = dm[2];

    const re = /(\d{6,8})\s+(\d{3,6}\.\d{1,3})\s+([A-Z]{2,7})\s+(\d{2,3})\s+([\d ]+?)\s+152\s+(\d{3,4})\s+([\d ]+?)\s+(\d+[.,]\d{1,2})\s+(\d+[.,]\d{1,2})/g;
    let m;
    while ((m = re.exec(flat))) {
        const rollNo = m[1];
        const palletTok = m[2];
        const orderNo = palletTok.split(".")[0] || "";
        const oznaka = m[3];
        rows.push({
            br_rolne: rollNo,
            qr: rollNo,
            vrsta,
            pod_vrsta: podVrstaFromCode(vrsta, oznaka),
            oznaka_materijala: oznaka,
            komercijalnaOznaka: oznaka,
            proizvodjac: "Plastchim",
            debljina: parseNumSmart(m[4]),
            sirina: parseNumSmart(m[5]),
            duzina: parseNumSmart(m[7]),
            kg: parseNumSmart(m[8]),
            kg_bruto: parseNumSmart(m[9]),
            lot: rollNo,                         // lot jedinstven po rolni (= broj rolne)
            palet: palletTok,
            hilzna_mm: 152,
            spoljasnji_precnik_mm: parseNumSmart(m[6]),
            datum: date,
            datum_proizvodnje: orderDate[orderNo] || date || "",
            napomena: "",
        });
    }
    return rows;
}

function parseTaghleefPacking(text = "") {
    const rows = [];
    const t = String(text || "");
    const date = (t.match(/Document no:\s*Date:[\s\S]*?\n\s*\d+\s+([0-9.]+)/i) || t.match(/\b(\d{2}\.\d{2}\.\d{4})\b/) || [])[1] || "";
    const flat = t.replace(/\s+/g, " ");

    // Taghleef format iz PDF-a:
    // 110949959 122607302003000 NATIVIA NTSS 30 1650 TO 904,0 14700 152 783 1 13.02.2026
    const re = /(\d{9})\s+(\d{12,})\s+([A-Z0-9\s]+?)\s+(\d+(?:,\d+)?)\s+(\d{4,6})\s+(\d+)\s+(\d+)\s+\d+\s+(\d{2}\.\d{2}\.\d{4})/g;
    let m;
    while ((m = re.exec(flat))) {
        const palletNo = m[1];
        const reelCode = m[2];
        const item = m[3].trim().replace(/\s+/g, " ");
        const kg = parseNumSmart(m[4]);
        const duzina = parseNumSmart(m[5]);
        const inner = parseNumSmart(m[6]);
        const outer = parseNumSmart(m[7]);
        const prodDate = m[8];

        const tokens = item.split(/\s+/).filter(Boolean);
        let debljina = 0;
        let sirina = 0;
        for (let i = tokens.length - 2; i >= 0; i--) {
            if (/^\d{1,3}$/.test(tokens[i]) && /^\d{3,4}$/.test(tokens[i + 1])) {
                debljina = parseNumSmart(tokens[i]);
                sirina = parseNumSmart(tokens[i + 1]);
                break;
            }
        }

        const oznaka = item.replace(/\s+\d{1,3}\s+\d{3,4}\s+TO$/i, "").trim() || item;
        rows.push({
            br_rolne: palletNo,
            qr: palletNo,
            vrsta: detectVrstaFromText(item, "BOPP"),
            pod_vrsta: tokens.slice(0, 2).join(" "),
            oznaka_materijala: oznaka,
            komercijalnaOznaka: oznaka,
            proizvodjac: "Taghleef",
            debljina,
            sirina,
            duzina,
            kg,
            kg_bruto: 0,
            lot: reelCode,
            palet: palletNo,
            hilzna_mm: inner,
            spoljasnji_precnik_mm: outer,
            datum: date,
            datum_proizvodnje: prodDate,
        });
    }
    return rows;
}

function parseInterGradexPacking(text = "") {
    const rows = [];
    const t = String(text || "");
    const date = (t.match(/Datum:\s*([0-9.]+)/i) || [])[1] || "";
    let current = null;

    for (const rawLine of t.split(/\r?\n/)) {
        let line = rawLine.trim().replace(/\s+/g, " ");
        if (!line) continue;
        // Skini vodeće znakove stabla/uvlačenja iz PDF-a (└─, ├─, ⊟, •, itd.) da ^ regex uhvati red
        line = line.replace(/^[^0-9A-Za-zА-Яа-я]+/, "").trim();
        if (!line) continue;

        // Header:
        // 9976 BOPP FILM RBT - 1215X18 7,359.220 Kg
        // 9291 BOPA FILM KUNSHAN 960X15 298.100 Kg
        const header = line.match(/^(\d{3,5})\s+(.+?)\s+([\d.,]+)\s*Kg$/i);
        if (header) {
            const sifra = header[1];
            const desc = header[2].trim();
            const dim = desc.match(/(\d{3,4})\s*[Xx]\s*(\d+(?:[.,]\d+)?)/);
            const vrsta = detectVrstaFromText(desc, "");
            const oznakaRaw = desc.replace(/\s*-\s*/g, " ").replace(/\d{3,4}\s*[Xx]\s*\d+(?:[.,]\d+)?/g, "").replace(/\s+/g, " ").trim();
            current = {
                sifra,
                vrsta,
                oznaka_materijala: cleanOznaka(oznakaRaw, vrsta),
                komercijalnaOznaka: cleanOznaka(oznakaRaw, vrsta),
                sirina: dim ? parseNumSmart(dim[1]) : 0,
                debljina: dim ? parseNumSmart(dim[2]) : 0,
            };
            continue;
        }

        // Roll:
        // 0001382907 425.260 Kg 225249004 RBT
        const r = line.match(/^(0*\d{6,})\s+([\d.,]+)\s*Kg\s+(\S+)\s+(.+)$/i);
        if (r && current) {
            const rollNo = r[1];
            const kg = Number(String(r[2]).replace(/,/g, "")) || 0; // US-format: 298.100 = 298.1 ; 7,359.220 = 7359.22
            const lot = r[3];
            const tech = r[4].trim();
            const duzina = current.sirina && current.debljina
                ? calcMetersFromKgFallback({ kg, sirina: current.sirina, debljina: current.debljina, vrsta: current.vrsta })
                : 0;

            rows.push({
                br_rolne: rollNo,
                qr: rollNo,
                ...current,
                proizvodjac: "Inter Gradex",
                kg,
                kg_bruto: kg,
                duzina,
                lot,
                palet: current.sifra,
                datum: date,
                napomena: tech,
            });
        }
    }
    return rows;
}

function parseRossellaPacking(text = "") {
    const rows = [];
    const t = String(text || "");
    const date = (t.match(/1\/\s*704\s*([0-9/]+)/i) || t.match(/(\d{2}\/\d{2}\/\d{4})/) || [])[1] || "";
    const lines = t.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    let gross = 0, net = 0, pallet = "", sch = "";

    for (const line of lines) {
        const g = line.match(/Gross wt\.?\s*Kg:\s*([\d.]+)\s+Net wt\.?\s*Kg:\s*([\d.]+)/i);
        if (g) { gross = parseNumSmart(g[1]); net = parseNumSmart(g[2]); continue; }

        const p = line.match(/Pallet\s*:\s*(\d+).*?Sch\.?\s*:\s*([^\s]+)/i);
        if (p) { pallet = p[1]; sch = p[2]; continue; }

        if (/CLAY COATED|WHITE|PAPER/i.test(line)) {
            const mm = line.match(/(\d{2,3})\s*g\s*-\s*(\d{3,4})\s*mm/i);
            const len = line.match(/U\d+\/\d+\s+1\s+([\d.]+)/i) || line.match(/\s1\s+([\d.]+)\s+[\d.,]+\s+[\d.,]+\s+[\d.]+$/);
            const gsm = mm ? parseNumSmart(mm[1]) : 0;
            const sirina = mm ? parseNumSmart(mm[2]) : 0;
            const duzina = len ? parseNumSmart(len[1]) : 0;
            if (pallet && sirina && (duzina || net)) {
                rows.push({
                    br_rolne: String(pallet),
                    qr: String(pallet),
                    vrsta: "PAPIR",
                    pod_vrsta: "Clay Coated",
                    oznaka_materijala: `CLAY COATED - WHITE - ${gsm}g`,
                    komercijalnaOznaka: `CLAY COATED - WHITE - ${gsm}g`,
                    proizvodjac: "Rossella",
                    debljina: 0,
                    gsm,
                    sirina,
                    duzina,
                    kg: net,
                    kg_bruto: gross,
                    lot: sch,
                    palet: pallet,
                    datum: date,
                });
            }
        }
    }
    return rows;
}

function parseSumilonPacking(text = "") {
    // SAJ INDUSTRIES / SUMILON — "DETAIL PACKING LIST" (PET film role)
    // Kolone: Pallet No | Roll No. | Mic | Core ID(inch) | Width(mm) | Length(mtr) | Joint | GR weight w/pallet | Tare | Net Wt | Tret
    const rows = [];
    const t = String(text || "");
    const flat = t.replace(/\s+/g, " ");
    const datum = (flat.match(/Dated[:\s]*([0-9.]{6,})/i) || [])[1] || "";
    const delivery = (flat.match(/Delivery No\.?[:\s]*([0-9]+)/i) || [])[1] || "";
    const invoice = (flat.match(/Invoice no[:\s]*([0-9]+)/i) || [])[1] || "";
    const salesOrder = (flat.match(/Sales Order No\.?[:\s]*([0-9]+)/i) || [])[1] || "";
    const product = (flat.match(/((?:CT\s+)?PET\s+FILM[^.]*?MIC)/i) || [])[1] || "PET FILM";
    const vrsta = detectVrstaFromText(product, "PET");
    const n = (s) => Number(String(s || "").replace(/,/g, "")) || 0;

    // 001 B000222287 50.0 6 1,000 8,850  1,308.800 68.000 623.300 S-102
    const re = /\b(\d{1,3})\s+([A-Z]\d{9})\s+(\d{2,3}(?:\.\d+)?)\s+(\d{1,2})\s+([\d,]+)\s+([\d,]+)\s+([\d,]+\.\d{2,3})\s+([\d,]+\.\d{2,3})\s+([\d,]+\.\d{2,3})(?:\s+(S-?\d+))?/g;
    let m;
    while ((m = re.exec(flat))) {
        const rollNo = m[2];
        rows.push({
            br_rolne: rollNo,
            qr: rollNo,
            vrsta,
            oznaka_materijala: "",
            komercijalnaOznaka: product.replace(/\s+/g, " ").trim(),
            proizvodjac: "Sumilon",
            debljina: n(m[3]),
            sirina: n(m[5]),
            duzina: n(m[6]),
            kg: n(m[9]),        // Net Wt. (po rolni)
            kg_bruto: 0,        // GR je po paleti (deljen), ne po rolni
            lot: rollNo,
            palet: m[1],
            hilzna_mm: Math.round(n(m[4]) * 25.4), // 6" -> 152 mm
            datum,
            datum_proizvodnje: datum || "",
            napomena: ["Sumilon PL", delivery && ("Delivery " + delivery), invoice && ("Invoice " + invoice), salesOrder && ("SO " + salesOrder)].filter(Boolean).join(" · "),
        });
    }
    return rows;
}

function parseUniversalPackingText(text = "") {
    const t = String(text || "");
    let rows = [];

    if (/PLASTCHIM|ПЛАСТХИМ|Packing list Date|Film Type Thikness|Film Type Thickness/i.test(t)) {
        rows = parsePlastchimPacking(t);
    } else if (/Taghleef|CSOMAGLISTA|NATIVIA|Reel Code Item Kg Length/i.test(t)) {
        rows = parseTaghleefPacking(t);
    } else if (/Inter Gradex|LISTA PAKOV|L I S T A P A K O V/i.test(t)) {
        rows = parseInterGradexPacking(t);
    } else if (/Rossella|Shipping Packing List|CLAY COATED/i.test(t)) {
        rows = parseRossellaPacking(t);
    } else if (/SAJ INDUSTRIES|SUMILON|DETAIL PACKING LIST/i.test(t)) {
        rows = parseSumilonPacking(t);
    }

    if (!rows.length) {
        rows = [
            ...parsePlastchimPacking(t),
            ...parseTaghleefPacking(t),
            ...parseInterGradexPacking(t),
            ...parseRossellaPacking(t),
            ...parseSumilonPacking(t),
        ];
    }

    if (!rows.length) rows = parsePackingText(t);

    return rows
        .map(normalizePackingRow)
        .filter((r) => r.br_rolne || r.qr)
        .map((r) => ({
            ...r,
            br_rolne: r.br_rolne || r.qr || makeId("ROLNA"),
            qr: r.qr || r.br_rolne || makeId("ROLNA"),
            metraza: r.duzina,
            metraza_ost: r.duzina,
            kg_neto: r.kg,
            kg_bruto: r.kg_bruto || r.kg,
            status: "Na stanju",
        }));
}

function loadPdfJsGlobal() {
    return new Promise((resolve, reject) => {
        if (window.pdfjsLib) return resolve(window.pdfjsLib);
        const script = document.createElement("script");
        script.src = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";
        script.onload = () => {
            if (!window.pdfjsLib) return reject(new Error("PDF.js nije učitan"));
            window.pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
            resolve(window.pdfjsLib);
        };
        script.onerror = () => reject(new Error("Ne mogu da učitam PDF parser. Proveri internet konekciju."));
        document.head.appendChild(script);
    });
}
async function extractPdfTextFromFile(file) {
    const pdfjsLib = await loadPdfJsGlobal();
    const buf = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
    let text = "";
    for (let p = 1; p <= pdf.numPages; p++) {
        const page = await pdf.getPage(p);
        const content = await page.getTextContent();
        // Grupiši stavke po Y koordinati u redove, pa sortiraj unutar reda po X —
        // da ceo red (rolna) ostane na okupu bez obzira na redosled stavki iz PDF-a.
        const lines = {};
        for (const it of content.items) {
            const tr = it.transform || [1, 0, 0, 1, 0, 0];
            const y = Math.round((tr[5] || 0));
            const x = tr[4] || 0;
            (lines[y] = lines[y] || []).push({ x, s: it.str || "" });
        }
        const ys = Object.keys(lines).map(Number).sort((a, b) => b - a);
        for (const y of ys) {
            text += lines[y].sort((a, b) => a.x - b.x).map((o) => o.s).join(" ") + "\n";
        }
        text += "\n";
    }
    return text;
}
async function loadTesseractGlobal() {
    if (typeof window !== "undefined" && window.Tesseract) return window.Tesseract;
    await new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = "https://cdnjs.cloudflare.com/ajax/libs/tesseract.js/5.1.1/tesseract.min.js";
        s.onload = resolve;
        s.onerror = () => reject(new Error("Ne mogu da učitam OCR (Tesseract). Proveri internet konekciju."));
        document.head.appendChild(s);
    });
    return window.Tesseract;
}
// OCR fallback: render stranice u sliku pa pročitaj tekst (za PDF sa oštećenim tekstualnim slojem/skenove)
async function extractPdfTextViaOCR(file, onProgress) {
    const pdfjsLib = await loadPdfJsGlobal();
    const Tesseract = await loadTesseractGlobal();
    const buf = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
    let text = "";
    for (let p = 1; p <= pdf.numPages; p++) {
        const page = await pdf.getPage(p);
        const viewport = page.getViewport({ scale: 2.5 });
        const canvas = document.createElement("canvas");
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const ctx = canvas.getContext("2d");
        await page.render({ canvasContext: ctx, viewport }).promise;
        const res = await Tesseract.recognize(canvas, "eng", {
            logger: (m) => {
                if (m.status === "recognizing text" && typeof onProgress === "function") {
                    onProgress(Math.round(((p - 1 + (m.progress || 0)) / pdf.numPages) * 100));
                }
            },
        });
        text += ((res && res.data && res.data.text) || "") + "\n\n";
    }
    return text;
}
function extractQrFromScan(value) {
    const raw = String(value || "").trim();
    if (!raw) return "";

    // Novi format: MAROPACK|ROLNA|ROLNA-2026-...
    if (raw.startsWith("MAROPACK|ROLNA|")) {
        return raw.split("|").slice(2).join("|").trim();
    }

    // Podrška za stare QR kodove koji su bili JSON.
    try {
        const parsed = JSON.parse(raw);
        return String(parsed.qr || parsed.qr_code || parsed.br_rolne || parsed.rola || parsed.roll || raw).trim();
    } catch {
        const match = raw.match(/ROLNA[-_A-Z0-9]+|R-[0-9A-Za-z_.;:-]+/i);
        return match ? match[0] : raw;
    }
}

export function getWarehouseMaterials() { return ensureMaterials(); }
export function findMatchingRolls(requirement = {}) {
    const rolls = safeRead(LS_ROLNE, []);
    const wantedVrsta = String(requirement.vrsta || requirement.materijal || "").toLowerCase();
    const wantedDeb = number(requirement.debljina);
    const wantedSirina = number(requirement.sirina || requirement.sirinaMm);
    const tolerance = number(requirement.tolerancijaSirine || 2);
    return rolls
        .filter((r) => isRollVisibleOnStock(r) && slobodnoNaRolni(r) > 0)
        .filter((r) => !wantedVrsta || String(r.vrsta || r.materijal || "").toLowerCase().includes(wantedVrsta))
        .filter((r) => !wantedDeb || Math.abs(number(r.debljina) - wantedDeb) < 0.01)
        .filter((r) => !wantedSirina || number(r.sirina) >= wantedSirina - tolerance)
        .sort((a, b) => number(a.sirina) - number(b.sirina));
}
export function addWarehouseRoll(roll, event = "ULAZ") {
    const rolne = safeRead(LS_ROLNE, []);
    const history = safeRead(LS_HISTORY, []);
    const item = {
        id: roll.id || makeId("R"),
        qr: roll.qr || makeId("ROLNA"),
        materijal_id: roll.materijal_id || "",
        vrsta: roll.vrsta || roll.materijal || "Nedefinisano",
        pod_vrsta: roll.pod_vrsta || "",
        oznaka_materijala: cleanOznaka(roll.oznaka_materijala || roll.oznaka || roll.komercijalnaOznaka || "", roll.vrsta || roll.materijal),
        materijal: roll.materijal || roll.vrsta || "Nedefinisano",
        komercijalnaOznaka: cleanOznaka(roll.oznaka_materijala || roll.oznaka || roll.komercijalnaOznaka || roll.materijal || "", roll.vrsta || roll.materijal),
        proizvodjac: roll.proizvodjac || "",
        debljina: number(roll.debljina),
        koeficijent: number(roll.koeficijent),
        gsm: number(roll.gsm),
        sirina: number(roll.sirina),
        duzina: number(roll.duzina),
        kg: number(roll.kg),
        lot: roll.lot || "",
        lokacija: roll.lokacija || "Magacin",
        status: roll.status || "Na stanju",
        master_nalog_id: roll.master_nalog_id || "",
        parent_qr: roll.parent_qr || "",
        datum: roll.datum || new Date().toLocaleDateString("sr-RS"),
        datum_ulaza: roll.datum_ulaza || roll.datum || new Date().toLocaleDateString("sr-RS"),
        datum_proizvodnje: roll.datum_proizvodnje || "",
        datum_poslednje_promene: roll.datum_poslednje_promene || now(),
        datum_popisa: roll.datum_popisa || "",
        popisano: !!roll.popisano,
        napomena: roll.napomena || "",
    };
    const next = [item, ...rolne.filter((r) => r.qr !== item.qr)];
    const opisDesc = [item.vrsta, item.pod_vrsta, item.oznaka_materijala, item.debljina ? `${item.debljina}${String(item.vrsta).toUpperCase() === "PAPIR" ? "g" : "µ"}` : null].filter(Boolean).join(" · ")
        + ` · ${fmt(number(item.duzina), 0)} m / ${fmt(number(item.kg), 2)} kg`
        + (item.lokacija ? ` · lokacija ${item.lokacija}` : "")
        + (roll.napomena ? ` · ${roll.napomena}` : "");
    const hist = [{ vreme: now(), operater: _operaterIme, qr: item.qr, event, opis: opisDesc, stanje: item.status }, ...history];
    safeWrite(LS_ROLNE, next);
    safeWrite(LS_HISTORY, hist);
    // NE upisujemo u magacin_istorija — DB trigger beleži INSERT rolne ('kreirana') sa user_id.
    return item;
}

function RollLabel({ roll, className = "roll-label-print" }) {
    const oznaka = rollOznaka(roll);
    return (
        <div className={className} style={{ width: "100mm", height: "140mm", background: "#fff", border: "1px solid #111827", borderRadius: 0, padding: "5mm", boxSizing: "border-box", fontFamily: "Arial, sans-serif", color: "#111827", overflow: "hidden" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "2px solid #111827", paddingBottom: 4 }}>
                <div>
                    <div style={{ fontSize: 18, fontWeight: 900, letterSpacing: .4 }}>MAROPACK</div>
                    <div style={{ fontSize: 9, fontWeight: 800 }}>ETIKETA ROLNE / QR TRACEABILITY</div>
                </div>
                <div style={{ fontSize: 9, fontWeight: 900, textTransform: "uppercase" }}>100 × 140 mm</div>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "34mm 1fr", gap: 5, marginTop: 5 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
                    <QRCodeSVG value={rollQrPayload(roll)} size={150} level="M" includeMargin={true} />
                </div>
                <div style={{ fontSize: 10, lineHeight: 1.35 }}>
                    <div style={{ fontSize: 12, fontWeight: 900, wordBreak: "break-all" }}>{roll.qr}</div>
                    <div><b>Vrsta:</b> {roll.vrsta || "—"}</div>
                    <div><b>Pod vrsta:</b> {roll.pod_vrsta || "—"}</div>
                    <div><b>Oznaka:</b> {oznaka || "—"}</div>
                    <div><b>Dobavljač:</b> {roll.proizvodjac || "—"}</div>
                </div>
            </div>
            <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 5, fontSize: 10 }}>
                <tbody>
                    <tr><td style={tdh}>DEB.</td><td style={td}>{roll.debljina || "—"} µ</td><td style={tdh}>ŠIRINA</td><td style={td}>{roll.sirina} mm</td></tr>
                    <tr><td style={tdh}>METRAŽA</td><td style={td}>{fmt(roll.duzina, 0)} m</td><td style={tdh}>KG</td><td style={td}>{fmt(roll.kg, 2)}</td></tr>
                    <tr><td style={tdh}>LOT</td><td style={td}>{roll.lot || "—"}</td><td style={tdh}>DAT. PROIZ.</td><td style={td}>{formatDateLabel(roll.datum_proizvodnje) || "—"}</td></tr>
                </tbody>
            </table>
            {roll.parent_qr && <div style={{ marginTop: 4, fontSize: 9 }}><b>Parent rolna:</b> {roll.parent_qr}</div>}
            <div style={{ marginTop: 5, borderTop: "1px solid #111", paddingTop: 4, fontSize: 8 }}>
                Skeniranjem QR koda otvara se istorija i status rolne.
            </div>
            <div style={{ marginTop: 7, borderTop: "2px solid #111", paddingTop: 6, fontSize: 13, fontWeight: 900 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 7 }}><span style={boxStyle}></span><span>Prvi ulaz</span></div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}><span style={boxStyle}></span><span>Povrat u magacin</span></div>
                <div style={{ display: "flex", alignItems: "flex-end", gap: 6, marginTop: 7 }}>
                    <span style={{ fontSize: 13, fontWeight: 900 }}>PREČNIK:</span>
                    <span style={{ flex: 1, borderBottom: "2px solid #111", height: "8mm" }}></span>
                    <span style={{ fontSize: 8, fontWeight: 700 }}>mm — upisati pri povratu</span>
                </div>
            </div>
        </div>
    );
}
const boxStyle = { display: "inline-block", width: "7mm", height: "7mm", border: "2px solid #111" };
const td = { border: "1px solid #111", padding: 3 };
const tdh = { ...td, fontWeight: 900 };

export default function RolneWarehouseEngine({ db = {}, msg, forceMobile = false }) {
    const [activeTab, setActiveTab] = useState("rolne");
    const [inputMode, setInputMode] = useState("rucno");
    const [materijali, setMaterijali] = useState([]);
    const [rolne, setRolne] = useState([]);
    const [history, setHistory] = useState([]);
    const [povratLog, setPovratLog] = useState(() => safeRead(LS_POVRAT, []));
    const [povratiDb, setPovratiDb] = useState([]);
    async function loadPovrati() {
        try {
            if (!supabase || supabase.__notConfigured) return;
            // SVE povrate (bez limita 1000) — paginacija kroz celu tabelu.
            const data = await fetchAllRows(supabase, "povrati_magacin", (q) => q.order("created_at", { ascending: false }));
            setPovratiDb((data || []).map((r) => ({
                vreme: uLokalno(r.created_at),
                operater: r.operater || "—",
                qr: r.br_rolne || r.qr || "—",
                event: "POVRAT U MAGACIN",
                opis: r.opis || `${fmt(number(r.metri), 0)} m · ${fmt(number(r.kg), 2)} kg · ${r.lokacija || "—"}`,
                metri: number(r.metri), kg: number(r.kg), lokacija: r.lokacija,
                _id: r.id,
            })));
        } catch (e) { console.warn("loadPovrati:", e?.message); }
    }
    useEffect(() => { loadPovrati(); /* eslint-disable-next-line */ }, []);
    const [operater, setOperater] = useState(() => safeRead(LS_OPERATER, null));
    const [loginForm, setLoginForm] = useState({ email: "", sifra: "" });
    const isAdmin = ADMIN_EMAILS.includes(String(operater?.email || "").trim().toLowerCase());
    // Dozvola za BRISANJE rolni (admin režim) — pored admina, i magacin2 (Mirza), kao što je imao Đorđe.
    // Daje SAMO brisanje (admin režim), NE Backup/Reset/CSV koji ostaju samo za isAdmin.
    const DELETE_EMAILS = ["magacin2@maropack.rs"];
    const canDelete = isAdmin || DELETE_EMAILS.includes(String(operater?.email || "").trim().toLowerCase());
    const { userProfile, userRole } = useAuth();
    const canReserve = true; // svi prijavljeni korisnici mogu da rezervišu
    const reserverName = userProfile?.ime || operater?.ime || userProfile?.email || operater?.email || "";
    useEffect(() => { if (operater && !isAdmin && ["predlog"].includes(activeTab)) setActiveTab("rolne"); }, [operater, isAdmin, activeTab]);

    // Praćenje poručivanja (Za poručivanje traka): poruceno / ko / KW / stiglo — pamti se u bazi.
    const porucKljuc = (m) => [String(m.vrsta || "").trim().toUpperCase(), String(m.oznaka || "").trim().toUpperCase().replace(/[^A-Z0-9]+/g, ""), Number(m.debljina) || 0, Number(m.sirina) || 0].join("|");
    const [porucStatus, setPorucStatus] = useState({});
    const porucWarnedRef = React.useRef(false);
    // Lokalne (još nepotvrđene) izmene — uvek pobede učitane iz baze, da reload/učitavanje
    // NE pregazi upravo čekirano dok upis ne stigne u bazu.
    const porucPendingRef = React.useRef({});
    async function loadPorucStatus() {
        try {
            const { data, error } = await supabase.from("porucivanje_status").select("*");
            if (error) {
                if (!porucWarnedRef.current && (error.code === "42P01" || /does not exist|relation/i.test(error.message || ""))) {
                    porucWarnedRef.current = true;
                    msg && msg("Tabela „porucivanje_status\" ne postoji u bazi — pusti SQL „porucivanje_status_setup.sql\" u Supabase SQL Editor da bi „poručeno/stiglo\" ostajalo zapamćeno.", "err");
                }
                return;
            }
            const map = {}; (data || []).forEach((r) => { map[r.mat_kljuc] = r; });
            // zadrži lokalne nepotvrđene izmene na vrhu
            setPorucStatus({ ...map, ...porucPendingRef.current });
        } catch (e) { /* noop */ }
    }
    useEffect(() => { loadPorucStatus(); }, []);
    // Ako je mount bio pre nego što je sesija bila spremna (RLS vraća prazno), učitaj opet kad se operater pojavi.
    useEffect(() => { if (operater) loadPorucStatus(); }, [operater]);
    // Kolone koje SMEMO da šaljemo u bazu (bez id/created_at — njih baza sama generiše;
    // slanje `id` na GENERATED ALWAYS koloni ruši upsert: „cannot insert a non-DEFAULT value into column id").
    const PORUC_KOLONE = ["mat_kljuc", "vrsta", "oznaka", "debljina", "sirina", "poruceno", "ko_poruceno", "poruceno_ts", "kw", "stiglo", "ko_stiglo", "stiglo_ts", "updated_at"];
    async function upsertPoruc(m, patch) {
        const kljuc = porucKljuc(m);
        const base = { mat_kljuc: kljuc, vrsta: m.vrsta || null, oznaka: m.oznaka || null, debljina: Number(m.debljina) || null, sirina: Number(m.sirina) || null };
        const merged = { ...(porucStatus[kljuc] || base), ...base, ...patch, updated_at: new Date().toISOString() };
        const row = {}; PORUC_KOLONE.forEach((k) => { if (merged[k] !== undefined) row[k] = merged[k]; });  // samo dozvoljene kolone
        porucPendingRef.current[kljuc] = { ...(porucStatus[kljuc] || {}), ...row };   // lokalno (zadrži i id iz baze za prikaz)
        setPorucStatus((p) => ({ ...p, [kljuc]: { ...(p[kljuc] || {}), ...row } }));  // optimistično
        try {
            // VAŽNO: upsert ne BACA grešku — vraća je u { error }. Ranije se nije proveravala,
            // pa je upis tiho padao i čekiranje je „nestajalo" bez poruke.
            const { error } = await supabase.from("porucivanje_status").upsert(row, { onConflict: "mat_kljuc" });
            if (error) {
                if (!porucWarnedRef.current && (error.code === "42P01" || /does not exist|relation/i.test(error.message || ""))) {
                    porucWarnedRef.current = true;
                    msg && msg("Tabela „porucivanje_status\" ne postoji u bazi — pusti SQL „porucivanje_status_setup.sql\" u Supabase da bi ostajalo zapamćeno.", "err");
                } else {
                    msg && msg("Nije sačuvano u bazu: " + (error.message || error), "err");
                }
                return; // ostaje lokalno čekirano, ali korisnik zna da nije sačuvano
            }
            delete porucPendingRef.current[kljuc];            // potvrđeno u bazi
        } catch (e) { msg && msg("Nije sačuvano: " + (e.message || e), "err"); }
    }
    const togglePoruceno = (m) => { const k = porucKljuc(m); const cur = porucStatus[k] || {}; const novo = !cur.poruceno; upsertPoruc(m, novo ? { poruceno: true, ko_poruceno: reserverName, poruceno_ts: new Date().toISOString() } : { poruceno: false, ko_poruceno: null, poruceno_ts: null, kw: null, stiglo: false }); };
    const setPorucKW = (m, kw) => upsertPoruc(m, { kw });
    const toggleStiglo = (m) => { const k = porucKljuc(m); const cur = porucStatus[k] || {}; if (!cur.poruceno) return; const novo = !cur.stiglo; upsertPoruc(m, novo ? { stiglo: true, ko_stiglo: reserverName, stiglo_ts: new Date().toISOString() } : { stiglo: false, ko_stiglo: null, stiglo_ts: null }); };
    const [filter, setFilter] = useState("");
    // AI „otvori magacin": kad AI zatraži tab i/ili pretragu, primeni ih čim se magacin otvori.
    useEffect(() => {
        try {
            const pm = (typeof window !== "undefined" && window.__MAROPACK_PENDING_MAGACIN__) || null;
            if (pm) {
                if (pm.tab) setActiveTab(pm.tab);
                if (pm.pretraga) setFilter(pm.pretraga);
                try { window.__MAROPACK_PENDING_MAGACIN__ = null; } catch (e) { }
            }
        } catch (e) { }
    }, []);
    const [columnFilters, setColumnFilters] = useState({ datum: "", datum_proizvodnje: "", vrsta: "", pod_vrsta: "", oznaka: "", proizvodjac: "", debljina: "", sirina: "", duzina: "", kg: "", lot: "", lokacija: "", status: "" });
    // Napredni filter: opsezi od-do (debljina, širina, kg, metraža)
    const [rangeFilters, setRangeFilters] = useState({ debOd: "", debDo: "", sirOd: "", sirDo: "", kgOd: "", kgDo: "", mOd: "", mDo: "" });
    // Sortiranje tabele: klik na kolonu (debljina, širina, kg, m...) menja smer
    const [sortCfg, setSortCfg] = useState({ key: "", dir: "asc" }); // key="" = bez sortiranja
    const toggleSort = (key) => setSortCfg((c) => c.key === key ? { key, dir: c.dir === "asc" ? "desc" : (c.dir === "desc" ? "" : "asc") } : { key, dir: "asc" });
    // Višestruki izbor: vrsta / pod vrsta / oznaka / proizvođač (može više vrednosti odjednom)
    const [multiSel, setMultiSel] = useState({ vrsta: [], pod_vrsta: [], oznaka: [], proizvodjac: [] });
    const toggleMulti = (polje, val) => setMultiSel((m) => { const arr = m[polje] || []; return { ...m, [polje]: arr.includes(val) ? arr.filter((x) => x !== val) : [...arr, val] }; });
    // Koji dropdown je otvoren + pretraga unutar dropdowna
    const [openDrop, setOpenDrop] = useState(null);
    const [dropQ, setDropQ] = useState({});
    useEffect(() => {
        if (!openDrop) return;
        const zatvori = () => setOpenDrop(null);
        document.addEventListener("click", zatvori);
        return () => document.removeEventListener("click", zatvori);
    }, [openDrop]);
    const [naprMore, setNaprMore] = useState(false);
    const [matFilter, setMatFilter] = useState("");
    const [selectedMatId, setSelectedMatId] = useState("");
    const [calcMode, setCalcMode] = useState("m_to_kg");
    const [precnikForm, setPrecnikForm] = useState({ spoljniPrecnik: "", hilzna: "FI76" });
    const [crevoForm, setCrevoForm] = useState({ vrsta: "", pod_vrsta: "", oznaka: "", debljina: "", sirina: "", precnik: "", hilzna: "FI76", oblik: "crevo", kCustom: "2", dobavljac: "", cenaKg: "", lot: "", lokacija: "Magacin", datum_proizvodnje: "", napomena: "", nacinUnosa: "precnik", kgUnos: "", mUnos: "" });

    // ── RASECANJE MATIČNE ROLNE ──
    // Skeniraš matičnu (npr. 1500×5000, LOT X), uneseš rasečene formate (svaki: širina + mera),
    // svaki dobija nov QR + LOT matične/N. Ostatak matične: umanji automatski ili vrati po povratu.
    const [rasecQr, setRasecQr] = useState("");
    const [rasecRoll, setRasecRoll] = useState(null); // matična rolna
    const [rasecFormati, setRasecFormati] = useState([]); // [{sirina, nacin, precnik, metri, kg, lokacija}]
    const [rasecOstatak, setRasecOstatak] = useState("umanji"); // "umanji" | "povrat"
    const [rezPopup, setRezPopup] = useState(null);
    const [rezForm, setRezForm] = useState(null);
    const [oslForm, setOslForm] = useState(null);
    const [adminMode, setAdminMode] = useState(false);
    const [form, setForm] = useState({ sirina: 840, duzina: 10000, kg: "", lot: "", lokacija: "A-01-A-01", pod_vrsta: "", datum_proizvodnje: "", napomena: "" });
    const [matForm, setMatForm] = useState({ vrsta: "BOPP", komercijalnaOznaka: "BOPP transparent 20µ", proizvodjac: "", debljina: 20, koeficijent: 0.91, gsm: 18.2, jedinica: "µ", cenaKg: 3.1, napomena: "" });
    // V45: Jedini aktivni unos materijala ide preko Material Master logike.
    // Nema duplog ručnog kucanja: VRSTA -> OZNAKA -> DEBLJINA -> auto koef/gm2/naziv.
    const [materialPick, setMaterialPick] = useState({ vrsta: "BOPP", pod_vrsta: "Transparent", oznaka: "FXC", debljina: 20, proizvodjac: "", cenaKg: "", koeficijent: "", napomena: "" });
    // Kaširana (spojena) rolna — 2-4 sloja, svaki iz iste Material master baze.
    const [layers, setLayers] = useState([
        { vrsta: "BOPP", pod_vrsta: "Transparent", oznaka: "FXC", debljina: 20 },
        { vrsta: "PE", pod_vrsta: "", oznaka: "", debljina: 50 },
        { vrsta: "ALU", pod_vrsta: "", oznaka: "", debljina: 7 },
        { vrsta: "PET", pod_vrsta: "", oznaka: "PET HS", debljina: 12 },
    ]);
    const [layerCount, setLayerCount] = useState(2);
    const [lepakGsm, setLepakGsm] = useState(2.5);
    const [compositeCenaKg, setCompositeCenaKg] = useState("");
    const [materialDropdowns, setMaterialDropdowns] = useState(FALLBACK_MATERIAL_DROPDOWNS);
    const [materialMaster, setMaterialMaster] = useState([]);
    const [materialPrices, setMaterialPrices] = useState({});
    const crevoCalc = useMemo(() => {
        const k = crevoForm.oblik === "ravna" ? 1 : (crevoForm.oblik === "custom" ? (number(crevoForm.kCustom) || 1) : 2);
        const vU = String(crevoForm.vrsta || "").toUpperCase();
        const deb = number(crevoForm.debljina);
        // 1) tačno poklapanje vrsta+oznaka+debljina
        const m = materialMaster.find((x) => String(x.vrsta || "").toUpperCase() === vU
            && (!crevoForm.oznaka || String(x.oznaka || "").toUpperCase() === String(crevoForm.oznaka || "").toUpperCase())
            && Number(x.debljina) === deb);
        // 2) gustine (g/cm³) za izračun g/m² = debljina(µm) × gustina
        const GUSTINA = { PET: 1.40, BOPP: 0.91, OPP: 0.91, CPP: 0.905, PE: 0.923, LDPE: 0.923, HDPE: 0.95, PEHD: 0.95, PA: 1.14, OPA: 1.14, NYLON: 1.14, ALU: 2.71, PVC: 1.30, EVOH: 1.17, PLA: 1.25, BIOFOLIJA: 1.25 };
        let gsm = m ? (number(m.gsm) || round2(number(m.debljina) * number(m.koeficijent))) : 0;
        if (!gsm) {
            if (vU === "PAPIR") { gsm = deb; } // za papir je „debljina" zapravo g/m²
            else {
                const vMatch = materialMaster.find((x) => String(x.vrsta || "").toUpperCase() === vU && number(x.koeficijent));
                const koef = vMatch ? number(vMatch.koeficijent) : (GUSTINA[vU] || 0);
                if (deb && koef) gsm = round2(deb * koef);
            }
        }
        const baznaCena = m ? number(m.cenaKg ?? m.cena_kg) : (() => { const v = materialMaster.find((x) => String(x.vrsta || "").toUpperCase() === vU && number(x.cenaKg ?? x.cena_kg)); return v ? number(v.cenaKg ?? v.cena_kg) : 0; })();
        const razvijena = round2(number(crevoForm.sirina) * k);
        // Metraža: iz PREČNIKA (default), iz KG, ili DIREKTNO uneta (metri).
        const meters = crevoForm.nacinUnosa === "kg"
            ? metersFromKg({ sirinaMm: razvijena, kg: crevoForm.kgUnos, gsm })
            : crevoForm.nacinUnosa === "metri"
                ? (number(crevoForm.mUnos) || 0)
                : estimateMetersFromDiameter({ debljina: deb * k }, crevoForm.precnik, crevoForm.hilzna);
        const kg = crevoForm.nacinUnosa === "kg"
            ? (number(crevoForm.kgUnos) || 0)
            : kgFromMeters({ sirinaMm: razvijena, duzinaM: meters, gsm });
        const cenaKg = number(crevoForm.cenaKg) || baznaCena;
        const vrednost = round2(kg * cenaKg);
        return { k, gsm, meters, razvijena, kg, cenaKg, baznaCena, vrednost };
    }, [crevoForm, materialMaster]);
    const [req, setReq] = useState({ vrsta: "BOPP", debljina: 20, sirina: 840, potrebniM: 5000 });
    const [labelRoll, setLabelRoll] = useState(null);
    const [bulkLabels, setBulkLabels] = useState([]);
    const [selectedRolls, setSelectedRolls] = useState([]);
    const [packingText, setPackingText] = useState("Vrsta;Oznaka;Proizvođač;Debljina;Širina;m;kg;Lot;Lokacija;Datum\nBOPP;BOPP transparent 20µ;Dobavljač;20;840;10000;;LOT-1;A-01;");
    const [packingRows, setPackingRows] = useState([]);
    const [popisQr, setPopisQr] = useState("");
    const [popisRoll, setPopisRoll] = useState(null);
    const [popisForm, setPopisForm] = useState({ duzina: "", kg: "", lokacija: "", napomena: "" });
    // Opseg popisa: "SVE" (sve rolne na stanju) | "BEZ" (bez lokacije) | "MAG:X" (ceo magacin) | "LOK:<lokacija>".
    const [popisScope, setPopisScope] = useState("SVE");
    // Sesija popisa se pamti u localStorage — napredak preživi osvežavanje telefona (izvor istine je
    // `datum_poslednjeg_popisa` na rolni u bazi; sesija daje početni trenutak od kog se broji).
    const _popisSesStored = (() => { try { return JSON.parse(localStorage.getItem("maropack_popis_session") || "null"); } catch (e) { return null; } })();
    const [popisSessionId, setPopisSessionId] = useState(() => (_popisSesStored && _popisSesStored.id) || `POPIS-${new Date().toISOString().slice(0, 10)}-${Date.now().toString().slice(-6)}`);
    const [popisSessionStart, setPopisSessionStart] = useState(() => (_popisSesStored && _popisSesStored.start) || new Date().toISOString());
    const [popisBusy, setPopisBusy] = useState(false);
    const [popisScanned, setPopisScanned] = useState({});
    // v: ZAJEDNIČKA akcija popisa (deljena za sve koji popisuju; preživi dane i više telefona).
    // Kad je aktivna, "popisano" = datum_poslednjeg_popisa ≥ kampanja.started_at (isto za sve).
    const [popisKampanja, setPopisKampanja] = useState(null);
    // v: POSLEDNJA kampanja (aktivna ILI zatvorena) — da izvoz „popisano/nepopisano" radi i POSLE
    //    zatvaranja popisa (inače bi popisKampanja=null resetovao sve na „nepopisano").
    const [popisZadnja, setPopisZadnja] = useState(null);
    // Broj popisanih u aktivnoj kampanji — DIREKTNO iz baze (COUNT), da svi telefoni vide isti,
    // tačan napredak i kad im velika lista rolni nije učitana (npr. zastareo token / spor load).
    const [popisBrojac, setPopisBrojac] = useState(null);
    const [popisFilter, setPopisFilter] = useState("nepopisane"); // "sve" | "popisane" | "nepopisane"
    const [popisPretraga, setPopisPretraga] = useState("");
    // Zapamti sesiju kad se napravi/promeni (da osvežavanje nastavi isti popis).
    useEffect(() => { try { localStorage.setItem("maropack_popis_session", JSON.stringify({ id: popisSessionId, start: popisSessionStart })); } catch (e) { } }, [popisSessionId, popisSessionStart]);
    // v: Učitaj AKTIVNU akciju popisa i prati je uživo — svi telefoni dele istu akciju.
    useEffect(() => {
        let alive = true;
        async function loadKampanja() {
            try {
                const { data } = await supabase.from("popis_kampanja").select("*").eq("aktivna", true).order("started_at", { ascending: false }).limit(1);
                const k = (Array.isArray(data) && data[0]) ? data[0] : null;
                if (!alive) return;
                setPopisKampanja(k);
                // POSLEDNJA kampanja (bez obzira na aktivna) — referenca za izvoz i posle zatvaranja.
                try {
                    const { data: zd } = await supabase.from("popis_kampanja").select("*").order("started_at", { ascending: false }).limit(1);
                    const z = (Array.isArray(zd) && zd[0]) ? zd[0] : k;
                    if (alive) setPopisZadnja(z || k);
                } catch (e) { if (alive && k) setPopisZadnja(k); }
                // NE diramo per-uređaj sesiju (stari popis radi samostalno); kampanja je zasebna.
            } catch (e) { /* tabela možda ne postoji još — popis radi i bez toga (lokalno) */ }
        }
        loadKampanja();
        let ch = null;
        try {
            ch = supabase.channel("popis_kampanja_sync_" + Math.random().toString(36).slice(2))
                .on("postgres_changes", { event: "*", schema: "public", table: "popis_kampanja" }, () => loadKampanja())
                .subscribe();
        } catch (e) { /* noop */ }
        return () => { alive = false; try { ch && supabase.removeChannel(ch); } catch (e) { } };
    }, []);

    // v: Brojač popisanih — lagan COUNT upit (vraća samo broj, bez redova), osvežava se na ~10s dok
    //    je popis aktivan. Pouzdan na svim telefonima jer ne zavisi od učitane liste rolni.
    useEffect(() => {
        let alive = true;
        async function osveziBrojac() {
            const start = popisKampanja && popisKampanja.started_at;
            if (!start) { if (alive) setPopisBrojac(null); return; }
            try {
                const { count, error } = await supabase.from("magacin")
                    .select("id", { count: "exact", head: true })
                    .gte("datum_poslednjeg_popisa", start);
                if (!error && alive && typeof count === "number") setPopisBrojac(count);
            } catch (e) { /* COUNT nije uspeo — zadrži prethodni broj */ }
        }
        osveziBrojac();
        const t = (popisKampanja && popisKampanja.started_at) ? setInterval(osveziBrojac, 10000) : null;
        return () => { alive = false; if (t) clearInterval(t); };
    }, [popisKampanja]);

    // v: Ako je popis AKTIVAN a lista rolni nije učitana (prazna) — prinudno povuci sveže (hvata
    //    slučaj kad je mount došao pre nego što je sesija bila spremna / prijava na više telefona).
    useEffect(() => {
        if (popisKampanja && (rolne || []).length === 0) { try { reloadRef.current && reloadRef.current(); } catch (e) { } }
    }, [popisKampanja, rolne.length]);

    const [povratQr, setPovratQr] = useState("");
    const [povratRoll, setPovratRoll] = useState(null);
    const [povratForm, setPovratForm] = useState({ hilzna: "FI76", spoljasnjiPrecnik: "", lokacija: "Magacin", napomena: "Povrat u magacin" });
    // Rezervacije rolne po nalogu (za povrat kad je rolna rezervisana za VIŠE naloga)
    const [povratNalozi, setPovratNalozi] = useState([]);      // [{ nalog_ref, alocirano_m }]
    const [povratNalogRef, setPovratNalogRef] = useState("");  // izabrani nalog za koji se radi povrat
    // Vraćanje iz štamparije — prozor za prečnik/hilznu (preračun metraže/kg kao kod povrata).
    const [stampModal, setStampModal] = useState(null); // { roll }
    // Vraćanje iz štamparije — LISTA vraćenih rolni (odštampane/čiste), škart se računa.
    const [stampRolne, setStampRolne] = useState([{ tip: "ods", precnik: "", hilzna: "FI76" }]);
    const [stampGotovo, setStampGotovo] = useState(null); // rezultat posle potvrde (spisak nastalih)
    const [stampForm, setStampForm] = useState({ hilzna: "FI76", spoljasnjiPrecnik: "" });
    const [scannerMode, setScannerMode] = useState(null); // "popis" | "povrat" | "lokacija"
    const [locationTarget, setLocationTarget] = useState("popis");
    const [locationParts, setLocationParts] = useState({ magacin: "", red: "", polica: "", pozicija: "" });

    async function loadMaterialDropdowns() {
        if (supabase?.__notConfigured) {
            setMaterialDropdowns(FALLBACK_MATERIAL_DROPDOWNS);
            return;
        }
        try {
            const [vrsteRes, podVrsteRes, oznakeRes, debljineRes, proizvodjaciRes] = await Promise.all([
                supabase.from("material_vrste").select("naziv, sort_order, aktivan").eq("aktivan", true).order("sort_order", { ascending: true, nullsFirst: false }).order("naziv", { ascending: true }),
                supabase.from("material_pod_vrste").select("naziv, sort_order, aktivan").eq("aktivan", true).order("sort_order", { ascending: true, nullsFirst: false }).order("naziv", { ascending: true }),
                supabase.from("material_oznake").select("naziv, sort_order, aktivan").eq("aktivan", true).order("sort_order", { ascending: true, nullsFirst: false }).order("naziv", { ascending: true }),
                supabase.from("material_debljine").select("vrednost, sort_order, aktivan").eq("aktivan", true).order("sort_order", { ascending: true, nullsFirst: false }).order("vrednost", { ascending: true }),
                supabase.from("material_proizvodjaci").select("naziv, sort_order, aktivan").eq("aktivan", true).order("sort_order", { ascending: true, nullsFirst: false }).order("naziv", { ascending: true }),
            ]);

            const anyError = [vrsteRes, podVrsteRes, oznakeRes, debljineRes, proizvodjaciRes].find((r) => r.error);
            if (anyError?.error) throw anyError.error;

            setMaterialDropdowns({
                vrste: uniqSorted((vrsteRes.data || []).map((x) => x.naziv), FALLBACK_MATERIAL_DROPDOWNS.vrste),
                podVrste: uniqSorted((podVrsteRes.data || []).map((x) => x.naziv), FALLBACK_MATERIAL_DROPDOWNS.podVrste),
                oznake: uniqSorted((oznakeRes.data || []).map((x) => x.naziv), FALLBACK_MATERIAL_DROPDOWNS.oznake),
                debljine: uniqSorted((debljineRes.data || []).map((x) => Number(x.vrednost)), FALLBACK_MATERIAL_DROPDOWNS.debljine),
                proizvodjaci: uniqSorted((proizvodjaciRes.data || []).map((x) => x.naziv), FALLBACK_MATERIAL_DROPDOWNS.proizvodjaci),
            });
        } catch (e) {
            console.warn("Material dropdown liste nisu učitane iz Supabase, koristim fallback liste:", e);
            setMaterialDropdowns(FALLBACK_MATERIAL_DROPDOWNS);
        }
    }

    async function loadMaterialMaster() {
        if (supabase?.__notConfigured) {
            setMaterialMaster([]);
            setMaterialPrices({});
            return;
        }
        try {
            const { data, error } = await supabase
                .from("material_master")
                .select("*")
                .order("vrsta", { ascending: true })
                .order("pod_vrsta", { ascending: true })
                .order("oznaka", { ascending: true })
                .order("debljina", { ascending: true });
            if (error) throw error;
            const rows = (data || []).map(normalizeMasterMaterialRow).filter((x) => x.aktivan !== false);
            setMaterialMaster(rows);

            try {
                const { data: prices, error: priceError } = await supabase
                    .from("material_cene")
                    .select("material_master_id,cena_kg,valuta,datum_od,aktivna,created_at")
                    .eq("aktivna", true)
                    .order("datum_od", { ascending: false });
                if (priceError) throw priceError;
                const priceMap = {};
                (prices || []).forEach((pr) => {
                    if (!priceMap[pr.material_master_id]) priceMap[pr.material_master_id] = pr;
                });
                setMaterialPrices(priceMap);
            } catch (priceErr) {
                console.warn("Cene materijala nisu učitane:", priceErr);
                setMaterialPrices({});
            }
        } catch (e) {
            console.warn("Material master nije učitan iz Supabase:", e);
            setMaterialMaster([]);
            setMaterialPrices({});
            msg?.("Ne mogu da učitam material_master: " + (e?.message || e), "err");
        }
    }

    const lastReloadRef = React.useRef(0);   // kad je poslednji PUN reload — za throttle (da ne učitava sve iznova pri svakom povratku)
    async function reload() {
        const mats = ensureMaterials().map(normalizeMaterial);
        safeWrite(LS_MATERIJALI, mats);
        setMaterijali(mats);

        let sourceRolls = [];
        let loadedFromSupabase = false;
        try {
            if (!supabase?.__notConfigured) {
                // Bez paginacije se tabela tiho sece na 1000 redova i deo rolni
                // nikad ne stigne do ekrana (1151 u bazi -> 725 prikazanih).
                // Filter "obrisano" ide na server, ne u JS.
                const all = await fetchAllRows(supabase, "magacin", (q) =>
                    q.neq("status", "obrisano").order("created_at", { ascending: false })
                );
                sourceRolls = all.map(mapDbRollToEngine);
                loadedFromSupabase = true;
            }
        } catch (e) {
            console.error("Učitavanje rolni iz Supabase magacin nije uspelo:", e);
            msg?.("Ne mogu da učitam stanje rolni iz Supabase: " + (e?.message || e), "err");
        }

        // VAŽNO: kada Supabase radi, desktop i telefon moraju da pokazuju isto stanje.
        // Ne mešamo više stare localStorage rolne sa public.magacin, jer to pravi razliku 29 vs 18 rolni.
        if (!loadedFromSupabase) {
            const localRolls = safeRead(LS_ROLNE, []).map(mapDbRollToEngine);
            const dbRolls = Array.isArray(db?.rolne) ? db.rolne.map(mapDbRollToEngine) : [];
            sourceRolls = [...dbRolls, ...localRolls]
                .filter((x, i, arr) => x && i === arr.findIndex(y => String(y.qr || y.id) === String(x.qr || x.id)));
        }

        setRolne(sourceRolls.filter((r) => normalizeStatus(r.status) !== "obrisano"));
        if (!loadedFromSupabase) safeWrite(LS_ROLNE, sourceRolls);
        try {
            if (!supabase?.__notConfigured) {
                // BRZINA: samo POSLEDNJIH 1500 događaja (ne cela tabela koja raste svakim skeniranjem).
                // Ranije se paginirala CELA istorija svaki reload → sve sporije vremenom. Ekran prikazuje
                // skorašnju istoriju; stariji audit je ionako u bazi.
                const { data: _histData } = await supabase.from(HISTORY_TABLE).select("*").order("created_at", { ascending: false }).limit(1500);
                const hist = _histData || [];
                const imeMap = await loadOperateriMap();
                operateriMapRef.current = imeMap || {};   // keš za inkrementalni realtime (nova istorija)
                setHistory((Array.isArray(hist) ? hist : []).map((h) => mapIstorijaRow(h, imeMap)));
            } else {
                setHistory(safeRead(LS_HISTORY, []));
            }
        } catch (e) {
            setHistory(safeRead(LS_HISTORY, []));
        }
        if (!selectedMatId && mats[0]) setSelectedMatId(mats[0].id);
        lastReloadRef.current = Date.now();
    }
    useEffect(() => { reload(); loadMaterialDropdowns(); loadMaterialMaster(); }, []);
    useEffect(() => { reload(); }, [db?.rolne?.length]);

    // Uvek najsveziji reload, da realtime/focus callback-ovi ne koriste stari React closure.
    const reloadRef = React.useRef(reload);
    useEffect(() => { reloadRef.current = reload; });

    // Keš mape operatera (id -> ime) za inkrementalnu istoriju.
    const operateriMapRef = React.useRef({});

    // ── INKREMENTALNI REALTIME ──────────────────────────────────────────────
    // Ranije je SVAKA realtime promena okidala pun SELECT cele tabele (fetchAllRows
    // magacin ~1151 red + cela istorija) × svaki uređaj → CPU/Disk IO na Supabase
    // skakao do 90%+. Sada primenjujemo SAMO promenjeni red u memoriji:
    //   INSERT → dodaj red, UPDATE → zameni red (ili ukloni ako je status „obrisano"),
    //   DELETE → ukloni red. Pun reload ostaje samo na (re)konekciju i povratak u app.
    function applyRealtime(payload) {
        try {
            const ev = payload?.eventType || payload?.type;
            const tbl = payload?.table;

            if (tbl === HISTORY_TABLE) {
                // Istorija: najčešće INSERT (nova stavka kretanja). Dodaj je na vrh.
                if (ev === "INSERT" && payload.new) {
                    const row = mapIstorijaRow(payload.new, operateriMapRef.current || {});
                    setHistory((prev) => [row, ...(Array.isArray(prev) ? prev : [])]);
                }
                // UPDATE/DELETE istorije su retki — pokupi ih sledeći pun reload (focus/reconnect).
                return;
            }

            // magacin
            if (ev === "DELETE") {
                const id = payload.old?.id;
                if (id != null) setRolne((prev) => (Array.isArray(prev) ? prev.filter((r) => String(r.id) !== String(id)) : prev));
                return;
            }
            if (payload.new) {
                const mapped = mapDbRollToEngine(payload.new);
                const jeObrisana = normalizeStatus(mapped.status) === "obrisano";
                setRolne((prev) => {
                    const arr = Array.isArray(prev) ? prev : [];
                    const i = arr.findIndex((r) => String(r.id) === String(mapped.id));
                    if (jeObrisana) return i >= 0 ? arr.filter((_, j) => j !== i) : arr;
                    if (i >= 0) { const copy = arr.slice(); copy[i] = mapped; return copy; }
                    return [mapped, ...arr];
                });
            }
        } catch (e) {
            // Ako inkrementalna primena zakaže (neočekivan oblik reda) — jednom povuci pun reload.
            try { reloadRef.current?.(); } catch (_) { /* noop */ }
        }
    }
    const applyRealtimeRef = React.useRef(applyRealtime);
    useEffect(() => { applyRealtimeRef.current = applyRealtime; });

    // REALTIME SYNC + OTPORNOST: telefon i desktop gledaju istu public.magacin tabelu.
    // 1) realtime kanal gura promene na sve uredjaje,
    // 2) na povratak taba/aplikacije u fokus radi reload (hvata promene propustene dok je veza spavala),
    // 3) ako kanal padne (CHANNEL_ERROR / TIMED_OUT / CLOSED) automatski se ponovo povezuje,
    // 4) sigurnosni interval povlaci stanje i kada realtime zakaze.
    useEffect(() => {
        if (supabase?.__notConfigured) return;

        let channel = null;
        let retryTimer = null;
        let cancelled = false;
        // DEBOUNCE reload-a: magacin i istorija se menjaju u rafalu (svaka rolna = više
        // promena), a svaki pun reload je SELECT cele tabele = puno Disk IO na Supabase.
        // Bez ovoga, više uređaja × mnogo promena potroši „Disk IO budžet" → baza postaje
        // spora/neodaziva → „Failed to fetch" i zaglavljivanje. Rafal sažimamo u jedno
        // osvežavanje ~1.2s posle poslednje promene.
        let debTimer = null;
        // THROTTLE: pun reload (SVE rolne + istorija) je skup upit. Pozadinski okidači
        // (povratak u fokus, realtime reconnect, online) ga traže često, a svežinu ionako
        // drži inkrementalni realtime. Zato pun reload radimo NAJVIŠE jednom u 15s — tako
        // nema zastajkivanja pri prelasku između ekrana i baza se ne zagušuje.
        const RELOAD_THROTTLE_MS = 15000;
        const safeReload = (force) => {
            if (cancelled) return;
            if (!force && (Date.now() - (lastReloadRef.current || 0) < RELOAD_THROTTLE_MS)) return;
            if (debTimer) clearTimeout(debTimer);
            debTimer = setTimeout(() => { debTimer = null; try { reloadRef.current?.(); } catch (e) { /* noop */ } }, 1200);
        };

        const subscribe = () => {
            if (cancelled) return;
            try { if (channel) supabase.removeChannel(channel); } catch (e) { /* noop */ }
            channel = supabase
                .channel("magacin_rolne_sync")
                .on("postgres_changes", { event: "*", schema: "public", table: "magacin" }, (p) => { try { applyRealtimeRef.current?.(p); } catch (e) { safeReload(); } })
                .on("postgres_changes", { event: "*", schema: "public", table: HISTORY_TABLE }, (p) => { try { applyRealtimeRef.current?.(p); } catch (e) { safeReload(); } })
                .subscribe((status) => {
                    if (status === "SUBSCRIBED") {
                        safeReload(); // posle (ponovnog) povezivanja uvek povuci sveze stanje
                    } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
                        if (!cancelled && !retryTimer) {
                            retryTimer = setTimeout(() => { retryTimer = null; subscribe(); }, 3000);
                        }
                    }
                });
        };

        const onVisible = () => { if (document.visibilityState === "visible") safeReload(); };
        const onOnline = () => { safeReload(true); subscribe(); };   // posle prekida mreže UVEK povuci sveže (hvata propušteno)

        subscribe();
        document.addEventListener("visibilitychange", onVisible);
        window.addEventListener("focus", safeReload);
        window.addEventListener("online", onOnline);
        // Sigurnosna sinhronizacija je sada retka (inkrementalni realtime drži stanje svežim,
        // a focus/visibility/reconnect rade pun reload). 60s → 300s = mnogo manje SELECT-ova cele tabele.
        const pollTimer = setInterval(safeReload, 300000);

        return () => {
            cancelled = true;
            if (retryTimer) clearTimeout(retryTimer);
            if (debTimer) clearTimeout(debTimer);
            clearInterval(pollTimer);
            document.removeEventListener("visibilitychange", onVisible);
            window.removeEventListener("focus", safeReload);
            window.removeEventListener("online", onOnline);
            try { if (channel) supabase.removeChannel(channel); } catch (e) { /* noop */ }
        };
    }, []);
    useEffect(() => {
        setPopisForm((f) => ({ ...f, lokacija: f.lokacija || "" }));
    }, [popisScope]);

    function findRollLocalByQr(qrValue) {
        const qr = extractQrFromScan(qrValue);
        return rolne.find((r) => {
            const keys = [r.qr, r.qr_code, r.br_rolne, r.broj_rolne, rollQrPayload(r)];
            return keys.some((k) => String(extractQrFromScan(k) || "").trim() === String(qr || "").trim());
        }) || null;
    }

    async function fetchRollFromSupabaseByQr(qrValue) {
        const qr = extractQrFromScan(qrValue);
        if (!qr || supabase?.__notConfigured) return null;
        try {
            let { data, error } = await supabase
                .from("magacin")
                .select("*")
                .eq("br_rolne", qr)
                .limit(1);
            if (error) throw error;
            if (!data?.[0]) {
                const res = await supabase
                    .from("magacin")
                    .select("*")
                    .eq("qr_code", qr)
                    .limit(1);
                if (res.error) throw res.error;
                data = res.data;
            }
            return data?.[0] ? mapDbRollToEngine(data[0]) : null;
        } catch (e) {
            console.error("QR lookup iz Supabase magacin nije uspeo:", e);
            msg?.("Ne mogu da proverim QR u Supabase: " + (e?.message || e), "err");
            return null;
        }
    }

    async function resolveRollByQr(qrValue) {
        // Jedan izvor istine: kada Supabase radi, uvek čitamo svežu rolnu iz public.magacin.
        // Ovo sprečava razliku desktop ↔ telefon posle skidanja metraže, povrata ili promene lokacije.
        const fresh = await fetchRollFromSupabaseByQr(qrValue);
        if (fresh) {
            setRolne((prev) => {
                const next = [fresh, ...prev.filter((r) => String(r.qr) !== String(fresh.qr) && String(r.id) !== String(fresh.id))];
                return next;
            });
            return fresh;
        }
        return findRollLocalByQr(qrValue);
    }


    async function persistRollState(roll, updates = {}, options = {}) {
        if (!roll?.id) throw new Error("Nedostaje ID rolne za upis u magacin.");

        const payload = { updated_at: new Date().toISOString() };
        if (Object.prototype.hasOwnProperty.call(updates, "meters")) {
            const m = number(updates.meters);
            payload.metraza_ost = m;
            // U ovom sistemu metraza i metraza_ost moraju ostati iste kao trenutno stanje.
            payload.metraza = m;
        }
        if (Object.prototype.hasOwnProperty.call(updates, "kg")) {
            payload.kg_neto = round2(updates.kg);
        }
        if (Object.prototype.hasOwnProperty.call(updates, "location")) {
            payload.lokacija = String(updates.location || "").trim() || null;
        }
        if (Object.prototype.hasOwnProperty.call(updates, "status")) {
            payload.status = toDbStatus(updates.status || "Na stanju");
        }
        // Oslobađanje rezervacije (povrat: nalog je urađen) — ostatak je slobodan na stanju.
        if (updates.clearReservation) {
            payload.rezervisano = null;
            payload.dodeljeno_nalogu = null;
        }
        // Eksplicitno postavljanje preostale rezervacije (povrat jednog od više naloga).
        if (Object.prototype.hasOwnProperty.call(updates, "rezervisanoSet")) {
            payload.rezervisano = (number(updates.rezervisanoSet) > 0) ? Math.round(number(updates.rezervisanoSet)) : null;
        }
        if (Object.prototype.hasOwnProperty.call(updates, "dodeljenoSet")) {
            payload.dodeljeno_nalogu = String(updates.dodeljenoSet || "").trim() || null;
        }
        if (Object.prototype.hasOwnProperty.call(updates, "napomena")) {
            // Ako je prosleđen updates.napomenaAkcija (npr. "Povrat", "Popis", "Unos"),
            // NOVA napomena se DODAJE na postojeću (akumulacija), inače se postavlja direktno.
            if (updates.napomenaAkcija) {
                payload.napomena = dodajNapomenu(roll.napomena, updates.napomena, updates.napomenaAkcija) || null;
            } else {
                payload.napomena = updates.napomena || null;
            }
        }
        if (updates.popis) {
            payload.datum_poslednjeg_popisa = new Date().toISOString();
        }

        if (!supabase?.__notConfigured) {
            const { data, error } = await supabase
                .from("magacin")
                .update(payload)
                .eq("id", roll.id)
                .select("*")
                .single();
            if (error) throw error;
            if (!data) throw new Error("Supabase nije vratio ažuriranu rolnu.");
            const fresh = mapDbRollToEngine(data);
            setRolne((prev) => prev.map((r) => String(r.id) === String(fresh.id) || String(r.qr) === String(fresh.qr) ? fresh : r));
            if (povratRoll?.id && String(povratRoll.id) === String(fresh.id)) setPovratRoll(fresh);
            if (popisRoll?.id && String(popisRoll.id) === String(fresh.id)) setPopisRoll(fresh);
            if (options.reload !== false) await reload();
            return fresh;
        }

        const local = mapDbRollToEngine({ ...roll, ...payload, id: roll.id });
        setRolne((prev) => prev.map((r) => String(r.id) === String(local.id) || String(r.qr) === String(local.qr) ? local : r));
        return local;
    }

    const masterVrste = useMemo(() => {
        const vals = uniqMaterialValues(materialMaster, "vrsta", []);
        return vals.length ? vals : (materialDropdowns.vrste || FALLBACK_MATERIAL_DROPDOWNS.vrste);
    }, [materialMaster, materialDropdowns]);

    const masterPodVrste = useMemo(() => {
        if (!materialPick.vrsta) return [];
        const rows = materialMaster.filter((x) => x.vrsta === materialPick.vrsta);
        const vals = uniqMaterialValues(rows, "pod_vrsta", []);
        return materialMaster.length ? vals : (materialDropdowns.podVrste || FALLBACK_MATERIAL_DROPDOWNS.podVrste);
    }, [materialMaster, materialDropdowns, materialPick.vrsta]);

    const masterOznake = useMemo(() => {
        if (!materialPick.vrsta || !materialPick.pod_vrsta) return [];
        const rows = materialMaster.filter((x) => x.vrsta === materialPick.vrsta && x.pod_vrsta === materialPick.pod_vrsta);
        const vals = uniqMaterialValues(rows, "oznaka", []);
        return materialMaster.length ? vals : (materialDropdowns.oznake || FALLBACK_MATERIAL_DROPDOWNS.oznake);
    }, [materialMaster, materialDropdowns, materialPick.vrsta, materialPick.pod_vrsta]);

    const masterDebljine = useMemo(() => {
        if (!materialPick.vrsta || !materialPick.pod_vrsta || !materialPick.oznaka) return [];
        const rows = materialMaster.filter((x) => x.vrsta === materialPick.vrsta && x.pod_vrsta === materialPick.pod_vrsta && x.oznaka === materialPick.oznaka);
        const vals = uniqSorted(rows.map((x) => Number(x.debljina)).filter((x) => Number.isFinite(x)), []);
        return materialMaster.length ? vals : (materialDropdowns.debljine || FALLBACK_MATERIAL_DROPDOWNS.debljine);
    }, [materialMaster, materialDropdowns, materialPick.vrsta, materialPick.pod_vrsta, materialPick.oznaka]);

    const masterProizvodjaci = useMemo(() => {
        // Proizvođači baš za ovaj materijal (najrelevantniji) — prikaži prve
        const zaMaterijal = uniqMaterialValues(
            materialMaster.filter((x) => x.vrsta === materialPick.vrsta && x.pod_vrsta === materialPick.pod_vrsta && x.oznaka === materialPick.oznaka && Number(x.debljina) === Number(materialPick.debljina)),
            "proizvodjac", []
        );
        // ...pa SVI ostali proizvođači (iz cele baze materijala + liste proizvođača + sa rolni),
        // jer isti materijal može doći od različitih dobavljača — ne ograničavati izbor.
        const sviMaster = uniqMaterialValues(materialMaster, "proizvodjac", []);
        const izListe = materialDropdowns.proizvodjaci || FALLBACK_MATERIAL_DROPDOWNS.proizvodjaci || [];
        const izRolni = [...new Set((rolne || []).map((x) => x.dobavljac).filter(Boolean))];
        return [...new Set([...zaMaterijal, ...sviMaster, ...izListe, ...izRolni])].filter(Boolean);
    }, [materialMaster, materialDropdowns, rolne, materialPick.vrsta, materialPick.pod_vrsta, materialPick.oznaka, materialPick.debljina]);

    // V46: dozvoljen unos NOVE kombinacije u rucnom unosu.
    // Polja se NE popunjavaju automatski — magacioner slobodno briše i kuca (ili bira iz liste).

    useEffect(() => {
        setForm((f) => ({ ...f, pod_vrsta: materialPick.pod_vrsta || "" }));
    }, [materialPick.pod_vrsta]);

    const selectedMasterMaterial = useMemo(() => {
        return materialMaster.find((x) => x.vrsta === materialPick.vrsta && x.pod_vrsta === materialPick.pod_vrsta && x.oznaka === materialPick.oznaka && Number(x.debljina) === Number(materialPick.debljina)) || null;
    }, [materialMaster, materialPick]);

    const selectedMat = useMemo(() => {
        const master = selectedMasterMaterial;
        const koef = number(master?.koeficijent) || number(materialPick.koeficijent) || mmKoeficijent(materialPick.vrsta) || 0;
        const gsm = number(master?.gsm) || (Number(materialPick.debljina) && koef ? round2(Number(materialPick.debljina) * koef) : mmCalculateGm2(materialPick.vrsta, materialPick.debljina));
        const cenaIzCenovnika = master?.id && materialPrices[master.id]?.cena_kg ? number(materialPrices[master.id].cena_kg) : 0;
        const cenaKg = number(materialPick.cenaKg) || cenaIzCenovnika || number(master?.cena_kg);
        const naziv = materialDisplayName({ vrsta: materialPick.vrsta, pod_vrsta: materialPick.pod_vrsta, oznaka: materialPick.oznaka, debljina: materialPick.debljina });
        return normalizeMaterial({
            id: master?.id || `MAT-${materialPick.vrsta}-${materialPick.pod_vrsta}-${materialPick.oznaka}-${materialPick.debljina}`.replace(/[^A-Za-z0-9_-]/g, "_"),
            vrsta: materialPick.vrsta,
            pod_vrsta: materialPick.pod_vrsta,
            oznaka: materialPick.oznaka,
            komercijalnaOznaka: naziv,
            proizvodjac: materialPick.proizvodjac || master?.proizvodjac || "",
            debljina: materialPick.debljina,
            koeficijent: koef,
            gsm,
            jedinica: materialPick.vrsta === "PAPIR" ? "g/m²" : "µ",
            cenaKg,
            napomena: materialPick.napomena || ""
        });
    }, [materialPick, selectedMasterMaterial, materialPrices]);

    const liveGsm = selectedMat ? calcGsm(selectedMat) : 0;
    const calculatedKg = useMemo(() => kgFromMeters({ sirinaMm: form.sirina, duzinaM: form.duzina, gsm: liveGsm }), [form.sirina, form.duzina, liveGsm]);
    const calculatedM = useMemo(() => metersFromKg({ sirinaMm: form.sirina, kg: form.kg, gsm: liveGsm }), [form.sirina, form.kg, liveGsm]);

    function syncFormByMode(next) {
        const merged = { ...form, ...next };
        if (calcMode === "m_to_kg") merged.kg = kgFromMeters({ sirinaMm: merged.sirina, duzinaM: merged.duzina, gsm: liveGsm });
        else if (calcMode === "kg_to_m") merged.duzina = metersFromKg({ sirinaMm: merged.sirina, kg: merged.kg, gsm: liveGsm });
        else if (calcMode === "precnik") {
            merged.duzina = estimateMetersFromDiameter({ debljina: number(materialPick.debljina) }, precnikForm.spoljniPrecnik, precnikForm.hilzna);
            merged.kg = kgFromMeters({ sirinaMm: merged.sirina, duzinaM: merged.duzina, gsm: liveGsm });
        }
        setForm(merged);
    }
    function syncByDiameter(next) {
        const pf = { ...precnikForm, ...next };
        setPrecnikForm(pf);
        const m = estimateMetersFromDiameter({ debljina: number(materialPick.debljina) }, pf.spoljniPrecnik, pf.hilzna);
        const kg = kgFromMeters({ sirinaMm: form.sirina, duzinaM: m, gsm: liveGsm });
        setForm((f) => ({ ...f, duzina: m, kg }));
    }

    const filteredMaterials = useMemo(() => {
        const q = matFilter.toLowerCase().trim();
        if (!q) return materijali;
        return materijali.filter((m) => [m.vrsta, m.komercijalnaOznaka, m.proizvodjac, m.debljina, m.gsm, m.napomena].join(" ").toLowerCase().includes(q));
    }, [materijali, matFilter]);

    const filteredRolls = useMemo(() => {
        const q = filter.toLowerCase().trim();
        const matchesText = (val, needle) => String(val ?? "").toLowerCase().includes(String(needle ?? "").toLowerCase().trim());
        return rolne.filter((r) => {
            // Blokirane (npr. oštećene/zamenjene) OSTAJU vidljive u tabeli magacina da bi se
            // mogle naći i otpisati/popisati — samo se ne nude za rezervaciju (to radi isRollVisibleOnStock drugde).
            const _st = normalizeStatus(r.status);
            if (_st === "obrisano") return false;
            if (!isRollVisibleOnStock(r) && _st !== "blokirana") return false;
            if (q && ![r.qr, r.datum_ulaza, r.datum, r.datum_proizvodnje, r.datum_popisa, r.vrsta, r.pod_vrsta, r.oznaka_materijala, r.materijal, r.komercijalnaOznaka, r.proizvodjac, r.debljina, r.sirina, r.duzina, r.kg, r.lot, r.lokacija, r.status, r.master_nalog_id, r.napomena, r.komentar, r.dodeljeno_nalogu, r.rezervisano_za, r.popis, r.popis_broj].join(" ").toLowerCase().includes(q)) return false;
            if (columnFilters.datum && !matchesText(r.datum_ulaza || r.datum, columnFilters.datum)) return false;
            if (columnFilters.vrsta && !matchesText(r.vrsta, columnFilters.vrsta)) return false;
            if (columnFilters.pod_vrsta && !matchesText(r.pod_vrsta, columnFilters.pod_vrsta)) return false;
            if (columnFilters.datum_proizvodnje && !matchesText(r.datum_proizvodnje, columnFilters.datum_proizvodnje)) return false;
            if (columnFilters.oznaka && !matchesText(rollOznaka(r), columnFilters.oznaka)) return false;
            if (columnFilters.proizvodjac && !matchesText(r.proizvodjac, columnFilters.proizvodjac)) return false;
            if (columnFilters.debljina && !matchesText(r.debljina, columnFilters.debljina)) return false;
            if (columnFilters.sirina && !matchesText(r.sirina, columnFilters.sirina)) return false;
            if (columnFilters.duzina && !matchesText(r.duzina, columnFilters.duzina)) return false;
            if (columnFilters.kg && !matchesText(r.kg, columnFilters.kg)) return false;
            if (columnFilters.lot && !matchesText(r.lot, columnFilters.lot)) return false;
            if (columnFilters.lokacija && !matchesText(r.lokacija, columnFilters.lokacija)) return false;
            if (columnFilters.status && efektivniStatus(r) !== normalizeStatus(columnFilters.status)) return false;
            // Multi-izbor (ako je nešto izabrano, rolna mora biti u listi)
            const inMulti = (arr, val) => !arr || arr.length === 0 || arr.map((x) => String(x).toLowerCase()).includes(String(val ?? "").toLowerCase());
            if (!inMulti(multiSel.vrsta, r.vrsta)) return false;
            if (!inMulti(multiSel.pod_vrsta, r.pod_vrsta)) return false;
            if (!inMulti(multiSel.oznaka, rollOznaka(r))) return false;
            if (!inMulti(multiSel.proizvodjac, r.proizvodjac)) return false;
            // Višestruki izbor (ako je nešto izabrano, vrednost rolne mora biti u listi)
            if (multiSel.vrsta.length && !multiSel.vrsta.includes(String(r.vrsta || ""))) return false;
            if (multiSel.pod_vrsta.length && !multiSel.pod_vrsta.includes(String(r.pod_vrsta || ""))) return false;
            if (multiSel.oznaka.length && !multiSel.oznaka.includes(String(rollOznaka(r) || ""))) return false;
            if (multiSel.proizvodjac.length && !multiSel.proizvodjac.includes(String(r.proizvodjac || ""))) return false;
            // Opsezi od-do
            const inRange = (val, od, doV) => { const v = number(val); if (od !== "" && v < number(od)) return false; if (doV !== "" && v > number(doV)) return false; return true; };
            if (!inRange(r.debljina, rangeFilters.debOd, rangeFilters.debDo)) return false;
            if (!inRange(r.sirina ?? r.sirina_mm, rangeFilters.sirOd, rangeFilters.sirDo)) return false;
            if (!inRange(r.kg_neto ?? r.kg, rangeFilters.kgOd, rangeFilters.kgDo)) return false;
            if (!inRange(r.metraza_ost ?? r.duzina ?? r.metraza, rangeFilters.mOd, rangeFilters.mDo)) return false;
            return true;
        });
    }, [rolne, filter, columnFilters, rangeFilters, multiSel]);

    // Sortirana lista (po izabranoj koloni; numeričke kolone porede brojčano)
    const sortedRolls = useMemo(() => {
        if (!sortCfg.key || !sortCfg.dir) return filteredRolls;
        const numKeys = { debljina: (r) => number(r.debljina), sirina: (r) => number(r.sirina ?? r.sirina_mm), kg: (r) => number(r.kg_neto ?? r.kg), duzina: (r) => number(r.metraza_ost ?? r.duzina ?? r.metraza) };
        const getter = numKeys[sortCfg.key] || ((r) => String(r[sortCfg.key] ?? "").toLowerCase());
        const arr = [...filteredRolls].sort((a, b) => {
            const va = getter(a), vb = getter(b);
            if (typeof va === "number" && typeof vb === "number") return va - vb;
            return String(va).localeCompare(String(vb), "sr");
        });
        return sortCfg.dir === "desc" ? arr.reverse() : arr;
    }, [filteredRolls, sortCfg]);

    // Jedinstvene vrednosti (iz rolni na stanju) za višestruki izbor
    const multiOpcije = useMemo(() => {
        const vidljive = (rolne || []).filter((r) => isRollVisibleOnStock(r));
        const uniq = (fn) => Array.from(new Set(vidljive.map(fn).map((x) => String(x || "").trim()).filter(Boolean))).sort();
        return { vrsta: uniq((r) => r.vrsta), pod_vrsta: uniq((r) => r.pod_vrsta), oznaka: uniq((r) => rollOznaka(r)), proizvodjac: uniq((r) => r.proizvodjac) };
    }, [rolne]);

    // --- Paginacija (50 po strani; pretraga radi na celoj listi) ---
    const PER_PAGE = 50;
    const [rollPage, setRollPage] = useState(1);
    const [histPage, setHistPage] = useState(1);
    const [histSearch, setHistSearch] = useState("");   // pretraga istorije — radi na CELOJ učitanoj istoriji
    useEffect(() => { setRollPage(1); }, [filter, columnFilters, rangeFilters, multiSel]);
    useEffect(() => { setHistPage(1); }, [histSearch]);
    const rollPages = Math.max(1, Math.ceil(sortedRolls.length / PER_PAGE));
    const rollPageC = Math.min(rollPage, rollPages);
    const pagedRolls = useMemo(() => sortedRolls.slice((rollPageC - 1) * PER_PAGE, rollPageC * PER_PAGE), [sortedRolls, rollPageC]);
    // Pretraga istorije po svim poljima (broj rolne, događaj, opis, operater, vreme) — cela baza, ne samo stranica.
    const filteredHistory = useMemo(() => {
        const q = String(histSearch || "").trim().toLowerCase();
        if (!q) return history || [];
        return (history || []).filter((h) => [h.qr, h.event, h.opis, h.operater, h.vreme, h.stanje].join(" ").toLowerCase().includes(q));
    }, [history, histSearch]);
    const histPages = Math.max(1, Math.ceil(filteredHistory.length / PER_PAGE));
    const histPageC = Math.min(histPage, histPages);
    const pagedHistory = useMemo(() => filteredHistory.slice((histPageC - 1) * PER_PAGE, histPageC * PER_PAGE), [filteredHistory, histPageC]);

    // Istorija POVRATA (rolne vraćene kroz „Povrat u magacin") + filter po broju rolne
    const [povratSearch, setPovratSearch] = useState("");
    const [povratPage, setPovratPage] = useState(1);
    useEffect(() => { setPovratPage(1); }, [povratSearch]);
    const povratHistory = useMemo(() => {
        const q = String(povratSearch || "").trim().toLowerCase();
        // Primarno: BAZA (deljeno svima); dopuna: lokalni log + „povrat" iz istorije — bez duplikata
        const izBaze = Array.isArray(povratiDb) ? povratiDb : [];
        const izLoga = Array.isArray(povratLog) ? povratLog : [];
        const izIstorije = (history || []).filter((h) => /povrat/i.test(String(h.event || "")));
        const kljuc = (h) => (String(h.qr || "")) + "|" + Math.round(number(h.metri));
        const seen = new Set(izBaze.map(kljuc));
        const spojeno = [
            ...izBaze,
            ...izLoga.filter((h) => !seen.has(kljuc(h))),
            ...izIstorije.filter((h) => !seen.has(kljuc(h)) && !izLoga.some((l) => (l.vreme === h.vreme && l.qr === h.qr))),
        ];
        return spojeno.filter((h) => !q || [h.qr, h.opis, h.operater, h.vreme, h.lokacija].join(" ").toLowerCase().includes(q));
    }, [povratiDb, povratLog, history, povratSearch]);
    const povratPages = Math.max(1, Math.ceil(povratHistory.length / PER_PAGE));
    const povratPageC = Math.min(povratPage, povratPages);
    const pagedPovrat = useMemo(() => povratHistory.slice((povratPageC - 1) * PER_PAGE, povratPageC * PER_PAGE), [povratHistory, povratPageC]);

    const stats = useMemo(() => {
        // Statistika magacina gleda SAMO rolne koje su stvarno na stanju (iskorišćene/skinute se ne računaju).
        const naStanjuRolne = rolne.filter(isRollVisibleOnStock);
        const totalM = naStanjuRolne.reduce((s, r) => s + number(r.metraza_ost ?? r.duzina ?? r.metraza), 0);
        const totalKg = naStanjuRolne.reduce((s, r) => s + number(r.kg_neto ?? r.kg), 0);
        const totalValue = naStanjuRolne.reduce((s, r) => s + (number(r.vrednost) || (number(r.kg_neto ?? r.kg) * number(r.cena_kg ?? r.cenaKg))), 0);
        const byStatus = naStanjuRolne.reduce((a, r) => {
            const st = normalizeStatus(r.status);
            a[st] = (a[st] || 0) + 1;
            return a;
        }, {});

        // ZA PORUCIVANJE: koliko materijala (sa definisanom minimalnom zalihom) ima kg na stanju ispod minimuma.
        const keyOf = (vrsta, oznaka, deb) => `${normKey(vrsta)}|${normMaterialCode(oznaka)}|${Number(deb) || 0}`;
        const keyOfW = (vrsta, oznaka, deb, sir) => keyOf(vrsta, oznaka, deb) + `|${Number(sir) || 0}`;
        const kgByKey = {}, kgByKeyW = {};
        // Broji SAMO slobodne (nerezervisane) kilograme — rezervisano će se potrošiti,
        // pa se ne računa u raspoloživu zalihu za poručivanje.
        // U obračun SLOBODNIH kg za poručivanje NE ulaze rolne u štampariji / vraćene iz štamparije
        // (one su namenjene poslu), iako ostaju vidljive u listi stanja.
        rolne.filter((r) => isRollVisibleOnStock(r) && !["stamparija", "vraceno_stamp"].includes(normalizeStatus(r.status))).forEach((r) => {
            const ukM = rolnaUkupnoM(r);
            const slM = slobodnoNaRolni(r);
            if (ukM <= 0 || slM <= 0) return;
            const kgFull = number(r.kg_neto ?? r.kg);
            const kg = kgFull > 0 ? kgFull * (slM / ukM) : 0;   // samo slobodni deo
            const ozn = r.oznaka_materijala ?? r.oznaka ?? r.komercijalnaOznaka;
            const k = keyOf(r.vrsta, ozn, r.debljina);
            kgByKey[k] = (kgByKey[k] || 0) + kg;
            const kw = keyOfW(r.vrsta, ozn, r.debljina, r.sirina ?? r.sirina_mm);
            kgByKeyW[kw] = (kgByKeyW[kw] || 0) + kg;
        });
        const ispodMinimuma = (materialMaster || [])
            .map((m) => {
                const minimum = number(m.minimalna_zaliha);
                const sir = number(m.sirina);
                // Ako granica ima definisanu širinu → gleda samo tu širinu; inače sve širine (kao pre).
                const naStanju = sir > 0
                    ? (kgByKeyW[keyOfW(m.vrsta, m.oznaka, m.debljina, sir)] || 0)
                    : (kgByKey[keyOf(m.vrsta, m.oznaka, m.debljina)] || 0);
                return { ...m, minimum, naStanju, manjak: round2(Math.max(0, minimum - naStanju)) };
            })
            .filter((m) => m.minimum > 0 && m.naStanju < m.minimum)
            .sort((a, b) => b.manjak - a.manjak);
        const zaPorucivanje = ispodMinimuma.length;

        const delimicno = byStatus.delimicno || 0;
        // Delimično rezervisana rolna ima i rezervisanih i SLOBODNIH metara —
        // zato ulazi u oba brojača, a slobodni metri se vide u koloni "Slobodno".
        return {
            total: naStanjuRolne.length, totalM, totalKg, totalValue,
            dostupna: (byStatus.dostupna || 0) + delimicno,
            rezervisana: (byStatus.rezervisana || 0) + delimicno,
            delimicno,
            formatirana: byStatus.formatirana || 0, potrosena: byStatus.potrosena || 0,
            slobodnoM: naStanjuRolne.reduce((a, r) => a + slobodnoNaRolni(r), 0),
            zaPorucivanje, ispodMinimuma
        };
    }, [rolne, materialMaster]);

    // Da li rolna spada u izabrani opseg popisa (sve / bez lokacije / ceo magacin / tačna lokacija).
    const rolnaUOpsegu = (r, scope) => {
        const loc = String((r && r.lokacija) || "").trim();
        if (scope === "SVE") return true;
        if (scope === "BEZ") return !loc;
        if (String(scope).startsWith("MAG:")) return isLocationInMagacin(loc, scope.slice(4));
        if (String(scope).startsWith("LOK:")) return locationLabel(loc) === scope.slice(4);
        return true;
    };
    const popisScopeLabel = (scope) => {
        if (scope === "SVE") return "Sve rolne na stanju";
        if (scope === "BEZ") return "Bez lokacije";
        if (String(scope).startsWith("MAG:")) return "Magacin " + scope.slice(4);
        if (String(scope).startsWith("LOK:")) return scope.slice(4);
        return String(scope || "");
    };
    // Lista opcija opsega: SVE → magacini koji imaju rolne → konkretne lokacije → BEZ (ako ima praznih).
    const popisScopeOptions = useMemo(() => {
        const onStock = rolne.filter(isRollVisibleOnStock);
        const magSet = new Set(), locSet = new Set(); let imaBez = false;
        onStock.forEach((r) => {
            const loc = String(r.lokacija || "").trim();
            if (!loc) { imaBez = true; return; }
            const code = magacinCodeFromLocation(loc);
            if (code) magSet.add(code);
            locSet.add(locationLabel(loc));
        });
        const opts = [{ v: "SVE", l: "📦 Sve rolne na stanju (" + onStock.length + ")" }];
        Array.from(magSet).sort().forEach((m) => opts.push({ v: "MAG:" + m, l: "🏬 Magacin " + m }));
        Array.from(locSet).sort().forEach((loc) => opts.push({ v: "LOK:" + loc, l: "📍 " + loc }));
        if (imaBez) opts.push({ v: "BEZ", l: "❓ Bez lokacije" });
        return opts;
    }, [rolne]);

    const popisExpectedRolls = useMemo(() => {
        return rolne.filter((r) => isRollVisibleOnStock(r) && rolnaUOpsegu(r, popisScope));
    }, [rolne, popisScope]);

    // Napredak se izvodi IZ BAZE (datum_poslednjeg_popisa ≥ početak sesije) — preživi osvežavanje
    // i radi deljeno ako dvoje popisuje. popisScanned ostaje za detalje skeniranja u sesiji.
    const popisStartMs = useMemo(() => { const t = Date.parse(popisSessionStart); return isNaN(t) ? 0 : t; }, [popisSessionStart]);
    const jePopisanaUSesiji = (r) => { const t = Date.parse(r && (r.datum_poslednjeg_popisa || r.datum_popisa) || ""); return !isNaN(t) && t >= popisStartMs; };

    const popisCountedRolls = useMemo(() => {
        return popisExpectedRolls.filter(jePopisanaUSesiji);
    }, [popisExpectedRolls, popisStartMs]);

    const popisCountedRows = useMemo(() => {
        return Object.values(popisScanned || {}).filter(Boolean);
    }, [popisScanned]);

    const popisMissingRolls = useMemo(() => {
        return popisExpectedRolls.filter((r) => !jePopisanaUSesiji(r));
    }, [popisExpectedRolls, popisStartMs]);

    const popisExtraRows = useMemo(() => {
        return popisCountedRows.filter((x) => !rolnaUOpsegu({ lokacija: x.ocekivana_lokacija || x.popisana_lokacija }, popisScope));
    }, [popisCountedRows, popisScope]);

    // SKENIRANO ALI NIJE NA STANJU: rolne koje su skenirane na popisu, a u sistemu NISU na stanju
    // (fizički postoje, ali su ranije skinute/obrisane). Ide u poseban list u Excelu.
    const popisVanStanja = useMemo(() => {
        return popisCountedRows.filter((x) => x && x.na_stanju === false);
    }, [popisCountedRows]);

    const popisGotovo = popisExpectedRolls.length > 0 && popisMissingRolls.length === 0;
    const popisProcenat = popisExpectedRolls.length > 0 ? Math.round((popisCountedRolls.length / popisExpectedRolls.length) * 100) : 0;

    // v: GLOBALNO (ceo magacin, bez obzira na opseg) — za jedan filter: Popisane / Nepopisane / Sve.
    const popisSviNaStanju = useMemo(() => rolne.filter(isRollVisibleOnStock), [rolne]);
    // GLOBALNE liste (kartica „Pregled popisa") vezane su za ZAJEDNIČKU KAMPANJU (ne za per-uređaj sesiju).
    // Referenca = AKTIVNA kampanja ako postoji, inače POSLEDNJA zatvorena — tako „popisano/nepopisano"
    // i Excel izvoz rade i POSLE zatvaranja popisa (ne resetuju se na nulu).
    const popisRef = popisKampanja || popisZadnja;
    const popisKampanjaStartMs = useMemo(() => { const t = Date.parse((popisRef && popisRef.started_at) || ""); return isNaN(t) ? 0 : t; }, [popisRef]);
    const jePopisanaUKampanji = (r) => { if (!popisRef) return false; const t = Date.parse((r && (r.datum_poslednjeg_popisa || r.datum_popisa)) || ""); return !isNaN(t) && t >= popisKampanjaStartMs; };
    const popisSvePopisane = useMemo(() => popisSviNaStanju.filter(jePopisanaUKampanji), [popisSviNaStanju, popisKampanjaStartMs, popisRef]);
    const popisSveNepopisane = useMemo(() => popisSviNaStanju.filter((r) => !jePopisanaUKampanji(r)), [popisSviNaStanju, popisKampanjaStartMs, popisRef]);
    // Napredak za prikaz:
    //  • kad je lista rolni UČITANA → koristi listu (interno konzistentno: popisane + nepopisane = sve,
    //    i broji samo rolne NA STANJU — isto kao dugmad „Popisane/Nepopisane/Sve").
    //  • kad lista NIJE učitana (prazna) → koristi COUNT iz baze kao rezervu, da telefon ne pokaže 0.
    const popisUkupnoNum = popisSviNaStanju.length; // 0 ako lista nije učitana
    const popisPopisanoNum = (popisUkupnoNum > 0)
        ? popisSvePopisane.length
        : ((typeof popisBrojac === "number") ? popisBrojac : 0);
    const popisGlobalProcenat = popisUkupnoNum > 0 ? Math.round((popisPopisanoNum / popisUkupnoNum) * 100) : 0;
    const popisFilterLista = useMemo(() => {
        const baza = popisFilter === "popisane" ? popisSvePopisane : popisFilter === "nepopisane" ? popisSveNepopisane : popisSviNaStanju;
        const q = String(popisPretraga || "").trim().toLowerCase();
        const lista = !q ? baza : baza.filter((r) => [r.qr, r.br_rolne, r.vrsta, rollOznaka(r), r.lokacija].join(" ").toLowerCase().includes(q));
        return lista.slice(0, 300); // zaštita od ogromnih lista u prikazu
    }, [popisFilter, popisPretraga, popisSviNaStanju, popisSvePopisane, popisSveNepopisane]);

    const suggestedRolls = useMemo(() => {
        const matches = findMatchingRolls(req);
        const needM = number(req.potrebniM);
        return matches.map((r) => ({ ...r, pokriva: needM ? number(r.duzina) >= needM : true, ostatak: needM ? number(r.duzina) - needM : 0 }));
    }, [req, rolne]);

    function saveMaterial() {
        const material = normalizeMaterial(matForm);
        const next = [material, ...materijali.filter((m) => m.id !== material.id)];
        safeWrite(LS_MATERIJALI, next);
        setMaterijali(next);
        setSelectedMatId(material.id);
        msg?.(`Materijal dodat: ${material.komercijalnaOznaka}`);
    }
    function editMaterial(m) { setMatForm({ ...m }); setActiveTab("materijali"); }
    function deleteMaterial(m) {
        if (!confirm(`Obrisati materijal ${m.komercijalnaOznaka}?`)) return;
        const next = materijali.filter((x) => x.id !== m.id);
        safeWrite(LS_MATERIJALI, next);
        setMaterijali(next);
        if (selectedMatId === m.id) setSelectedMatId(next[0]?.id || "");
    }
    function resetDefaultMaterials() {
        if (!confirm("Vratiti početnu bazu materijala? Postojeći materijali ostaju, duplikati se neće dodati.")) return;
        const merged = [...materijali];
        DEFAULT_MATERIALS.map(normalizeMaterial).forEach((m) => {
            if (!merged.some((x) => x.id === m.id || (x.vrsta === m.vrsta && x.komercijalnaOznaka === m.komercijalnaOznaka))) merged.push(m);
        });
        safeWrite(LS_MATERIJALI, merged); setMaterijali(merged);
    }
    async function saveMaterialMaster(material) {
        const payload = {
            vrsta: String(material.vrsta || "").trim(),
            pod_vrsta: String(material.pod_vrsta || "").trim(),
            oznaka: String(material.oznaka || "").trim(),
            proizvodjac: String(material.proizvodjac || "").trim() || null,
            debljina: number(material.debljina),
            koeficijent: number(material.koeficijent),
            gsm: number(material.gsm),
            minimalna_zaliha: number(material.minimalna_zaliha || 0),
            sirina: number(material.sirina) || 0,
            aktivan: true,
        };
        if (!payload.vrsta || !payload.pod_vrsta || !payload.oznaka || !payload.debljina) {
            msg?.("Popuni vrstu, pod vrstu, oznaku i debljinu/gramaturu.", "err");
            return;
        }
        try {
            if (supabase?.__notConfigured) throw new Error("Supabase nije dostupan");
            const { data, error } = await supabase
                .from("material_master")
                .upsert(payload, { onConflict: "vrsta,pod_vrsta,oznaka,debljina,sirina" })
                .select("*")
                .limit(1);
            if (error) throw error;
            const saved = data?.[0];
            const cena = number(material.cenaKg || material.cena_kg);
            if (saved?.id && cena > 0) {
                await supabase.from("material_cene").update({ aktivna: false }).eq("material_master_id", saved.id).eq("aktivna", true);
                const { error: priceError } = await supabase.from("material_cene").insert({
                    material_master_id: saved.id,
                    dobavljac: payload.proizvodjac,
                    cena_kg: cena,
                    valuta: "EUR",
                    datum_od: new Date().toISOString().slice(0, 10),
                    aktivna: true,
                });
                if (priceError) console.warn("Cena nije upisana:", priceError);
            }
            await loadMaterialMaster();
            await loadMaterialDropdowns();
            msg?.("Materijal je sačuvan u material_master bazi.");
        } catch (e) {
            console.error(e);
            msg?.("Materijal nije upisan u Supabase: " + (e?.message || e), "err");
        }
    }

    async function deleteMaterialMaster(m) {
        if (!m?.id) return;
        if (!confirm(`Deaktivirati materijal ${materialDisplayName(m)}?`)) return;
        try {
            const { error } = await supabase.from("material_master").update({ aktivan: false }).eq("id", m.id);
            if (error) throw error;
            await loadMaterialMaster();
            msg?.("Materijal je deaktiviran.");
        } catch (e) {
            console.error(e);
            msg?.("Deaktivacija nije uspela: " + (e?.message || e), "err");
        }
    }

    // ===== KAŠIRANO (spoj 2–4 sloja) — koristi iste Material master liste kao ručni unos =====
    const [kasiranoLayers, setKasiranoLayers] = useState([
        { vrsta: "BOPP", pod_vrsta: "Transparent", oznaka: "FXC", debljina: 20 },
        { vrsta: "PE", pod_vrsta: "", oznaka: "", debljina: 50 },
    ]);
    const [kasiranoLepak, setKasiranoLepak] = useState(2.5);

    function kasPodVrste(vrsta) {
        const rows = materialMaster.filter((x) => x.vrsta === vrsta);
        const vals = uniqMaterialValues(rows, "pod_vrsta", []);
        return vals.length ? vals : (materialDropdowns.podVrste || FALLBACK_MATERIAL_DROPDOWNS.podVrste);
    }
    function kasOznake(vrsta, pod) {
        const rows = materialMaster.filter((x) => x.vrsta === vrsta && (!pod || x.pod_vrsta === pod));
        const vals = uniqMaterialValues(rows, "oznaka", []);
        return vals.length ? vals : (materialDropdowns.oznake || FALLBACK_MATERIAL_DROPDOWNS.oznake);
    }
    function kasDebljine(vrsta, pod, oznaka) {
        const rows = materialMaster.filter((x) => x.vrsta === vrsta && (!pod || x.pod_vrsta === pod) && (!oznaka || x.oznaka === oznaka));
        const vals = uniqSorted(rows.map((x) => Number(x.debljina)).filter((x) => Number.isFinite(x)), []);
        return vals.length ? vals : (materialDropdowns.debljine || FALLBACK_MATERIAL_DROPDOWNS.debljine);
    }
    function kasLayerMaster(l) {
        return materialMaster.find((x) => x.vrsta === l.vrsta && x.pod_vrsta === l.pod_vrsta && x.oznaka === l.oznaka && Number(x.debljina) === Number(l.debljina)) || null;
    }
    function kasLayerGsm(l) {
        const m = kasLayerMaster(l);
        const koef = number(m?.koeficijent) || mmKoeficijent(l.vrsta) || 0;
        if (String(l.vrsta).toUpperCase() === "PAPIR") return number(l.debljina);
        return number(m?.gsm) || round2(number(l.debljina) * koef);
    }
    function setKasLayer(i, patch) { setKasiranoLayers((prev) => prev.map((l, idx) => idx === i ? { ...l, ...patch } : l)); }
    function addKasLayer() { setKasiranoLayers((prev) => prev.length >= 4 ? prev : [...prev, { vrsta: masterVrste[0] || "PE", pod_vrsta: "", oznaka: "", debljina: "" }]); }
    function removeKasLayer(i) { setKasiranoLayers((prev) => prev.length <= 2 ? prev : prev.filter((_, idx) => idx !== i)); }

    const compositeGsm = useMemo(() => {
        const layerSum = kasiranoLayers.reduce((s, l) => s + kasLayerGsm(l), 0);
        const bonds = Math.max(0, kasiranoLayers.length - 1);
        return round2(layerSum + number(kasiranoLepak) * bonds);
    }, [kasiranoLayers, kasiranoLepak, materialMaster]);
    const compositeDebljina = useMemo(() => round2(kasiranoLayers.reduce((s, l) => s + number(l.debljina), 0)), [kasiranoLayers]);
    const compositeName = useMemo(() => kasiranoLayers.map((l) => [l.vrsta, l.oznaka, l.debljina ? (String(l.vrsta).toUpperCase() === "PAPIR" ? `${l.debljina}g` : `${l.debljina}µ`) : ""].filter(Boolean).join(" ")).join(" // "), [kasiranoLayers]);
    const compositeVrste = useMemo(() => kasiranoLayers.map((l) => l.vrsta).filter(Boolean).join(" // "), [kasiranoLayers]);
    const kasiranoKg = useMemo(() => kgFromMeters({ sirinaMm: form.sirina, duzinaM: form.duzina, gsm: compositeGsm }), [form.sirina, form.duzina, compositeGsm]);
    const kasiranoM = useMemo(() => metersFromKg({ sirinaMm: form.sirina, kg: form.kg, gsm: compositeGsm }), [form.sirina, form.kg, compositeGsm]);
    const kasiranoMPrecnik = useMemo(() => estimateMetersFromDiameter({ debljina: compositeDebljina }, precnikForm.spoljniPrecnik, precnikForm.hilzna), [compositeDebljina, precnikForm.spoljniPrecnik, precnikForm.hilzna]);
    const kasiranoKgPrecnik = useMemo(() => kgFromMeters({ sirinaMm: form.sirina, duzinaM: kasiranoMPrecnik, gsm: compositeGsm }), [form.sirina, kasiranoMPrecnik, compositeGsm]);
    function syncKasirano(next) {
        const merged = { ...form, ...next };
        if (calcMode === "m_to_kg") merged.kg = kgFromMeters({ sirinaMm: merged.sirina, duzinaM: merged.duzina, gsm: compositeGsm });
        else if (calcMode === "kg_to_m") merged.duzina = metersFromKg({ sirinaMm: merged.sirina, kg: merged.kg, gsm: compositeGsm });
        else if (calcMode === "precnik") { merged.duzina = kasiranoMPrecnik; merged.kg = kgFromMeters({ sirinaMm: merged.sirina, duzinaM: kasiranoMPrecnik, gsm: compositeGsm }); }
        setForm(merged);
    }
    function syncKasiranoPrecnik(next) {
        const pf = { ...precnikForm, ...next };
        setPrecnikForm(pf);
        const m = estimateMetersFromDiameter({ debljina: compositeDebljina }, pf.spoljniPrecnik, pf.hilzna);
        setForm((f) => ({ ...f, duzina: m, kg: kgFromMeters({ sirinaMm: f.sirina, duzinaM: m, gsm: compositeGsm }) }));
    }

    async function lotVecPostoji(lot) {
        const L = String(lot || "").trim();
        if (!L) return false;
        if (rolne.some((r) => isRollVisibleOnStock(r) && String(r.lot || "").trim().toLowerCase() === L.toLowerCase())) return true;
        try {
            if (!supabase?.__notConfigured) {
                const { data } = await supabase.from("magacin").select("id,lot,status").ilike("lot", L).neq("status", "obrisano").limit(1);
                if (data && data.length) return true;
            }
        } catch (e) { /* oslanjamo se na lokalnu proveru */ }
        return false;
    }

    async function brRolneVecPostoji(br) {
        const B = String(br || "").trim();
        if (!B) return false;
        if (rolne.some((r) => String(r.br_rolne || r.qr || "").trim().toLowerCase() === B.toLowerCase())) return true;
        try {
            if (!supabase?.__notConfigured) {
                const { data } = await supabase.from("magacin").select("id").or(`br_rolne.eq.${B},qr_code.eq.${B}`).limit(1);
                if (data && data.length) return true;
            }
        } catch (e) { /* oslanjamo se na lokalnu proveru */ }
        return false;
    }
    async function uniqueBrRolne() {
        let br = makeId("ROLNA");
        for (let i = 0; i < 6 && (await brRolneVecPostoji(br)); i++) br = makeId("ROLNA");
        return br;
    }

    async function addCompositeRoll() {
        if (kasiranoLayers.length < 2) { msg?.("Kaširana rolna mora imati bar 2 sloja", "err"); return; }
        if (kasiranoLayers.some((l) => !String(l.vrsta || "").trim() || !number(l.debljina))) { msg?.("Svaki sloj mora imati vrstu i debljinu/gramaturu", "err"); return; }
        if (!number(form.sirina)) { msg?.("Unesi širinu rolne", "err"); return; }
        const finalKg = calcMode === "precnik" ? kasiranoKgPrecnik : (calcMode === "m_to_kg" ? kasiranoKg : number(form.kg));
        const finalM = calcMode === "precnik" ? kasiranoMPrecnik : (calcMode === "kg_to_m" ? kasiranoM : number(form.duzina));
        if (!finalKg || !finalM) { msg?.("Unesi metre ili kg da sistem izračuna drugo polje", "err"); return; }
        if (await lotVecPostoji(form.lot)) { msg?.(`LOT „${form.lot}" već postoji u magacinu — LOT ne može da se duplira.`, "err"); return; }
        const lokK = String(form.lokacija || "").trim();
        if (lokK && rolne.some((r) => isRollVisibleOnStock(r) && String(r.lokacija || "").trim().toUpperCase() === lokK.toUpperCase())) {
            if (!confirm(`Lokacija ${lokK} je već zauzeta drugom rolnom. Potvrdi da na istu lokaciju ide više rolni?`)) return;
        }
        const brRolne = await uniqueBrRolne();
        const slojeviTxt = kasiranoLayers.map((l, i) => `${i + 1}) Vrsta: ${l.vrsta} | Pod vrsta: ${l.pod_vrsta || "—"} | Oznaka: ${l.oznaka || "—"} | ${l.debljina}${String(l.vrsta).toUpperCase() === "PAPIR" ? "g" : "µ"} = ${fmt(kasLayerGsm(l), 2)} g/m²`).join("  ;  ");
        const napomenaFull = [form.napomena, `SPOJ ${kasiranoLayers.length} sloja — ${slojeviTxt}  ;  lepak ${kasiranoLepak} g/m² × ${kasiranoLayers.length - 1}  ;  UKUPNO ${fmt(compositeGsm, 2)} g/m², ${fmt(compositeDebljina, 2)} µ`].filter(Boolean).join(" — ");
        let item = null;
        try {
            if (!supabase.__notConfigured) {
                const { data, error } = await supabase.from("magacin").insert({
                    br_rolne: brRolne, tip: "SPOJ", vrsta: compositeVrste, pod_vrsta: null,
                    oznaka_materijala: compositeName, deb: compositeDebljina,
                    sirina: number(form.sirina), metraza: finalM, metraza_ost: finalM,
                    kg_bruto: finalKg, kg_neto: finalKg, cena_kg: null, vrednost: null,
                    lot: form.lot || null, dobavljac: null,
                    datum: new Date().toISOString().slice(0, 10), datum_prijema: new Date().toISOString().slice(0, 10),
                    datum_proizvodnje: toIsoDateOrNull(form.datum_proizvodnje), status: "Na stanju",
                    qr_code: brRolne, lokacija: form.lokacija || null, napomena: napomenaFull,
                }).select("*").single();
                if (error) throw error;
                item = mapDbRollToEngine(data);
                await logHistory({ qr: item.qr, event: "ULAZ U MAGACIN (SPOJ)", opis: `${compositeName} · ${fmt(finalM, 0)} m / ${fmt(finalKg, 2)} kg · lokacija ${form.lokacija || "—"}`, stanje: "Na stanju" });
            }
        } catch (e) {
            msg?.("Upis kaširane rolne nije uspeo: " + e.message + " — rolna NIJE sačuvana.", "err");
            return;
        }
        if (!item && supabase.__notConfigured) {
            item = addWarehouseRoll({
                qr: brRolne, vrsta: compositeVrste, oznaka_materijala: compositeName, materijal: compositeVrste,
                komercijalnaOznaka: compositeName, debljina: compositeDebljina, gsm: compositeGsm,
                sirina: form.sirina, duzina: finalM, kg: finalKg,
                lot: form.lot, lokacija: form.lokacija, datum_proizvodnje: form.datum_proizvodnje, napomena: napomenaFull, status: "Na stanju",
            }, "ULAZ U MAGACIN (KAŠIRANO)");
        }
        if (!item) { msg?.("Kaširana rolna nije sačuvana.", "err"); return; }
        if (item) setRolne((prev) => [item, ...prev.filter((r) => r.qr !== item.qr && String(r.id) !== String(item.id))]);
        reload(); setLabelRoll(item); msg?.(`Kaširana rolna ${item.qr} dodata · ${fmt(finalM, 0)} m · ${fmt(finalKg, 2)} kg`);
        setForm((f) => ({ ...f, napomena: "" }));
    }

    async function addRoll() {
        if (!selectedMat) { msg?.("Prvo izaberi materijal preko Material Master-a", "err"); return; }
        if (materialMaster.length > 0 && !selectedMasterMaterial) { msg?.("Izabrana kombinacija nije u bazi materijala. Sačuvaj je prvo dugmetom „Sačuvaj novu kombinaciju u Material master\" iznad (ili u tabu Baza materijala).", "err"); return; }
        if (!number(form.sirina)) { msg?.("Unesi širinu rolne", "err"); return; }
        const existsMat = materijali.some((m) => m.id === selectedMat.id || (m.vrsta === selectedMat.vrsta && m.komercijalnaOznaka === selectedMat.komercijalnaOznaka && Number(m.debljina) === Number(selectedMat.debljina)));
        if (!existsMat) {
            safeWrite(LS_MATERIJALI, [selectedMat, ...materijali]);
            setMaterijali([selectedMat, ...materijali]);
        }
        const finalKg = calcMode === "m_to_kg" ? calculatedKg : number(form.kg);
        const finalM = calcMode === "kg_to_m" ? calculatedM : number(form.duzina);
        if (!finalKg || !finalM) { msg?.("Unesi metre ili kg da sistem izračuna drugo polje", "err"); return; }
        if (await lotVecPostoji(form.lot)) { msg?.(`LOT „${form.lot}" već postoji u magacinu — LOT ne može da se duplira.`, "err"); return; }
        const lok = String(form.lokacija || "").trim();
        if (lok && rolne.some((r) => isRollVisibleOnStock(r) && String(r.lokacija || "").trim().toUpperCase() === lok.toUpperCase())) {
            if (!confirm(`Lokacija ${lok} je već zauzeta drugom rolnom. Potvrdi da na istu lokaciju ide više rolni?`)) return;
        }
        const brRolne = await uniqueBrRolne();
        const cleanCode = cleanOznaka(selectedMat.oznaka || materialPick.oznaka || selectedMat.komercijalnaOznaka, selectedMat.vrsta);
        let item = null;
        try {
            if (!supabase.__notConfigured) {
                const { data, error } = await supabase.from("magacin").insert({
                    br_rolne: brRolne,
                    tip: selectedMat.vrsta,
                    vrsta: selectedMat.vrsta,
                    pod_vrsta: selectedMat.pod_vrsta || materialPick.pod_vrsta || null,
                    oznaka_materijala: cleanCode,
                    deb: selectedMat.debljina,
                    sirina: number(form.sirina),
                    metraza: finalM,
                    metraza_ost: finalM,
                    kg_bruto: finalKg,
                    kg_neto: finalKg,
                    cena_kg: number(selectedMat.cenaKg) || null,
                    vrednost: number(selectedMat.cenaKg) ? round2(finalKg * number(selectedMat.cenaKg)) : null,
                    lot: form.lot || null,
                    dobavljac: materialPick.proizvodjac || selectedMat.proizvodjac || null,
                    datum: new Date().toISOString().slice(0, 10),
                    datum_prijema: new Date().toISOString().slice(0, 10),
                    datum_proizvodnje: toIsoDateOrNull(form.datum_proizvodnje),
                    status: "Na stanju",
                    qr_code: brRolne,
                    lokacija: form.lokacija || null,
                    napomena: form.napomena || null,
                }).select("*").single();
                if (error) throw error;
                item = mapDbRollToEngine(data);
                await logHistory({ qr: item.qr, event: "ULAZ U MAGACIN", opis: `${materialDisplayName({ vrsta: selectedMat.vrsta, pod_vrsta: selectedMat.pod_vrsta || materialPick.pod_vrsta, oznaka: cleanCode, debljina: selectedMat.debljina })} · ${fmt(finalM, 0)} m / ${fmt(finalKg, 2)} kg · lokacija ${form.lokacija || "—"}`, stanje: "Na stanju" });
            }
        } catch (e) {
            msg?.("Upis rolne nije uspeo: " + e.message + " — rolna NIJE sačuvana.", "err");
            return;
        }
        if (!item && supabase.__notConfigured) {
            item = addWarehouseRoll({
                qr: brRolne, materijal_id: selectedMat.id, vrsta: selectedMat.vrsta, pod_vrsta: selectedMat.pod_vrsta || materialPick.pod_vrsta,
                oznaka_materijala: cleanCode, materijal: selectedMat.vrsta,
                komercijalnaOznaka: cleanCode, proizvodjac: selectedMat.proizvodjac, debljina: selectedMat.debljina,
                koeficijent: selectedMat.koeficijent, gsm: calcGsm(selectedMat), cenaKg: selectedMat.cenaKg, vrednost: number(selectedMat.cenaKg) ? round2(finalKg * number(selectedMat.cenaKg)) : 0, sirina: form.sirina, duzina: finalM, kg: finalKg,
                lot: form.lot, lokacija: form.lokacija, datum_proizvodnje: form.datum_proizvodnje, napomena: form.napomena, status: "Na stanju",
            }, "ULAZ U MAGACIN");
        }
        if (!item) { msg?.("Rolna nije sačuvana.", "err"); return; }
        if (item) setRolne((prev) => [item, ...prev.filter((r) => r.qr !== item.qr && String(r.id) !== String(item.id))]);
        reload(); setLabelRoll(item); msg?.(`Rolna ${item.qr} dodata · ${fmt(finalM, 0)} m · ${fmt(finalKg, 2)} kg`);
        setForm((f) => ({ ...f, napomena: "" }));
    }

    async function dodajCrevo() {
        const { k, meters, razvijena, kg, cenaKg, vrednost } = crevoCalc;
        if (!crevoForm.vrsta) { msg?.("Izaberi vrstu materijala", "err"); return; }
        if (!number(crevoForm.sirina)) { msg?.("Unesi spljoštenu širinu", "err"); return; }
        if (!meters || meters <= 0) { msg?.("Unesi ispravan spoljni prečnik (veći od hilzne) i debljinu", "err"); return; }
        if (await lotVecPostoji(crevoForm.lot)) { msg?.(`LOT „${crevoForm.lot}" već postoji u magacinu — LOT ne može da se duplira.`, "err"); return; }
        const oblikLabel = crevoForm.oblik === "ravna" ? "Ravna folija" : (crevoForm.oblik === "custom" ? `Custom ×${k}` : "Polu-crevo / crevo");
        // napomena = ISKLJUČIVO korisnikov tekst; crevo se beleži skrivenim markerom (badge ga čita, prikaz ga skida)
        const marker = crevoForm.oblik === "ravna" ? "" : `⟨CREVO×${k}⟩`;
        const napomena = [(crevoForm.napomena || "").trim(), marker].filter(Boolean).join(" ") || null;
        const brRolne = await uniqueBrRolne();
        const cleanCode = cleanOznaka(crevoForm.oznaka, crevoForm.vrsta);
        let item = null;
        try {
            if (!supabase.__notConfigured) {
                const { data, error } = await supabase.from("magacin").insert({
                    br_rolne: brRolne, tip: crevoForm.vrsta, vrsta: crevoForm.vrsta,
                    oznaka_materijala: cleanCode, pod_vrsta: crevoForm.pod_vrsta || null, deb: number(crevoForm.debljina),
                    sirina: number(crevoForm.sirina), metraza: meters, metraza_ost: meters,
                    kg_bruto: kg, kg_neto: kg, lot: crevoForm.lot || null,
                    dobavljac: crevoForm.dobavljac || null, cena_kg: cenaKg || null, vrednost: vrednost || null,
                    datum: new Date().toISOString().slice(0, 10), datum_prijema: new Date().toISOString().slice(0, 10),
                    datum_proizvodnje: toIsoDateOrNull(crevoForm.datum_proizvodnje),
                    status: "Na stanju", qr_code: brRolne, lokacija: crevoForm.lokacija || null, napomena,
                }).select("*").single();
                if (error) throw error;
                item = mapDbRollToEngine(data);
                await logHistory({ qr: item.qr, event: "ULAZ U MAGACIN (CREVO/PREČNIK)", opis: `${crevoForm.vrsta} ${cleanCode} ${number(crevoForm.debljina)}µ · ${oblikLabel} ×${k} · ${fmt(meters, 0)} m / ${fmt(kg, 2)} kg · prečnik ${number(crevoForm.precnik)} mm${cenaKg ? " · " + fmt(cenaKg, 2) + " €/kg = " + fmt(vrednost, 2) + " €" : ""} · ${crevoForm.dobavljac || "—"} · lokacija ${crevoForm.lokacija || "—"}`, stanje: "Na stanju" });
            }
        } catch (e) { msg?.("Upis nije uspeo: " + e.message, "err"); return; }
        if (!item) { msg?.("Rolna nije sačuvana.", "err"); return; }
        setRolne((prev) => [item, ...prev.filter((r) => r.qr !== item.qr && String(r.id) !== String(item.id))]);
        reload(); setLabelRoll(item); msg?.(`Polu-rolna/crevo ${item.qr} dodata · ${fmt(meters, 0)} m · ${fmt(kg, 2)} kg`);
        setCrevoForm((f) => ({ ...f, precnik: "", lot: "", napomena: "" }));
    }
    async function changeStatus(r, status) {
        const normalizedStatus = toDbStatus(status);
        const updated = { ...r, status: normalizedStatus, datum_poslednje_promene: now() };
        try {
            if (!supabase?.__notConfigured && r.id) {
                const { error } = await supabase.from("magacin").update({ status: normalizedStatus, updated_at: new Date().toISOString() }).eq("id", r.id);
                if (error) throw error;
            }
        } catch (e) {
            console.error(e);
            msg?.("Promena statusa nije upisana u Supabase: " + (e?.message || e), "err");
        }
        setRolne((prev) => prev.map((x) => String(x.id) === String(r.id) || x.qr === r.qr ? updated : x));
        await logHistory({ qr: r.qr, event: "PROMENA STATUSA", opis: `${r.status} → ${normalizedStatus}`, stanje: normalizedStatus });
        msg?.(`Status rolne ${r.qr}: ${normalizedStatus}`);
        await reload();
    }
    async function reserveForMaster(r) {
        if (!canReserve) { msg?.("Nemate dozvolu za rezervaciju rolni (mogu admin, menadžer ili magacioner).", "err"); return; }
        const free = rolnaSlobodnoM(r);
        setRezForm({ roll: r, ref: r.dodeljeno_nalogu || "", metri: String(Math.round(free || rolnaUkupnoM(r))), napomena: napomenaText(r) || "" });
    }

    async function potvrdiRucnuRez() {
        const f = rezForm; if (!f || !f.roll) return;
        const r = f.roll;
        const total = rolnaUkupnoM(r);
        const free = rolnaSlobodnoM(r);
        const m = Math.round(Math.max(0, number(f.metri)));
        if (m <= 0) { msg?.("Unesi metre za rezervaciju", "err"); return; }
        if (m > free) { msg?.(`Slobodno je samo ${fmt(free, 0)} m na ovoj rolni.`, "err"); return; }
        const ref = String(f.ref || "").trim();
        const rezPre = rolnaRezM(r);
        const noviRez = Math.round(rezPre + m);
        const punoRez = total > 0 && noviRez >= total - 1;
        // dodeljeno_nalogu: dodaj ref bez dupliranja
        let dod = ref;
        const prethodno = String(r.dodeljeno_nalogu || "").trim();
        if (prethodno && ref && !prethodno.split(",").map(s => s.trim()).includes(ref)) dod = prethodno + ", " + ref;
        else if (prethodno && !ref) dod = prethodno;
        try {
            if (!supabase?.__notConfigured && r.id) {
                const { error } = await supabase.from("magacin").update({
                    // Rolna ostaje "Na stanju" dok ima slobodnih metara — može za druge naloge.
                    status: punoRez ? "Rezervisano" : "Na stanju",
                    dodeljeno_nalogu: dod || null,
                    rezervisano: noviRez || null,
                    napomena: f.napomena || r.napomena || null,
                    rezervisao: reserverName || null,
                    updated_at: new Date().toISOString(),
                }).eq("id", r.id);
                if (error) throw error;
                // ledger stavka (analize)
                const kgPoM = total > 0 ? (number(r.kg_neto || r.kg) || 0) / total : 0;
                try {
                    await supabase.from("materijal_stavke").insert({
                        nalog_ref: ref || "RUČNO", rolna_id: r.id, br_rolne: r.br_rolne || r.qr,
                        vrsta: r.vrsta || null, pod_vrsta: r.pod_vrsta || null, oznaka: rollOznaka(r) || null,
                        debljina: number(r.deb) || null, dobavljac: r.dobavljac || null, sirina: number(r.sirina) || null,
                        alocirano_m: m, kg_po_m: kgPoM, kg_alocirano: Math.round(kgPoM * m * 100) / 100, status: "rezervisano",
                    });
                } catch (e) { console.warn("stavka:", e.message); }
                await logHistory({ qr: r.qr, event: "RUČNA REZERVACIJA", opis: `Rezervisano ${fmt(m, 0)} m za ${ref || "—"} · ukupno rez. ${fmt(noviRez, 0)} / ${fmt(total, 0)}`, stanje: punoRez ? "Rezervisano" : "Na stanju (delimično rezervisana)" });
            }
        } catch (e) { msg?.("Rezervacija nije upisana: " + (e?.message || e), "err"); return; }
        setRezForm(null);
        msg?.(`Rezervisano ${fmt(m, 0)} m${ref ? " za " + ref : ""} (rolna ${r.qr}).`);
        await reload();
    }

    function oslobodiRez(r) {
        if (!canReserve) { msg?.("Nemate dozvolu.", "err"); return; }
        const total = rolnaUkupnoM(r);
        let rez = rolnaRezM(r);
        if (rez === 0 && normalizeStatus(r.status) === "rezervisana") rez = total;
        if (rez <= 0) { msg?.("Rolna nema rezervaciju.", "err"); return; }
        setOslForm({ roll: r, metri: String(Math.round(rez)), rezSada: rez });
    }

    async function potvrdiOslobodi() {
        const f = oslForm; if (!f || !f.roll) return;
        const r = f.roll;
        const total = rolnaUkupnoM(r);
        const rezSada = f.rezSada;
        const m = Math.round(Math.max(0, number(f.metri)));
        if (m <= 0) { msg?.("Unesi metre za oslobađanje", "err"); return; }
        const osl = Math.min(m, rezSada);
        const noviRez = Math.max(0, Math.round(rezSada - osl));
        const punoSlobodno = noviRez <= 0;
        try {
            if (!supabase?.__notConfigured && r.id) {
                const { error } = await supabase.from("magacin").update({
                    status: punoSlobodno ? "Na stanju" : "Delimično rezervisano",
                    rezervisano: noviRez || null,
                    dodeljeno_nalogu: punoSlobodno ? null : (r.dodeljeno_nalogu || null),
                    updated_at: new Date().toISOString(),
                }).eq("id", r.id);
                if (error) throw error;
                // ledger: smanji/otkaži otvorene stavke za ovu rolnu (najstarije prvo)
                try {
                    const { data: st } = await supabase.from("materijal_stavke").select("*").eq("rolna_id", r.id).eq("status", "rezervisano").order("created_at", { ascending: true });
                    let preostaje = osl;
                    for (const s of (st || [])) {
                        if (preostaje <= 0) break;
                        const a = number(s.alocirano_m);
                        const skini = Math.min(a, preostaje);
                        const noviA = Math.max(0, a - skini);
                        await supabase.from("materijal_stavke").update({ alocirano_m: noviA, status: noviA <= 0 ? "otkazano" : "rezervisano" }).eq("id", s.id);
                        preostaje -= skini;
                    }
                } catch (e) { console.warn("oslobodi stavke:", e.message); }
                await logHistory({ qr: r.qr, event: "OSLOBOĐENA REZERVACIJA", opis: `Oslobođeno ${fmt(osl, 0)} m · preostalo rez. ${fmt(noviRez, 0)} / ${fmt(total, 0)}`, stanje: punoSlobodno ? "Na stanju" : "Delimično rezervisano" });
            }
        } catch (e) { msg?.("Oslobađanje nije upisano: " + (e?.message || e), "err"); return; }
        setOslForm(null);
        msg?.(`Oslobođeno ${fmt(osl, 0)} m (rolna ${r.qr}).`);
        await reload();
    }

    function povratRolne(r) {
        // Otvori postojeći „Povrat u magacin" tok sa učitanom rolnom (Faza 3 je već u confirmReturnToWarehouse).
        setPovratRoll(r);
        setPovratQr(r.qr || r.br_rolne || r.qr_code || "");
        setPovratForm((f) => ({ ...f, spoljasnjiPrecnik: "", hilzna: r.hilzna || "FI76", lokacija: r.lokacija || "Magacin", napomena: "Povrat u magacin" }));
        setActiveTab("povrat");
    }

    // "Iskorišćena" — cela rolna potrošena: skida se sa stanja (status potrosena → nestaje iz liste),
    // ali OSTAJE u bazi (trag/analiza). Za delimično koristi "Skini m".
    async function markUsed(r) {
        const currentM = number(r.metraza_ost ?? r.duzina ?? r.metraza ?? 0);
        if (!window.confirm(`Rolna ${r.qr || r.br_rolne} (${fmt(currentM, 0)} m) — označiti kao ISKORIŠĆENU?\nSkida se sa stanja, ali ostaje u bazi kao potrošena.`)) return;
        try {
            if (!supabase?.__notConfigured && r.id) {
                const { error } = await supabase.from("magacin").update({
                    status: "Iskorišćeno", metraza_ost: 0, updated_at: new Date().toISOString(),
                }).eq("id", r.id);
                if (error) throw error;
                await logHistory({ qr: r.qr || r.br_rolne, event: "POTROŠENO", opis: `Rolna iskorišćena (skinuto ${fmt(currentM, 0)} m)`, stanje: "Iskorišćeno" });
            }
        } catch (e) { msg?.("Nije upisano: " + (e?.message || e), "err"); return; }
        msg?.(`Rolna ${r.qr || r.br_rolne} označena kao iskorišćena.`);
        await reload();
    }

    // Poslato u štampariju — rezervisan materijal ide spoljnom štamparu.
    async function posaljiStampariju(r) {
        if (!window.confirm(`Rolna ${r.qr || r.br_rolne} — označiti kao POSLATO U ŠTAMPARIJU?`)) return;
        try {
            if (!supabase?.__notConfigured && r.id) {
                const { error } = await supabase.from("magacin").update({ status: "U štampariji", updated_at: new Date().toISOString() }).eq("id", r.id);
                if (error) throw error;
                await logHistory({ qr: r.qr || r.br_rolne, event: "POSLATO U ŠTAMPARIJU", opis: `Poslao ${reserverName || ""}`.trim(), stanje: "U štampariji" });
            }
        } catch (e) { msg?.("Nije upisano: " + (e?.message || e), "err"); return; }
        msg?.(`Rolna ${r.qr || r.br_rolne} — poslato u štampariju.`);
        await reload();
    }
    // Vraćeno iz štamparije — otvori prozor za prečnik/hilznu (metraža/kg se preračunaju).
    function vratiIzStamparije(r) {
        setStampForm({ hilzna: "FI76", spoljasnjiPrecnik: "" });
        setStampRolne([{ tip: "ods", precnik: "", hilzna: "FI76" }, { tip: "cis", precnik: "", hilzna: "FI76" }]);
        setStampGotovo(null);
        setStampModal({ roll: r });
    }
    async function potvrdiVracanjeStamp() {
        const r = stampModal?.roll;
        if (!r) return;
        const poslato = number(r.metraza_ost ?? r.duzina ?? r.metraza);
        // Izračunaj metražu/kg za svaku vraćenu rolnu (odštampana = +3µm nanos, čista = bez).
        const stavke = (stampRolne || []).map((s) => {
            const nanos = s.tip === "ods" ? 3 : 0;
            const rollN = { ...r, debljina: number(r.debljina ?? r.deb) + nanos };
            const m = estimateMetersFromDiameter(rollN, s.precnik, s.hilzna);
            const kg = estimateKgForMeters(r, m);
            return { ...s, m: Math.round(m), kg: Math.round(kg * 100) / 100 };
        }).filter((s) => s.m > 0);
        if (stavke.length === 0) { msg?.("Dodaj bar jednu vraćenu rolnu sa ispravnim prečnikom", "err"); return; }
        const odst = stavke.filter((s) => s.tip === "ods");   // odштampane → nove rolne za nalog
        const ostatci = stavke.filter((s) => s.tip === "cis"); // čist ostatak → ostaje na matičnoj
        const odstUk = odst.reduce((a, s) => a + s.m, 0);
        const ostatakUk = ostatci.reduce((a, s) => a + s.m, 0);
        const ostatakKg = ostatci.reduce((a, s) => a + s.kg, 0);
        const vracenoUk = odstUk + ostatakUk;
        const skart = Math.max(0, Math.round(poslato - vracenoUk));
        const lotBaza = r.lot || r.br_rolne || r.qr || "LOT";
        const imeOp = reserverName || operater?.ime || _operaterIme || "—";
        const nastale = [];
        try {
            if (supabase?.__notConfigured) { msg?.("Supabase nije povezan.", "err"); return; }
            // 1) MATIČNA ostaje (isti broj/LOT) — umanji metražu na ostatak, vrati na stanje.
            //    Ako nema ostatka (sve odštampano), matična se zatvara (Iskorišćeno).
            const matStatus = ostatakUk > 0 ? "Na stanju" : "Iskorišćeno";
            await persistRollState(r, { meters: ostatakUk, kg: ostatakKg, status: matStatus, napomena: `Iz štamparije — ostatak ${fmt(ostatakUk, 0)} m (odsečeno ${odst.length} odštampanih, škart ${skart} m)` });
            await logHistory({ qr: r.qr || r.br_rolne, event: "OSTATAK IZ ŠTAMPARIJE", opis: `Ostatak ${fmt(ostatakUk, 0)} m · odsečeno ${odst.length} odštampanih (${fmt(odstUk, 0)} m) · škart ${fmt(skart, 0)} m`, stanje: matStatus });
            // 2) ODŠTAMPANE → nove rolne (za nalog), svaka LOT/n + QR.
            for (let i = 0; i < odst.length; i++) {
                const s = odst[i];
                const noviLot = `${lotBaza}/${i + 1}`;
                const noviBr = await uniqueBrRolne();
                const nova = {
                    br_rolne: noviBr, qr_code: noviBr, tip: r.tip || r.vrsta, vrsta: r.vrsta, pod_vrsta: r.pod_vrsta || null,
                    oznaka_materijala: r.oznaka_materijala || r.oznaka || null, deb: number(r.debljina ?? r.deb) || null,
                    sirina: number(r.sirina) || null, metraza: s.m, metraza_ost: s.m, kg_bruto: s.kg, kg_neto: s.kg,
                    lot: noviLot, dobavljac: r.dobavljac || null, proizvodjac: r.proizvodjac || null,
                    datum: new Date().toISOString().slice(0, 10), status: "Vraćeno iz štamparije",
                    lokacija: r.lokacija || "Magacin",
                    napomena: `ODŠTAMPANA (za nalog) · iz štamparije · orig ${lotBaza} · Ø ${s.precnik}/${s.hilzna} +3µm`,
                    dodeljeno_nalogu: r.dodeljeno_nalogu || null,
                };
                try {
                    const { data } = await supabase.from("magacin").insert(nova).select().limit(1);
                    const kreirana = (data && data[0]) || nova;
                    nastale.push({ br_rolne: kreirana.br_rolne, lot: noviLot, m: s.m, kg: s.kg, tip: "ods" });
                    await logHistory({ qr: kreirana.br_rolne, event: "NASTALA IZ ŠTAMPARIJE (odštampana)", opis: `Ø ${s.precnik}/${s.hilzna} → ${fmt(s.m, 0)} m · ${fmt(s.kg, 2)} kg · orig ${lotBaza}`, stanje: nova.status });
                    await supabase.from("povrati_magacin").insert({
                        rolna_id: kreirana.id || null, br_rolne: kreirana.br_rolne, qr: kreirana.br_rolne,
                        metri: s.m, kg: s.kg, precnik: number(s.precnik) || null, hilzna: s.hilzna,
                        lokacija: r.lokacija || "Magacin", nalog_ref: nova.dodeljeno_nalogu || null,
                        operater: imeOp, operater_id: userProfile?.id || null,
                        opis: `↩️ Iz štamparije (odštampana) · ${noviLot} · Ø ${s.precnik}/${s.hilzna} → ${fmt(s.m, 0)} m`,
                    });
                } catch (e) { console.warn("nova rolna:", e?.message); }
            }
            // ostatak na matičnoj — zabeleži i u istoriju povrata
            if (ostatakUk > 0) {
                try {
                    await supabase.from("povrati_magacin").insert({
                        rolna_id: r.id || null, br_rolne: r.br_rolne || r.qr, qr: r.qr || r.br_rolne,
                        metri: Math.round(ostatakUk), kg: Math.round(ostatakKg * 100) / 100,
                        precnik: number(ostatci[0]?.precnik) || null, hilzna: ostatci[0]?.hilzna || null,
                        lokacija: r.lokacija || "Magacin", nalog_ref: null, operater: imeOp, operater_id: userProfile?.id || null,
                        opis: `↩️ Iz štamparije (ostatak na matičnoj) · ${fmt(ostatakUk, 0)} m`,
                    });
                } catch (e) { console.warn("povrat ostatak:", e?.message); }
            }
            // 3) Zabeleži ŠKART (za izveštaje + AI).
            try {
                await supabase.from("stamparija_skart").insert({
                    rolna_id: r.id || null, br_rolne: r.br_rolne || r.qr || null,
                    poslato_m: Math.round(poslato), vraceno_m: vracenoUk, skart_m: skart,
                    broj_rolni: odst.length + (ostatakUk > 0 ? 1 : 0), operater: imeOp,
                    napomena: `orig ${lotBaza} → ${odst.length} odštampanih + ostatak ${fmt(ostatakUk, 0)} m`,
                });
            } catch (e) { console.warn("stamparija_skart:", e?.message); }
            try {
                const povRec = { vreme: now(), operater: imeOp, qr: r.br_rolne || r.qr, event: "VRAĆENO IZ ŠTAMPARIJE", opis: `${odst.length} odštampanih + ostatak ${fmt(ostatakUk, 0)} m · škart ${fmt(skart, 0)} m`, metri: vracenoUk, kg: stavke.reduce((a, s) => a + s.kg, 0), lokacija: r.lokacija || "Magacin" };
                setPovratLog((prev) => { const arr = [povRec, ...(Array.isArray(prev) ? prev : [])].slice(0, 1000); safeWrite(LS_POVRAT, arr); return arr; });
            } catch (e) { }
            await loadPovrati();
        } catch (e) { msg?.("Nije upisano: " + (e?.message || e), "err"); return; }
        msg?.(`Iz štamparije: ${odst.length} odštampanih, ostatak ${fmt(ostatakUk, 0)} m, škart ${fmt(skart, 0)} m.`);
        setStampGotovo({ nastale, skart, vracenoUk, poslato, ostatak: ostatakUk, matBr: r.br_rolne || r.qr });
        await reload();
    }

    async function consumeRoll(r) {
        const currentM = number(r.metraza_ost ?? r.duzina ?? r.metraza ?? 0);
        const used = prompt("Koliko metara se troši? Prazno = cela rolna", String(currentM || ""));
        if (used === null) return;
        const usedM = used === "" ? currentM : number(used);
        if (usedM <= 0) { msg?.("Unesi ispravnu metražu za skidanje", "err"); return; }

        try {
            if (!supabase?.__notConfigured && r.id) {
                const { error } = await supabase.rpc("skini_metre_rolne", {
                    p_rolna_id: Number(r.id),
                    p_skinuto: usedM,
                });
                if (error) throw error;

                const fresh = await fetchRollFromSupabaseByQr(r.qr || r.br_rolne || r.qr_code);
                if (fresh) {
                    setRolne((prev) => prev.map((x) => String(x.id) === String(fresh.id) || x.qr === fresh.qr ? fresh : x));
                    await logHistory({ qr: fresh.qr, event: "POTROŠNJA", opis: `Skinuto ${fmt(usedM, 0)} m, ostalo ${fmt(fresh.duzina, 0)} m`, stanje: fresh.status });
                    msg?.(`Skinuto ${fmt(usedM, 0)} m. Novo stanje: ${fmt(fresh.duzina, 0)} m.`);
                } else {
                    msg?.(`Skinuto ${fmt(usedM, 0)} m. Osvežavam stanje iz baze.`);
                }
                await reload();
                return;
            }
        } catch (e) {
            console.error(e);
            msg?.("Skidanje metraže nije upisano u Supabase: " + (e?.message || e), "err");
        }

        // Lokalni fallback samo ako Supabase nije dostupan.
        const remainM = Math.max(0, currentM - usedM);
        const remainKg = kgFromMeters({ sirinaMm: r.sirina, duzinaM: remainM, gsm: r.gsm });
        const status = remainM > 0 ? toDbStatus(r.status) : "Iskorišćeno";
        const updated = { ...r, duzina: remainM, metraza: remainM, metraza_ost: remainM, kg: remainKg, kg_neto: remainKg, status, datum_poslednje_promene: now() };
        setRolne((prev) => prev.map((x) => String(x.id) === String(r.id) || x.qr === r.qr ? updated : x));
        await logHistory({ qr: r.qr, event: "POTROŠNJA", opis: `Skinuto ${fmt(usedM, 0)} m, ostalo ${fmt(remainM, 0)} m`, stanje: status });
        msg?.(`Skinuto ${fmt(usedM, 0)} m. Novo stanje: ${fmt(remainM, 0)} m.`);
    }
    function createReservationRequest() { safeWrite(LS_PENDING_RESERVATION, req); msg?.("Zahtev za izbor rolni je sačuvan. Kasnije ga povezujemo direktno sa master nalogom."); }

    function coreEffectiveDiameter(hilzna) {
        return hilzna === "FI152" ? 180 : 100;
    }

    function estimateMetersFromDiameter(roll, outerDiameterMm, hilzna) {
        const D = number(outerDiameterMm);
        const d = coreEffectiveDiameter(hilzna);
        const thicknessMm = Math.max(number(roll?.debljina || roll?.deb || 0) / 1000, 0.001);
        if (!D || D <= d) return 0;
        return Math.max(0, Math.round((Math.PI * (D * D - d * d)) / (4 * thicknessMm) / 1000));
    }

    function estimateKgForMeters(roll, meters) {
        const sirina = number(roll?.sirina || 0);
        const gsm = number(roll?.gsm || (number(roll?.debljina || roll?.deb || 0) * 0.91));
        if (!sirina || !meters || !gsm) return number(roll?.kg || roll?.kg_neto || 0);
        return Math.round((sirina * meters * gsm / 1000000) * 100) / 100;
    }

    // Nađi matičnu rolnu po QR
    async function findRasecRoll() {
        const q = String(rasecQr || "").trim();
        if (!q) { msg?.("Skeniraj ili unesi QR matične rolne", "err"); return; }
        const found = await resolveRollByQr(q);
        if (!found) { msg?.("Matična rolna nije pronađena", "err"); return; }
        setRasecRoll(found);
        setRasecFormati([]);
        msg?.(`Matična: ${found.qr} · ${found.vrsta} ${found.oznaka_materijala || ""} · ${fmt(number(found.sirina), 0)} mm · ${fmt(rolnaUkupnoM(found), 0)} m`);
    }
    // Dodaj prazan format (novu rolnu koja nastaje)
    function dodajRasecFormat() {
        setRasecFormati((a) => [...a, { sirina: "", nacin: "metri", precnik: "", metri: "", kg: "", lokacija: rasecRoll?.lokacija || "Magacin" }]);
    }
    function updRasecFormat(i, patch) {
        setRasecFormati((a) => a.map((x, idx) => idx === i ? { ...x, ...patch } : x));
    }
    function ukloniRasecFormat(i) {
        setRasecFormati((a) => a.filter((_, idx) => idx !== i));
    }
    // Izračunaj metre/kg za jedan format na osnovu izabranog načina
    function rasecMetriKg(f) {
        const deb = number(rasecRoll?.debljina || rasecRoll?.deb || 0);
        const sir = number(f.sirina) || number(rasecRoll?.sirina) || 0;
        const gsm = number(rasecRoll?.gsm) || deb * 0.91;
        let metri = 0, kg = 0;
        if (f.nacin === "metri") { metri = number(f.metri) || 0; kg = Math.round((sir * metri * gsm / 1000000) * 100) / 100; }
        else if (f.nacin === "kg") { kg = number(f.kg) || 0; metri = gsm > 0 && sir > 0 ? Math.round(kg * 1000000 / (sir * gsm)) : 0; }
        else { metri = estimateMetersFromDiameter({ debljina: deb }, f.precnik, rasecRoll?.hilzna || "FI76"); kg = Math.round((sir * metri * gsm / 1000000) * 100) / 100; }
        return { metri, kg };
    }
    // Sačuvaj rasecanje: kreira nove rolne + reši ostatak matične
    async function confirmRasecanje() {
        if (!rasecRoll) { msg?.("Prvo pronađi matičnu rolnu", "err"); return; }
        const validni = rasecFormati.filter((f) => number(f.sirina) > 0 && rasecMetriKg(f).metri > 0);
        if (!validni.length) { msg?.("Dodaj bar jednu rolnu sa širinom i merom", "err"); return; }

        const matLot = rasecRoll.lot || rasecRoll.qr || "MAT";
        let potrosenoM = 0;
        try {
            for (let i = 0; i < validni.length; i++) {
                const f = validni[i];
                const { metri, kg } = rasecMetriKg(f);
                potrosenoM += metri;
                const noviQr = await uniqueBrRolne();
                const noviLot = `${matLot}/${i + 1}`;
                const { data, error } = await supabase.from("magacin").insert({
                    br_rolne: noviQr, qr_code: noviQr,
                    tip: rasecRoll.vrsta, vrsta: rasecRoll.vrsta,
                    oznaka_materijala: rasecRoll.oznaka_materijala || null, pod_vrsta: rasecRoll.pod_vrsta || null,
                    deb: number(rasecRoll.debljina || rasecRoll.deb), sirina: number(f.sirina),
                    metraza: metri, metraza_ost: metri, kg_bruto: kg, kg_neto: kg,
                    lot: noviLot, dobavljac: rasecRoll.dobavljac || null,
                    cena_kg: rasecRoll.cena_kg || null,
                    datum: new Date().toISOString().slice(0, 10), datum_prijema: new Date().toISOString().slice(0, 10),
                    status: "Na stanju", lokacija: f.lokacija || rasecRoll.lokacija || null,
                    napomena: dodajNapomenu(null, `Rasečeno iz matične ${rasecRoll.qr} (LOT ${matLot})`, "Rasecanje"),
                }).select("*").single();
                if (error) throw error;
                await logHistory({ qr: noviQr, event: "ULAZ U MAGACIN (RASECANJE)", opis: `Iz matične ${rasecRoll.qr} · ${number(f.sirina)} mm · ${fmt(metri, 0)} m / ${fmt(kg, 2)} kg · LOT ${noviLot}`, stanje: "Na stanju" });
            }

            // Ostatak matične
            const ukupnoMat = rolnaUkupnoM(rasecRoll);
            const ostatakM = Math.max(0, ukupnoMat - potrosenoM);
            if (rasecOstatak === "umanji") {
                // automatski umanji matičnu za potrošeno
                const ostatakKg = estimateKgForMeters(rasecRoll, ostatakM);
                await persistRollState(rasecRoll, {
                    meters: ostatakM, kg: ostatakKg,
                    napomena: `Rasečeno ${validni.length} rolni · potrošeno ${fmt(potrosenoM, 0)} m`,
                    napomenaAkcija: "Rasecanje",
                });
                msg?.(`✓ Kreirano ${validni.length} rolni · matična umanjena na ${fmt(ostatakM, 0)} m`);
            } else {
                // "povrat" — samo obeleži, korisnik vraća ostatak ručno preko Povrat taba
                await logHistory({ qr: rasecRoll.qr, event: "RASECANJE — OSTATAK ZA POVRAT", opis: `Potrošeno ${fmt(potrosenoM, 0)} m u ${validni.length} rolni · ostatak ${fmt(ostatakM, 0)} m vratiti preko Povrat`, stanje: rasecRoll.status });
                msg?.(`✓ Kreirano ${validni.length} rolni · ostatak ${fmt(ostatakM, 0)} m vrati preko „Povrat u magacin"`);
            }
            await reload();
            setRasecRoll(null); setRasecFormati([]); setRasecQr("");
        } catch (e) { msg?.("Rasecanje nije uspelo: " + (e.message || e), "err"); }
    }

    async function findPovratRoll() {
        const q = String(povratQr || "").trim();
        if (!q) { msg?.("Skeniraj ili unesi QR broj rolne", "err"); return; }
        const found = await resolveRollByQr(q);
        if (!found) { msg?.("Rolna nije pronađena u magacinu", "err"); return; }
        setPovratRoll(found);
        setPovratForm((f) => ({ ...f, lokacija: found.lokacija || "Magacin" }));
        // Učitaj za KOJE naloge je rolna rezervisana (da povrat zna kome pripisati potrošnju)
        try {
            const { data: rez } = await supabase.from("materijal_stavke")
                .select("nalog_ref, alocirano_m, izdato_m, status").eq("rolna_id", found.id).in("status", ["rezervisano", "izdato"]);
            const m = {};
            (rez || []).forEach((s) => { const ref = String(s.nalog_ref || "").trim(); if (!ref) return; if (!m[ref]) m[ref] = { nalog_ref: ref, alocirano_m: 0 }; m[ref].alocirano_m += number(s.alocirano_m) || 0; });
            let lst = Object.values(m);
            // rezerva: ako nema stavki, probaj iz dodeljeno_nalogu (može biti više, razdvojeno zarezom)
            if (!lst.length && found.dodeljeno_nalogu) lst = String(found.dodeljeno_nalogu).split(/[,;]+/).map(x => x.trim()).filter(Boolean).map(x => ({ nalog_ref: x, alocirano_m: 0 }));
            setPovratNalozi(lst);
            setPovratNalogRef(lst.length === 1 ? lst[0].nalog_ref : "");
        } catch (e) { setPovratNalozi([]); setPovratNalogRef(""); }
        await logHistory({ qr: found.qr || q, event: "QR SKEN / POVRAT", opis: `Pronađena rolna za povrat · lokacija ${found.lokacija || "—"} · stanje ${displayStatus(found.status)}`, stanje: found.status });
    }

    async function confirmReturnToWarehouse(formOverride = null) {
        const effectiveForm = formOverride || povratForm;
        if (!povratRoll) { msg?.("Prvo pronađi rolnu", "err"); return; }
        const meters = estimateMetersFromDiameter(povratRoll, effectiveForm.spoljasnjiPrecnik, effectiveForm.hilzna);
        if (!meters || meters <= 0) { msg?.("Unesi ispravan spoljašnji prečnik veći od hilzne", "err"); return; }
        const kg = estimateKgForMeters(povratRoll, meters);
        // Potrošeno NA OVOM NALOGU = stara metraža/kg − nova izmerena (ide u Analizu materijala).
        // Rolna se može koristiti više puta; zbir svih povrata + finalno „iskorišćeno" = cela rolna.
        const staroM = Math.max(0, number(povratRoll.duzina ?? povratRoll.metraza_ost ?? povratRoll.metraza) || 0);
        const staroKg = Math.max(0, number(povratRoll.kg) || 0);
        const potrosenoM = Math.max(0, Math.round(staroM - meters));
        const potrosenoKg = Math.max(0, Math.round((staroKg - kg) * 100) / 100);
        const novaLokacija = String(effectiveForm?.lokacija || povratForm?.lokacija || povratRoll.lokacija || "Magacin").trim();
        // Za koji nalog je rolna bila iskorišćena. Ako je rezervisana za VIŠE naloga,
        // radnik mora da izabere nalog (povratNalogRef), pa se potrošnja pripiše baš njemu.
        const nalogRef = String(povratNalogRef || povratRoll?.dodeljeno_nalogu || povratRoll?.master_nalog_id || "").trim();
        if ((povratNalozi || []).length > 1 && !povratNalogRef) {
            msg?.("Rolna je rezervisana za više naloga — izaberi za koji nalog je ovaj povrat.", "err");
            return;
        }
        // Oslobodi SAMO rezervaciju izabranog naloga; ostale ostaju.
        const ostaleRez = (povratNalozi || []).filter((n) => String(n.nalog_ref).trim() !== nalogRef);
        const noviRez = ostaleRez.reduce((a, n) => a + (number(n.alocirano_m) || 0), 0);
        const noviDodeljeno = ostaleRez.map((n) => n.nalog_ref).join(", ");
        const noviStatus = ostaleRez.length ? "Delimično rezervisano" : "Na stanju";
        const napomena = (effectiveForm.napomena || povratForm.napomena || "Povrat u magacin")
            + (nalogRef ? (" · iskorišćeno za nalog " + nalogRef) : "")
            + (ostaleRez.length ? (" · ostaje rezervisano za: " + noviDodeljeno) : "");

        try {
            const updated = await persistRollState(povratRoll, {
                meters,
                kg,
                location: novaLokacija,
                status: noviStatus,
                napomena,
                napomenaAkcija: "Povrat",
                // Oslobodi rezervaciju samo izabranog naloga; ostatak rezervacija ostaje.
                rezervisanoSet: noviRez,
                dodeljenoSet: noviDodeljeno,
            });

            await logHistory({
                qr: updated.qr,
                event: "POVRAT U MAGACIN",
                opis: `Nalog ${nalogRef || "—"} · hilzna ${effectiveForm.hilzna} (${coreEffectiveDiameter(effectiveForm.hilzna)} mm), spoljašnji prečnik ${effectiveForm.spoljasnjiPrecnik} mm, obračunato ${fmt(meters, 0)} m / ${fmt(kg, 2)} kg, potrošeno ${fmt(potrosenoM, 0)} m, lokacija ${novaLokacija}` + (ostaleRez.length ? ` · ostaje rezervisano za ${noviDodeljeno}` : ""),
                stanje: noviStatus
            });
            // Trajan log povrata (ne briše ga reload iz baze) — za karticu „Istorija povrata"
            try {
                const povRec = {
                    vreme: now(),
                    operater: operater?.ime || _operaterIme || "—",
                    qr: updated.qr,
                    event: "POVRAT U MAGACIN",
                    opis: `Ø ${effectiveForm.spoljasnjiPrecnik} mm / ${effectiveForm.hilzna} → ${fmt(meters, 0)} m · ${fmt(kg, 2)} kg · ${novaLokacija}`,
                    metri: Math.round(meters),
                    kg: Math.round(kg * 100) / 100,
                    lokacija: novaLokacija,
                };
                setPovratLog((prev) => {
                    const arr = [povRec, ...(Array.isArray(prev) ? prev : [])].slice(0, 1000);
                    safeWrite(LS_POVRAT, arr);
                    return arr;
                });
            } catch (e) { console.warn("povratLog:", e?.message); }
            // Upis u BAZU — deljeno na svim uređajima + ko je uradio
            try {
                if (supabase && !supabase.__notConfigured) {
                    await supabase.from("povrati_magacin").insert({
                        rolna_id: povratRoll?.id || null,
                        br_rolne: updated.qr || updated.br_rolne || null,
                        qr: updated.qr || null,
                        metri: Math.round(meters),
                        kg: Math.round(kg * 100) / 100,
                        precnik: number(effectiveForm.spoljasnjiPrecnik) || null,
                        hilzna: effectiveForm.hilzna || null,
                        lokacija: novaLokacija || null,
                        nalog_ref: nalogRef || null,
                        // Potrošeno na nalogu (razlika) + materijal — za Analizu materijala
                        potroseno_m: potrosenoM,
                        potroseno_kg: potrosenoKg,
                        vrsta: povratRoll?.vrsta || null,
                        pod_vrsta: povratRoll?.pod_vrsta || null,
                        oznaka: povratRoll?.oznaka_materijala || povratRoll?.oznaka || null,
                        debljina: number(povratRoll?.debljina) || null,
                        sirina: number(povratRoll?.sirina) || null,
                        dobavljac: povratRoll?.dobavljac || povratRoll?.proizvodjac || null,
                        operater: reserverName || operater?.ime || _operaterIme || "—",
                        operater_id: userProfile?.id || null,
                        opis: `Ø ${effectiveForm.spoljasnjiPrecnik} mm / ${effectiveForm.hilzna} → ${fmt(meters, 0)} m · ${fmt(kg, 2)} kg · ${novaLokacija}`,
                    });
                    await loadPovrati();
                }
            } catch (e) { console.warn("povrati_magacin insert:", e?.message); }
            setPovratRoll(updated);
            setPovratForm((f) => ({ ...f, lokacija: novaLokacija }));
            setLabelRoll(updated);
            // FAZA 3: poveži povrat sa nalogom — upiši vraceno_m i izračunaj otpad u ledgeru
            try {
                if (povratRoll.id && supabase && !supabase.__notConfigured) {
                    // Zatvori stavku ledgera BAŠ za izabrani nalog (ne tuđu kad je rolna za više naloga).
                    let q = supabase.from("materijal_stavke").select("*").eq("rolna_id", povratRoll.id).in("status", ["izdato", "rezervisano"]);
                    if (nalogRef) q = q.eq("nalog_ref", nalogRef);
                    const { data: st } = await q.order("created_at", { ascending: false }).limit(1);
                    const s = (st || [])[0];
                    if (s) {
                        const aloc = number(s.alocirano_m);
                        const utroseno = potrosenoM;                      // stvarni utrošak na ovom nalogu = stara − nova metraža
                        const otpad = Math.round(aloc - utroseno);        // plan − utrošak
                        await supabase.from("materijal_stavke").update({ izdato_m: Math.round(utroseno), vraceno_m: Math.round(meters), otpad_m: otpad, status: "zatvoreno" }).eq("id", s.id);
                    }
                }
            } catch (e) { console.warn("povrat→stavka:", e.message); }
            msg?.(`Povrat evidentiran: ${updated.qr} · ${fmt(updated.duzina, 0)} m · ${fmt(updated.kg, 2)} kg · ${updated.lokacija || novaLokacija}`);
        } catch (e) {
            console.error(e);
            msg?.("Povrat nije upisan u Supabase: " + (e?.message || e), "err");
        }
    }

    function triggerDownload(filename, content, mime) {
        try {
            const blob = new Blob([content], { type: mime });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url; a.download = filename;
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 2000);
            return true;
        } catch (e) {
            msg?.("Preuzimanje nije uspelo: " + e.message, "err");
            return false;
        }
    }

    function downloadBackup() {
        const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
        const payload = {
            app: "Magacin Materijala i Rolni PRO",
            version: 1,
            savedAt: new Date().toISOString(),
            counts: { rolne: rolne.length, materijali: materialMaster.length, istorija: (history || []).length },
            rolne,
            materialMaster,
            materialPrices,
            history: (history || []).slice(0, 2000),
        };
        if (triggerDownload(`magacin-backup-${stamp}.json`, JSON.stringify(payload, null, 2), "application/json")) {
            msg?.(`Backup napravljen: ${rolne.length} rolni, ${materialMaster.length} materijala (preuzeto kao JSON)`);
        }
    }

    function exportStockCsv() {
        const stamp = new Date().toISOString().slice(0, 10);
        const headers = ["QR", "Tip", "Vrsta", "Pod vrsta", "Oznaka", "Proizvodjac", "Debljina", "Sirina_mm", "Metara", "Kg", "Lot", "Lokacija", "Status", "Datum proizvodnje", "Napomena"];
        const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
        const lines = [headers.join(";")];
        rolne.forEach((r) => {
            lines.push([r.qr, r.tip || "", r.vrsta, r.pod_vrsta || "", r.komercijalnaOznaka || r.oznaka_materijala || rollOznaka(r), r.proizvodjac || "", r.debljina || r.deb || "", r.sirina || "", r.duzina || "", r.kg || "", r.lot || "", r.lokacija || "", r.status || "", r.datum_proizvodnje || "", (r.napomena || "").replace(/\r?\n/g, " ")].map(esc).join(";"));
        });
        const csv = "\uFEFF" + lines.join("\r\n"); // BOM za Excel ćirilicu/latinicu
        if (triggerDownload(`stanje-rolni-${stamp}.csv`, csv, "text/csv;charset=utf-8")) {
            msg?.(`CSV stanja napravljen: ${rolne.length} rolni`);
        }
    }

    // ADMIN: brisanje rolni — dozvoljeno samo za rolne SA STANJA ("Na stanju").
    async function deleteRoll(r) {
        if (!adminMode) { msg?.("Brisanje je dostupno samo u admin režimu.", "err"); return; }
        if (normalizeStatus(r.status) !== "dostupna") { msg?.("Brisati se mogu samo rolne sa stanja (Na stanju).", "err"); return; }
        if (!confirm(`Obrisati rolnu ${r.qr} sa stanja? Rolna se uklanja iz magacina (zadržava se trag zbog MES/popisa).`)) return;
        try {
            if (!supabase.__notConfigured && r.id != null) {
                const { error } = await supabase.from("magacin").update({ status: "obrisano", updated_at: new Date().toISOString() }).eq("id", r.id);
                if (error) throw error;
            }
        } catch (e) { msg?.("Brisanje u Supabase nije uspelo: " + e.message, "err"); return; }
        setRolne((prev) => prev.filter((x) => !(String(x.id) === String(r.id) || x.qr === r.qr)));
        setSelectedRolls((prev) => prev.filter((q) => q !== r.qr));
        await logHistory({ qr: r.qr, event: "BRISANJE ROLNE", opis: `Uklonjena sa stanja: ${r.vrsta || ""} ${r.oznaka_materijala || r.oznaka || ""} · ${fmt(number(r.metraza_ost ?? r.duzina), 0)} m / ${fmt(number(r.kg_neto ?? r.kg), 2)} kg · lokacija ${r.lokacija || "—"}`, stanje: "obrisano" });
        msg?.(`Rolna ${r.qr} obrisana sa stanja.`);
        if (!supabase.__notConfigured) reload();
    }

    async function deleteAllStockRolls() {
        if (!adminMode) { msg?.("Brisanje je dostupno samo u admin režimu.", "err"); return; }
        const onStock = rolne.filter((r) => normalizeStatus(r.status) === "dostupna");
        if (!onStock.length) { msg?.("Nema rolni sa stanja za brisanje.", "err"); return; }
        if (!confirm(`Obrisati SVE rolne sa stanja (${onStock.length})? Rezervisane i iskorišćene se NE diraju.`)) return;
        if (!confirm(`Poslednja potvrda: uklanjanje ${onStock.length} rolni sa stanja. Sigurno?`)) return;
        let okCount = onStock.length;
        try {
            if (!supabase.__notConfigured) {
                const ids = onStock.map((r) => r.id).filter((x) => x != null);
                if (ids.length) {
                    const { error } = await supabase.from("magacin").update({ status: "obrisano", updated_at: new Date().toISOString() }).in("id", ids);
                    if (error) throw error;
                }
                okCount = ids.length;
            }
        } catch (e) { msg?.("Grupno brisanje nije uspelo: " + e.message, "err"); return; }
        const qrs = new Set(onStock.map((r) => r.qr));
        for (const r of onStock) { await logHistory({ qr: r.qr, event: "BRISANJE ROLNE", opis: `Grupno uklanjanje sa stanja: ${r.vrsta || ""} ${r.oznaka_materijala || r.oznaka || ""} · ${fmt(number(r.kg_neto ?? r.kg), 2)} kg`, stanje: "obrisano" }); }
        setRolne((prev) => prev.filter((r) => !qrs.has(r.qr)));
        setSelectedRolls((prev) => prev.filter((q) => !qrs.has(q)));
        msg?.(`Obrisano ${okCount} rolni sa stanja.`);
        if (!supabase.__notConfigured) reload();
    }

    async function loginOperater(email, sifra) {
        const em = String(email).trim().toLowerCase();
        if (supabase?.__notConfigured) { msg?.("Supabase nije povezan.", "err"); return false; }
        try {
            const { data, error } = await supabase.auth.signInWithPassword({ email: em, password: String(sifra) });
            if (error || !data?.user) { msg?.("Pogrešan email ili šifra.", "err"); return false; }
            const op = { ime: imeFromEmail(em), email: em };
            setOperater(op); safeWrite(LS_OPERATER, op); setLoginForm({ email: "", sifra: "" });
            msg?.(`Prijavljen: ${op.ime}`);
            return true;
        } catch (e) {
            msg?.("Prijava nije uspela: " + (e?.message || e), "err");
            return false;
        }
    }
    async function logoutOperater() {
        // Odjavi ODMAH (ne čekamo mrežu) — da „Odjava" uvek radi, pa signOut u pozadini.
        setOperater(null); safeWrite(LS_OPERATER, null);
        try { if (!supabase?.__notConfigured) await supabase.auth.signOut(); } catch (e) { /* noop */ }
    }
    useEffect(() => { _operaterIme = operater?.ime || "—"; }, [operater]);
    // Obnova sesije pri otvaranju: ako je magacioner već ulogovan u Supabase Auth, ostaje prijavljen.
    useEffect(() => {
        if (supabase?.__notConfigured) return;
        let active = true;
        (async () => {
            try {
                const { data } = await supabase.auth.getSession();
                if (!active) return;
                const email = data?.session?.user?.email;
                if (email) { const op = { ime: imeFromEmail(email), email: String(email).toLowerCase() }; setOperater(op); safeWrite(LS_OPERATER, op); }
                else { setOperater(null); safeWrite(LS_OPERATER, null); }
            } catch (e) { /* noop */ }
        })();
        return () => { active = false; };
    }, []);

    // Centralni upis istorije: jedan ulaz za SVE akcije (desktop + telefon).
    // Upis je optimistički u UI, zatim obavezno pokušava Supabase i osvežava istoriju.
    // Na telefonu se ne oslanjamo samo na realtime, jer browser često uspava tab/kameru.
    async function logHistory({ qr, event, opis, stanje, meta = {} }) {
        const cleanQr = String(qr || "").trim();
        const entry = {
            vreme: now(),
            operater: operater?.ime || _operaterIme || "—",
            qr: cleanQr,
            event: event || "AKCIJA",
            opis: opis || "",
            stanje: stanje || "",
            meta,
        };
        setHistory((prev) => {
            // Zadrži SVU istoriju u prikazu; u localStorage keširaj samo poslednjih HISTORY_SYNC_LIMIT (da ne naraste).
            const h = [entry, ...(Array.isArray(prev) ? prev : [])];
            safeWrite(LS_HISTORY, h.slice(0, HISTORY_SYNC_LIMIT));
            return h;
        });

        try {
            // NE upisujemo u magacin_istorija iz aplikacije — DB trigger (log_magacin_promene)
            // već beleži svaku promenu rolne (sa user_id, br_rolne, materijalom). App-upis bi pravio duplikate.
            // Zadržavamo samo osvežavanje iz baze da se trigger-ov zapis odmah prikaže (bitno za telefon).
            if (!supabase?.__notConfigured) {
                await reloadRef.current?.();
            }
        } catch (e) {
            console.warn("Osvežavanje istorije nije uspelo:", e?.message || e);
        }
    }

    async function resetWarehouseTestData() {
        const first = confirm("RESET MAGACINA briše test rolne i zavisne zapise iz magacina. Pre brisanja pravi backup snapshot. Nastaviti?");
        if (!first) return;
        const second = confirm("Potvrdi još jednom: obrisati test podatke iz magacina?");
        if (!second) return;
        try {
            const tableNames = ["magacin", "formatirane_role", "rezervacije_rolni", "magacin_istorija", "istorija_lokacija_rolni", "plan_rezanja_stavke"];
            const backup = {};
            for (const table of tableNames) {
                try {
                    // Paginirano: backup pre reseta ne sme da preskoci nijedan red.
                    backup[table] = await fetchAllRows(supabase, table);
                } catch (e) {
                    // Ako backup bilo koje tabele padne, NE brisemo nista.
                    msg?.("Backup tabele " + table + " nije uspeo — reset je prekinut.", "err");
                    return;
                }
            }
            try {
                await supabase.from("magacin_backup_snapshots").insert({
                    snapshot_type: "manual_pre_reset_magacin",
                    data: backup,
                    created_by: "admin",
                });
            } catch (backupErr) {
                console.warn("Backup snapshot nije upisan:", backupErr);
            }
            const deleteOrder = ["istorija_lokacija_rolni", "formatirane_role", "rezervacije_rolni", "rolne_rezervacije", "plan_rezanja_stavke", "magacin_istorija", "istorija_rolne", "magacin_promene", "magacin"];
            for (const table of deleteOrder) {
                try {
                    const { error } = await supabase.from(table).delete().not("id", "is", null);
                    if (error && !String(error.message || "").includes("does not exist")) throw error;
                } catch (e) {
                    console.warn(`Brisanje tabele ${table} nije uspelo ili tabela ne postoji:`, e);
                    if (table === "magacin") throw e;
                }
            }
            safeWrite(LS_ROLNE, []);
            setRolne([]);
            setHistory([]);
            setSelectedRolls([]);
            msg?.("Reset test podataka magacina je završen. Backup snapshot je napravljen ako tabela postoji.");
            await reload();
        } catch (e) {
            console.error(e);
            msg?.("Reset magacina nije uspeo: " + (e?.message || e), "err");
        }
    }

    function toggleSelected(qr) { setSelectedRolls((prev) => prev.includes(qr) ? prev.filter((x) => x !== qr) : [...prev, qr]); }
    function selectAllFiltered() { setSelectedRolls((prev) => Array.from(new Set([...prev, ...filteredRolls.map((r) => r.qr)]))); }
    function clearSelection() { setSelectedRolls([]); }
    function openBulkLabels() {
        const selected = rolne.filter((r) => selectedRolls.includes(r.qr));
        if (selected.length === 0) { msg?.("Izaberi bar jednu rolnu za štampu etiketa", "err"); return; }
        setBulkLabels(selected);
    }
    function printLabels() {
        const root = document.querySelector(".roll-label-print-root");
        const labels = root ? Array.from(root.querySelectorAll(".roll-label-print")).map((el) => el.outerHTML).join("\n") : "";
        if (!labels) { window.print(); return; }
        const printWindow = window.open("", "_blank", "width=520,height=720");
        if (!printWindow) { window.print(); return; }
        printWindow.document.open();
        printWindow.document.write(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>QR etikete rolni</title>
  <style>
    @page { size: 100mm 140mm; margin: 0; }
    html, body {
      margin: 0 !important;
      padding: 0 !important;
      width: 100mm !important;
      background: #fff !important;
      font-family: Arial, sans-serif;
    }
    * { box-sizing: border-box !important; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    .roll-label-print {
      width: 100mm !important;
      height: 140mm !important;
      margin: 0 !important;
      padding: 5mm !important;
      border: none !important;
      border-radius: 0 !important;
      box-shadow: none !important;
      overflow: hidden !important;
      page-break-after: always !important;
      break-after: page !important;
      background: #fff !important;
    }
    .roll-label-print:last-child {
      page-break-after: auto !important;
      break-after: auto !important;
    }
    @media screen {
      body { padding: 10px !important; background: #e5e7eb !important; }
      .roll-label-print { outline: 1px solid #111827; margin-bottom: 12px !important; }
    }
  </style>
</head>
<body>${labels}</body>
</html>`);
        printWindow.document.close();
        printWindow.focus();
        setTimeout(() => {
            printWindow.print();
            setTimeout(() => printWindow.close(), 400);
        }, 400);
    }
    function setColFilter(key, value) { setColumnFilters((p) => ({ ...p, [key]: value })); }


    async function handlePackingFile(e) {
        const file = e.target.files?.[0];
        if (!file) return;
        const name = file.name.toLowerCase();
        try {
            if (name.endsWith(".xlsx") || name.endsWith(".xls")) {
                const XLSX = await import("xlsx");
                const buf = await file.arrayBuffer();
                const wb = XLSX.read(buf, { type: "array" });
                const ws = wb.Sheets[wb.SheetNames[0]];
                const json = XLSX.utils.sheet_to_json(ws, { defval: "" });
                const rows = json.map(normalizePackingRow).filter((r) => r.vrsta || r.komercijalnaOznaka || r.sirina || r.duzina || r.kg);
                setPackingRows(rows);
                msg?.(`Učitano ${rows.length} redova iz Excel packing liste.`);
            } else if (name.endsWith(".csv") || name.endsWith(".txt")) {
                const text = await file.text();
                setPackingText(text);
                const rows = parseUniversalPackingText(text);
                setPackingRows(rows);
                msg?.(`Učitano ${rows.length} redova iz tekstualne packing liste.`);
            } else if (name.endsWith(".pdf")) {
                let text = await extractPdfTextFromFile(file);
                let rows = parseUniversalPackingText(text);
                // Ako PDF nema čitljiv tekstualni sloj (kockice) ili ništa nije prepoznato -> automatski OCR
                const citljivih = (String(text).match(/[A-Za-z0-9]/g) || []).length;
                if (rows.length === 0 || citljivih < 30) {
                    msg?.("PDF nema čitljiv tekst — pokrećem OCR (čitanje sa slike)…");
                    const ocrText = await extractPdfTextViaOCR(file, (p) => msg?.(`OCR u toku: ${p}%`));
                    const ocrRows = parseUniversalPackingText(ocrText);
                    if (ocrRows.length) { text = ocrText; rows = ocrRows; }
                    else { text = ocrText || text; } // bar prikaži OCR tekst za ručnu ispravku/lepljenje
                }
                setPackingText(text);
                setPackingRows(rows);
                if (rows.length) {
                    msg?.(`PDF pročitan: ${rows.length} rolni prepoznato.`);
                } else {
                    msg?.("PDF pročitan, ali nijedna rolna nije prepoznata. Proveri/ispravi tekst ispod pa klikni „Prepoznaj iz teksta\".", "err");
                }
            } else {
                msg?.("Podržano: Excel .xlsx/.xls, CSV/TXT. Za PDF nalepi tekst ili koristi OCR workflow.", "err");
            }
        } catch (err) {
            msg?.(`Greška kod uvoza packing liste: ${err.message}`, "err");
        }
        e.target.value = "";
    }
    function parseTextPackingList() {
        const rows = parseUniversalPackingText(packingText);
        setPackingRows(rows);
        msg?.(`Prepoznato ${rows.length} redova iz teksta.`);
    }
    async function importPackingRows() {
        if (!packingRows.length) { msg?.("Nema redova za uvoz", "err"); return; }
        let mats = [...materijali];
        let count = 0;
        const importedLocal = [];

        for (const rawRow of packingRows) {
            const matchedMaster = findBestMasterMaterial(rawRow, materialMaster);
            const row = matchedMaster ? {
                ...rawRow,
                vrsta: matchedMaster.vrsta,
                pod_vrsta: matchedMaster.pod_vrsta,
                oznaka_materijala: matchedMaster.oznaka,
                komercijalnaOznaka: matchedMaster.oznaka,
                proizvodjac: matchedMaster.proizvodjac,
                debljina: matchedMaster.debljina,
                koeficijent: matchedMaster.koeficijent,
                gsm: matchedMaster.gsm,
            } : rawRow;

            const activePrice = matchedMaster?.id ? materialPrices[matchedMaster.id]?.cena_kg : null;
            const cenaKg = number(row.cena_kg ?? row.cenaKg ?? activePrice ?? matchedMaster?.cena_kg ?? 0);
            const baseGsm = row.gsm || (row.debljina && row.koeficijent ? row.debljina * row.koeficijent : 0);

            let mat = matchedMaster ? normalizeMaterial({
                id: matchedMaster.id,
                vrsta: matchedMaster.vrsta,
                pod_vrsta: matchedMaster.pod_vrsta,
                oznaka: matchedMaster.oznaka,
                komercijalnaOznaka: materialDisplayName(matchedMaster),
                proizvodjac: matchedMaster.proizvodjac,
                debljina: matchedMaster.debljina,
                koeficijent: matchedMaster.koeficijent,
                gsm: matchedMaster.gsm,
                cenaKg,
                jedinica: matchedMaster.vrsta === "PAPIR" ? "g/m²" : "µ",
            }) : mats.find((m) =>
                String(m.vrsta).toLowerCase() === String(row.vrsta).toLowerCase()
                && String(m.komercijalnaOznaka || m.oznaka || m.oznaka_materijala).toLowerCase() === String(row.komercijalnaOznaka || row.oznaka_materijala).toLowerCase()
                && (!row.debljina || number(m.debljina) === number(row.debljina))
            );

            if (!mat) {
                mat = normalizeMaterial({
                    vrsta: row.vrsta || "Nedefinisano",
                    pod_vrsta: row.pod_vrsta || "",
                    oznaka: cleanOznaka(row.oznaka_materijala || row.komercijalnaOznaka || row.vrsta || "", row.vrsta),
                    oznaka_materijala: cleanOznaka(row.oznaka_materijala || row.komercijalnaOznaka || row.vrsta || "", row.vrsta),
                    komercijalnaOznaka: cleanOznaka(row.oznaka_materijala || row.komercijalnaOznaka || row.vrsta || "Materijal iz packing liste", row.vrsta),
                    proizvodjac: row.proizvodjac || "",
                    debljina: row.debljina,
                    koeficijent: row.koeficijent || coeffByVrsta(row.vrsta),
                    gsm: baseGsm,
                    cenaKg,
                    jedinica: row.vrsta === "PAPIR" ? "g/m²" : "µ",
                });
                mats = [mat, ...mats];
            }

            const gsm = calcGsm(mat) || row.gsm || baseGsm;
            const duzina = row.duzina || (row.kg && row.sirina && gsm ? metersFromKg({ sirinaMm: row.sirina, kg: row.kg, gsm }) : 0);
            const kg = row.kg || (row.duzina && row.sirina && gsm ? kgFromMeters({ sirinaMm: row.sirina, duzinaM: row.duzina, gsm }) : 0);
            const vrednost = round2(kg * cenaKg);
            if (!row.sirina || (!duzina && !kg)) continue;

            const brRolne = await uniqueBrRolne();
            const cleanCode = cleanOznaka(row.oznaka_materijala || mat.oznaka || mat.komercijalnaOznaka, mat.vrsta);
            let item = null;
            try {
                if (!supabase?.__notConfigured) {
                    const { data, error } = await supabase.from("magacin").insert({
                        br_rolne: brRolne,
                        tip: mat.vrsta,
                        vrsta: mat.vrsta,
                        pod_vrsta: row.pod_vrsta || mat.pod_vrsta || null,
                        oznaka_materijala: cleanCode,
                        deb: mat.debljina || row.debljina || 0,
                        sirina: number(row.sirina),
                        metraza: duzina,
                        metraza_ost: duzina,
                        kg_bruto: row.kg_bruto || kg,
                        kg_neto: kg,
                        cena_kg: cenaKg || null,
                        vrednost: vrednost || null,
                        lot: row.lot || null,
                        dobavljac: mat.proizvodjac || row.proizvodjac || null,
                        datum: new Date().toISOString().slice(0, 10),
                        datum_prijema: new Date().toISOString().slice(0, 10),
                        datum_proizvodnje: toIsoDateOrNull(row.datum_proizvodnje),
                        status: "Na stanju",
                        qr_code: brRolne,
                        lokacija: row.lokacija || "Magacin",
                        palet: row.palet || null,
                        napomena: row.napomena || null,
                    }).select("*").single();
                    if (error) throw error;
                    item = mapDbRollToEngine(data);
                    await logHistory({ qr: item.qr, event: "UVOZ PACKING LISTE", opis: `${item.vrsta || ""} ${item.oznaka_materijala || ""} · ${fmt(number(item.duzina), 0)} m / ${fmt(number(item.kg), 2)} kg · lokacija ${item.lokacija || "—"}`, stanje: "Na stanju" });
                }
            } catch (e) {
                console.error(e);
                msg?.(`Supabase uvoz rolne ${brRolne} nije uspeo: ${e?.message || e}`, "err");
            }
            if (!item) {
                item = addWarehouseRoll({
                    qr: brRolne, materijal_id: mat.id, vrsta: mat.vrsta, pod_vrsta: row.pod_vrsta || mat.pod_vrsta || "",
                    oznaka_materijala: cleanCode,
                    materijal: mat.vrsta, komercijalnaOznaka: cleanCode,
                    proizvodjac: mat.proizvodjac || row.proizvodjac,
                    debljina: mat.debljina || row.debljina,
                    koeficijent: mat.koeficijent || row.koeficijent,
                    gsm, sirina: row.sirina, duzina, kg, cenaKg, vrednost, lot: row.lot, lokacija: row.lokacija || "Magacin", datum: row.datum || new Date().toLocaleDateString("sr-RS"), datum_proizvodnje: row.datum_proizvodnje || "", status: "Na stanju",
                    napomena: row.napomena || ""
                }, "UVOZ PACKING LISTE");
            }
            importedLocal.push(item);
            count += 1;
        }

        // Packing lista unosi samo rolne u magacin. Ne puni bazu materijala automatski.
        await reload();
        msg?.(`Uvezeno ${count} rolni iz packing liste.`);
    }
    async function applyDirectLocation(targetMode, location) {
        const loc = String(location || "").trim();
        if (!loc) return;
        const targetRoll = targetMode === "povrat" ? povratRoll : popisRoll;
        if (!targetRoll?.id) {
            msg?.("Prvo skeniraj/pronađi rolnu, pa zatim skeniraj QR lokacije.", "err");
            return;
        }
        const oldLocation = targetRoll.lokacija || "";
        try {
            await persistRollState(targetRoll, { location: loc }, { reload: false });
            try {
                if (!supabase?.__notConfigured) {
                    await supabase.from("istorija_lokacija_rolni").insert({
                        rolna_id: targetRoll.id,
                        br_rolne: targetRoll.br_rolne || targetRoll.qr,
                        stara_lokacija: oldLocation,
                        nova_lokacija: loc,
                        korisnik: reserverName || operater?.ime || "magacioner",
                        napomena: `Promena lokacije QR skeniranjem: ${oldLocation || "—"} → ${loc}`,
                    });
                }
            } catch (histErr) { /* istorija lokacija nije kritična */ }
            setRolne((prev) => prev.map((x) => String(x.id) === String(targetRoll.id) ? { ...x, lokacija: loc } : x));
            if (targetMode === "povrat") { setPovratRoll((r) => r ? { ...r, lokacija: loc } : r); setPovratForm((f) => ({ ...f, lokacija: loc })); }
            else { setPopisRoll((r) => r ? { ...r, lokacija: loc } : r); setPopisForm((f) => ({ ...f, lokacija: loc })); }
            msg?.(`Lokacija postavljena: ${loc}`);
            await reload();
        } catch (e) {
            msg?.("Upis lokacije nije uspeo: " + (e?.message || e), "err");
        }
    }

    async function updateRollLocationByScan(targetMode, parts) {
        const location = buildLocationCode(parts);
        if (!location) return;
        const targetRoll = targetMode === "povrat" ? povratRoll : popisRoll;
        if (!targetRoll?.id) {
            msg?.("Prvo skeniraj/pronađi rolnu, pa zatim skeniraj lokaciju.", "err");
            return;
        }
        const oldLocation = targetRoll.lokacija || "";
        try {
            const finalRoll = await persistRollState(targetRoll, { location }, { reload: false });
            try {
                if (!supabase?.__notConfigured) {
                    await supabase.from("istorija_lokacija_rolni").insert({
                        rolna_id: targetRoll.id,
                        br_rolne: targetRoll.br_rolne || targetRoll.qr,
                        stara_lokacija: oldLocation,
                        nova_lokacija: location,
                        korisnik: operater?.ime || "magacioner",
                        napomena: `Promena lokacije QR skeniranjem: ${oldLocation || "—"} → ${location}`,
                    });
                }
            } catch (histErr) {
                console.warn("Istorija lokacije nije upisana:", histErr);
            }

            await logHistory({
                qr: finalRoll.qr || targetRoll.qr || targetRoll.br_rolne,
                event: "PROMENA LOKACIJE QR",
                opis: `Lokacija promenjena QR skeniranjem: ${oldLocation || "—"} → ${location}`,
                stanje: finalRoll.status || targetRoll.status,
            });

            if (targetMode === "povrat") {
                setPovratRoll(finalRoll);
                setPovratForm((f) => ({ ...f, lokacija: location }));
            } else {
                setPopisRoll(finalRoll);
                setPopisForm((f) => ({ ...f, lokacija: location }));
            }
            msg?.(`Lokacija rolne ${targetRoll.qr || targetRoll.br_rolne} promenjena na ${location}`);
            await reload();
        } catch (e) {
            console.error(e);
            msg?.("Promena lokacije nije uspela: " + (e?.message || e), "err");
        }
    }

    async function handleMobileScan(decodedText) {
        try {
            if (scannerMode === "lokacija") {
                const loc = parseLocationQr(decodedText);
                if (!loc) {
                    msg?.("Ovo nije QR lokacije. Skeniraj MAGACIN / RED / POLICA / POZICIJA QR.", "err");
                    setScannerMode(null);
                    return;
                }
                if (loc.direct) {
                    await applyDirectLocation(locationTarget, loc.value);
                    setLocationParts({ magacin: "", red: "", polica: "", pozicija: "" });
                    setScannerMode(null);
                    return;
                }
                const nextParts = { ...locationParts, [loc.key]: loc.value };
                setLocationParts(nextParts);
                const fullLocation = buildLocationCode(nextParts);
                if (fullLocation) {
                    await updateRollLocationByScan(locationTarget, nextParts);
                    setLocationParts({ magacin: "", red: "", polica: "", pozicija: "" });
                } else {
                    msg?.(`Očitano: ${loc.key} ${loc.value}. Nastavi skeniranje lokacije. ${locationProgressLabel(nextParts)}`);
                }
                setScannerMode(null);
                return;
            }

            const qr = extractQrFromScan(decodedText);
            if (!qr) {
                msg?.("QR kod nije prepoznat", "err");
                setScannerMode(null);
                return;
            }

            const found = await resolveRollByQr(qr);

            if (scannerMode === "povrat") {
                setActiveTab("povrat");
                setPovratQr(qr);
                if (found) {
                    setPovratRoll(found);
                    setPovratForm((f) => ({ ...f, lokacija: found.lokacija || "Magacin" }));
                    await logHistory({ qr: found.qr || qr, event: "QR SKEN TELEFON / POVRAT", opis: `Telefon sken za povrat · lokacija ${found.lokacija || "—"} · stanje ${displayStatus(found.status)}`, stanje: found.status });
                    msg?.(`Skenirana rolna za povrat: ${qr}`);
                } else {
                    msg?.(`Rolna nije pronađena u magacinu: ${qr}`, "err");
                }
            } else if (scannerMode === "rasecanje") {
                setActiveTab("rasecanje");
                setRasecQr(qr);
                if (found) {
                    setRasecRoll(found);
                    setRasecFormati([]);
                    msg?.(`Skenirana matična za rasecanje: ${qr}`);
                } else {
                    msg?.(`Rolna nije pronađena: ${qr}`, "err");
                }
                setScannerMode(null);
                return;
            } else if (scannerMode === "posalji_stamp") {
                setScannerMode(null);
                if (found) { await posaljiStampariju(found); }
                else { msg?.(`Rolna nije pronađena: ${qr}`, "err"); }
                return;
            } else if (scannerMode === "vrati_stamp") {
                setScannerMode(null);
                if (found) { vratiIzStamparije(found); }   // otvara prozor za prečnik + hilzna
                else { msg?.(`Rolna nije pronađena: ${qr}`, "err"); }
                return;
            } else {
                // "popis_pregled" = skeniranje POKRENUTO sa kartice „Pregled popisa" → OSTANI tu (ne skači na tab „Popis").
                setActiveTab(scannerMode === "popis_pregled" ? "pregled_popisa" : "popis");
                setPopisQr(qr);
                if (found) {
                    setPopisRoll(found);
                    setPopisForm({ duzina: found.duzina, kg: found.kg, lokacija: found.lokacija || "" });
                    if (!isRollVisibleOnStock(found)) msg?.(`⚠️ Rolna ${found.qr} NIJE na stanju (status: ${displayStatus(found.status)}). Fizički je imaš — prebroj je, ući će u Excel kao „skenirano, nije na stanju".`, "err");
                    // BRZINA: istorija skena „u pozadini" (ne čekamo upis).
                    logHistory({ qr: found.qr || qr, event: "QR SKEN TELEFON / POPIS", opis: `Telefon sken za popis · lokacija ${found.lokacija || "—"} · stanje ${displayStatus(found.status)}`, stanje: found.status });
                    msg?.(`Skenirana rolna za popis: ${qr}`);
                } else {
                    msg?.(`Rolna nije pronađena u magacinu: ${qr}`, "err");
                }
            }
            setScannerMode(null);
        } catch (e) {
            console.error("Obrada QR skeniranja nije uspela:", e);
            msg?.("Obrada QR skeniranja nije uspela: " + (e?.message || e), "err");
            setScannerMode(null);
        }
    }

    function openMobileScanner(mode) {
        setScannerMode(mode);
        if (mode === "povrat") setActiveTab("povrat");
        else if (mode === "popis") setActiveTab("popis");
    }

    function openLocationScanner(targetMode) {
        setLocationTarget(targetMode || activeTab || "popis");
        setScannerMode("lokacija");
    }

    async function findPopisRoll() {
        const qr = extractQrFromScan(popisQr);
        const found = await resolveRollByQr(qr);
        if (!found) { setPopisRoll(null); msg?.(`Rolna nije pronađena u magacinu: ${qr}`, "err"); return; }
        setPopisRoll(found);
        setPopisForm({ duzina: found.duzina, kg: found.kg, lokacija: found.lokacija || "" });
        if (!isRollVisibleOnStock(found)) msg?.(`⚠️ Rolna ${found.qr} NIJE na stanju (status: ${displayStatus(found.status)}). Ako je fizički imaš, prebroj je — ući će u Excel kao „skenirano, nije na stanju".`, "err");
        await logHistory({ qr: found.qr || qr, event: "QR SKEN / POPIS", opis: `Pronađena rolna za popis · lokacija ${found.lokacija || "—"} · stanje ${displayStatus(found.status)}`, stanje: found.status });
    }
    async function confirmInventoryCount() {
        if (!popisRoll) { msg?.("Prvo skeniraj/pronađi rolnu", "err"); return; }
        const m = number(popisForm.duzina);
        if (!m || m <= 0) { msg?.("Unesi ispravnu stvarnu metražu", "err"); return; }
        const kg = number(popisForm.kg) || estimateKgForMeters(popisRoll, m);
        const updatedLokacija = String(popisForm.lokacija || popisRoll.lokacija || "").trim();
        const qr = String(popisRoll.qr || "");

        try {
            // BRZINA: reload:false — ne povlači ponovo svih 2530 rolni + celu istoriju posle svake potvrde.
            // persistRollState već lokalno ažurira baš tu rolnu (uklj. datum_poslednjeg_popisa), pa napredak
            // popisa odmah skače, a ostali telefoni dobiju izmenu preko realtime pretplate na „magacin".
            const updated = await persistRollState(popisRoll, {
                meters: m,
                kg,
                location: updatedLokacija,
                status: popisRoll.status || "Na stanju",
                napomena: `Popis ${popisSessionId} · ${popisScopeLabel(popisScope)}${popisForm.napomena ? " · " + popisForm.napomena : ""}`,
                napomenaAkcija: "Popis",
                popis: true,
            }, { reload: false });

            const countedRow = {
                qr,
                br_rolne: updated.br_rolne || qr,
                vrsta: updated.vrsta,
                oznaka_materijala: rollOznaka(updated),
                sirina: updated.sirina,
                duzina: number(updated.duzina),
                kg: number(updated.kg),
                popisana_lokacija: updated.lokacija || updatedLokacija,
                ocekivana_lokacija: popisRoll.lokacija || "",
                vreme: now(),
                session_id: popisSessionId,
                // SKENIRANO ALI NIJE NA STANJU: rolnu fizički imaš, a u sistemu je skinuta (obrisana/iskorišćena…).
                na_stanju: isRollVisibleOnStock(popisRoll),
                status_pre: displayStatus(popisRoll.status),
            };

            // BRZINA: upis istorije ide „u pozadini" (ne čekamo ga) da potvrda bude trenutna.
            logHistory({
                qr: updated.qr,
                event: "POPIS QR",
                opis: `Popis ${popisScopeLabel(popisScope)}: ${fmt(updated.duzina, 0)} m / ${fmt(updated.kg, 2)} kg · lokacija ${updated.lokacija || updatedLokacija}`,
                stanje: updated.status
            });
            setPopisScanned((prev) => ({ ...prev, [qr]: countedRow }));
            // Optimistički uvećaj zajednički brojač (ako rolna već nije bila popisana u ovoj kampanji) —
            // broj skače istog trena, bez čekanja COUNT-a; sledeći tihi COUNT ga svejedno uskladi.
            try {
                const kStart = Date.parse((popisKampanja && popisKampanja.started_at) || "") || 0;
                const vecPopisana = kStart && Date.parse(popisRoll.datum_poslednjeg_popisa || "") >= kStart;
                if (popisKampanja && !vecPopisana) setPopisBrojac((n) => (typeof n === "number" ? n + 1 : n));
            } catch (e) { /* noop */ }
            setPopisQr("");
            setPopisRoll(null);
            setPopisForm({ duzina: "", kg: "", lokacija: "" });
            msg?.("Popis rolne potvrđen i stanje ažurirano u Supabase.");
        } catch (e) {
            console.error(e);
            msg?.("Popis nije upisan u Supabase: " + (e?.message || e), "err");
        }
    }

    function resetPopisSession() {
        if (!confirm("Započeti novi popis? Napredak trenutnog popisa (šta je prebrojano) počinje iz početka.")) return;
        setPopisSessionId(`POPIS-${new Date().toISOString().slice(0, 10)}-${Date.now().toString().slice(-6)}`);
        setPopisSessionStart(new Date().toISOString());   // od sada se broji „popisano u sesiji"
        setPopisScanned({});
        setPopisQr("");
        setPopisRoll(null);
        setPopisForm({ duzina: "", kg: "", lokacija: "" });
    }

    // v: POKRENI ZAJEDNIČKU AKCIJU POPISA (admin). Svi koji skeniraju broje u istu akciju,
    // traje danima, svi vide isti napredak. Samo jedna aktivna akcija odjednom.
    async function pokreniPopis() {
        if (!isAdmin) { msg?.("Samo admin može da pokrene popis.", "err"); return; }
        if (popisKampanja) { msg?.("Popis je već u toku.", "err"); return; }
        if (!confirm("Pokreni popis za CEO magacin?\n\nSvi koji skeniraju (telefoni, više ljudi) broje u ISTU akciju i vide isti napredak. Traje dok ga ne zatvoriš.")) return;
        setPopisBusy(true);
        try {
            const sid = `POPIS-${new Date().toISOString().slice(0, 10)}-${Date.now().toString().slice(-6)}`;
            const startedAt = new Date().toISOString();
            try { await supabase.from("popis_kampanja").update({ aktivna: false, closed_at: startedAt }).eq("aktivna", true); } catch (e) { }
            const { data, error } = await supabase.from("popis_kampanja")
                .insert([{ session_id: sid, started_at: startedAt, started_by: (operater && (operater.ime || operater.email)) || null, aktivna: true }])
                .select().single();
            if (error) throw error;
            setPopisKampanja(data || { session_id: sid, started_at: startedAt, aktivna: true });
            msg?.("✅ Popis pokrenut — svi mogu da skeniraju. Napredak je zajednički.", "ok");
        } catch (e) {
            msg?.("Popis nije pokrenut: " + (e?.message || e) + " (proveri da postoji tabela „popis_kampanja\")", "err");
        }
        setPopisBusy(false);
    }

    // v: ZATVORI ZAJEDNIČKU AKCIJU (admin) — upiše GLOBALNU istoriju (ceo magacin) i zatvori akciju.
    async function zatvoriPopis() {
        if (!isAdmin) { msg?.("Samo admin može da zatvori popis.", "err"); return; }
        const ocek = popisSviNaStanju.length;
        const prebrojano = popisSvePopisane.length;
        const fali = popisSveNepopisane.length;
        if (!confirm(`Zatvoriti popis?\n\nCeo magacin: prebrojano ${prebrojano}/${ocek}, fali ${fali}.\nUpisuje se u istoriju i akcija se zatvara.`)) return;
        setPopisBusy(true);
        try {
            const ukupnoM = popisSvePopisane.reduce((a, r) => a + (number(r.duzina) || 0), 0);
            const ukupnoKg = popisSvePopisane.reduce((a, r) => a + (number(r.kg) || 0), 0);
            const zapis = {
                session_id: popisSessionId,
                magacin: "Ceo magacin",
                opseg: "SVE",
                datum: new Date().toISOString(),
                magacioner: (operater && (operater.ime || operater.email)) || String(operater || "") || null,
                status: fali > 0 ? "sa_razlikom" : "kompletan",
                broj_ocekivano: ocek,
                broj_prebrojano: prebrojano,
                broj_nedostaje: fali,
                broj_visak: 0,
                ukupno_m: Math.round(ukupnoM),
                ukupno_kg: Math.round(ukupnoKg * 100) / 100,
                nedostajuce_qr: popisSveNepopisane.map((r) => r.qr).filter(Boolean),
                visak_qr: [],
            };
            if (!supabase?.__notConfigured) {
                try { await supabase.from("popis_sesije").insert([zapis]); } catch (e) { }
                const { error } = await supabase.from("popis_kampanja").update({ aktivna: false, closed_at: new Date().toISOString() }).eq("aktivna", true);
                if (error) throw error;
            }
            // Zapamti zatvorenu kampanju kao referencu da izvoz „popisano/nepopisano" radi i posle zatvaranja.
            if (popisKampanja) setPopisZadnja({ ...popisKampanja, aktivna: false, closed_at: new Date().toISOString() });
            setPopisKampanja(null);
            msg?.(fali > 0 ? `Popis zatvoren sa razlikom: fali ${fali} od ${ocek}.` : `✅ Popis zatvoren — sve ${ocek} rolni prebrojane.`, fali > 0 ? "warn" : "ok");
        } catch (e) {
            msg?.("Popis nije zatvoren: " + (e?.message || e), "err");
        }
        setPopisBusy(false);
    }

    // ── ZAVRŠI POPIS — potvrda da je sve čekirano (ili završetak sa evidentiranom razlikom) + istorija ──
    async function zavrsiPopis() {
        const ocek = popisExpectedRolls.length;
        if (!ocek) { msg?.("Nema rolni na stanju u ovom magacinu za popis.", "err"); return; }
        const prebrojano = popisCountedRolls.length;
        const fali = popisMissingRolls.length;
        const visak = popisExtraRows.length;
        let status = "kompletan";
        if (fali > 0) {
            const ok = confirm(`Fali ${fali} ${fali === 1 ? "rolna" : "rolni"} (prebrojano ${prebrojano}/${ocek}).\n\nOK = Završi popis i zabeleži razliku (manjak).\nOtkaži = Nastavi popis (idi doskeniraj).`);
            if (!ok) return;
            status = "sa_razlikom";
        }
        setPopisBusy(true);
        try {
            const ukupnoM = popisCountedRolls.reduce((a, r) => a + (number(r.duzina) || 0), 0);
            const ukupnoKg = popisCountedRolls.reduce((a, r) => a + (number(r.kg) || 0), 0);
            const zapis = {
                session_id: popisSessionId,
                magacin: popisScopeLabel(popisScope),
                opseg: popisScope,
                datum: new Date().toISOString(),
                magacioner: (operater && (operater.ime || operater.email)) || String(operater || "") || null,
                status,                                  // "kompletan" | "sa_razlikom"
                broj_ocekivano: ocek,
                broj_prebrojano: prebrojano,
                broj_nedostaje: fali,
                broj_visak: visak,
                ukupno_m: Math.round(ukupnoM),
                ukupno_kg: Math.round(ukupnoKg * 100) / 100,
                nedostajuce_qr: popisMissingRolls.map((r) => r.qr).filter(Boolean),
                visak_qr: popisExtraRows.map((r) => r.qr).filter(Boolean),
            };
            if (!supabase?.__notConfigured) {
                const { error } = await supabase.from("popis_sesije").insert([zapis]);
                if (error) throw error;
            }
            msg?.(status === "kompletan"
                ? `✅ Popis završen (${popisScopeLabel(popisScope)}) — sve ${ocek} rolni prebrojane.`
                : `Popis završen (${popisScopeLabel(popisScope)}) sa razlikom: fali ${fali}, višak ${visak}.`,
                status === "kompletan" ? "ok" : "warn");
            // nova sesija posle završetka
            setPopisSessionId(`POPIS-${new Date().toISOString().slice(0, 10)}-${Date.now().toString().slice(-6)}`);
            setPopisSessionStart(new Date().toISOString());
            setPopisScanned({});
            setPopisQr(""); setPopisRoll(null); setPopisForm({ duzina: "", kg: "", lokacija: "" });
        } catch (e) {
            msg?.("Popis nije zabeležen: " + (e?.message || e) + ". Proveri da li postoji tabela „popis_sesije\".", "err");
        }
        setPopisBusy(false);
    }

    // ── IZVOZ POPISA U EXCEL — 3 lista: Nedostaje, Višak, Popisano ──
    async function izveziPopisExcel() {
        try {
            const _xl = await import("exceljs");
            const ExcelJS = _xl.default || _xl;
            const wb = new ExcelJS.Workbook();
            const naslovStil = { font: { bold: true, color: { argb: "FFFFFFFF" } }, fill: { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F172A" } } };
            const dodajList = (ime, kolone, redovi) => {
                const ws = wb.addWorksheet(ime);
                ws.columns = kolone.map((k) => ({ header: k.h, key: k.k, width: k.w || 18 }));
                ws.getRow(1).eachCell((c) => { c.font = naslovStil.font; c.fill = naslovStil.fill; });
                redovi.forEach((r) => ws.addRow(r));
            };
            // Debljina rolne: folija µ, papir g/m² (čita se sa rolne — ne menja ništa u popisu)
            const debTxt = (r) => { const d = number(r.deb ?? r.debljina ?? r.gsm); if (!d) return ""; return /papir/i.test(String(r.vrsta || "")) ? (d + " g/m²") : (d + " µ"); };
            const kol = [
                { h: "QR / Br. rolne", k: "qr", w: 22 }, { h: "Vrsta", k: "vrsta", w: 14 },
                { h: "Oznaka", k: "oznaka", w: 14 }, { h: "Širina (mm)", k: "sirina", w: 12 },
                { h: "Metara", k: "m", w: 12 }, { h: "Kg", k: "kg", w: 12 }, { h: "Lokacija", k: "lok", w: 20 },
                { h: "Debljina", k: "deb", w: 12 },
            ];
            dodajList("Nedostaje", kol, popisMissingRolls.map((r) => ({ qr: r.qr, vrsta: r.vrsta, oznaka: rollOznaka(r), sirina: r.sirina, m: Math.round(number(r.duzina)), kg: Math.round(number(r.kg) * 100) / 100, lok: r.lokacija || "", deb: debTxt(r) })));
            dodajList("Visak-pogresna lok", [...kol.slice(0, 4), { h: "Očekivana lok.", k: "ocek", w: 20 }, { h: "Popisana lok.", k: "pop", w: 20 }], popisExtraRows.map((r) => ({ qr: r.qr, vrsta: r.vrsta, oznaka: r.oznaka_materijala, sirina: r.sirina, ocek: r.ocekivana_lokacija || "", pop: r.popisana_lokacija || "" })));
            dodajList("Popisano", kol, popisCountedRolls.map((r) => ({ qr: r.qr, vrsta: r.vrsta, oznaka: rollOznaka(r), sirina: r.sirina, m: Math.round(number(r.duzina)), kg: Math.round(number(r.kg) * 100) / 100, lok: r.lokacija || "", deb: debTxt(r) })));
            // SKENIRANO ALI NIJE NA STANJU — rolne koje fizički imaš, a u sistemu su skinute/obrisane.
            dodajList("Skenirano-NIJE na stanju",
                [...kol.slice(0, 6), { h: "Status u sistemu", k: "st", w: 20 }, { h: "Popisana lok.", k: "lok", w: 20 }],
                popisVanStanja.map((r) => ({ qr: r.qr, vrsta: r.vrsta, oznaka: r.oznaka_materijala, sirina: r.sirina, m: Math.round(number(r.duzina)), kg: Math.round(number(r.kg) * 100) / 100, st: r.status_pre || "nije na stanju", lok: r.popisana_lokacija || "" })));
            const buf = await wb.xlsx.writeBuffer();
            const blob = new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url; a.download = `Popis_${popisScopeLabel(popisScope).replace(/[^\w-]+/g, "_")}_${new Date().toISOString().slice(0, 10)}.xlsx`;
            document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
            msg?.("Izveštaj popisa izvezen u Excel.");
        } catch (e) {
            msg?.("Izvoz nije uspeo (proveri da je instaliran „exceljs“): " + (e?.message || e), "err");
        }
    }

    // v: GLOBALNI izvoz (ceo magacin, zajednička akcija) — Popisano / Nepopisano + Rezime.
    async function izveziPopisGlobalExcel() {
        try {
            const _xl = await import("exceljs");
            const ExcelJS = _xl.default || _xl;
            const wb = new ExcelJS.Workbook();
            const naslovFont = { bold: true, color: { argb: "FFFFFFFF" } };
            const dodajList = (ime, kolone, redovi, boja) => {
                const ws = wb.addWorksheet(ime);
                ws.columns = kolone.map((k) => ({ header: k.h, key: k.k, width: k.w || 18 }));
                ws.getRow(1).eachCell((c) => { c.font = naslovFont; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: boja || "FF0F172A" } }; });
                redovi.forEach((r) => ws.addRow(r));
            };
            // Debljina rolne: folija µ, papir g/m² (čita se sa rolne — ne menja ništa u popisu)
            const debTxt = (r) => { const d = number(r.deb ?? r.debljina ?? r.gsm); if (!d) return ""; return /papir/i.test(String(r.vrsta || "")) ? (d + " g/m²") : (d + " µ"); };
            const kol = [
                { h: "QR / Br. rolne", k: "qr", w: 24 }, { h: "Vrsta", k: "vrsta", w: 14 },
                { h: "Oznaka", k: "oznaka", w: 16 }, { h: "Širina (mm)", k: "sirina", w: 12 },
                { h: "Debljina", k: "deb", w: 12 },
                { h: "Metara", k: "m", w: 12 }, { h: "Kg", k: "kg", w: 12 }, { h: "Lokacija", k: "lok", w: 22 },
                { h: "Datum popisa", k: "dat", w: 20 },
            ];
            const red = (r) => ({ qr: r.qr || r.br_rolne, vrsta: r.vrsta, oznaka: rollOznaka(r), sirina: r.sirina, deb: debTxt(r), m: Math.round(number(r.duzina)), kg: Math.round(number(r.kg) * 100) / 100, lok: r.lokacija || "", dat: (r.datum_poslednjeg_popisa || r.datum_popisa) ? new Date(r.datum_poslednjeg_popisa || r.datum_popisa).toLocaleString("sr-RS") : "" });
            // Rezime
            const sumM = popisSvePopisane.reduce((a, r) => a + (number(r.duzina) || 0), 0);
            const sumKg = popisSvePopisane.reduce((a, r) => a + (number(r.kg) || 0), 0);
            dodajList("Rezime", [{ h: "Stavka", k: "s", w: 28 }, { h: "Vrednost", k: "v", w: 24 }], [
                { s: "Akcija popisa", v: popisSessionId || "" },
                { s: "Pokrenuo", v: (popisRef && popisRef.started_by) || "" },
                { s: "Početak", v: (popisRef && popisRef.started_at) ? new Date(popisRef.started_at).toLocaleString("sr-RS") : "" },
                { s: "Status", v: popisKampanja ? "U TOKU" : "ZATVOREN" },
                { s: "Ukupno rolni na stanju", v: popisSviNaStanju.length },
                { s: "Popisano", v: popisSvePopisane.length },
                { s: "Nepopisano (razlika)", v: popisSveNepopisane.length },
                { s: "Popisano metara", v: Math.round(sumM) },
                { s: "Popisano kg", v: Math.round(sumKg * 100) / 100 },
            ], "FF334155");
            dodajList("Popisano", kol, popisSvePopisane.map(red), "FF16A34A");
            dodajList("Nepopisano (razlika)", kol, popisSveNepopisane.map(red), "FFDC2626");
            const buf = await wb.xlsx.writeBuffer();
            const blob = new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url; a.download = `Popis_ceo_magacin_${new Date().toISOString().slice(0, 10)}.xlsx`;
            document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
            msg?.("Globalni popis izvezen u Excel (Popisano / Nepopisano / Rezime).");
        } catch (e) {
            msg?.("Izvoz nije uspeo (proveri da je instaliran „exceljs“): " + (e?.message || e), "err");
        }
    }


    const card = { background: "#fff", border: "1px solid #e2e8f0", borderRadius: 16, padding: 18, boxShadow: "0 8px 24px rgba(15,23,42,0.05)" };
    const input = { width: "100%", padding: "10px 11px", borderRadius: 10, border: "1px solid #cbd5e1", boxSizing: "border-box", fontSize: 13 };
    const smallInput = { ...input, padding: "7px 8px", borderRadius: 8, fontSize: 12 };
    const btn = { border: "none", borderRadius: 10, padding: "9px 12px", fontWeight: 900, cursor: "pointer" };
    const lbl = { display: "block", fontSize: 11, fontWeight: 900, color: "#475569", marginBottom: 5, textTransform: "uppercase", letterSpacing: 0.3 };

    const crevoGT = { fontSize: 11, fontWeight: 900, color: "#7c3aed", textTransform: "uppercase", letterSpacing: .5, marginBottom: 9, display: "flex", alignItems: "center", gap: 7 };
    const crevoDot = { width: 6, height: 6, borderRadius: "50%", background: "#7c3aed", display: "inline-block" };
    const crevoGrid = { display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", gap: 11 };
    const rasecView = (
        <div style={card}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
                <div style={{ fontWeight: 950, fontSize: 17 }}>✂️ Rasecanje matične rolne</div>
            </div>
            <div style={{ fontSize: 12, color: "#64748b", marginBottom: 12 }}>Skeniraj matičnu rolnu, dodaj rasečene formate (širina + mera). Svaki dobija nov QR i LOT matične/1, /2… Ostatak matične umanji ili vrati preko Povrata.</div>

            {/* 1 · Skeniraj matičnu */}
            <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
                <input style={{ ...input, flex: 1, minWidth: 160 }} value={rasecQr} onChange={(e) => setRasecQr(e.target.value)} placeholder="QR / broj matične rolne" />
                <button onClick={() => openMobileScanner("rasecanje")} style={{ ...btn, background: "#eef2ff", color: "#4338ca" }}>📷 Skeniraj</button>
                <button onClick={findRasecRoll} style={{ ...btn, background: "#0f766e", color: "#fff" }}>Pronađi</button>
            </div>

            {rasecRoll && (<>
                <div style={{ background: "#f0fdfa", border: "1px solid #99f6e4", borderRadius: 12, padding: 12, marginBottom: 14 }}>
                    <div style={{ fontWeight: 900 }}>Matična: {rasecRoll.qr} · LOT {rasecRoll.lot || "—"}</div>
                    <div style={{ fontSize: 13, color: "#334155", marginTop: 3 }}>{rasecRoll.vrsta} {rasecRoll.oznaka_materijala || ""} · {number(rasecRoll.debljina || rasecRoll.deb)}µ · {fmt(number(rasecRoll.sirina), 0)} mm · <b>{fmt(rolnaUkupnoM(rasecRoll), 0)} m</b></div>
                </div>

                {/* 2 · Rasečeni formati */}
                <div style={{ fontWeight: 900, marginBottom: 8 }}>Rasečene rolne (nastale):</div>
                {rasecFormati.map((f, i) => {
                    const mk = rasecMetriKg(f);
                    return (
                        <div key={i} style={{ border: "1px solid #e2e8f0", borderRadius: 12, padding: 12, marginBottom: 10 }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                                <b style={{ color: "#0f766e" }}>Rolna #{i + 1} · LOT {(rasecRoll.lot || rasecRoll.qr)}/{i + 1}</b>
                                <button onClick={() => ukloniRasecFormat(i)} style={{ ...btn, background: "#fee2e2", color: "#dc2626", padding: "4px 10px" }}>Ukloni</button>
                            </div>
                            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(120px,1fr))", gap: 8 }}>
                                <label><span style={lbl}>Širina (mm)</span><input style={input} type="number" value={f.sirina} onChange={(e) => updRasecFormat(i, { sirina: e.target.value })} placeholder="npr. 1000" /></label>
                                <label><span style={lbl}>Način</span><select style={input} value={f.nacin} onChange={(e) => updRasecFormat(i, { nacin: e.target.value })}><option value="metri">📐 Metri</option><option value="precnik">📏 Prečnik</option><option value="kg">⚖️ Kg</option></select></label>
                                {f.nacin === "metri" && <label><span style={lbl}>Metri</span><input style={input} type="number" value={f.metri} onChange={(e) => updRasecFormat(i, { metri: e.target.value })} placeholder="npr. 1000" /></label>}
                                {f.nacin === "precnik" && <label><span style={lbl}>Prečnik (mm)</span><input style={input} type="number" value={f.precnik} onChange={(e) => updRasecFormat(i, { precnik: e.target.value })} placeholder="npr. 320" /></label>}
                                {f.nacin === "kg" && <label><span style={lbl}>Kg</span><input style={input} type="number" value={f.kg} onChange={(e) => updRasecFormat(i, { kg: e.target.value })} placeholder="npr. 80" /></label>}
                                <label><span style={lbl}>Lokacija</span><input style={input} value={f.lokacija} onChange={(e) => updRasecFormat(i, { lokacija: e.target.value })} /></label>
                            </div>
                            <div style={{ fontSize: 12, color: "#0f766e", fontWeight: 800, marginTop: 6 }}>≈ {fmt(mk.metri, 0)} m · {fmt(mk.kg, 2)} kg</div>
                        </div>
                    );
                })}
                <button onClick={dodajRasecFormat} style={{ ...btn, background: "#dcfce7", color: "#15803d", width: "100%", marginBottom: 12 }}>+ Dodaj rolnu</button>

                {/* 3 · Ostatak */}
                <div style={{ marginBottom: 12 }}>
                    <div style={{ fontWeight: 900, marginBottom: 6 }}>Ostatak matične:</div>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        <button onClick={() => setRasecOstatak("umanji")} style={{ flex: 1, minWidth: 140, padding: 9, borderRadius: 9, fontWeight: 800, cursor: "pointer", border: rasecOstatak === "umanji" ? "2px solid #0f766e" : "1px solid #cbd5e1", background: rasecOstatak === "umanji" ? "#f0fdfa" : "#fff", color: rasecOstatak === "umanji" ? "#0f766e" : "#64748b" }}>Umanji automatski</button>
                        <button onClick={() => setRasecOstatak("povrat")} style={{ flex: 1, minWidth: 140, padding: 9, borderRadius: 9, fontWeight: 800, cursor: "pointer", border: rasecOstatak === "povrat" ? "2px solid #0f766e" : "1px solid #cbd5e1", background: rasecOstatak === "povrat" ? "#f0fdfa" : "#fff", color: rasecOstatak === "povrat" ? "#0f766e" : "#64748b" }}>Vratim po povratu</button>
                    </div>
                    {(() => {
                        const pot = rasecFormati.reduce((s, f) => s + rasecMetriKg(f).metri, 0);
                        const ost = Math.max(0, rolnaUkupnoM(rasecRoll) - pot);
                        return <div style={{ fontSize: 12.5, color: "#334155", marginTop: 8 }}>Potrošeno: <b>{fmt(pot, 0)} m</b> · Ostatak matične: <b>{fmt(ost, 0)} m</b></div>;
                    })()}
                </div>

                <button onClick={confirmRasecanje} style={{ ...btn, background: "#0f766e", color: "#fff", width: "100%", fontSize: 15, padding: 13 }}>✂️ Sačuvaj rasecanje</button>
            </>)}
        </div>
    );

    const crevoView = (
        <div style={card}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 16 }}>
                <div style={{ width: 38, height: 38, borderRadius: 11, background: "#faf5ff", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 20 }}>🧵</div>
                <div><div style={{ fontWeight: 950, fontSize: 17 }}>Polu-rolne / creva — unos merenjem prečnika</div><div style={{ fontSize: 12, color: "#64748b" }}>Uneseš materijal i izmeren prečnik → metraža, kg i razvijena širina se računaju same.</div></div>
                <div style={{ marginLeft: "auto", fontSize: 11, fontWeight: 900, background: "#dcfce7", color: "#15803d", borderRadius: 8, padding: "5px 11px" }}>na stanje</div>
            </div>

            <div style={{ marginBottom: 16 }}>
                <div style={crevoGT}><span style={crevoDot} />1 · Materijal</div>
                <div style={crevoGrid}>
                    <label><span style={lbl}>Vrsta</span><input style={input} list="crevo-vrste" value={crevoForm.vrsta} onChange={(e) => setCrevoForm((f) => ({ ...f, vrsta: e.target.value }))} placeholder="npr. PE" /><datalist id="crevo-vrste">{[...new Set(materialMaster.map((x) => x.vrsta).filter(Boolean))].map((v) => <option key={v} value={v} />)}</datalist></label>
                    <label><span style={lbl}>Pod-vrsta</span><input style={input} list="crevo-podvrste" value={crevoForm.pod_vrsta} onChange={(e) => setCrevoForm((f) => ({ ...f, pod_vrsta: e.target.value }))} placeholder="npr. Transparent" /><datalist id="crevo-podvrste">{[...new Set(materialMaster.filter((x) => !crevoForm.vrsta || String(x.vrsta).toUpperCase() === crevoForm.vrsta.toUpperCase()).map((x) => x.pod_vrsta).filter(Boolean))].map((v) => <option key={v} value={v} />)}</datalist></label>
                    <label><span style={lbl}>Oznaka</span><input style={input} list="crevo-oznake" value={crevoForm.oznaka} onChange={(e) => setCrevoForm((f) => ({ ...f, oznaka: e.target.value }))} placeholder="oznaka" /><datalist id="crevo-oznake">{[...new Set(materialMaster.filter((x) => !crevoForm.vrsta || String(x.vrsta).toUpperCase() === crevoForm.vrsta.toUpperCase()).map((x) => x.oznaka).filter(Boolean))].map((v) => <option key={v} value={v} />)}</datalist></label>
                    <label><span style={lbl}>Debljina (µm)</span><input style={input} type="number" value={crevoForm.debljina} onChange={(e) => setCrevoForm((f) => ({ ...f, debljina: e.target.value }))} placeholder="npr. 35" /></label>
                    <label><span style={lbl}>Dobavljač</span><input style={input} list="crevo-dob" value={crevoForm.dobavljac} onChange={(e) => setCrevoForm((f) => ({ ...f, dobavljac: e.target.value }))} placeholder="npr. Plastchim" /><datalist id="crevo-dob">{[...new Set(rolne.map((x) => x.dobavljac).filter(Boolean))].map((v) => <option key={v} value={v} />)}</datalist></label>
                    <label><span style={lbl}>Cena (€/kg){crevoCalc.baznaCena && !number(crevoForm.cenaKg) ? " · baza " + fmt(crevoCalc.baznaCena, 2) : ""}</span><input style={input} type="number" step="0.01" value={crevoForm.cenaKg} onChange={(e) => setCrevoForm((f) => ({ ...f, cenaKg: e.target.value }))} placeholder={crevoCalc.baznaCena ? String(crevoCalc.baznaCena) : "€/kg"} /></label>
                </div>
            </div>

            <div style={{ marginBottom: 16 }}>
                <div style={crevoGT}><span style={crevoDot} />2 · Merenje rolne / creva</div>
                <div style={{ display: "flex", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
                    <button type="button" onClick={() => setCrevoForm((f) => ({ ...f, nacinUnosa: "precnik" }))} style={{ flex: 1, minWidth: 100, padding: "9px", borderRadius: 9, fontWeight: 900, cursor: "pointer", border: crevoForm.nacinUnosa === "precnik" || (!crevoForm.nacinUnosa) ? "2px solid #0f766e" : "1px solid #cbd5e1", background: crevoForm.nacinUnosa === "precnik" || (!crevoForm.nacinUnosa) ? "#f0fdfa" : "#fff", color: crevoForm.nacinUnosa === "precnik" || (!crevoForm.nacinUnosa) ? "#0f766e" : "#64748b" }}>📏 Preko prečnika</button>
                    <button type="button" onClick={() => setCrevoForm((f) => ({ ...f, nacinUnosa: "kg" }))} style={{ flex: 1, minWidth: 100, padding: "9px", borderRadius: 9, fontWeight: 900, cursor: "pointer", border: crevoForm.nacinUnosa === "kg" ? "2px solid #0f766e" : "1px solid #cbd5e1", background: crevoForm.nacinUnosa === "kg" ? "#f0fdfa" : "#fff", color: crevoForm.nacinUnosa === "kg" ? "#0f766e" : "#64748b" }}>⚖️ Preko kg</button>
                    <button type="button" onClick={() => setCrevoForm((f) => ({ ...f, nacinUnosa: "metri" }))} style={{ flex: 1, minWidth: 100, padding: "9px", borderRadius: 9, fontWeight: 900, cursor: "pointer", border: crevoForm.nacinUnosa === "metri" ? "2px solid #0f766e" : "1px solid #cbd5e1", background: crevoForm.nacinUnosa === "metri" ? "#f0fdfa" : "#fff", color: crevoForm.nacinUnosa === "metri" ? "#0f766e" : "#64748b" }}>📐 Preko metara</button>
                </div>
                <div style={crevoGrid}>
                    <label><span style={lbl}>Spljoštena širina (mm)</span><input style={input} type="number" value={crevoForm.sirina} onChange={(e) => setCrevoForm((f) => ({ ...f, sirina: e.target.value }))} placeholder="npr. 840" /></label>
                    {crevoForm.nacinUnosa === "kg" ? (
                        <label><span style={lbl}>⚖️ Težina (kg) — uneto</span><input style={{ ...input, borderColor: "#0f766e", background: "#f0fdfa", fontWeight: 800 }} type="number" value={crevoForm.kgUnos} onChange={(e) => setCrevoForm((f) => ({ ...f, kgUnos: e.target.value }))} placeholder="npr. 120" /></label>
                    ) : crevoForm.nacinUnosa === "metri" ? (
                        <label><span style={lbl}>📐 Metraža (m) — uneto</span><input style={{ ...input, borderColor: "#0f766e", background: "#f0fdfa", fontWeight: 800 }} type="number" value={crevoForm.mUnos} onChange={(e) => setCrevoForm((f) => ({ ...f, mUnos: e.target.value }))} placeholder="npr. 3000" /></label>
                    ) : (
                        <label><span style={lbl}>Spoljni prečnik (mm) — mereno</span><input style={{ ...input, borderColor: "#0f766e", background: "#f0fdfa", fontWeight: 800 }} type="number" value={crevoForm.precnik} onChange={(e) => setCrevoForm((f) => ({ ...f, precnik: e.target.value }))} placeholder="npr. 320" /></label>
                    )}
                    {(crevoForm.nacinUnosa !== "kg" && crevoForm.nacinUnosa !== "metri") && <label><span style={lbl}>Hilzna</span><select style={input} value={crevoForm.hilzna} onChange={(e) => setCrevoForm((f) => ({ ...f, hilzna: e.target.value }))}><option value="FI76">FI 76</option><option value="FI152">FI 152</option></select></label>}
                    <label><span style={lbl}>⭐ Oblik namotaja</span><select style={{ ...input, borderColor: "#7c3aed", color: "#6d28d9", fontWeight: 900 }} value={crevoForm.oblik} onChange={(e) => setCrevoForm((f) => ({ ...f, oblik: e.target.value }))}><option value="ravna">Ravna folija (×1)</option><option value="crevo">Polu-crevo / crevo (×2)</option><option value="custom">Custom faktor…</option></select></label>
                    {crevoForm.oblik === "custom" && <label><span style={lbl}>Custom faktor</span><input style={input} type="number" value={crevoForm.kCustom} onChange={(e) => setCrevoForm((f) => ({ ...f, kCustom: e.target.value }))} /></label>}
                </div>
                <span style={{ fontSize: 11.5, color: "#7c3aed", background: "#faf5ff", border: "1px solid #e9d5ff", borderRadius: 8, padding: "5px 10px", marginTop: 7, display: "inline-block", fontWeight: 700 }}>Crevo = savijeno → ×2 (razvijena širina i debljina dupli)</span>
            </div>

            <div style={{ marginBottom: 6 }}>
                <div style={crevoGT}><span style={crevoDot} />3 · Skladište</div>
                <div style={crevoGrid}>
                    <label><span style={lbl}>LOT</span><input style={input} value={crevoForm.lot} onChange={(e) => setCrevoForm((f) => ({ ...f, lot: e.target.value }))} placeholder="opciono" /></label>
                    <label><span style={lbl}>Datum proizvodnje</span><input style={input} type="date" value={crevoForm.datum_proizvodnje} onChange={(e) => setCrevoForm((f) => ({ ...f, datum_proizvodnje: e.target.value }))} /></label>
                    <label><span style={lbl}>Lokacija</span><input style={input} value={crevoForm.lokacija} onChange={(e) => setCrevoForm((f) => ({ ...f, lokacija: e.target.value }))} /></label>
                    <label><span style={lbl}>Napomena</span><input style={input} value={crevoForm.napomena} onChange={(e) => setCrevoForm((f) => ({ ...f, napomena: e.target.value }))} placeholder="opciono" /></label>
                </div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", gap: 12, background: "#0f172a", borderRadius: 14, padding: 14, marginTop: 14 }}>
                <div style={{ background: "#15803d", color: "#fff", borderRadius: 11, padding: "12px 14px" }}><div style={{ fontSize: 10, opacity: .85, fontWeight: 800, textTransform: "uppercase" }}>Metraža</div><div style={{ fontSize: 23, fontWeight: 950 }}>≈ {fmt(crevoCalc.meters, 0)} m</div></div>
                <div style={{ background: "#1d4ed8", color: "#fff", borderRadius: 11, padding: "12px 14px" }}><div style={{ fontSize: 10, opacity: .85, fontWeight: 800, textTransform: "uppercase" }}>kg (neto){crevoCalc.gsm ? " · " + fmt(crevoCalc.gsm, 1) + " g/m²" : ""}</div><div style={{ fontSize: 23, fontWeight: 950 }}>≈ {fmt(crevoCalc.kg, 1)} kg</div></div>
                <div style={{ background: "#7c3aed", color: "#fff", borderRadius: 11, padding: "12px 14px" }}><div style={{ fontSize: 10, opacity: .85, fontWeight: 800, textTransform: "uppercase" }}>Razvijena širina (×{crevoCalc.k})</div><div style={{ fontSize: 23, fontWeight: 950 }}>{fmt(crevoCalc.razvijena, 0)} mm</div></div>
                <div style={{ background: "#0e7490", color: "#fff", borderRadius: 11, padding: "12px 14px" }}><div style={{ fontSize: 10, opacity: .85, fontWeight: 800, textTransform: "uppercase" }}>Vrednost{crevoCalc.cenaKg ? " · " + fmt(crevoCalc.cenaKg, 2) + " €/kg" : ""}</div><div style={{ fontSize: 23, fontWeight: 950 }}>≈ {fmt(crevoCalc.vrednost, 2)} €</div></div>
            </div>
            {!crevoCalc.gsm && crevoForm.vrsta && <div style={{ marginTop: 10, fontSize: 12, color: "#92400e", background: "#fffbeb", border: "1px solid #fde68a", borderRadius: 8, padding: "8px 10px", fontWeight: 700 }}>⚠️ Nema gramaže u bazi materijala za ovu kombinaciju — kg može biti 0. Dodaj materijal u „Baza materijala" za tačan kg.</div>}
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 16 }}>
                <button onClick={() => setCrevoForm((f) => ({ ...f, precnik: "", lot: "", napomena: "" }))} style={{ ...btn, background: "#f1f5f9", color: "#334155" }}>Očisti</button>
                <button onClick={dodajCrevo} style={{ ...btn, background: "#16a34a", color: "#fff" }}>✅ Dodaj na stanje</button>
            </div>
        </div>
    );
    const tabBtn = (key) => ({ ...btn, background: activeTab === key ? "#0f172a" : "#f8fafc", color: activeTab === key ? "#fff" : "#334155", border: "1px solid #e2e8f0" });

    async function openRezPopup(r) {
        setRezPopup({ qr: r.qr, id: r.id, total: rolnaUkupnoM(r), rez: rolnaRezM(r), rows: null, loading: true, dod: r.dodeljeno_nalogu || "" });
        try {
            let rows = [];
            if (r.id && supabase && !supabase.__notConfigured) {
                const { data } = await supabase.from("materijal_stavke").select("nalog_ref, alocirano_m, izdato_m, sloj").eq("rolna_id", r.id).order("created_at", { ascending: true });
                rows = data || [];
            }
            setRezPopup({ qr: r.qr, id: r.id, total: rolnaUkupnoM(r), rez: rolnaRezM(r), rows, loading: false, dod: r.dodeljeno_nalogu || "" });
        } catch (e) {
            setRezPopup({ qr: r.qr, id: r.id, total: rolnaUkupnoM(r), rez: rolnaRezM(r), rows: [], loading: false, dod: r.dodeljeno_nalogu || "" });
        }
    }

    // Rezervacije po NALOZIMA za sve rolne na trenutnoj strani — jedan upit, ne po rolni.
    const [rezPoNalogu, setRezPoNalogu] = useState({});   // { rolna_id: [{nalog_ref, alocirano_m, izdato_m}] }
    useEffect(() => {
        const ids = (pagedRolls || []).filter(r => number(r.rezervisano) > 0).map(r => r.id).filter(Boolean);
        if (!ids.length || !supabase || supabase.__notConfigured) { setRezPoNalogu({}); return; }
        let ziv = true;
        (async () => {
            try {
                const { data } = await supabase.from("materijal_stavke")
                    .select("rolna_id, nalog_ref, alocirano_m, izdato_m, status")
                    .in("rolna_id", ids)
                    .in("status", ["rezervisano", "izdato"]);
                if (!ziv) return;
                const m = {};
                (data || []).forEach(x => {
                    if (!x.rolna_id || !x.nalog_ref) return;
                    (m[x.rolna_id] = m[x.rolna_id] || []).push(x);
                });
                setRezPoNalogu(m);
            } catch (e) { if (ziv) setRezPoNalogu({}); }
        })();
        return () => { ziv = false; };
    }, [pagedRolls]);

    function rezBarCell(r) {
        const total = rolnaUkupnoM(r);
        const stx = normalizeStatus(r.status);
        if (stx === "proizvodnja") {
            return (
                <div style={{ minWidth: 150 }}>
                    <span style={{ background: "#faf5ff", color: "#7c3aed", border: "1px solid #e9d5ff", borderRadius: 999, padding: "3px 9px", fontWeight: 900, fontSize: 11, whiteSpace: "nowrap" }}>⚙️ U proizvodnji</span>
                    <div style={{ fontSize: 10.5, color: "#7c3aed", marginTop: 3, fontWeight: 700 }}>{r.lokacija || "WIP"} · {fmt(total, 0)} m</div>
                </div>
            );
        }
        if (stx === "stamparija") {
            return (
                <div style={{ minWidth: 150 }}>
                    <span style={{ background: "#ede9fe", color: "#6d28d9", border: "1px solid #ddd6fe", borderRadius: 999, padding: "3px 9px", fontWeight: 900, fontSize: 11, whiteSpace: "nowrap" }}>🖨️ U štampariji</span>
                    <div style={{ fontSize: 10.5, color: "#6d28d9", marginTop: 3, fontWeight: 700 }}>{fmt(total, 0)} m</div>
                </div>
            );
        }
        if (stx === "vraceno_stamp") {
            return (
                <div style={{ minWidth: 150 }}>
                    <span style={{ background: "#e0f2fe", color: "#0369a1", border: "1px solid #bae6fd", borderRadius: 999, padding: "3px 9px", fontWeight: 900, fontSize: 11, whiteSpace: "nowrap" }}>↩️ Vraćeno iz štamparije</span>
                    <div style={{ fontSize: 10.5, color: "#0369a1", marginTop: 3, fontWeight: 700 }}>{fmt(total, 0)} m</div>
                </div>
            );
        }
        let rez = Math.min(total, rolnaRezM(r));
        if (rez === 0 && normalizeStatus(r.status) === "rezervisana") rez = total; // starija puna rezervacija bez upisanih metara
        const slob = Math.max(0, total - rez);
        const pct = total > 0 ? (rez / total) * 100 : 0;
        const delim = rez > 0 && slob > 0;
        const punoRez = total > 0 && rez >= total - 1;
        const klik = rez > 0;
        const badgeText = delim ? "Delimično" : displayStatus(r.status);
        const badgeColor = delim ? "#a16207" : statusColor(r.status);
        const badgeBg = delim ? "#fef3c7" : statusColor(r.status) + "18";
        return (
            <div style={{ minWidth: 150 }}>
                <span onClick={klik ? () => openRezPopup(r) : undefined} title={klik ? "Klikni za naloge" : undefined}
                    style={{ background: badgeBg, color: badgeColor, borderRadius: 999, padding: "3px 9px", fontWeight: 900, fontSize: 11, cursor: klik ? "pointer" : "default", whiteSpace: "nowrap" }}>{badgeText}{klik ? " ▾" : ""}</span>
                {total > 0 && (
                    <>
                        <div style={{ height: 8, background: "#16a34a", borderRadius: 5, overflow: "hidden", marginTop: 5, display: "flex" }}>
                            <div style={{ height: "100%", width: pct + "%", background: "#f59e0b" }} />
                        </div>
                        <div style={{ fontSize: 10, color: "#64748b", marginTop: 2, fontWeight: 700, whiteSpace: "nowrap" }}>
                            {delim ? <><b style={{ color: "#15803d" }}>{fmt(slob, 0)} slob.</b> · {fmt(rez, 0)} rez.</> : (punoRez ? <>{fmt(rez, 0)} m rezervisano</> : <b style={{ color: "#15803d" }}>{fmt(slob, 0)} m slobodno</b>)}
                        </div>

                        {/* POD KOJIM NALOGOM je rezervisana — i koliko je čiji.
                            Jedna rolna može da služi više naloga; svaki ima svoj red. */}
                        {rez > 0 && (() => {
                            const st = rezPoNalogu[r.id] || [];
                            if (st.length) {
                                return (
                                    <div style={{ marginTop: 4, display: "flex", flexDirection: "column", gap: 2 }}>
                                        {st.slice(0, 3).map((x, i) => (
                                            <div key={i} style={{ fontSize: 10, fontWeight: 800, whiteSpace: "nowrap", color: x.status === "izdato" ? "#7c3aed" : "#a16207" }}>
                                                {x.status === "izdato" ? "📤" : "🔒"} {x.nalog_ref}
                                                <span style={{ color: "#64748b", marginLeft: 5 }}>
                                                    {fmt(number(x.izdato_m) || number(x.alocirano_m), 0)} m
                                                </span>
                                            </div>
                                        ))}
                                        {st.length > 3 && (
                                            <div onClick={() => openRezPopup(r)} style={{ fontSize: 10, fontWeight: 800, color: "#2563eb", cursor: "pointer" }}>
                                                + još {st.length - 3} naloga ▾
                                            </div>
                                        )}
                                    </div>
                                );
                            }
                            // fallback: bar iz kolone dodeljeno_nalogu (ako ledger nema red)
                            const dod = String(r.dodeljeno_nalogu || "").trim();
                            if (!dod) return null;
                            return (
                                <div style={{ fontSize: 10, fontWeight: 800, color: "#a16207", marginTop: 4, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: 190 }} title={dod}>
                                    🔒 {dod}
                                </div>
                            );
                        })()}
                    </>
                )}
            </div>
        );
    }



    const mobileActionBtn = (key, icon, title, subtitle) => ({
        key,
        icon,
        title,
        subtitle,
        active: activeTab === key,
    });

    const MobileShell = () => {
        const magNorm = String(operater?.ime || "").trim().toLowerCase()
            .replace(/đ/g, "dj").replace(/č|ć/g, "c").replace(/š/g, "s").replace(/ž/g, "z")
            .normalize("NFD").replace(/[\u0300-\u036f]/g, "");
        const magEmail = String(operater?.email || "").trim().toLowerCase();
        // „Materijal za naloge" (zeleni prozor) vide imenovani magacioneri I svi magacionerski nalozi
        // (magacin1/2/3@... — po imenu ili mejlu koji sadrži „magacin").
        const magAllowed = ["djordje", "dorde", "bosko", "dejan", "magacin"].some((n) => magNorm.includes(n) || magEmail.includes(n));
        if (activeTab === "materijal_naloge") {
            if (!magAllowed) { setActiveTab("rolne"); return null; }
            return <MaterijalZaNaloge operater={operater} msg={msg} onBack={() => setActiveTab("rolne")} />;
        }
        const mobileActions = [
            mobileActionBtn("popis", "📷", "Skeniraj / popiši", "QR popis rolne"),
            mobileActionBtn("pregled_popisa", "📊", "Pregled popisa", "Popisane / nepopisane"),
            mobileActionBtn("povrat", "↩️", "Povrat u magacin", "Prečnik + hilzna"),
            mobileActionBtn("posalji_stamp", "🖨️", "Poslato u štampariju", "Skeniraj rolnu"),
            mobileActionBtn("vrati_stamp", "🔄", "Vraćeno iz štamparije", "Skeniraj + prečnik"),
            mobileActionBtn("unos", "➕", "Unos rolne", "Ručni unos"),
            mobileActionBtn("creva", "🧵", "Polu-rolne / creva", "Merenje prečnika"),
            mobileActionBtn("rasecanje", "✂️", "Rasecanje matične", "QR + formati /1 /2"),
            mobileActionBtn("rolne", "🎞️", "Stanje", "Lista rolni"),
            mobileActionBtn("narudzbine", "📦", "Narudžbine", "Poručivanje"),
            mobileActionBtn("istorija", "🕘", "Istorija", "Ko je šta radio"),
            mobileActionBtn("istorija_povrata", "↩️", "Istorija povrata", "Vraćene rolne"),
            mobileActionBtn("istorija_popisa", "📋", "Istorija popisa", "Ko je radio popis"),
        ];

        return (
            <div style={{ minHeight: "100vh", background: "#f1f5f9", padding: 12, color: "#0f172a" }}>
                {LabelModal}{BulkModal}{RezModal}{RezManualModal}{OslobodiModal}{StampModal}
                {scannerMode && <MobileCameraScanner mode={scannerMode} onClose={() => setScannerMode(null)} onScan={handleMobileScan} />}
                <div style={{ ...card, padding: 14, marginBottom: 12 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                        <div>
                            <div style={{ fontSize: 22, fontWeight: 950 }}>🏪 Magacin</div>
                            <div style={{ color: "#64748b", fontSize: 13, marginTop: 4 }}>👷 {operater?.ime || "—"}</div>
                        </div>
                        <button onClick={logoutOperater} style={{ ...btn, background: "#fee2e2", color: "#991b1b", fontWeight: 900 }}>Odjava</button>
                    </div>
                    <button onClick={reload} style={{ ...btn, background: "#0f172a", color: "#fff", marginTop: 12, width: "100%" }}>Osveži stanje</button>
                </div>

                {magAllowed && (
                    <button onClick={() => setActiveTab("materijal_naloge")} style={{ width: "100%", textAlign: "left", border: "none", borderRadius: 16, padding: 16, marginBottom: 12, color: "#fff", background: "linear-gradient(135deg,#0f766e,#0d9488)", boxShadow: "0 8px 22px rgba(13,148,136,.3)", cursor: "pointer" }}>
                        <div style={{ fontSize: 28 }}>📋</div>
                        <div style={{ fontSize: 20, fontWeight: 950, marginTop: 6 }}>Materijal za naloge</div>
                        <div style={{ fontSize: 13, opacity: .9, marginTop: 2 }}>Skeniraj rolne koje treba spremiti ›</div>
                    </button>
                )}

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 12 }}>
                    {mobileActions.map((a) => (
                        <button key={a.key} onClick={() => { if (a.key === "povrat" || a.key === "posalji_stamp" || a.key === "vrati_stamp") openMobileScanner(a.key); else { setActiveTab(a.key); if (a.key === "unos") setInputMode("rucno"); } }} style={{
                            border: a.active ? "2px solid #0f172a" : "1px solid #e2e8f0",
                            background: a.active ? "#0f172a" : "#fff",
                            color: a.active ? "#fff" : "#0f172a",
                            borderRadius: 16,
                            padding: 14,
                            textAlign: "left",
                            minHeight: 92,
                            boxShadow: "0 8px 20px rgba(15,23,42,0.06)",
                        }}>
                            <div style={{ fontSize: 26 }}>{a.icon}</div>
                            <div style={{ fontWeight: 950, marginTop: 5 }}>{a.title}</div>
                            <div style={{ fontSize: 12, opacity: 0.78, marginTop: 3 }}>{a.subtitle}</div>
                        </button>
                    ))}
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 12 }}>
                    <div style={{ ...card, padding: 12 }}><div style={{ color: "#64748b", fontSize: 11, fontWeight: 900 }}>Rolni</div><div style={{ fontSize: 22, fontWeight: 950 }}>{stats.total}</div></div>
                    <div style={{ ...card, padding: 12 }}><div style={{ color: "#64748b", fontSize: 11, fontWeight: 900 }}>Na stanju</div><div style={{ fontSize: 22, fontWeight: 950 }}>{stats.dostupna}</div>{stats.delimicno > 0 && <div style={{ fontSize: 10, color: "#d97706", fontWeight: 800 }}>{stats.delimicno} delimično</div>}</div>
                    <div style={{ ...card, padding: 12 }}><div style={{ color: "#64748b", fontSize: 11, fontWeight: 900 }}>Slobodno m</div><div style={{ fontSize: 22, fontWeight: 950, color: "#059669" }}>{Math.round(stats.slobodnoM).toLocaleString("sr-RS")}</div></div>
                </div>

                {activeTab === "popis" && <PopisTab {...{ card, input, btn, lbl, popisQr, setPopisQr, findPopisRoll, popisRoll, popisForm, setPopisForm, confirmInventoryCount, estimateKgForMeters, onOpenScanner: () => openMobileScanner("popis"), onOpenLocationScanner: () => openLocationScanner("popis"), locationParts, popisScope, setPopisScope, popisScopeOptions, popisScopeLabel, popisSessionId, resetPopisSession, popisExpectedRolls, popisCountedRows, popisCountedRolls, popisMissingRolls, popisExtraRows, popisGotovo, popisProcenat, zavrsiPopis, izveziPopisExcel, popisBusy, isAdmin, popisKampanja, pokreniPopis, zatvoriPopis, popisFilter, setPopisFilter, popisPretraga, setPopisPretraga, popisSviNaStanju, popisSvePopisane, popisSveNepopisane, popisGlobalProcenat, popisPopisanoNum, popisUkupnoNum, popisFilterLista, izveziPopisGlobalExcel }} />}
                {activeTab === "pregled_popisa" && <PopisPregledTab {...{ card, input, btn, lbl, isAdmin, popisKampanja, popisBusy, pokreniPopis, zatvoriPopis, popisSvePopisane, popisSviNaStanju, popisSveNepopisane, popisGlobalProcenat, popisPopisanoNum, popisUkupnoNum, izveziPopisGlobalExcel, popisFilter, setPopisFilter, popisPretraga, setPopisPretraga, popisFilterLista, popisQr, setPopisQr, findPopisRoll, popisRoll, popisForm, setPopisForm, confirmInventoryCount, estimateKgForMeters, locationParts, onOpenScanner: () => openMobileScanner("popis_pregled"), onOpenLocationScanner: () => openLocationScanner("popis") }} />}
                {activeTab === "istorija_popisa" && <div style={{ display: "grid", gap: 14 }}><PopisIstorijaCard card={card} btn={btn} /></div>}
                {activeTab === "povrat" && <PovratTab {...{ card, input, btn, lbl, povratQr, setPovratQr, findPovratRoll, povratRoll, povratForm, setPovratForm, estimateMetersFromDiameter, estimateKgForMeters, confirmReturnToWarehouse, onOpenScanner: () => openMobileScanner("povrat"), onOpenLocationScanner: () => openLocationScanner("povrat"), locationParts, povratNalozi, povratNalogRef, setPovratNalogRef }} />}
                {activeTab === "narudzbine" && <NarudzbineTab operater={operater?.ime || operater} msg={msg} materialMaster={materialMaster} />}
                {activeTab === "unos" && (
                    <div style={card}>
                        <div style={{ fontWeight: 950, fontSize: 18, marginBottom: 10 }}>➕ Ručni unos rolne</div>
                        <div style={{ display: "grid", gap: 10 }}>
                            <datalist id="m-vrste">{masterVrste.map((v) => <option key={v} value={v} />)}</datalist>
                            <datalist id="m-podvrste">{masterPodVrste.map((v) => <option key={v} value={v} />)}</datalist>
                            <datalist id="m-oznake">{masterOznake.map((o) => <option key={o} value={o} />)}</datalist>
                            <datalist id="m-debljine">{masterDebljine.map((d) => <option key={d} value={d} />)}</datalist>
                            <datalist id="m-proizvodjaci">{masterProizvodjaci.map((p) => <option key={p} value={p} />)}</datalist>
                            <label><span style={lbl}>Vrsta {selectedMasterMaterial ? "✅ u bazi" : "🆕 nova kombinacija"}</span><input style={input} list="m-vrste" value={materialPick.vrsta} onChange={(e) => setMaterialPick((p) => ({ ...p, vrsta: e.target.value.toUpperCase(), pod_vrsta: "", oznaka: "" }))} placeholder="npr. BOPP" /></label>
                            <label><span style={lbl}>Pod vrsta</span><input style={input} list="m-podvrste" value={materialPick.pod_vrsta || ""} onChange={(e) => setMaterialPick((p) => ({ ...p, pod_vrsta: e.target.value, oznaka: "" }))} placeholder="npr. Transparent" /></label>
                            <label><span style={lbl}>Oznaka</span><input style={input} list="m-oznake" value={materialPick.oznaka || ""} onChange={(e) => setMaterialPick((p) => ({ ...p, oznaka: e.target.value }))} placeholder="npr. FXC" /></label>
                            <label><span style={lbl}>{materialPick.vrsta === "PAPIR" ? "Gramatura" : "Debljina µ"}</span><input style={input} type="number" step="0.01" list="m-debljine" value={materialPick.debljina || ""} onChange={(e) => setMaterialPick((p) => ({ ...p, debljina: Number(e.target.value) }))} /></label>
                            <label><span style={lbl}>Proizvođač</span><input style={input} list="m-proizvodjaci" value={materialPick.proizvodjac || ""} onChange={(e) => setMaterialPick((p) => ({ ...p, proizvodjac: e.target.value }))} placeholder="npr. Plastchim" /></label>
                            {!selectedMasterMaterial && (
                                <div style={{ padding: 10, background: "#fffbeb", border: "1px solid #fde68a", borderRadius: 12 }}>
                                    <div style={{ fontWeight: 900, color: "#92400e", marginBottom: 6, fontSize: 13 }}>Nova kombinacija — nije u bazi. Sačuvaj je da bi mogla na stanje.</div>
                                    <label style={{ display: "block", marginBottom: 8 }}><span style={lbl}>Koeficijent</span><input style={input} type="number" step="0.001" value={materialPick.koeficijent} onChange={(e) => setMaterialPick({ ...materialPick, koeficijent: e.target.value })} placeholder={String(mmKoeficijent(materialPick.vrsta) || "npr. 0.91")} /></label>
                                    <button onClick={() => saveMaterialMaster({ vrsta: materialPick.vrsta, pod_vrsta: materialPick.pod_vrsta, oznaka: materialPick.oznaka, proizvodjac: materialPick.proizvodjac, debljina: materialPick.debljina, koeficijent: number(materialPick.koeficijent) || selectedMat.koeficijent, gsm: liveGsm, cenaKg: materialPick.cenaKg })} disabled={!materialPick.vrsta || !materialPick.pod_vrsta || !materialPick.oznaka || !Number(materialPick.debljina)} style={{ ...btn, background: (materialPick.vrsta && materialPick.pod_vrsta && materialPick.oznaka && Number(materialPick.debljina)) ? "#059669" : "#cbd5e1", color: "#fff", width: "100%" }}>💾 Sačuvaj u bazu</button>
                                </div>
                            )}
                            <label><span style={lbl}>Širina mm</span><input style={input} type="number" value={form.sirina} onChange={(e) => syncFormByMode({ sirina: e.target.value })} /></label>
                            <label><span style={lbl}>Obračun</span><select style={input} value={calcMode} onChange={(e) => setCalcMode(e.target.value)}><option value="m_to_kg">Unos m → kg</option><option value="kg_to_m">Unos kg → m</option><option value="precnik">📐 Po prečniku (nemam m/kg)</option></select></label>
                            {calcMode === "precnik" && (<>
                                <label><span style={lbl}>Spoljni prečnik mm</span><input style={input} type="number" value={precnikForm.spoljniPrecnik} onChange={(e) => syncByDiameter({ spoljniPrecnik: e.target.value })} placeholder="npr. 320" /></label>
                                <label><span style={lbl}>Hilzna (tulac)</span><select style={input} value={precnikForm.hilzna} onChange={(e) => syncByDiameter({ hilzna: e.target.value })}><option value="FI76">FI 76</option><option value="FI152">FI 152</option></select></label>
                            </>)}
                            <label><span style={lbl}>Metara</span><input style={input} type="number" value={form.duzina} readOnly={calcMode === "precnik"} onChange={(e) => syncFormByMode({ duzina: e.target.value })} /></label>
                            <label><span style={lbl}>Kilograma</span><input style={input} type="number" value={form.kg} readOnly={calcMode === "precnik"} onChange={(e) => syncFormByMode({ kg: e.target.value })} /></label>
                            <label><span style={lbl}>LOT</span><input style={input} value={form.lot} onChange={(e) => setForm({ ...form, lot: e.target.value })} /></label>
                            <label><span style={lbl}>Lokacija</span><input style={input} value={form.lokacija} onChange={(e) => setForm({ ...form, lokacija: e.target.value })} placeholder="A-01-A-01" /></label>
                            <label><span style={lbl}>Datum proizvodnje</span><input style={input} type="text" inputMode="numeric" placeholder="DD.MM.GGGG ili GGGG-MM-DD" value={form.datum_proizvodnje} onChange={(e) => setForm({ ...form, datum_proizvodnje: e.target.value })} /></label>
                            <label><span style={lbl}>Napomena</span><input style={input} value={form.napomena} onChange={(e) => setForm({ ...form, napomena: e.target.value })} placeholder="npr. dobavljač, nalog, paleta…" /></label>
                            <div style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 12, padding: 12 }}>
                                <b>Live obračun:</b> {fmt(calcMode === "m_to_kg" ? calculatedKg : number(form.kg), 2)} kg · {fmt(calcMode === "kg_to_m" ? calculatedM : number(form.duzina), 0)} m
                            </div>
                            <button onClick={addRoll} style={{ ...btn, background: "#059669", color: "#fff", padding: 14, fontSize: 15 }}>Dodaj rolnu i QR</button>
                        </div>
                    </div>
                )}
                {activeTab === "rolne" && (
                    <div style={card}>
                        <div style={{ fontWeight: 950, marginBottom: 10 }}>🎞️ Stanje rolni</div>
                        <input style={{ ...input, marginBottom: 10, fontSize: 16 }} value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Pretraga: broj rolne, oznaka, širina, lokacija..." />
                        <div style={{ display: "grid", gap: 8 }}>
                            {pagedRolls.map((r) => (
                                <div key={r.qr || r.id} style={{ border: "1px solid #e2e8f0", borderRadius: 14, padding: 12, background: "#fff" }}>
                                    <div style={{ fontWeight: 950 }}>{r.qr}{crevoLabel(r) && <span style={CREVO_BADGE}>{crevoLabel(r)}</span>}</div>
                                    <div style={{ fontSize: 13, color: "#475569", marginTop: 4 }}>{r.vrsta} · {rollOznaka(r) || "—"} · {r.sirina} mm{r.debljina ? ` · ${r.debljina}${String(r.vrsta).toUpperCase() === "PAPIR" ? "g" : "µ"}` : ""}</div>
                                    <div style={{ fontSize: 13, marginTop: 7 }}><b>Lokacija:</b> {locationLabel(r.lokacija)}</div>
                                    <div style={{ fontSize: 12.5, color: "#0369a1", fontWeight: 800, marginTop: 4 }}>📅 Proizvedeno: {formatDateLabel(r.datum_proizvodnje) || "—"}</div>
                                    <div style={{ display: "flex", justifyContent: "space-between", marginTop: 8, fontSize: 13 }}><span>{fmt(r.duzina, 0)} m</span><span>{fmt(r.kg, 2)} kg</span></div>
                                    <div style={{ marginTop: 8 }}>{rezBarCell(r)}</div>
                                    {String(r.status || "").toLowerCase().includes("rez") ? (
                                        <div style={{ fontSize: 12, color: "#92400e", marginTop: 6, background: "#fffbeb", border: "1px solid #fde68a", borderRadius: 8, padding: "7px 9px" }}>
                                            <div><b>Rezervisano za:</b> {r.dodeljeno_nalogu || r.master_nalog_id || "—"}</div>
                                            {napomenaText(r) && <div style={{ marginTop: 2 }}>📝 {napomenaText(r)}</div>}
                                            {r.rezervisao && <div style={{ marginTop: 2 }}>👤 Rezervisao: {r.rezervisao}</div>}
                                        </div>
                                    ) : (napomenaText(r) && <div style={{ fontSize: 12, color: "#475569", marginTop: 6, background: "#f8fafc", borderRadius: 8, padding: "6px 8px", whiteSpace: "pre-line", lineHeight: 1.5 }}>📝 {napomenaText(r)}</div>)}
                                    <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                                        <button onClick={() => setLabelRoll(r)} style={{ ...btn, background: "#dbeafe", color: "#1d4ed8", flex: 1 }}>QR / Etiketa</button>
                                        <button onClick={() => reserveForMaster(r)} style={{ ...btn, background: "#fef3c7", color: "#92400e", flex: 1 }}>🔒 Rezerviši</button>
                                        {rolnaRezM(r) > 0 && <button onClick={() => oslobodiRez(r)} style={{ ...btn, background: "#dcfce7", color: "#15803d", flex: 1 }}>🔓 Oslobodi</button>}
                                        <button onClick={() => markUsed(r)} style={{ ...btn, background: "#fecaca", color: "#7f1d1d", flex: 1 }}>✓ Iskorišćena</button>
                                        {["dostupna", "rezervisana", "delimicno", "vraceno_stamp", "formatirana"].includes(normalizeStatus(r.status)) && <button onClick={() => posaljiStampariju(r)} style={{ ...btn, background: "#7c3aed", color: "#fff", flex: 1 }}>🖨️ U štampariju</button>}
                                        {normalizeStatus(r.status) === "stamparija" && <button onClick={() => vratiIzStamparije(r)} style={{ ...btn, background: "#0ea5e9", color: "#fff", flex: 1 }}>↩️ Vraćeno</button>}
                                    </div>
                                </div>
                            ))}
                            {filteredRolls.length === 0 && <div style={{ color: "#64748b", padding: 20, textAlign: "center" }}>Nema rolni za prikaz.</div>}
                        </div>
                        <Pager page={rollPageC} pages={rollPages} onGo={setRollPage} info={filteredRolls.length + " rolni" + (filter ? " (filtrirano)" : "") + " · prikaz " + (filteredRolls.length ? (rollPageC - 1) * PER_PAGE + 1 : 0) + "–" + Math.min(rollPageC * PER_PAGE, filteredRolls.length)} />
                    </div>
                )}

                {activeTab === "creva" && crevoView}
                {activeTab === "rasecanje" && rasecView}

                {activeTab === "istorija" && (
                    <div style={card}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}><b>🕘 Istorija rolni</b><button onClick={reload} style={{ ...btn, background: "#e0f2fe", color: "#0369a1" }}>Osveži</button></div>
                        <input value={histSearch} onChange={(e) => setHistSearch(e.target.value)} placeholder="Pretraga cele istorije: broj rolne, događaj, opis, operater, datum…" style={{ ...input, marginBottom: 10 }} />
                        {filteredHistory.length === 0 ? <div style={{ color: "#64748b", padding: 16, textAlign: "center" }}>{histSearch ? "Nema zapisa za tu pretragu." : "Još nema istorije."}</div> :
                            pagedHistory.map((h, i) => (
                                <div key={i} style={{ borderTop: "1px solid #e2e8f0", padding: "10px 0", fontSize: 13 }}>
                                    <div style={{ color: "#64748b" }}>{h.vreme} · <span style={{ color: "#0369a1", fontWeight: 900 }}>👷 {h.operater || "—"}</span></div>
                                    <div style={{ marginTop: 2 }}><b>{h.qr}</b> · {h.event}</div>
                                    <div style={{ color: "#475569" }}>{h.opis}</div>
                                </div>
                            ))}
                        <Pager page={histPageC} pages={histPages} onGo={setHistPage} info={filteredHistory.length + (histSearch ? " nađeno" : " zapisa") + " · prikaz " + (filteredHistory.length ? (histPageC - 1) * PER_PAGE + 1 : 0) + "–" + Math.min(histPageC * PER_PAGE, filteredHistory.length)} />
                    </div>
                )}

                {activeTab === "istorija_povrata" && (
                    <div style={card}>
                        <div style={{ fontWeight: 950, marginBottom: 10 }}>↩️ Istorija povrata</div>
                        <input value={povratSearch} onChange={(e) => setPovratSearch(e.target.value)} placeholder="Pretraga cele istorije povrata: broj rolne, opis, operater, lokacija…" style={{ ...input, marginBottom: 10 }} />
                        {povratHistory.length === 0 ? <div style={{ color: "#64748b", padding: 16, textAlign: "center" }}>Nema povrata{povratSearch ? " za tu pretragu" : ""}.</div> :
                            pagedPovrat.map((h, i) => (
                                <div key={i} style={{ borderTop: "1px solid #e2e8f0", padding: "10px 0", fontSize: 13 }}>
                                    <div style={{ color: "#64748b" }}>{h.vreme} · <span style={{ color: "#0369a1", fontWeight: 900 }}>👷 {h.operater || "—"}</span></div>
                                    <div style={{ marginTop: 2 }}><b>{h.qr}</b> · {h.event}</div>
                                    <div style={{ color: "#475569" }}>{h.opis}</div>
                                </div>
                            ))}
                        <Pager page={povratPageC} pages={povratPages} onGo={setPovratPage} info={povratHistory.length + " povrata"} />
                    </div>
                )}
            </div>
        );
    };

    const PrintCSS = () => (
        <style>{`
      @media print {
        @page { size: 100mm 140mm; margin: 0; }
        html, body { width: 100mm !important; min-width: 100mm !important; height: auto !important; margin: 0 !important; padding: 0 !important; overflow: visible !important; background: #fff !important; }
        body * { visibility: hidden !important; }
        .roll-label-print-root, .roll-label-print-root * { visibility: visible !important; }
        .roll-label-print-root { position: absolute !important; left: 0 !important; top: 0 !important; width: 100mm !important; margin: 0 !important; padding: 0 !important; background: #fff !important; display: block !important; }
        .roll-label-print { width: 100mm !important; height: 140mm !important; margin: 0 !important; padding: 5mm !important; border: none !important; border-radius: 0 !important; box-shadow: none !important; overflow: hidden !important; page-break-after: always !important; break-after: page !important; box-sizing: border-box !important; }
        .roll-label-print:last-child { page-break-after: auto !important; break-after: auto !important; }
        .no-print { display: none !important; }
      }
    `}</style>
    );

    // Prozor: Vraćeno iz štamparije — prečnik + hilzna → preračun metraže/kg (kao povrat).
    // Vraćeno iz štamparije: obračun po prečniku uz +3µm nanosa štampe (deblji namotaj → tačna metraža).
    const NANOS_STAMPE_UM = 3;
    // Vraćanje iz štamparije — obračun po stavci (odštampana=+3µm, čista=bez)
    const stampMetriStavke = (stampRolne || []).map((s) => {
        const nanos = s.tip === "ods" ? 3 : 0;
        const rN = stampModal ? { ...stampModal.roll, debljina: number(stampModal.roll.debljina ?? stampModal.roll.deb) + nanos } : null;
        const m = rN ? estimateMetersFromDiameter(rN, s.precnik, s.hilzna) : 0;
        return { m: Math.round(m), kg: Math.round(estimateKgForMeters(stampModal?.roll || {}, m) * 100) / 100 };
    });
    const stampPoslato = stampModal ? number(stampModal.roll.metraza_ost ?? stampModal.roll.duzina ?? stampModal.roll.metraza) : 0;
    const stampVracenoUk = stampMetriStavke.reduce((a, x) => a + x.m, 0);
    const stampSkart = Math.max(0, Math.round(stampPoslato - stampVracenoUk));
    const StampModal = stampModal ? (
        <div className="no-print" style={{ position: "fixed", inset: 0, zIndex: 9999, background: "rgba(15,23,42,0.72)", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
            <div style={{ background: "#fff", borderRadius: 16, padding: 22, width: 560, maxWidth: "96vw", maxHeight: "92vh", overflowY: "auto" }}>
                <div style={{ fontSize: 18, fontWeight: 900, marginBottom: 4 }}>↩️ Vraćeno iz štamparije</div>
                <div style={{ fontSize: 12.5, color: "#64748b", marginBottom: 12 }}>{stampModal.roll.qr || stampModal.roll.br_rolne} · {stampModal.roll.vrsta} {stampModal.roll.oznaka_materijala || stampModal.roll.oznaka} · {stampModal.roll.sirina} mm · deb {stampModal.roll.deb || stampModal.roll.debljina || "—"}µ</div>

                {stampGotovo ? (
                    <div>
                        <div style={{ background: "#f0fdf4", border: "1px solid #bbf7d0", borderRadius: 10, padding: 14, marginBottom: 14 }}>
                            <div style={{ fontWeight: 900, color: "#15803d", marginBottom: 8 }}>✓ Iz štamparije — nastale odštampane rolne:</div>
                            {stampGotovo.nastale.length === 0 && <div style={{ fontSize: 13, color: "#64748b" }}>Nema odštampanih (sve je ostatak).</div>}
                            {stampGotovo.nastale.map((n, i) => (
                                <div key={i} style={{ display: "flex", justifyContent: "space-between", background: "#fff", border: "1px solid #e2e8f0", borderRadius: 8, padding: "7px 10px", marginBottom: 5, fontSize: 13 }}>
                                    <span><b>{n.br_rolne}</b> · LOT {n.lot} · 📗 odštampana</span>
                                    <span style={{ color: "#64748b" }}>{fmt(n.m, 0)} m · {fmt(n.kg, 2)} kg</span>
                                </div>
                            ))}
                            <div style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 8, padding: "7px 10px", marginTop: 6, fontSize: 13 }}>
                                ⚪ <b>Ostatak na matičnoj</b> ({stampGotovo.matBr}): {fmt(stampGotovo.ostatak, 0)} m → {stampGotovo.ostatak > 0 ? "Na stanju" : "Iskorišćeno"}
                            </div>
                            <div style={{ fontSize: 12.5, color: "#b91c1c", fontWeight: 800, marginTop: 8 }}>Škart u štampariji: {fmt(stampGotovo.skart, 0)} m (zabeleženo)</div>
                            <div style={{ fontSize: 11.5, color: "#64748b", marginTop: 6 }}>Nalepnice: odmah ili kasnije sa računara — pretraži „{stampModal.roll.lot || stampModal.roll.br_rolne}" i klikni „QR / Etiketa" na svakoj.</div>
                        </div>
                        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                            <button onClick={() => { setStampModal(null); setStampGotovo(null); }} style={{ ...btn, background: "#0ea5e9", color: "#fff" }}>Gotovo</button>
                        </div>
                    </div>
                ) : (
                    <div>
                        <div style={{ background: "#faf5ff", border: "1px solid #e9d5ff", borderRadius: 10, padding: "10px 12px", marginBottom: 12, fontSize: 13 }}>Poslato u štampariju: <b style={{ color: "#6d28d9" }}>{fmt(stampPoslato, 0)} m</b></div>
                        {stampRolne.map((s, i) => {
                            const calc = stampMetriStavke[i] || { m: 0, kg: 0 };
                            return (
                                <div key={i} style={{ border: "1px solid #e2e8f0", borderRadius: 10, padding: 12, marginBottom: 8, background: s.tip === "ods" ? "#f0fdf4" : "#f8fafc", position: "relative" }}>
                                    {stampRolne.length > 1 && <button onClick={() => setStampRolne((a) => a.filter((_, k) => k !== i))} style={{ position: "absolute", top: 8, right: 8, background: "#fee2e2", color: "#b91c1c", border: "none", borderRadius: 6, padding: "3px 8px", fontSize: 11, fontWeight: 800, cursor: "pointer" }}>✕</button>}
                                    <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
                                        <button onClick={() => setStampRolne((a) => a.map((x, k) => k === i ? { ...x, tip: "ods" } : x))} style={{ flex: 1, padding: 7, borderRadius: 7, fontWeight: 800, fontSize: 12, cursor: "pointer", border: s.tip === "ods" ? "2px solid #16a34a" : "1px solid #cbd5e1", background: s.tip === "ods" ? "#dcfce7" : "#fff", color: s.tip === "ods" ? "#15803d" : "#94a3b8" }}>📗 Odštampana (za nalog)</button>
                                        <button onClick={() => setStampRolne((a) => a.map((x, k) => k === i ? { ...x, tip: "cis" } : x))} style={{ flex: 1, padding: 7, borderRadius: 7, fontWeight: 800, fontSize: 12, cursor: "pointer", border: s.tip === "cis" ? "2px solid #64748b" : "1px solid #cbd5e1", background: s.tip === "cis" ? "#e2e8f0" : "#fff", color: s.tip === "cis" ? "#334155" : "#94a3b8" }}>⚪ Ostatak (na matičnu → stanje)</button>
                                    </div>
                                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: 10, alignItems: "end" }}>
                                        <div><label style={{ fontSize: 11, fontWeight: 800, color: "#334155", display: "block", marginBottom: 4 }}>Prečnik (mm)</label><input type="number" value={s.precnik} onChange={(e) => setStampRolne((a) => a.map((x, k) => k === i ? { ...x, precnik: e.target.value } : x))} placeholder="npr. 420" style={{ width: "100%", padding: 9, border: "1px solid #cbd5e1", borderRadius: 8, fontSize: 14, boxSizing: "border-box" }} /></div>
                                        <div><label style={{ fontSize: 11, fontWeight: 800, color: "#334155", display: "block", marginBottom: 4 }}>Hilzna</label><select value={s.hilzna} onChange={(e) => setStampRolne((a) => a.map((x, k) => k === i ? { ...x, hilzna: e.target.value } : x))} style={{ width: "100%", padding: 9, border: "1px solid #cbd5e1", borderRadius: 8, fontSize: 14, boxSizing: "border-box" }}><option value="FI76">FI76</option><option value="FI152">FI152</option></select></div>
                                        <div style={{ fontSize: 11, color: "#64748b", paddingBottom: 8 }}>{s.tip === "ods" ? "+3µm" : "bez"}</div>
                                    </div>
                                    <div style={{ background: "#fff", border: "1px dashed #cbd5e1", borderRadius: 8, padding: 7, textAlign: "center", fontWeight: 900, fontSize: 13, marginTop: 8 }}>= {fmt(calc.m, 0)} m · {fmt(calc.kg, 2)} kg</div>
                                </div>
                            );
                        })}
                        <button onClick={() => setStampRolne((a) => [...a, { tip: "cis", precnik: "", hilzna: "FI76" }])} style={{ width: "100%", border: "2px dashed #cbd5e1", background: "#f8fafc", color: "#475569", borderRadius: 10, padding: 10, fontWeight: 800, cursor: "pointer", marginBottom: 12 }}>+ Dodaj vraćenu rolnu</button>

                        <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 10, padding: "10px 14px", marginBottom: 12, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                            <div style={{ fontSize: 12.5 }}><b>Škart u štampariji</b><div style={{ fontSize: 11, color: "#64748b" }}>poslato − vraćeno (beleži se)</div></div>
                            <div style={{ fontSize: 18, fontWeight: 900, color: "#b91c1c" }}>{fmt(stampSkart, 0)} m</div>
                        </div>
                        <div style={{ fontSize: 12, color: "#64748b", marginBottom: 12 }}>Vraćeno ukupno: <b>{fmt(stampVracenoUk, 0)} m</b> · LOT dodeljuje sistem ({stampModal.roll.lot || stampModal.roll.br_rolne}/1, /2…)</div>

                        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                            <button onClick={() => setStampModal(null)} style={{ ...btn, background: "#f1f5f9", color: "#334155" }}>Otkaži</button>
                            <button onClick={potvrdiVracanjeStamp} disabled={!(stampVracenoUk > 0)} style={{ ...btn, background: stampVracenoUk > 0 ? "#0ea5e9" : "#cbd5e1", color: "#fff" }}>✓ Potvrdi vraćanje</button>
                        </div>
                    </div>
                )}
            </div>
        </div>
    ) : null;

    const LabelModal = labelRoll ? (
        <div className="no-print" style={{ position: "fixed", inset: 0, zIndex: 9999, background: "rgba(15,23,42,0.72)", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
            <PrintCSS />
            <div style={{ background: "#fff", borderRadius: 18, padding: 18, width: "min(860px,96vw)", boxShadow: "0 20px 80px rgba(0,0,0,.35)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
                    <div><div style={{ fontSize: 18, fontWeight: 900 }}>QR etiketa rolne · 100×140 mm</div><div style={{ fontSize: 12, color: "#64748b" }}>Optimizovano za Rongta RP400H thermal label printer.</div></div>
                    <div style={{ display: "flex", gap: 8 }}><button onClick={printLabels} style={{ ...btn, background: "#059669", color: "#fff" }}>🖨️ Štampaj etiketu</button><button onClick={() => setLabelRoll(null)} style={{ ...btn, background: "#f1f5f9", color: "#334155" }}>Zatvori</button></div>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "110mm 1fr", gap: 18, alignItems: "start" }}>
                    <div className="roll-label-print-root"><RollLabel roll={labelRoll} /></div>
                    <div style={{ display: "grid", gap: 10 }}>
                        <div style={{ fontWeight: 900 }}>Preview podaci za proveru pre štampe</div>
                        {[`QR: ${labelRoll.qr}`, `Materijal: ${labelRoll.vrsta} · ${labelRoll.komercijalnaOznaka || labelRoll.materijal}`, `Dimenzije: ${labelRoll.sirina} mm · ${fmt(labelRoll.duzina, 0)} m · ${fmt(labelRoll.kg, 2)} kg`, `LOT: ${labelRoll.lot || "—"}`].map((x) => <div key={x} style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 12, padding: 12 }}>{x}</div>)}
                    </div>
                </div>
            </div>
        </div>
    ) : null;

    const RezModal = rezPopup ? (() => {
        const total = rezPopup.total || 0, rez = Math.min(total, rezPopup.rez || 0), slob = Math.max(0, total - rez);
        const rows = rezPopup.rows || [];
        return (
            <div onClick={() => setRezPopup(null)} style={{ position: "fixed", inset: 0, zIndex: 10000, background: "rgba(15,23,42,0.6)", display: "flex", alignItems: "center", justifyContent: "center", padding: 18 }}>
                <div onClick={(e) => e.stopPropagation()} style={{ background: "#fff", borderRadius: 16, padding: 18, width: "min(440px,96vw)", boxShadow: "0 20px 60px rgba(0,0,0,.3)" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
                        <div style={{ fontWeight: 950, fontSize: 16 }}>Rolna {rezPopup.qr} · ko drži metre</div>
                        <button onClick={() => setRezPopup(null)} style={{ ...btn, background: "#f1f5f9", color: "#334155", padding: "6px 12px" }}>Zatvori</button>
                    </div>
                    <div style={{ height: 12, background: "#16a34a", borderRadius: 6, overflow: "hidden", display: "flex", marginBottom: 6 }}>
                        <div style={{ height: "100%", width: (total > 0 ? (rez / total) * 100 : 0) + "%", background: "#f59e0b" }} />
                    </div>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, fontWeight: 800, marginBottom: 12 }}>
                        <span style={{ color: "#15803d" }}>{fmt(slob, 0)} m slobodno</span><span style={{ color: "#a16207" }}>{fmt(rez, 0)} rez. od {fmt(total, 0)}</span>
                    </div>
                    {rezPopup.loading ? <div style={{ color: "#64748b", fontSize: 13, padding: "8px 0" }}>Učitavam…</div> : (
                        rows.length ? (
                            <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                                {rows.map((s, i) => (
                                    <div key={i} style={{ display: "flex", justifyContent: "space-between", gap: 10, background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 9, padding: "8px 11px", fontSize: 13 }}>
                                        <span style={{ fontWeight: 800, color: "#0f172a", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.nalog_ref || "—"}{s.sloj ? <span style={{ color: "#64748b", fontWeight: 600 }}> · sloj {s.sloj}</span> : null}</span>
                                        <span style={{ fontWeight: 900, color: "#2446b8", whiteSpace: "nowrap" }}>{fmt(number(s.alocirano_m), 0)} m{number(s.izdato_m) ? ` · izdato ${fmt(number(s.izdato_m), 0)}` : ""}</span>
                                    </div>
                                ))}
                            </div>
                        ) : (
                            <div style={{ fontSize: 13, color: "#475569", background: "#fffbeb", border: "1px solid #fde68a", borderRadius: 9, padding: "9px 11px" }}>
                                Nema stavki u „materijal_stavke" za ovu rolnu{rezPopup.dod ? <> — dodeljeno nalogu: <b>{rezPopup.dod}</b></> : "."}<br /><span style={{ color: "#64748b", fontSize: 11.5 }}>(starije rezervacije ili rezervacija van templejta.)</span>
                            </div>
                        )
                    )}
                </div>
            </div>
        );
    })() : null;

    const RezManualModal = rezForm ? (() => {
        const r = rezForm.roll;
        const total = rolnaUkupnoM(r);
        const free = rolnaSlobodnoM(r);
        const m = Math.max(0, number(rezForm.metri));
        const previse = m > free;
        return (
            <div onClick={() => setRezForm(null)} style={{ position: "fixed", inset: 0, zIndex: 10001, background: "rgba(15,23,42,0.6)", display: "flex", alignItems: "center", justifyContent: "center", padding: 18 }}>
                <div onClick={(e) => e.stopPropagation()} style={{ background: "#fff", borderRadius: 16, padding: 18, width: "min(440px,96vw)", boxShadow: "0 20px 60px rgba(0,0,0,.3)" }}>
                    <div style={{ fontWeight: 950, fontSize: 16, marginBottom: 2 }}>Ručna rezervacija · {r.qr}</div>
                    <div style={{ fontSize: 12.5, color: "#64748b", marginBottom: 12 }}>{r.vrsta} · {rollOznaka(r) || "—"} · {r.sirina} mm{r.debljina ? ` · ${r.debljina}${String(r.vrsta).toUpperCase() === "PAPIR" ? "g" : "µ"}` : ""} · na rolni {fmt(total, 0)} m · <b style={{ color: "#15803d" }}>slobodno {fmt(free, 0)} m</b></div>
                    <label style={{ display: "block", marginBottom: 10 }}><span style={lbl}>Za koji nalog / proizvod</span><input style={input} value={rezForm.ref} onChange={(e) => setRezForm((p) => ({ ...p, ref: e.target.value }))} placeholder="broj naloga ili naziv" /></label>
                    <label style={{ display: "block", marginBottom: 10 }}><span style={lbl}>Metri za rezervaciju</span><input style={{ ...input, borderColor: previse ? "#dc2626" : "#0f766e", background: previse ? "#fef2f2" : "#f0fdfa", fontWeight: 900 }} type="number" value={rezForm.metri} onChange={(e) => setRezForm((p) => ({ ...p, metri: e.target.value }))} /></label>
                    <div style={{ display: "flex", gap: 7, marginBottom: 10 }}>
                        <button onClick={() => setRezForm((p) => ({ ...p, metri: String(Math.round(free)) }))} style={{ ...btn, background: "#f1f5f9", color: "#334155", fontSize: 12, padding: "7px 10px" }}>Sve slobodno ({fmt(free, 0)} m)</button>
                    </div>
                    {previse && <div style={{ fontSize: 12, color: "#dc2626", fontWeight: 800, marginBottom: 10 }}>⚠ Slobodno je samo {fmt(free, 0)} m.</div>}
                    <label style={{ display: "block", marginBottom: 14 }}><span style={lbl}>Komentar (opciono)</span><input style={input} value={rezForm.napomena} onChange={(e) => setRezForm((p) => ({ ...p, napomena: e.target.value }))} /></label>
                    <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
                        <button onClick={() => setRezForm(null)} style={{ ...btn, background: "#f1f5f9", color: "#334155" }}>Otkaži</button>
                        <button onClick={potvrdiRucnuRez} disabled={previse || m <= 0} style={{ ...btn, background: previse || m <= 0 ? "#cbd5e1" : "#f59e0b", color: "#fff" }}>🔒 Rezerviši {fmt(m, 0)} m</button>
                    </div>
                </div>
            </div>
        );
    })() : null;

    const OslobodiModal = oslForm ? (() => {
        const r = oslForm.roll;
        const total = rolnaUkupnoM(r);
        const rezSada = oslForm.rezSada;
        const m = Math.max(0, number(oslForm.metri));
        const previse = m > rezSada;
        return (
            <div onClick={() => setOslForm(null)} style={{ position: "fixed", inset: 0, zIndex: 10001, background: "rgba(15,23,42,0.6)", display: "flex", alignItems: "center", justifyContent: "center", padding: 18 }}>
                <div onClick={(e) => e.stopPropagation()} style={{ background: "#fff", borderRadius: 16, padding: 18, width: "min(420px,96vw)", boxShadow: "0 20px 60px rgba(0,0,0,.3)" }}>
                    <div style={{ fontWeight: 950, fontSize: 16, marginBottom: 2 }}>Oslobodi rezervaciju · {r.qr}</div>
                    <div style={{ fontSize: 12.5, color: "#64748b", marginBottom: 12 }}>Rezervisano sada: <b style={{ color: "#a16207" }}>{fmt(rezSada, 0)} m</b> od {fmt(total, 0)} m{r.dodeljeno_nalogu ? <> · nalog: <b>{r.dodeljeno_nalogu}</b></> : ""}</div>
                    <label style={{ display: "block", marginBottom: 10 }}><span style={lbl}>Metri za oslobađanje</span><input style={{ ...input, borderColor: previse ? "#dc2626" : "#16a34a", background: previse ? "#fef2f2" : "#f0fdf4", fontWeight: 900 }} type="number" value={oslForm.metri} onChange={(e) => setOslForm((p) => ({ ...p, metri: e.target.value }))} /></label>
                    <div style={{ display: "flex", gap: 7, marginBottom: 12 }}>
                        <button onClick={() => setOslForm((p) => ({ ...p, metri: String(Math.round(rezSada)) }))} style={{ ...btn, background: "#f1f5f9", color: "#334155", fontSize: 12, padding: "7px 10px" }}>Sve ({fmt(rezSada, 0)} m)</button>
                    </div>
                    {previse && <div style={{ fontSize: 12, color: "#dc2626", fontWeight: 800, marginBottom: 10 }}>⚠ Rezervisano je samo {fmt(rezSada, 0)} m.</div>}
                    <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
                        <button onClick={() => setOslForm(null)} style={{ ...btn, background: "#f1f5f9", color: "#334155" }}>Otkaži</button>
                        <button onClick={potvrdiOslobodi} disabled={m <= 0} style={{ ...btn, background: m <= 0 ? "#cbd5e1" : "#16a34a", color: "#fff" }}>🔓 Oslobodi {fmt(Math.min(m, rezSada), 0)} m</button>
                    </div>
                </div>
            </div>
        );
    })() : null;

    const BulkModal = bulkLabels.length ? (
        <div className="no-print" style={{ position: "fixed", inset: 0, zIndex: 9999, background: "rgba(15,23,42,0.72)", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
            <PrintCSS />
            <div style={{ background: "#fff", borderRadius: 18, padding: 18, width: "min(980px,96vw)", maxHeight: "92vh", overflow: "auto", boxShadow: "0 20px 80px rgba(0,0,0,.35)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
                    <div><div style={{ fontSize: 18, fontWeight: 900 }}>Bulk QR etikete · {bulkLabels.length} rolni</div><div style={{ fontSize: 12, color: "#64748b" }}>Svaka rolna ide na posebnu etiketu 100×140 mm.</div></div>
                    <div style={{ display: "flex", gap: 8 }}><button onClick={printLabels} style={{ ...btn, background: "#059669", color: "#fff" }}>🖨️ Štampaj sve etikete</button><button onClick={() => setBulkLabels([])} style={{ ...btn, background: "#f1f5f9", color: "#334155" }}>Zatvori</button></div>
                </div>
                <div className="roll-label-print-root" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(100mm, 1fr))", gap: 12 }}>
                    {bulkLabels.map((r) => <RollLabel key={r.qr} roll={r} />)}
                </div>
            </div>
        </div>
    ) : null;

    if (!operater) {
        return (
            <div style={{ minHeight: "100vh", background: "#f1f5f9", display: "flex", alignItems: "center", justifyContent: "center", padding: 16, color: "#0f172a" }}>
                <div style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 16, padding: 22, width: "100%", maxWidth: 360 }}>
                    <div style={{ fontWeight: 950, fontSize: 20, marginBottom: 4 }}>🏭 Prijava magacionera</div>
                    <div style={{ color: "#64748b", fontSize: 13, marginBottom: 16 }}>Uloguj se da bi se u istoriji videlo ko šta radi u magacinu.</div>
                    <label style={{ display: "block", marginBottom: 10 }}><span style={lbl}>Email</span><input style={input} type="email" autoComplete="username" value={loginForm.email} onChange={(e) => setLoginForm({ ...loginForm, email: e.target.value })} /></label>
                    <label style={{ display: "block", marginBottom: 16 }}><span style={lbl}>Šifra</span><input style={input} type="password" autoComplete="current-password" value={loginForm.sifra} onChange={(e) => setLoginForm({ ...loginForm, sifra: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") loginOperater(loginForm.email, loginForm.sifra); }} /></label>
                    <button onClick={() => loginOperater(loginForm.email, loginForm.sifra)} style={{ ...btn, background: "#0f172a", color: "#fff", width: "100%", padding: 12 }}>Prijava</button>
                </div>
            </div>
        );
    }

    if (forceMobile) return MobileShell();

    return (
        <div style={{ padding: 22, background: "#f1f5f9", minHeight: "100vh", color: "#0f172a" }}>
            <AIPomoc ekran="Magacin rolni i materijala" kontekst={() => ({ napomena: "Korisnik gleda magacin. Koristi alate za stvarno stanje." })} />
            {LabelModal}{BulkModal}{RezModal}{RezManualModal}{OslobodiModal}{StampModal}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, marginBottom: 16 }}>
                <div><h1 style={{ margin: 0, fontSize: 28, fontWeight: 950 }}>🏭 Magacin Materijala i Rolni PRO</h1><div style={{ color: "#64748b", marginTop: 4 }}>Baza materijala + unos rolni + automatski obračun kg ⇄ m + predlog rolni za nalog + QR etikete 100×140 mm.</div></div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                    <span style={{ fontSize: 13, fontWeight: 900, color: "#0369a1", background: "#e0f2fe", borderRadius: 999, padding: "6px 12px" }}>👷 {operater?.ime || "—"}</span>
                    <button onClick={logoutOperater} style={{ ...btn, background: "#f1f5f9", color: "#334155" }}>Odjava</button>
                    <button onClick={reload} style={{ ...btn, background: "#0f172a", color: "#fff" }}>Osveži</button>
                    {isAdmin && <button onClick={downloadBackup} style={{ ...btn, background: "#dcfce7", color: "#065f46" }}>⬇️ Backup (JSON)</button>}
                    {isAdmin && <button onClick={exportStockCsv} style={{ ...btn, background: "#e0f2fe", color: "#0369a1" }}>⬇️ CSV stanja</button>}
                    {canDelete && <button onClick={() => { if (adminMode) { setAdminMode(false); } else if (confirm("Uključiti admin režim? Omogućava trajno brisanje rolni sa stanja.")) setAdminMode(true); }} style={{ ...btn, background: adminMode ? "#fde68a" : "#f1f5f9", color: adminMode ? "#92400e" : "#334155" }}>{adminMode ? "🔓 Admin: uključen" : "🔒 Admin"}</button>}
                    {isAdmin && <button onClick={resetWarehouseTestData} style={{ ...btn, background: "#fee2e2", color: "#991b1b" }}>Reset test podataka</button>}
                </div>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 16 }}>
                <button onClick={() => setActiveTab("rolne")} style={tabBtn("rolne")}>🎞️ Stanje rolni</button>
                <button onClick={() => setActiveTab("unos")} style={tabBtn("unos")}>➕ Unos rolni</button>
                <button onClick={() => setActiveTab("creva")} style={tabBtn("creva")}>🧵 Polu-rolne / creva</button>
                <button onClick={() => setActiveTab("rasecanje")} style={tabBtn("rasecanje")}>✂️ Rasecanje matične</button>
                <button onClick={() => setActiveTab("materijali")} style={tabBtn("materijali")}>🧱 Baza materijala</button>
                {isAdmin && <button onClick={() => setActiveTab("predlog")} style={tabBtn("predlog")}>🎯 Predlog rolni za nalog</button>}
                <button onClick={() => setActiveTab("narudzbine")} style={tabBtn("narudzbine")}>📦 Narudžbine</button>
                <button onClick={() => setActiveTab("istorija")} style={tabBtn("istorija")}>🕘 Istorija</button>
                <button onClick={() => setActiveTab("istorija_povrata")} style={tabBtn("istorija_povrata")}>↩️ Istorija povrata</button>
                <button onClick={() => setActiveTab("popis")} style={tabBtn("popis")}>📲 Popis (skeniranje)</button>
                <button onClick={() => setActiveTab("pregled_popisa")} style={tabBtn("pregled_popisa")}>📊 Pregled popisa</button>
                <button onClick={() => setActiveTab("istorija_popisa")} style={tabBtn("istorija_popisa")}>📋 Istorija popisa</button>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12, marginBottom: 16 }}>
                {[["📦 Materijala", materialMaster.length || materijali.length], ["🎞️ Ukupno rolni", stats.total], ["📏 Ukupno m", fmt(stats.totalM, 0)], ["⚖️ Ukupno kg", fmt(stats.totalKg, 2)], ["🟢 Na stanju", stats.dostupna], ["🟡 Rezervisano", stats.rezervisana], ["💰 Vrednost magacina", `€ ${fmt(stats.totalValue, 2)}`], ["🔴 Iskorišćeno", (() => { const p = rolne.filter(x => normalizeStatus(x.status) === "potrosena"); const kg = p.reduce((a, x) => { let k = number(x.kg_neto); if (!k) k = number(x.kg_bruto) || number(x.kg); if (!k) { const gsm = number(x.gsm); const sir = number(x.sirina); const m = number(x.metraza ?? x.metraza_ost); if (gsm && sir && m) k = (m * sir * gsm) / 1000000; } return a + k; }, 0); return p.length + " rolni · " + fmt(kg, 0) + " kg"; })()], ["⚠️ Za poručivanje", stats.zaPorucivanje]].map(([a, b]) => {
                    const warn = String(a).includes("Za poručivanje") && Number(b) > 0;
                    return <div key={a} style={{ ...card, ...(warn ? { background: "#fffbeb", border: "1px solid #fcd34d" } : {}) }}><div style={{ color: warn ? "#92400e" : "#64748b", fontSize: 12, fontWeight: 900 }}>{a}</div><div style={{ fontSize: 24, fontWeight: 950, marginTop: 4, ...(warn ? { color: "#b45309" } : {}) }}>{b}</div></div>;
                })}
            </div>

            {stats.zaPorucivanje > 0 && (
                <div style={{ ...card, border: "1px solid #fcd34d", background: "#fffbeb", marginBottom: 16 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10, gap: 8, flexWrap: "wrap" }}>
                        <div style={{ fontWeight: 950, color: "#92400e" }}>⚠️ Za poručivanje ({stats.zaPorucivanje})</div>
                        <div style={{ fontSize: 12, color: "#92400e" }}>Materijali sa stanjem ispod minimalne zalihe (računa se samo roba „Na stanju")</div>
                    </div>
                    <div style={{ overflowX: "auto" }}>
                        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                            <thead><tr style={{ background: "#fef3c7" }}>{["Materijal", "Proizvođač", "Širina", "Na stanju kg", "Minimum kg", "Manjak kg", "Poručeno", "Stiže (KW)", "Stiglo"].map((h) => <th key={h} style={{ padding: 9, textAlign: "left", borderBottom: "1px solid #fcd34d", color: "#92400e" }}>{h}</th>)}</tr></thead>
                            <tbody>{[...stats.ispodMinimuma].sort((a, b) => (porucStatus[porucKljuc(a)]?.stiglo ? 1 : 0) - (porucStatus[porucKljuc(b)]?.stiglo ? 1 : 0)).map((m) => {
                                const ps = porucStatus[porucKljuc(m)] || {};
                                // Red OSTAJE vidljiv i kad je „stiglo" čekirano (zeleno, blago zasenčeno,
                                // na dnu) — da čekiranje stoji i vidi se, umesto da nestane.
                                const rowBg = ps.stiglo ? "#f0fdf4" : (ps.poruceno ? "#fffbeb" : "#fef2f2");
                                return <tr key={m.id} style={{ borderBottom: "1px solid #fde68a", background: rowBg, opacity: ps.stiglo ? 0.72 : 1 }}>
                                    <td style={{ padding: 9 }}><b>{materialDisplayName(m)}</b> {ps.stiglo ? <span style={{ fontSize: 10, fontWeight: 900, color: "#15803d", background: "#dcfce7", padding: "2px 7px", borderRadius: 999 }}>✓ stiglo</span> : ps.poruceno ? <span style={{ fontSize: 10, fontWeight: 900, color: "#a16207", background: "#fef9c3", padding: "2px 7px", borderRadius: 999 }}>✓ poručeno</span> : <span style={{ fontSize: 10, fontWeight: 900, color: "#b91c1c", background: "#fee2e2", padding: "2px 7px", borderRadius: 999 }}>✗ fali</span>}</td>
                                    <td style={{ padding: 9 }}>{m.proizvodjac || "—"}</td>
                                    <td style={{ padding: 9 }}>{number(m.sirina) > 0 ? number(m.sirina) + " mm" : "sve"}</td>
                                    <td style={{ padding: 9 }}>{fmt(m.naStanju, 2)}</td>
                                    <td style={{ padding: 9 }}>{fmt(m.minimum, 0)}</td>
                                    <td style={{ padding: 9, color: "#b45309", fontWeight: 900 }}>{fmt(m.manjak, 2)}</td>
                                    <td style={{ padding: 9 }}>
                                        <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 700, cursor: "pointer" }}><input type="checkbox" checked={!!ps.poruceno} onChange={() => togglePoruceno(m)} /> poručeno</label>
                                        {ps.poruceno && ps.ko_poruceno ? <div style={{ fontSize: 10.5, color: "#a16207", fontWeight: 800, marginTop: 3 }}>👤 {ps.ko_poruceno}</div> : null}
                                    </td>
                                    <td style={{ padding: 9 }}><input value={ps.kw || ""} onChange={(e) => setPorucKW(m, e.target.value)} disabled={!ps.poruceno} placeholder="KW 34" style={{ width: 84, padding: "6px 8px", border: "1px solid #cbd5e1", borderRadius: 7, fontWeight: 700, background: ps.poruceno ? "#fff" : "#f1f5f9" }} /></td>
                                    <td style={{ padding: 9 }}><label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 700, cursor: ps.poruceno ? "pointer" : "not-allowed", opacity: ps.poruceno ? 1 : 0.5 }}><input type="checkbox" checked={!!ps.stiglo} disabled={!ps.poruceno} onChange={() => toggleStiglo(m)} /> stiglo</label>{ps.stiglo && ps.ko_stiglo ? <div style={{ fontSize: 10.5, color: "#166534", fontWeight: 800, marginTop: 3 }}>👤 {ps.ko_stiglo}</div> : null}</td>
                                </tr>;
                            })}</tbody>
                        </table>
                    </div>
                </div>
            )}

            {activeTab === "materijali" && <MaterialsTab {...{ card, input, btn, lbl, matFilter, setMatFilter, materialMaster, materialPrices, saveMaterialMaster, deleteMaterialMaster, loadMaterialMaster, materialDropdowns, rolne }} />}

            {activeTab === "narudzbine" && <NarudzbineTab operater={operater?.ime || operater} msg={msg} materialMaster={materialMaster} />}

            {activeTab === "unos" && (
                <div style={{ display: "grid", gap: 14 }}>
                    <div style={{ ...card, display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
                        <div>
                            <div style={{ fontWeight: 950, fontSize: 18 }}>Unos rolni</div>
                            <div style={{ color: "#64748b", fontSize: 12, marginTop: 4 }}>Jedna kartica za ručni unos, packing listu PDF i packing listu Excel.</div>
                        </div>
                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                            <button onClick={() => setInputMode("rucno")} style={{ ...btn, background: inputMode === "rucno" ? "#0f172a" : "#f8fafc", color: inputMode === "rucno" ? "#fff" : "#334155" }}>Ručni unos</button>
                            <button onClick={() => setInputMode("pdf")} style={{ ...btn, background: inputMode === "pdf" ? "#0f172a" : "#f8fafc", color: inputMode === "pdf" ? "#fff" : "#334155" }}>Packing lista PDF</button>
                            <button onClick={() => setInputMode("excel")} style={{ ...btn, background: inputMode === "excel" ? "#0f172a" : "#f8fafc", color: inputMode === "excel" ? "#fff" : "#334155" }}>Packing lista Excel</button>
                            <button onClick={() => setInputMode("kasirano")} style={{ ...btn, background: inputMode === "kasirano" ? "#0f172a" : "#f8fafc", color: inputMode === "kasirano" ? "#fff" : "#334155" }}>🧩 Kaširana (spoj)</button>
                        </div>
                    </div>
                    {inputMode === "rucno" ? (
                        <div style={{ display: "grid", gridTemplateColumns: "1fr", gap: 16 }}>
                            <div style={card}>
                                <div style={{ fontWeight: 950, fontSize: 18, marginBottom: 6 }}>Ručni unos rolne</div><div style={{ color: "#64748b", fontSize: 12, marginBottom: 12 }}>Unos je poređan logikom: vrsta → pod vrsta → oznaka → debljina → dimenzije → m/kg obračun.</div>
                                <div style={{ display: "grid", gap: 10 }}>
                                    <div style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 14, padding: 12 }}>
                                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10, gap: 8 }}>
                                            <div style={{ fontWeight: 950 }}>🧠 Material Master izbor</div>
                                            {selectedMasterMaterial
                                                ? <span style={{ fontSize: 11, fontWeight: 900, color: "#065f46", background: "#d1fae5", border: "1px solid #6ee7b7", borderRadius: 999, padding: "3px 10px" }}>✅ Postoji u bazi</span>
                                                : <span style={{ fontSize: 11, fontWeight: 900, color: "#92400e", background: "#fef3c7", border: "1px solid #fcd34d", borderRadius: 999, padding: "3px 10px" }}>🆕 Nova kombinacija</span>}
                                        </div>
                                        <div style={{ fontSize: 12, color: "#64748b", marginBottom: 10 }}>Biraj iz liste ili otkucaj novu vrednost. Ako kombinacija ne postoji, unesi koeficijent i sačuvaj je u Material master.</div>
                                        <datalist id="dl-vrste">{masterVrste.map((v) => <option key={v} value={v} />)}</datalist>
                                        <datalist id="dl-podvrste">{masterPodVrste.map((v) => <option key={v} value={v} />)}</datalist>
                                        <datalist id="dl-oznake">{masterOznake.map((o) => <option key={o} value={o} />)}</datalist>
                                        <datalist id="dl-debljine">{masterDebljine.map((d) => <option key={d} value={d} />)}</datalist>
                                        <datalist id="dl-proizvodjaci">{masterProizvodjaci.map((p) => <option key={p} value={p} />)}</datalist>
                                        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(160px, 1fr))", gap: 10 }}>
                                            <label><span style={lbl}>Vrsta</span><input style={input} list="dl-vrste" value={materialPick.vrsta} onChange={(e) => setMaterialPick((p) => ({ ...p, vrsta: e.target.value.toUpperCase(), pod_vrsta: "", oznaka: "" }))} placeholder="npr. BOPP" /></label>
                                            <label><span style={lbl}>Pod vrsta</span><input style={input} list="dl-podvrste" value={materialPick.pod_vrsta || ""} onChange={(e) => setMaterialPick((p) => ({ ...p, pod_vrsta: e.target.value, oznaka: "" }))} placeholder="npr. Transparent" /></label>
                                            <label><span style={lbl}>Oznaka</span><input style={input} list="dl-oznake" value={materialPick.oznaka || ""} onChange={(e) => setMaterialPick((p) => ({ ...p, oznaka: e.target.value }))} placeholder="npr. FXC" /></label>
                                            <label><span style={lbl}>{materialPick.vrsta === "PAPIR" ? "Gramatura" : "Debljina"}</span><input style={input} type="number" step="0.01" list="dl-debljine" value={materialPick.debljina || ""} onChange={(e) => setMaterialPick((p) => ({ ...p, debljina: Number(e.target.value) }))} placeholder={materialPick.vrsta === "PAPIR" ? "g/m²" : "µ"} /></label>
                                        </div>
                                        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(160px, 1fr))", gap: 10, marginTop: 10 }}>
                                            <label><span style={lbl}>Proizvođač</span><input style={input} list="dl-proizvodjaci" value={materialPick.proizvodjac || ""} onChange={(e) => setMaterialPick({ ...materialPick, proizvodjac: e.target.value })} placeholder="Izaberi ili upiši" /></label>
                                            <label><span style={lbl}>Koeficijent</span><input style={input} type="number" step="0.001" value={materialPick.koeficijent} onChange={(e) => setMaterialPick({ ...materialPick, koeficijent: e.target.value })} placeholder={String(mmKoeficijent(materialPick.vrsta) || "npr. 0.91")} /></label>
                                            <label><span style={lbl}>Cena €/kg</span><input style={input} type="number" value={materialPick.cenaKg} onChange={(e) => setMaterialPick({ ...materialPick, cenaKg: e.target.value })} /></label>
                                        </div>
                                        {!selectedMasterMaterial && (
                                            <div style={{ marginTop: 10, padding: 12, background: "#fffbeb", border: "1px solid #fde68a", borderRadius: 12 }}>
                                                <div style={{ fontWeight: 900, color: "#92400e", marginBottom: 6 }}>Ova kombinacija još nije u Material master bazi</div>
                                                <div style={{ fontSize: 12, color: "#92400e", marginBottom: 10 }}>{materialPick.vrsta || "?"} · {materialPick.pod_vrsta || "?"} · {materialPick.oznaka || "?"} · {materialPick.debljina || "?"}{materialPick.vrsta === "PAPIR" ? " g/m²" : "µ"} — koeficijent <b>{selectedMat.koeficijent || "—"}</b></div>
                                                <button
                                                    onClick={() => saveMaterialMaster({ vrsta: materialPick.vrsta, pod_vrsta: materialPick.pod_vrsta, oznaka: materialPick.oznaka, proizvodjac: materialPick.proizvodjac, debljina: materialPick.debljina, koeficijent: number(materialPick.koeficijent) || selectedMat.koeficijent, gsm: liveGsm, cenaKg: materialPick.cenaKg })}
                                                    disabled={!materialPick.vrsta || !materialPick.pod_vrsta || !materialPick.oznaka || !Number(materialPick.debljina)}
                                                    style={{ ...btn, background: (materialPick.vrsta && materialPick.pod_vrsta && materialPick.oznaka && Number(materialPick.debljina)) ? "#059669" : "#cbd5e1", color: "#fff", width: "100%", padding: 11 }}>
                                                    💾 Sačuvaj novu kombinaciju u Material master
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                    <div style={{ background: "#ecfeff", border: "1px solid #67e8f9", borderRadius: 12, padding: 12, fontSize: 13 }}>
                                        <b>{selectedMat.komercijalnaOznaka}</b><br />
                                        Vrsta: {selectedMat.vrsta} · Pod vrsta: {selectedMat.pod_vrsta || "—"} · Oznaka: {materialPick.oznaka} · Proizvođač: {selectedMat.proizvodjac || "—"} · Koef: {selectedMat.koeficijent || "—"} · g/m²: {fmt(liveGsm, 2)} · Cena: {selectedMat.cenaKg ? `€ ${fmt(selectedMat.cenaKg, 2)}/kg` : "—"}
                                    </div>
                                    <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(160px, 1fr))", gap: 10 }}>
                                        <label><span style={lbl}>Širina rolne mm</span><input style={input} type="number" value={form.sirina} onChange={(e) => syncFormByMode({ sirina: e.target.value })} /></label>
                                        <label><span style={lbl}>Smer obračuna</span><select style={input} value={calcMode} onChange={(e) => setCalcMode(e.target.value)}><option value="m_to_kg">Unos m → računaj kg</option><option value="kg_to_m">Unos kg → računaj m</option><option value="precnik">📐 Po prečniku (nemam m/kg)</option></select></label>
                                        <label><span style={lbl}>Metara</span><input style={input} type="number" value={form.duzina} readOnly={calcMode === "precnik"} onChange={(e) => syncFormByMode({ duzina: e.target.value })} /></label>
                                        <label><span style={lbl}>Kilograma</span><input style={input} type="number" value={form.kg} readOnly={calcMode === "precnik"} onChange={(e) => syncFormByMode({ kg: e.target.value })} /></label>
                                        {calcMode === "precnik" && (<>
                                            <label><span style={lbl}>Spoljni prečnik mm</span><input style={input} type="number" value={precnikForm.spoljniPrecnik} onChange={(e) => syncByDiameter({ spoljniPrecnik: e.target.value })} placeholder="npr. 320" /></label>
                                            <label><span style={lbl}>Hilzna (tulac)</span><select style={input} value={precnikForm.hilzna} onChange={(e) => syncByDiameter({ hilzna: e.target.value })}><option value="FI76">FI 76</option><option value="FI152">FI 152</option></select></label>
                                        </>)}
                                        <label><span style={lbl}>Lot / šarža</span><input style={input} value={form.lot} onChange={(e) => setForm({ ...form, lot: e.target.value })} /></label>
                                        <label><span style={lbl}>Lokacija</span><input style={input} value={form.lokacija} onChange={(e) => setForm({ ...form, lokacija: e.target.value })} /></label>
                                        <label><span style={lbl}>Datum proizvodnje rolne</span><input style={input} type="text" inputMode="numeric" placeholder="DD.MM.GGGG ili GGGG-MM-DD" value={form.datum_proizvodnje} onChange={(e) => setForm({ ...form, datum_proizvodnje: e.target.value })} /></label>
                                        <label style={{ gridColumn: "1 / -1" }}><span style={lbl}>Napomena</span><input style={input} value={form.napomena} onChange={(e) => setForm({ ...form, napomena: e.target.value })} /></label>
                                    </div>
                                    <div style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 12, padding: 12 }}><div style={{ fontWeight: 900 }}>Live obračun</div><div style={{ fontSize: 13, color: "#475569", marginTop: 4 }}>kg = širina(m) × dužina(m) × g/m² / 1000</div><div style={{ marginTop: 8, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}><div><b>{fmt(calcMode === "m_to_kg" ? calculatedKg : number(form.kg), 2)} kg</b></div><div><b>{fmt(calcMode === "kg_to_m" ? calculatedM : number(form.duzina), 0)} m</b></div></div></div>
                                    <button onClick={addRoll} style={{ ...btn, background: "#059669", color: "#fff", padding: "13px" }}>+ Dodaj rolnu i generiši QR</button>
                                </div>
                            </div>
                            <div style={card}><div style={{ fontWeight: 900, marginBottom: 12 }}>Šta se upisuje na rolnu</div><div style={{ display: "grid", gridTemplateColumns: "repeat(5, minmax(140px, 1fr))", gap: 10 }}>{[["Vrsta", selectedMat?.vrsta], ["Oznaka materijala", cleanOznaka(selectedMat?.oznaka || materialPick.oznaka || selectedMat?.komercijalnaOznaka, selectedMat?.vrsta)], ["Pod vrsta", form.pod_vrsta || "—"], ["Proizvođač", selectedMat?.proizvodjac || "—"], ["Debljina", selectedMat?.debljina ? `${selectedMat.debljina} µ` : "—"], ["Širina", `${form.sirina || 0} mm`], ["g/m²", fmt(liveGsm, 2)], ["Metara", fmt(calcMode === "kg_to_m" ? calculatedM : form.duzina, 0)], ["Kilograma", fmt(calcMode === "m_to_kg" ? calculatedKg : form.kg, 2)], ["Datum proizvodnje", form.datum_proizvodnje || "—"]].map(([a, b]) => <div key={a} style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 12, padding: 12 }}><div style={{ color: "#64748b", fontSize: 11, fontWeight: 900 }}>{a}</div><div style={{ fontWeight: 900, marginTop: 3 }}>{b}</div></div>)}</div></div>
                        </div>

                    ) : inputMode === "kasirano" ? (
                        <div style={{ display: "grid", gridTemplateColumns: "1fr", gap: 16 }}>
                            <div style={card}>
                                <div style={{ fontWeight: 950, fontSize: 18, marginBottom: 6 }}>🧩 Kaširana (spojena) rolna</div>
                                <div style={{ color: "#64748b", fontSize: 12, marginBottom: 12 }}>Spoj 2–4 sloja iz Material master baze. Sastav i ukupni g/m² se računaju automatski; kg ide po zbiru slojeva + lepak.</div>
                                <datalist id="kas-vrste">{masterVrste.map((v) => <option key={v} value={v} />)}</datalist>
                                <div style={{ display: "grid", gap: 10 }}>
                                    {kasiranoLayers.map((l, i) => {
                                        const podOpts = kasPodVrste(l.vrsta);
                                        const oznOpts = kasOznake(l.vrsta, l.pod_vrsta);
                                        const debOpts = kasDebljine(l.vrsta, l.pod_vrsta, l.oznaka);
                                        return <div key={i} style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 12, padding: 12 }}>
                                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8, gap: 8 }}>
                                                <div style={{ fontWeight: 900 }}>Sloj {i + 1}</div>
                                                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                                                    <span style={{ fontSize: 12, color: "#0e7490", background: "#ecfeff", border: "1px solid #67e8f9", borderRadius: 8, padding: "3px 8px" }}>{fmt(kasLayerGsm(l), 2)} g/m²</span>
                                                    {kasiranoLayers.length > 2 && <button onClick={() => removeKasLayer(i)} style={{ ...btn, background: "#fee2e2", color: "#991b1b", padding: "4px 10px" }}>Ukloni</button>}
                                                </div>
                                            </div>
                                            <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(130px, 1fr))", gap: 8 }}>
                                                <label><span style={lbl}>Vrsta</span><input style={input} list="kas-vrste" value={l.vrsta} onChange={(e) => setKasLayer(i, { vrsta: e.target.value.toUpperCase(), pod_vrsta: "", oznaka: "" })} /></label>
                                                <label><span style={lbl}>Pod vrsta</span><input style={input} list={`kas-pod-${i}`} value={l.pod_vrsta || ""} onChange={(e) => setKasLayer(i, { pod_vrsta: e.target.value, oznaka: "" })} /><datalist id={`kas-pod-${i}`}>{podOpts.map((v) => <option key={v} value={v} />)}</datalist></label>
                                                <label><span style={lbl}>Oznaka</span><input style={input} list={`kas-ozn-${i}`} value={l.oznaka || ""} onChange={(e) => setKasLayer(i, { oznaka: e.target.value })} /><datalist id={`kas-ozn-${i}`}>{oznOpts.map((v) => <option key={v} value={v} />)}</datalist></label>
                                                <label><span style={lbl}>{String(l.vrsta).toUpperCase() === "PAPIR" ? "Gramatura" : "Debljina µ"}</span><input style={input} type="number" step="0.01" list={`kas-deb-${i}`} value={l.debljina || ""} onChange={(e) => setKasLayer(i, { debljina: Number(e.target.value) })} /><datalist id={`kas-deb-${i}`}>{debOpts.map((d) => <option key={d} value={d} />)}</datalist></label>
                                            </div>
                                        </div>;
                                    })}
                                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }}>
                                        {kasiranoLayers.length < 4 && <button onClick={addKasLayer} style={{ ...btn, background: "#dbeafe", color: "#1d4ed8" }}>+ Dodaj sloj</button>}
                                        <label style={{ flex: "0 0 220px" }}><span style={lbl}>Lepak g/m² po spoju</span><input style={input} type="number" step="0.1" value={kasiranoLepak} onChange={(e) => setKasiranoLepak(e.target.value)} /></label>
                                    </div>
                                    <div style={{ background: "#ecfeff", border: "1px solid #67e8f9", borderRadius: 12, padding: 12, fontSize: 13 }}>
                                        <b>{compositeName || "—"}</b><br />
                                        Slojeva: {kasiranoLayers.length} ({Math.max(0, kasiranoLayers.length - 1)} spoja) · Ukupna debljina: {fmt(compositeDebljina, 2)} µ · Ukupni g/m²: <b>{fmt(compositeGsm, 2)}</b>
                                    </div>
                                    <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(150px, 1fr))", gap: 10 }}>
                                        <label><span style={lbl}>Širina rolne mm</span><input style={input} type="number" value={form.sirina} onChange={(e) => syncKasirano({ sirina: e.target.value })} /></label>
                                        <label><span style={lbl}>Smer obračuna</span><select style={input} value={calcMode} onChange={(e) => setCalcMode(e.target.value)}><option value="m_to_kg">Unos m → računaj kg</option><option value="kg_to_m">Unos kg → računaj m</option><option value="precnik">📐 Po prečniku (nemam m/kg)</option></select></label>
                                        {calcMode === "precnik" && (<>
                                            <label><span style={lbl}>Spoljni prečnik mm</span><input style={input} type="number" value={precnikForm.spoljniPrecnik} onChange={(e) => syncKasiranoPrecnik({ spoljniPrecnik: e.target.value })} placeholder="npr. 320" /></label>
                                            <label><span style={lbl}>Hilzna (tulac)</span><select style={input} value={precnikForm.hilzna} onChange={(e) => syncKasiranoPrecnik({ hilzna: e.target.value })}><option value="FI76">FI 76</option><option value="FI152">FI 152</option></select></label>
                                        </>)}
                                        <label><span style={lbl}>Metara</span><input style={input} type="number" value={form.duzina} readOnly={calcMode === "precnik"} onChange={(e) => syncKasirano({ duzina: e.target.value })} /></label>
                                        <label><span style={lbl}>Kilograma</span><input style={input} type="number" value={form.kg} readOnly={calcMode === "precnik"} onChange={(e) => syncKasirano({ kg: e.target.value })} /></label>
                                        <label><span style={lbl}>Lot / šarža</span><input style={input} value={form.lot} onChange={(e) => setForm({ ...form, lot: e.target.value })} /></label>
                                        <label><span style={lbl}>Lokacija</span><input style={input} value={form.lokacija} onChange={(e) => setForm({ ...form, lokacija: e.target.value })} /></label>
                                        <label><span style={lbl}>Datum proizvodnje</span><input style={input} type="text" inputMode="numeric" placeholder="DD.MM.GGGG ili GGGG-MM-DD" value={form.datum_proizvodnje} onChange={(e) => setForm({ ...form, datum_proizvodnje: e.target.value })} /></label>
                                        <label style={{ gridColumn: "1 / -1" }}><span style={lbl}>Napomena</span><input style={input} value={form.napomena} onChange={(e) => setForm({ ...form, napomena: e.target.value })} /></label>
                                    </div>
                                    <div style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 12, padding: 12 }}><div style={{ fontWeight: 900 }}>Live obračun (spoj)</div><div style={{ fontSize: 13, color: "#475569", marginTop: 4 }}>kg = širina(m) × dužina(m) × (Σ g/m² slojeva + lepak) / 1000</div><div style={{ marginTop: 8, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}><div><b>{fmt(calcMode === "m_to_kg" ? kasiranoKg : number(form.kg), 2)} kg</b></div><div><b>{fmt(calcMode === "kg_to_m" ? kasiranoM : number(form.duzina), 0)} m</b></div></div></div>
                                    <button onClick={addCompositeRoll} style={{ ...btn, background: "#059669", color: "#fff", padding: "13px" }}>+ Dodaj kaširanu rolnu i generiši QR</button>
                                </div>
                            </div>
                            <div style={card}><div style={{ fontWeight: 900, marginBottom: 12 }}>Šta se upisuje na rolnu</div><div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(150px, 1fr))", gap: 10 }}>{[["Vrsta", compositeVrste || "—"], ["Sastav", compositeName || "—"], ["Slojeva", `${kasiranoLayers.length}`], ["Ukupna debljina", `${fmt(compositeDebljina, 2)} µ`], ["Ukupni g/m²", fmt(compositeGsm, 2)], ["Širina", `${form.sirina || 0} mm`], ["Metara", fmt(calcMode === "kg_to_m" ? kasiranoM : form.duzina, 0)], ["Kilograma", fmt(calcMode === "m_to_kg" ? kasiranoKg : form.kg, 2)]].map(([a, b]) => <div key={a} style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 12, padding: 12 }}><div style={{ color: "#64748b", fontSize: 11, fontWeight: 900 }}>{a}</div><div style={{ fontWeight: 900, marginTop: 3 }}>{b}</div></div>)}</div></div>
                        </div>
                    ) : (
                        <ImportPackingTab {...{ card, input, btn, lbl, packingText, setPackingText, packingRows, setPackingRows, handlePackingFile, parseTextPackingList, importPackingRows, inputMode, materialDropdowns, materialMaster }} />
                    )}
                </div>
            )}

            {activeTab === "rolne" && (
                <div style={card}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 12, flexWrap: "wrap" }}>
                        <div><div style={{ fontWeight: 900 }}>Stanje rolni</div><div style={{ fontSize: 12, color: "#64748b" }}>Izabrano: <b>{selectedRolls.length}</b> rolni</div></div>
                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                            <button onClick={selectAllFiltered} style={{ ...btn, background: "#e0f2fe", color: "#0369a1" }}>Izaberi filtrirane</button>
                            <button onClick={clearSelection} style={{ ...btn, background: "#f1f5f9", color: "#334155" }}>Poništi izbor</button>
                            <button onClick={openBulkLabels} style={{ ...btn, background: "#059669", color: "#fff" }}>🖨️ Štampaj izabrane QR etikete</button>
                            {adminMode && isAdmin && <button onClick={deleteAllStockRolls} style={{ ...btn, background: "#991b1b", color: "#fff" }}>🗑️ Obriši sve sa stanja</button>}
                            <input style={{ ...input, maxWidth: 390 }} placeholder="Globalna pretraga (uklj. napomenu/rezervaciju)..." value={filter} onChange={(e) => setFilter(e.target.value)} />
                            <button onClick={() => setNaprMore((v) => !v)} style={{ ...btn, background: naprMore ? "#1d4ed8" : "#eff6ff", color: naprMore ? "#fff" : "#1d4ed8" }}>⚙️ Napredni filter</button>
                        </div>
                    </div>
                    {naprMore && (
                        <div style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 12, padding: 14, margin: "0 0 12px" }}>
                            <div style={{ display: "flex", gap: 14, flexWrap: "wrap", alignItems: "flex-end" }}>
                                {[["vrsta", "Vrsta"], ["pod_vrsta", "Pod vrsta"], ["oznaka", "Oznaka"], ["proizvodjac", "Proizvođač"]].map(([polje, naziv]) => {
                                    const izabrano = multiSel[polje] || [];
                                    const opcije = multiOpcije[polje] || [];
                                    const fq = String(dropQ[polje] || "").toLowerCase();
                                    const filtOpcije = fq ? opcije.filter((v) => String(v).toLowerCase().includes(fq)) : opcije;
                                    const labela = izabrano.length === 0 ? `${naziv}: sve` : izabrano.length === 1 ? `${naziv}: ${izabrano[0]}` : `${naziv}: ${izabrano.length} izabrano`;
                                    return (
                                        <div key={polje} style={{ position: "relative" }}>
                                            <div style={{ fontSize: 11, fontWeight: 800, color: "#334155", marginBottom: 4 }}>{naziv}</div>
                                            <div onClick={(e) => { e.stopPropagation(); setOpenDrop(openDrop === polje ? null : polje); }} style={{ border: izabrano.length ? "1.5px solid #1d4ed8" : "1px solid #cbd5e1", background: "#fff", color: izabrano.length ? "#1d4ed8" : "#475569", borderRadius: 9, padding: "9px 12px", fontSize: 13, fontWeight: 700, cursor: "pointer", minWidth: 155, display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}>
                                                <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{labela}</span><span>▾</span>
                                            </div>
                                            {openDrop === polje && (
                                                <div onClick={(e) => e.stopPropagation()} style={{ position: "absolute", zIndex: 30, top: "100%", left: 0, marginTop: 4, background: "#fff", border: "1px solid #cbd5e1", borderRadius: 10, boxShadow: "0 8px 24px rgba(0,0,0,.12)", minWidth: 210, maxHeight: 260, overflowY: "auto", padding: 6 }}>
                                                    <input autoFocus value={dropQ[polje] || ""} onChange={(e) => setDropQ((q) => ({ ...q, [polje]: e.target.value }))} placeholder="Traži..." style={{ width: "100%", padding: 7, border: "1px solid #e2e8f0", borderRadius: 7, marginBottom: 6, fontSize: 12, boxSizing: "border-box" }} />
                                                    {filtOpcije.length === 0 && <div style={{ color: "#94a3b8", fontSize: 12, padding: 6 }}>nema</div>}
                                                    {filtOpcije.map((val) => {
                                                        const on = izabrano.includes(val);
                                                        return (
                                                            <label key={val} style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 9px", borderRadius: 7, cursor: "pointer", fontSize: 13, background: on ? "#eff6ff" : "transparent" }}>
                                                                <input type="checkbox" checked={on} onChange={() => toggleMulti(polje, val)} style={{ width: 16, height: 16 }} /> {val}
                                                            </label>
                                                        );
                                                    })}
                                                    <div style={{ display: "flex", justifyContent: "space-between", borderTop: "1px solid #eef2f7", marginTop: 4, paddingTop: 6 }}>
                                                        <button onClick={() => setMultiSel((m) => ({ ...m, [polje]: [] }))} style={{ border: "none", background: "none", color: "#1d4ed8", fontWeight: 800, fontSize: 12, cursor: "pointer" }}>Poništi</button>
                                                        <button onClick={() => setOpenDrop(null)} style={{ border: "none", background: "none", color: "#1d4ed8", fontWeight: 800, fontSize: 12, cursor: "pointer" }}>Zatvori</button>
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                                <div><div style={{ fontSize: 11, fontWeight: 800, color: "#334155", marginBottom: 4 }}>Debljina (µ) od–do</div><div style={{ display: "flex", gap: 4 }}><input style={{ ...input, width: 60 }} type="number" value={rangeFilters.debOd} onChange={(e) => setRangeFilters((f) => ({ ...f, debOd: e.target.value }))} placeholder="od" /><input style={{ ...input, width: 60 }} type="number" value={rangeFilters.debDo} onChange={(e) => setRangeFilters((f) => ({ ...f, debDo: e.target.value }))} placeholder="do" /></div></div>
                                <div><div style={{ fontSize: 11, fontWeight: 800, color: "#334155", marginBottom: 4 }}>Širina (mm) od–do</div><div style={{ display: "flex", gap: 4 }}><input style={{ ...input, width: 70 }} type="number" value={rangeFilters.sirOd} onChange={(e) => setRangeFilters((f) => ({ ...f, sirOd: e.target.value }))} placeholder="od" /><input style={{ ...input, width: 70 }} type="number" value={rangeFilters.sirDo} onChange={(e) => setRangeFilters((f) => ({ ...f, sirDo: e.target.value }))} placeholder="do" /></div></div>
                                <div><div style={{ fontSize: 11, fontWeight: 800, color: "#334155", marginBottom: 4 }}>Kg od–do</div><div style={{ display: "flex", gap: 4 }}><input style={{ ...input, width: 60 }} type="number" value={rangeFilters.kgOd} onChange={(e) => setRangeFilters((f) => ({ ...f, kgOd: e.target.value }))} placeholder="od" /><input style={{ ...input, width: 60 }} type="number" value={rangeFilters.kgDo} onChange={(e) => setRangeFilters((f) => ({ ...f, kgDo: e.target.value }))} placeholder="do" /></div></div>
                                <div><div style={{ fontSize: 11, fontWeight: 800, color: "#334155", marginBottom: 4 }}>Metraža od–do</div><div style={{ display: "flex", gap: 4 }}><input style={{ ...input, width: 70 }} type="number" value={rangeFilters.mOd} onChange={(e) => setRangeFilters((f) => ({ ...f, mOd: e.target.value }))} placeholder="od" /><input style={{ ...input, width: 70 }} type="number" value={rangeFilters.mDo} onChange={(e) => setRangeFilters((f) => ({ ...f, mDo: e.target.value }))} placeholder="do" /></div></div>
                                <button onClick={() => { setMultiSel({ vrsta: [], pod_vrsta: [], oznaka: [], proizvodjac: [] }); setRangeFilters({ debOd: "", debDo: "", sirOd: "", sirDo: "", kgOd: "", kgDo: "", mOd: "", mDo: "" }); }} style={{ ...btn, background: "#f1f5f9", color: "#475569" }}>Očisti</button>
                            </div>
                            <div style={{ fontSize: 12, color: "#64748b", marginTop: 8, fontWeight: 700 }}>Rezultat: {filteredRolls.length} rolni</div>
                        </div>
                    )}
                    <div style={{ overflowX: "auto" }}>
                        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                            <thead>
                                <tr style={{ background: "#f8fafc" }}>{["", "QR", "Datum ulaza", "Datum proiz.", "Vrsta", "Pod vrsta", "Oznaka", "Proizvođač", "Deb.", "Širina", "m", "kg", "Lot", "Lokacija", "Status", "Napomena", "Akcije"].map(h => {
                                    const sortKljuc = { "Deb.": "debljina", "Širina": "sirina", "m": "duzina", "kg": "kg" }[h];
                                    const aktivan = sortKljuc && sortCfg.key === sortKljuc && sortCfg.dir;
                                    const strelica = aktivan ? (sortCfg.dir === "asc" ? " ▲" : " ▼") : (sortKljuc ? " ⇅" : "");
                                    return <th key={h} onClick={sortKljuc ? () => toggleSort(sortKljuc) : undefined} style={{ padding: 9, textAlign: "left", borderBottom: "1px solid #e2e8f0", cursor: sortKljuc ? "pointer" : "default", userSelect: "none", color: aktivan ? "#2563eb" : "#334155", whiteSpace: "nowrap" }} title={sortKljuc ? "Klikni za sortiranje" : undefined}>{h}<span style={{ fontSize: 10, opacity: aktivan ? 1 : .4 }}>{strelica}</span></th>;
                                })}</tr>
                                <tr style={{ background: "#fff" }}>
                                    <th style={filterTh}></th><th style={filterTh}></th>
                                    <th style={filterTh}><input style={smallInput} value={columnFilters.datum} onChange={(e) => setColFilter("datum", e.target.value)} placeholder="Datum" /></th>
                                    <th style={filterTh}><input style={smallInput} value={columnFilters.datum_proizvodnje} onChange={(e) => setColFilter("datum_proizvodnje", e.target.value)} placeholder="Dat. proiz." /></th>
                                    <th style={filterTh}><input style={smallInput} value={columnFilters.vrsta} onChange={(e) => setColFilter("vrsta", e.target.value)} placeholder="Vrsta" /></th>
                                    <th style={filterTh}><input style={smallInput} value={columnFilters.pod_vrsta} onChange={(e) => setColFilter("pod_vrsta", e.target.value)} placeholder="Pod vrsta" /></th>
                                    <th style={filterTh}><input style={smallInput} value={columnFilters.oznaka} onChange={(e) => setColFilter("oznaka", e.target.value)} placeholder="Oznaka" /></th>
                                    <th style={filterTh}><input style={smallInput} value={columnFilters.proizvodjac} onChange={(e) => setColFilter("proizvodjac", e.target.value)} placeholder="Proizvođač" /></th>
                                    <th style={filterTh}><input style={smallInput} value={columnFilters.debljina} onChange={(e) => setColFilter("debljina", e.target.value)} placeholder="Deb." /></th>
                                    <th style={filterTh}><input style={smallInput} value={columnFilters.sirina} onChange={(e) => setColFilter("sirina", e.target.value)} placeholder="Širina" /></th>
                                    <th style={filterTh}><input style={smallInput} value={columnFilters.duzina} onChange={(e) => setColFilter("duzina", e.target.value)} placeholder="m" /></th>
                                    <th style={filterTh}><input style={smallInput} value={columnFilters.kg} onChange={(e) => setColFilter("kg", e.target.value)} placeholder="kg" /></th>
                                    <th style={filterTh}><input style={smallInput} value={columnFilters.lot} onChange={(e) => setColFilter("lot", e.target.value)} placeholder="Lot" /></th>
                                    <th style={filterTh}><input style={smallInput} value={columnFilters.lokacija} onChange={(e) => setColFilter("lokacija", e.target.value)} placeholder="Lokacija" /></th>
                                    <th style={filterTh}><select style={smallInput} value={columnFilters.status} onChange={(e) => setColFilter("status", e.target.value)}><option value="">Svi</option><option value="Na stanju">Na stanju</option><option value="Rezervisano">Rezervisano</option><option value="Delimično rezervisano">Delimično rezervisano</option><option value="U štampariji">U štampariji</option><option value="Vraćeno iz štamparije">Vraćeno iz štamparije</option><option value="Iskorišćeno">Iskorišćeno</option><option value="formatirana">formatirana</option><option value="blokirana">blokirana</option></select></th>
                                    <th style={filterTh}></th>
                                    <th style={filterTh}><button onClick={() => { setFilter(""); setColumnFilters({ datum: "", datum_proizvodnje: "", vrsta: "", pod_vrsta: "", oznaka: "", proizvodjac: "", debljina: "", sirina: "", duzina: "", kg: "", lot: "", lokacija: "", status: "" }); }} style={{ ...btn, padding: "7px 9px", background: "#f1f5f9" }}>Reset</button></th>
                                </tr>
                            </thead>
                            <tbody>{pagedRolls.map((r) => <tr key={r.qr}>
                                <td style={cell}><input type="checkbox" checked={selectedRolls.includes(r.qr)} onChange={() => toggleSelected(r.qr)} /></td>
                                <td style={{ ...cell, fontWeight: 900 }}>{r.qr}{crevoLabel(r) && <span style={CREVO_BADGE}>{crevoLabel(r)}</span>}</td><td style={cell}>{r.datum_ulaza || r.datum || "—"}</td><td style={cell}>{formatDateLabel(r.datum_proizvodnje) || "—"}</td><td style={cell}>{r.vrsta}</td><td style={cell}>{r.pod_vrsta || "—"}</td><td style={cell}>{rollOznaka(r) || "—"}</td><td style={cell}>{r.proizvodjac || "—"}</td><td style={cell}>{r.debljina || "—"}</td><td style={cell}>{r.sirina} mm</td><td style={cell}>{fmt(r.duzina, 0)}</td><td style={cell}>{fmt(r.kg, 2)}</td><td style={cell}>{r.lot || "—"}</td><td style={cell}>{r.lokacija}</td><td style={cell}>{rezBarCell(r)}</td>
                                <td style={{ ...cell, maxWidth: 220, whiteSpace: "normal", color: "#475569" }}>{r.napomena || "—"}</td>
                                <td style={cell}><div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}><button onClick={() => setLabelRoll(r)} style={{ ...btn, background: "#dbeafe", color: "#1d4ed8" }}>QR / Etiketa</button><button onClick={() => reserveForMaster(r)} style={{ ...btn, background: "#fef3c7", color: "#92400e" }}>Rezerviši</button>{rolnaRezM(r) > 0 && <button onClick={() => oslobodiRez(r)} style={{ ...btn, background: "#dcfce7", color: "#15803d" }}>Oslobodi</button>}<button onClick={() => consumeRoll(r)} style={{ ...btn, background: "#fee2e2", color: "#991b1b" }}>Skini m</button><button onClick={() => markUsed(r)} style={{ ...btn, background: "#fecaca", color: "#7f1d1d" }}>✓ Iskorišćena</button>{["dostupna", "rezervisana", "delimicno", "vraceno_stamp", "formatirana"].includes(normalizeStatus(r.status)) && <button onClick={() => posaljiStampariju(r)} style={{ ...btn, background: "#7c3aed", color: "#fff" }}>🖨️ Poslato u štampariju</button>}{normalizeStatus(r.status) === "stamparija" && <button onClick={() => vratiIzStamparije(r)} style={{ ...btn, background: "#0ea5e9", color: "#fff" }}>↩️ Vraćeno iz štamparije</button>}<button onClick={() => povratRolne(r)} style={{ ...btn, background: "#e0f2fe", color: "#075985" }}>↩️ Povrat</button><button onClick={() => changeStatus(r, "Na stanju")} style={{ ...btn, background: "#dcfce7", color: "#166534" }}>Na stanju</button>{adminMode && normalizeStatus(r.status) === "dostupna" && <button onClick={() => deleteRoll(r)} style={{ ...btn, background: "#991b1b", color: "#fff" }}>🗑️ Obriši</button>}</div></td>
                            </tr>)}</tbody>
                        </table>
                        {filteredRolls.length === 0 && <div style={{ textAlign: "center", padding: 24, color: "#64748b" }}>Nema rolni za prikaz.</div>}
                        <Pager page={rollPageC} pages={rollPages} onGo={setRollPage} info={filteredRolls.length + " rolni" + (filter ? " (filtrirano)" : "") + " · prikaz " + (filteredRolls.length ? (rollPageC - 1) * PER_PAGE + 1 : 0) + "–" + Math.min(rollPageC * PER_PAGE, filteredRolls.length)} />
                    </div>
                </div>
            )}


            {activeTab === "predlog" && <PredlogTab {...{ card, input, btn, lbl, req, setReq, createReservationRequest, suggestedRolls, reserveForMaster }} />}
            {activeTab === "creva" && crevoView}
                {activeTab === "rasecanje" && rasecView}

            {activeTab === "istorija" && <div style={card}><div style={{ fontWeight: 900, marginBottom: 10 }}>Istorija rolni</div><input value={histSearch} onChange={(e) => setHistSearch(e.target.value)} placeholder="Pretraga CELE istorije: broj rolne, događaj, opis, operater, datum…" style={{ ...input, maxWidth: 460, marginBottom: 12 }} />{filteredHistory.length === 0 ? <div style={{ color: "#64748b" }}>{histSearch ? "Nema zapisa za tu pretragu." : "Još nema istorije."}</div> : <>{pagedHistory.map((h, i) => <div key={i} style={{ borderTop: "1px solid #e2e8f0", padding: "9px 0", fontSize: 13 }}><b>{h.vreme}</b> · <span style={{ color: "#0369a1", fontWeight: 900 }}>👷 {h.operater || "—"}</span> · <b>{h.qr}</b> · {h.event} · {h.opis}</div>)}<Pager page={histPageC} pages={histPages} onGo={setHistPage} info={filteredHistory.length + (histSearch ? " nađeno" : " zapisa") + " · prikaz " + (filteredHistory.length ? (histPageC - 1) * PER_PAGE + 1 : 0) + "–" + Math.min(histPageC * PER_PAGE, filteredHistory.length)} /></>}</div>}

            {activeTab === "istorija_povrata" && <div style={card}><div style={{ fontWeight: 900, marginBottom: 10 }}>↩️ Istorija povrata u magacin</div><input value={povratSearch} onChange={(e) => setPovratSearch(e.target.value)} placeholder="Filter po broju rolne (ROLNA-2026…)" style={{ ...input, maxWidth: 360, marginBottom: 12 }} />{povratHistory.length === 0 ? <div style={{ color: "#64748b" }}>Nema povrata{povratSearch ? " za tu pretragu" : ""}.</div> : <>{pagedPovrat.map((h, i) => <div key={i} style={{ borderTop: "1px solid #e2e8f0", padding: "9px 0", fontSize: 13 }}><b>{h.vreme}</b> · <span style={{ color: "#0369a1", fontWeight: 900 }}>👷 {h.operater || "—"}</span> · <b>{h.qr}</b> · {h.event} · {h.opis}</div>)}<Pager page={povratPageC} pages={povratPages} onGo={setPovratPage} info={povratHistory.length + " povrata · prikaz " + (povratHistory.length ? (povratPageC - 1) * PER_PAGE + 1 : 0) + "–" + Math.min(povratPageC * PER_PAGE, povratHistory.length)} /></>}</div>}
            {activeTab === "popis" && <PopisTab {...{ card, input, btn, lbl, popisQr, setPopisQr, findPopisRoll, popisRoll, popisForm, setPopisForm, confirmInventoryCount, estimateKgForMeters, onOpenScanner: () => openMobileScanner("popis"), onOpenLocationScanner: () => openLocationScanner("popis"), locationParts, popisScope, setPopisScope, popisScopeOptions, popisScopeLabel, popisSessionId, resetPopisSession, popisExpectedRolls, popisCountedRows, popisCountedRolls, popisMissingRolls, popisExtraRows, popisGotovo, popisProcenat, zavrsiPopis, izveziPopisExcel, popisBusy, isAdmin, popisKampanja, pokreniPopis, zatvoriPopis, popisFilter, setPopisFilter, popisPretraga, setPopisPretraga, popisSviNaStanju, popisSvePopisane, popisSveNepopisane, popisGlobalProcenat, popisPopisanoNum, popisUkupnoNum, popisFilterLista, izveziPopisGlobalExcel }} />}
                {activeTab === "pregled_popisa" && <PopisPregledTab {...{ card, input, btn, lbl, isAdmin, popisKampanja, popisBusy, pokreniPopis, zatvoriPopis, popisSvePopisane, popisSviNaStanju, popisSveNepopisane, popisGlobalProcenat, popisPopisanoNum, popisUkupnoNum, izveziPopisGlobalExcel, popisFilter, setPopisFilter, popisPretraga, setPopisPretraga, popisFilterLista, popisQr, setPopisQr, findPopisRoll, popisRoll, popisForm, setPopisForm, confirmInventoryCount, estimateKgForMeters, locationParts, onOpenScanner: () => openMobileScanner("popis_pregled"), onOpenLocationScanner: () => openLocationScanner("popis") }} />}
            {activeTab === "istorija_popisa" && <div style={{ display: "grid", gap: 14 }}><PopisIstorijaCard card={card} btn={btn} /></div>}
        </div>
    );
}
const cell = { padding: 9, borderBottom: "1px solid #f1f5f9" };
const filterTh = { padding: 6, borderBottom: "1px solid #e2e8f0" };


function ImportPackingTab({ card, input, btn, lbl, packingText, setPackingText, packingRows, setPackingRows, handlePackingFile, parseTextPackingList, importPackingRows, inputMode, materialDropdowns = FALLBACK_MATERIAL_DROPDOWNS, materialMaster = [] }) {
    const dropdowns = {
        vrste: materialMaster.length ? uniqMaterialValues(materialMaster, "vrsta", []) : (materialDropdowns.vrste || FALLBACK_MATERIAL_DROPDOWNS.vrste),
        podVrste: materialDropdowns.podVrste || FALLBACK_MATERIAL_DROPDOWNS.podVrste,
        oznake: materialDropdowns.oznake || FALLBACK_MATERIAL_DROPDOWNS.oznake,
        debljine: materialDropdowns.debljine || FALLBACK_MATERIAL_DROPDOWNS.debljine,
        proizvodjaci: materialDropdowns.proizvodjaci || FALLBACK_MATERIAL_DROPDOWNS.proizvodjaci,
    };
    const getRowOptions = (row = {}) => {
        if (!materialMaster.length) return dropdowns;
        const vrsta = row.vrsta || "";
        const pod = row.pod_vrsta || "";
        const ozn = row.oznaka_materijala || row.komercijalnaOznaka || "";
        const rowsByVrsta = materialMaster.filter((x) => !vrsta || x.vrsta === vrsta);
        const rowsByPod = rowsByVrsta.filter((x) => !pod || x.pod_vrsta === pod);
        const rowsByOzn = rowsByPod.filter((x) => !ozn || x.oznaka === ozn);
        return {
            vrste: uniqMaterialValues(materialMaster, "vrsta", []),
            podVrste: uniqMaterialValues(rowsByVrsta, "pod_vrsta", []),
            oznake: uniqMaterialValues(rowsByPod, "oznaka", []),
            debljine: uniqSorted(rowsByOzn.map((x) => Number(x.debljina)).filter((x) => Number.isFinite(x)), []),
            proizvodjaci: uniqMaterialValues(rowsByOzn, "proizvodjac", dropdowns.proizvodjaci),
        };
    };
    const applyMasterToRow = (row = {}) => {
        const found = findBestMasterMaterial(row, materialMaster);
        if (!found) return row;
        return {
            ...row,
            vrsta: found.vrsta,
            pod_vrsta: found.pod_vrsta,
            oznaka_materijala: found.oznaka,
            komercijalnaOznaka: found.oznaka,
            proizvodjac: row.proizvodjac || found.proizvodjac,
            debljina: found.debljina,
            koeficijent: found.koeficijent,
            gsm: found.gsm,
        };
    };
    const updateRow = (index, patch) => {
        setPackingRows((prev) => prev.map((row, i) => {
            if (i !== index) return row;
            let next = { ...row, ...patch };
            if (Object.prototype.hasOwnProperty.call(patch, "vrsta")) next = { ...next, pod_vrsta: "", oznaka_materijala: "", komercijalnaOznaka: "", debljina: "" };
            if (Object.prototype.hasOwnProperty.call(patch, "pod_vrsta")) next = { ...next, oznaka_materijala: "", komercijalnaOznaka: "", debljina: "" };
            if (Object.prototype.hasOwnProperty.call(patch, "oznaka_materijala") || Object.prototype.hasOwnProperty.call(patch, "komercijalnaOznaka")) next = { ...next, debljina: "" };
            return applyMasterToRow(next);
        }));
    };
    const compactInput = { ...input, minWidth: 92, padding: "7px 8px", fontSize: 12 };
    return <div style={{ display: "grid", gridTemplateColumns: "430px 1fr", gap: 16 }}>
        <div style={card}>
            <div style={{ fontWeight: 950, fontSize: 18, marginBottom: 6 }}>📥 {inputMode === "pdf" ? "Packing lista PDF" : "Packing lista Excel"}</div>
            <div style={{ fontSize: 12, color: "#64748b", marginBottom: 14 }}>{inputMode === "pdf" ? "PDF se čita automatski za Plastchim, Taghleef, Inter Gradex, Rossella i Sumilon formate (uz automatski OCR za skenirane/oštećene PDF-ove). Ako format nije prepoznat, nalepi tekst ispod." : "Podržano: Excel .xlsx/.xls, CSV i TXT packing liste."}</div>
            <label><span style={lbl}>{inputMode === "pdf" ? "PDF fajl / tekst packing liste" : "Excel / CSV / TXT fajl"}</span><input style={input} type="file" accept=".xlsx,.xls,.csv,.txt,.pdf" onChange={handlePackingFile} /></label>
            <div style={{ marginTop: 12 }}><span style={lbl}>Tekst iz PDF/packing liste</span><textarea style={{ ...input, minHeight: 190, fontFamily: "monospace" }} value={packingText} onChange={(e) => setPackingText(e.target.value)} /></div>
            <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
                <button onClick={parseTextPackingList} style={{ ...btn, background: "#dbeafe", color: "#1d4ed8" }}>Prepoznaj redove</button>
                <button onClick={importPackingRows} style={{ ...btn, background: "#059669", color: "#fff" }}>Ubaci pronađene rolne u magacin</button>
            </div>
            <div style={{ marginTop: 12, fontSize: 12, color: "#64748b" }}>Pre unosa možeš ručno korigovati Vrstu, Pod vrstu, Oznaku, Proizvođača i Debljinu iz centralnih SQL dropdown lista.</div>
        </div>
        <div style={card}>
            <div style={{ fontWeight: 950, marginBottom: 10 }}>Prepoznati redovi · {packingRows.length}</div>
            <div style={{ overflowX: "auto" }}><table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead><tr style={{ background: "#f8fafc" }}>{["Vrsta", "Pod vrsta", "Oznaka", "Proizvođač", "Deb.", "Širina", "m", "kg", "Lot", "Lokacija", "Datum proiz.", "Napomena"].map(h => <th key={h} style={{ padding: 9, textAlign: "left", borderBottom: "1px solid #e2e8f0" }}>{h}</th>)}</tr></thead>
                <tbody>{packingRows.map((r, i) => {
                    const opts = getRowOptions(r);
                    const withVal = (arr, val) => { const a = Array.isArray(arr) ? arr : []; return (val !== "" && val != null && !a.map(String).includes(String(val))) ? [val, ...a] : a; };
                    return <tr key={i}>
                        <td style={cell}><select style={compactInput} value={r.vrsta || ""} onChange={(e) => updateRow(i, { vrsta: e.target.value })}><option value="">—</option>{withVal(opts.vrste, r.vrsta).map((v) => <option key={v} value={v}>{v}</option>)}</select></td>
                        <td style={cell}><select style={compactInput} value={r.pod_vrsta || ""} onChange={(e) => updateRow(i, { pod_vrsta: e.target.value })}><option value="">—</option>{withVal(opts.podVrste, r.pod_vrsta).map((v) => <option key={v} value={v}>{v}</option>)}</select></td>
                        <td style={cell}><select style={compactInput} value={r.oznaka_materijala || r.komercijalnaOznaka || ""} onChange={(e) => updateRow(i, { oznaka_materijala: e.target.value, komercijalnaOznaka: e.target.value })}><option value="">—</option>{withVal(opts.oznake, r.oznaka_materijala || r.komercijalnaOznaka).map((v) => <option key={v} value={v}>{v}</option>)}</select></td>
                        <td style={cell}><input style={{ ...compactInput, minWidth: 130 }} list="row-proizvodjaci" value={r.proizvodjac || ""} onChange={(e) => updateRow(i, { proizvodjac: e.target.value })} placeholder="Lista ili novi" /><datalist id="row-proizvodjaci">{[...new Set([...((materialMaster || []).map((m) => m.proizvodjac)), ...((materialDropdowns && materialDropdowns.proizvodjaci) || []), ...(opts.proizvodjaci || [])])].filter(Boolean).map((v) => <option key={v} value={v} />)}</datalist></td>
                        <td style={cell}><select style={compactInput} value={String(r.debljina || "")} onChange={(e) => updateRow(i, { debljina: Number(e.target.value) })}><option value="">—</option>{withVal(opts.debljine, r.debljina).map((v) => <option key={v} value={v}>{v}</option>)}</select></td>
                        <td style={cell}><input style={compactInput} type="number" value={r.sirina || ""} onChange={(e) => updateRow(i, { sirina: e.target.value })} /></td>
                        <td style={cell}><input style={compactInput} type="number" value={r.duzina || ""} onChange={(e) => updateRow(i, { duzina: e.target.value })} /></td>
                        <td style={cell}><input style={compactInput} type="number" value={r.kg || ""} onChange={(e) => updateRow(i, { kg: e.target.value })} /></td>
                        <td style={cell}><input style={{ ...compactInput, minWidth: 120 }} value={r.lot || ""} onChange={(e) => updateRow(i, { lot: e.target.value })} /></td>
                        <td style={cell}><input style={{ ...compactInput, minWidth: 120 }} value={r.lokacija || ""} onChange={(e) => updateRow(i, { lokacija: e.target.value })} placeholder="A-01-A-01" /></td>
                        <td style={cell}><input style={{ ...compactInput, minWidth: 120 }} value={r.datum_proizvodnje || ""} onChange={(e) => updateRow(i, { datum_proizvodnje: e.target.value })} /></td>
                        <td style={cell}><input style={{ ...compactInput, minWidth: 160 }} value={r.napomena || ""} onChange={(e) => updateRow(i, { napomena: e.target.value })} placeholder="napomena (opciono)" /></td>
                    </tr>;
                })}</tbody>
            </table></div>
            {packingRows.length === 0 && <div style={{ padding: 20, color: "#64748b", textAlign: "center" }}>Učitaj Excel/CSV ili nalepi tekst packing liste.</div>}
        </div>
    </div>;
}

function MobileCameraScanner({ mode, onClose, onScan }) {
    const scannerId = React.useMemo(() => `maropack-mobile-qr-scanner-${Math.random().toString(36).slice(2)}`, []);
    const [error, setError] = React.useState("");
    const [started, setStarted] = React.useState(false);
    const [manualQr, setManualQr] = React.useState("");
    const onScanRef = React.useRef(onScan);

    React.useEffect(() => { onScanRef.current = onScan; }, [onScan]);

    React.useEffect(() => {
        let scanner = null;
        let closed = false;

        async function shutdown() {
            if (scanner) {
                try { await scanner.stop(); } catch { }
                try { scanner.clear(); } catch { }
                scanner = null;
            }
        }

        async function startScanner() {
            try {
                const mod = await import("html5-qrcode");
                const Html5Qrcode = mod.Html5Qrcode || mod.default?.Html5Qrcode || mod.default;
                const Html5QrcodeScanType = mod.Html5QrcodeScanType || mod.default?.Html5QrcodeScanType;
                if (!Html5Qrcode) throw new Error("html5-qrcode nije pravilno učitan");
                const el = document.getElementById(scannerId);
                if (el) el.innerHTML = "";
                scanner = new Html5Qrcode(scannerId, false);
                const config = { fps: 8, qrbox: { width: 250, height: 250 }, aspectRatio: 1.0, rememberLastUsedCamera: true, supportedScanTypes: Html5QrcodeScanType ? [Html5QrcodeScanType.SCAN_TYPE_CAMERA] : undefined };
                await scanner.start(
                    { facingMode: "environment" },
                    config,
                    async (decodedText) => {
                        if (closed) return;
                        closed = true;
                        const value = String(decodedText || "").trim();
                        await shutdown();
                        try { await Promise.resolve(onScanRef.current(value)); } catch (err) { console.error("QR obrada nije uspela", err); }
                    },
                    () => { }
                );
                if (!closed) setStarted(true);
            } catch (e) {
                console.error("QR scanner greška", e);
                setError("Kamera nije dostupna. Proveri dozvolu za kameru ili unesi QR ručno ispod.");
            }
        }

        startScanner();
        return () => { closed = true; shutdown(); };
    }, [scannerId]);

    const title = mode === "povrat" ? "↩️ Skeniraj QR rolne za povrat" : mode === "lokacija" ? "📍 Skeniraj QR lokacije" : "📷 Skeniraj QR rolne za popis";
    const subtitle = mode === "lokacija" ? "Skeniraj redom: MAGACIN, RED, POLICA, POZICIJA." : "Usmeri kameru ka QR kodu na etiketi rolne.";

    return (
        <div style={{ position: "fixed", inset: 0, zIndex: 2147483647, background: "#0f172a", color: "#fff", padding: 14, display: "flex", flexDirection: "column" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
                <div>
                    <div style={{ fontSize: 20, fontWeight: 950 }}>{title}</div>
                    <div style={{ fontSize: 12, opacity: 0.75 }}>{subtitle}</div>
                </div>
                <button onClick={onClose} style={{ border: "1px solid rgba(255,255,255,.25)", background: "rgba(255,255,255,.12)", color: "#fff", borderRadius: 12, padding: "10px 12px", fontWeight: 900 }}>Zatvori</button>
            </div>
            <div style={{ background: "#020617", border: "1px solid rgba(255,255,255,.18)", borderRadius: 18, padding: 10, minHeight: 320, display: "flex", alignItems: "center", justifyContent: "center" }}>
                <div id={scannerId} style={{ width: "100%", maxWidth: 420, minHeight: 280, overflow: "hidden", borderRadius: 14, background: "#000" }} />
            </div>
            {!started && !error && <div style={{ marginTop: 12, textAlign: "center", opacity: 0.8 }}>Pokrećem kameru...</div>}
            {error && <div style={{ marginTop: 12, background: "#7f1d1d", border: "1px solid #fecaca", borderRadius: 12, padding: 12, fontWeight: 800 }}>{error}</div>}
            <div style={{ marginTop: 12, background: "rgba(255,255,255,.08)", border: "1px solid rgba(255,255,255,.16)", borderRadius: 14, padding: 12 }}>
                <div style={{ fontSize: 12, opacity: 0.75, marginBottom: 6 }}>Rezervni ručni unos QR-a</div>
                <div style={{ display: "flex", gap: 8 }}>
                    <input value={manualQr} onChange={(e) => setManualQr(e.target.value)} placeholder={mode === "lokacija" ? "MAROPACK|MAGACIN|A" : "ROLNA-2026-..."} style={{ flex: 1, border: "1px solid rgba(255,255,255,.25)", background: "#fff", color: "#0f172a", borderRadius: 10, padding: 10, fontWeight: 800 }} />
                    <button onClick={() => manualQr.trim() && onScanRef.current(manualQr.trim())} style={{ border: 0, background: "#22c55e", color: "#fff", borderRadius: 10, padding: "10px 12px", fontWeight: 900 }}>OK</button>
                </div>
            </div>
        </div>
    );
}


// ── BANNER AKCIJE POPISA (deljeno za sve). kontrole=true → dugmad Pokreni/Zatvori (kartica „Pregled popisa"). ──
function PopisBanner({ card, btn, isAdmin = false, popisKampanja = null, popisBusy = false, pokreniPopis, zatvoriPopis, popisSvePopisane = [], popisSviNaStanju = [], popisSveNepopisane = [], popisGlobalProcenat = 0, popisPopisanoNum = null, popisUkupnoNum = null, kontrole = true }) {
    const kampanjaDatum = popisKampanja && popisKampanja.started_at ? new Date(popisKampanja.started_at).toLocaleString("sr-RS") : "";
    const popisanoN = (typeof popisPopisanoNum === "number") ? popisPopisanoNum : popisSvePopisane.length;
    const ukupnoN = (typeof popisUkupnoNum === "number") ? popisUkupnoNum : popisSviNaStanju.length;
    return (
        <div style={{ ...card, background: popisKampanja ? "#f0fdf4" : "#fff7ed", border: "2px solid " + (popisKampanja ? "#16a34a" : "#fed7aa") }}>
            {popisKampanja ? <>
                <div style={{ fontWeight: 950, fontSize: 16, color: "#15803d" }}>🟢 Popis u toku {popisKampanja.started_by ? "— pokrenuo " + popisKampanja.started_by : ""}</div>
                <div style={{ fontSize: 12.5, color: "#166534", marginTop: 4 }}>Od {kampanjaDatum || "—"} · svi koji skeniraju broje u istu akciju · napredak je zajednički.</div>
                <div style={{ display: "flex", gap: 10, marginTop: 10, flexWrap: "wrap", alignItems: "center" }}>
                    <div style={{ fontSize: 13, fontWeight: 900, color: "#14532d" }}>{ukupnoN > 0 ? `Ceo magacin: popisano ${popisanoN} / ${ukupnoN} (${popisGlobalProcenat}%) · fali ${Math.max(0, ukupnoN - popisanoN)}` : `Popisano ${popisanoN} rolni`}</div>
                    {kontrole && isAdmin && zatvoriPopis && <button onClick={zatvoriPopis} disabled={popisBusy} style={{ ...btn, background: popisBusy ? "#cbd5e1" : "#dc2626", color: "#fff", fontWeight: 950, marginLeft: "auto" }}>{popisBusy ? "…" : "■ Zatvori popis"}</button>}
                </div>
            </> : <>
                <div style={{ fontWeight: 950, fontSize: 16, color: "#b45309" }}>⏸ Popis trenutno nije u toku</div>
                {kontrole && isAdmin
                    ? <>
                        <div style={{ fontSize: 12.5, color: "#92400e", marginTop: 4 }}>Pokreni zajedničku akciju — svih 5 ljudi onda skenira u istu akciju, traje danima, svi vide isti napredak.</div>
                        {pokreniPopis && <button onClick={pokreniPopis} disabled={popisBusy} style={{ ...btn, width: "100%", marginTop: 10, padding: 14, fontSize: 16, background: popisBusy ? "#cbd5e1" : "#16a34a", color: "#fff", fontWeight: 950 }}>{popisBusy ? "…" : "▶ Pokreni popis (ceo magacin)"}</button>}
                    </>
                    : <div style={{ fontSize: 12.5, color: "#92400e", marginTop: 4 }}>{kontrole ? "Čekaj da admin pokrene popis, pa počni da skeniraš." : "Popis pokreće admin u kartici Pregled popisa."}</div>}
            </>}
        </div>
    );
}

// ── GLOBALNI FILTER: Popisane / Nepopisane / Sve (ceo magacin, jedan pogled) ──
function PopisGlobalPregled({ card, input, btn, izveziPopisGlobalExcel, popisFilter = "nepopisane", setPopisFilter, popisPretraga = "", setPopisPretraga, popisSveNepopisane = [], popisSvePopisane = [], popisSviNaStanju = [], popisFilterLista = [] }) {
    return (
        <div style={card}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
                <div style={{ fontWeight: 950, fontSize: 16 }}>🔎 Sve rolne — popisane / nepopisane</div>
                {izveziPopisGlobalExcel && <button onClick={izveziPopisGlobalExcel} style={{ ...btn, background: "#047857", color: "#fff", fontWeight: 900 }}>⬇️ Excel: Popisano / Nepopisano</button>}
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
                {[["nepopisane", "Nepopisane (" + popisSveNepopisane.length + ")", "#dc2626"], ["popisane", "Popisane (" + popisSvePopisane.length + ")", "#16a34a"], ["sve", "Sve (" + popisSviNaStanju.length + ")", "#2563eb"]].map(([v, l, c]) =>
                    <button key={v} onClick={() => setPopisFilter && setPopisFilter(v)} style={{ ...btn, background: popisFilter === v ? c : "#f1f5f9", color: popisFilter === v ? "#fff" : "#334155", fontWeight: 900 }}>{l}</button>)}
            </div>
            <input style={{ ...input, marginBottom: 10 }} value={popisPretraga} onChange={(e) => setPopisPretraga && setPopisPretraga(e.target.value)} placeholder="Pretraga: QR / materijal / lokacija…" />
            <div style={{ maxHeight: 460, overflowY: "auto", border: "1px solid #e2e8f0", borderRadius: 10 }}>
                {popisFilterLista.length === 0 ? <div style={{ padding: 16, color: "#64748b" }}>Nema rolni za ovaj filter.</div> :
                    popisFilterLista.map((r) => {
                        const pop = popisSvePopisane.includes(r);
                        return <div key={r.qr || r.id} style={{ display: "flex", justifyContent: "space-between", gap: 8, padding: "9px 12px", borderTop: "1px solid #f1f5f9", fontSize: 13, alignItems: "center" }}>
                            <div style={{ minWidth: 0 }}>
                                <div style={{ fontWeight: 900, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{r.qr || r.br_rolne}</div>
                                <div style={{ color: "#64748b", fontSize: 11.5 }}>{r.vrsta} · {rollOznaka(r)} · {r.sirina} mm · {fmt(r.duzina, 0)} m · 📍 {r.lokacija || "bez lokacije"}</div>
                            </div>
                            <span style={{ flexShrink: 0, fontSize: 11, fontWeight: 900, padding: "3px 9px", borderRadius: 999, background: pop ? "#dcfce7" : "#fee2e2", color: pop ? "#15803d" : "#991b1b" }}>{pop ? "✓ popisano" : "nije"}</span>
                        </div>;
                    })}
            </div>
            {popisFilterLista.length >= 300 && <div style={{ fontSize: 11, color: "#94a3b8", marginTop: 6 }}>Prikazano prvih 300 — suzi pretragom.</div>}
        </div>
    );
}

// ── KARTICA „PREGLED POPISA": zajednička akcija (Pokreni/Zatvori) + ČEKIRANJE rolne (sken/potvrda/lokacija)
//    direktno ovde (bez prelaska na tab „Popis") + globalni filter + Excel ──
function PopisPregledTab(props) {
    const { card, input, btn, lbl, onOpenScanner, onOpenLocationScanner, popisQr, setPopisQr,
        findPopisRoll, popisRoll, popisForm, setPopisForm, confirmInventoryCount, estimateKgForMeters, popisKampanja } = props;
    const brzaM = Number(popisForm?.duzina) || Number(popisRoll?.duzina) || 0;
    return <div style={{ display: "grid", gap: 14 }}>
        <PopisBanner {...props} kontrole={true} />

        {/* ČEKIRANJE ROLNE direktno sa Pregleda — skeniraj → brza potvrda (knjižena količina) → sledeća rolna */}
        <div style={card}>
            <div style={{ fontWeight: 950, fontSize: 16, marginBottom: 8 }}>📷 Čekiraj rolnu{popisKampanja ? " — popis u toku" : ""}</div>
            {onOpenScanner && <button onClick={onOpenScanner} style={{ ...btn, background: "#0f172a", color: "#fff", width: "100%", marginBottom: 10, padding: 14, fontSize: 15 }}>📷 Otvori kameru i skeniraj QR</button>}
            <label><span style={lbl}>QR / Broj rolne</span><input style={{ ...input, fontSize: 16, fontWeight: 800 }} value={popisQr || ""} onChange={(e) => setPopisQr(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") findPopisRoll(); }} placeholder="Skeniraj ili ukucaj ROLNA-..." /></label>
            <button onClick={findPopisRoll} style={{ ...btn, background: "#2563eb", color: "#fff", width: "100%", marginTop: 8 }}>Pronađi rolnu</button>

            {popisRoll && <div style={{ marginTop: 12, padding: 12, background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 12 }}>
                <div style={{ fontWeight: 950, marginBottom: 6 }}>{popisRoll.qr}</div>
                {!isRollVisibleOnStock(popisRoll) && <div style={{ background: "#fef2f2", border: "1.5px solid #fecaca", color: "#b91c1c", borderRadius: 10, padding: "8px 10px", fontSize: 12.5, fontWeight: 800, marginBottom: 8 }}>⚠️ Ova rolna NIJE na stanju (skinuta/obrisana). Fizički je imaš — prebroj je; ući će u Excel kao „skenirano, nije na stanju".</div>}
                <div style={{ fontSize: 12.5, color: "#475569", marginBottom: 10 }}>{popisRoll.vrsta} · {popisRoll.komercijalnaOznaka || rollOznaka(popisRoll)} · {popisRoll.sirina} mm · knjiž. {fmt(popisRoll.duzina, 0)} m</div>
                {/* BRZA POTVRDA: jedan tap, knjižena količina — najbrže čekiranje */}
                <button onClick={confirmInventoryCount} style={{ ...btn, background: "#059669", color: "#fff", width: "100%", padding: 16, fontSize: 17, fontWeight: 950, marginBottom: 10 }}>✓ Prebroj — {fmt(brzaM, 0)} m</button>
                {/* Opciono: izmena stvarne količine / lokacije pre potvrde */}
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                    <label><span style={lbl}>Stvarno m</span><input style={input} type="number" value={popisForm.duzina} onChange={(e) => { const m = e.target.value; setPopisForm({ ...popisForm, duzina: m, kg: Number(m) > 0 ? estimateKgForMeters(popisRoll, Number(m)) : "" }); }} /></label>
                    <label><span style={lbl}>Lokacija</span><input style={input} value={popisForm.lokacija || ""} onChange={(e) => setPopisForm({ ...popisForm, lokacija: e.target.value })} placeholder="npr. B-01-C-04" /></label>
                </div>
                {onOpenLocationScanner && <button onClick={onOpenLocationScanner} style={{ ...btn, background: "#2563eb", color: "#fff", width: "100%", marginTop: 8 }}>📍 Promeni lokaciju (skeniraj)</button>}
            </div>}
        </div>

        <PopisGlobalPregled {...props} />
    </div>;
}

function PopisTab({ card, input, btn, lbl, popisQr, setPopisQr, findPopisRoll, popisRoll, popisForm, setPopisForm, confirmInventoryCount, estimateKgForMeters, onOpenScanner, onOpenLocationScanner, locationParts, popisScope, setPopisScope, popisScopeOptions = [], popisScopeLabel = (x) => x, popisSessionId, resetPopisSession, popisExpectedRolls = [], popisCountedRows = [], popisCountedRolls = [], popisMissingRolls = [], popisExtraRows = [], popisGotovo = false, popisProcenat = 0, zavrsiPopis, izveziPopisExcel, popisBusy = false, isAdmin = false, popisKampanja = null, pokreniPopis, zatvoriPopis, popisFilter = "nepopisane", setPopisFilter, popisPretraga = "", setPopisPretraga, popisSviNaStanju = [], popisSvePopisane = [], popisSveNepopisane = [], popisGlobalProcenat = 0, popisFilterLista = [], izveziPopisGlobalExcel }) {
    // STARI POPIS — radi samostalno (ne zavisi od zajedničke akcije, ne mora admin da ga pušta).
    const [popisStarted, setPopisStarted] = useState(false);

    // ── KORAK 1: izbor magacina / opsega (bez skeniranja) ──
    if (!popisStarted) {
        return <div style={{ display: "grid", gap: 14 }}>
            <div style={card}>
                <div style={{ fontWeight: 950, fontSize: 20, marginBottom: 6 }}>📲 QR popis rolni</div>
                <div style={{ color: "#64748b", fontSize: 13, marginBottom: 16 }}>Prvo izaberi <b>magacin / opseg</b> koji popisuješ. Skeniranje se otvara tek pošto klikneš „Započni popis".</div>
                <label style={{ display: "block", marginBottom: 12 }}><span style={lbl}>Magacin / opseg popisa</span>
                    <select style={{ ...input, fontSize: 16, fontWeight: 800 }} value={popisScope} onChange={(e) => { setPopisScope(e.target.value); setPopisForm((f) => ({ ...f, lokacija: "" })); }}>
                        {popisScopeOptions.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}
                    </select>
                </label>
                <label style={{ display: "block", marginBottom: 16 }}><span style={lbl}>Popis sesija</span><input style={input} value={popisSessionId} readOnly /></label>
                <button onClick={() => setPopisStarted(true)} style={{ ...btn, width: "100%", padding: 16, fontSize: 16, background: "#16a34a", color: "#fff", fontWeight: 950 }}>▶ Započni popis — {popisScopeLabel(popisScope)}</button>
            </div>
        </div>;
    }

    // ── KORAK 2: skeniranje i izveštaj (posle izbora magacina) ──
    return <div style={{ display: "grid", gap: 14 }}>
        <div style={card}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
                <div style={{ fontWeight: 950, fontSize: 20 }}>📲 QR popis — {popisScopeLabel(popisScope)}</div>
                <button onClick={() => setPopisStarted(false)} style={{ ...btn, background: "#f1f5f9", color: "#334155", fontWeight: 900 }}>← Nazad</button>
            </div>
            <div style={{ color: "#64748b", fontSize: 12, marginBottom: 14 }}>Skeniraj QR kodove rolni. Na kraju vidiš šta nedostaje i šta je višak/na pogrešnoj lokaciji, i možeš da izvezeš u Excel.</div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 12 }}>
                <label><span style={lbl}>Opseg popisa (lokacija)</span><select style={input} value={popisScope} onChange={(e) => { setPopisScope(e.target.value); setPopisForm((f) => ({ ...f, lokacija: "" })); }}>
                    {popisScopeOptions.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}
                </select></label>
                <label><span style={lbl}>Popis sesija</span><input style={input} value={popisSessionId} readOnly /></label>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 10, marginBottom: 12 }}>
                {[["Očekivano", popisExpectedRolls.length], ["Popisano", popisCountedRolls.length], ["Nedostaje", popisMissingRolls.length], ["Razlika/višak", popisExtraRows.length]].map(([a, b]) => <div key={a} style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 12, padding: 12 }}><div style={{ color: "#64748b", fontSize: 11, fontWeight: 900 }}>{a}</div><div style={{ fontSize: 22, fontWeight: 950 }}>{b}</div></div>)}
            </div>
            {/* TRAKA NAPRETKA + POTVRDA */}
            <div style={{ marginBottom: 12 }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, fontWeight: 900, color: "#334155", marginBottom: 4 }}>
                    <span>Popisano {popisCountedRolls.length} / {popisExpectedRolls.length}</span><span>{popisProcenat}%</span>
                </div>
                <div style={{ height: 12, background: "#e2e8f0", borderRadius: 999, overflow: "hidden" }}>
                    <div style={{ width: popisProcenat + "%", height: "100%", background: popisGotovo ? "#16a34a" : "#2563eb", transition: "width .3s" }} />
                </div>
            </div>
            {popisGotovo
                ? <div style={{ background: "#f0fdf4", border: "2px solid #16a34a", color: "#15803d", borderRadius: 12, padding: "12px 14px", fontWeight: 950, fontSize: 15, marginBottom: 12 }}>✅ {popisScopeLabel(popisScope)} — sve rolne prebrojane ({popisExpectedRolls.length}).</div>
                : (popisExpectedRolls.length > 0 ? <div style={{ background: "#fff7ed", border: "1px solid #fed7aa", color: "#b45309", borderRadius: 12, padding: "10px 14px", fontWeight: 800, fontSize: 13, marginBottom: 12 }}>⏳ Ostalo još {popisMissingRolls.length} rolni da se popiše — {popisScopeLabel(popisScope)}.</div> : null)}
            {zavrsiPopis && <button onClick={zavrsiPopis} disabled={popisBusy || popisExpectedRolls.length === 0} style={{ ...btn, width: "100%", marginBottom: 10, padding: 14, fontSize: 15, background: (popisBusy || popisExpectedRolls.length === 0) ? "#cbd5e1" : (popisGotovo ? "#16a34a" : "#f59e0b"), color: "#fff", fontWeight: 950 }}>{popisBusy ? "Snimam…" : (popisGotovo ? "✅ Završi popis (sve prebrojano)" : "Završi popis (uz razliku)")}</button>}
            {onOpenScanner && <button onClick={onOpenScanner} style={{ ...btn, background: "#0f172a", color: "#fff", width: "100%", marginBottom: 10, padding: 14, fontSize: 15 }}>📷 Otvori kameru i skeniraj QR</button>}
            <label><span style={lbl}>QR / Broj rolne</span><input style={{ ...input, fontSize: 16, fontWeight: 800 }} value={popisQr} onChange={(e) => setPopisQr(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") findPopisRoll(); }} placeholder="Skeniraj ROLNA-..." /></label>
            <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                <button onClick={findPopisRoll} style={{ ...btn, background: "#2563eb", color: "#fff" }}>Pronađi rolnu</button>
                <button onClick={() => { resetPopisSession && resetPopisSession(); setPopisStarted(false); }} style={{ ...btn, background: "#f1f5f9", color: "#334155" }}>Novi popis</button>
            </div>
        </div>

        <div style={card}>
            {!popisRoll ? <div style={{ color: "#64748b" }}>Nema izabrane rolne za popis.</div> : <>
                <div style={{ fontWeight: 950, marginBottom: 10 }}>{popisRoll.qr}</div>
                {!isRollVisibleOnStock(popisRoll) && <div style={{ background: "#fef2f2", border: "1.5px solid #fecaca", color: "#b91c1c", borderRadius: 10, padding: "8px 10px", fontSize: 12.5, fontWeight: 800, marginBottom: 10 }}>⚠️ Ova rolna NIJE na stanju (skinuta/obrisana). Fizički je imaš — prebroj je; ući će u Excel kao „skenirano, nije na stanju".</div>}
                <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 10, marginBottom: 14 }}>{[["Materijal", `${popisRoll.vrsta} · ${popisRoll.komercijalnaOznaka || rollOznaka(popisRoll)}`], ["Širina", `${popisRoll.sirina} mm`], ["Knjig. m", fmt(popisRoll.duzina, 0)], ["Knjig. kg", fmt(popisRoll.kg, 2)]].map(([a, b]) => <div key={a} style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 12, padding: 12 }}><div style={{ fontSize: 11, color: "#64748b", fontWeight: 900 }}>{a}</div><div style={{ fontWeight: 950 }}>{b}</div></div>)}</div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10 }}>
                    <label><span style={lbl}>Stvarno metara</span><input style={input} type="number" value={popisForm.duzina} onChange={(e) => { const m = e.target.value; setPopisForm({ ...popisForm, duzina: m, kg: Number(m) > 0 ? estimateKgForMeters(popisRoll, Number(m)) : "" }); }} /></label>
                    <label><span style={lbl}>Stvarno kg</span><input style={input} type="number" value={popisForm.kg} onChange={(e) => setPopisForm({ ...popisForm, kg: e.target.value })} /></label>
                    <label><span style={lbl}>Aktuelna lokacija rolne</span><input style={input} value={popisForm.lokacija || ""} onChange={(e) => setPopisForm({ ...popisForm, lokacija: e.target.value })} placeholder="npr. B-01-C-04" /></label>
                    <label><span style={lbl}>Napomena (opciono)</span><input style={input} value={popisForm.napomena || ""} onChange={(e) => setPopisForm({ ...popisForm, napomena: e.target.value })} placeholder="npr. oštećena ivica, vlaga..." /></label>
                </div>
                {onOpenLocationScanner && <div style={{ marginTop: 10, padding: 10, background: "#eff6ff", border: "1px solid #bfdbfe", borderRadius: 12 }}><div style={{ fontSize: 12, color: "#1d4ed8", fontWeight: 900, marginBottom: 6 }}>QR lokacija: {locationProgressLabel(locationParts)}</div><button onClick={onOpenLocationScanner} style={{ ...btn, background: "#2563eb", color: "#fff", width: "100%" }}>📍 Skeniraj lokaciju rolne</button></div>}
                <button onClick={confirmInventoryCount} style={{ ...btn, background: "#059669", color: "#fff", marginTop: 12 }}>Potvrdi popis i ažuriraj stanje</button>
            </>}
        </div>

        <div style={card}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10, gap: 8, flexWrap: "wrap" }}>
                <div style={{ fontWeight: 950 }}>Izveštaj — {popisScopeLabel(popisScope)}</div>
                {izveziPopisExcel && <button onClick={izveziPopisExcel} style={{ ...btn, background: "#047857", color: "#fff", fontWeight: 900 }}>⬇️ Izvezi u Excel</button>}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <div>
                    <div style={{ fontWeight: 900, color: "#991b1b", marginBottom: 8 }}>Nedostaje u popisu</div>
                    {popisMissingRolls.length === 0 ? <div style={{ color: "#64748b" }}>Nema nedostajućih rolni.</div> : popisMissingRolls.slice(0, 30).map((r) => <div key={r.qr} style={{ borderTop: "1px solid #fee2e2", padding: "7px 0", fontSize: 13 }}><b>{r.qr}</b> · {r.vrsta} · {r.sirina} mm · {fmt(r.duzina, 0)} m</div>)}
                </div>
                <div>
                    <div style={{ fontWeight: 900, color: "#92400e", marginBottom: 8 }}>Višak / pogrešan magacin</div>
                    {popisExtraRows.length === 0 ? <div style={{ color: "#64748b" }}>Nema viška ni pogrešnih lokacija.</div> : popisExtraRows.slice(0, 30).map((r) => <div key={r.qr} style={{ borderTop: "1px solid #fef3c7", padding: "7px 0", fontSize: 13 }}><b>{r.qr}</b> · očekivano: {r.ocekivana_lokacija || "—"} · popisano: {r.popisana_lokacija}</div>)}
                </div>
            </div>
        </div>
    </div>;
}

// Kartica „ko je radio popis" — istorija završenih popisa iz tabele popis_sesije.
function PopisIstorijaCard({ card, btn }) {
    const [rows, setRows] = useState([]);
    const [loading, setLoading] = useState(false);
    const [greska, setGreska] = useState("");
    async function ucitaj() {
        setLoading(true); setGreska("");
        try {
            const { data, error } = await supabase.from("popis_sesije").select("*").order("datum", { ascending: false }).limit(50);
            if (error) throw error;
            setRows(Array.isArray(data) ? data : []);
        } catch (e) { setGreska(e?.message || String(e)); }
        setLoading(false);
    }
    useEffect(() => { ucitaj(); }, []);
    const dat = (s) => { const d = new Date(s); return isNaN(d.getTime()) ? "—" : d.toLocaleString("sr-RS"); };
    return <div style={card}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10, gap: 8, flexWrap: "wrap" }}>
            <div style={{ fontWeight: 950, fontSize: 16 }}>📋 Istorija popisa — ko je i kada radio</div>
            <button onClick={ucitaj} style={{ ...btn, background: "#f1f5f9", color: "#334155" }}>↻ Osveži</button>
        </div>
        {loading ? <div style={{ color: "#64748b" }}>Učitavam…</div>
            : greska ? <div style={{ color: "#b91c1c", fontSize: 13 }}>Ne mogu da učitam istoriju: {greska}. Proveri da postoji tabela „popis_sesije".</div>
                : rows.length === 0 ? <div style={{ color: "#64748b" }}>Još nema završenih popisa.</div>
                    : <div style={{ overflowX: "auto" }}>
                        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
                            <thead><tr style={{ borderBottom: "2px solid #e2e8f0", textAlign: "left", color: "#64748b" }}>
                                {["Datum", "Opseg", "Magacioner", "Status", "Prebroj./Oček.", "Fali", "Višak", "Ukupno"].map((h) => <th key={h} style={{ padding: "8px 6px", fontWeight: 800 }}>{h}</th>)}
                            </tr></thead>
                            <tbody>
                                {rows.map((r) => <tr key={r.id} style={{ borderBottom: "1px solid #f1f5f9" }}>
                                    <td style={{ padding: "8px 6px", whiteSpace: "nowrap" }}>{dat(r.datum)}</td>
                                    <td style={{ padding: "8px 6px", fontWeight: 700 }}>{r.magacin || "—"}</td>
                                    <td style={{ padding: "8px 6px" }}>{r.magacioner || "—"}</td>
                                    <td style={{ padding: "8px 6px" }}><span style={{ background: r.status === "kompletan" ? "#dcfce7" : "#fef3c7", color: r.status === "kompletan" ? "#15803d" : "#92400e", borderRadius: 6, padding: "2px 8px", fontWeight: 800, fontSize: 11 }}>{r.status === "kompletan" ? "✅ kompletan" : "⚠ razlika"}</span></td>
                                    <td style={{ padding: "8px 6px" }}>{r.broj_prebrojano}/{r.broj_ocekivano}</td>
                                    <td style={{ padding: "8px 6px", color: r.broj_nedostaje > 0 ? "#b91c1c" : "#334155", fontWeight: 800 }}>{r.broj_nedostaje}</td>
                                    <td style={{ padding: "8px 6px", color: r.broj_visak > 0 ? "#b45309" : "#334155", fontWeight: 800 }}>{r.broj_visak}</td>
                                    <td style={{ padding: "8px 6px", whiteSpace: "nowrap" }}>{Math.round(Number(r.ukupno_m) || 0).toLocaleString("sr-RS")} m · {Math.round(Number(r.ukupno_kg) || 0).toLocaleString("sr-RS")} kg</td>
                                </tr>)}
                            </tbody>
                        </table>
                    </div>}
    </div>;
}


function MaterialsTab({ card, input, btn, lbl, matFilter, setMatFilter, materialMaster = [], materialPrices = {}, saveMaterialMaster, deleteMaterialMaster, loadMaterialMaster, materialDropdowns = FALLBACK_MATERIAL_DROPDOWNS, rolne = [] }) {
    const [p, setP] = React.useState({ vrsta: "BOPP", pod_vrsta: "Transparent", oznaka: "FXC", debljina: 20, proizvodjac: "", sirina: "", koeficijent: 0.91, gsm: 18.2, cenaKg: "", minimalna_zaliha: "" });
    const vrste = uniqMaterialValues(materialMaster, "vrsta", materialDropdowns.vrste || FALLBACK_MATERIAL_DROPDOWNS.vrste);
    const podVrste = uniqMaterialValues(materialMaster.filter((x) => x.vrsta === p.vrsta), "pod_vrsta", []);
    const oznake = uniqMaterialValues(materialMaster.filter((x) => x.vrsta === p.vrsta && (!p.pod_vrsta || x.pod_vrsta === p.pod_vrsta)), "oznaka", []);
    const debljine = uniqSorted(materialMaster.filter((x) => x.vrsta === p.vrsta && (!p.pod_vrsta || x.pod_vrsta === p.pod_vrsta) && (!p.oznaka || x.oznaka === p.oznaka)).map((x) => Number(x.debljina)).filter((x) => Number.isFinite(x)), []);
    const proizvodjaci = uniqMaterialValues(materialMaster.filter((x) => x.vrsta === p.vrsta && (!p.oznaka || x.oznaka === p.oznaka)), "proizvodjac", materialDropdowns.proizvodjaci || FALLBACK_MATERIAL_DROPDOWNS.proizvodjaci);
    const selected = materialMaster.find((x) => x.vrsta === p.vrsta && x.pod_vrsta === p.pod_vrsta && x.oznaka === p.oznaka && Number(x.debljina) === Number(p.debljina));
    const koef = number(p.koeficijent) || number(selected?.koeficijent) || coeffByVrsta(p.vrsta);
    const gsm = number(p.gsm) || number(selected?.gsm) || round2(number(p.debljina) * koef);
    const naziv = materialDisplayName({ ...p, koeficijent: koef, gsm });

    // Materijali koji postoje na rolnama u magacinu a NEMAJU red u material_master (po vrsti/oznaci/debljini/širini).
    // Samo prikaz — ništa se ne upisuje automatski; klikom "Dodaj" se popuni forma levo.
    const bezGranice = React.useMemo(() => {
        const nk = (v) => String(v ?? "").trim().toUpperCase().replace(/\s+/g, " ");
        const nc = (v) => nk(v).replace(/[^A-Z0-9]+/g, "");
        const pokriven = (vr, oz, db, sir) => (materialMaster || []).some((m) => {
            if (nk(m.vrsta) !== nk(vr)) return false;
            if (nc(m.oznaka) !== nc(oz)) return false;
            if (Number(m.debljina || 0) !== Number(db || 0)) return false;
            const ms = Number(m.sirina || 0);
            return ms === 0 || ms === Number(sir || 0); // granica bez širine pokriva sve; sa širinom → samo tu širinu
        });
        const mapa = {};
        (rolne || []).forEach((r) => {
            const vr = r.vrsta || r.materijal || ""; if (!vr) return;
            const oz = r.oznaka_materijala || r.oznaka || r.komercijalnaOznaka || "";
            const db = Number(r.debljina || r.deb || 0);
            const sir = Number(r.sirina || r.sirina_mm || 0);
            const pv = r.pod_vrsta || "";
            const proiz = r.proizvodjac || r.dobavljac || "";
            const key = [nk(vr), nk(pv), nc(oz), db, sir, nk(proiz)].join("|");
            if (mapa[key]) { mapa[key].rolni += 1; mapa[key].kg += number(r.kg_neto ?? r.kg); return; }
            mapa[key] = { vrsta: vr, pod_vrsta: pv, oznaka: oz, proizvodjac: proiz, debljina: db, sirina: sir, rolni: 1, kg: number(r.kg_neto ?? r.kg) };
        });
        return Object.values(mapa).filter((c) => !pokriven(c.vrsta, c.oznaka, c.debljina, c.sirina))
            .sort((a, b) => (a.vrsta + a.oznaka).localeCompare(b.vrsta + b.oznaka) || a.sirina - b.sirina);
    }, [rolne, materialMaster]);

    React.useEffect(() => {
        if (selected) {
            const activePrice = materialPrices[selected.id]?.cena_kg;
            setP((x) => ({ ...x, proizvodjac: selected.proizvodjac || x.proizvodjac, koeficijent: selected.koeficijent || x.koeficijent, gsm: selected.gsm || x.gsm, cenaKg: x.cenaKg || activePrice || "", minimalna_zaliha: selected.minimalna_zaliha || x.minimalna_zaliha || "" }));
        }
    }, [selected?.id]);

    function editRow(m) {
        setP({ vrsta: m.vrsta || "BOPP", pod_vrsta: m.pod_vrsta || "", oznaka: m.oznaka || "", debljina: number(m.debljina), proizvodjac: m.proizvodjac || "", sirina: m.sirina || "", koeficijent: number(m.koeficijent), gsm: number(m.gsm), cenaKg: number(materialPrices[m.id]?.cena_kg || m.cenaKg || 0) || "", minimalna_zaliha: number(m.minimalna_zaliha) || "" });
    }
    const q = String(matFilter || "").toLowerCase().trim();
    const rows = (materialMaster || []).map((m) => ({ ...m, cenaKg: number(materialPrices[m.id]?.cena_kg) })).filter((m) => !q || [m.vrsta, m.pod_vrsta, m.oznaka, m.proizvodjac, m.debljina, m.gsm].join(" ").toLowerCase().includes(q));

    return <div style={{ display: "grid", gridTemplateColumns: "480px 1fr", gap: 16 }}>
        <div style={card}>
            <div style={{ fontWeight: 950, fontSize: 18, marginBottom: 4 }}>🧠 Baza materijala / Material Master</div>
            <div style={{ color: "#64748b", fontSize: 13, marginBottom: 14 }}>Ovde dodaješ nove validne kombinacije. Ručni unos i PDF parser koriste samo ovu bazu.</div>
            <div style={{ display: "grid", gap: 10 }}>
                <label><span style={lbl}>Vrsta</span><input list="mm-vrste" style={input} value={p.vrsta} onChange={(e) => setP({ ...p, vrsta: e.target.value, pod_vrsta: "", oznaka: "" })} /><datalist id="mm-vrste">{vrste.map((v) => <option key={v} value={v} />)}</datalist></label>
                <label><span style={lbl}>Pod vrsta</span><input list="mm-pod-vrste" style={input} value={p.pod_vrsta || ""} onChange={(e) => setP({ ...p, pod_vrsta: e.target.value, oznaka: "" })} /><datalist id="mm-pod-vrste">{uniqSorted(podVrste, materialDropdowns.podVrste || FALLBACK_MATERIAL_DROPDOWNS.podVrste).map((v) => <option key={v} value={v} />)}</datalist></label>
                <label><span style={lbl}>Oznaka</span><input list="mm-oznake" style={input} value={p.oznaka || ""} onChange={(e) => setP({ ...p, oznaka: e.target.value })} /><datalist id="mm-oznake">{uniqSorted(oznake, materialDropdowns.oznake || FALLBACK_MATERIAL_DROPDOWNS.oznake).map((o) => <option key={o} value={o} />)}</datalist></label>
                <label><span style={lbl}>{p.vrsta === "PAPIR" ? "Gramatura" : "Debljina"}</span><input list="mm-debljine" style={input} type="number" value={p.debljina} onChange={(e) => setP({ ...p, debljina: Number(e.target.value) })} /><datalist id="mm-debljine">{uniqSorted(debljine, materialDropdowns.debljine || FALLBACK_MATERIAL_DROPDOWNS.debljine).map((d) => <option key={d} value={d} />)}</datalist></label>
                <label><span style={lbl}>Proizvođač</span><input list="mm-proizvodjaci" style={input} value={p.proizvodjac || ""} onChange={(e) => setP({ ...p, proizvodjac: e.target.value })} /><datalist id="mm-proizvodjaci">{proizvodjaci.map((v) => <option key={v} value={v} />)}</datalist></label>
                <label><span style={lbl}>Širina mm <span style={{ fontWeight: 600, color: "#94a3b8" }}>(prazno = sve širine)</span></span><input style={input} type="number" value={p.sirina || ""} onChange={(e) => setP({ ...p, sirina: e.target.value })} placeholder="npr. 480 — granica važi samo za tu širinu" /></label>
                <label><span style={lbl}>Koeficijent</span><input style={input} type="number" step="0.001" value={p.koeficijent} onChange={(e) => setP({ ...p, koeficijent: e.target.value, gsm: round2(number(e.target.value) * number(p.debljina)) })} /></label>
                <label><span style={lbl}>GSM / g/m²</span><input style={input} type="number" step="0.01" value={p.gsm || gsm} onChange={(e) => setP({ ...p, gsm: e.target.value })} /></label>
                <label><span style={lbl}>Cena €/kg</span><input style={input} type="number" step="0.01" value={p.cenaKg} onChange={(e) => setP({ ...p, cenaKg: e.target.value })} /></label>
                <label><span style={lbl}>Minimalna zaliha kg</span><input style={input} type="number" value={p.minimalna_zaliha} onChange={(e) => setP({ ...p, minimalna_zaliha: e.target.value })} /></label>
                <div style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 14, padding: 12 }}>
                    <div style={{ fontWeight: 950 }}>{naziv}</div><div style={{ color: "#64748b", fontSize: 13 }}>Koeficijent: <b>{koef || "—"}</b> · g/m²: <b>{fmt(gsm, 2)}</b></div>
                </div>
                <button onClick={() => saveMaterialMaster({ ...p, koeficijent: koef, gsm })} style={{ ...btn, background: "#059669", color: "#fff", padding: "13px" }}>Sačuvaj u material_master</button>
                <button onClick={loadMaterialMaster} style={{ ...btn, background: "#e0f2fe", color: "#0369a1" }}>Osveži bazu</button>

                {bezGranice.length > 0 && (
                    <div style={{ background: "#fff7ed", border: "1px solid #fdba74", borderRadius: 14, padding: 12, marginTop: 4 }}>
                        <div style={{ fontWeight: 950, color: "#9a3412", marginBottom: 4 }}>📥 Materijali iz magacina bez granice ({bezGranice.length})</div>
                        <div style={{ fontSize: 11.5, color: "#9a3412", marginBottom: 8 }}>Kombinacije (sa širinom) koje postoje na rolnama, a nemaju red u bazi. Klik „Dodaj“ popuni formu levo — pregledaš i sačuvaš.</div>
                        <div style={{ display: "grid", gap: 6, maxHeight: 300, overflowY: "auto" }}>
                            {bezGranice.map((c, i) => (
                                <div key={i} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, background: "#fff", border: "1px solid #fed7aa", borderRadius: 8, padding: "7px 10px" }}>
                                    <div style={{ fontSize: 12, fontWeight: 700, color: "#0f172a" }}>
                                        {c.vrsta}{c.pod_vrsta ? " · " + c.pod_vrsta : ""} · {c.oznaka || "—"}{c.proizvodjac ? " · " + c.proizvodjac : ""} · {c.debljina || "—"}µ · <b style={{ color: "#9a3412" }}>{c.sirina || "—"} mm</b>
                                        <span style={{ color: "#94a3b8", fontWeight: 600, marginLeft: 6 }}>({c.rolni} rolni · {fmt(c.kg, 0)} kg)</span>
                                    </div>
                                    <button onClick={() => setP((x) => ({ ...x, vrsta: c.vrsta, pod_vrsta: c.pod_vrsta, oznaka: c.oznaka, proizvodjac: c.proizvodjac, debljina: Number(c.debljina) || "", sirina: c.sirina || "" }))} style={{ ...btn, background: "#ea580c", color: "#fff", whiteSpace: "nowrap" }}>Dodaj →</button>
                                </div>
                            ))}
                        </div>
                    </div>
                )}
            </div>
        </div>
        <div style={card}>
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 12, gap: 10, alignItems: "center" }}><div><div style={{ fontWeight: 950 }}>Material master</div><div style={{ color: "#64748b", fontSize: 12 }}>Lista svih validnih kombinacija iz Supabase.</div></div><input style={{ ...input, maxWidth: 300 }} placeholder="Pretraga materijala" value={matFilter} onChange={(e) => setMatFilter(e.target.value)} /></div>
            <div style={{ overflowX: "auto" }}><table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}><thead><tr style={{ background: "#f8fafc" }}>{["Vrsta", "Pod vrsta", "Oznaka", "Proizvođač", "Deb.", "Širina", "Koef.", "g/m²", "€/kg", "Min kg", "Akcije"].map(h => <th key={h} style={{ padding: 10, textAlign: "left", borderBottom: "1px solid #e2e8f0" }}>{h}</th>)}</tr></thead><tbody>{rows.length === 0 && <tr><td colSpan={11} style={{ padding: 18, color: "#64748b", fontWeight: 800 }}>Nema materijala za prikaz. Klikni „Osveži bazu“ ili dodaj prvi materijal levo.</td></tr>}{rows.map((m) => <tr key={m.id} style={{ borderBottom: "1px solid #f1f5f9" }}><td style={cell}><b>{m.vrsta}</b></td><td style={cell}>{m.pod_vrsta || "—"}</td><td style={cell}>{m.oznaka || "—"}</td><td style={cell}>{m.proizvodjac || "—"}</td><td style={cell}>{m.debljina || "—"}</td><td style={cell}>{number(m.sirina) > 0 ? number(m.sirina) + " mm" : "—"}</td><td style={cell}>{m.koeficijent || "—"}</td><td style={cell}><b>{fmt(m.gsm, 2)}</b></td><td style={cell}>{m.cenaKg ? fmt(m.cenaKg, 2) : "—"}</td><td style={cell}>{m.minimalna_zaliha ? fmt(m.minimalna_zaliha, 0) : "—"}</td><td style={cell}><button onClick={() => editRow(m)} style={{ ...btn, background: "#dbeafe", color: "#1d4ed8" }}>Izmeni</button> <button onClick={() => deleteMaterialMaster(m)} style={{ ...btn, background: "#fee2e2", color: "#991b1b" }}>Deaktiviraj</button></td></tr>)}</tbody></table></div>
        </div>
    </div>;
}


function PovratTab({ card, input, btn, lbl, povratQr, setPovratQr, findPovratRoll, povratRoll, povratForm, setPovratForm, estimateMetersFromDiameter, estimateKgForMeters, confirmReturnToWarehouse, onOpenScanner, onOpenLocationScanner, locationParts, povratNalozi, povratNalogRef, setPovratNalogRef }) {
    const [localForm, setLocalForm] = React.useState(povratForm || { hilzna: "FI76", spoljasnjiPrecnik: "", lokacija: "Magacin", napomena: "Povrat u magacin" });

    React.useEffect(() => {
        setLocalForm(povratForm || { hilzna: "FI76", spoljasnjiPrecnik: "", lokacija: "Magacin", napomena: "Povrat u magacin" });
    }, [povratRoll?.id]);

    // Kada se lokacija očita QR-om u parent komponenti, promeni samo lokaciju u lokalnoj formi.
    // Ne diramo spoljašnji prečnik da ne izbaci korisnika iz input polja.
    React.useEffect(() => {
        if (!povratForm?.lokacija) return;
        setLocalForm((prev) => ({ ...prev, lokacija: povratForm.lokacija }));
    }, [povratForm?.lokacija]);

    function updateLocal(patch) { setLocalForm((prev) => ({ ...prev, ...patch })); }
    function syncLocal() { setPovratForm(localForm); }

    const meters = povratRoll ? estimateMetersFromDiameter(povratRoll, localForm.spoljasnjiPrecnik, localForm.hilzna) : 0;
    const kg = povratRoll ? estimateKgForMeters(povratRoll, meters) : 0;
    return (
        <div style={{ display: "grid", gridTemplateColumns: "minmax(320px, 430px) 1fr", gap: 16 }}>
            <div style={card}>
                <div style={{ fontWeight: 950, fontSize: 18, marginBottom: 6 }}>↩️ Povrat u magacin</div>
                <div style={{ color: "#64748b", fontSize: 13, marginBottom: 14 }}>Na telefonu prvo skeniraj QR kamerom, zatim izaberi hilznu i unesi spoljašnji prečnik.</div>
                <div style={{ display: "grid", gap: 10 }}>
                    {onOpenScanner && <button onClick={onOpenScanner} style={{ ...btn, background: "#0f172a", color: "#fff", padding: 14, fontSize: 15 }}>📷 Otvori kameru i skeniraj QR</button>}
                    <label><span style={lbl}>QR / broj rolne</span><input style={input} value={povratQr} onChange={(e) => setPovratQr(e.target.value)} placeholder="Skeniraj QR ili unesi broj rolne" /></label>
                    <button onClick={findPovratRoll} style={{ ...btn, background: "#0f172a", color: "#fff" }}>Pronađi rolnu</button>
                    {povratRoll && (povratNalozi || []).length > 0 && (
                        <label><span style={lbl}>Za koji nalog je povrat{(povratNalozi.length > 1) ? " (rolna je rezervisana za više naloga — izaberi)" : ""}</span>
                            <select style={{ ...input, ...(povratNalozi.length > 1 && !povratNalogRef ? { borderColor: "#f59e0b", background: "#fffbeb" } : {}) }} value={povratNalogRef} onChange={(e) => setPovratNalogRef(e.target.value)}>
                                {povratNalozi.length > 1 && <option value="">— izaberi nalog —</option>}
                                {povratNalozi.map((n) => <option key={n.nalog_ref} value={n.nalog_ref}>{n.nalog_ref}{n.alocirano_m ? (" · rez. " + Math.round(n.alocirano_m) + " m") : ""}</option>)}
                            </select>
                        </label>
                    )}
                    <label><span style={lbl}>Hilzna</span><select style={input} value={localForm.hilzna} onChange={(e) => updateLocal({ hilzna: e.target.value })} onBlur={syncLocal}><option value="FI76">FI 76 — računa se 100 mm</option><option value="FI152">FI 152 — računa se 180 mm</option></select></label>
                    <label><span style={lbl}>Spoljašnji prečnik rolne mm</span><input style={input} inputMode="decimal" value={localForm.spoljasnjiPrecnik} onChange={(e) => updateLocal({ spoljasnjiPrecnik: e.target.value })} onBlur={syncLocal} placeholder="npr. 420" /></label>
                    <label><span style={lbl}>Lokacija povrata</span><input style={input} value={localForm.lokacija} onChange={(e) => updateLocal({ lokacija: e.target.value })} onBlur={syncLocal} placeholder="npr. B-01-C-04" /></label>
                    {onOpenLocationScanner && <div style={{ padding: 10, background: "#eff6ff", border: "1px solid #bfdbfe", borderRadius: 12 }}><div style={{ fontSize: 12, color: "#1d4ed8", fontWeight: 900, marginBottom: 6 }}>QR lokacija: {locationProgressLabel(locationParts)}</div><button onClick={() => { syncLocal(); onOpenLocationScanner(); }} style={{ ...btn, background: "#2563eb", color: "#fff", width: "100%" }}>📍 Skeniraj lokaciju povrata</button></div>}
                    <label><span style={lbl}>Napomena</span><input style={input} value={localForm.napomena} onChange={(e) => updateLocal({ napomena: e.target.value })} onBlur={syncLocal} /></label>
                    <button onClick={() => confirmReturnToWarehouse(localForm)} disabled={!povratRoll} style={{ ...btn, background: povratRoll ? "#059669" : "#cbd5e1", color: "#fff", padding: 12 }}>Potvrdi povrat i štampaj novu etiketu</button>
                </div>
            </div>
            <div style={card}>
                <div style={{ fontWeight: 950, marginBottom: 12 }}>Obračun povrata</div>
                {!povratRoll ? <div style={{ color: "#64748b" }}>Nema izabrane rolne.</div> : <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(150px,1fr))", gap: 10 }}>
                    {[["Rolna", povratRoll.qr], ["Materijal", `${povratRoll.vrsta || "—"} · ${povratRoll.komercijalnaOznaka || ""}`], ["Debljina", `${povratRoll.debljina || "—"} µ`], ["Širina", `${povratRoll.sirina || "—"} mm`], ["Lokacija", locationLabel(localForm.lokacija || povratRoll.lokacija)], ["Izračunato m", `${fmt(meters, 0)} m`], ["Izračunato kg", `${fmt(kg, 2)} kg`]].map(([a, b]) => <div key={a} style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 12, padding: 12 }}><div style={{ fontSize: 11, color: "#64748b", fontWeight: 900 }}>{a}</div><div style={{ fontWeight: 950, marginTop: 4 }}>{b}</div></div>)}
                </div>}
                <div style={{ marginTop: 14, padding: 12, background: "#fffbeb", border: "1px solid #fde68a", borderRadius: 12, color: "#92400e", fontSize: 13 }}>
                    Formula koristi spoljašnji prečnik, efektivni prečnik hilzne i debljinu materijala. FI 76 se računa kao 100 mm, FI 152 kao 180 mm.
                </div>
            </div>
        </div>
    );
}


function PredlogTab({ card, input, btn, lbl, req, setReq, createReservationRequest, suggestedRolls, reserveForMaster }) {
    return <div style={{ display: "grid", gridTemplateColumns: "360px 1fr", gap: 16 }}><div style={card}><div style={{ fontWeight: 900, marginBottom: 12 }}>Zahtev materijala za nalog</div><div style={{ display: "grid", gap: 10 }}><label><span style={lbl}>Vrsta materijala</span><input style={input} value={req.vrsta} onChange={(e) => setReq({ ...req, vrsta: e.target.value })} /></label><label><span style={lbl}>Debljina µ</span><input style={input} type="number" value={req.debljina} onChange={(e) => setReq({ ...req, debljina: e.target.value })} /></label><label><span style={lbl}>Potrebna širina mm</span><input style={input} type="number" value={req.sirina} onChange={(e) => setReq({ ...req, sirina: e.target.value })} /></label><label><span style={lbl}>Potrebno metara</span><input style={input} type="number" value={req.potrebniM} onChange={(e) => setReq({ ...req, potrebniM: e.target.value })} /></label><button onClick={createReservationRequest} style={{ ...btn, background: "#2563eb", color: "#fff" }}>Sačuvaj zahtev za nalog</button></div></div><div style={card}><div style={{ fontWeight: 900, marginBottom: 12 }}>Predložene rolne iz magacina</div><div style={{ overflowX: "auto" }}><table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}><thead><tr style={{ background: "#f8fafc" }}>{["QR", "Materijal", "Širina", "m", "kg", "Lokacija", "Ocena", "Akcija"].map(h => <th key={h} style={{ padding: 10, textAlign: "left", borderBottom: "1px solid #e2e8f0" }}>{h}</th>)}</tr></thead><tbody>{suggestedRolls.map((r) => <tr key={r.qr}><td style={cell}><b>{r.qr}</b></td><td style={cell}>{r.vrsta} · {r.komercijalnaOznaka}</td><td style={cell}>{r.sirina} mm</td><td style={cell}>{fmt(r.duzina, 0)}</td><td style={cell}>{fmt(r.kg, 2)}</td><td style={cell}>{r.lokacija}</td><td style={cell}>{r.pokriva ? "✅ Pokriva" : `⚠️ Fali ${fmt(Math.abs(r.ostatak), 0)} m`}</td><td style={cell}><button onClick={() => reserveForMaster(r)} style={{ ...btn, background: "#fef3c7", color: "#92400e" }}>Rezerviši</button></td></tr>)}</tbody></table>{suggestedRolls.length === 0 && <div style={{ padding: 24, textAlign: "center", color: "#64748b" }}>Nema dostupnih rolni koje odgovaraju zahtevu. Dodaj rolnu ili promeni kriterijum.</div>}</div></div></div>;
}
