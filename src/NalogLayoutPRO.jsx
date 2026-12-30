// MAROPACK NalogLayoutPRO — verzija sa: cekajTpl (bez prazne štampe na prelasku),
// nalog za lakiranje, rolne pod-vrsta/proizvođač, A4 fontovi. [build v52]
// v52: štampa preko cele A4 strane (reset predaka kroz :has), bez "…" sečenja u karticama.
import React from "react";
import QRCode from "qrcode";
import { enrichNalogForPrint, normalizeLayers, safeJson } from "./utils/nalogDataLink";
import { pantoneHex } from "./data/pantone.js";
import { translate, useLang } from "./LanguageProvider.jsx";
import CrtezKese, { KesaPrednja, kesaToConfig, TIPOVI } from "./CrtezKese.jsx";
import spulnaTechnicalDrawing from "./assets/spulna_technical_drawing.png";
import { kutijaPoKljucu, KUTIJA_LBL } from "./kutije.js";
import { toCrtezKesa, KESA_OPCIJE, KESA_GRUPE, KESA_TIP_PRESET, FOOD_TEXT, opcijaNaloga } from "./kesaOpcije.js";
import { tabakSkicaSVG, polucrevoSkicaSVG, flipInfoIzFaza } from "./components/RolnaPerfViews.jsx";
import { supabase } from "./supabase";

/* ---------- helpers ---------- */
let LANG = "sr";
// Korona tretman (folija) — postavlja se u buildPagesHTML iz templejta i provlači
// se na SVE naloge preko identBlock (prikazuje se samo kad je uneto).
let KORONA = null;
let _PID2 = 0; // jedinstven id za SVG pattern (mikro perforacija na nalogu)
function T(k, f) { return translate(LANG, k, f); }
function num(v) { return Number(String(v ?? 0).toString().replace(/\s/g, "").replace(",", ".")) || 0; }
function val(v, f = "—") { return v === undefined || v === null || v === "" ? f : v; }
// Širina rolne je CRVENA (ivični otpad) SAMO kad posle rezanja na cele trake
// (idealne/ciljne širine) ostane stvarni višak. Matična rolna koja je čist
// višekratnik (npr. 1440 = 3×480, otpad 0) NIJE otpad → ostaje crna.
function sirImaOtpad(vSir, refSir) {
    vSir = num(vSir); refSir = num(refSir);
    if (!vSir || !refSir) return false;
    var n = Math.floor((vSir + 0.5) / refSir);
    if (n < 1) return false;
    return (vSir - n * refSir) > 3;
}
function pick(o, ks, f = "") { for (const k of ks) if (o && o[k] !== undefined && o[k] !== null && o[k] !== "") return o[k]; return f; }
function fmtN(n) { const x = Number(n || 0); return Number.isFinite(x) ? x.toLocaleString("sr-RS", { maximumFractionDigits: 1 }) : "—"; }

function vrstaColor(v) {
    const x = String(v || "").toUpperCase();
    if (x.includes("PET")) return "#3b82f6";
    if (x.includes("ALU")) return "#9aa3af";
    if (x.includes("OPA") || x.includes("OPP") === false && x.includes("PA")) return "#14b8a6";
    if (x.includes("CPP") || x.includes("OPA")) return "#14b8a6";
    if (x.includes("BOPP") || x.includes("PE") || x.includes("LDPE") || x.includes("LLDPE")) return "#f59e0b";
    if (x.includes("PAPIR") || x.includes("PAPER")) return "#d4a574";
    return "#64748b";
}
function _perfRupe(t){ var s=String(t==null?"":t); return s==="rupe"||s==="laserska"; }
function bojaHex(b) {
    if (!b) return "#e2e8f0";
    if (b.tip === "Bela") return "#ffffff";
    if (b.tip === "Lak") return "#e2e8f0";
    return pantoneHex(b.oznaka || b.boja || b.naziv) || b.hex || "#94a3b8";
}

const _gdCache = typeof WeakMap !== "undefined" ? new WeakMap() : null;
function getData(nalog) {
    // Keš: getData se zove iz buildD, buildLayers, citajRolne, kesaD, spulnaD...
    // Bez keša se isti JSON iz baze parsira 5+ puta po nalogu — to je bilo glavno usporenje.
    if (_gdCache && nalog && typeof nalog === "object") {
        const hit = _gdCache.get(nalog);
        if (hit) return hit;
    }
    const out = _getData(nalog);
    if (_gdCache && nalog && typeof nalog === "object") _gdCache.set(nalog, out);
    return out;
}
function _getData(nalog) {
    const linked = enrichNalogForPrint(nalog || {});
    const od = safeJson(linked.order_data, {}) || {};
    const resObj = safeJson(linked.res, {}) || {};
    const rezObj = safeJson(linked.rezultati, {}) || {};
    const parObj = safeJson(linked.parametri, {}) || {};
    const parRes = safeJson(parObj.res, {}) || {};
    const embTpl = resObj.template || rezObj.template || parRes.template || parObj.template || null;
    const tpl = safeJson(linked.product_template || linked.template || od.template || embTpl, {}) || {};
    const templateData = safeJson(linked.templateData || tpl.data || od.templateData, {}) || {};
    const t = templateData && Object.keys(templateData).length ? templateData : tpl;
    const folija = linked.folija || od.folija || t.folija || (t.data && t.data.folija) || {};
    const kesa = linked.kesa || od.kesa || t.kesa || (t.data && t.data.kesa) || {};
    const spulna = linked.spulna || od.spulna || t.spulna || (t.data && t.data.spulna) || {};
    const tabak = linked.tabak || od.tabak || t.tabak || (t.data && t.data.tabak) || {};
    const polucrevo = linked.polucrevo || od.polucrevo || t.polucrevo || (t.data && t.data.polucrevo) || {};
    const pdf = linked.pdf || od.pdf || t.pdf || {};
    return { linked, od, t, folija, kesa, spulna, tabak, polucrevo, pdf };
}

function buildLayers(nalog) {
    const { od, folija, kesa, spulna, tabak, polucrevo } = getData(nalog);
    const tip_ = String(nalog.tip_proizvoda || nalog.tip || "").toLowerCase();
    const jeKesa = tip_.includes("kes");
    const jeSpulna = tip_.includes("spul") || tip_.includes("špul");
    const jeTabak = tip_.includes("tabak") || tip_.includes("tabac");
    const jePolucrevo = tip_.includes("polucrev") || tip_.includes("crevo") || tip_.includes("creva");
    const src = jePolucrevo ? polucrevo : jeTabak ? tabak : (jeSpulna ? spulna : (jeKesa ? kesa : folija));
    const normalized = normalizeLayers(nalog, nalog.tip_proizvoda || nalog.tip) || [];
    const arr = (Array.isArray(od.materijali) && od.materijali.length ? od.materijali : (Array.isArray(src.layers) && src.layers.length ? src.layers : normalized)) || [];
    return arr.slice(0, 6).map((m, i) => ({
        n: m.vrsta || m.materijal || m.material || m.naziv || ("Sloj " + (i + 1)),
        pv: m.pod_vrsta || m.podvrsta || m.podVrsta || "",
        oz: m.oznaka || m.oznaka_materijala || "",
        pr: m.proizvodjac || m.proizvođač || "",
        u: num(m.debljina ?? m.deb),
        gm2: num(m.gm2 ?? m.gsm ?? m.tezina),
        koef: num(m.koef ?? m.koeficijent),
        c: vrstaColor(m.vrsta),
        uloga: m.uloga || ((m.stampa || m.stamp || m["Š"]) ? "štampan" : ""),
        st: (m.stampa || m.stamp || m["Š"]) ? 1 : 0,
        lak: (m.lak || m.lakiranje || m["K"]) ? 1 : 0,
        sirina: num(m.sirina || m.sirina_mm),
    }));
}

/* ---------- D (podaci za v6) ---------- */
function buildD(nalog) {
    const { od, t, folija, kesa, spulna, tabak, polucrevo } = getData(nalog);
    const jeKesa = String(nalog.tip_proizvoda || nalog.tip || "").toLowerCase().includes("kes");
    const jeSpulna = /spul|špul/.test(String(nalog.tip_proizvoda || nalog.tip || "").toLowerCase());
    const jeTabak = /tabak|tabac/.test(String(nalog.tip_proizvoda || nalog.tip || "").toLowerCase());
    const jePolucrevo = /polucrev|crevo|creva/.test(String(nalog.tip_proizvoda || nalog.tip || "").toLowerCase());
    const LAY = buildLayers(nalog);
    const TOTu = LAY.reduce((s, l) => s + l.u, 0);
    // TABAK — prave metrike (matična rolna → tabaci), da materijal/štampa strane ne pokazuju folija-nule.
    const tabakM = jeTabak ? (function () {
        const tb = tabak || {};
        const W = num(tb.sirina), L = num(tb.duzina);
        const WM = num(tb.sirinaMaterijala) || num(t.idealnaSirinaMaterijala) || 0;
        const kom = num(tb.kolicina);
        const ban = (WM > 0 && W > 0) ? Math.max(1, Math.floor(WM / W)) : 1;
        const redova = ban > 0 ? Math.ceil(kom / ban) : kom;
        const mMat = Math.round(redova * (L / 1000));
        return { W, L, WM, kom, ban, mMat, korak: L };
    })() : null;
    // POLUCREVO — folija presavijena po dužini. Ravna (flat) traka = 2×širina (+falta).
    // N traka iz matične; presavijanje ne menja dužinu → metri polucreva = metri flat-trake.
    const pcM = jePolucrevo ? (function () {
        const pc = polucrevo || {};
        const prz = pc.rezanje || {};
        const sir = num(pc.sirina);
        const falta = pc.imaFalta ? num(pc.falta) : 0;
        const klapna = pc.imaKlapna ? num(pc.klapna) : 0;
        const flat = sir > 0 ? (2 * sir + falta + klapna) : 0;
        const WM = num(prz.sirinaMaterijala) || num(pc.sirinaMaterijala) || num(t.idealnaSirinaMaterijala) || 0;
        const rucnoN = Math.floor(num(prz.brojTrakaOverride));
        const N = rucnoN > 0 ? rucnoN : (WM > 0 && flat > 0 ? Math.max(1, Math.floor(WM / flat)) : 1);
        return { sir, falta, klapna, imaKlapna: !!pc.imaKlapna, flat, WM, N, jed: String(pc.jedinicaUnosa || "m").toLowerCase(), kol: num(pc.kolicina), skart: num(pc.skart) || 5 };
    })() : null;
    // Poručena količina + JEDINICA (m / kom / kg). Konverzija u metre GOTOVE trake ide niže,
    // kad su poznati broj traka (N), korak i g/m². Ranije se sirovih 1000 (npr. kg) uzimalo
    // kao metri → pogrešno "1.000 m" i "15 kg". Sada: 1000 kg → prava dužina + prava kilaža.
    const jedinica = jePolucrevo ? (pcM ? pcM.jed : "m") : jeTabak ? "kom" : String(t.jedinicaUnosa || nalog.jedinica_unosa || nalog.jedinicaUnosa || od.jedinica_unosa || od.jedinicaUnosa || "m").toLowerCase();
    const zadatoV = jePolucrevo ? (pcM ? pcM.kol : 0) : jeTabak ? (tabakM ? tabakM.kom : 0) : (num(t.porucenaKolicina) || num(nalog.porucena_kolicina) || num(od.porucena_kolicina) || num(od.kolicina) || 0);
    const skartPct = num(t.folijaSkart) || num((folija.rezanje || {}).skart) || 5;
    const metrazaDirekt = num(nalog.metraza || nalog.kol || nalog.kolicina) || 0; // ako je već u metrima trake
    let kolicina = 0; // metri GOTOVE trake — postavlja se niže, posle broja traka
    const rz = folija.rezanje || {};
    const fr = folija.finalRoll || {};
    // Štampa: za kesu uzmi kesa.stampa (pun blok kao kod folije), inače folija.stampa.
    // Tako nalog za štampu KESE prikazuje mašinu, boje i dizajn na rolni — isto kao folija.
    const st = (jeKesa ? (kesa && kesa.stampa) : jeTabak ? (tabak && tabak.stampa) : jePolucrevo ? (polucrevo && polucrevo.stampa) : (folija && folija.stampa)) || {};
    let sirinaMat = (jePolucrevo && pcM && pcM.WM) ? pcM.WM : (jeTabak && tabakM && tabakM.WM) ? tabakM.WM : (num(rz.sirinaMaterijala) || num(t.idealnaSirinaMaterijala) || num(LAY[0] && LAY[0].sirina) || num(nalog.sirina) || 840);

    // rezanje - MORA pre kgF, jer broj traka ulazi u obracun kilaze
    let lanes = Array.isArray(rz.sirineTraka) && rz.sirineTraka.length ? rz.sirineTraka.map(num).filter(Boolean) : [];
    if (typeof rz.sirineTraka === "string" && !lanes.length) lanes = String(rz.sirineTraka).split(",").map(num).filter(Boolean);
    if (!lanes.length && Array.isArray(rz.trake) && rz.trake.length) lanes = rz.trake.map((x) => num(x.sirina || x.width)).filter(Boolean);
    if (!lanes.length && num(rz.brojTraka) && num(rz.sirinaTrake)) lanes = Array.from({ length: num(rz.brojTraka) }, () => num(rz.sirinaTrake));
    // POLUCREVO — trake su ravne folije širine flat (2×širina+falta), N komada popreko.
    if (jePolucrevo && pcM && pcM.flat > 0) lanes = Array.from({ length: pcM.N }, () => pcM.flat);
    let usedW = lanes.reduce((s, x) => s + x, 0);
    let otpad = num(rz.otpad) || Math.max(0, sirinaMat - usedW);

    // KESA — pre-korak „perforacija/rezanje" na rezaču: traka = IDEALNA ŠIRINA kese
    // (2×izabrana+klapna+falta), ban = širina_materijala ÷ idealna, ivični otpad = ostatak.
    // Bez ovoga je ta strana vukla folija-polja (prazno → 8×85, pogrešan otpad).
    if (jeKesa && (kesa.perforacijaPreKese || kesa.formiranjePreKese)) {
        const _ko = kesa.orijentacija || "sirina";
        const _kH = num(kesa.duzina), _kW = num(kesa.sirina), _kKL = num(kesa.klapna), _kFA = num(kesa.falta);
        const _kIdeal = Math.round(_ko === "duzina" ? (2 * _kH + _kKL + _kFA) : (2 * _kW + _kKL + _kFA));
        const _kMat = num(kesa.sirinaMaterijala) || num(t.idealnaSirinaMaterijala) || _kIdeal;
        if (_kIdeal > 0) {
            const _ban = Math.max(1, Math.floor(_kMat / _kIdeal));
            sirinaMat = _kMat;
            lanes = Array.from({ length: _ban }, () => _kIdeal);
            usedW = _ban * _kIdeal;
            otpad = Math.max(0, _kMat - usedW);
        }
    }

    // FORMATIRANJE → REZANJE: ako je ISPRED rezanja bilo formatiranje, ulazna širina je IZLAZ
    // formatiranja (ciljna, npr. 500), a NE matična rolna (1000). RUČNO uneta širina
    // (rz.sirinaMaterijala) i dalje ima prednost. PregledNalogaPRO prosleđuje nalog._formatCiljna.
    const _formCiljna = num(nalog._formatCiljna) || 0;
    if (_formCiljna > 0 && !num(rz.sirinaMaterijala)) {
        sirinaMat = _formCiljna;
        // Ako broj traka nije zadat, izračunaj ga iz širine ÷ širine trake (npr. 500 ÷ 150 = 3).
        if (!lanes.length && num(rz.sirinaTrake) > 0) {
            const _nt = Math.floor(sirinaMat / num(rz.sirinaTrake));
            if (_nt >= 1) lanes = Array.from({ length: _nt }, function () { return num(rz.sirinaTrake); });
        }
        usedW = lanes.reduce(function (s, x) { return s + x; }, 0);
        otpad = num(rz.otpad) || Math.max(0, sirinaMat - usedW);
    }

    // ---- OBRACUN (ispravljeno) ----
    // `kolicina` = metri GOTOVE TRAKE. Rezanje NE skracuje duzinu - multiplicira je po traci.
    // Zato je maticna rolna N puta KRACA, i po njoj se racuna kilaza.
    const N = (jePolucrevo && pcM) ? pcM.N : (jeTabak && tabakM) ? tabakM.ban : (lanes.length || num(rz.brojTraka) || 1);
    const korak = (jePolucrevo) ? 0 : (jeTabak && tabakM) ? tabakM.korak : (num(t.dimenzijaDuzina) || 0);
    // --- Konverzija poručene količine u METRE GOTOVE TRAKE (isti model kao folijaObracun) ---
    const totalGm2D = LAY.reduce((s, l) => s + (num(l.gm2) || 0), 0);
    const sirMatM = sirinaMat / 1000, korakM = korak / 1000;
    if (zadatoV > 0) {
        if (jedinica === "kom") kolicina = zadatoV * korakM;                       // kom × korak = metri trake
        else if (jedinica === "kg") {                                              // kg → m² → matična → traka
            const m2 = totalGm2D > 0 ? (zadatoV * 1000) / totalGm2D : 0;
            const mMat = sirMatM > 0 ? m2 / sirMatM : 0;
            kolicina = mMat * N;
        } else kolicina = zadatoV;                                                 // "m" = metri gotove trake
    } else {
        kolicina = metrazaDirekt;
    }
    const metriMat = (jeTabak && tabakM) ? tabakM.mMat : (N > 0 ? kolicina / N : kolicina);
    const komPoTraci = korak > 0 ? Math.round(metriMat * 1000 / korak) : 0;
    const komUkupno = (jeTabak && tabakM) ? tabakM.kom : komPoTraci * N;
    const kgF = (metriMat / 1000) * (sirinaMat / 1000);   // bilo: kolicina umesto metriMat

    // boje (stanica \u00b7 boja \u00b7 tip \u00b7 anilox \u00b7 kli\u0161e)
    const boje = (Array.isArray(st.boje) ? st.boje : []).map((b, i) => ({
        sw: bojaHex(b),
        stanica: i + 1,
        oznaka: b.oznaka || b.tip || "boja",
        tip: b.tip || "",
        anilox: b.aniloks || b.anilox || b.aniloks || "",
        klise: b.klise || "",
        pokrivenost: b.pokrivenost || b.pokrivenost_pct || "",
        odnos: b.odnos || b.odnos_razredjivaca || "",
        lab: (i + 1) + "\u00b7" + (b.oznaka || b.tip || "boja") + (b.klise ? "\u00b7" + b.klise : ""),
    }));
    // perforacija — folija (perforacija/formati) ili KESA (pre-korak „perforacija pre kese", isti oblik iz PerforacijaEditor-a)
    // VAŽNO: perforacija se podešava na FOLIJA-nivou (form.folija.perforacija), ali `folija` ovde
    // zna da bude razrešen iz praznijeg izvora (order_data/linked) bez perforacije, a u formati-režimu
    // može da živi i PO FORMATU ili u planu. Zato je tražimo redom na svim mestima — da se uvek prikaže.
    const _validPerf = (c) => (c && typeof c === "object" && c.nema !== true &&
        (!!c.tip || (Array.isArray(c.linije) && c.linije.length) || num(c.kolone || c.brojKolona) > 0 || c.enabled === true || !!c.poprecna_perf || !!c.mikroperforacija)) ? c : null;
    const _folijaPerf = (function () {
        // 1) direktno folija / templejt-folija / order_data-folija
        var kand = [folija && folija.perforacija, t && t.folija && t.folija.perforacija, od && od.folija && od.folija.perforacija];
        for (var i = 0; i < kand.length; i++) { var v = _validPerf(kand[i]); if (v) return v; }
        // 2) po formatu (formati režim: perforacija na pojedinačnom formatu)
        var fmts = (folija && folija.formati) || (t && t.folija && t.folija.formati) || [];
        if (Array.isArray(fmts)) for (var j = 0; j < fmts.length; j++) { var vf = _validPerf(fmts[j] && fmts[j].perforacija); if (vf) return vf; }
        // 3) iz plana formatiranja (perfById) — prva stavka sa perforacijom
        var _par = nalog && nalog.parametri; if (typeof _par === "string") { try { _par = JSON.parse(_par); } catch (e) { _par = null; } }
        var plan = (_par && _par.plan_formatiranja) || (t && t.plan_formatiranja) || null;
        var pb = plan && plan.perfById;
        if (pb) for (var k in pb) { if (pb[k]) { var vp = _validPerf(pb[k].perforacija); if (vp) return vp; } }
        return null;
    })();
    const pf = _folijaPerf
        ? _folijaPerf
        : (jePolucrevo && polucrevo.perforacija && typeof polucrevo.perforacija === "object") ? polucrevo.perforacija
            : (kesa.perforacija && typeof kesa.perforacija === "object" && (kesa.perforacijaPreKese || kesa.formiranjePreKese)) ? kesa.perforacija
                : {};
    // Orijentacija FINALNE ROLNE za REZANJE uvek dolazi iz PERFORACIJSKE sekcije (dizajnRotacija) —
    // i kada je „Nema perforacije" čekirano. Tada perforacija NE postoji (pf je prazno, ne crta se),
    // ali orijentacija rolne za rezanje je i dalje ona zadata u toj sekciji. Zato je čitamo iz
    // SIROVOG perforacija objekta, nezavisno od „nema"/validnosti.
    const _perfRot = (function () {
        var ima = function (v) { return v !== undefined && v !== null && v !== ""; };
        var kand = [folija && folija.perforacija, t && t.folija && t.folija.perforacija, od && od.folija && od.folija.perforacija];
        var fmts = (folija && folija.formati) || (t && t.folija && t.folija.formati) || [];
        if (Array.isArray(fmts)) for (var j = 0; j < fmts.length; j++) { if (fmts[j] && fmts[j].perforacija) kand.push(fmts[j].perforacija); }
        for (var i = 0; i < kand.length; i++) { var c = kand[i]; if (c && typeof c === "object" && ima(c.dizajnRotacija)) return c.dizajnRotacija; }
        return null;
    })();
    // Perforacijski objekat koji NOSI orijentaciju dizajna (rotacija/ogledalo/ručne korekcije štampe).
    const _perfOri = (function () {
        var ima = function (v) { return v !== undefined && v !== null && v !== ""; };
        var kand = [folija && folija.perforacija, t && t.folija && t.folija.perforacija, od && od.folija && od.folija.perforacija];
        var fmts = (folija && folija.formati) || (t && t.folija && t.folija.formati) || [];
        if (Array.isArray(fmts)) for (var j = 0; j < fmts.length; j++) { if (fmts[j] && fmts[j].perforacija) kand.push(fmts[j].perforacija); }
        for (var i = 0; i < kand.length; i++) { var c = kand[i]; if (c && typeof c === "object" && (ima(c.dizajnRotacija) || ima(c.dizajnZrcalo) || ima(c.stampaManualDeg) || ima(c.stampaManualMir))) return c; }
        return (pf && typeof pf === "object") ? pf : {};
    })();
    // Spisak faza (za računanje okreta štampa↔finalna rolna).
    const _fazeNaloga = Array.isArray(t && t.faze) ? t.faze : (Array.isArray(od && od.faze) ? od.faze : []);
    // kg (svi slojevi na matičnoj rolni) + jedinica koju je korisnik zadao + da li ima perforacije
    const kgUkupno = LAY.reduce((s, l) => s + (num(l.gm2) || 0) * kgF, 0);
    // + dodatak (škart): matična rolna i kilaža koje se stvarno skidaju iz magacina
    const metriMatPlus = Math.ceil(metriMat * (1 + skartPct / 100));
    const kgPlus = kgUkupno * (1 + skartPct / 100);
    // Perforacija se crta na nalogu SAMO kad STVARNO postoji — isto kao u editoru (RolnaPerfViews):
    // bar jedna linija sa POZICIJOM (poz nije prazno i numeričko je), ili zona sa sadržajem,
    // ili makro/kolone/kesa-flag. Sam izbor TIPA (npr. „linija") bez ijedne unete linije NE znači
    // da ima perforacije — ranije je to pogrešno crtalo perforaciju kad nije uneta.
    const _perfLin = Array.isArray(pf && pf.linije) && pf.linije.some(function (l) { return l && String(l.poz) !== "" && !isNaN(parseFloat(l.poz)); });
    const _perfZona = /zona/i.test(String((pf && pf.tip) || "")) && Array.isArray(pf && pf.zone) && pf.zone.some(function (z) { return z && (num(z.odLeve) > 0 || num(z.sirina) > 0); });
    const _perfLegacy = !!pf && (String(pf.pozLeve != null ? pf.pozLeve : "") !== "" || String(pf.pozDesne != null ? pf.pozDesne : "") !== "");
    const imaPerforaciju = !!pf && pf.nema !== true && (pf.enabled === true || num(pf.kolone || pf.brojKolona) > 0 || _perfLin || _perfZona || _perfLegacy || !!pf.poprecna_perf || !!pf.mikroperforacija);
    // Prečnik ↔ dužina rolne: uneseš jedno, drugo se računa iz ukupne debljine (µm) + hilzne
    const nHilzna = num(rz.precnikHilzne) || num(fr.hilzna) || num(st.precnikHilzne) || 76;
    const debUm = TOTu;
    let ePrecnik = num(rz.precnikRolne) || num(fr.precnik) || 0;
    let eDuzinaRolne = num(rz.duzinaRolne) || 0;
    let autoPrecnik = false, autoDuzina = false;
    if (debUm > 0 && nHilzna > 0) {
        const rr = nHilzna / 2;
        if (!ePrecnik && eDuzinaRolne > 0) { ePrecnik = Math.round(2 * Math.sqrt(rr * rr + (eDuzinaRolne * debUm) / Math.PI)); autoPrecnik = true; }
        else if (!eDuzinaRolne && ePrecnik > 0) { eDuzinaRolne = Math.max(0, Math.round(Math.PI * ((ePrecnik / 2) * (ePrecnik / 2) - rr * rr) / debUm)); autoDuzina = true; }
    }
    // Napomene: globalna (templejt/nalog) + po operaciji — prikazuju se u nalozima ako su upisane
    // Napomena PO OPERACIJI — prvo iz jedinstvenog t.napomene[op] (unosi se u templejtu),
    // pa fallback na stara mesta (folija/kesa/spulna pod-objekti). Radi za sve tipove.
    const napOp = (t && t.napomene) || {};
    const sp = spulna || {};
    const nap = {
        global: nalog.napomena || od.napomena || t.napomena || folija.napomena || "",
        materijal: napOp.materijal || folija.materijalNapomena || kesa.materijalNapomena || sp.materijalNapomena || (folija.materijal && folija.materijal.napomena) || "",
        stampa: napOp.stampa || (st && st.napomena) || "",
        kasiranje: napOp.kasiranje || (folija.kasiranje && folija.kasiranje.napomena) || (kesa.kasiranje && kesa.kasiranje.napomena) || (spulna.kasiranje && spulna.kasiranje.napomena) || (tabak && tabak.kasiranje && tabak.kasiranje.napomena) || (polucrevo && polucrevo.kasiranje && polucrevo.kasiranje.napomena) || "",
        lakiranje: napOp.lakiranje || (folija.lakiranje && folija.lakiranje.napomena) || "",
        rezanje: napOp.rezanje || (rz && rz.napomena) || (folija.kpdf && folija.kpdf.napomena) || (folija.perforacija && folija.perforacija.napomena) || (kesa && kesa.formiranjeNapomena) || "",
        kesa: napOp.kesa || (kesa && kesa.izradaNapomena) || (kesa && kesa.napomena) || "",
        formatiranje: napOp.formatiranje || (folija.formatiranje && folija.formatiranje.napomena) || (sp.formatiranje && sp.formatiranje.napomena) || "",
        spulna: napOp.spulna || sp.napomena || (folija.spulna && folija.spulna.napomena) || ""
    };
    const ukupnoMetara = (lanes.length || 1) * metriMat;   // zbir metraže svih traka
    return {
        kgUkupno, jedinica, imaPerforaciju, nap, ukupnoMetara,
        zadatoV, skartPct, metriMatPlus, kgPlus,
        broj: nalog.master_broj || nalog.broj_naloga || nalog.broj || "—",
        datum: nalog.datum || (function () { var d = nalog.created_at || nalog.datum_kreiranja || nalog.createdAt || nalog.inserted_at; var dt = d ? new Date(d) : null; return (dt && !isNaN(dt.getTime())) ? dt.toLocaleDateString("sr-RS") : new Date().toLocaleDateString("sr-RS"); })(),
        rok: (function () {
            var r = nalog.rok || nalog.datum_isporuke || od.rok || od.datum_isporuke || t.rok || t.datumIsporuke || t.rokIsporuke || "";
            var m = String(r).match(/^(\d{4})-(\d{2})-(\d{2})/);   // ISO (date input) → DD.MM.YYYY
            if (m) return m[3] + "." + m[2] + "." + m[1] + ".";
            return r || "—";
        })(),
        // Nedelja isporuke (KW) — iz naloga/parametara/templejta (prikazuje se uz Rok).
        nedelja: (function () {
            var p = nalog.parametri;
            try { if (typeof p === "string") p = JSON.parse(p); } catch (e) { p = null; }
            return (p && (p.nedelja_isporuke || p.nedeljaIsporuke)) || nalog.nedelja_isporuke || t.nedeljaIsporuke || t.nedelja_isporuke || od.nedeljaIsporuke || od.nedelja_isporuke || "";
        })(),
        kupac: nalog.kupac || od.kupac || t.kupac || "—",
        proizvod: nalog.proizvod || nalog.naziv || (od.proizvod && od.proizvod.naziv) || t.naziv || "—",
        sifra: nalog.sifra || od.sifra || t.sifra || "—",
        // Broj naloga iz PIS-a — provlači se kroz svaku operaciju (prikazuje se ispod naslova)
        pis: (function () {
            var p = nalog.parametri;
            try { if (typeof p === "string") p = JSON.parse(p); } catch (e) { p = null; }
            return (p && (p.pis_broj || p.pisBroj)) || t.pisBroj || t.pis_broj || od.pisBroj || od.pis_broj || nalog.pis_broj || "";
        })(),
        // Broj porudžbine — ide uz PIS broj (prikazuje se na istom mestu u nalogu)
        porudzbina: (function () {
            var p = nalog.parametri;
            try { if (typeof p === "string") p = JSON.parse(p); } catch (e) { p = null; }
            return (p && (p.broj_porudzbine || p.brojPorudzbine)) || t.brojPorudzbine || t.broj_porudzbine || od.brojPorudzbine || od.broj_porudzbine || nalog.broj_porudzbine || "";
        })(),
        tipLabel: (jePolucrevo ? "Polucrevo" : jeTabak ? "Tabak" : jeSpulna ? "Špulna" : jeKesa ? "Kesa" : "Folija") + (LAY.length ? " · " + LAY.length + " sloja" : ""),
        // Dimenzije: širina × dužina KOMADA (mm). Tabak: dimenzija tabaka (š×d). Ako dužina komada
        // nije upisana, prikaži METRAŽU FINALNE ROLNE (izračunatu iz prečnika ili unetu u rezanju).
        dimenzije: (jePolucrevo && pcM && pcM.sir)
            ? (pcM.sir + " mm (polucrevo) · ravno " + pcM.flat + " mm")
            : (jeTabak && tabakM && tabakM.W && tabakM.L)
            ? (tabakM.W + " × " + tabakM.L + " mm")
            : (num(t.dimenzijaDuzina)
                ? ((num(t.dimenzijaSirina) || "?") + " × " + num(t.dimenzijaDuzina) + " mm")
                : ((num(t.dimenzijaSirina) || "?") + " mm × " + (eDuzinaRolne ? (fmtN(eDuzinaRolne) + " m rolna") : "?"))),
        kom: (jedinica === "kom" && zadatoV) ? zadatoV : (od.kom || t.porucenaKolicinaKom || nalog.kom || (komUkupno || "—")),
        kolicina, sirinaMat, kgF, LAY, TOTu, boje, formatCiljna: _formCiljna,
        // Širina ŠTAMPE (mm) za potrošnju boje — koliko je motiv širok preko materijala.
        // Ako nije uneta → koristi se širina materijala (normalni nalozi pune celu širinu).
        // Kod montaže / pomerenog motiva upiše se stvarna širina štampe (manja od materijala).
        sirinaStampe: num(st.sirinaStampe) || num(st.sirina_stampe) || 0,
        // Cene €/kg (override po proizvodu) i ručni trošak po kg — sa templejta (stampa.ceneBoje / stampa.trosakBoje).
        ceneBoje: (st.ceneBoje && typeof st.ceneBoje === "object") ? st.ceneBoje : null,
        trosakBoje: (st.trosakBoje && typeof st.trosakBoje === "object") ? st.trosakBoje : null,
        // ID operacije (za pamćenje izbora na nalogu, npr. raspored ivičnog otpada)
        opId: nalog.id || nalog.op_id || nalog.operativni_nalog_id || "",
        // Idealna širina materijala (iz proizvoda/templejta) — da se uporedi sa stvarno korišćenom rolnom
        idealnaSir: num(t.idealnaSirinaMaterijala) || num(od.idealnaSirinaMaterijala) || 0,
        // Korona tretman (folija) — provlači se na sve naloge
        koronaTretman: t.koronaTretman || t.korona || od.koronaTretman || nalog.korona_tretman || "",
        koronaNapomena: t.koronaNapomena || od.koronaNapomena || nalog.korona_napomena || "",
        metriMat, N, korak, komPoTraci, komUkupno, jeKesa, jeSpulna, jeTabak, jePolucrevo,
        // POLUCREVO — podaci za rezanje (var/otvor) i pravljenje creva
        polucrevo: jePolucrevo ? {
            sir: pcM ? pcM.sir : 0, flat: pcM ? pcM.flat : 0, falta: pcM ? pcM.falta : 0,
            klapna: pcM ? pcM.klapna : 0, imaKlapna: !!polucrevo.imaKlapna,
            imaVar: !!polucrevo.imaVar, imaFalta: !!polucrevo.imaFalta,
            suprotnaIvica: (polucrevo.rezanje && polucrevo.rezanje.suprotnaIvica) || (polucrevo.imaVar ? "var" : "otvor"),
            pravljenjeCreva: polucrevo.pravljenjeCreva || {},
        } : null,
        dizajn: (st.dizajn && typeof st.dizajn === "object") ? st.dizajn : {},
        // Više dizajna na rolni (montaža) — folija: dizajni[] + trake[]; fotomarker/QR su u slici.
        viseDizajna: (st.viseDizajna && typeof st.viseDizajna === "object") ? st.viseDizajna : { enabled: false },
        // Dizajn NA FINALNOJ ROLNI (rezanje): ista slika kao štampa, ali rotacija koju je
        // korisnik zadao u templejtu pod "Dizajn na finalnoj rolni" (perforacija.dizajnRotacija).
        dizajnRolna: (function () {
            var base = (st.dizajn && typeof st.dizajn === "object") ? st.dizajn : {};
            // Orijentacija iz PERFORACIJSKE sekcije (važi i kad je „nema perforacije");
            // fallback na pf.dizajnRotacija, pa na rotaciju štampa-dizajna.
            var rot = (_perfRot !== null && _perfRot !== undefined && _perfRot !== "") ? _perfRot
                : ((pf.dizajnRotacija !== undefined && pf.dizajnRotacija !== null && pf.dizajnRotacija !== "") ? pf.dizajnRotacija : base.rotacija);
            return Object.assign({}, base, { rotacija: rot });
        })(),
        // Dizajn NA ŠTAMPI: orijentacija finalne rolne OKRENUTA po fazama (svaki prolaz posle
        // štampe = 180°). Mirror iz ogledala finalne rolne × ručne korekcije. Operater štampe
        // drži ovaj prikaz — da postavi klišee/dizajn kako treba da bi na kraju finalna rolna bila ispravna.
        dizajnStampa: (function () {
            var base = (st.dizajn && typeof st.dizajn === "object") ? st.dizajn : {};
            var ima = function (x) { return x !== undefined && x !== null && x !== ""; };
            var finalRot = (_perfRot !== null && _perfRot !== undefined && _perfRot !== "") ? _perfRot
                : (ima(_perfOri.dizajnRotacija) ? _perfOri.dizajnRotacija : (base.rotacija || 0));
            var finalMir = (base.zrcalo != null) ? Number(base.zrcalo) : (ima(_perfOri.dizajnZrcalo) ? Number(_perfOri.dizajnZrcalo) : 1);
            var fi = flipInfoIzFaza(_fazeNaloga);
            // Ručna korekcija štampe: prvo iz dizajna (gde je korisnik podešava), pa iz perforacije.
            var manualDeg = (base.stampaManualDeg === 0 || base.stampaManualDeg) ? Number(base.stampaManualDeg)
                : ((_perfOri.stampaManualDeg === 0 || _perfOri.stampaManualDeg) ? Number(_perfOri.stampaManualDeg) : null);
            var effDeg = manualDeg != null ? manualDeg : fi.deg;
            var mirFlag = ima(base.stampaManualMir) ? !!base.stampaManualMir : (ima(_perfOri.stampaManualMir) ? !!_perfOri.stampaManualMir : false);
            var rot = (((Number(finalRot) || 0) + effDeg) % 360 + 360) % 360;
            var mir = (Number(finalMir) || 1) * (mirFlag ? -1 : 1);
            return Object.assign({}, base, { rotacija: rot, zrcalo: mir });
        })(),
        stampa: {
            masina: st.masina, strana: st.strana, brojBoja: st.brojBoja, smer: st.smerOdmotavanja,
            klise: st.klise, obimValjka: st.obimValjka, hilzna: st.precnikHilzne, stamparija: st.stamparija,
        },
        kas: {
            // Kaширanje čita folija / kesa / ŠPULNA / TABAK / POLUCREVO — koji god tip da je nalog.
            tipLepka: pick(folija.kasiranje || {}, ["tipLepka", "lepak"]) || pick(kesa.kasiranje || {}, ["tipLepka", "lepak"]) || pick(spulna.kasiranje || {}, ["tipLepka", "lepak"]) || pick((tabak && tabak.kasiranje) || {}, ["tipLepka", "lepak"]) || pick((polucrevo && polucrevo.kasiranje) || {}, ["tipLepka", "lepak"]),
            odnos: (folija.kasiranje || {}).odnosLepka || (kesa.kasiranje || {}).odnosLepka || (spulna.kasiranje || {}).odnosLepka || ((tabak && tabak.kasiranje) || {}).odnosLepka || ((polucrevo && polucrevo.kasiranje) || {}).odnosLepka,
            nanos: (folija.kasiranje || {}).nanosLepka || (kesa.kasiranje || {}).nanosLepka || (spulna.kasiranje || {}).nanosLepka || ((tabak && tabak.kasiranje) || {}).nanosLepka || ((polucrevo && polucrevo.kasiranje) || {}).nanosLepka,
            broj: (folija.kasiranje || {}).brojKasiranja || (kesa.kasiranje || {}).brojKasiranja || (spulna.kasiranje || {}).brojKasiranja || ((tabak && tabak.kasiranje) || {}).brojKasiranja || ((polucrevo && polucrevo.kasiranje) || {}).brojKasiranja || Math.max(0, LAY.length - 1),
            // Širina valjka za kaširanje — iz templejta (predlog valjka); rezerva: razni nazivi
            valjak: num(rz.predlogValjkaKasiranja) || num(rz.valjakKasiranja) || num((folija.kasiranje || {}).valjak) || num((folija.kasiranje || {}).sirinaValjka)
                || num((kesa.rezanje || {}).predlogValjkaKasiranja) || num((kesa.kasiranje || {}).predlogValjkaKasiranja) || num((kesa.kasiranje || {}).valjak)
                || num((spulna.rezanje || {}).predlogValjkaKasiranja) || num((spulna.kasiranje || {}).predlogValjkaKasiranja) || num((spulna.kasiranje || {}).valjak) || num(spulna.predlogValjkaKasiranja)
                || num(t.predlogValjkaKasiranja) || 0,
        },
        lak: (function () {
            var lk = (jePolucrevo ? polucrevo.lakiranje : jeTabak ? tabak.lakiranje : folija.lakiranje) || {};
            return {
                tip: pick(lk, ["tip", "tipLaka", "vrsta"]),
                masina: lk.masina, strana: lk.strana,
                nanos: lk.nanos, pokrivenost: lk.pokrivenost,
                susenje: lk.susenje, napomena: lk.napomena,
            };
        })(),
        rez: {
            sirinaMat, lanes, otpad, brojTraka: lanes.length || num(rz.brojTraka),
            sirinaTrake: num(rz.sirinaTrake) || lanes[0] || 0,
            precnik: ePrecnik || 400,
            duzina: metriMat,   // proizvodni metri (matična rolna)
            duzinaRolne: eDuzinaRolne, autoPrecnik, autoDuzina, debUm,
            hilzna: nHilzna, smer: fr.smerOdmotavanja || st.smerOdmotavanja || "Na glavu",
            nacinPakovanja: rz.nacinPakovanja || fr.nacinPakovanja || "",
            palete: rz.palete || "", kolNaPaleti: rz.kolNaPaleti || "",
            // Raspored ivičnog otpada na prikazu rezanja: "obe" (podeljeno) | "leva" | "desna"
            rasporedOtpada: (function () {
                // Izbor sačuvan KLIKOM na nalogu ima prednost; pa templejt; pa default.
                var sv = nalog.rez_raspored_otpada;
                if (!sv) { var p = nalog.parametri; try { if (typeof p === "string") p = JSON.parse(p); } catch (e) { p = null; } sv = p && p.rez_raspored_otpada; }
                return sv || rz.rasporedOtpada || fr.rasporedOtpada || "obe";
            })(),
        },
        perf: (function () {
            // Perforacija 1:1 kao u editoru: lista linija (pozicija + strana + razmak po liniji).
            var perfSir = num(pf.sirina) || num(rz.sirinaTrake) || sirinaMat;
            var sirovLinije = Array.isArray(pf.linije) ? pf.linije : (function () {
                var pL = String(pf.pozLeve || "").split(/[,;\s]+/).map(function (x) { return parseFloat(x); }).filter(function (x) { return !isNaN(x); });
                var pR = String(pf.pozDesne || "").split(/[,;\s]+/).map(function (x) { return parseFloat(x); }).filter(function (x) { return !isNaN(x); });
                return pL.map(function (p) { return { poz: p, strana: "leva", razmak: "" }; }).concat(pR.map(function (p) { return { poz: p, strana: "desna", razmak: "" }; }));
            })();
            var linije = (sirovLinije || []).filter(function (l) { return l && String(l.poz) !== "" && !isNaN(parseFloat(l.poz)); }).map(function (l) {
                var poz = parseFloat(l.poz);
                return { mm: l.strana === "desna" ? (perfSir - poz) : poz, poz: poz, strana: l.strana, razmak: (l.razmak === "" || l.razmak == null) ? "" : Number(l.razmak) };
            });
            return {
                N: num(pf.kolone || pf.brojKolona) || (linije.length || lanes.length || 8), oV: num(pf.odVrha) || 50, oD: num(pf.odDna) || 50,
                oL: num(pf.odLeve) || 15, oR: num(pf.odDesne) || 15, Wm: perfSir, Hm: num(pf.visina) || 600,
                tip: pf.tip || "linija", razmak: num(pf.razmakRupa) || 5, linije: linije,
                // Raspored rupa: poravnato (default) / smaknute_kolone / cik_cak
                raspored: String(pf.raspored || "poravnato"),
                // ZONA mikro perforacije — margine od leve/desne ivice + gustina + veličina rupe
                odLeveIvice: num(pf.odLeveIvice) || 0, odDesneIvice: num(pf.odDesneIvice) || 0, gustina: pf.gustina || "standardna", velicinaRupe: pf.velicinaRupe || "",
                // VIŠE ZONA mikro perforacije — svaka: {odLeve, sirina, odVrha, odDna}
                zone: Array.isArray(pf.zone) ? pf.zone : [],
            };
        })(),
    };
}

/* ---------- v6 SVG + HTML builderi (parametrizovani sa D) ---------- */
const WEBX0 = 145, WEBX1 = 540, WEBY0 = 258, WEBY1 = 718;
function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
// Anilox: "800/3.2" -> "800 l/cm · 3.2 cm³"; "160" -> "160 l/cm"; prazno -> "—"
function fmtAnilox(v) {
    var s = String(v == null ? "" : v).trim();
    if (!s || s === "—") return "—";
    var parts = s.split(/[\/x×|,;]+/).map(function (p) { return p.trim(); }).filter(Boolean);
    if (parts.length >= 2) return esc(parts[0]) + ' l/cm · ' + esc(parts[1]) + ' cm³';
    if (/^[0-9.,]+$/.test(parts[0] || "")) return esc(parts[0]) + ' l/cm';
    return esc(s);
}

function labelDataUri(D) {
    const t1 = esc((D.proizvod || "PROIZVOD").toUpperCase().slice(0, 14));
    const t2 = esc((D.kupac || "").slice(0, 16));
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="170" height="220">' +
        '<rect width="170" height="220" rx="14" fill="#0e7a52"/><rect x="10" y="10" width="150" height="200" rx="10" fill="#fff"/>' +
        '<text x="85" y="70" text-anchor="middle" font-family="Arial" font-size="14" font-weight="900" fill="#0e7a52">' + t1 + '</text>' +
        '<circle cx="85" cy="125" r="30" fill="#dcfce7" stroke="#16a34a" stroke-width="3"/>' +
        '<text x="85" y="132" text-anchor="middle" font-family="Arial" font-size="13" font-weight="900" fill="#16a34a">MP</text>' +
        '<rect x="24" y="180" width="122" height="22" fill="#0e7a52"/><text x="85" y="195" text-anchor="middle" font-family="Arial" font-size="10" font-weight="800" fill="#fff">' + t2 + '</text></svg>';
    return "data:image/svg+xml," + encodeURIComponent(svg);
}
function sW(i, m, mh, vb) { return '<svg viewBox="' + (vb || '0 0 600 760') + '" style="width:auto;max-width:' + (m || 190) + 'px;max-height:' + (mh || 760) + 'px;background:#fff">' + i + '</svg>'; }
function rp(big) { const sw = big ? 2.6 : 1.5; let s = ""; s += '<path d="M 85 42 L 462 42 A 78 108 0 0 1 540 150 L 540 718 L 145 718 L 145 258 L 85 258 Z" fill="#eef3fb"/>'; s += '<path d="M 85 42 L 462 42 A 78 108 0 0 1 540 150 L 540 718 L 145 718 L 145 258" fill="none" stroke="#334a72" stroke-width="' + sw + '"/>'; s += '<ellipse cx="85" cy="150" rx="60" ry="108" fill="#f4f7fd" stroke="#334a72" stroke-width="' + (big ? 2.6 : 2) + '"/>'; s += '<ellipse cx="85" cy="150" rx="23" ry="40" fill="#fff" stroke="#9db6dd" stroke-width="1.6"/>'; s += '<path d="M 145 150 L 188 214 L 145 258 Z" fill="#eef4fc"/>'; s += '<line x1="145" y1="150" x2="145" y2="258" stroke="#334a72" stroke-width="' + (big ? 2.6 : 1.8) + '"/>'; s += '<line x1="92" y1="278" x2="92" y2="560" stroke="#475569" stroke-width="' + (big ? 4.5 : 3) + '"/><path d="M 92 576 l -10 -22 l 20 0 z" fill="#475569"/>'; return s; }
function ah(x, y, dir) { var d; if (dir == 'r') d = 'M' + x + ' ' + y + ' l 9 -3.2 l 0 6.4 z'; else if (dir == 'l') d = 'M' + x + ' ' + y + ' l -9 -3.2 l 0 6.4 z'; else if (dir == 'd') d = 'M' + x + ' ' + y + ' l -3.2 9 l 6.4 0 z'; else d = 'M' + x + ' ' + y + ' l -3.2 -9 l 6.4 0 z'; return '<path d="' + d + '" fill="#1e40af"/>'; }
function dimH(x1, x2, y, t, fy, color) { var C = color || '#1e40af'; var o = ''; if (fy != null) { o += '<line x1="' + x1 + '" y1="' + fy + '" x2="' + x1 + '" y2="' + (y + 8) + '" stroke="#bcd3f7" stroke-width="0.9"/><line x1="' + x2 + '" y1="' + fy + '" x2="' + x2 + '" y2="' + (y + 8) + '" stroke="#bcd3f7" stroke-width="0.9"/>'; } o += '<line x1="' + x1 + '" y1="' + y + '" x2="' + x2 + '" y2="' + y + '" stroke="' + C + '" stroke-width="1.3"/>' + '<line x1="' + x1 + '" y1="' + (y - 4) + '" x2="' + x1 + '" y2="' + (y + 4) + '" stroke="' + C + '" stroke-width="1.3"/><line x1="' + x2 + '" y1="' + (y - 4) + '" x2="' + x2 + '" y2="' + (y + 4) + '" stroke="' + C + '" stroke-width="1.3"/>'; var mx = (x1 + x2) / 2, w = Math.max(44, String(t).length * 7 + 12); o += '<rect x="' + (mx - w / 2) + '" y="' + (y - 9) + '" width="' + w + '" height="15" rx="2.5" fill="#fff" stroke="' + C + '" stroke-width="0.9"/><text x="' + mx + '" y="' + (y + 1.5) + '" text-anchor="middle" font-size="11.5" font-weight="800" fill="' + C + '">' + t + '</text>'; return o; }
function dimV(x, y1, y2, t, fx) { var o = ''; if (fx != null) { o += '<line x1="' + fx + '" y1="' + y1 + '" x2="' + (x - 8) + '" y2="' + y1 + '" stroke="#bcd3f7" stroke-width="0.9"/><line x1="' + fx + '" y1="' + y2 + '" x2="' + (x - 8) + '" y2="' + y2 + '" stroke="#bcd3f7" stroke-width="0.9"/>'; } o += '<line x1="' + x + '" y1="' + y1 + '" x2="' + x + '" y2="' + y2 + '" stroke="#1e40af" stroke-width="1.1"/>' + ah(x, y1, 'd') + ah(x, y2, 'u'); var my = (y1 + y2) / 2; o += '<rect x="' + (x - 8) + '" y="' + (my - 23) + '" width="16" height="46" rx="2" fill="#fff" stroke="#dbeafe" stroke-width="0.6"/><text x="' + x + '" y="' + my + '" text-anchor="middle" font-size="11.5" font-weight="800" fill="#1e40af" transform="rotate(-90 ' + x + ' ' + my + ')">' + t + '</text>'; return o; }
function dimSmall(x1, x2, y, t, fy) { var o = ''; if (fy != null) { o += '<line x1="' + x1 + '" y1="' + fy + '" x2="' + x1 + '" y2="' + (y + 4) + '" stroke="#bcd3f7" stroke-width="0.9"/><line x1="' + x2 + '" y1="' + fy + '" x2="' + x2 + '" y2="' + (y + 4) + '" stroke="#bcd3f7" stroke-width="0.9"/>'; } o += '<line x1="' + x1 + '" y1="' + y + '" x2="' + x2 + '" y2="' + y + '" stroke="#1e40af" stroke-width="1.1"/><line x1="' + x1 + '" y1="' + (y - 3) + '" x2="' + x1 + '" y2="' + (y + 3) + '" stroke="#1e40af"/><line x1="' + x2 + '" y1="' + (y - 3) + '" x2="' + x2 + '" y2="' + (y + 3) + '" stroke="#1e40af"/>'; var mx = (x1 + x2) / 2; o += '<rect x="' + (mx - 13) + '" y="' + (y - 23) + '" width="26" height="14" rx="2" fill="#fff" stroke="#dbeafe" stroke-width="0.6"/><text x="' + mx + '" y="' + (y - 13) + '" text-anchor="middle" font-size="10.5" font-weight="800" fill="#1e40af">' + t + '</text>'; return o; }
// Samo MARKERI perforacije (bez kota) u koordinatama rolne (WEBX0..WEBX1 / WEBY0..WEBY1)
// — da se preklope PREKO dizajna na finalnoj rolni, isto kao prikaz u templejtu.
function perfMarks(D) {
    const P = D.perf;
    if (!P || !D.imaPerforaciju) return "";
    const Wm = P.Wm || 840, Hm = P.Hm || 600;
    const sx = (WEBX1 - WEBX0) / Wm, sy = (WEBY1 - WEBY0) / Hm;
    const yT = WEBY0 + num(P.oV) * sy, yB = WEBY1 - num(P.oD) * sy;
    const c = "#8b5cf6";
    if (String(P.tip) === 'mikro_zona') {
        const _g = String(P.gustina || 'standardna').toLowerCase();
        const step = (_g === 'najgusca' || _g === 'gusca') ? 5 : ((_g === 'najredja' || _g === 'redja') ? 13 : 8);
        const _vr = num(P.velicinaRupe) || 0, baseR = step * 0.2;
        const r = Math.max(0.8, Math.min(_vr > 0 ? baseR * (_vr / 0.3) : baseR, step * 0.42));
        const zones = normZonePerf(P, Wm, num(P.oV), num(P.oD));
        let o = "";
        zones.forEach(function (z) {
            const xL = WEBX0 + z.odLeve * sx, xR = WEBX0 + (z.odLeve + z.sirina) * sx;
            const zt = WEBY0 + z.odVrha * sy, zb = WEBY1 - z.odDna * sy;
            if (xR > xL + 2 && zb > zt + 2) {
                const pid = 'mpov' + (_PID2++);
                o += '<rect x="' + xL + '" y="' + zt + '" width="' + (xR - xL) + '" height="' + (zb - zt) + '" fill="' + c + '22" stroke="' + c + '" stroke-width="1.4" stroke-dasharray="6 4"/>';
                o += '<defs><pattern id="' + pid + '" width="' + step + '" height="' + (step * 2) + '" patternUnits="userSpaceOnUse"><circle cx="' + (step / 2) + '" cy="' + (step / 2) + '" r="' + r + '" fill="' + c + '"/><circle cx="0" cy="' + (step * 1.5) + '" r="' + r + '" fill="' + c + '"/><circle cx="' + step + '" cy="' + (step * 1.5) + '" r="' + r + '" fill="' + c + '"/></pattern></defs>';
                o += '<rect x="' + xL + '" y="' + zt + '" width="' + (xR - xL) + '" height="' + (zb - zt) + '" fill="url(#' + pid + ')"/>';
            }
        });
        return o;
    }
    const rupe = _perfRupe(P.tip), gGlob = num(P.razmak) || 5;
    const lin = Array.isArray(P.linije) ? P.linije : [];
    let o = "";
    if (lin.length) {
        const _vrMm = num(P.velicinaRupe) || 0;
        const rupaR = _vrMm > 0 ? Math.max(1.3, Math.min((_vrMm / 2) * sx, 7)) : 2;
        lin.forEach(function (L) {
            const x = WEBX0 + num(L.mm) * sx;
            if (x < WEBX0 || x > WEBX1) return;
            if (rupe) { const gap = Math.max(3, (num(L.razmak) || gGlob) * sy); for (let y = yT; y <= yB + 0.5; y += gap) o += '<circle cx="' + x + '" cy="' + y + '" r="' + rupaR + '" fill="' + c + '"/>'; }
            else o += '<line x1="' + x + '" y1="' + yT + '" x2="' + x + '" y2="' + yB + '" stroke="' + c + '" stroke-width="2.4" stroke-dasharray="8 5" opacity=".95"/>';
        });
    } else {
        const N = Math.max(2, P.N || 2), oL = num(P.oL), oR = num(P.oR), xF = WEBX0 + oL * sx, xL2 = WEBX1 - oR * sx, st = (xL2 - xF) / (N - 1);
        for (let i = 0; i < N; i++) { const x = xF + st * i; o += '<line x1="' + x + '" y1="' + yT + '" x2="' + x + '" y2="' + yB + '" stroke="' + c + '" stroke-width="2.2" stroke-dasharray="9 5"/>'; }
    }
    return o;
}
function roll(D, mw, mh, withPerf) {
    const wW = WEBX1 - WEBX0, wH = WEBY1 - WEBY0, cx = (WEBX0 + WEBX1) / 2;
    const dz = D.dizajn || {};
    const url = dz.url || dz.slika || "";
    const Dimg = url || labelDataUri(D);
    const rot = ((Math.round(Number(dz.rotacija) || 0) % 360) + 360) % 360;
    const mir = Number(dz.zrcalo) === -1 ? -1 : 1;
    const sW2 = (Number(dz.sirinaPct) || 100) / 100, sH2 = (Number(dz.visinaPct) || 100) / 100;
    // ISTO kao RolnaDizajn u templejtu (components/RolnaPerfViews): za rotaciju 90/270° se
    // SWAP-uje širina/visina pločice i korak (slot) — da nalog izgleda identično templejtu
    // (ranije nije radio swap pa je rotiran dizajn izgledao okrenuto/zrcaljeno).
    const aspect = (Number(dz.w) > 0 && Number(dz.h) > 0) ? (Number(dz.w) / Number(dz.h)) : 1.4;
    let IW, IH;
    if (rot === 90 || rot === 270) { IH = wW * sW2; IW = (wW / aspect) * sH2; }
    else { IW = wW * sW2; IH = (wW / aspect) * sH2; }
    const onH = (rot === 90 || rot === 270) ? IW : IH;
    const slot = Math.max(20, onH), n = Math.max(1, Math.round(wH / slot));
    let t = "";
    for (let i = 0; i < n; i++) {
        const cy = WEBY0 + slot * (i + 0.5);
        t += '<g transform="translate(' + cx + ',' + cy + ') rotate(' + rot + ') scale(' + mir + ',1)"><image href="' + Dimg + '" x="' + (-IW / 2) + '" y="' + (-IH / 2) + '" width="' + IW + '" height="' + IH + '" preserveAspectRatio="none"/></g>';
    }
    // Perforacija PREKO dizajna (kao u templejtu) — samo markeri, isečeni na telo rolne.
    const perfSvg = withPerf ? perfMarks(D) : "";
    return sW(rp(mw > 320) + '<clipPath id="c1"><rect x="' + WEBX0 + '" y="' + WEBY0 + '" width="' + wW + '" height="' + wH + '"/></clipPath><g clip-path="url(#c1)">' + t + perfSvg + '</g>', mw, mh);
}
// Finalna rolna za REZANJE: ista slika kao štampa ali sa rotacijom "Dizajn na finalnoj rolni".
function rollFinal(D, mw, mh) { return roll(Object.assign({}, D, { dizajn: D.dizajnRolna || D.dizajn }), mw, mh, true); }
function rollStampa(D, mw, mh) { return roll(Object.assign({}, D, { dizajn: D.dizajnStampa || D.dizajn }), mw, mh, true); }
function rollRez(D, mw, mh) {
    // Vertikalna finalna rolna (kao kod štampe), ali web prikazuje RASPORED TRAKA (slitting) — kao u templejtu (rezanje), ne dizajn štampe.
    var total = D.rez.sirinaMat || 840;
    var lanes = D.rez.lanes.length ? D.rez.lanes : Array.from({ length: D.rez.brojTraka || 8 }, function () { return D.rez.sirinaTrake || 85; });
    var used = lanes.reduce(function (s, x) { return s + x; }, 0);
    var we = Math.max(0, (total - used) / 2);
    var X0 = WEBX0, X1 = WEBX1, scale = (X1 - X0) / Math.max(total, 1);
    var yT = WEBY0, yB = WEBY1, midY = (yT + yB) / 2, hgt = yB - yT;
    var o = rp(mw > 320);
    var x = X0, wePx = we * scale;
    var COLS = ['#dbeafe', '#dcfce7', '#fef3c7', '#ede9fe', '#e0e7ff', '#cffafe'];
    if (we > 0) { o += '<rect x="' + x + '" y="' + yT + '" width="' + wePx + '" height="' + hgt + '" fill="#fee2e2" stroke="#dc2626" stroke-width="1"/>'; if (wePx >= 12) o += '<text x="' + (x + wePx / 2) + '" y="' + midY + '" text-anchor="middle" font-size="10" font-weight="800" fill="#dc2626" transform="rotate(-90 ' + (x + wePx / 2) + ' ' + midY + ')">OTPAD ' + we.toFixed(0) + '</text>'; x += wePx; }
    lanes.forEach(function (lw, i) { var sPx = lw * scale; o += '<rect x="' + x + '" y="' + yT + '" width="' + sPx + '" height="' + hgt + '" fill="' + COLS[i % COLS.length] + '" stroke="#1d4ed8" stroke-width="1.2"/>'; o += '<text x="' + (x + sPx / 2) + '" y="' + (yT + 24) + '" text-anchor="middle" font-size="12" font-weight="900" fill="#1e3a8a">T' + (i + 1) + '</text>'; o += '<text x="' + (x + sPx / 2) + '" y="' + midY + '" text-anchor="middle" font-size="12" font-weight="900" fill="#1e3a8a" transform="rotate(-90 ' + (x + sPx / 2) + ' ' + midY + ')">' + lw + ' mm</text>'; x += sPx; });
    if (we > 0) { o += '<rect x="' + x + '" y="' + yT + '" width="' + wePx + '" height="' + hgt + '" fill="#fee2e2" stroke="#dc2626" stroke-width="1"/>'; if (wePx >= 12) o += '<text x="' + (x + wePx / 2) + '" y="' + midY + '" text-anchor="middle" font-size="10" font-weight="800" fill="#dc2626" transform="rotate(-90 ' + (x + wePx / 2) + ' ' + midY + ')">OTPAD ' + we.toFixed(0) + '</text>'; }
    o += dimH(X0, X1, yT - 16, total + ' mm');
    return sW(o, mw, mh);
}
// Normalizuje mikro-zone u niz {odLeve, sirina, odVrha, odDna}. Novi format P.zone[], fallback jedna zona.
function normZonePerf(P, Wm, gv, gd) {
    var nz = function (x) { var n = Number(String(x == null ? "" : x).replace(",", ".")); return isFinite(n) ? n : 0; };
    if (Array.isArray(P.zone) && P.zone.length) {
        return P.zone.map(function (z) {
            z = z || {};
            var ov = (z.odVrha === "" || z.odVrha == null) ? gv : nz(z.odVrha);
            var od = (z.odDna === "" || z.odDna == null) ? gd : nz(z.odDna);
            return { odLeve: nz(z.odLeve), sirina: nz(z.sirina), odVrha: ov, odDna: od };
        });
    }
    var oL = nz(P.odLeveIvice), oR = nz(P.odDesneIvice);
    return [{ odLeve: oL, sirina: Math.max(0, (Number(Wm) || 0) - oL - oR), odVrha: gv, odDna: gd }];
}
function perf(D, mw, mh) {
    const P = D.perf, oV = P.oV, oD = P.oD, Wm = P.Wm || 840, Hm = P.Hm || 600;
    const sx = (WEBX1 - WEBX0) / Wm, sy = (WEBY1 - WEBY0) / Hm;
    const yT = WEBY0 + oV * sy, yB = WEBY1 - oD * sy;

    // ── MIKRO PERFORACIJA (ZONA): popuni traku između leve i desne ivice
    //    tačkicama u SMAKNUTIM redovima; gušća = sitnije/gušće, ređa = krupnije/ređe.
    if (String(P.tip) === 'mikro_zona') {
        const c = "#8b5cf6";
        const _g = String(P.gustina || "standardna").toLowerCase();
        const step = (_g === 'najgusca' || _g === 'gusca') ? 5 : ((_g === 'najredja' || _g === 'redja') ? 13 : 8);
        const _vr = num(P.velicinaRupe) || 0, _baseR = step * 0.2;
        const r = Math.max(0.8, Math.min(_vr > 0 ? _baseR * (_vr / 0.3) : _baseR, step * 0.42));
        // VIŠE ZONA: P.zone = [{odLeve, sirina, odVrha, odDna}]. Fallback: jedna zona iz odLeveIvice/odDesneIvice.
        const zoneP = normZonePerf(P, Wm, oV, oD);
        const _gLbl = (_g === 'najredja' || _g === 'redja') ? 'REĐA' : ((_g === 'najgusca' || _g === 'gusca') ? 'GUŠĆA' : 'STANDARDNA');
        let z = '<text x="' + ((WEBX0 + WEBX1) / 2) + '" y="' + (WEBY0 - (zoneP.length > 1 ? 54 : 24)) + '" text-anchor="middle" font-size="12" font-weight="900" fill="' + c + '" stroke="#fff" stroke-width="3" paint-order="stroke">MIKRO PERFORACIJA · ' + _gLbl + (zoneP.length > 1 ? ' · ' + zoneP.length + ' zone' : '') + '</text>';
        zoneP.forEach(function (zn, i) {
            const xLz = WEBX0 + zn.odLeve * sx, xRz = WEBX0 + (zn.odLeve + zn.sirina) * sx;
            const zT = WEBY0 + zn.odVrha * sy, zB = WEBY1 - zn.odDna * sy;
            if (xRz > xLz + 2 && zB > zT + 2) {
                const pid = 'mpzn' + (_PID2++);
                z += '<rect x="' + xLz + '" y="' + zT + '" width="' + (xRz - xLz) + '" height="' + (zB - zT) + '" fill="' + c + '10" stroke="' + c + '" stroke-width="1.6" stroke-dasharray="7 4"/>';
                z += '<defs><pattern id="' + pid + '" width="' + step + '" height="' + (step * 2) + '" patternUnits="userSpaceOnUse">'
                    + '<circle cx="' + (step / 2) + '" cy="' + (step / 2) + '" r="' + r + '" fill="' + c + '"/>'
                    + '<circle cx="0" cy="' + (step * 1.5) + '" r="' + r + '" fill="' + c + '"/>'
                    + '<circle cx="' + step + '" cy="' + (step * 1.5) + '" r="' + r + '" fill="' + c + '"/>'
                    + '</pattern></defs>';
                z += '<rect x="' + xLz + '" y="' + zT + '" width="' + (xRz - xLz) + '" height="' + (zB - zT) + '" fill="url(#' + pid + ')"/>';
                if (zoneP.length > 1) z += '<text x="' + ((xLz + xRz) / 2) + '" y="' + (zT + 14) + '" text-anchor="middle" font-size="11" font-weight="900" fill="' + c + '" stroke="#fff" stroke-width="3" paint-order="stroke">Z' + (i + 1) + '</text>';
                if (zn.odLeve > 0) z += dimH(WEBX0, xLz, WEBY0 - 8 - (i % 3) * 14, zn.odLeve + ' mm', null, c);
                z += dimH(xLz, xRz, WEBY1 + 20 + (i % 3) * 16, 'zona ' + Math.round(zn.sirina) + ' mm', null, c);
                if (zn.odVrha > 0) z += dimV(xLz - 10, WEBY0, zT, zn.odVrha + '');
                if (zn.odDna > 0) z += dimV(xLz - 10, zB, WEBY1, zn.odDna + '');
            } else {
                z += '<text x="' + ((WEBX0 + WEBX1) / 2) + '" y="' + (WEBY0 + 20 + i * 18) + '" text-anchor="middle" font-size="11.5" font-weight="800" fill="#b91c1c" stroke="#fff" stroke-width="3" paint-order="stroke">Z' + (i + 1) + ': zona van rolne</text>';
            }
        });
        return sW(rp(mw > 320) + z, mw, mh, '0 0 600 760');
    }
    const gGlob = num(P.razmak) || 5, rupe = _perfRupe(P.tip);
    const BOJE = ["#8b5cf6", "#2563eb", "#dc2626", "#059669", "#d97706", "#7c3aed"];
    const lin = Array.isArray(P.linije) ? P.linije : [];
    let o = "", brL = 0, brD = 0;
    var vbY = 0, vbH = 760;
    if (lin.length) {
        // 1:1 kao editor: tačne pozicije + strana + razmak po liniji (tačke za rupe, linija za mikroperf.)
        // Kote se NE nagomilavaju — svaka ide na svoju „lestvicu", a oznake L/D se razmiču kad su linije blizu.
        const items = lin.map(function (L, i) {
            const x = WEBX0 + num(L.mm) * sx;
            const gore = L.strana !== 'desna';
            const poz = (L.poz != null && L.poz !== "") ? L.poz : Math.round(gore ? num(L.mm) : (Wm - num(L.mm)));
            return { x: x, gore: gore, c: BOJE[i % BOJE.length], poz: poz, razmak: num(L.razmak), id: (gore ? 'L' + (++brL) : 'D' + (++brD)) };
        }).filter(function (it) { return it.x >= WEBX0 && it.x <= WEBX1; });

        // Raspored rupa: smaknute_kolone = svaka druga linija naniže za pola razmaka;
        // cik_cak = svaki drugi red ustranu za pola razmaka između linija.
        var raspored = String(P.raspored || 'poravnato');
        var smakKol = raspored === 'smaknute_kolone' && rupe;
        var cikCak = raspored === 'cik_cak' && rupe;
        // Prečnik rupe (mm) → poluprečnik u px; bez unosa ostaje fiksno 2.
        var _vrMm = num(P.velicinaRupe) || 0;
        var rupaR = _vrMm > 0 ? Math.max(1.3, Math.min((_vrMm / 2) * sx, 7)) : 2;
        var xsAll = items.map(function (it) { return it.x; }).sort(function (a, b) { return a - b; });
        var colStep = xsAll.length > 1 ? (xsAll[xsAll.length - 1] - xsAll[0]) / (xsAll.length - 1) : 0;
        var hx = cikCak ? colStep / 2 : 0;
        var yoffOf = function (idx, gap) { return (smakKol && (idx % 2 === 1)) ? (gap * sy / 2) : 0; };

        items.forEach(function (it, idx) {
            const gap = it.razmak || gGlob;
            var yoff = yoffOf(idx, gap);
            if (rupe) { var k = 0; for (let y = yT + yoff; y <= yB + 0.5; y += gap * sy) { var cx = it.x + ((cikCak && (k % 2 === 1)) ? hx : 0); o += '<circle cx="' + cx + '" cy="' + y + '" r="' + rupaR + '" fill="' + it.c + '"/>'; k++; } }
            else { o += '<line x1="' + it.x + '" y1="' + yT + '" x2="' + it.x + '" y2="' + yB + '" stroke="' + it.c + '" stroke-width="2.5" stroke-dasharray="8 5"/>'; }
            o += '<circle cx="' + it.x + '" cy="' + (it.gore ? (yT + yoff) : yB) + '" r="3.2" fill="' + it.c + '"/>';
        });

        // RAZMAK IZMEĐU RUPA — kotiran: mala vertikalna kota između prve dve rupe svake linije.
        if (rupe) {
            const xs = items.map(function (it) { return it.x; }).sort(function (a, b) { return a - b; });
            const nearRight = function (x) { return xs.some(function (o2) { return o2 > x + 0.5 && o2 - x < 44; }); };
            items.forEach(function (it, idx) {
                const gap = it.razmak || gGlob;
                var yoff = yoffOf(idx, gap);
                const yA = yT + yoff, yBb = yT + yoff + gap * sy;
                const side = nearRight(it.x) ? -1 : 1, lx = it.x + 12 * side;
                o += '<line x1="' + it.x + '" y1="' + yA + '" x2="' + lx + '" y2="' + yA + '" stroke="' + it.c + '" stroke-width="0.9"/>';
                o += '<line x1="' + it.x + '" y1="' + yBb + '" x2="' + lx + '" y2="' + yBb + '" stroke="' + it.c + '" stroke-width="0.9"/>';
                o += '<line x1="' + lx + '" y1="' + yA + '" x2="' + lx + '" y2="' + yBb + '" stroke="' + it.c + '" stroke-width="1.2"/>';
                const tx = lx + 4 * side, anc = side > 0 ? 'start' : 'end';
                o += '<text x="' + tx + '" y="' + ((yA + yBb) / 2 + 3) + '" text-anchor="' + anc + '" font-size="9" font-weight="800" fill="' + it.c + '" stroke="#fff" stroke-width="2.4" paint-order="stroke">' + gap + ' mm</text>';
            });
        }

        const MINX = 30, TSTEP = 12;
        const tops = items.filter(function (it) { return it.gore; }).sort(function (a, b) { return a.x - b.x; });
        const bots = items.filter(function (it) { return !it.gore; }).sort(function (a, b) { return a.x - b.x; });
        const stag = function (arr) { let lastX = -1e9, lvl = 0; arr.forEach(function (it) { lvl = (it.x - lastX < MINX) ? lvl + 1 : 0; it.lvl = lvl; lastX = it.x; }); };
        stag(tops); stag(bots);
        tops.forEach(function (it) { o += '<text x="' + it.x + '" y="' + (yT - 7 - it.lvl * TSTEP) + '" text-anchor="middle" font-size="10.5" font-weight="900" fill="' + it.c + '" stroke="#fff" stroke-width="2.6" paint-order="stroke">' + esc(it.id) + '</text>'; });
        bots.forEach(function (it) { o += '<text x="' + it.x + '" y="' + (yB + 16 + it.lvl * TSTEP) + '" text-anchor="middle" font-size="10.5" font-weight="900" fill="' + it.c + '" stroke="#fff" stroke-width="2.6" paint-order="stroke">' + esc(it.id) + '</text>'; });

        const LANE = 17;
        const laneTopY = function (k) { return WEBY0 - 16 - k * LANE; };
        const laneBotY = function (k) { return WEBY1 + 16 + k * LANE; };
        const conn = function (x, ya, yb, c) { return '<line x1="' + x + '" y1="' + ya + '" x2="' + x + '" y2="' + yb + '" stroke="#fff" stroke-width="3" opacity="0.9"/><line x1="' + x + '" y1="' + ya + '" x2="' + x + '" y2="' + yb + '" stroke="' + c + '" stroke-width="0.9" stroke-dasharray="3 3"/>'; };
        tops.forEach(function (it, k) { const ly = laneTopY(k); o += conn(it.x, ly, yT, it.c); o += dimH(WEBX0, it.x, ly, it.poz + ' mm', null, it.c); });
        bots.forEach(function (it, k) { const ly = laneBotY(k); o += conn(it.x, yB, ly, it.c); o += dimH(it.x, WEBX1, ly, it.poz + ' mm', null, it.c); });

        const minY = tops.length ? (laneTopY(tops.length - 1) - 20) : 0;
        const maxY = bots.length ? (laneBotY(bots.length - 1) + 12) : 760;
        vbY = Math.min(0, minY); vbH = Math.max(760, maxY) - vbY;
    } else {
        // fallback (stari način): ravnomerno N kolona
        const N = Math.max(2, P.N), oL = P.oL, oR = P.oR, xF = WEBX0 + oL * sx, xL = WEBX1 - oR * sx, st = (xL - xF) / (N - 1);
        for (let i = 0; i < N; i++) { const x = xF + st * i; o += '<line x1="' + x + '" y1="' + yT + '" x2="' + x + '" y2="' + yB + '" stroke="#8b5cf6" stroke-width="2.2" stroke-dasharray="9 5"/><text x="' + x + '" y="' + (yT - 7) + '" text-anchor="middle" font-size="9" font-weight="800" fill="#7c3aed">K' + (i + 1) + '</text>'; }
        const hy = WEBY0 - 17; o += dimSmall(WEBX0, xF, hy, oL, WEBY0); o += dimH(xF, xL, hy, (N - 1) + ' × ' + Math.round(st / sx), WEBY0); o += dimSmall(xL, WEBX1, hy, oR, WEBY0);
    }
    const vx = WEBX0 - 20; o += dimV(vx, WEBY0, yT, oV, WEBX0) + dimV(vx, yB, WEBY1, oD, WEBX0);
    return sW(rp(mw > 320) + o, mw, mh, '0 ' + vbY + ' 600 ' + vbH);
}
// mode: "obe" (otpad podeljen levo+desno), "leva" (ceo otpad levo), "desna" (ceo otpad desno)
// Perforacija UNUTAR jedne trake (zajedničko za objedinjeni plan reza i samostalni nalog za rezanje):
// uspravne tačkice na poziciji linije + kota od ivice trake do linije (svaka linija svoja lestvica).
function perfUTraci(x, sPx, w, pcfg, topY, h, koteBaseY) {
    var col = '#9333ea';
    // MIKRO ZONA: cela traka (između leve i desne ivice) se ispuni rešetkom tačkica — NE jedna linija.
    if (String(pcfg.tip) === 'mikro_zona') {
        var sc = sPx / (w || 1);
        // Zona iz NIZA (novi format: {odLeve, sirina}) → pravo 40/260/40; fallback na stare odLeveIvice/odDesneIvice.
        var z0 = (Array.isArray(pcfg.zone) && pcfg.zone[0]) ? pcfg.zone[0] : null;
        var oL = z0 ? (num(z0.odLeve) || 0) : (num(pcfg.odLeveIvice) || 0);
        var zonaW = z0 ? (num(z0.sirina) || 0) : 0;
        if (!zonaW) zonaW = Math.max(0, (w || 0) - oL - (num(pcfg.odDesneIvice) || 0)); // ako širina zone nije uneta
        var oR = Math.max(0, (w || 0) - oL - zonaW);                                    // od desne ivice = traka − leva − zona
        var zx0 = x + Math.min(sPx, oL * sc), zx1 = Math.min(x + sPx, zx0 + zonaW * sc);
        var oz = '';
        if (zx1 <= zx0 + 1) {
            oz += '<text x="' + (x + sPx / 2) + '" y="' + (topY + h / 2 + 3) + '" text-anchor="middle" font-size="7" font-weight="800" fill="#b91c1c">ivice</text>';
            return { svg: oz, lanes: 1 };
        }
        var g = String(pcfg.gustina || 'standardna').toLowerCase();
        var step = (g === 'najgusca' || g === 'gusca') ? 4 : ((g === 'najredja' || g === 'redja') ? 8 : 6);
        var vrz = num(pcfg.velicinaRupe) || 0;
        var rz = vrz > 0 ? Math.max(0.6, Math.min(vrz * 0.2 * sc, step * 0.42)) : Math.max(0.7, step * 0.22);
        var pid = 'zp' + (_PID2++);
        oz += '<defs><pattern id="' + pid + '" width="' + step + '" height="' + (step * 2) + '" patternUnits="userSpaceOnUse">'
            + '<circle cx="' + (step / 2) + '" cy="' + (step / 2) + '" r="' + rz + '" fill="' + col + '"/>'
            + '<circle cx="0" cy="' + (step * 1.5) + '" r="' + rz + '" fill="' + col + '"/>'
            + '<circle cx="' + step + '" cy="' + (step * 1.5) + '" r="' + rz + '" fill="' + col + '"/></pattern></defs>';
        oz += '<rect x="' + zx0 + '" y="' + (topY + 4) + '" width="' + (zx1 - zx0) + '" height="' + (h - 8) + '" fill="' + col + '12" stroke="' + col + '" stroke-width="0.8" stroke-dasharray="3 2"/>';
        oz += '<rect x="' + zx0 + '" y="' + (topY + 4) + '" width="' + (zx1 - zx0) + '" height="' + (h - 8) + '" fill="url(#' + pid + ')"/>';
        // Kote leve/desne ivice + širina zone (prikaz 40 / 260 / 40 po traci).
        if (sPx >= 40) {
            if (oL > 0) { oz += '<line x1="' + x + '" y1="' + koteBaseY + '" x2="' + zx0 + '" y2="' + koteBaseY + '" stroke="' + col + '" stroke-width="0.9"/><text x="' + ((x + zx0) / 2) + '" y="' + (koteBaseY - 3) + '" text-anchor="middle" font-size="7.5" font-weight="800" fill="' + col + '" stroke="#fff" stroke-width="2" paint-order="stroke">' + Math.round(oL) + '</text>'; }
            if (oR > 0) { oz += '<line x1="' + zx1 + '" y1="' + koteBaseY + '" x2="' + (x + sPx) + '" y2="' + koteBaseY + '" stroke="' + col + '" stroke-width="0.9"/><text x="' + ((zx1 + x + sPx) / 2) + '" y="' + (koteBaseY - 3) + '" text-anchor="middle" font-size="7.5" font-weight="800" fill="' + col + '" stroke="#fff" stroke-width="2" paint-order="stroke">' + Math.round(oR) + '</text>'; }
            // širina zone — kota ispod zone
            oz += '<line x1="' + zx0 + '" y1="' + (koteBaseY + 10) + '" x2="' + zx1 + '" y2="' + (koteBaseY + 10) + '" stroke="' + col + '" stroke-width="0.9"/><text x="' + ((zx0 + zx1) / 2) + '" y="' + (koteBaseY + 20) + '" text-anchor="middle" font-size="7.5" font-weight="800" fill="' + col + '" stroke="#fff" stroke-width="2" paint-order="stroke">' + Math.round(zonaW) + '</text>';
        }
        if (sPx >= 34) oz += '<text x="' + (x + sPx / 2) + '" y="' + (topY + h - 4) + '" text-anchor="middle" font-size="7" font-weight="800" fill="' + col + '">zona</text>';
        return { svg: oz, lanes: 1 };
    }
    var makro = _perfRupe(pcfg.tip);
    var r = makro ? 2 : 1.3, gap = makro ? 9 : 5;
    var yTop = topY + 6, yBot = topY + h - 6;
    var lj = (pcfg && Array.isArray(pcfg.linije)) ? pcfg.linije.filter(function (L) { return L && String(L.poz) !== "" && !isNaN(parseFloat(L.poz)); }) : [];
    if (!lj.length) lj = [{ poz: w / 2, strana: "leva" }];
    var laneH = 12, o = '';
    lj.forEach(function (L, li) {
        var poz = parseFloat(L.poz); if (isNaN(poz)) return;
        var desna = String(L.strana) === "desna";
        var frac = desna ? (w - poz) / (w || 1) : poz / (w || 1); frac = Math.max(0, Math.min(1, frac));
        var lx = x + frac * sPx, edgeX = desna ? (x + sPx) : x;
        for (var yy = yTop; yy <= yBot; yy += gap) o += '<circle cx="' + lx + '" cy="' + yy + '" r="' + r + '" fill="' + col + '"/>';
        var laneY = koteBaseY + li * laneH;
        o += '<line x1="' + lx + '" y1="' + (topY + h) + '" x2="' + lx + '" y2="' + laneY + '" stroke="' + col + '" stroke-width="0.6" stroke-dasharray="2 2"/>';
        o += '<line x1="' + edgeX + '" y1="' + laneY + '" x2="' + lx + '" y2="' + laneY + '" stroke="' + col + '" stroke-width="0.9"/>';
        o += '<line x1="' + edgeX + '" y1="' + (laneY - 3) + '" x2="' + edgeX + '" y2="' + (laneY + 3) + '" stroke="' + col + '" stroke-width="0.9"/>';
        o += '<line x1="' + lx + '" y1="' + (laneY - 3) + '" x2="' + lx + '" y2="' + (laneY + 3) + '" stroke="' + col + '" stroke-width="0.9"/>';
        o += '<text x="' + ((edgeX + lx) / 2) + '" y="' + (laneY - 3) + '" text-anchor="middle" font-size="8" font-weight="800" fill="' + col + '" stroke="#fff" stroke-width="2.2" paint-order="stroke">' + Math.round(poz) + ' mm ' + (desna ? '(D)' : '(L)') + '</text>';
    });
    if (sPx >= 40) o += '<text x="' + (x + sPx / 2) + '" y="' + (topY + h - 4) + '" text-anchor="middle" font-size="7" font-weight="800" fill="' + col + '">' + (makro ? 'makro' : 'mikro') + '</text>';
    return { svg: o, lanes: lj.length };
}

function rezSvg(D, mode) {
    const nNum = function (v) { var n = Number(String(v == null ? "" : v).replace(",", ".")); return isNaN(n) ? 0 : n; };
    mode = (mode === "leva" || mode === "desna" || mode === "obe") ? mode : (D.rez.rasporedOtpada || "obe");
    const ideal = nNum(D.rez.sirinaMat) || 840;
    const lanes = D.rez.lanes.length ? D.rez.lanes : Array.from({ length: D.rez.brojTraka || 8 }, () => D.rez.sirinaTrake || 85);
    // Perforacija po traci (samostalni nalog): svi rezovi su isti proizvod → ista perforacija u svakoj traci.
    const perfCfg = (D.imaPerforaciju && D.perf) ? D.perf : null;
    const perfLanes = perfCfg ? (Array.isArray(perfCfg.linije) && perfCfg.linije.length ? perfCfg.linije.length : 1) : 0;
    const perfH = perfCfg ? (perfLanes * 12 + 8) : 0;
    const used = lanes.reduce((s, x) => s + nNum(x), 0);
    // Stvarno korišćena rolna: najšira rezervisana rolna (ako je šira od idealne → ima ivični otpad)
    const rolneSir = (Array.isArray(D.rolne) ? D.rolne : []).map(function (r) { return nNum(r.sir); }).filter(function (x) { return x > 0; });
    const koris = rolneSir.length ? Math.max.apply(null, rolneSir) : ideal;
    // Crtamo na STVARNOJ širini rolne (ako je šira), da se vidi ivični otpad.
    const total = Math.max(ideal, koris, used) || 840;
    const edge = Math.max(0, total - used);               // ukupan ivični otpad
    // Raspodela otpada levo/desno prema režimu
    const leftWe = mode === "leva" ? edge : (mode === "desna" ? 0 : edge / 2);
    const rightWe = mode === "desna" ? edge : (mode === "leva" ? 0 : edge / 2);
    const X0 = 50, X1 = 660, scale = (X1 - X0) / total, topY = 46, h = 56;
    const wasteRect = function (xx, ww) {
        if (ww <= 0.5) return '';
        var s = '<rect x="' + xx + '" y="' + topY + '" width="' + ww + '" height="' + h + '" fill="#fee2e2" stroke="#fecaca" stroke-width="1"/>';
        s += '<text x="' + (xx + ww / 2) + '" y="' + (topY + h / 2 + 3) + '" text-anchor="middle" font-size="9" font-weight="900" fill="#b91c1c" transform="rotate(-90 ' + (xx + ww / 2) + ' ' + (topY + h / 2) + ')">otpad ' + Math.round(ww / scale) + '</text>';
        return s;
    };
    let o = '';
    o += '<rect x="' + X0 + '" y="' + topY + '" width="' + (X1 - X0) + '" height="' + h + '" fill="#eef4fc" stroke="#1e3a8a" stroke-width="1.3"/>';
    let x = X0; const lPx = leftWe * scale, rPx = rightWe * scale;
    // Levi ivični otpad
    o += wasteRect(x, lPx); x += lPx;
    const perfKoteBase = topY + h + 22;   // lestvica kota perforacije počinje ispod oznake širine trake
    lanes.forEach(function (lw, i) {
        const sPx = nNum(lw) * scale;
        o += '<rect x="' + x + '" y="' + topY + '" width="' + sPx + '" height="' + h + '" fill="#dbeafe" stroke="#1d4ed8" stroke-width="1"/><text x="' + (x + sPx / 2) + '" y="' + (topY + (perfCfg ? 13 : h / 2 + 4)) + '" text-anchor="middle" font-size="11" font-weight="900" fill="#1d4ed8">' + (i + 1) + '</text><text x="' + (x + sPx / 2) + '" y="' + (topY + h + 13) + '" text-anchor="middle" font-size="9" font-weight="800" fill="#334155">' + lw + '</text>';
        if (perfCfg) o += perfUTraci(x, sPx, nNum(lw), perfCfg, topY, h, perfKoteBase).svg;
        x += sPx;
    });
    // Desni ivični otpad
    o += wasteRect(x, rPx);
    // Gornja kota = STVARNA širina rolne; donja (uža) kota = korisna širina traka
    o += dimH(X0, X1, topY - 16, (edge > 0.5 ? ('rolna ' + Math.round(total)) : (Math.round(total))) + ' mm');
    if (edge > 0.5) {
        const uX0 = X0 + lPx, uX1 = X1 - rPx;
        o += dimH(uX0, uX1, topY + h + 26 + perfH, 'korisno ' + Math.round(used) + ' mm');
        o += '<text x="' + ((X0 + X1) / 2) + '" y="' + (topY + h + 46 + perfH) + '" text-anchor="middle" font-size="10" font-weight="800" fill="#b91c1c">⚠ Ivični otpad ' + Math.round(edge) + ' mm — rolna je šira od idealne (' + Math.round(ideal) + ' mm)</text>';
    }
    const vbH = (edge > 0.5 ? 150 : 120) + perfH;
    return '<svg viewBox="0 0 710 ' + vbH + '" width="100%" style="max-width:640px;background:#fff">' + o + '</svg>';
}

const COLm = '#d97706', COLs = '#2563eb', COLk = '#4338ca', COLp = '#7c3aed';
function infoC(l, v) { return '<div class="c"><div class="l">' + esc(l) + '</div><div class="v">' + esc(v || '—') + '</div></div>'; }
function stat(l, v, u, c) { return '<div class="stat"><div class="bar" style="background:' + c + '"></div><div class="l">' + esc(l) + '</div><div class="v">' + esc(v) + ' <span class="u">' + esc(u) + '</span></div></div>'; }
// Napomena blok (crveno) — prikazuje op-napomenu + globalnu ako su upisane
function napHtml(D, op) {
    var nap = D.nap || {};
    var o = op && nap[op] ? String(nap[op]).trim() : "";
    var g = nap.global ? String(nap.global).trim() : "";
    var parts = [];
    if (o) parts.push(esc(o));
    if (g && g !== o) parts.push(esc(g));
    if (!parts.length) return "";
    // Napomena je VAŽNA — veća, podebljana, sa jasnim naslovom i debelom crvenom ivicom,
    // da je operater ne previdi.
    return '<div class="ulaz nap" style="font-size:19px;line-height:1.4;border-left:9px solid #dc2626;background:#fef2f2;color:#991b1b;margin-top:14px;padding:14px 18px;border-radius:0 12px 12px 0;box-shadow:0 2px 6px rgba(220,38,38,.16)">'
        + '<div style="font-size:14px;font-weight:950;letter-spacing:1.4px;text-transform:uppercase;color:#dc2626;margin-bottom:6px">📝 NAPOMENA</div>'
        + '<div style="font-weight:800">' + parts.join(' · ') + '</div>'
        + '</div>';
}
function statRow(D, extra, opts) {
    opts = opts || {};
    var jed = (D.jedinica || 'm');
    // Zadata (poručena) vrednost u JEDINICI koju je kupac zadao — jasno označena.
    var mLab = 'Dužina trake' + (jed === 'm' ? ' (zadato)' : '');
    var kgLab = 'Kilaža' + (jed === 'kg' ? ' (zadato)' : '');
    var kgVal = (jed === 'kg' && D.zadatoV) ? fmtN(D.zadatoV) : fmtN(Math.round(D.kgUkupno || 0));
    var out = '<div class="stats">'
        // Na nalogu za ŠTAMPU se NE prikazuje „Dužina trake" (finalna traka po slojevima) — nego matična (metara za štampu).
        + (opts.stampa ? '' : stat(mLab, fmtN(D.kolicina), 'm', COLm))
        + stat(kgLab, kgVal, 'kg', '#0d9488');
    if (jed === 'kom' && D.zadatoV) out += stat('Količina (zadato)', fmtN(D.zadatoV), 'kom', '#6366f1');
    out += (extra || '')
        + stat(opts.stampa ? ('Metara za štampu +' + (D.skartPct || 5) + '%') : ('Matična +' + (D.skartPct || 5) + '%'), fmtN(D.metriMatPlus), 'm', '#059669')
        + stat('Debljina', (opts.stampa && opts.debU != null) ? opts.debU : D.TOTu, 'µm', '#0ea5e9')
        + stat('Slojeva', D.LAY.length, D.LAY.length === 4 ? 'kvadripleks' : (D.LAY.length === 3 ? 'tripleks' : (D.LAY.length === 2 ? 'dupleks' : 'sloj')), '#14b8a6')
        + (D.jeTabak
            ? stat('Ban', D.N || '—', 'popreko', COLp)
            : stat('Traka', D.rez.brojTraka || '—', '×' + (D.rez.sirinaTrake || '—') + 'mm', COLp))
        + '</div>';
    return out;
}
// Identitet naloga (Kupac / Tip / Proizvod) — ide NA VRH svake operacije, iznad pločica.
function identBlock(kupac, tip, proizvod, materijal) {
    return '<div class="ident">' +
        '<div class="ir"><div class="ik">' + esc(T("nalog.kupac", "Kupac")) + '</div><div class="iv">' + esc(kupac || '—') + '</div></div>' +
        '<div class="ir tip"><div class="ik">Tip</div><div class="iv">' + esc(tip || '—') + '</div></div>' +
        '<div class="ir prod"><div class="ik">' + esc(T("nalog.proizvod", "Proizvod")) + '</div><div class="iv">' + esc(proizvod || '—') + '</div></div>' +
        (materijal ? '<div class="ir mat"><div class="ik">' + esc(materijal.labela || 'Materijal') + '</div><div class="iv">' + materijal.html + '</div></div>' : '') +
        ((KORONA && (KORONA.t || KORONA.n)) ? '<div class="ir kor"><div class="ik">🔆 Korona tretman</div><div class="iv">' + (KORONA.t ? '<b>' + esc(KORONA.t) + '</b>' : '') + (KORONA.t && KORONA.n ? ' <span style="color:#64748b">· ' + esc(KORONA.n) + '</span>' : (KORONA.n ? esc(KORONA.n) : '')) + '</div></div>' : '') +
        '</div>';
}

// Spoj materijala (za nalog rezanja): po sloju vrsta + pod-vrsta + oznaka + debljina,
// + ukupna debljina, i oznaka mono/dupleks/tripleks/kvadripleks po broju slojeva.
function spojMaterijala(LAY) {
    const lay = (LAY || []).filter(function (l) { return l && (l.n || l.oz || l.u); });
    if (!lay.length) return null;
    var PLEX = { 1: 'MONO', 2: 'DUPLEKS', 3: 'TRIPLEKS', 4: 'KVADRIPLEKS' };
    var plex = PLEX[lay.length] || (lay.length + ' SLOJEVA');
    var ukupnaDeb = lay.reduce(function (s, l) { return s + (num(l.u) || 0); }, 0);
    var delovi = lay.map(function (l) {
        var t = [l.n, l.pv, l.oz].filter(Boolean).join(' ');
        if (l.u) t += ' ' + (num(l.u)) + ' µm';
        return '<b>' + esc(t) + '</b>';
    });
    var html = delovi.join('<span style="color:#94a3b8"> + </span>')
        + ' <span style="color:#64748b">= ukupno ' + fmtN(ukupnaDeb) + ' µm</span>';
    return { labela: 'Materijal (' + plex + ')', html: html };
}
// Ostatak identifikacije (bez Kupac/Tip/Proizvod — oni su gore u identBlock).
function infoBlock(D) { return '<div class="info">' + infoC('Šifra', D.sifra) + infoC('Dimenzije', D.dimenzije) + infoC('Kom', D.kom) + infoC('Idealna širina', (D.idealnaSir || D.sirinaMat) + ' mm') + infoC('Rok', D.rok) + '</div>'; }
// Pun opis jednog sloja: vrsta + pod-vrsta + oznaka + debljina (za SPOJ i REDOSLED kaširanja)
function komp(l) { if (!l) return ''; var t = [l.n, l.pv, l.oz].filter(Boolean).join(' '); if (l.u) t += ' ' + num(l.u) + ' µm'; return t; }
function secH(no, c, tt, src) { return '<div class="sec-h"><span class="no" style="background:' + c + '">' + no + '</span><span class="tt">' + esc(tt) + '</span><span class="rule"></span>' + (src ? '<span class="src">' + esc(src) + '</span>' : '') + '</div>'; }
function th(arr, c) { return '<thead><tr>' + arr.map(function (h) { const cls = h.n ? ' class="n"' : ''; return '<th' + cls + ' style="background:' + c + '12;color:' + c + '">' + esc(h.t || h) + '</th>'; }).join('') + '</tr></thead>'; }
function foot(a, b, cc) { return '<div class="foot"><div class="sign"><div class="line">' + esc(a) + '</div></div><div class="sign"><div class="line">' + esc(b) + '</div></div><div class="sign"><div class="line">' + esc(cc) + '</div></div></div>'; }
function hd(D, ic, naslov, c, no) { return '<div class="hd" style="background:linear-gradient(135deg,#111827,' + c + ' 150%)"><div class="hd-top"><div class="brand"><div class="mono">MP</div><div><div class="co">MAROPACK D.O.O.</div><div class="nm">PROIZVODNJA AMBALAŽE</div></div></div><div class="docmeta"><div><span class="k">Nalog</span><b>' + esc(D.broj) + '</b></div><div><span class="k">Datum</span>' + esc(D.datum) + '</div><div><span class="k">Rok</span>' + esc(D.rok) + '</div>' + (D.nedelja ? '<div><span class="k">Nedelja</span>' + esc(D.nedelja) + '</div>' : '') + '</div></div><div class="title"><span class="ic">' + ic + '</span><span class="big">' + esc(naslov) + '</span><span class="badge">' + no + '</span>' + (D.qr ? '<div class="qrbox"><img class="hdqr" src="' + D.qr + '" alt="QR"/><div class="cap">SKENIRAJ<br>START · PAUZA · KRAJ</div></div>' : '') + '</div>' + ((D.pis || D.porudzbina) ? '<div class="pisbr">' + (D.pis ? '📋 PIS nalog: <b>' + esc(D.pis) + '</b>' : '') + (D.pis && D.porudzbina ? ' &nbsp;·&nbsp; ' : '') + (D.porudzbina ? '🧾 Porudžbina: <b>' + esc(D.porudzbina) + '</b>' : '') + '</div>' : '') + '</div>'; }
function pageWrap(D, inner, pp) { return '<div class="a4">' + inner + '<div class="pp2">' + esc(D.broj) + '</div><div class="pp">' + esc(pp) + '</div></div>'; }
function kg(D, l) { return (l.gm2 * D.kgF).toFixed(1); }
function matRows(D, extra) { return D.LAY.map(function (l, i) { return '<tr><td><span class="dot-c" style="background:' + l.c + '"></span>' + (i + 1) + '</td><td>' + esc(l.n) + '</td><td>' + esc(l.pv || '—') + '</td><td>' + esc(l.oz || '—') + '</td><td>' + esc(l.pr || '—') + '</td><td class="n">' + l.u + ' µm</td><td class="n">' + (l.gm2 ? l.gm2.toFixed(1) : '—') + '</td><td class="n">' + (l.koef ? l.koef.toFixed(3) : '—') + '</td><td class="n">' + D.sirinaMat + '</td><td class="n">' + fmtN(D.metriMat) + '</td><td class="n">' + kg(D, l) + '</td>' + (extra ? '<td>' + (l.st ? 'DA' : '—') + '</td>' : '') + '</tr>'; }).join(''); }
function totalKg(D) { return D.LAY.reduce(function (s, l) { return s + l.gm2 * D.kgF; }, 0).toFixed(1); }

// Operacija kojoj pripada materijal datog SLOJA:
// sloj 1 = štampa (štampani/osnovni sloj), sloj 2 = 1. kaширanje, sloj 3 = 2. kaширanje…
function opZaSloj(sloj) {
    var k = Number(sloj) || 1;
    if (k <= 1) return 'Materijal za štampu';
    return 'Materijal za ' + (k - 1) + '. kaширanje';
}
// Grupiše rezervisane rolne PO OPERACIJI (sloju) i pravi redove tabele sa zaglavljem grupe.
// renderTr(r, globalniIndex) → '<tr>…</tr>'. colspan = broj kolona tabele.
function rolneGrupno(rolne, renderTr, colspan) {
    var grupe = {}, redosled = [];
    (rolne || []).forEach(function (r) {
        var sloj = (r && r.sloj && r.sloj > 0) ? Number(r.sloj) : 1;
        if (!grupe[sloj]) { grupe[sloj] = []; redosled.push(sloj); }
        grupe[sloj].push(r);
    });
    redosled.sort(function (a, b) { return a - b; });
    var gi = 0, html = '';
    redosled.forEach(function (sloj) {
        var lista = grupe[sloj];
        var mSum = lista.reduce(function (s, r) { return s + (Number(r.alok) || Number(r.rolnaM) || Number(r.alocirano_m) || 0); }, 0);
        html += '<tr class="grp"><td colspan="' + colspan + '">📦 ' + esc(opZaSloj(sloj)) + ' · ' + lista.length + (lista.length === 1 ? ' rolna' : ' rolne') + (mSum ? ' · ' + fmtN(Math.round(mSum)) + ' m' : '') + '</td></tr>';
        lista.forEach(function (r) { html += renderTr(r, gi++); });
    });
    return html;
}

// Raspodela N rolni na strane: prva strana manji kapacitet (ima zaglavlje/struktura),
// ostale veći. Vraća niz veličina po stranama, uravnoteženo, uz poštovanje kapaciteta.
function raspodelaRolni(total, firstCap, contCap) {
    total = Math.max(0, Math.floor(total));
    if (total <= firstCap) return [total];
    var n = 1 + Math.ceil((total - firstCap) / contCap);
    var caps = []; for (var i = 0; i < n; i++) caps.push(i === 0 ? firstCap : contCap);
    var base = Math.floor(total / n), rem = total - base * n;
    var sizes = caps.map(function () { return base; });
    for (var j = 0; j < rem; j++) sizes[j % n]++;
    // Poštuj kapacitete — prelij višak na sledeću stranu
    for (var k = 0; k < n; k++) { if (sizes[k] > caps[k]) { var ov = sizes[k] - caps[k]; sizes[k] = caps[k]; if (k + 1 < n) sizes[k + 1] += ov; } }
    // Ako je zbog prelivanja ostalo rolni (poslednja strana prepunjena preko contCap), dodaj stranu
    var sum = sizes.reduce(function (a, b) { return a + b; }, 0);
    while (sum < total) { sizes.push(Math.min(contCap, total - sum)); sum += sizes[sizes.length - 1]; }
    return sizes;
}

// Grupiše rolne po sloju i DELI redove na više strana (sizes = raspodelaRolni).
// Vraća niz HTML sekcija (<div class="sec">…</div>), po jedna za svaku stranu.
// Zaglavlje grupe se ponavlja na svakoj strani; ako grupa prelazi stranu → „· nastavak".
function roleSekcije(rolne, renderTr, colspan, c, theadHtml, firstCap, contCap, titleBase, srcBase) {
    var grupe = {}, redosled = [];
    (rolne || []).forEach(function (r) { var s = (r && r.sloj && r.sloj > 0) ? Number(r.sloj) : 1; if (!grupe[s]) { grupe[s] = []; redosled.push(s); } grupe[s].push(r); });
    redosled.sort(function (a, b) { return a - b; });
    var gi = 0, items = [], meta = {};
    redosled.forEach(function (sloj) {
        var lista = grupe[sloj];
        var mSum = lista.reduce(function (s, r) { return s + (Number(r.alok) || Number(r.rolnaM) || Number(r.alocirano_m) || 0); }, 0);
        meta[sloj] = { count: lista.length, mSum: mSum };
        lista.forEach(function (r) { items.push({ sloj: sloj, html: renderTr(r, gi++) }); });
    });
    var grpHtml = function (sloj, nast) {
        var m = meta[sloj] || { count: 0, mSum: 0 };
        return '<tr class="grp"><td colspan="' + colspan + '">📦 ' + esc(opZaSloj(sloj)) + ' · ' + m.count + (m.count === 1 ? ' rolna' : ' rolne') + (m.mSum ? ' · ' + fmtN(Math.round(m.mSum)) + ' m' : '') + (nast ? ' · nastavak' : '') + '</td></tr>';
    };
    var sizes = raspodelaRolni(items.length, firstCap, contCap);
    var pages = [], pi = 0, cur = '', rows = 0, curSloj = null, started = {};
    items.forEach(function (it) {
        if (pi < sizes.length - 1 && rows >= sizes[pi]) { pages.push(cur); cur = ''; rows = 0; pi++; curSloj = null; }
        if (curSloj !== it.sloj) { cur += grpHtml(it.sloj, !!started[it.sloj]); started[it.sloj] = true; curSloj = it.sloj; }
        cur += it.html; rows++;
    });
    if (cur || !pages.length) pages.push(cur);
    var N = pages.length;
    return pages.map(function (body, idx) {
        var title = idx === 0 ? titleBase : (titleBase + ' — nastavak');
        var src = N > 1 ? ('strana ' + (idx + 1) + '/' + N) : srcBase;
        return '<div class="sec">' + secH(2, c, title, src) + '<table class="rl">' + theadHtml + '<tbody>' + body + '</tbody></table></div>';
    });
}

function pMat(D) {
    const c = COLm;
    const theadRl = th(['QR rolne', 'Vrsta', 'Pod-vrsta', 'Oznaka', 'Proizv.', { t: 'Deb. (µm)', n: 1 }, { t: 'Širina', n: 1 }, 'LOT', 'Lokacija', { t: 'Metara', n: 1 }, { t: 'Kg', n: 1 }], c);
    const rolneList = (Array.isArray(D.rolne) && D.rolne.length ? D.rolne : D.LAY.map(function (l, li) { return { qr: '—', sloj: li + 1, n: l.n, pv: l.pv, oz: l.oz, pr: l.pr, u: l.u, sir: num(l.sirina) || num(D.sirinaMat) || 0, lot: '—', lok: '—' }; }));
    const renderTr = function (r, ri) {
        // Sve rezervisane rolne su za neki SLOJ. Ako rolni fale snapshot podaci materijala
        // (vrsta/oznaka/debljina…), povuci ih iz odgovarajućeg sloja (r.sloj), a ako nema —
        // iz prvog sloja (kod jednoslojne folije su sve rolne isti materijal).
        var si = (r.sloj && r.sloj > 0) ? (r.sloj - 1) : ri;
        var Lr = D.LAY[si] || D.LAY[0] || {};
        var vN = r.n || Lr.n || '';
        var vPV = r.pv || Lr.pv || '';
        var vOZ = r.oz || Lr.oz || '';
        var vPR = r.pr || Lr.pr || '';
        var vU = num(r.u) || 0;
        var mNaRolni = r.rolnaM || r.alok || 0;
        var vKG = (r.kg != null) ? r.kg : (Lr.gm2 && mNaRolni ? +(Lr.gm2 * (D.sirinaMat / 1000) * mNaRolni / 1000).toFixed(1) : null);
        var vSir = num(r.sir) || 0;
        var sirCell = vSir ? ((D.idealnaSir && sirImaOtpad(vSir, D.idealnaSir)) ? '<b style="color:#b91c1c">' + vSir + ' mm</b>' : (vSir + ' mm')) : '—';
        return '<tr><td>' + esc(r.qr || '—') + '</td><td>' + esc(vN || '—') + '</td><td>' + esc(vPV || '—') + '</td><td>' + esc(vOZ || '—') + '</td><td>' + esc(vPR || '—') + '</td><td class="n">' + (vU ? (vU + ' µm') : '—') + '</td><td class="n">' + sirCell + '</td><td>' + esc(r.lot || '—') + '</td><td>📍 ' + esc(r.lok || '—') + '</td><td class="n">' + (mNaRolni ? fmtN(mNaRolni) : '—') + '</td><td class="n">' + (vKG != null ? fmtN(vKG) : '—') + '</td></tr>';
    };
    // Rolne podeljene na strane (prva strana ima manje mesta zbog zaglavlja + strukture)
    const rolePages = roleSekcije(rolneList, renderTr, 11, c, theadRl, 12, 24, 'Rezervisane role iz magacina', 'razdvojeno po operaciji');
    const widthNote = (function () {
        var ideal = num(D.idealnaSir);
        var rolneSir = (Array.isArray(D.rolne) ? D.rolne : []).map(function (r) { return num(r.sir); }).filter(function (x) { return x > 0; });
        var koris = rolneSir.length ? Math.max.apply(null, rolneSir) : num(D.sirinaMat);
        if (!ideal || !koris) return '';
        var razlika = koris - ideal;
        if (razlika > 0) {
            var pct = ((razlika / koris) * 100).toFixed(1);
            return '<div class="ulaz" style="border-left-color:#d97706;background:#fffbeb;color:#92400e;margin-top:12px">' +
                '<b>📐 Širina materijala:</b> Idealna <b>' + ideal + ' mm</b> &nbsp;·&nbsp; Korišćena rolna <b style="color:#b91c1c">' + koris + ' mm</b> &nbsp;·&nbsp; Ivični otpad <b>' + razlika + ' mm</b> (≈ ' + pct + '%). ' +
                '💡 Za sledeću porudžbinu naruči materijal širine <b>' + ideal + ' mm</b> da nema otpada.</div>';
        }
        return '<div class="ulaz" style="border-left-color:#16a34a;background:#f0fdf4;color:#166534;margin-top:12px"><b>📐 Širina materijala:</b> Idealna <b>' + ideal + ' mm</b> &nbsp;·&nbsp; Korišćena <b>' + koris + ' mm</b> — bez ivičnog otpada. ✓</div>';
    })();
    const N = rolePages.length;
    const tail = widthNote + napHtml(D, 'materijal') + foot('Pripremio (magacioner)', 'Datum / vreme', 'Preuzeo (proizvodnja)');
    const page1Top = hd(D, '📦', T("nalog.nalog_materijal"), c, N > 1 ? ('materijal 1/' + N) : 'materijal') + '<div class="body">' + identBlock(D.kupac, D.tipLabel, D.proizvod) + statRow(D) + infoBlock(D) +
        '<div class="ulaz"><b>Obračun:</b> Poručeno <b>' + fmtN(D.zadatoV) + ' ' + esc(D.jedinica) + '</b> &rarr; ' + fmtN(D.kolicina) + ' m trake &divide; ' + D.N + ' traka = ' + fmtN(D.metriMat) + ' m matične &nbsp;·&nbsp; +' + (D.skartPct || 5) + '% škart = <b>' + fmtN(D.metriMatPlus) + ' m</b> &nbsp;·&nbsp; materijal <b>' + fmtN(Math.round(D.kgPlus || 0)) + ' kg</b> (širina ' + D.sirinaMat + ' mm)</div>' +
        '<div class="sec">' + secH(1, c, 'Struktura materijala po sloju', 'iz templejta / kalkulacije') + '<table>' + th(['Sloj', 'Vrsta', 'Pod-vrsta', 'Oznaka', 'Proizvođač', { t: 'Debljina (µm)', n: 1 }, { t: 'g/m²', n: 1 }, { t: 'Koef.', n: 1 }, { t: 'Širina', n: 1 }, { t: 'Potrebno', n: 1 }, { t: 'Kg', n: 1 }, 'Št.'], c) + '<tbody>' + matRows(D, true) + '<tr class="tot"><td colspan="10" style="text-align:right">UKUPNO (' + D.TOTu + ' µm)</td><td class="n">' + totalKg(D) + '</td><td></td></tr></tbody></table></div>';
    // Jedna strana — sve kao i pre
    if (N <= 1) {
        return pageWrap(D, page1Top + (rolePages[0] || '') + tail + '</div>', 'Strana · materijal');
    }
    // Više strana — rolne se prelivaju; zaglavlje/struktura samo na 1. strani, potpis na poslednjoj
    var out = pageWrap(D, page1Top + rolePages[0] + '<div class="ulaz" style="border-left-color:#64748b;background:#f8fafc;color:#475569;margin-top:10px">↪ Nastavak rezervisanih rolni na strani 2/' + N + '.</div></div>', 'Strana · materijal 1/' + N);
    for (var k = 1; k < N; k++) {
        var last = k === N - 1;
        var inner = hd(D, '📦', T("nalog.nalog_materijal") + ' — nastavak', c, 'materijal ' + (k + 1) + '/' + N) + '<div class="body">' + identBlock(D.kupac, D.tipLabel, D.proizvod) + rolePages[k] + (last ? tail : '<div class="ulaz" style="border-left-color:#64748b;background:#f8fafc;color:#475569;margin-top:10px">↪ Nastavak na strani ' + (k + 2) + '/' + N + '.</div>') + '</div>';
        out += pageWrap(D, inner, 'Strana · materijal ' + (k + 1) + '/' + N);
    }
    return out;
}

// Potrošnja boje: Boja+Razr(kg) = površina(m²) × pokrivenost × aniloks × FAKTOR ÷ 1000;
// podela na Boju i Razređivač po odnosu (default 1:1, Bela/Lak 1:2). Faktor proveren na nalozima = 0,855.
var BOJA_FAKTOR = 0.855;
// Cene boje po kg (€). Menjaju se ovde na jednom mestu.
var CENE_BOJE = { cmyk: 6, pantone: 6, gold: 9, lak: 3, bela: 4, razr: 1.5 };
function cenaBojePoKg(b, cene) {
    var tip = String(b.tip || '').toLowerCase();
    var oz = String(b.oznaka || '').trim().toLowerCase();
    var s = tip + ' ' + oz;
    if (/lak/.test(s)) return cene.lak;
    if (/bela|white/.test(s)) return cene.bela;
    if (/gold|zlat|metal/.test(s)) return cene.gold;
    if (/proces|cmyk/.test(tip)) return cene.cmyk;
    if (['c', 'm', 'y', 'k', 'cyan', 'magenta', 'yellow', 'black', 'pblack', 'process black', 'p black'].indexOf(oz) >= 0) return cene.cmyk;
    return cene.pantone;   // spot / pantone (default)
}
function jeLak(b) { return /lak/.test((String(b.tip || '') + ' ' + String(b.oznaka || '')).toLowerCase()); }
function potrosnjaBoje(D) {
    var c = COLs;
    // Širina za potrošnju = ŠIRINA ŠTAMPE (motiv), ne širina materijala. Ako nije uneta,
    // koristi se širina materijala (normalni nalozi pune celu širinu). Faktor je konstanta 0,855.
    var sirStampe = num(D.sirinaStampe) || num(D.sirinaMat) || 0;
    var povrsina = (num(D.metriMat) || 0) * (sirStampe / 1000);   // m²
    var faktor = num(D.bojaFaktor) || BOJA_FAKTOR;
    var cene = (D.ceneBoje && typeof D.ceneBoje === 'object') ? Object.assign({}, CENE_BOJE, D.ceneBoje) : CENE_BOJE;
    // Osnova za €/kg = težina ODŠTAMPANOG sloja (kroz štampu prolazi samo taj sloj; laminacija je posle),
    // i to po ŠIRINI ŠTAMPE (ne po širini materijala) — pa cena boje po kg bude po štampanoj širini.
    var layStampa = (D.LAY || []).filter(function (l) { return l.st; });
    var osnovaLay = layStampa.length ? layStampa : ((D.LAY && D.LAY.length) ? [D.LAY[0]] : []);
    var gsumOsnova = osnovaLay.reduce(function (s, l) { return s + (num(l.gm2) || 0); }, 0);
    var tezina = (num(D.metriMat) || 0) * (sirStampe / 1000) * gsumOsnova / 1000;
    var jeLaminat = (D.LAY || []).length > osnovaLay.length;
    var fmt2 = function (v) { return (Math.round((v || 0) * 100) / 100).toFixed(2).replace('.', ','); };
    var parsePct = function (v) {
        var s = String(v == null ? '' : v).replace('%', '').replace(',', '.').trim();
        var n = parseFloat(s); if (isNaN(n)) return 0;
        return n / 100;        // pokrivenost se uvek unosi u %, kao u editoru: „0,86" → 0,0086; „21,35" → 0,2135
    };
    var parseOdnos = function (b) {
        var s = String(b.odnos || '').trim();
        var m = s.match(/(\d+(?:[.,]\d+)?)\s*[:\/]\s*(\d+(?:[.,]\d+)?)/);
        if (m) { var a = parseFloat(m[1].replace(',', '.')), r = parseFloat(m[2].replace(',', '.')); if (a + r > 0) return { a: a, r: r, txt: m[1] + ':' + m[2] }; }
        var t = (String(b.tip || '') + ' ' + String(b.oznaka || '')).toLowerCase();
        if (/bela|bijel|white/.test(t)) return { a: 1, r: 2, txt: '1:2' };
        return { a: 1, r: 1, txt: '1:1' };
    };
    var razrCena = num(cene.razr) || 0;   // cena razређivača €/kg (ista za sve)
    var ukBR = 0, ukB = 0, ukR = 0, ukPct = 0, ima = false, ukBojaEur = 0, ukLakEur = 0, ukRazrEur = 0;
    var rows = (D.boje || []).map(function (b) {
        var pf = parsePct(b.pokrivenost), anil = num(b.anilox) || 0;
        var br = povrsina * pf * anil * faktor / 1000;
        var od = parseOdnos(b), bo = (od.a + od.r) > 0 ? br * od.a / (od.a + od.r) : br / 2, ra = br - bo;
        var cen = cenaBojePoKg(b, cene);
        var eurBoja = bo * cen;            // trošak čiste boje = BOJA (kg) × cena boje
        var eurRazr = ra * razrCena;       // trošak razређivača = RAZR (kg) × cena razређivača
        var eurRow = eurBoja + eurRazr;    // ukupno po boji
        if (jeLak(b)) ukLakEur += eurBoja; else ukBojaEur += eurBoja;
        ukRazrEur += eurRazr;
        if (pf > 0 || anil > 0) ima = true;
        ukBR += br; ukB += bo; ukR += ra; ukPct += pf * 100;
        return '<tr><td style="text-align:center">' + (b.stanica != null ? b.stanica : '') + '</td>'
            + '<td><span class="sw" style="display:inline-block;width:12px;height:12px;border-radius:3px;border:1px solid rgba(0,0,0,.18);vertical-align:middle;margin-right:6px;background:' + (b.sw || '#94a3b8') + '"></span>' + esc(b.oznaka || 'boja') + '</td>'
            + '<td class="n">' + (pf > 0 ? fmt2(pf * 100) + '%' : '—') + '</td>'
            + '<td class="n">' + (anil || '—') + '</td>'
            + '<td class="n">' + fmt2(br) + '</td><td class="n">' + fmt2(bo) + '</td><td class="n">' + fmt2(ra) + '</td>'
            + '<td style="text-align:center;color:#64748b">' + od.txt + '</td></tr>';
    }).join('');
    var head = '<thead><tr>'
        + ['RB', 'Naziv boje', 'Pokriv.', 'Anil.', 'B+R kg', 'Boja kg', 'Razr. kg', 'Odnos']
            .map(function (t, i) { return '<th style="text-align:' + (i === 1 ? 'left' : 'center') + ';background:' + c + '12;color:' + c + '">' + t + '</th>'; }).join('')
        + '</tr></thead>';
    var foot = '<tr style="font-weight:900;background:#f8fafc"><td colspan="2" style="text-align:right">UKUPNO</td>'
        + '<td class="n">' + fmt2(ukPct) + '%</td><td></td><td class="n">' + fmt2(ukBR) + '</td><td class="n">' + fmt2(ukB) + '</td><td class="n">' + fmt2(ukR) + '</td><td></td></tr>';
    var sirNapomena = (num(D.sirinaStampe) && num(D.sirinaStampe) !== num(D.sirinaMat))
        ? ('širina štampe ' + Math.round(sirStampe) + ' mm (materijal ' + D.sirinaMat + ' mm)')
        : ('širina štampe ' + Math.round(sirStampe) + ' mm');
    // Cena po kg proizvoda (kao polje „Boja / Lak €/kg" u zaglavlju naloga)
    var bojaEURkg = tezina > 0 ? ukBojaEur / tezina : 0;
    var lakEURkg = tezina > 0 ? ukLakEur / tezina : 0;
    var razrEURkg = tezina > 0 ? ukRazrEur / tezina : 0;
    // Ručni trošak po kg sa templejta (stampa.trosakBoje) ima prednost nad auto-računom.
    var _tov = (D.trosakBoje && typeof D.trosakBoje === 'object') ? D.trosakBoje : {};
    var _manT = function (k) { return _tov[k] != null && _tov[k] !== ''; };
    if (_manT('boja')) bojaEURkg = num(_tov.boja);
    if (_manT('lak')) lakEURkg = num(_tov.lak);
    if (_manT('razr')) razrEURkg = num(_tov.razr);
    var ukupnoEur = ukBojaEur + ukLakEur + ukRazrEur;
    var ukupnoEURkg = _manT('uk') ? num(_tov.uk) : (bojaEURkg + lakEURkg + razrEURkg);
    var cenaBox = ima
        ? '<div class="ulaz" style="margin-top:6px;font-size:12px;background:#f0fdf4;border-left-color:#22c55e;color:#14532d">'
            + '<b>Cena (€/kg proizvoda):</b> Boja <b>' + fmt2(bojaEURkg) + '</b>'
            + (ukLakEur > 0 ? ' · Lak <b>' + fmt2(lakEURkg) + '</b>' : '')
            + ' · Razređivač <b>' + fmt2(razrEURkg) + '</b> = <b>' + fmt2(ukupnoEURkg) + ' €/kg</b>'
            + ' &nbsp;·&nbsp; ukupan trošak <b>' + fmt2(ukupnoEur) + ' €</b> (boja ' + fmt2(ukBojaEur + ukLakEur) + ' € + razređivač ' + fmt2(ukRazrEur) + ' €, težina ' + (jeLaminat ? 'odštampanog sloja ' : '') + fmt2(tezina) + ' kg)'
            + '<div style="font-size:10.5px;color:#64748b;margin-top:3px">Cene: CMYK ' + fmt2(cene.cmyk) + ' · Pantone ' + fmt2(cene.pantone) + ' · Gold ' + fmt2(cene.gold) + ' · Bela ' + fmt2(cene.bela) + ' · Lak ' + fmt2(cene.lak) + ' · Razređivač ' + fmt2(razrCena) + ' €/kg</div></div>'
        : '';
    var nap = ima
        ? '<div class="ulaz" style="margin-top:6px;font-size:11px">Površina ' + fmt2(povrsina) + ' m² (dužina ' + fmtN(D.metriMat) + ' m × ' + sirNapomena + ') · faktor ' + String(faktor).replace('.', ',') + '. Boja+Razr = površina × pokrivenost × aniloks × faktor.</div>'
        : '<div class="ulaz" style="margin-top:6px;font-size:11px;color:#b45309">Unesi pokrivenost (%) po boji u editoru boja da se potrošnja izračuna.</div>';
    var colg = '<colgroup>'
        + '<col style="width:6%"><col style="width:34%"><col style="width:11%"><col style="width:8%">'
        + '<col style="width:12%"><col style="width:11%"><col style="width:12%"><col style="width:6%">'
        + '</colgroup>';
    return '<div class="sec">' + secH(4, c, 'Potrošnja i cena boje', 'pokrivenost × aniloks × površina × faktor') + '<table class="boje-potro">' + colg + head + '<tbody>' + rows + foot + '</tbody></table>' + cenaBox + nap + '</div>';
}

function pStampa(D) {
    const c = COLs; const L0 = D.LAY.find(function (l) { return l.st; }) || D.LAY[0] || { n: '', pv: '', oz: '', pr: '', u: 0, gm2: 0, c: '#3b82f6' };
    const bojeList = (D.boje.length ? D.boje : [
        { sw: '#22d3ee', stanica: 1, oznaka: 'Cyan', tip: 'Procesna', anilox: '—', klise: '—' },
        { sw: '#ec4899', stanica: 2, oznaka: 'Magenta', tip: 'Procesna', anilox: '—', klise: '—' },
        { sw: '#facc15', stanica: 3, oznaka: 'Yellow', tip: 'Procesna', anilox: '—', klise: '—' },
        { sw: '#1f2937', stanica: 4, oznaka: 'Black', tip: 'Procesna', anilox: '—', klise: '—' }
    ]);
    const bojeRows = bojeList.map(function (b) {
        var badge = '<span style="display:inline-flex;align-items:center;justify-content:center;min-width:26px;height:26px;padding:0 7px;background:' + c + ';color:#fff;font-weight:900;border-radius:8px;font-size:13px">' + esc(b.stanica != null ? String(b.stanica) : '') + '</span>';
        return '<tr>'
            + '<td style="text-align:center;vertical-align:middle">' + badge + '</td>'
            + '<td style="vertical-align:middle"><span class="sw" style="display:inline-block;width:15px;height:15px;border-radius:4px;border:1px solid rgba(0,0,0,.18);vertical-align:middle;margin-right:8px;background:' + (b.sw || '#94a3b8') + '"></span><b>' + esc(b.oznaka || 'boja') + '</b></td>'
            + '<td style="text-align:center;vertical-align:middle">' + esc(b.tip || '—') + '</td>'
            + '<td style="text-align:center;vertical-align:middle;font-weight:900;color:#0f172a;white-space:nowrap">' + fmtAnilox(b.anilox) + '</td>'
            + '<td style="text-align:center;vertical-align:middle">' + esc(b.klise || '—') + '</td>'
            + '</tr>';
    }).join('');
    var bojeThead = '<thead><tr>'
        + '<th style="text-align:center;background:' + c + '12;color:' + c + '">Stanica</th>'
        + '<th style="text-align:left;background:' + c + '12;color:' + c + '">Boja</th>'
        + '<th style="text-align:center;background:' + c + '12;color:' + c + '">Tip</th>'
        + '<th style="text-align:center;background:' + c + '12;color:' + c + '">Anilox (l/cm · cm³)</th>'
        + '<th style="text-align:center;background:' + c + '12;color:' + c + '">Kliše</th>'
        + '</tr></thead>'; return pageWrap(D, hd(D, '🖨️', T("nalog.nalog_stampa"), c, 'štampa') + '<div class="body compact">' + identBlock(D.kupac, D.tipLabel, D.proizvod) + statRow(D, '', { stampa: true, debU: L0.u }) + infoBlock(D) +
        '<div class="sec">' + secH(1, c, 'Materijal koji se štampa', 'iz templejta') + '<table>' + th(['Sloj', 'Vrsta', 'Pod-vrsta', 'Oznaka', 'Proizvođač', { t: 'Debljina (µm)', n: 1 }, { t: 'Širina', n: 1 }, { t: 'Kg', n: 1 }], c) + '<tbody><tr><td><span class="dot-c" style="background:' + L0.c + '"></span>1</td><td>' + esc(L0.n) + '</td><td>' + esc(L0.pv || '—') + '</td><td>' + esc(L0.oz || '—') + '</td><td>' + esc(L0.pr || '—') + '</td><td class="n">' + L0.u + ' µm</td><td class="n">' + D.sirinaMat + '</td><td class="n">' + kg(D, L0) + '</td></tr></tbody></table></div>' +
        '<div class="sec">' + secH(2, c, 'Parametri štampe', 'iz templejta') + '<div class="info">' + infoC('Mašina', D.stampa.masina) + infoC('Strana', D.stampa.strana) + infoC('Broj boja', D.stampa.brojBoja) + infoC('Smer', D.stampa.smer) + infoC('Kliše', D.stampa.klise) + infoC('Obim valjka', D.stampa.obimValjka) + infoC('Hilzna', D.stampa.hilzna) + infoC('Štamparija', D.stampa.stamparija) + '</div></div>' +
        '<div class="sec">' + secH(3, c, 'Redosled boja', 'boja · anilox (linijatura · kubikaža)') + '<table>' + bojeThead + '<tbody>' + bojeRows + '</tbody></table></div>' +
        potrosnjaBoje(D) +
        '<div class="ulaz" style="margin-top:18px">🖼 <b>Izgled na rolni</b> je na sledećoj strani (veliki prikaz).</div>' +
        napHtml(D, 'stampa') +
        foot('Operater štampe', 'Kontrola kvaliteta', 'Predao u kaširanje') + '</div>', 'Strana · štampa');
}

function pRollBig(D, label, sub, pp, rollFn, hideMeta) {
    // hideMeta=true → bez donje trake (Širina trake/Hilzna/Prečnik/Smer). Ti podaci su za
    // finalnu rolnu (rezanje); na slici za ŠTAMPU se ne prikazuju.
    var meta = hideMeta ? '' : ('<div class="meta-strip"><div class="m"><b>Širina trake</b>' + (D.rez.sirinaTrake || '—') + ' mm</div><div class="m"><b>Hilzna</b>' + D.rez.hilzna + ' mm</div><div class="m"><b>Prečnik</b>' + D.rez.precnik + ' mm</div><div class="m"><b>Smer</b>' + esc(D.rez.smer) + '</div></div>');
    return pageWrap(D, '<div class="body" style="padding:24px 28px"><div class="cap2">Prilog · uz nalog ' + esc(D.broj) + '</div><div class="bigttl">' + esc(label) + '</div><div class="bigsub">' + esc(sub) + '</div><div class="framed">' + (rollFn || roll)(D, 720, 1000) + '</div>' + meta + '</div>', pp);
}

// PRILOG: originalna uploadovana slika dizajna preko CELE A4 strane, bez iskrivljenja
// (xMidYMid meet) — da crvene kote/oznake koje su DEO slike budu čitljive u punoj veličini.
// Vraća "" ako nema prave uploadovane slike (generisana nalepnica se ne prikazuje ovde).
function pDizajnFull(D, dz, naslov) {
    var z = dz || {};
    var url = z.url || z.slika || "";
    if (!url) return "";
    var safe = String(url).replace(/"/g, "&quot;");
    var img = '<svg viewBox="0 0 760 980" width="100%" style="display:block;background:#fff">' +
        '<rect width="760" height="980" fill="#fff"/>' +
        '<image href="' + safe + '" x="6" y="6" width="748" height="968" preserveAspectRatio="xMidYMid meet"/>' +
        '</svg>';
    return pageWrap(D, '<div class="body" style="padding:16px 20px"><div class="cap2">Prilog · uz nalog ' + esc(D.broj) + '</div><div class="bigttl">' + esc(naslov) + '</div><div class="bigsub">Originalna grafika kupca u punoj veličini — kote i oznake sa slike</div><div class="framed" style="padding:5px">' + img + '</div></div>', 'Strana · dizajn (prilog)');
}

// ---------- MONTAŽA (više dizajna na rolni) — prilog na nalogu ----------
// Trake s leva na desno, svaka popunjena svojim dizajnom (fotomarker i QR su deo slike),
// linije „mesto rezanja", kote širina po traci + ukupna, i smer odmotavanja.
var _MIDn = 0;
function montazaSvgNalog(vd) {
    var dizajni = (vd && Array.isArray(vd.dizajni)) ? vd.dizajni : [];
    var lanes = (vd && Array.isArray(vd.trake) ? vd.trake : []).filter(function (t) { return t && num(t.sirina) > 0; });
    var VW = 840, VH = 300, X0 = 40, X1 = 740, topY = 54, botY = 232, H = botY - topY;
    function wrap(inner) { return '<svg viewBox="0 0 ' + VW + ' ' + VH + '" width="100%" style="display:block;background:#fff">' + inner + '</svg>'; }
    if (!lanes.length) return wrap('<rect x="' + X0 + '" y="' + topY + '" width="' + (X1 - X0) + '" height="' + H + '" fill="#f8fafc" stroke="#cbd5e1" stroke-dasharray="6 4"/><text x="' + ((X0 + X1) / 2) + '" y="' + ((topY + botY) / 2) + '" text-anchor="middle" font-size="14" font-weight="800" fill="#94a3b8">Nema definisanih traka</text>');
    var totalMm = lanes.reduce(function (s, t) { return s + num(t.sirina); }, 0) || 1;
    var scale = (X1 - X0) / totalMm;
    var o = '<rect x="' + X0 + '" y="' + topY + '" width="' + (X1 - X0) + '" height="' + H + '" fill="#f8fafc" stroke="#1e3a8a" stroke-width="1.3"/>';
    var x = X0;
    lanes.forEach(function (ln, i) {
        var wPx = num(ln.sirina) * scale;
        var d = dizajni[num(ln.dizajnIdx)] || dizajni[0] || null;
        var uid = 'mzn' + (_MIDn++);
        o += '<rect x="' + x + '" y="' + topY + '" width="' + wPx + '" height="' + H + '" fill="#ffffff"/>';
        if (d && d.url) {
            var aspect = (num(d.w) > 0 && num(d.h) > 0) ? (num(d.w) / num(d.h)) : 1.6;
            var tileH = Math.max(16, wPx / aspect);
            var safe = String(d.url).replace(/"/g, '&quot;');
            o += '<clipPath id="' + uid + '"><rect x="' + x + '" y="' + topY + '" width="' + wPx + '" height="' + H + '"/></clipPath>';
            o += '<g clip-path="url(#' + uid + ')">';
            for (var ty = topY; ty < botY - 1; ty += tileH) o += '<image href="' + safe + '" x="' + x + '" y="' + ty + '" width="' + wPx + '" height="' + tileH + '" preserveAspectRatio="xMidYMid meet"/>';
            o += '</g>';
        } else { o += '<text x="' + (x + wPx / 2) + '" y="' + ((topY + botY) / 2) + '" text-anchor="middle" font-size="10" font-weight="800" fill="#94a3b8">(bez slike)</text>'; }
        var naz = (d && d.naziv) ? d.naziv : ('Traka ' + (i + 1));
        o += '<text x="' + (x + wPx / 2) + '" y="' + (topY + 14) + '" text-anchor="middle" font-size="10.5" font-weight="900" fill="#0f172a" stroke="#fff" stroke-width="2.8" paint-order="stroke">' + esc(naz) + '</text>';
        if (i < lanes.length - 1) o += '<line x1="' + (x + wPx) + '" y1="' + (topY - 6) + '" x2="' + (x + wPx) + '" y2="' + (botY + 6) + '" stroke="#dc2626" stroke-width="1.4" stroke-dasharray="5 4"/>';
        o += '<line x1="' + x + '" y1="' + (botY + 16) + '" x2="' + (x + wPx) + '" y2="' + (botY + 16) + '" stroke="#334155"/><line x1="' + x + '" y1="' + (botY + 12) + '" x2="' + x + '" y2="' + (botY + 20) + '" stroke="#334155"/><line x1="' + (x + wPx) + '" y1="' + (botY + 12) + '" x2="' + (x + wPx) + '" y2="' + (botY + 20) + '" stroke="#334155"/>';
        o += '<text x="' + (x + wPx / 2) + '" y="' + (botY + 30) + '" text-anchor="middle" font-size="10" font-weight="800" fill="#334155">' + num(ln.sirina) + ' mm</text>';
        x += wPx;
    });
    o += '<line x1="' + X0 + '" y1="' + (topY - 18) + '" x2="' + X1 + '" y2="' + (topY - 18) + '" stroke="#1d4ed8"/><line x1="' + X0 + '" y1="' + (topY - 22) + '" x2="' + X0 + '" y2="' + (topY - 14) + '" stroke="#1d4ed8"/><line x1="' + X1 + '" y1="' + (topY - 22) + '" x2="' + X1 + '" y2="' + (topY - 14) + '" stroke="#1d4ed8"/>';
    o += '<rect x="' + ((X0 + X1) / 2 - 92) + '" y="' + (topY - 28) + '" width="184" height="16" rx="4" fill="#fff" stroke="#1d4ed8"/><text x="' + ((X0 + X1) / 2) + '" y="' + (topY - 16) + '" text-anchor="middle" font-size="10.5" font-weight="900" fill="#1d4ed8">Širina materijala ' + Math.round(totalMm) + ' mm</text>';
    o += '<line x1="' + (X1 + 18) + '" y1="' + topY + '" x2="' + (X1 + 18) + '" y2="' + (botY - 10) + '" stroke="#7c3aed" stroke-width="2"/><path d="M' + (X1 + 18) + ' ' + botY + ' l-6 -12 h12 Z" fill="#7c3aed"/>';
    o += '<text x="' + (X1 + 32) + '" y="' + ((topY + botY) / 2) + '" font-size="9" font-weight="800" fill="#7c3aed" transform="rotate(90 ' + (X1 + 32) + ' ' + ((topY + botY) / 2) + ')" text-anchor="middle">SMER ODMOTAVANJA</text>';
    return wrap(o);
}
function montazaLegenda(vd) {
    var dizajni = (vd && Array.isArray(vd.dizajni)) ? vd.dizajni : [];
    var lanes = (vd && Array.isArray(vd.trake) ? vd.trake : []).filter(function (t) { return t && num(t.sirina) > 0; });
    if (!lanes.length) return '';
    var redovi = lanes.map(function (ln, i) {
        var d = dizajni[num(ln.dizajnIdx)] || {};
        return '<tr><td class="n">' + (i + 1) + '</td><td>' + esc(d.naziv || ('Dizajn ' + (num(ln.dizajnIdx) + 1))) + '</td><td class="n">' + num(ln.sirina) + ' mm</td></tr>';
    }).join('');
    var tot = lanes.reduce(function (s, t) { return s + num(t.sirina); }, 0);
    return '<table style="margin-top:12px"><thead><tr><th class="n">Traka</th><th>Dizajn</th><th class="n">Širina</th></tr></thead><tbody>' + redovi + '<tr class="tot"><td colspan="2" style="text-align:right">UKUPNO</td><td class="n">' + Math.round(tot) + ' mm</td></tr></tbody></table>';
}
function pMontaza(D) {
    var vd = D.viseDizajna || {};
    return pageWrap(D, '<div class="body" style="padding:18px 22px"><div class="cap2">Prilog · uz nalog ' + esc(D.broj) + '</div><div class="bigttl">MONTAŽA — RASPORED DIZAJNA</div><div class="bigsub">Više dizajna na rolni · trake s leva na desno · fotomarker i QR su deo slike dizajna</div><div class="framed" style="padding:10px">' + montazaSvgNalog(vd) + '</div>' + montazaLegenda(vd) + '</div>', 'Strana · montaža (prilog)');
}
function passRow(lab, l, wmm) { var w = num(l.sirina) || num(l.sirina_mm) || num(wmm) || 0; return '<tr><td>' + lab + '</td><td><span class="dot-c" style="background:' + l.c + '"></span>' + esc(l.n) + '</td><td>' + esc(l.pv || '—') + '</td><td>' + esc(l.oz || '—') + '</td><td>' + esc(l.pr || '—') + '</td><td class="n">' + (w ? fmtN(w) + ' mm' : '—') + '</td><td class="n">' + l.u + ' µm</td></tr>'; }
function passLam(lab, name, u, wmm) { var w = num(wmm) || 0; return '<tr style="background:#f8fafc"><td>' + lab + '</td><td colspan="4"><i>' + esc(name) + '</i></td><td class="n">' + (w ? fmtN(w) + ' mm' : '—') + '</td><td class="n">' + u + ' µm</td></tr>'; }
function passCard(title, spoj, rowsHtml, c) { return '<div style="border:1px solid var(--line);border-radius:10px;overflow:hidden;margin-bottom:10px"><div style="background:' + c + '14;color:' + c + ';font-size:11px;font-weight:900;letter-spacing:.4px;text-transform:uppercase;padding:8px 12px;display:flex;flex-wrap:wrap;gap:4px;justify-content:space-between"><span>' + esc(title) + '</span><span style="font-weight:800">spoj: ' + esc(spoj) + '</span></div><table style="margin:0">' + th(['Komponenta', 'Vrsta', 'Pod-vrsta', 'Oznaka', 'Proizvođač', { t: 'Širina (mm)', n: 1 }, { t: 'Debljina (µm)', n: 1 }], c) + '<tbody>' + rowsHtml + '</tbody></table></div>'; }
function ord(i) { return ['Prvo', 'Drugo', 'Treće', 'Četvrto', 'Peto'][i] || ((i + 1) + '.'); }
function pKas(D) {
    const c = COLk; const L = D.LAY;
    // ŠIRINA na kaширanju = širina IZABRANE (rezervisane) rolne za TAJ sloj, NE idealna.
    // Uparivanje rolne sa slojem: (1) po r.sloj (1-baziran), (2) ako sloj nije označen —
    // po IDENTITETU materijala (debljina µm + oznaka), jer svaki sloj ima svoju rolnu.
    // Red prioriteta: izabrana rolna sloja → širina iz templejta sloja → D.sirinaMat.
    const _rolne = Array.isArray(D.rolne) ? D.rolne : [];
    const _selSloj = function (i0) {
        // 1) po eksplicitnom sloju
        var bySloj = _rolne.filter(function (r) { var s = (r.sloj && r.sloj > 0) ? (r.sloj - 1) : null; return s === i0 && num(r.sir) > 0; }).map(function (r) { return num(r.sir); });
        if (bySloj.length) return Math.max.apply(null, bySloj);
        // 2) po materijalu (debljina + oznaka) — kad rolne nemaju označen sloj
        var lu = num(L[i0] && L[i0].u), loz = String((L[i0] && L[i0].oz) || "").trim().toLowerCase();
        var byMat = _rolne.filter(function (r) {
            if (!(num(r.sir) > 0)) return false;
            var ru = num(r.u), roz = String(r.oz || "").trim().toLowerCase();
            var okU = lu > 0 && ru > 0 && ru === lu;
            var okOz = loz && roz && roz === loz;
            return okU || okOz;
        }).map(function (r) { return num(r.sir); });
        if (byMat.length) return Math.max.apply(null, byMat);
        return 0;
    };
    const _selMax = (function () { var s = _rolne.map(function (r) { return num(r.sir); }).filter(function (x) { return x > 0; }); return s.length ? Math.max.apply(null, s) : 0; })();
    const _sir = function (i0) { return _selSloj(i0) || num(L[i0] && L[i0].sirina) || num(D.idealnaSir) || num(D.sirinaMat) || 0; };
    const _lam = _selMax || num(D.sirinaMat) || 0;
    const _ls = function (i0) { return Object.assign({}, L[i0], { sirina: _sir(i0) }); };
    let cards = ''; for (let i = 1; i < L.length; i++) { const prevNames = L.slice(0, i).map(function (x) { return x.n; }).join('/'); let rows; if (i === 1) rows = passRow('Sloj 1', _ls(0), _sir(0)) + passRow('Sloj 2', _ls(1), _sir(1)); else rows = passLam('Međuproizvod', 'Laminat ' + prevNames, L.slice(0, i).reduce(function (s, x) { return s + x.u; }, 0), _lam) + passRow('Sloj ' + (i + 1), _ls(i), _sir(i)); cards += passCard(ord(i - 1) + ' kaširanje', L.slice(0, i + 1).map(komp).join('  +  '), rows, c); } if (!cards) cards = '<div class="ulaz">Jednoslojni materijal — nema kaširanja.</div>';
    return pageWrap(D, hd(D, '🔗', T("nalog.nalog_kasiranje"), c, 'kaširanje') + '<div class="body">' + identBlock(D.kupac, D.tipLabel, D.proizvod) + statRow(D) +
        '<div class="ulaz"><b>Ulaz:</b> ' + esc(L.map(komp).join(' + ')) + ' — laminat se kašira u ' + Math.max(0, L.length - 1) + ' prolaza.</div>' +
        '<div class="sec">' + secH(1, c, 'Tok kaširanja po prolazima', (Math.max(0, L.length - 1)) + ' kaširanja') + cards + '</div>' +
        '<div class="sec">' + secH(2, c, 'Parametri kaširanja', 'iz templejta') + '<div class="info">' + infoC('Tip lepka', D.kas.tipLepka) + infoC('Odnos', D.kas.odnos) + infoC('Nanos', D.kas.nanos) + infoC('Broj kaširanja', D.kas.broj) + infoC('Širina valjka', D.kas.valjak ? (fmtN(D.kas.valjak) + ' mm') : '—') + infoC('Redosled', L.map(komp).join('  /  ')) + infoC('Ukupna debljina', D.TOTu + ' µm') + '</div></div>' +
        napHtml(D, 'kasiranje') +
        foot('Operater kaširanja', 'Kontrola kvaliteta', (L.filter(function (x) { return x.lak; }).length >= 2) ? 'Predao u lakiranje (spoj)' : 'Predao u rezanje') + '</div>', 'Strana · kaširanje');
}

function pLak(D) {
    const c = COLs; const L = D.LAY;
    // Lak SAMO na sloj(eve) sa čekiranim "lak". Bez toga — nema šta da se lakira.
    //  • 1 čekiran sloj  → lakira se taj materijal, PRE kaširanja;
    //  • 2+ čekirana sloja → lakira se SPOJ tih materijala, POSLE kaširanja.
    const lakSlojevi = L.filter(function (x) { return x.lak; });
    const jeSpoj = lakSlojevi.length >= 2;
    const idxOf = function (s) { return L.indexOf(s) + 1; };
    const imeSloja = function (s) { return esc(s.n || '') + (s.oz ? ' ' + esc(s.oz) : '') + ' ' + s.u + ' µm'; };
    const spojTxt = lakSlojevi.map(imeSloja).join('  +  ');
    const susedni = lakSlojevi.every(function (s, j) { return j === 0 || idxOf(s) === idxOf(lakSlojevi[j - 1]) + 1; });
    // Statistike gore = SAMO lakirani sloj / spoj, ne ceo laminat (npr. 20µm, ne 40µm).
    const debLak = lakSlojevi.reduce(function (s, x) { return s + (Number(x.u) || 0); }, 0);
    const kgLak = lakSlojevi.reduce(function (s, x) { return s + (Number(x.gm2) || 0) * D.kgF; }, 0);
    const statLak = '<div class="stats">' +
        stat(T("nalog.kolicina"), fmtN(D.metriMat), 'm', COLm) +
        stat(jeSpoj ? 'Debljina spoja' : 'Debljina', debLak || '—', 'µm', '#0ea5e9') +
        stat(jeSpoj ? 'Spoj' : 'Materijala', lakSlojevi.length || '—', jeSpoj ? 'materijala' : (lakSlojevi.length === 1 ? 'sloj' : 'sloja'), '#14b8a6') +
        stat(jeSpoj ? 'Težina spoja' : 'Težina', kgLak ? kgLak.toFixed(1) : '—', 'kg', COLp) + '</div>';
    const redovi = lakSlojevi.map(function (s) { return '<tr><td><span class="dot-c" style="background:' + s.c + '"></span>' + idxOf(s) + '</td><td>' + esc(s.n || '—') + '</td><td>' + esc(s.pv || '—') + '</td><td>' + esc(s.oz || '—') + '</td><td>' + esc(s.pr || '—') + '</td><td class="n">' + s.u + ' µm</td><td class="n">' + (s.gm2 ? (s.gm2 * D.kgF).toFixed(1) : '—') + '</td><td>' + (s.st ? '✓' : '—') + '</td></tr>'; }).join('');
    const redSpoj = jeSpoj ? '<tr class="tot"><td colspan="5" style="text-align:right">SPOJ UKUPNO (bez lepka)</td><td class="n">' + debLak + ' µm</td><td class="n">' + (kgLak ? kgLak.toFixed(1) : '—') + '</td><td></td></tr>' : '';
    const telo = lakSlojevi.length
        ? redovi + redSpoj
        : '<tr><td colspan="8" style="color:#94a3b8;text-align:center;padding:12px">Nijedan sloj nije označen za lakiranje.</td></tr>';
    const ulaz = !lakSlojevi.length
        ? 'Nijedan sloj nije označen za lakiranje.'
        : jeSpoj
            ? 'kaširan <b>spoj ' + lakSlojevi.length + ' materijala</b>: <b>' + spojTxt + '</b>. Lakira se <b>POSLE kaširanja</b> — lak se nanosi na gotov spoj, ne na pojedinačan materijal.'
            : 'lak se nanosi na <b>jedan materijal</b>: ' + imeSloja(lakSlojevi[0]) + (L.length > 1 ? ' — <b>PRE kaširanja</b>.' : '.');
    const upoz = (jeSpoj && !susedni)
        ? '<div class="ulaz" style="border-color:#f59e0b;background:#fffbeb;color:#92400e"><b>Pažnja:</b> materijali označeni za lak nisu susedni slojevi — proveriti templejt.</div>'
        : '';
    // Kome se predaje: spoj je već kaširan → ide dalje (rezanje / kesarka); jedan materijal → u kaširanje (ako ga ima).
    const dalje = D.jeKesa ? 'Predao na kesarku' : 'Predao u rezanje';
    const predao = jeSpoj ? dalje : (L.length > 1 ? 'Predao u kaširanje' : dalje);
    return pageWrap(D, hd(D, '✨', jeSpoj ? 'NALOG ZA LAKIRANJE SPOJA' : 'NALOG ZA LAKIRANJE', c, 'lakiranje') + '<div class="body">' + identBlock(D.kupac, D.tipLabel, D.proizvod) + statLak +
        '<div class="ulaz"><b>Ulaz:</b> ' + ulaz + '</div>' + upoz +
        '<div class="sec">' + secH(1, c, 'Parametri lakiranja', 'iz templejta') + '<div class="info">' +
        infoC('Tip laka', D.lak.tip) + infoC('Mašina', D.lak.masina) + infoC('Strana', D.lak.strana) + infoC('Nanos (g/m²)', D.lak.nanos) +
        infoC('Pokrivenost', D.lak.pokrivenost) + infoC('Sušenje', D.lak.susenje) + infoC('Širina materijala', D.sirinaMat + ' mm') + infoC('Metraža', fmtN(D.metriMat) + ' m') +
        (jeSpoj ? infoC('Lakira se', 'SPOJ: ' + lakSlojevi.map(function (s) { return (s.n || '') + ' ' + s.u + 'µm'; }).join(' + ')) + infoC('Redosled', 'posle kaširanja') : '') +
        '</div></div>' +
        '<div class="sec">' + secH(2, c, jeSpoj ? 'Spoj koji se lakira' : 'Materijal koji se lakira', jeSpoj ? (lakSlojevi.length + ' materijala · kaširano') : 'iz templejta') + '<table>' + th(['Sloj', 'Vrsta', 'Pod-vrsta', 'Oznaka', 'Proizvođač', { t: 'Debljina (µm)', n: 1 }, { t: 'Kg', n: 1 }, 'Štampan'], c) + '<tbody>' + telo + '</tbody></table></div>' +
        napHtml(D, 'lakiranje') +
        foot('Operater lakiranja', 'Kontrola kvaliteta', predao) + '</div>', 'Strana · lakiranje');
}

function pRez(D) {
    const c = COLp; const lanes = D.rez.lanes.length ? D.rez.lanes : Array.from({ length: D.rez.brojTraka || 0 }, function () { return D.rez.sirinaTrake; });
    const _rSir = (Array.isArray(D.rolne) ? D.rolne : []).map(function (r) { return num(r.sir); }).filter(function (x) { return x > 0; });
    // Kad ispred rezanja postoji formatiranje, ulazna širina je IZLAZ formatiranja (D.sirinaMat),
    // a ne matična rolna — pa ne uzimamo najširu rezervisanu rolnu kao ulaz.
    const _koris = num(D.formatCiljna) > 0 ? num(D.sirinaMat) : (_rSir.length ? Math.max.apply(null, _rSir) : num(D.sirinaMat));
    const _ulazSir = _koris > num(D.sirinaMat) ? (_koris + ' mm (rolna) ' + (sirImaOtpad(_koris, num(D.sirinaMat) || num(D.idealnaSir)) ? '· idealno ' + (num(D.idealnaSir) || D.sirinaMat) + ' mm' : '')) : (D.sirinaMat + ' mm');
    // Ivični otpad: ima li ga (rolna šira od korisne širine traka) → prikaži prekidač obe/leva/desna
    const _used = (lanes.length ? lanes : [num(D.rez.sirinaTrake)]).reduce(function (s, x) { return s + num(x); }, 0);
    const _total = Math.max(num(D.sirinaMat), _koris, _used) || 840;
    const _edge = Math.max(0, _total - _used);
    const _defMode = (D.rez.rasporedOtpada === 'leva' || D.rez.rasporedOtpada === 'desna') ? D.rez.rasporedOtpada : 'obe';
    const _tbtn = function (m, lab) {
        var on = m === _defMode;
        var hnd = "var g=this.closest('.rez-wrap');g.querySelectorAll('.rez-fig').forEach(function(e){e.style.display='none'});var t=g.querySelector('.rez-'+this.getAttribute('data-m'));if(t)t.style.display='';g.querySelectorAll('.rez-tbtn').forEach(function(b){b.classList.remove('on')});this.classList.add('on')";
        return '<button type="button" class="rez-tbtn' + (on ? ' on' : '') + '" data-m="' + m + '" onclick="' + hnd + '">' + lab + '</button>';
    };
    const _rezFig = _edge > 0.5
        ? '<div class="rez-wrap" data-nalog-id="' + esc(D.opId || '') + '">' +
        '<style>.rez-tbtn{font:700 11px Inter,Arial,sans-serif;padding:5px 11px;border:1px solid #cbd5e1;border-radius:7px;background:#fff;color:#475569;cursor:pointer;margin:0}.rez-tbtn.on{background:#7c3aed;border-color:#7c3aed;color:#fff}@media print{.no-print{display:none!important}}</style>' +
        '<div class="rez-toggle no-print" style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:8px"><span style="font-size:11px;font-weight:800;color:#64748b;margin-right:2px">Ivični otpad:</span>' +
        _tbtn('obe', 'Podeljen (' + Math.round(_edge / 2) + '+' + Math.round(_edge / 2) + ')') +
        _tbtn('leva', 'Jedna traka — levo (' + Math.round(_edge) + ')') +
        _tbtn('desna', 'Jedna traka — desno (' + Math.round(_edge) + ')') +
        '</div>' +
        '<div class="rez-fig rez-obe" style="' + (_defMode === 'obe' ? '' : 'display:none') + '">' + rezSvg(D, 'obe') + '</div>' +
        '<div class="rez-fig rez-leva" style="' + (_defMode === 'leva' ? '' : 'display:none') + '">' + rezSvg(D, 'leva') + '</div>' +
        '<div class="rez-fig rez-desna" style="' + (_defMode === 'desna' ? '' : 'display:none') + '">' + rezSvg(D, 'desna') + '</div>' +
        '</div>'
        : rezSvg(D);
    return pageWrap(D, hd(D, '✂️', (D.imaPerforaciju ? 'NALOG ZA PERFORACIJU I REZANJE' : 'NALOG ZA REZANJE'), c, 'rezanje') + '<div class="body">' + identBlock(D.kupac, D.tipLabel, D.proizvod, spojMaterijala(D.LAY)) + statRow(D, stat('Ukupno metara', fmtN(D.ukupnoMetara), 'm', '#7c3aed')) +
        '<div class="ulaz"><b>Ulaz:</b> rolna za rezanje, ulazna širina ' + _ulazSir + ' → ' + (D.rez.brojTraka || '—') + ' traka po ' + (D.rez.sirinaTrake || '—') + ' mm.</div>' +
        '<div class="sec">' + secH(1, c, 'Prikaz rezanja (po širini)', 'iz templejta') + '<div class="fig"><div class="cap">Raspored traka po širini</div>' + _rezFig + '</div></div>' +
        '<div class="sec">' + secH(2, c, 'Plan rezanja', 'iz templejta') + '<div class="info">' + infoC('Širina materijala', D.sirinaMat + ' mm') + infoC('Broj traka', D.rez.brojTraka || '—') + infoC('Širina trake', (D.rez.sirinaTrake || '—') + ' mm') + infoC('Otpad', (D.rez.otpad || 0) + ' mm') + infoC('Prečnik rolne', D.rez.precnik + ' mm' + (D.rez.autoPrecnik ? ' (auto)' : '')) + infoC('Dužina rolne', (D.rez.duzinaRolne ? fmtN(D.rez.duzinaRolne) : fmtN(D.rez.duzina)) + ' m' + (D.rez.autoDuzina ? ' (auto)' : '')) + infoC('Hilzna', D.rez.hilzna + ' mm') + infoC('Smer', D.rez.smer) + (D.rez.palete ? infoC('Palete', esc(D.rez.palete)) : '') + (D.rez.kolNaPaleti ? infoC('Količina na paleti', esc(D.rez.kolNaPaleti)) : '') + '</div></div>' +
        (D.rez.nacinPakovanja ? '<div class="ulaz" style="border-left-color:#16a34a;background:#f0fdf4;color:#166534;margin-top:12px"><b>📦 Način pakovanja:</b> ' + esc(D.rez.nacinPakovanja) + '</div>' : '') +
        // Sekcija „Trake" uklonjena na zahtev — podaci o trakama su već u „Plan rezanja"
        // i na prikazu rezanja po širini, pa je tabela bila suvišna.
        '<div class="ulaz" style="margin-top:16px">🖼 <b>Izgled na finalnoj rolni</b>' + (D.imaPerforaciju ? ' i <b>perforacija (kotirano)</b> su na posebnim stranama.' : ' je na posebnoj strani. (Bez perforacije.)') + '</div>' +
        napHtml(D, 'rezanje') +
        foot('Operater rezanja', 'Kontrola kvaliteta', 'U magacin gotovih') + '</div>', 'Strana · perforacija/rezanje');
}

// ── TABAK: podaci za nalog rezanja na tabake (iz matične rolne) ──
function tabakD(nalog) {
    const { t, tabak } = getData(nalog);
    const tb = tabak || {};
    const W = num(tb.sirina), L = num(tb.duzina);
    const WM = num(tb.sirinaMaterijala) || num(t.idealnaSirinaMaterijala) || num(nalog.sirina) || 0;
    const kom = num(tb.kolicina);
    const ban = (WM > 0 && W > 0) ? Math.max(1, Math.floor(WM / W)) : 1;
    const otpad = Math.max(0, Math.round(WM - ban * W));
    const redova = ban > 0 ? Math.ceil(kom / ban) : kom;
    const mMat = redova * (L / 1000);
    const perRolniM = (L > 0) ? ban * Math.floor(1000 / L) : 0;
    const rz = tb.rezanje || {};
    const st = tb.stampa || {};
    const dz = (st.dizajn && typeof st.dizajn === "object") ? st.dizajn : {};
    const imaStampu = !!st.stampaSe && !!(dz.url || dz.slika);
    return {
        W, L, WM, kom, ban, otpad, redova, mMat, perRolniM,
        presavijanje: !!tb.presavijanje, pakovanjeHrana: !!tb.pakovanjeHrana,
        perforacija: (tb.perforacija && typeof tb.perforacija === "object") ? tb.perforacija : null, rupe: tb.rupe,
        dizajn: dz, imaStampu,
        dorada: rz.dorada || "", nacinPakovanja: rz.nacinPakovanja || "", pakovanje: tb.pakovanje || "",
    };
}

// Šematski crtež: matična rolna → ban tabaka popreko (+ bočni otpad), rez po dužini (korak),
// dizajn (skica štampe) ubačen u tabake + perforacija. Deli istu funkciju sa templejtom (tabakSkicaSVG).
function tabakCrtez(T) {
    return tabakSkicaSVG({
        W: T.W, L: T.L, WM: T.WM, ban: T.ban, otpad: T.otpad, redova: fmtN(T.redova),
        dizajn: T.dizajn, imaStampu: T.imaStampu, perforacija: T.perforacija, maxWidth: 640,
    });
}

function pRezTabaka(D, T) {
    const c = "#0891b2";
    const badges = [];
    if (T.perforacija) badges.push('Perforacija');
    if (T.rupe) badges.push('Rupe / zumbe');
    if (T.presavijanje) badges.push('Presavijanje');
    if (T.pakovanjeHrana) badges.push('Pakovanje za hranu');
    const doradaHtml = badges.length
        ? '<div style="display:flex;gap:6px;flex-wrap:wrap;margin:6px 0">' + badges.map(function (b) { return '<span style="background:#ecfeff;border:1px solid #a5f3fc;color:#0e7490;border-radius:999px;padding:4px 11px;font-size:11.5px;font-weight:800">' + esc(b) + '</span>'; }).join('') + '</div>'
        : '<div style="font-size:11.5px;color:#94a3b8">bez dodatne dorade</div>';
    const statT = '<div class="stats">'
        + stat('Broj tabaka', fmtN(T.kom), 'kom', c)
        + stat('Dimenzija', T.W + '×' + T.L, 'mm', '#6366f1')
        + stat('Matična', fmtN(Math.round(T.mMat)), 'm', '#059669')
        + stat('Ban', T.ban, 'popreko', '#0d9488')
        + stat('Debljina', D.TOTu, 'µm', '#0ea5e9')
        + stat('Slojeva', D.LAY.length, D.LAY.length === 1 ? 'sloj' : (D.LAY.length === 2 ? 'dupleks' : (D.LAY.length === 3 ? 'tripleks' : 'sloja')), '#14b8a6')
        + '</div>';
    return pageWrap(D, hd(D, '📄', 'NALOG ZA REZANJE NA TABAKE', c, 'rezanje') + '<div class="body">' +
        identBlock(D.kupac, D.tipLabel, D.proizvod, spojMaterijala(D.LAY)) +
        statT +
        '<div class="ulaz"><b>Ulaz:</b> matična rolna širine ' + T.WM + ' mm → reže se na tabake ' + T.W + '×' + T.L + ' mm (ban ' + T.ban + ', bočni otpad ' + T.otpad + ' mm).</div>' +
        '<div class="sec">' + secH(1, c, 'Raspored tabaka iz matične rolne', 'iz templejta') + '<div class="fig"><div class="cap">Tabaci po širini (ban) + rez po dužini (korak)</div>' + tabakCrtez(T) + '</div></div>' +
        '<div class="sec">' + secH(2, c, 'Plan', '') + '<div class="info">' + infoC('Dimenzija tabaka', T.W + '×' + T.L + ' mm') + infoC('Širina matične', T.WM + ' mm') + infoC('Ban (popreko)', T.ban) + infoC('Bočni otpad', T.otpad + ' mm') + infoC('Redova (po dužini)', fmtN(T.redova)) + infoC('Metri matične', fmtN(Math.round(T.mMat)) + ' m') + (T.perRolniM ? infoC('Tabaka po 1 m', fmtN(T.perRolniM)) : '') + (T.nacinPakovanja ? infoC('Pakovanje', esc(T.nacinPakovanja)) : '') + '</div></div>' +
        '<div class="sec">' + secH(3, c, 'Dorada', '') + doradaHtml + (T.dorada ? '<div style="font-size:12px;color:#334155;margin-top:4px">' + esc(T.dorada) + '</div>' : '') + '</div>' +
        napHtml(D, 'rezanje') +
        foot('Operater rezanja', 'Kontrola kvaliteta', 'U magacin gotovih') + '</div>', 'Strana · rezanje tabaka');
}

function pPerfBig(D) {
    const P = D.perf, zona = String(P.tip) === 'mikro_zona';
    var rspLbl = ({ poravnato: 'Poravnato', smaknute_kolone: 'Smaknute kolone', cik_cak: 'Cik-cak' })[String(P.raspored || 'poravnato')] || 'Poravnato';
    var jeRupe = _perfRupe(P.tip);
    var tipLbl = ({ linija: 'Mikroperforacija (linija)', rupe: 'Pojedinačne rupe', mikro_zona: 'Mikro perforacija (zona)', laserska: 'Laserska perforacija' })[String(P.tip)] || esc(P.tip);
    var gustLbl = (function (g) { g = String(g || 'standardna').toLowerCase(); if (g === 'najgusca' || g === 'gusca') return 'Najgušća'; if (g === 'najredja' || g === 'redja') return 'Najređa'; return 'Standardna'; })(P.gustina);
    var rupaCell = (num(P.velicinaRupe) > 0) ? ('<div class="m"><b>Veličina rupe</b>Ø ' + num(P.velicinaRupe) + ' mm</div>') : '';
    var _zoneMeta = zona ? normZonePerf(P, P.Wm || 0, num(P.oV), num(P.oD)) : [];
    const sub = zona
        ? ('Mikro perforacija (zona) · ' + gustLbl.toLowerCase() + (num(P.velicinaRupe) > 0 ? ' · Ø ' + num(P.velicinaRupe) + ' mm' : '') + (_zoneMeta.length > 1 ? ' · ' + _zoneMeta.length + ' zone' : '') + ' · sve mere u mm')
        : (tipLbl + ' · ' + ((P.linije && P.linije.length) ? (P.linije.length + ' linija') : (P.N + ' kolona')) + (jeRupe ? ' · raspored: ' + rspLbl.toLowerCase() + (num(P.velicinaRupe) > 0 ? ' · Ø ' + num(P.velicinaRupe) + ' mm' : '') : '') + ' · sve mere u mm');
    const meta = zona
        ? ('<div class="m"><b>Tip</b>Mikro zona</div><div class="m"><b>Gustina</b>' + gustLbl + '</div>' + rupaCell + '<div class="m"><b>Broj zona</b>' + _zoneMeta.length + '</div>' + _zoneMeta.map(function (z, i) { return '<div class="m"><b>Z' + (i + 1) + '</b>od leve ' + Math.round(z.odLeve) + ' · šir. ' + Math.round(z.sirina) + ' mm' + ((z.odVrha || z.odDna) ? ' (↑' + Math.round(z.odVrha) + '/↓' + Math.round(z.odDna) + ')' : '') + '</div>'; }).join(''))
        : ('<div class="m"><b>Tip</b>' + tipLbl + '</div><div class="m"><b>Kolona</b>' + P.N + '</div><div class="m"><b>Od vrha</b>' + P.oV + ' mm</div><div class="m"><b>Od dna</b>' + P.oD + ' mm</div>' + (jeRupe ? '<div class="m"><b>Raspored</b>' + esc(rspLbl) + '</div>' + rupaCell : '<div class="m"><b>Od ivica</b>' + P.oL + ' mm</div>'));
    return pageWrap(D, '<div class="body" style="padding:24px 28px"><div class="cap2">Prilog · uz nalog ' + esc(D.broj) + '</div><div class="bigttl">PERFORACIJA — KOTIRANO</div><div class="bigsub">' + sub + '</div><div class="framed">' + perf(D, 720, 1000) + '</div><div class="meta-strip">' + meta + '</div></div>', 'Strana · perforacija (prilog)');
}


/* ============================ POLUCREVO ============================ */
// Presek polucreva (gledano s kraja): ravna folija presavijena po dužini → dva sloja.
// Leva ivica = PRESAVIJANJE (zatvoreno), desna = OTVOR ili VAR. Falta = uvučeno dno.
function crevoPresekSvg(P) {
    const sir = P.sir || 1, flat = P.flat || (2 * sir);
    const X0 = 90, X1 = 620, yTop = 150, yBot = 230, r = (yBot - yTop) / 2, midY = (yTop + yBot) / 2;
    const jeVar = String(P.suprotnaIvica) === "var";
    let s = "";
    // telo (dva sloja presavijene folije)
    s += '<path d="M ' + X0 + ' ' + yTop + ' L ' + X1 + ' ' + yTop + ' L ' + X1 + ' ' + yBot + ' L ' + X0 + ' ' + yBot + ' A ' + r + ' ' + r + ' 0 0 1 ' + X0 + ' ' + yTop + ' Z" fill="#dbeafe" stroke="#2446b8" stroke-width="2"/>';
    // srednja linija (dva sloja)
    s += '<line x1="' + (X0 + 2) + '" y1="' + midY + '" x2="' + (X1 - 2) + '" y2="' + midY + '" stroke="#60a5fa" stroke-width="1" stroke-dasharray="4 4"/>';
    // leva ivica — presavijanje (zaobljeno, zatvoreno)
    s += '<text x="' + (X0 - 8) + '" y="' + (midY + 4) + '" text-anchor="end" font-size="11" font-weight="900" fill="#0e7490" transform="rotate(-90 ' + (X0 - 8) + ' ' + (midY) + ')">PRESAVIJANJE</text>';
    // desna ivica — var ili otvor
    if (jeVar) {
        s += '<rect x="' + (X1 - 4) + '" y="' + yTop + '" width="8" height="' + (yBot - yTop) + '" fill="#dc2626"/>';
        for (let y = yTop + 6; y < yBot; y += 10) s += '<line x1="' + (X1 - 4) + '" y1="' + y + '" x2="' + (X1 + 4) + '" y2="' + (y - 6) + '" stroke="#fff" stroke-width="1.2"/>';
        s += '<text x="' + (X1 + 12) + '" y="' + (midY + 4) + '" font-size="12" font-weight="900" fill="#dc2626" transform="rotate(-90 ' + (X1 + 12) + ' ' + midY + ')">VAR</text>';
    } else {
        s += '<line x1="' + X1 + '" y1="' + yTop + '" x2="' + (X1 + 16) + '" y2="' + yTop + '" stroke="#059669" stroke-width="2"/>';
        s += '<line x1="' + X1 + '" y1="' + yBot + '" x2="' + (X1 + 16) + '" y2="' + yBot + '" stroke="#059669" stroke-width="2"/>';
        s += '<text x="' + (X1 + 12) + '" y="' + (midY + 4) + '" font-size="12" font-weight="900" fill="#059669" transform="rotate(-90 ' + (X1 + 12) + ' ' + midY + ')">OTVOR</text>';
    }
    // falta/dno (uvučeni gusset na preseku) — šematski V na sredini donjeg sloja
    if (P.imaFalta && P.falta > 0) {
        const fx = (X0 + X1) / 2;
        s += '<path d="M ' + (fx - 26) + ' ' + yBot + ' L ' + fx + ' ' + (yBot - 20) + ' L ' + (fx + 26) + ' ' + yBot + '" fill="none" stroke="#b45309" stroke-width="2" stroke-dasharray="5 3"/>';
        s += '<text x="' + fx + '" y="' + (yBot + 18) + '" text-anchor="middle" font-size="10.5" font-weight="800" fill="#b45309">FALTA ' + P.falta + ' mm</text>';
    }
    // kota širine polucreva
    s += dimH(X0, X1, yTop - 20, sir + ' mm (polucrevo)', null, '#2446b8');
    s += '<text x="' + ((X0 + X1) / 2) + '" y="' + (yBot + 42) + '" text-anchor="middle" font-size="10.5" font-weight="700" fill="#64748b">ravna folija pre presavijanja: ' + flat + ' mm (2× širina' + (P.imaFalta ? ' + falta' : '') + ')</text>';
    return '<svg viewBox="0 0 720 ' + (yBot + 60) + '" width="100%" style="max-width:600px;background:#fff">' + s + '</svg>';
}

function pPravljenjeCreva(D) {
    const c = "#2446b8", P = D.polucrevo || {};
    const pc = P.pravljenjeCreva || {};
    const jeVar = String(P.suprotnaIvica) === "var";
    const badges = [];
    badges.push('Presavijanje');
    if (jeVar || P.imaVar) badges.push('Uzdužni var');
    if (P.imaFalta) badges.push('Falta / dno');
    const doradaHtml = '<div style="display:flex;gap:6px;flex-wrap:wrap;margin:6px 0">' + badges.map(function (b) { return '<span style="background:#eef2ff;border:1px solid #c7d2fe;color:#2446b8;border-radius:999px;padding:4px 11px;font-size:11.5px;font-weight:800">' + esc(b) + '</span>'; }).join('') + '</div>';
    const statT = '<div class="stats">'
        + stat('Širina polucreva', P.sir || '—', 'mm', c)
        + stat('Ravna folija', P.flat || '—', 'mm', '#6366f1')
        + stat('Broj traka', D.N || '—', 'popreko', '#0d9488')
        + stat('Metri', fmtN(Math.round(D.kolicina)), 'm', '#059669')
        + stat('Debljina', D.TOTu, 'µm', '#0ea5e9')
        + stat('Zatvaranje', jeVar ? 'Var' : 'Otvor', '', jeVar ? '#dc2626' : '#059669')
        + '</div>';
    return pageWrap(D, hd(D, '➰', 'NALOG ZA PRAVLJENJE CREVA', c, 'crevo') + '<div class="body">' +
        identBlock(D.kupac, D.tipLabel, D.proizvod, spojMaterijala(D.LAY)) +
        statT +
        '<div class="ulaz"><b>Ulaz:</b> ravna folija širine ' + (P.flat || '—') + ' mm (2× širina polucreva' + (P.imaFalta ? ' + falta' : '') + (P.imaKlapna ? ' + klapna' : '') + ') → presavija se po dužini u polucrevo ' + (P.sir || '—') + ' mm.</div>' +
        '<div class="sec">' + secH(1, c, 'Raspored traka iz matične + presek creva', 'iz templejta') + '<div class="fig"><div class="cap">Ravna traka 2× širina · presavijanje (centar) · ivica ' + (jeVar ? 'var' : 'otvor') + (P.imaFalta ? ' · falta' : '') + (P.imaKlapna ? ' · klapna' : '') + '</div>' + polucrevoSkicaSVG({ sirina: P.sir, flat: P.flat, WM: D.sirinaMat, N: D.N, otpad: Math.max(0, (D.sirinaMat || 0) - (D.N || 1) * (P.flat || 0)), dizajn: D.dizajn, imaStampu: !!(D.dizajn && (D.dizajn.url || D.dizajn.slika)), perforacija: D.imaPerforaciju ? D.perf : null, imaVar: !!P.imaVar, imaFalta: !!P.imaFalta, falta: P.falta, imaKlapna: !!P.imaKlapna, klapna: P.klapna, suprotnaIvica: P.suprotnaIvica, maxWidth: 680 }) + '</div></div>' +
        '<div class="sec">' + secH(2, c, 'Plan', '') + '<div class="info">' + infoC('Širina polucreva', (P.sir || '—') + ' mm') + infoC('Ravna folija', (P.flat || '—') + ' mm') + infoC('Zatvaranje', jeVar ? 'Uzdužni var' : 'Otvor (presavijanje)') + (P.imaFalta ? infoC('Falta / dno', P.falta + ' mm') : '') + (P.imaKlapna ? infoC('Klapna (sa strane)', P.klapna + ' mm') : '') + (pc.masina ? infoC('Mašina', esc(pc.masina)) : '') + (pc.varPozicija ? infoC('Var (pozicija/param.)', esc(pc.varPozicija)) : '') + '</div></div>' +
        '<div class="sec">' + secH(3, c, 'Zatvaranje', '') + doradaHtml + (pc.napomena ? '<div style="font-size:12px;color:#334155;margin-top:4px">' + esc(pc.napomena) + '</div>' : '') + '</div>' +
        foot('Operater creva', 'Kontrola kvaliteta', 'U magacin gotovih') + '</div>', 'Strana · pravljenje creva');
}


/* ============================ KESA ============================ */
// Naziv tipa kese — iz TIPOVI (CrtezKese.jsx). Polje je `n`. Ima ih 16, ne 6.
function kesaTipLabel(tip) {
    const t = (TIPOVI || {})[tip];
    return (t && t.n) || tip || "—";
}
const OPT_BY_KEY = {};
KESA_OPCIJE.forEach(function (o) { OPT_BY_KEY[o.k] = o; });

function kesaD(nalog) {
    const { od, t, kesa } = getData(nalog);
    const k = kesa || {};
    const W = num(k.sirina), H = num(k.duzina);
    // Klapna/falta — hvataj i alternativne nazive iz templejta (klapnaMm, flap, iz t.kesa…),
    // da povuče vrednost i kad nije upisana baš pod "klapna"/"falta".
    const tk = (t && t.kesa) || {};
    const KL = num(k.klapna) || num(k.klapnaMm) || num(k.klapna_mm) || num(k.flap) || num(k.flap_mm) || num(tk.klapna) || num(tk.klapnaMm);
    const FA = num(k.falta) || num(k.faltaMm) || num(k.falta_mm) || num(k.gusset) || num(k.dno) || num(tk.falta) || num(tk.faltaMm);
    const skart = num(k.skart) || 5;
    // Orijentacija kese na materijalu — ISTO kao u templejtu (orderMetraze).
    //  IDEALNA ŠIRINA (popreko, određuje ban) = 2×(izabrana dimenzija) + klapna + falta
    //  "sirina" (podrazumevano): popreko = 2×širina+klapna+falta (ban), korak = dužina kese
    //  "duzina": popreko = 2×dužina+klapna+falta (ban), korak = širina kese
    // Čita se k.orijentacija (templejt tako čuva vrednost). Ranije se čitalo "smerMaterijala"
    // koje templejt NIKAD nije upisivao, pa je nalog ignorisao izbor orijentacije.
    const orient = k.orijentacija || (t && t.kesa && t.kesa.orijentacija) || "sirina";
    // DUPLO PLATNO (prednji + zadnji zid) se dobija iz PRESAVIJENE folije / creva:
    // dupliranje ide u ŠIRINU materijala (idealna širina / ban), a NE u dužinu trake.
    // IDEALNA ŠIRINA (popreko) = 2×(izabrana dimenzija) + klapna + falta  (klapna i falta JEDNOM)
    // KORAK (uz traku, metraža) = DRUGA dimenzija, jednom (bez ×2).
    const poprecnoMm = orient === "duzina" ? (2 * H + KL + FA) : (2 * W + KL + FA);  // idealna širina (ban)
    const uzduznoMm = orient === "duzina" ? W : H;                  // troši metražu (druga dimenzija, bez ×2)
    const korakK = uzduznoMm;
    const smer = orient;                                       // za prikaz (povratna kompatibilnost)
    // Ban: ručni ima prednost; inače auto iz širine materijala (isto kao templejt).
    const sm0 = num(k.sirinaMaterijala) || num(t.idealnaSirinaMaterijala) || 0;
    const banAuto = (sm0 > 0 && poprecnoMm > 0) ? Math.max(1, Math.floor(sm0 / poprecnoMm)) : 0;
    const ban = Math.max(1, num(k.ban) || banAuto || 1);
    const kom = num(k.kolicina) || num(nalog.kom) || num(od.kom) || 0;
    const mTrake = kom * korakK / 1000;
    const mMat = ban > 0 ? mTrake / ban : mTrake;
    const mMatPlus = mMat * (1 + skart / 100);
    const sirMat = num(k.sirinaMaterijala) || num(t.idealnaSirinaMaterijala) || (ban * poprecnoMm);
    const kgF = (mMatPlus / 1000) * (sirMat / 1000);
    const opts = (k.options && typeof k.options === "object") ? Object.keys(k.options).filter(function (x) { return k.options[x]; }) : [];
    const gr = [];
    if (ban * poprecnoMm > sirMat) gr.push(ban + " × " + poprecnoMm + " mm = " + (ban * poprecnoMm) + " mm ne staje u ulaznu širinu " + sirMat + " mm.");
    if (!korakK) gr.push("Nema koraka (dužina + klapna + falta).");
    return {
        raw: k, W: W, H: H, KL: KL, FA: FA, ban: ban, skart: skart, korakK: korakK, kom: kom,
        smer: smer, poprecnoMm: poprecnoMm, uzduznoMm: uzduznoMm,
        mTrake: Math.ceil(mTrake), mMat: Math.ceil(mMat), mMatPlus: Math.ceil(mMatPlus),
        sirMat: sirMat, kgF: kgF, otpad: Math.max(0, sirMat - ban * poprecnoMm),
        tip: k.tipKese || "ravna", takt: num(k.takt), tolerancija: k.tolerancija || "±5%",
        pakovanje: k.pakovanje || "—", grafika: k.grafika || "—", transportKg: k.transportKg || "—",
        opts: opts, greske: gr,
    };
}

function kesaStat(D, K) {
    return '<div class="stats">' + stat('Komada', fmtN(K.kom), 'kom', COLm) + stat('Ban', K.ban, K.ban > 1 ? 'trake' : 'traka', '#0ea5e9') +
        stat('Matična rolna', fmtN(K.mMatPlus), 'm (+' + K.skart + '%)', '#14b8a6') +
        stat('Slojeva', D.LAY.length, D.LAY.length === 1 ? 'mono' : (D.LAY.length === 2 ? 'dupleks' : 'tripleks'), COLp) + '</div>';
}
function kesaInfo(D, K) {
    // Kupac/Tip/Proizvod su gore u identBlock — ovde ostaje samo ostatak.
    return '<div class="info">' + infoC('Šifra', D.sifra) + infoC('Širina × visina', K.W + ' × ' + K.H + ' mm') +
        infoC('Klapna', K.KL + ' mm') + infoC('Falta', K.FA + ' mm') + infoC('Rok', D.rok) + '</div>';
}
function kesaObracun(K) {
    return (K.greske.length ? '<div class="ulaz" style="border-left-color:#dc2626;background:#fef2f2;color:#b91c1c">⚠ ' + K.greske.map(esc).join('<br>⚠ ') + '</div>' : '') +
        '<div class="ulaz"><b>Obračun (BAN = ' + K.ban + '):</b> idealna širina = ' + (K.smer === 'duzina' ? ('2×' + K.H + ' (dužina)') : ('2×' + K.W + ' (širina)')) + ' + ' + K.KL + ' (klapna) + ' + K.FA + ' (falta) = <b>' + K.poprecnoMm + ' mm</b> &nbsp;·&nbsp; korak = <b>' + K.korakK + ' mm</b> (' + (K.smer === 'duzina' ? 'širina kese' : 'dužina kese') + ') <span style="color:#64748b">(duplo platno u širini/banu, ne u dužini)</span> &nbsp;·&nbsp; ' +
        fmtN(K.kom) + ' kom × ' + (K.korakK / 1000).toFixed(3) + ' m = ' + fmtN(K.mTrake) + ' m trake &divide; ' + K.ban + ' = ' + fmtN(K.mMat) + ' m &nbsp;·&nbsp; +' + K.skart + '% škart = <b>' + fmtN(K.mMatPlus) + ' m matične rolne</b> (širina ' + K.sirMat + ' mm)</div>';
}
function kesaTotalKg(D, K) { return D.LAY.reduce(function (a, l) { return a + l.gm2 * K.kgF; }, 0).toFixed(1); }

/* 1/4 materijal */
function pKesaMat(D, K) {
    const c = COLm;
    const rolne = (Array.isArray(D.rolne) && D.rolne.length) ? D.rolne : D.LAY.map(function (l, li) { return { qr: '—', sloj: li + 1, n: l.n, oz: l.oz, u: l.u, sir: num(l.sirina) || num(K.sirMat) || 0, lot: '—', lok: '—' }; });
    return pageWrap(D, hd(D, '📦', 'NALOG ZA MATERIJAL', c, '1/4') + '<div class="body">' + identBlock(D.kupac, kesaTipLabel(K.tip), D.proizvod) + kesaStat(D, K) + kesaInfo(D, K) + kesaObracun(K) +
        '<div class="sec">' + secH(1, c, 'Struktura materijala po sloju', 'iz templejta / kalkulacije') + '<table>' +
        th(['Sloj', 'Vrsta', 'Pod-vrsta', 'Oznaka', 'Proizvođač', { t: 'Debljina (µm)', n: 1 }, { t: 'g/m²', n: 1 }, { t: 'Širina', n: 1 }, { t: 'Potrebno (m)', n: 1 }, { t: 'Kg', n: 1 }], c) + '<tbody>' +
        D.LAY.map(function (l, i) {
            return '<tr><td><span class="dot-c" style="background:' + l.c + '"></span>' + (i + 1) + '</td><td>' + esc(l.n) + '</td><td>' + esc(l.pv || '—') + '</td><td>' + esc(l.oz || '—') + '</td><td>' + esc(l.pr || '—') + '</td><td class="n">' + l.u + ' µm</td><td class="n">' + (l.gm2 ? l.gm2.toFixed(1) : '—') + '</td><td class="n">' + K.sirMat + '</td><td class="n">' + fmtN(K.mMatPlus) + '</td><td class="n">' + (l.gm2 * K.kgF).toFixed(1) + '</td></tr>';
        }).join('') +
        '<tr class="tot"><td colspan="9" style="text-align:right">UKUPNO (' + D.TOTu + ' µm)</td><td class="n">' + kesaTotalKg(D, K) + '</td></tr></tbody></table></div>' +

        '<div class="sec">' + secH(2, c, 'Rezervisane role iz magacina', 'razdvojeno po operaciji') + '<table>' +
        th(['QR rolne', 'Vrsta', 'Oznaka', { t: 'Debljina (µm)', n: 1 }, { t: 'Širina', n: 1 }, 'LOT', 'Lokacija', { t: 'Alocirano (m)', n: 1 }, { t: 'Kg', n: 1 }], c) + '<tbody>' +
        rolneGrupno(rolne, function (r, i) {
            const l = D.LAY[(r.sloj && r.sloj > 0) ? r.sloj - 1 : i] || {};
            // Debljina/širina = ISKLJUČIVO stvarna vrednost rolne (snapshot), bez dopune iz
            // strukture — tražena rolna (npr. 760/29) ≠ izabrana (820/32). Bolje „—" nego laž.
            var vU = num(r.u) || 0;
            var vSir = num(r.sir) || 0;
            // Referenca za ivični otpad = idealna širina templejta, a ako je nema → ulazna širina kese.
            var refSirK = num(D.idealnaSir) || num(K.sirMat) || 0;
            var sirCell = vSir ? ((refSirK && sirImaOtpad(vSir, refSirK)) ? '<b style="color:#b91c1c">' + vSir + ' mm</b>' : (vSir + ' mm')) : '—';
            return '<tr><td>' + esc(r.qr || '—') + '</td><td>' + esc(r.n || '') + '</td><td>' + esc(r.oz || '') + '</td><td class="n">' + (vU ? (vU + ' µm') : '—') + '</td><td class="n">' + sirCell + '</td><td>' + esc(r.lot || '—') + '</td><td>📍 ' + esc(r.lok || '—') + '</td><td class="n">' + fmtN(r.alok || K.mMatPlus) + '</td><td class="n">' + (r.kg != null ? fmtN(r.kg) : (l.gm2 ? (l.gm2 * K.kgF).toFixed(1) : '—')) + '</td></tr>';
        }, 9) + '</tbody></table></div>' +
        foot('Pripremio (magacioner)', 'Datum / vreme', 'Preuzeo (proizvodnja)') + '</div>', 'Strana 1 · materijal');
}

/* 2/4 kasiranje */
function pKesaKas(D, K) {
    const c = COLk, L = D.LAY;
    const prolazi = L.length > 1 ? L.slice(1).map(function (l, i) {
        const pre = L.slice(0, i + 1);
        const naziv = pre.map(function (x) { return x.n; }).join('/');
        const deb = pre.reduce(function (a, x) { return a + x.u; }, 0);
        const RB = ['PRVO', 'DRUGO', 'TREĆE', 'ČETVRTO'][i] || (i + 1) + '.';
        return '<div class="subsec"><div class="subh" style="color:' + c + '">' + (i + 1) + '. ' + RB + ' KAŠIRANJE <span style="float:right">SPOJ: ' + esc(pre.concat([l]).map(komp).join('  +  ')) + '</span></div>' +
            '<table>' + th(['Komponenta', 'Vrsta', 'Oznaka', 'Proizvođač', { t: 'Debljina (µm)', n: 1 }], c) + '<tbody>' +
            '<tr><td>' + (i === 0 ? 'Sloj 1' : 'Međuproizvod') + '</td><td>' + esc(i === 0 ? L[0].n : 'Laminat ' + naziv) + '</td><td>' + esc(i === 0 ? (L[0].oz || '—') : '—') + '</td><td>' + esc(i === 0 ? (L[0].pr || '—') : '—') + '</td><td class="n">' + deb + ' µm</td></tr>' +
            '<tr><td>Sloj ' + (i + 2) + '</td><td>' + esc(l.n) + '</td><td>' + esc(l.oz || '—') + '</td><td>' + esc(l.pr || '—') + '</td><td class="n">' + l.u + ' µm</td></tr>' +
            '</tbody></table></div>';
    }).join('') : '<div class="ulaz">Mono materijal — kaširanje se ne radi.</div>';
    return pageWrap(D, hd(D, '🔗', 'NALOG ZA KAŠIRANJE', c, '2/4') + '<div class="body">' + identBlock(D.kupac, kesaTipLabel(K.tip), D.proizvod) + kesaStat(D, K) + kesaInfo(D, K) +
        '<div class="ulaz"><b>Ulaz:</b> ' + L.map(function (l) { return esc(komp(l)); }).join(' + ') + ' — kašira se u ' + Math.max(0, L.length - 1) + ' prolaza. Matična rolna ' + fmtN(K.mMatPlus) + ' m × ' + K.sirMat + ' mm.</div>' +
        '<div class="sec">' + secH(1, c, 'Tok kaširanja po prolazima', Math.max(0, L.length - 1) + ' kaširanja') + prolazi + '</div>' +
        '<div class="sec">' + secH(2, c, 'Parametri kaširanja', 'iz templejta') + '<div class="info">' +
        infoC('Tip lepka', D.kas.tipLepka) + infoC('Odnos', D.kas.odnos) + infoC('Nanos', D.kas.nanos) + infoC('Broj kaširanja', Math.max(0, L.length - 1)) +
        infoC('Širina valjka', D.kas.valjak ? (fmtN(D.kas.valjak) + ' mm') : '—') +
        infoC('Redosled', L.map(komp).join('  /  ')) + infoC('Ukupna debljina', D.TOTu + ' µm') +
        infoC('Metara', fmtN(K.mMatPlus) + ' m') + infoC('Ukupno kg', kesaTotalKg(D, K) + ' kg') + '</div></div>' +
        napHtml(D, 'kasiranje') +
        foot('Operater kaširanja', 'Kontrola kvaliteta', (L.filter(function (x) { return x.lak; }).length >= 2) ? 'Predao u lakiranje (spoj)' : 'Predao na kesarku') + '</div>', 'Strana 2 · kaširanje');
}

/* 3/4 tehnicke karakteristike */
function pKesa(D, K) {
    const c = '#b91c1c';
    const k = K.raw || {};
    const opt = k.options || {}, sel = k.optSel || {}, pos = k.positions || {}, txt = k.optText || {};

    // Vrednost opcije: glavni tekst + sekundarni red (pozicije/tekst) — sve crno, isti font.
    function vrOpcije(op, selV, posV, txtV) {
        const glavno = op.tip === 'danet' ? 'DA'
            : op.tip === 'broj' ? (selV ? selV + (op.jed || '') : 'DA')
                : (selV || 'DA');
        const extra = [];
        const p = posV || {};
        if (p.pozicija) extra.push(String(p.pozicija));   // npr. „Na vrhu klapne" (duplofan, ADH, perf…)
        if (p.odstojanje) extra.push(String(p.odstojanje));
        if (p.odOtvora) extra.push(p.odOtvora + ' mm od otvora');
        if (p.odVrha) extra.push(p.odVrha + ' mm od vrha');
        if (p.odDna) extra.push(p.odDna + ' mm od dna');
        if (p.dubina) extra.push('iskoristiva dubina ' + p.dubina + ' mm');
        if (p.levo) extra.push(p.levo + ' mm levo');
        if (p.sirina && p.visina) extra.push(p.sirina + '×' + p.visina + ' mm');
        const tt = txtV || {};
        if (op.k === 'pakovati') {
            // Pakovati: dve ćelije — koliko u kutiju i koliko u bunt (sa labelama na nalogu).
            if (tt.kutija) extra.push('U kutiju ' + tt.kutija + ' kom');
            if (tt.bunt) extra.push('U bunt ' + tt.bunt + ' kom');
        } else {
            Object.keys(tt).forEach(function (kk) { if (tt[kk]) extra.push(String(tt[kk])); });
        }
        return { glavno: glavno, sub: extra.join(' · ') };
    }

    // Opcije — SAMO čekirane, u dve kolone, bez oznaka; grupisano po celinama.
    const grupe = KESA_GRUPE.map(function (g) {
        const celije = g.keys.filter(function (key) { return opt[key] && OPT_BY_KEY[key]; }).map(function (key) {
            const op = OPT_BY_KEY[key];
            const v = vrOpcije(op, sel[key], pos[key], txt[key]);
            return '<div style="display:flex;align-items:flex-start;gap:7px;border:1px solid #e2e8f0;border-radius:8px;padding:6px 9px;font-size:11px">' +
                '<span style="width:8px;height:8px;border-radius:50%;margin-top:3px;flex:0 0 auto;background:' + g.c + '"></span>' +
                '<span style="font-weight:900;white-space:nowrap">' + esc(op.l) + '</span>' +
                '<span style="font-weight:700;color:#0f172a;margin-left:auto;text-align:right">' + esc(v.glavno) +
                (v.sub ? '<span style="display:block;font-weight:700;color:#0f172a;font-size:11px">' + esc(v.sub) + '</span>' : '') +
                '</span></div>';
        });
        if (!celije.length) return '';
        return '<div style="margin-bottom:8px"><div class="subh" style="color:' + g.c + '">' + esc(g.l.toUpperCase()) + '</div>' +
            '<div style="display:grid;grid-template-columns:1fr 1fr;gap:5px 10px">' + celije.join('') + '</div></div>';
    }).filter(Boolean).join('');

    const brOpcija = Object.keys(opt).filter(function (x) { return opt[x]; }).length;
    const foodBox = opt.hrana
        ? '<div class="ulaz" style="border-left-color:#059669;background:#ecfdf5;color:#065f46;margin-top:10px"><b>⚠ ' + esc(FOOD_TEXT) + '</b></div>'
        : '';

    // Struktura materijala — tabela se prilagodi broju slojeva (mono → kvadripleks).
    const cellMat = 'border:1px solid #e2e8f0;padding:6px 8px;font-weight:700';
    const matRedovi = D.LAY.map(function (l, i) {
        return '<tr>' +
            '<td style="' + cellMat + '"><span class="dot-c" style="background:' + l.c + '"></span>' + (i + 1) + '</td>' +
            '<td style="' + cellMat + '">' + esc(l.n) + '</td>' +
            '<td style="' + cellMat + '">' + esc(l.pv || '—') + '</td>' +
            '<td style="' + cellMat + '">' + esc(l.oz || '—') + '</td>' +
            '<td style="' + cellMat + '">' + esc(l.pr || '—') + '</td>' +
            '<td style="' + cellMat + ';text-align:right">' + l.u + '</td>' +
            '<td style="' + cellMat + ';text-align:right">' + (l.gm2 ? l.gm2.toFixed(1) : '—') + '</td>' +
            '<td style="' + cellMat + ';text-align:right">' + (l.gm2 ? (l.gm2 * K.kgF).toFixed(1) : '—') + '</td>' +
            '<td style="' + cellMat + '">' + (l.st ? 'DA' : '—') + '</td></tr>';
    }).join('');
    const matTh = ['Sloj', 'Vrsta', 'Pod-vrsta', 'Oznaka', 'Proizvođač', 'Deb. (µm)', 'g/m²', 'Kg', 'Št.'];
    const thMat = 'background:#fff7ed;color:#c2410c;font-size:9px;text-transform:uppercase;letter-spacing:.3px;font-weight:900;border:1px solid #e2e8f0;padding:6px 8px';
    const totMat = 'border:1px solid #e2e8f0;padding:6px 8px;background:#fff7ed;font-weight:900';
    const matTabela = '<table style="width:100%;border-collapse:collapse;font-size:11px">' +
        '<thead><tr>' + matTh.map(function (h, i) { return '<th style="' + thMat + ';text-align:' + (i >= 5 && i <= 7 ? 'right' : 'left') + '">' + esc(h) + '</th>'; }).join('') + '</tr></thead>' +
        '<tbody>' + matRedovi +
        '<tr><td colspan="5" style="' + totMat + ';text-align:right">UKUPNO (' + D.TOTu + ' µm)</td>' +
        '<td style="' + totMat + ';text-align:right">—</td>' +
        '<td style="' + totMat + ';text-align:right">' + D.LAY.reduce(function (s, l) { return s + (l.gm2 || 0); }, 0).toFixed(1) + '</td>' +
        '<td style="' + totMat + ';text-align:right">' + kesaTotalKg(D, K) + '</td>' +
        '<td style="' + totMat + '"></td></tr></tbody></table>';

    // Operaterski blok (kao stari obrazac): podešavanje/vremena, mašina, zastoji, škart, napomena.
    const LN = '<span style="flex:1;border-bottom:1px dotted #94a3b8;min-width:24px;height:13px"></span>';
    const fld = function (parts) { return '<div style="font-size:11px;font-weight:700;color:#0f172a;padding:4px 0;display:flex;align-items:flex-end;gap:6px">' + parts + '</div>'; };
    const zln = function (parts) { return '<div style="font-size:10.5px;font-weight:700;color:#334155;padding:3px 0;display:flex;align-items:flex-end;gap:5px">' + parts + '</div>'; };
    const OP_INSTR = 'Dužnost svih radnika koji učestvuju u izradi radnog naloga jeste da linija bude oslobođena nečistoća i stranih tela, da se redovno i bez izuzetka proveravaju dimenzije, vrši proba na kidanje, kontroliše vizuelni izgled proizvoda, položaj štampe, kvalitet perforacije i poprečnog vara.';
    const opblok =
        '<div style="border:1.5px solid #334155;border-radius:8px;margin-top:14px;overflow:hidden">' +
        '<div style="display:grid;grid-template-columns:1fr 1fr">' +
        '<div style="padding:9px 12px">' +
        fld('<span>Podešav. radnog naloga: datum</span>' + LN + '<span>od</span>' + LN + '<span>do</span>' + LN) +
        fld('<span>Početak izrade:</span>' + LN + '<span>. u</span>' + LN + '<span>h</span>') +
        fld('<span>Završetak izrade:</span>' + LN + '<span>. u</span>' + LN + '<span>h</span>') +
        fld('<span>Ukupno utrošeno radnih sati:</span>' + LN) +
        fld('<span>Efektivni rad:</span>' + LN) +
        fld('<span>Podesio:</span>' + LN) +
        fld('<span><b>PROIZVEDENA KOLIČINA:</b></span>' + LN) +
        '</div>' +
        '<div style="padding:9px 12px;border-left:1.5px solid #334155">' +
        fld('<span>Dimenzija kutije / Prečnik rolne:</span>' + LN) +
        fld('<span>Broj takti / m u min:</span>' + LN) +
        fld('<span>Ban:</span>' + LN + '<span>Buntovi / m u rolni:</span>' + LN) +
        fld('<span>Vrsta adh trake na konfekciji:</span>' + LN) +
        fld('<span>Tretman na rolni:</span>' + LN) +
        '</div></div>' +
        (opt.hrana
            ? '<div style="padding:8px 12px;text-align:center;border-top:1.5px solid #334155"><div style="color:#b91c1c;font-weight:900;font-size:10px;line-height:1.35">' + esc(FOOD_TEXT) + '</div></div>'
            : '') +
        '<div style="padding:7px 12px;border-top:1.5px solid #334155;font-style:italic;color:#475569;font-size:8.5px;line-height:1.3">' + esc(OP_INSTR) + '</div>' +
        // Blok „Zastoji na mašini" + „Škart" uklonjen na zahtev (kesa nalog).
        '<div style="border-top:1.5px solid #334155"><div style="background:#f1f5f9;text-align:center;font-weight:900;font-size:11px;padding:6px">NAPOMENA OPERATERA</div><div style="height:44px"></div></div>' +
        '</div>';

    // ── IVIČNI OTPAD: ako je NAJŠIRA rezervisana rolna šira od ulazne širine kese,
    // stvarni otpad NIJE 0 (templejt) nego rolna − ulazna širina (po dužini trake).
    const _kRolSir = (Array.isArray(D.rolne) ? D.rolne : []).map(function (r) { return num(r.sir); }).filter(function (x) { return x > 0; });
    const _kKoris = _kRolSir.length ? Math.max.apply(null, _kRolSir) : 0;
    const _kUlaz = num(K.sirMat);
    // Ostatak posle celih ulaznih širina (čist višekratnik → nema otpada, npr. 880 = 2×440).
    const _kN = _kUlaz > 0 ? Math.floor((_kKoris + 0.5) / _kUlaz) : 0;
    const _kOstatak = (_kN >= 1) ? (_kKoris - _kN * _kUlaz) : 0;
    const _kImaIvicni = _kOstatak > 3;
    const _kIvicni = _kImaIvicni ? _kOstatak : num(K.otpad);
    const _kOtpadVal = _kImaIvicni ? (_kIvicni + ' mm (rolna ' + _kKoris + ' − ' + _kN + '×' + _kUlaz + ')') : (K.otpad + ' mm');
    const _kIvicniNota = _kImaIvicni
        ? '<div class="ulaz" style="border-left-color:#dc2626;background:#fef2f2;color:#b91c1c;margin-top:8px">⚠ <b>Ivični otpad ' + _kIvicni + ' mm</b> — rezervisana rolna je <b>' + _kKoris + ' mm</b>, a ulazna širina kese je <b>' + _kUlaz + ' mm</b> (' + _kKoris + ' − ' + _kN + '×' + _kUlaz + ' = <b>' + _kIvicni + ' mm</b> po celoj dužini trake). 💡 Za sledeću porudžbinu naruči rolnu širine <b>' + _kUlaz + ' mm</b> (ili višekratnik) da nema otpada.</div>'
        : '';

    return pageWrap(D, hd(D, '🛍', 'NALOG ZA KESU — TEHNIČKE KARAKTERISTIKE', c, '3/4') + '<div class="body">' + identBlock(D.kupac, kesaTipLabel(K.tip), D.proizvod) + kesaStat(D, K) + kesaInfo(D, K) +
        '<div class="sec">' + secH(1, c, 'Dimenzije kese i parametri mašine', 'iz templejta') + '<div class="info">' +
        infoC('Širina (W)', K.W + ' mm') + infoC('Visina (H)', K.H + ' mm') + infoC('Klapna', K.KL + ' mm') + infoC('Falta (dno)', K.FA + ' mm') +
        infoC('Korak na traci', K.korakK + ' mm') + infoC('Ban', K.ban + (K.ban > 1 ? ' trake' : ' traka')) + infoC('Ulazna širina', K.sirMat + ' mm') + infoC('Otpad', _kOtpadVal) + '</div>' + _kIvicniNota + '</div>' +

        '<div class="sec">' + secH(2, COLm, 'Struktura materijala proizvoda', 'iz templejta') + matTabela + '</div>' +

        '<div class="sec">' + secH(3, c, 'Opcije i dorada', brOpcija + ' čekirano') +
        (grupe || '<div class="ulaz">Bez dodatnih opcija.</div>') + foodBox + '</div>' +

        opblok +
        '<div class="ulaz" style="margin-top:12px">📐 <b>Tehnički crtež kese (kotirano)</b> je na posebnoj strani — vidi sledeću stranu.</div>' +
        napHtml(D, 'kesa') +
        foot('Operater kesarke', 'Kontrola kvaliteta', 'U magacin gotovih') + '</div>', 'Strana 3 · kesa');
}
/* ========================== KRAJ KESA ========================== */


/* =========================== ŠPULNA =========================== */
const SPULNA_SKICA = spulnaTechnicalDrawing;
/*  Obračun po Excel nalogu (Radni_nalog 0150/2026):
 *    ukupno m   = broj špulni × metara po špulni      156 × 20.000 = 3.120.000 m
 *    m²         = ukupno m × W/1000                   × 0,020      =    62.400 m²
 *    kg         = m² × Σ g/m²                          × 60 g/m²   =     3.744 kg
 *    broj traka = širina materijala ÷ W               480 ÷ 20     =        24
 *    matična    = ukupno m ÷ broj traka               ÷ 24         =   130.000 m
 *  (kilaža je ista računata preko m² ili preko matične rolne — provereno)
 */
function spulnaD(nalog) {
    const { od, t, spulna } = getData(nalog);
    const p = spulna || {};
    const W = num(p.W) || 20;                                   // širina trake / špulne
    const sirMat = num(p.sirinaMaterijala) || num(t.idealnaSirinaMaterijala) || 480;
    const maxM = num(p.maxMetara) || 20000;                     // max metara na jednoj špulni
    const gm2 = (buildLayers(nalog) || []).reduce(function (a, l) { return a + (l.gm2 || 0); }, 0);
    const skart = num(p.skart) || 0;
    const jed = p.jedinicaUnosa || "m2";                        // m2 | kom | kg | m
    const v = num(p.kolicina) || num(nalog.kom) || num(od.kom) || 0;

    let m2 = 0;
    if (jed === "kom") m2 = v * maxM * (W / 1000);
    else if (jed === "kg") m2 = gm2 > 0 ? (v * 1000) / gm2 : 0;
    else if (jed === "m") m2 = v * (W / 1000);
    else m2 = v;                                                 // m²

    const m2Rad = m2 * (1 + skart / 100);
    const ukupnoM = W > 0 ? m2Rad / (W / 1000) : 0;              // metri gotove trake
    const spulni = maxM > 0 ? Math.ceil(ukupnoM / maxM) : 0;
    const N = W > 0 ? Math.max(1, Math.floor(sirMat / W)) : 1;   // traka po širini
    const metriMat = N > 0 ? ukupnoM / N : ukupnoM;              // matična rolna
    const kg = m2Rad * gm2 / 1000;
    const kgF = m2Rad / 1000;                                    // množilac za kg po sloju

    const poPaleti = num(p.rolniPoPaleti) || 18;
    const palete = poPaleti > 0 ? spulni / poPaleti : 0;

    const gr = [];
    if (!W) gr.push("Nema širine trake (W).");
    if (!gm2) gr.push("Slojevi nemaju g/m² — kilaža se ne može izračunati.");
    if (N * W > sirMat) gr.push(N + " × " + W + " mm ne staje u " + sirMat + " mm.");

    return {
        raw: p, W: W, sirMat: sirMat, maxM: maxM, gm2: gm2, skart: skart, jed: jed, unos: v,
        Da: num(p.Da) || num(p.da) || 158, Di: num(p.Di) || num(p.di) || 152,
        C: num(p.C) || 0, G: num(p.G) || 0, Tw: num(p.T) || 280, D: num(p.D) || 385,
        sirHilzne: num(p.sirinaHilzne) || num(p.T) || 300,
        smer: p.smer || "Gap winding",
        smerNamotavanja: p.smerNamotavanja || "—",
        tezinaBruto: p.tezinaBruto || "",
        sideA: p.sideA || "Silikon", sideB: p.sideB || "Papir",
        materijal: p.materijal || "—",
        kutija: (function () { const b = kutijaPoKljucu(p.kutija); return b ? KUTIJA_LBL(b) : (p.kutija || "—"); })(), poPaleti: poPaleti,
        napomena: p.napomena || "",
        m2: Math.round(m2), m2Rad: Math.round(m2Rad),
        ukupnoM: Math.round(ukupnoM), spulni: spulni, hilzne: spulni, kutije: spulni,
        palete: palete, N: N, metriMat: Math.round(metriMat),
        otpad: Math.max(0, sirMat - N * W),
        kg: kg, kgF: kgF, greske: gr,
    };
}

function spStat(D, S) {
    return '<div class="stats">' +
        stat('Špulni', fmtN(S.spulni), 'kom', COLm) +
        stat('Po špulni', fmtN(S.maxM), 'm', '#0ea5e9') +
        stat('Matična rolna', fmtN(S.metriMat), 'm', '#14b8a6') +
        stat('Traka', S.N, '×' + S.W + 'mm', COLp) + '</div>';
}
function spInfo(D, S) {
    // Kupac/Proizvod su gore u identBlock — ovde ostaje ostatak.
    return '<div class="info">' + infoC('Šifra', D.sifra) +
        infoC('Materijal', S.materijal) + infoC('Širina materijala', S.sirMat + ' mm') +
        infoC('Side A / Side B', S.sideA + ' / ' + S.sideB) + infoC('Ukupno m²', fmtN(S.m2Rad) + ' m²') +
        ((D.kas && D.kas.valjak) ? infoC('Širina valjka', fmtN(D.kas.valjak) + ' mm') : '') +
        infoC('Rok', D.rok) + '</div>';
}
function spObracun(S) {
    return (S.greske.length ? '<div class="ulaz" style="border-left-color:#dc2626;background:#fef2f2;color:#b91c1c">⚠ ' + S.greske.map(esc).join('<br>⚠ ') + '</div>' : '') +
        '<div class="ulaz"><b>Obračun:</b> ' + fmtN(S.spulni) + ' špulni × ' + fmtN(S.maxM) + ' m = <b>' + fmtN(S.ukupnoM) + ' m</b> trake ' +
        '&nbsp;·&nbsp; × ' + (S.W / 1000).toFixed(3) + ' m (W) = <b>' + fmtN(S.m2Rad) + ' m²</b> ' +
        '&nbsp;·&nbsp; × ' + fmtN(S.gm2) + ' g/m² = <b>' + fmtN(S.kg) + ' kg</b><br>' +
        'Rezanje: ' + S.sirMat + ' mm ÷ ' + S.W + ' mm = <b>' + S.N + ' traka</b> → matična rolna <b>' + fmtN(S.metriMat) + ' m</b> (otpad ' + S.otpad + ' mm)</div>';
}

/* 1/3 — materijal */
function pSpMat(D, S) {
    const c = COLm;
    const rolne = (Array.isArray(D.rolne) && D.rolne.length) ? D.rolne : D.LAY.map(function (l, li) { return { qr: '—', sloj: li + 1, n: l.n, oz: l.oz, u: l.u, sir: num(l.sirina) || num(S.sirMat) || 0, lot: '—', lok: '—' }; });
    return pageWrap(D, hd(D, '📦', 'NALOG ZA MATERIJAL', c, '1/2') + '<div class="body">' + identBlock(D.kupac, (D.tipLabel || 'Špulna'), D.proizvod) + spStat(D, S) + spInfo(D, S) + spObracun(S) +
        '<div class="sec">' + secH(1, c, 'Struktura materijala po sloju', 'iz templejta / kalkulacije') + '<table>' +
        th(['Sloj', 'Vrsta', 'Oznaka', 'Proizvođač', { t: 'Debljina (µm)', n: 1 }, { t: 'g/m²', n: 1 }, { t: 'Širina', n: 1 }, { t: 'Potrebno (m)', n: 1 }, { t: 'Kg', n: 1 }], c) + '<tbody>' +
        D.LAY.map(function (l, i) {
            return '<tr><td><span class="dot-c" style="background:' + l.c + '"></span>' + (i + 1) + '</td><td>' + esc(l.n) + '</td><td>' + esc(l.oz || '—') + '</td><td>' + esc(l.pr || '—') + '</td><td class="n">' + l.u + ' µm</td><td class="n">' + (l.gm2 ? l.gm2.toFixed(1) : '—') + '</td><td class="n">' + S.sirMat + '</td><td class="n">' + fmtN(S.metriMat) + '</td><td class="n">' + fmtN(l.gm2 * S.kgF) + '</td></tr>';
        }).join('') +
        '<tr class="tot"><td colspan="8" style="text-align:right">UKUPNO (' + fmtN(S.m2Rad) + ' m²)</td><td class="n">' + fmtN(S.kg) + '</td></tr></tbody></table></div>' +

        '<div class="sec">' + secH(2, c, 'Rezervisane role iz magacina', 'razdvojeno po operaciji') + '<table>' +
        th(['QR rolne', 'Vrsta', 'Oznaka', { t: 'Debljina (µm)', n: 1 }, { t: 'Širina', n: 1 }, 'LOT', 'Lokacija', { t: 'Alocirano (m)', n: 1 }, { t: 'Kg', n: 1 }], c) + '<tbody>' +
        rolneGrupno(rolne, function (r, i) {
            const l = D.LAY[(r.sloj && r.sloj > 0) ? r.sloj - 1 : i] || {};
            // Debljina/širina = ISKLJUČIVO stvarna vrednost rolne (snapshot), bez dopune iz
            // strukture — tražena rolna (npr. 760/29) ≠ izabrana (820/32). Bolje „—" nego laž.
            var vU = num(r.u) || 0;
            // Širina rolne: ako je šira od matične/idealne → crveno (ima ivični otpad)
            var vSir = num(r.sir) || 0;
            var refSir = num(D.idealnaSir) || num(S.sirMat) || 0;
            var sirCell = vSir ? ((refSir && sirImaOtpad(vSir, refSir)) ? '<b style="color:#b91c1c">' + vSir + ' mm</b>' : (vSir + ' mm')) : '—';
            return '<tr><td>' + esc(r.qr || '—') + '</td><td>' + esc(r.n || '') + '</td><td>' + esc(r.oz || '') + '</td><td class="n">' + (vU ? (vU + ' µm') : '—') + '</td><td class="n">' + sirCell + '</td><td>' + esc(r.lot || '—') + '</td><td>📍 ' + esc(r.lok || '—') + '</td><td class="n">' + fmtN(r.alok || S.metriMat) + '</td><td class="n">' + (r.kg != null ? fmtN(r.kg) : (l.gm2 ? fmtN(l.gm2 * S.kgF) : '—')) + '</td></tr>';
        }, 9) + '</tbody></table></div>' +
        foot('Pripremio (magacioner)', 'Datum / vreme', 'Preuzeo (proizvodnja)') + '</div>', 'Strana 1 · materijal');
}

/* 2/2 — tehničke karakteristike + skica iz templejta */
const SP_LEGENDA = [
    ["W", "Širina trake (mm)"],
    ["T", "Širina hilzne / jezgra (mm)"],
    ["D", "Maksimalni prečnik špulne (mm)"],
    ["Da", "Spoljašnji prečnik hilzne (mm)"],
    ["Di", "Unutrašnji prečnik hilzne (mm)"],
    ["G", "Gap — razmak između kraja namotaja i ivice špulne (mm)"],
    ["C", "Zazor — bočni zazor između materijala i ivice (mm)"],
    ["Gap winding", "Namotavanje sa razmakom (gap)"],
    ["Overlapped winding", "Namotavanje sa preklapanjem"],
];

function pSpulna(D, S) {
    const c = '#7c3aed';
    return pageWrap(D, hd(D, '🧵', 'NALOG ZA ŠPULNU — TEHNIČKE KARAKTERISTIKE', c, '2/2') + '<div class="body compact">' + identBlock(D.kupac, (D.tipLabel || 'Špulna'), D.proizvod) + spStat(D, S) + spInfo(D, S) +

        '<div class="sec">' + secH(1, c, 'Dimenzije špulne', 'iz templejta') + '<div class="info">' +
        infoC('W — širina trake', S.W + ' mm') + infoC('da — spoljni Ø hilzne', S.Da + ' mm') + infoC('di — unutrašnji Ø hilzne', S.Di + ' mm') + infoC('C — zazor', S.C + ' mm') +
        infoC('G — gap', S.G + ' mm') + infoC('T — širina hilzne', S.Tw + ' mm') + infoC('D — max Ø špulne', S.D + ' mm') + infoC('Max metara / špulni', fmtN(S.maxM) + ' m') + '</div></div>' +

        '<div class="sec">' + secH(2, c, 'Tehnički prikaz (skica)', 'iz templejta') +
        '<div style="display:grid;grid-template-columns:minmax(0,1.5fr) minmax(300px,1fr);gap:12px;align-items:center">' +
        '<div class="framed" style="padding:6px;display:flex;align-items:center;justify-content:center"><img src="' + SPULNA_SKICA + '" alt="Tehnički crtež špulne" style="max-width:100%;max-height:148px;width:auto;height:auto;display:block"/></div>' +
        '<div style="border:1px solid #e2e8f0;border-radius:10px;padding:8px 10px">' +
        '<div style="font-size:10px;font-weight:950;color:#334155;margin-bottom:5px;letter-spacing:.3px">LEGENDA</div>' +
        '<div class="sp-leg">' + SP_LEGENDA.map(function (r) {
            return '<div class="r"><span class="k">' + esc(r[0]) + '</span><span class="d">' + esc(r[1]) + '</span></div>';
        }).join('') + '</div></div></div></div>' +

        '<div class="sec">' + secH(3, c, 'Količine', '') + '<table>' +
        th(['Stavka', { t: 'Poručeno', n: 1 }, { t: 'Za rad', n: 1 }, 'Jed.'], c) + '<tbody>' +
        '<tr><td><b>m²</b></td><td class="n">' + fmtN(S.m2) + '</td><td class="n">' + fmtN(S.m2Rad) + '</td><td>m²</td></tr>' +
        '<tr><td><b>Metara trake</b></td><td class="n">' + fmtN(S.ukupnoM) + '</td><td class="n">' + fmtN(S.ukupnoM) + '</td><td>m</td></tr>' +
        '<tr><td><b>Špulni</b></td><td class="n">' + fmtN(S.spulni) + '</td><td class="n">' + fmtN(S.spulni) + '</td><td>kom</td></tr>' +
        '<tr><td><b>Hilzni</b></td><td class="n">' + fmtN(S.hilzne) + '</td><td class="n">' + fmtN(S.hilzne) + '</td><td>kom</td></tr>' +
        '<tr><td><b>Kutija</b></td><td class="n">' + fmtN(S.kutije) + '</td><td class="n">' + fmtN(S.kutije) + '</td><td>kom</td></tr>' +
        '<tr class="tot"><td><b>Kilaža materijala</b></td><td class="n">' + fmtN(S.kg) + '</td><td class="n">' + fmtN(S.kg) + '</td><td>kg</td></tr>' +
        '</tbody></table></div>' +

        '<div class="sec">' + secH(4, c, 'Pakovanje proizvoda', '') + '<div class="info">' +
        infoC('Pakovanje u kutije', S.kutija) + infoC('Rolni po paleti', S.poPaleti) + infoC('Broj paleta', S.palete.toFixed(1)) +
        infoC('Tip namotavanja', S.smer) + infoC('Smer namotavanja', S.smerNamotavanja) + infoC('Težina bruto', S.tezinaBruto ? S.tezinaBruto + ' kg' : '—') +
        infoC('Side A', S.sideA) + infoC('Side B', S.sideB) + '</div></div>' +

        napHtml(D, 'spulna') +
        foot('Operater namotavanja', 'Kontrola kvaliteta', 'U magacin gotovih') + '</div>', 'Strana 2 · špulna');
}

/* ========================= KRAJ ŠPULNA ========================= */

/* Rolne za nalog.
 * potvrdiNalogMaterijal() ih upisuje kao `parametri.izabrane_rolne` (izborData),
 * a ranije se ovde tražilo samo `rezervisane_rolne` — pa se nikad nisu prikazivale.
 * Sada se čitaju iz svih mesta gde mogu da stoje.
 */
function citajRolne(nalog) {
    const par = safeJson(nalog.parametri, {}) || {};
    const res = safeJson(nalog.res, {}) || {};
    const od = safeJson(nalog.order_data, {}) || {};
    // VAŽNO: BOGATI snapshot izbora (parametri.izabrane_rolne) ima PRVENSTVO.
    // On nosi snap_vrsta/snap_oznaka/snap_debljina + alocirano_m. Tek ako njega nema,
    // padamo na `rezervisane_rolne` (koje npr. PregledNalogaPRO puni iz magacina i može
    // biti osiromašeno — bez vrste/oznake/debljine), pa na ostale izvore.
    const src =
        (Array.isArray(par.izabrane_rolne) && par.izabrane_rolne) ||
        (Array.isArray(res.izabrane_rolne) && res.izabrane_rolne) ||
        (Array.isArray(od.izabrane_rolne) && od.izabrane_rolne) ||
        (Array.isArray(nalog.izabrane_rolne) && nalog.izabrane_rolne) ||
        (Array.isArray(nalog.rezervisane_rolne) && nalog.rezervisane_rolne) ||
        (Array.isArray(nalog.rezervisaneRolne) && nalog.rezervisaneRolne) ||
        (Array.isArray(nalog.rolne) && nalog.rolne) ||
        [];

    // ŠIRINA ROLNE iz BILO KOG izvora (snapshot izbora ili magacinske rolne) — da prikaz ne
    // zavisi od toga ko stigne prvi. Ranije: snapshot bez širine → crtao samo traku dok se
    // stranica ne osveži (magacinski podaci stignu async). Sada spajamo širine po ključu rolne.
    const _sirMap = {};
    const _kljuc = function (r) { return String(r.br_rolne || r.qr || r.qr_kod || r.rolna_id || r.id || ""); };
    [par.izabrane_rolne, res.izabrane_rolne, od.izabrane_rolne, nalog.izabrane_rolne,
     nalog.rezervisane_rolne, nalog.rezervisaneRolne, nalog.rolne, nalog._magacin_rolne]
        .filter(Array.isArray)
        .forEach(function (arr) {
            arr.forEach(function (r) {
                if (!r) return;
                const k = _kljuc(r);
                const w = num(r.snap_sirina || r.sirina || r.sirina_mm || r.sir || r.width);
                if (k && w > 0 && !_sirMap[k]) _sirMap[k] = w;
            });
        });

    return src
        .filter(function (r) { return r && (r.br_rolne || r.qr || r.qr_kod || r.rolna_id || r.id); })
        .slice(0, 2000)   // bez praktičnog ograničenja — prikaži SVE rezervisane rolne (ranije bilo 12)
        .map(function (r) {
            // alok  = koliko se metara SKIDA sa ove rolne za ovaj nalog
            // rolnaM = koliko metara ta rolna UKUPNO ima (fizička dužina / preostalo)
            const alok = num(r.alocirano_m || r.alocirano || r.skida_m || r.dodeljeno_m);
            const rolnaM = num(r.metraza_ost || r.metraza || r.slobodno_m || r.duzina || r.duzina_m || r.raspolozivo_m);
            const kgpm = num(r.kg_po_m);
            const mRef = alok || rolnaM;   // metri na kojima računamo kg po rolni
            return {
                qr: r.br_rolne || r.qr || r.qr_kod || r.rolna_id || r.id,
                n: r.snap_vrsta || r.vrsta || r.materijal || r.tip || "",
                pv: r.snap_pod_vrsta || r.pod_vrsta || r.podvrsta || r.podVrsta || "",
                oz: r.snap_oznaka || r.oznaka || r.oznaka_materijala || r.komercijalnaOznaka || "",
                pr: r.snap_dobavljac || r.dobavljac || r.proizvodjac || "",
                u: r.snap_debljina || r.debljina || r.deb || "",
                lot: r.lot || r.LOT || "—",
                lok: r.lokacija || r.palet || r.location || "—",
                sir: num(r.snap_sirina || r.sirina || r.sirina_mm || r.sir || r.width) || _sirMap[_kljuc(r)] || 0,  // širina rolne (mm) — iz reda ili iz bilo kog izvora po ključu
                alok: alok,
                rolnaM: rolnaM,
                kg: kgpm > 0 && mRef > 0 ? +(kgpm * mRef).toFixed(1) : null,
                sloj: num(r.sloj) || 0,
            };
        });
}

/* ---------- FORMATIRANJE ---------- */
// Podaci dolaze iz operativnog naloga: parametri.formatiranje = niz planova po sloju
// (ulazna/ciljna širina, broj traka, ostatak, kuda ide ostatak, koliko se skida, izlaz).
function pFormat(D, nalog) {
    const c = '#7c3aed';
    const par = safeJson(nalog.parametri, {}) || {};
    const parOp = safeJson(nalog.parametri_operacije, {}) || {};
    let plan = Array.isArray(par.formatiranje) ? par.formatiranje
        : Array.isArray(parOp.formatiranje) ? parOp.formatiranje
            : (Array.isArray(nalog.formatiranje) ? nalog.formatiranje : []);
    const p0 = plan[0] || {};
    const w = Number(p0.ulazna_sirina) || 0, id = Number(p0.ciljna_sirina) || 0;
    const tr = Math.max(1, Number(p0.broj_traka) || 1), ost = Number(p0.ostatak_mm) || 0;

    // Rezime pretvaranja: koliko se UKUPNO skida sa matične rolne i koliko se dobija ciljanog formata.
    let totSkida = 0, totIzlaz = 0;
    plan.forEach(function (f) { totSkida += num(f.skida_m); totIzlaz += num(f.izlaz_m); });

    const statBlok = '<div class="stats">' +
        stat('Ulazna širina', p0.ulazna_sirina || '—', 'mm', '#2563eb') +
        stat('Ciljna širina', p0.ciljna_sirina || '—', 'mm', '#16a34a') +
        stat('Broj traka', tr, tr >= 2 ? 'trake' : 'suženje', c) +
        stat('Bočni ostatak', ost || '0', 'mm', ost ? '#dc2626' : '#16a34a') + '</div>';

    // vizuelni prikaz reza + izbor rasporeda ivičnog otpada (po pola / levo / desno) — kao kod rezanja.
    const _fmode = (p0.rasporedOtpada === 'leva' || p0.rasporedOtpada === 'desna') ? p0.rasporedOtpada : 'obe';
    const _laneHtml = function () {
        var s = '';
        for (var k = 0; k < tr; k++) s += '<div style="flex:' + (id || 1) + ';background:#ede9fe;border-right:1.5px solid #7c3aed;display:flex;align-items:center;justify-content:center;flex-direction:column;font-weight:900;color:#6d28d9;font-size:12px">' + (k + 1) + '<span style="font-size:9px;color:#334155">' + (id || '—') + ' mm</span></div>';
        return s;
    };
    const _otpadDiv = function (wmm) { return wmm > 0 ? '<div style="flex:' + wmm + ';background:#fee2e2;color:#b91c1c;display:flex;align-items:center;justify-content:center;font-weight:900;font-size:10px">otpad ' + Math.round(wmm) + ' mm</div>' : ''; };
    const _figFor = function (mode) {
        var oL = mode === 'leva' ? ost : (mode === 'desna' ? 0 : ost / 2);
        var oD = mode === 'desna' ? ost : (mode === 'leva' ? 0 : ost / 2);
        return '<div style="display:flex;height:54px;border:1.5px solid #5b21b6;border-radius:6px;overflow:hidden">' + _otpadDiv(oL) + _laneHtml() + _otpadDiv(oD) + '</div>';
    };
    const _ftbtn = function (m, lab) {
        var on = m === _fmode;
        var hnd = "var g=this.closest('.fmt-wrap');g.querySelectorAll('.fmt-fig').forEach(function(e){e.style.display='none'});var t=g.querySelector('.fmt-'+this.getAttribute('data-m'));if(t)t.style.display='';g.querySelectorAll('.fmt-tbtn').forEach(function(b){b.classList.remove('on')});this.classList.add('on')";
        return '<button type="button" class="fmt-tbtn' + (on ? ' on' : '') + '" data-m="' + m + '" onclick="' + hnd + '">' + lab + '</button>';
    };
    const _ulazCap = '<div style="text-align:center;font-size:10px;color:#6d28d9;font-weight:800;margin-top:6px">ulazna širina ' + (w || '—') + ' mm</div>';
    const bar = !plan.length
        ? '<div style="color:#94a3b8;font-weight:800;text-align:center;padding:14px">Nalog nema upisan plan formatiranja.</div>'
        : (ost > 0
            ? '<div class="fmt-wrap" data-nalog-id="' + esc(nalog.id || '') + '">' +
              '<style>.fmt-tbtn{font:700 11px Inter,Arial,sans-serif;padding:5px 11px;border:1px solid #cbd5e1;border-radius:7px;background:#fff;color:#475569;cursor:pointer;margin:0}.fmt-tbtn.on{background:#7c3aed;border-color:#7c3aed;color:#fff}@media print{.no-print{display:none!important}}</style>' +
              '<div class="no-print" style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:8px"><span style="font-size:11px;font-weight:800;color:#64748b;margin-right:2px">Ivični otpad:</span>' +
              _ftbtn('obe', 'Podeljen (' + Math.round(ost / 2) + '+' + Math.round(ost / 2) + ')') +
              _ftbtn('leva', 'Jedna traka — levo (' + Math.round(ost) + ')') +
              _ftbtn('desna', 'Jedna traka — desno (' + Math.round(ost) + ')') +
              '</div>' +
              '<div class="fmt-fig fmt-obe" style="' + (_fmode === 'obe' ? '' : 'display:none') + '">' + _figFor('obe') + '</div>' +
              '<div class="fmt-fig fmt-leva" style="' + (_fmode === 'leva' ? '' : 'display:none') + '">' + _figFor('leva') + '</div>' +
              '<div class="fmt-fig fmt-desna" style="' + (_fmode === 'desna' ? '' : 'display:none') + '">' + _figFor('desna') + '</div>' +
              _ulazCap + '</div>'
            : '<div style="display:flex;height:54px;border:1.5px solid #5b21b6;border-radius:6px;overflow:hidden">' + _laneHtml() + '</div>' + _ulazCap);

    const redovi = plan.map(function (f, i) {
        return '<tr><td>' + (f.sloj || (i + 1)) + '</td>' +
            '<td>' + esc([f.materijal, f.oznaka, f.debljina ? f.debljina + 'µ' : ''].filter(Boolean).join(' ')) + '</td>' +
            '<td class="n">' + (f.ulazna_sirina || '—') + ' mm</td>' +
            '<td class="n">' + (f.ciljna_sirina || '—') + ' mm</td>' +
            '<td class="n">' + (Math.max(1, Number(f.broj_traka) || 1)) + '</td>' +
            '<td class="n">' + (f.ostatak_mm != null ? f.ostatak_mm + ' mm' : '—') + '</td>' +
            '<td>' + (Number(f.ostatak_mm) > 0 ? (f.ostatak_na_stanje ? '↩ na stanje (nova rolna)' : '🗑 otpad') : '—') + '</td>' +
            '<td class="n">' + fmtN(f.skida_m) + ' m</td>' +
            '<td class="n">' + fmtN(f.izlaz_m) + ' m</td></tr>';
    }).join('');
    const ukupnoRed = plan.length > 0
        ? '<tr style="background:#faf5ff"><td colspan="7" class="n" style="font-weight:950;color:#6d28d9">UKUPNO</td>' +
        '<td class="n" style="font-weight:950;color:#1d4ed8">' + fmtN(totSkida) + ' m</td>' +
        '<td class="n" style="font-weight:950;color:#15803d">' + fmtN(totIzlaz) + ' m</td></tr>'
        : '';
    const tabela = plan.length ? '<table>' + th(['Sloj', 'Materijal', { t: 'Ulazna', n: 1 }, { t: 'Ciljna', n: 1 }, { t: 'Traka', n: 1 }, { t: 'Ostatak', n: 1 }, 'Ostatak →', { t: 'Matična (m)', n: 1 }, { t: 'Format (m)', n: 1 }], c) + '<tbody>' + redovi + ukupnoRed + '</tbody></table>' : '';

    // NOVO: istaknut rezime "matična rolna → ciljani format"
    const pretvBlok = plan.length ? '<div class="sec">' + secH(2, c, 'Pretvaranje matične rolne', '') +
        '<div style="display:flex;border:1.5px solid ' + c + ';border-radius:12px;overflow:hidden;background:#faf5ff">' +
        '<div style="flex:1;padding:12px 14px;text-align:center">' +
        '<div style="font-size:10px;text-transform:uppercase;font-weight:900;color:#64748b;letter-spacing:.3px">Matična rolna — skida se</div>' +
        '<div style="font-size:24px;font-weight:950;color:#1d4ed8;margin-top:3px">' + fmtN(totSkida) + ' <span style="font-size:13px">m</span></div>' +
        '<div style="font-size:11px;color:#94a3b8;font-weight:800;margin-top:2px">ulazna ' + (w || '—') + ' mm</div>' +
        '</div>' +
        '<div style="flex:0 0 50px;display:flex;align-items:center;justify-content:center;background:#ede9fe;color:#6d28d9;font-size:24px;font-weight:950">→</div>' +
        '<div style="flex:1;padding:12px 14px;text-align:center">' +
        '<div style="font-size:10px;text-transform:uppercase;font-weight:900;color:#64748b;letter-spacing:.3px">Ciljani format — dobija se</div>' +
        '<div style="font-size:24px;font-weight:950;color:#16a34a;margin-top:3px">' + fmtN(totIzlaz) + ' <span style="font-size:13px">m</span></div>' +
        '<div style="font-size:11px;color:#94a3b8;font-weight:800;margin-top:2px">' + tr + ' × ' + (id || '—') + ' mm trake</div>' +
        '</div>' +
        '</div></div>' : '';

    return pageWrap(D, hd(D, '🎞️', 'NALOG ZA FORMATIRANJE', c, 'formatiranje') + '<div class="body">' +
        identBlock(D.kupac, (D.tipLabel || 'Formatiranje'), D.proizvod) +
        statBlok +
        '<div class="info">' + infoC('Šifra', D.sifra) +
        infoC('Materijal', [p0.materijal, p0.oznaka, p0.debljina ? p0.debljina + 'µ' : ''].filter(Boolean).join(' ') || '—') + infoC('Rok', D.rok) + '</div>' +
        '<div class="sec">' + secH(1, c, 'Plan reza (formatiranje)', 'iz naloga') + '<div style="border:1px solid var(--line);border-radius:10px;padding:12px;background:#faf5ff">' + bar + '</div></div>' +
        pretvBlok +
        (plan.length ? '<div class="sec">' + secH(3, c, 'Plan po sloju', '') + tabela + '</div>' : '') +
        (ost > 0 ? '<div class="ulaz">Bočni ostatak <b>' + ost + ' mm</b>: ' + (p0.ostatak_na_stanje ? 'vraća se na stanje kao nova rolna (širina ' + ost + ' mm) — za drugi nalog.' : 'ide na otpad (škart).') + '</div>' : '') +
        napHtml(D, 'formatiranje') +
        foot('Operater formatirke', 'Kontrola kvaliteta', 'Predao dalje') + '</div>', 'Strana · formatiranje');
}

/* ---------- FORMATI (folija: matična → rezanje na formate + perforacija) ---------- */
// Mapira perforaciju iz editora (tip/odVrha/odDna/linije/pozLeve…) u oblik koji perf() crta.
function perfFromConfig(pf, width) {
    pf = pf || {};
    var perfSir = num(pf.sirina) || num(width) || 840;
    var sirovLinije = Array.isArray(pf.linije) ? pf.linije : (function () {
        var pL = String(pf.pozLeve || "").split(/[,;\s]+/).map(function (x) { return parseFloat(x); }).filter(function (x) { return !isNaN(x); });
        var pR = String(pf.pozDesne || "").split(/[,;\s]+/).map(function (x) { return parseFloat(x); }).filter(function (x) { return !isNaN(x); });
        return pL.map(function (p) { return { poz: p, strana: "leva", razmak: "" }; }).concat(pR.map(function (p) { return { poz: p, strana: "desna", razmak: "" }; }));
    })();
    var linije = (sirovLinije || []).filter(function (l) { return l && String(l.poz) !== "" && !isNaN(parseFloat(l.poz)); }).map(function (l) {
        var poz = parseFloat(l.poz);
        return { mm: l.strana === "desna" ? (perfSir - poz) : poz, poz: poz, strana: l.strana, razmak: (l.razmak === "" || l.razmak == null) ? "" : Number(l.razmak) };
    });
    return {
        N: num(pf.kolone || pf.brojKolona) || (linije.length || 8), oV: num(pf.odVrha) || 50, oD: num(pf.odDna) || 50,
        oL: num(pf.odLeve) || 15, oR: num(pf.odDesne) || 15, Wm: perfSir, Hm: num(pf.visina) || 600,
        tip: pf.tip || "linija", razmak: num(pf.razmakRupa) || 5, linije: linije,
        raspored: String(pf.raspored || "poravnato"),
        odLeveIvice: num(pf.odLeveIvice) || 0, odDesneIvice: num(pf.odDesneIvice) || 0, gustina: pf.gustina || "standardna", velicinaRupe: pf.velicinaRupe || "",
    };
}
// Jedan segment reza: matična širina + trake (plave = format/proizvod, sive = bočni ostatak → stanje).
// Na svakoj format traci koja ima perforaciju crtamo perforaciju KAO TAČKICE, od ivice do ivice trake
// (makro = krupnije/ređe tačke, mikro = sitnije/gušće).
function formatiBar(sirinaMat, trake, perfById) {
    perfById = perfById || {};
    var total = Number(sirinaMat) || 1;
    var X0 = 50, X1 = 660, scale = (X1 - X0) / total, topY = 20, h = 50;
    var trakeA = trake || [];
    var perfOf = function (t) { return (t.potreba_id != null && perfById[t.potreba_id]) ? perfById[t.potreba_id].perforacija : null; };
    var linijeOf = function (pcfg, w) {
        var lj = (pcfg && Array.isArray(pcfg.linije)) ? pcfg.linije.filter(function (L) { return L && String(L.poz) !== "" && !isNaN(parseFloat(L.poz)); }) : [];
        if (!lj.length) lj = [{ poz: w / 2, strana: "leva" }];
        return lj;
    };
    // visina SVG = traka + kote (po liniji svoja lestvica, da se kote ne preklapaju)
    var maxLin = 0;
    trakeA.forEach(function (t) { var p = perfOf(t); if (p) { var n = linijeOf(p, Number(t.sirina_mm) || 1).length; if (n > maxLin) maxLin = n; } });
    var koteBase = topY + h + 10, laneH = 12, botH = koteBase + Math.max(0, maxLin) * laneH + 10;
    var col = '#9333ea';
    var o = '<rect x="' + X0 + '" y="' + topY + '" width="' + (X1 - X0) + '" height="' + h + '" fill="#f0fdfa" stroke="#0f766e" stroke-width="1.2"/>';
    var x = X0;
    trakeA.forEach(function (t) {
        var w = Number(t.sirina_mm) || 0, sPx = w * scale, stanje = t.potreba_id == null;
        var fill = stanje ? '#f1f5f9' : '#dbeafe', stroke = stanje ? '#94a3b8' : '#1d4ed8', txt = stanje ? '#475569' : '#1d4ed8';
        o += '<rect x="' + x + '" y="' + topY + '" width="' + sPx + '" height="' + h + '" fill="' + fill + '" stroke="' + stroke + '" stroke-width="1"/>';
        var pcfg = perfOf(t);
        if (pcfg) {
            // Zajednička funkcija za crtanje perforacije u traci (linije, rupe ILI zona).
            var _pr = perfUTraci(x, sPx, w, pcfg, topY, h, koteBase);
            o += _pr.svg;
            // Natpis „mikro · N linija" (samo za linije/rupe, kad traka ima dovoljno širine).
            if (String(pcfg.tip) !== 'mikro_zona') {
                var _makro = _perfRupe(pcfg.tip);
                var _nlin = (Array.isArray(pcfg.linije) && pcfg.linije.filter(function (L) { return L && String(L.poz) !== "" && !isNaN(parseFloat(L.poz)); }).length) || 1;
                if (sPx >= 46) o += '<text x="' + (x + sPx / 2) + '" y="' + (topY + h - 4) + '" text-anchor="middle" font-size="7.5" font-weight="800" fill="' + col + '">' + (_makro ? 'makro' : 'mikro') + ' · ' + _nlin + (_nlin === 1 ? ' linija' : ' linije') + '</text>';
                else o += '<text x="' + (x + sPx / 2) + '" y="' + (topY + h - 4) + '" text-anchor="middle" font-size="7" font-weight="800" fill="' + col + '">' + (_makro ? 'M' : 'µ') + '</text>';
            }
        }
        o += '<text x="' + (x + sPx / 2) + '" y="' + (topY + (pcfg ? 14 : h / 2 + 4)) + '" text-anchor="middle" font-size="10" font-weight="900" fill="' + txt + '">' + w + '</text>';
        if (stanje) o += '<text x="' + (x + sPx / 2) + '" y="' + (topY + h / 2 + 16) + '" text-anchor="middle" font-size="8" font-weight="800" fill="#94a3b8">→ stanje</text>';
        x += sPx;
    });
    if (x < X1 - 0.5) { o += '<rect x="' + x + '" y="' + topY + '" width="' + (X1 - x) + '" height="' + h + '" fill="#fee2e2"/>'; o += '<text x="' + ((x + X1) / 2) + '" y="' + (topY + h / 2 + 4) + '" text-anchor="middle" font-size="9" font-weight="800" fill="#b91c1c">otpad</text>'; }
    o += dimH(X0, X1, topY - 12, total + ' mm');
    return '<svg viewBox="0 0 710 ' + (botH + 4) + '" width="100%" style="max-width:600px;background:#fff">' + o + '</svg>';
}
function pFormatiProdukt(D, nalog, planF, vrsta) {
    var c = '#0f766e';
    var matice = Array.isArray(planF.matice) ? planF.matice : [];
    var formati = Array.isArray(planF.formati) ? planF.formati : [];
    var perfById = planF.perfById || {};
    var z = planF.zbirno || {};
    var naStanje = Array.isArray(planF.na_stanje) ? planF.na_stanje : [];
    var fali = Array.isArray(planF.fali) ? planF.fali : [];
    var par = safeJson(nalog.parametri, {}) || {};
    var tpl = safeJson(par.template, {}) || {};
    var hilznaTpl = (tpl.folija && tpl.folija.rezanje && (tpl.folija.rezanje.precnikHilzne || tpl.folija.rezanje.hilzna || tpl.folija.rezanje.precnikHilzne)) || '';
    var stavke = Array.isArray(par.objedinjen_stavke) ? par.objedinjen_stavke : null;
    var opt = (par.optimizator && Array.isArray(par.optimizator.planReza) && par.optimizator.planReza.length) ? par.optimizator : null;
    if (opt && Array.isArray(opt.matice) && opt.matice.length) matice = opt.matice;

    // ── 1) PROIZVODI IZ NALOGA (naziv, dimenzija, hilzna, poručeno, broj rolni) ──
    // Perforacija templejta (folija) — rezerva kad proizvod nema svoju: ista perforacija ide na sve formate.
    var perfTpl = (tpl.folija && tpl.folija.perforacija && typeof tpl.folija.perforacija === 'object') ? tpl.folija.perforacija : null;
    var prodList = (stavke && stavke.length)
        ? stavke.map(function (s) { return { naziv: s.naziv, sifra: s.sifra, sir: s.sirina_mm, duz: s.duzina_m, hilzna: s.hilzna || hilznaTpl, poruceno: (s.poruceno_kol ? (fmtN(s.poruceno_kol) + ' ' + (s.poruceno_jed || '')) : '—'), rolni: s.rolni_kom, perf: s.perforacija || s.perf || perfTpl || null }; })
        : formati.map(function (f) { return { naziv: f.napomena, sifra: '', sir: f.sirina_mm, duz: f.duzina_m, hilzna: hilznaTpl, poruceno: '—', rolni: f.rolni_kom, perf: f.perforacija || perfTpl || null }; });
    // Mapa perforacije po širini formata (W<mm>) — da se perforacija nacrta UNUTAR trake u planu reza,
    // i u optimizator-grani (gde trake nose samo širinu) i kao rezerva u klasičnoj grani.
    var perfW = {};
    prodList.forEach(function (p) { var w = Number(p.sir) || 0; if (p.perf && w > 0) { var k = 'W' + Math.round(w); if (!perfW[k]) perfW[k] = { sirina_mm: w, perforacija: perfFromConfig(p.perf, w) }; } });
    var perfKey = function (w) { var k = 'W' + Math.round(Number(w) || 0); return perfW[k] ? k : null; };
    var ukRolniProd = prodList.reduce(function (a, p) { return a + (Number(p.rolni) || 0); }, 0);
    var prodRows = prodList.map(function (p, i) {
        var perfTxt = p.perf ? (_perfRupe(p.perf.tip) ? 'makro (rupe)' : 'mikro (linija)') : '—';
        return '<tr><td>' + (i + 1) + '</td><td style="font-weight:800">' + esc(p.naziv || '—') + (p.sifra ? '<div style="font-size:11px;color:#94a3b8;font-weight:700">šifra ' + esc(p.sifra) + '</div>' : '') + '</td><td class="n">' + p.sir + ' mm</td><td class="n">' + fmtN(p.duz) + ' m</td><td class="n">' + (p.hilzna ? esc(String(p.hilzna)) + ' mm' : '—') + '</td><td>' + esc(p.poruceno) + '</td><td class="n" style="font-weight:900">' + (p.rolni || '—') + '</td><td>' + perfTxt + '</td></tr>';
    }).join('');
    var prodTabela = '<table>' + th(['#', 'Proizvod', { t: 'Širina', n: 1 }, { t: 'Dužina rolne', n: 1 }, { t: 'Hilzna', n: 1 }, 'Poručeno', { t: 'Broj rolni', n: 1 }, 'Perf.'], c) + '<tbody>' + prodRows + '<tr class="tot"><td colspan="6" style="text-align:right">UKUPNO rolni (proizvod)</td><td class="n">' + ukRolniProd + '</td><td></td></tr></tbody></table>';

    // ── 2) PLAN REZA — sažeto (iz optimizatora: šabloni reza + mali crtež) ──
    var planRows = '', planRezaBr = 0;
    if (opt) {
        planRezaBr = opt.planReza.length;
        planRows = opt.planReza.map(function (pt) {
            var trake = (pt.trake || []).map(function (t) { return { sirina_mm: t.sirina_mm, potreba_id: perfKey(t.sirina_mm) || 'p' }; });
            var pills = trake.map(function (t) { return '<span style="display:inline-block;border:1px solid #bfdbfe;background:#eff6ff;color:#1d4ed8;border-radius:7px;padding:2px 8px;font-weight:800;font-size:11px;margin:1px 2px">' + t.sirina_mm + ' mm</span>'; }).join('');
            var otp = Number(pt.otpad) > 0 ? '<span style="color:#b91c1c;font-weight:800;font-size:11.5px">otpad ' + pt.otpad + ' mm</span>' : '<span style="color:#16a34a;font-weight:800;font-size:11.5px">bez otpada</span>';
            return '<div style="border:1px solid var(--line);border-radius:10px;padding:10px 12px;background:#f8fafc;margin-bottom:8px"><div style="display:flex;justify-content:space-between;align-items:center;font-weight:900;font-size:12.5px;margin-bottom:5px"><span>' + pt.count + '× skidanje · ' + (opt.W || '') + ' mm → reže se</span>' + otp + '</div><div style="margin-bottom:4px">' + pills + '</div>' + formatiBar(opt.W, trake, perfW) + '</div>';
        }).join('');
    } else {
        var _patSig = function (m) { var t = ((m.plan_reza || [])[0] || {}).trake || []; return t.map(function (x) { return (x.potreba_id != null ? 'P' : 'S') + x.sirina_mm; }).sort().join('+'); };
        var grupe = {}, grupeRed = [];
        matice.forEach(function (m) { var sig = _patSig(m); if (!grupe[sig]) { grupe[sig] = { count: 0, m: m }; grupeRed.push(sig); } grupe[sig].count++; });
        planRezaBr = grupeRed.length;
        planRows = grupeRed.map(function (sig) {
            var g = grupe[sig]; var seg = ((g.m.plan_reza || [])[0] || {}); var trake = seg.trake || [];
            var pills = trake.map(function (t) { var st = t.potreba_id == null; return '<span style="display:inline-block;border:1px solid ' + (st ? '#cbd5e1' : '#bfdbfe') + ';background:' + (st ? '#f1f5f9' : '#eff6ff') + ';color:' + (st ? '#475569' : '#1d4ed8') + ';border-radius:7px;padding:2px 8px;font-weight:800;font-size:11px;margin:1px 2px">' + t.sirina_mm + ' mm' + (st ? ' → stanje' : '') + '</span>'; }).join('');
            var otp = Number(seg.otpad_mm) > 0 ? '<span style="color:#b91c1c;font-weight:800;font-size:11.5px">otpad ' + seg.otpad_mm + ' mm</span>' : '';
            return '<div style="border:1px solid var(--line);border-radius:10px;padding:10px 12px;background:#f8fafc;margin-bottom:8px"><div style="display:flex;justify-content:space-between;align-items:center;font-weight:900;font-size:12.5px;margin-bottom:5px"><span>' + g.count + '× matične · ' + g.m.sirina_mm + ' mm → reže se</span>' + otp + '</div><div style="margin-bottom:4px">' + pills + '</div>' + formatiBar(g.m.sirina_mm, trake, perfById) + '</div>';
        }).join('');
    }

    // ── 3) IZLAZ — koliko kojih rolni izlazi (proizvod + na stanje) ──
    var izlazAll = [];
    if (opt && Array.isArray(opt.izlaz)) {
        opt.izlaz.slice().sort(function (a, b) { return b.sir - a.sir; }).forEach(function (x) {
            var prod = Math.min(x.kom, x.treba), vis = Math.max(0, x.kom - x.treba);
            if (prod > 0) izlazAll.push({ sir: x.sir, duz: x.duz, kom: prod, tip: 'proizvod' });
            if (vis > 0) izlazAll.push({ sir: x.sir, duz: x.duz, kom: vis, tip: 'na stanje' });
        });
    } else {
        var prodMap = {}, stockMap = {};
        matice.forEach(function (m) { (m.nove_role || []).forEach(function (r) { var w = Number(r.sirina_mm) || 0; if (!w) return; var mp = (r.potreba_id != null) ? prodMap : stockMap; if (!mp[w]) mp[w] = { sir: w, duz: r.duzina_m, kom: 0 }; mp[w].kom++; }); });
        if (Object.keys(prodMap).length || Object.keys(stockMap).length) {
            Object.keys(prodMap).sort(function (a, b) { return b - a; }).forEach(function (w) { izlazAll.push({ sir: +w, duz: prodMap[w].duz, kom: prodMap[w].kom, tip: 'proizvod' }); });
            Object.keys(stockMap).sort(function (a, b) { return b - a; }).forEach(function (w) { izlazAll.push({ sir: +w, duz: stockMap[w].duz, kom: stockMap[w].kom, tip: 'na stanje' }); });
        } else {
            formati.forEach(function (f) { izlazAll.push({ sir: f.sirina_mm, duz: f.duzina_m, kom: Number(f.rolni_kom) || 0, tip: 'proizvod' }); });
            var _sm = {}; naStanje.forEach(function (s) { var k = s.sirina_mm + 'x' + s.duzina_m; if (!_sm[k]) _sm[k] = { sir: s.sirina_mm, duz: s.duzina_m, kom: 0, tip: 'na stanje' }; _sm[k].kom++; }); Object.keys(_sm).forEach(function (k) { izlazAll.push(_sm[k]); });
        }
    }
    var _ukRolni = izlazAll.reduce(function (a, r) { return a + (Number(r.kom) || 0); }, 0);
    var izlazRedovi = izlazAll.map(function (r) {
        var boja = r.tip === 'proizvod' ? '#1d4ed8' : '#64748b';
        return '<tr><td class="n">' + r.sir + ' mm</td><td class="n">' + fmtN(r.duz) + ' m</td><td class="n" style="font-weight:900;color:' + boja + '">' + r.kom + '</td><td><span style="color:' + boja + ';font-weight:800">' + r.tip + '</span></td></tr>';
    }).join('');
    var izlazTabela = izlazAll.length ? ('<table>' + th([{ t: 'Širina', n: 1 }, { t: 'Dužina', n: 1 }, { t: 'Rolni', n: 1 }, 'Tip'], c) + '<tbody>' + izlazRedovi + '<tr class="tot"><td colspan="2" style="text-align:right">UKUPNO nastalih rolni</td><td class="n">' + _ukRolni + '</td><td></td></tr></tbody></table>') : '';

    // ── 4) MATIČNE ROLNE — kratak spisak (redom, FIFO) ──
    var maticeKratko = matice.length ? '<div style="font-size:11.5px;color:#475569;font-weight:700;line-height:1.75">' + matice.map(function (m) { return '<b>' + esc(m.br_rolne || m.maticna_id) + '</b>' + (m._lot ? ' · LOT:' + esc(m._lot) : '') + (m._lok ? ' · ' + esc(m._lok) : '') + ' · utrošak ' + fmtN(m.utrosak_m) + ' m'; }).join(' &nbsp;|&nbsp; ') + '</div>' : '';

    // STAT: matičnih · rolni (proizvod) · na stanje · iskorišćenje
    var naStanjeKom = izlazAll.filter(function (r) { return r.tip === 'na stanje'; }).reduce(function (a, r) { return a + r.kom; }, 0);
    var rolniProd = (z.pokriveno_rolni != null ? z.pokriveno_rolni : ukRolniProd);
    var statBlok = '<div class="stats">' +
        stat('Matičnih rolni', matice.length, 'kom', '#0f766e') +
        stat('Rolni (proizvod)', rolniProd, 'kom', '#1d4ed8') +
        stat('Na stanje (višak)', naStanjeKom, 'kom', '#64748b') +
        stat('Iskorišćenje', (z.iskoriscenje_pct != null ? z.iskoriscenje_pct : '—'), '%', (Number(z.iskoriscenje_pct) >= 90 ? '#16a34a' : '#d97706')) + '</div>';

    var perfHtml = prodList.filter(function (p) { return !!p.perf; }).map(function (p) {
        var svg = perf({ perf: perfFromConfig(p.perf, p.sir) }, 560, 760);
        return '<div class="sec"><div style="font-weight:900;color:#9a3412;margin-bottom:6px">Perforacija — ' + esc(p.naziv || (p.sir + ' mm')) + ' (' + (_perfRupe(p.perf.tip) ? 'makro · rupe' : 'mikro · linija') + ')</div><div class="framed" style="padding:10px">' + svg + '</div></div>';
    }).join('');
    var faliHtml = fali.length ? '<div class="ulaz" style="border-left-color:#dc2626;background:#fef2f2;color:#b91c1c">⚠ Fali: ' + fali.map(function (f) { return f.rolni_kom + '× ' + f.sirina_mm + ' mm × ' + fmtN(f.duzina_m) + ' m — ' + esc(f.razlog); }).join('<br>⚠ ') + '</div>' : '';

    var naslov = vrsta === 'materijal' ? 'NALOG ZA MATERIJAL — MATIČNE ROLNE' : 'NALOG ZA REZANJE + PERFORACIJA';
    var cekaMat = planF.ceka_materijal || matice.length === 0;
    var cekaBanner = cekaMat ? '<div class="ulaz" style="border-left-color:#f97316;background:#fff7ed;color:#9a3412"><b>⏳ ČEKA MATERIJAL</b> — matična rolna još nije dodeljena. Proizvodi i perforacija su definisani ispod; plan reza se dodaje kad materijal stigne (Dopuni materijal).</div>' : '';
    return pageWrap(D, hd(D, '✂️', naslov, c, 'formati') + '<div class="body">' +
        identBlock(D.kupac, 'Folija · formati', D.proizvod) +
        statBlok +
        cekaBanner +
        '<div class="sec">' + secH(1, c, 'Proizvodi iz naloga — šta se reže', prodList.length + (prodList.length === 1 ? ' proizvod' : ' proizvoda')) + prodTabela + '</div>' +
        (planRows ? '<div class="sec">' + secH(2, '#7c3aed', 'Plan reza — sažeto', planRezaBr + (planRezaBr === 1 ? ' raspored' : ' različita rasporeda')) + planRows + '</div>' : '') +
        (izlazTabela ? '<div class="sec">' + secH(3, c, 'Izlaz — koliko kojih rolni izlazi', 'proizvod + na stanje') + izlazTabela + '</div>' : '') +
        (maticeKratko ? '<div class="sec">' + secH(4, '#334155', 'Matične rolne (redom, FIFO)', matice.length + ' kom') + maticeKratko + '</div>' : '') +
        perfHtml + faliHtml +
        napHtml(D, vrsta === 'materijal' ? 'materijal' : 'rezanje') +
        foot(vrsta === 'materijal' ? 'Pripremio (magacioner)' : 'Operater rezanja', 'Kontrola kvaliteta', 'Predao dalje') + '</div>', 'Strana · formati');
}

function buildPagesHTML(nalog, vrsta, qr, lang = 'sr') {
    LANG = lang || 'sr';
    const D = buildD(nalog);
    D.qr = qr || "";
    D.rolne = citajRolne(nalog);
    // Korona tretman se provlači na sve stranice naloga (preko identBlock-a).
    KORONA = (D.koronaTretman || D.koronaNapomena) ? { t: D.koronaTretman, n: D.koronaNapomena } : null;
    if (vrsta === "formatiranje") return pFormat(D, nalog);
    // FOLIJA FORMATI — matična → rezanje na formate + perforacija (plan u parametri.plan_formatiranja).
    {
        const _pf = safeJson(nalog.parametri, {}) || {};
        const _pfo = safeJson(nalog.parametri_operacije, {}) || {};
        const _tpl = safeJson(_pf.template || _pfo.template || nalog.template, {}) || {};
        // Plan formatiranja može stići kroz parametre operacije, raspakovan na vrh naloga
        // (PregledNaloga širi parametri), ili u templejtu — tražimo ga svuda.
        const _planF = _pf.plan_formatiranja || _pfo.plan_formatiranja || nalog.plan_formatiranja || _tpl.plan_formatiranja;
        const _formatiRezim = _pf.formati_rezim || _pfo.formati_rezim || nalog.formati_rezim || (_tpl.folija && _tpl.folija.formatiRezim);
        // SAMO rezanje/perforacija ide na formati prikaz (plan reza + izlaz rolni). NALOG ZA
        // MATERIJAL ostaje standardni folija prikaz (struktura materijala + rezervisane role),
        // isto kod običnog i kod objedinjenog formati naloga → pada na pMat ispod.
        if (_planF && (_planF.matice || _formatiRezim) && (vrsta === "perforacija_rezanje" || vrsta === "rezanje")) {
            return pFormatiProdukt(D, nalog, _planF, vrsta);
        }
    }
    if (D.jeSpulna) {
        const S = spulnaD(nalog);
        // Kaширanje (lamiranje slojeva) — isti nalog kao kod folije, kad špulna ima više slojeva.
        if (vrsta === "kasiranje") return pKas(D);
        // materijal + tehničke karakteristike (sa skicom iz templejta).
        if (vrsta === "spulna" || vrsta === "formatiranje") return pSpulna(D, S);
        return pSpMat(D, S);
    }
    if (D.jeKesa) {
        const K = kesaD(nalog);
        if (vrsta === "kasiranje") return pKesaKas(D, K);
        if (vrsta === "kesa") return pKesa(D, K);
        if (vrsta === "materijal") return pKesaMat(D, K);
        // Ostale operacije (štampa/perforacija/lakiranje) NE bacamo u materijal —
        // padaju na odgovarajuće stranice ispod (folija-stil), da naslov bude tačan.
    }
    if (D.jeTabak) {
        // Rezanje na tabake ima svoju stranu; materijal/štampa/kaширanje idu na folija-stil strane ispod.
        if (vrsta === "rezanje_tabaka" || vrsta === "rezanje") return pRezTabaka(D, tabakD(nalog));
    }
    if (D.jePolucrevo) {
        // Pravljenje creva ima svoju stranu; materijal/štampa/kaширanje/rezanje idu na folija-stil strane ispod.
        if (vrsta === "pravljenje_creva" || vrsta === "crevo") return pPravljenjeCreva(D);
    }
    var _vdOn = !!(D.viseDizajna && D.viseDizajna.enabled && Array.isArray(D.viseDizajna.trake) && D.viseDizajna.trake.length);
    if (vrsta === "stampa") return pStampa(D) + pRollBig(D, "IZGLED NA ROLNI (ŠTAMPA)", D.proizvod + " · širina rolne " + (D.rez.sirinaTrake || "—") + " mm", "Prilog · izgled na rolni", rollStampa, true) + (_vdOn ? pMontaza(D) : pDizajnFull(D, D.dizajn, "DIZAJN ZA ŠTAMPU — ORIGINAL"));
    if (vrsta === "kasiranje") return pKas(D);
    if (vrsta === "lakiranje") return pLak(D);
    if (vrsta === "perforacija_rezanje" || vrsta === "rezanje") return pRez(D) + pRollBig(D, "IZGLED NA FINALNOJ ROLNI", D.proizvod + " · rolna " + (D.rez.sirinaTrake || "—") + " mm · " + fmtN(D.rez.duzina) + " m", "Prilog · finalna rolna", rollFinal) + (_vdOn ? pMontaza(D) : pDizajnFull(D, D.dizajnRolna || D.dizajn, "DIZAJN NA FINALNOJ ROLNI — ORIGINAL")) + (D.imaPerforaciju ? pPerfBig(D) : "");
    return pMat(D);
}

/* ---------- CSS (v6) ---------- */
const V6_CSS = `
.nv6 .subsec{border:1px solid var(--line);border-radius:9px;overflow:hidden;margin-bottom:9px}
.nv6 .subh{background:#f6f8fc;padding:8px 12px;font-size:11px;font-weight:900;letter-spacing:.4px;border-bottom:1px solid var(--line)}
.nv6 .subsec table{border:0;border-radius:0}
.nv6{--ink:#0f172a;--mut:#6b7280;--line:#e8ebf1;font-family:Inter,Arial,sans-serif;color:var(--ink)}
.nv6 *{box-sizing:border-box}
.nv6 .a4{width:794px;min-height:1123px;background:#fff;margin:0 auto 26px;box-shadow:0 14px 40px rgba(0,0,0,.18);position:relative;overflow:hidden;display:flex;flex-direction:column;overflow:hidden}
.nv6 .pp{position:absolute;bottom:12px;right:20px;font-size:10px;color:#94a3b8;font-weight:700}
.nv6 .pp2{position:absolute;bottom:12px;left:20px;font-size:10px;color:#94a3b8;font-weight:700}
.nv6 .hd{position:relative;padding:12px 26px;color:#fff;overflow:hidden}
.nv6 .hd .pisbr{margin-top:7px;display:inline-block;background:rgba(255,255,255,.16);border:1px solid rgba(255,255,255,.3);border-radius:9px;padding:7px 15px;font-size:16px;font-weight:800;letter-spacing:.3px}
.nv6 .hd .pisbr b{font-size:18px;font-weight:950}
.nv6 .hd-top{display:flex;justify-content:space-between;align-items:flex-start;padding-right:122px}
.nv6 .brand{display:flex;align-items:center;gap:12px}
.nv6 .mono{width:34px;height:34px;border-radius:9px;background:rgba(255,255,255,.16);border:1px solid rgba(255,255,255,.3);display:flex;align-items:center;justify-content:center;font-weight:950;font-size:15px}
.nv6 .co{font-size:11px;letter-spacing:2px;font-weight:800;opacity:.72}
.nv6 .nm{font-size:15px;font-weight:900}
.nv6 .docmeta{text-align:right;font-size:13.5px;line-height:1.5}
.nv6 .docmeta b{font-size:16px}
.nv6 .docmeta .k{opacity:.6;margin-right:5px}
.nv6 .title{margin-top:6px;display:flex;align-items:center;gap:11px;padding-right:122px}
.nv6 .title .ic{font-size:19px}
.nv6 .title .big{font-size:19px;font-weight:950;line-height:1.15}
.nv6 .badge{margin-left:auto;background:rgba(255,255,255,.18);border:1px solid rgba(255,255,255,.3);border-radius:999px;padding:4px 12px;font-size:11px;font-weight:800}
.nv6 .body{padding:15px 26px;flex:1;display:flex;flex-direction:column}
.nv6 .stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:7px;margin-bottom:16px}
.nv6 .ident{margin-bottom:14px}
.nv6 .ident .ir{display:flex;gap:12px;align-items:baseline;padding:2px 0}
.nv6 .ident .ik{min-width:92px;font-size:11px;font-weight:900;color:var(--mut);text-transform:uppercase;letter-spacing:.3px}
.nv6 .ident .iv{font-size:15px;font-weight:800;color:#334155}
.nv6 .ident .ir.tip .iv{color:#0e7490;font-weight:900}
.nv6 .ident .ir.prod .iv{font-size:22px;font-weight:900;color:#0f172a;line-height:1.15}
.nv6 .ident .ir.kor .ik{color:#b45309}
.nv6 .ident .ir.kor .iv{font-size:14px;color:#92400e}
.nv6 .ident .ir.mat .iv{font-size:13.5px;font-weight:700;color:#334155;line-height:1.35}
.nv6 .ident .ir.mat .ik{color:#7c3aed}
.nv6 .stat{border:1px solid var(--line);border-radius:10px;padding:8px 10px;position:relative;overflow:hidden;text-align:center;min-width:0}
.nv6 .stat .bar{position:absolute;left:0;top:0;bottom:0;width:4px}
.nv6 .stat .l{font-size:10.5px;color:var(--mut);font-weight:800;text-transform:uppercase;letter-spacing:.3px;text-align:center;line-height:1.25}
.nv6 .stat .v{font-size:20px;font-weight:900;margin-top:3px;word-break:normal;overflow-wrap:break-word;line-height:1.2;text-align:center;white-space:normal}
.nv6 .stat .u{font-size:11px;color:var(--mut)}
.nv6 .info{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));border:1px solid var(--line);border-radius:9px;overflow:hidden}
.nv6 .info .c{padding:7px 13px;border-right:1px solid var(--line);border-bottom:1px solid var(--line);min-width:0;overflow:hidden;text-align:center}
.nv6 .info .c .l{font-size:11px;color:var(--mut);font-weight:800;text-transform:uppercase;letter-spacing:.4px;text-align:center}
.nv6 .info .c .v{font-size:14.5px;font-weight:800;margin-top:3px;word-break:normal;overflow-wrap:break-word;line-height:1.3;text-align:center;min-width:0}
.nv6 .sec{margin-top:13px;max-width:100%;overflow:hidden}
.nv6 .body.compact .sec{margin-top:9px}
.nv6 .body.compact .stats{margin-top:8px}
.nv6 .body.compact .info{margin-top:6px}
.nv6 .body.compact .stat{padding:6px 8px}
.nv6 .body.compact .info .c{padding:5px 8px}
.nv6 .body.compact table th,.nv6 .body.compact table td{padding:3px 6px}
.nv6 .body.compact .sec-h{margin-bottom:6px}
.nv6 .body.compact .ulaz{padding:7px 10px;margin-top:8px}
.nv6 .sp-leg{display:grid;grid-template-columns:1fr 1fr;gap:3px 12px}
.nv6 .sp-leg .r{display:flex;gap:6px;font-size:9px;line-height:1.2;padding:2px 0;border-bottom:1px solid #eef2f7}
.nv6 .sp-leg .k{font-weight:950;color:#0f172a;min-width:34px;flex:0 0 auto}
.nv6 .sp-leg .d{color:#475569;font-weight:700}
.nv6 .sec-h{display:flex;align-items:center;gap:10px;margin-bottom:7px}
.nv6 .sec-h .no{width:20px;height:20px;border-radius:5px;color:#fff;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:900}
.nv6 .sec-h .tt{font-size:15.5px;font-weight:900;letter-spacing:.5px;text-transform:uppercase}
.nv6 .sec-h .rule{flex:1;height:1px;background:var(--line)}
.nv6 .sec-h .src{font-size:10px;font-weight:800;color:#16a34a;background:#dcfce7;border-radius:5px;padding:2px 7px}
.nv6 table{width:100%;border-collapse:collapse;font-size:13px;table-layout:auto;max-width:100%}
.nv6 table.boje-potro{table-layout:fixed;font-size:9.5px;width:100%;border-collapse:collapse}
.nv6 table.boje-potro th,.nv6 table.boje-potro td{border:1px solid #cbd5e1;padding:4px 3px;white-space:normal;overflow-wrap:break-word;text-align:center !important;vertical-align:middle;font-variant-numeric:tabular-nums}
.nv6 table.boje-potro th{font-size:8.5px;line-height:1.12;font-weight:800}
.nv6 th{text-align:left;padding:4px 6px;font-size:10.5px;text-transform:uppercase;letter-spacing:0;font-weight:800;word-break:normal;overflow-wrap:normal;hyphens:none}
.nv6 td{padding:4px 6px;border-top:1px solid #eef1f5;font-weight:600;word-break:normal;overflow-wrap:break-word;hyphens:none;line-height:1.35}
.nv6 td.n,.nv6 th.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
/* Uža tabela (10 kolona — rezervisane rolne): manji font i razmak da ceo red stane na A4 */
.nv6 table.rl{font-size:11px}
.nv6 table.rl th,.nv6 table.rl td{padding:4px 4px}
.nv6 table.rl td:first-child,.nv6 table.rl th:first-child{word-break:break-all}
.nv6 tbody tr:nth-child(even){background:#fbfcfe}
.nv6 tr.tot td{border-top:2px solid #d6dbe3;font-weight:900;background:#f5f8fc}
.nv6 tr.grp td{font-weight:900;background:#eef4ff;color:#1e3a8a;border-top:2px solid #c7d7f5;border-bottom:1px solid #c7d7f5;letter-spacing:.3px;font-size:11.5px;padding:6px 6px}
.nv6 .dot-c{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:6px;vertical-align:middle}
.nv6 .fig{border:1px solid var(--line);border-radius:10px;padding:14px;background:linear-gradient(180deg,#fcfdff,#f5f8fc);text-align:center}
.nv6 .fig .cap{font-size:10px;font-weight:800;color:var(--mut);text-transform:uppercase;letter-spacing:.5px;margin-bottom:8px}
.nv6 .chips{display:flex;gap:9px;flex-wrap:wrap}
.nv6 .chip{display:flex;align-items:center;gap:7px;border:1px solid var(--line);border-radius:8px;padding:7px 11px;word-break:normal;overflow-wrap:break-word;font-size:11.5px;font-weight:800}
.nv6 .chip .sw{width:16px;height:16px;border-radius:4px;border:1px solid rgba(0,0,0,.1)}
.nv6 .ulaz{font-size:14px;color:#0c4a6e;background:#eff8ff;border-left:3px solid #38bdf8;border-radius:0 7px 7px 0;padding:9px 12px;margin-bottom:14px;word-break:normal;overflow-wrap:break-word;line-height:1.5}
.nv6 .foot{display:flex;gap:16px;margin-top:auto;padding-top:14px}
.nv6 .sign{flex:1;font-size:11px;color:var(--mut);text-align:center}
.nv6 .sign .line{border-top:1px solid #94a3b8;padding-top:5px;margin-top:26px;font-weight:700;color:#475569}
.nv6 .cap2{font-size:12px;font-weight:900;letter-spacing:1px;text-transform:uppercase;color:var(--mut);text-align:center;margin-bottom:4px}
.nv6 .bigttl{text-align:center;font-size:21px;font-weight:950;margin:4px 0 2px}
.nv6 .bigsub{text-align:center;font-size:12px;color:var(--mut);margin-bottom:12px}
.nv6 .framed{flex:1;border:1px solid var(--line);border-radius:12px;display:flex;align-items:center;justify-content:center;padding:16px;background:linear-gradient(180deg,#fcfdff,#f3f7fc)}
.nv6 .meta-strip{display:flex;gap:10px;margin-top:14px;flex-wrap:wrap}
.nv6 .meta-strip .m{flex:1;min-width:90px;border:1px solid var(--line);border-radius:9px;padding:8px 10px;font-size:11px;font-weight:800;text-align:center}
.nv6 .meta-strip .m b{display:block;font-size:8.5px;color:var(--mut);text-transform:uppercase;letter-spacing:.4px;margin-bottom:3px;font-weight:800}
.nv6 .badge{margin-left:auto;background:rgba(255,255,255,.18);border:1px solid rgba(255,255,255,.3);border-radius:999px;padding:4px 12px;font-size:11px;font-weight:800}
.nv6 .hdqr{width:104px;height:104px;background:#fff;border-radius:8px;padding:6px;display:block}
.nv6 .qrbox{position:absolute;top:13px;right:24px;display:flex;flex-direction:column;align-items:center;margin-left:0;z-index:2}
.nv6 .qrbox .cap{font-size:9.5px;font-weight:900;color:#fff;opacity:.9;letter-spacing:.3px;margin-top:3px;text-align:center;line-height:1.25}
@media print{
  /* margin:0 → cela A4 površina je za nalog (sadržaj ima svoj unutrašnji razmak),
     pa se nalog NE skuplja da stane unutar margina — popuni ceo papir u punoj veličini. */
  @page{ size:A4; margin:0; }
  html,body{ background:#fff!important; margin:0!important; padding:0!important; width:auto!important; height:auto!important; overflow:visible!important; }
  /* Boje MORAJU da izađu na štampi (bez ovoga štampač izbeli pozadine/trake) */
  .nv6, .nv6 *{ -webkit-print-color-adjust:exact!important; print-color-adjust:exact!important; color-adjust:exact!important; }
  /* Sakrij sve van naloga; .nv6 blokovi ostaju u normalnom toku (NE absolute) da se
     više naloga NE preklapa — svaki .a4 dobija svoju stranu preko page-break-after. */
  body *{ visibility:hidden!important; }
  .nv6, .nv6 *{ visibility:visible!important; }
  /* FIX v52: visibility:hidden krije sadržaj ali element I DALJE zauzima prostor —
     sidebar/modal/flex kolone su gurale nalog udesno i sabijale ga na pola A4
     (sečen QR, prelomljen naslov, "20…" u karticama). Zato:
     1) sve što NIJE nalog niti njegov predak — potpuno van toka (display:none);
     2) svim PRECIMA naloga resetuj layout (flex/grid/width/transform/padding)
        da .a4 dobije punu širinu strane. Chrome/Edge/Safari podržavaju :has(). */
  body *:not(.nv6):not(.nv6 *):not(:has(.nv6)){ display:none!important; }
  body :has(.nv6){ display:block!important; position:static!important; float:none!important;
    width:auto!important; max-width:none!important; min-width:0!important;
    height:auto!important; max-height:none!important; min-height:0!important;
    margin:0!important; padding:0!important; border:0!important; inset:auto!important;
    transform:none!important; overflow:visible!important; box-shadow:none!important;
    background:#fff!important; }
  .nv6{ position:static!important; background:#fff!important; padding:0!important; margin:0!important; width:100%!important; }
  /* Puna širina A4 (unutar 8mm margina), bez isecanja sadržaja po ivicama */
  /* .a4 = TAČNO cela A4 strana (210×297mm) → nalog u punoj veličini popunjava ceo papir,
     bez skupljanja. min-height:297mm + body flex:1 gura podnožje na dno strane. */
  .nv6 .a4{ box-shadow:none!important; margin:0 auto!important; width:210mm!important; max-width:210mm!important; min-height:297mm!important; border-radius:0!important; overflow:visible!important; page-break-after:always; break-after:page; }
  .nv6:last-child .a4:last-child{ page-break-after:auto; break-after:auto; }
  /* Ne prelamaj sekcije, tabele-redove i kartice preko dve strane */
  .nv6 .sec, .nv6 .stat, .nv6 .c, .nv6 tr{ page-break-inside:avoid; break-inside:avoid; }
  .nv6 thead{ display:table-header-group; }
}
`;

export default function NalogLayoutPRO({ nalog = {}, activeTab }) {
    const { lang } = useLang();
    let vrsta = String(activeTab || nalog.tip_naloga || nalog.vrsta_naloga || "").toLowerCase();
    if (vrsta.includes("mater")) vrsta = "materijal";
    else if (vrsta.includes("štamp") || vrsta.includes("stamp")) vrsta = "stampa";
    else if (vrsta.includes("lak")) vrsta = "lakiranje";
    else if (vrsta.includes("kes")) vrsta = "kesa";
    else if (vrsta.includes("format")) vrsta = "formatiranje";
    else if (vrsta.includes("spul") || vrsta.includes("špul")) vrsta = "spulna";
    else if (vrsta.includes("kaš") || vrsta.includes("kas")) vrsta = "kasiranje";
    else if (vrsta.includes("perf") || vrsta.includes("rez")) vrsta = "perforacija_rezanje";
    else vrsta = "materijal";
    const broj = nalog.master_broj || nalog.broj_naloga || nalog.broj || (nalog.master_nalog && nalog.master_nalog.broj_naloga) || "";
    const [qr, setQr] = React.useState("");
    // QR na nalogu.
    //
    // RANIJE: ?nalog=MP-2026-0015 → otvarao samo PREGLED naloga (bez dugmadi).
    // SADA:   ?opid=<id operacije> → App.jsx otvara RadnikOperacija sa
    //         START / PAUZA / ZAVRŠI za BAŠ TU operaciju sa papira.
    //         (Radnik uzme nalog za štampu, skenira → dobije dugmad za štampu.)
    // Ako operacija nema id (npr. preview iz templejta), pada nazad na ?nalog=.
    const opid = nalog.id || nalog.op_id || nalog.operativni_nalog_id || "";
    React.useEffect(() => {
        let on = true;
        setQr("");  // resetuj odmah — da se ne vidi QR prethodne operacije dok novi stiže
        const origin = (typeof window !== "undefined" ? window.location.origin : "");
        const url = opid
            ? origin + "/?opid=" + encodeURIComponent(opid)
            : origin + "/?nalog=" + encodeURIComponent(broj || "");
        // margin 2 = šira „tiha zona" (margin 1 se na malom prikazu nije uvek skenirao),
        // width 360 = oštriji izvor; EC ostaje default M (H je pregust za malu nalepnicu).
        QRCode.toDataURL(url, { margin: 2, width: 360 }).then((d) => { if (on) setQr(d); }).catch(() => { });
        return () => { on = false; };
    }, [broj, opid]);
    // Bez memo-a se ceo nalog gradio ponovo na SVAKI render (a QR stiže async → +1 render).
    // GARANCIJA protiv zaostajanja: gradi HTML tek kad prosleđeni `nalog` STVARNO odgovara
    // izabranoj fazi (activeTab). Ako roditelj još nije ažurirao nalog (kasni 1 render),
    // ne prikazujemo stare podatke pod novim naslovom — nego čekamo poravnanje.
    const nalogVrsta = String(nalog.tip_naloga || nalog.vrsta_naloga || nalog.vrsta || "").toLowerCase();
    let nalogVrstaNorm = "materijal";
    if (nalogVrsta.includes("mater")) nalogVrstaNorm = "materijal";
    else if (nalogVrsta.includes("štamp") || nalogVrsta.includes("stamp")) nalogVrstaNorm = "stampa";
    else if (nalogVrsta.includes("lak")) nalogVrstaNorm = "lakiranje";
    else if (nalogVrsta.includes("kes")) nalogVrstaNorm = "kesa";
    else if (nalogVrsta.includes("format")) nalogVrstaNorm = "formatiranje";
    else if (nalogVrsta.includes("spul") || nalogVrsta.includes("špul")) nalogVrstaNorm = "spulna";
    else if (nalogVrsta.includes("kaš") || nalogVrsta.includes("kas")) nalogVrstaNorm = "kasiranje";
    else if (nalogVrsta.includes("perf") || nalogVrsta.includes("rez")) nalogVrstaNorm = "perforacija_rezanje";
    // Poravnato ako se traženi tab i tip prosleđenog naloga poklapaju, ili nalog nema tip (prazan/preview).
    // Poravnato = tip prosleđenog naloga odgovara izabranoj fazi (tab). Sprečava da se
    // prikažu podaci jedne faze pod naslovom druge dok se nalog ne ustali.
    let poravnato = !nalogVrsta || nalogVrstaNorm === vrsta;

    // Otisak sadržaja ključnih podataka — da se HTML preгради kad folija/kesa/spulna
    // dobiju vrednosti (npr. štampa dobije mašinu/boje), a ne samo kad se referenca promeni.
    const dataOtisak = React.useMemo(() => {
        try {
            const g = getData(nalog);
            return JSON.stringify({ f: g.folija, k: g.kesa, s: g.spulna, st: nalog.status, id: nalog.id });
        } catch (e) { return String(nalog && nalog.id); }
    }, [nalog]);

    const htmlStr = React.useMemo(
        () => poravnato ? buildPagesHTML(nalog, vrsta, qr, lang) : "",
        [dataOtisak, vrsta, qr, lang, poravnato]
    );

    // Crtež kese je REACT komponenta — isti KesaCrtez koji koristi i templejt.
    const kesaRaw = React.useMemo(() => {
        const D = buildD(nalog);
        return (D.jeKesa && vrsta === "kesa") ? getData(nalog).kesa : null;
    }, [nalog, vrsta]);
    const proizvod = React.useMemo(() => buildD(nalog).proizvod, [nalog]);

    // PAMĆENJE izbora „Ivični otpad" (prekidač na nalogu za rezanje).
    // Klik na dugme: (1) lokalno zapamti na nalogu (da rebuild zadrži izbor),
    // (2) trajno snimi u operativni_nalozi.parametri.rez_raspored_otpada → ostaje zauvek.
    const printRef = React.useRef(null);
    React.useEffect(() => {
        const el = printRef.current;
        if (!el) return;
        const onClick = (ev) => {
            // FORMATIRANJE — izbor rasporeda ivičnog otpada (po pola / levo / desno), trajno pamti.
            const fbtn = ev.target && ev.target.closest && ev.target.closest(".fmt-tbtn");
            if (fbtn && el.contains(fbtn)) {
                const fmode = fbtn.getAttribute("data-m");
                if (!fmode) return;
                const fwrap = fbtn.closest(".fmt-wrap");
                const fid = (fwrap && fwrap.getAttribute("data-nalog-id")) || nalog.id;
                try { var _fp = nalog.parametri && nalog.parametri.formatiranje; if (Array.isArray(_fp)) _fp.forEach(function (f) { if (f) f.rasporedOtpada = fmode; }); } catch (e) { }
                if (fid) {
                    try {
                        supabase.from("operativni_nalozi").select("parametri").eq("id", fid).maybeSingle().then(function (res) {
                            var p = res && res.data && res.data.parametri;
                            if (typeof p === "string") { try { p = JSON.parse(p); } catch (e) { p = {}; } }
                            p = p || {};
                            if (Array.isArray(p.formatiranje)) p.formatiranje.forEach(function (f) { if (f) f.rasporedOtpada = fmode; });
                            supabase.from("operativni_nalozi").update({ parametri: p }).eq("id", fid).then(function () { }, function () { });
                        }, function () { });
                    } catch (e) { }
                }
                return;
            }
            const btn = ev.target && ev.target.closest && ev.target.closest(".rez-tbtn");
            if (!btn || !el.contains(btn)) return;
            const mode = btn.getAttribute("data-m");
            if (!mode) return;
            const wrap = btn.closest(".rez-wrap");
            const id = wrap && wrap.getAttribute("data-nalog-id");
            try { nalog.rez_raspored_otpada = mode; } catch (e) { }
            if (id) {
                try {
                    supabase.from("operativni_nalozi").select("parametri").eq("id", id).maybeSingle().then((res) => {
                        var p = res && res.data && res.data.parametri;
                        if (typeof p === "string") { try { p = JSON.parse(p); } catch (e) { p = {}; } }
                        p = p || {};
                        p.rez_raspored_otpada = mode;
                        supabase.from("operativni_nalozi").update({ parametri: p }).eq("id", id).then(() => { }, () => { });
                    }, () => { });
                } catch (e) { }
            }
        };
        el.addEventListener("click", onClick);
        return () => { el.removeEventListener("click", onClick); };
    }, [htmlStr, nalog]);

    return (
        <div className="nv6" style={{ background: "#94a0b0", padding: 24 }}>
            <style>{V6_CSS}</style>
            {poravnato
                ? <div ref={printRef} dangerouslySetInnerHTML={{ __html: htmlStr }} />
                : <div style={{ padding: 40, textAlign: "center", color: "#64748b", fontWeight: 700 }}>Učitavam nalog…</div>}
            {kesaRaw && (
                <div className="a4">
                    <div className="body" style={{ padding: "24px 28px" }}>
                        <div className="cap2">Prilog · uz nalog {broj}</div>
                        <div className="bigttl">TEHNIČKI CRTEŽ KESE — KOTIRANO</div>
                        <div className="bigsub">{proizvod} · sve mere u mm</div>
                        <div style={{ marginTop: 14 }}>
                            <CrtezKese config={kesaToConfig(toCrtezKesa(kesaRaw))} width="100%" />
                        </div>
                    </div>
                    <div className="pp2">{broj}</div>
                    <div className="pp">Strana 4 · crtež kese (prilog)</div>
                </div>
            )}

            {/* PREDNJA STRANA KESE SA DIZAJNOM — poseban prilog, SAMO kad je flexo štampa (čekboks „Š") + uploadovana slika. */}
            {kesaRaw && (() => {
                const _cfg = kesaToConfig(toCrtezKesa(kesaRaw));
                const pick = (o) => (o && (o.url || o.src || o.slika)) ? o : null;
                // PRVO „Slika za izgled na skici kese" (skicaDizajn); rezerva „Dizajn za štampu" (montaža rolne).
                const _dz = pick(kesaRaw.skicaDizajn) || pick(kesaRaw.stampa && kesaRaw.stampa.dizajn);
                if (!_dz) return null;
                const _cfg2 = { ..._cfg, stampaDizajn: { ..._dz, url: _dz.url || _dz.src || _dz.slika }, stampa: true };
                return (
                    <div className="a4">
                        <div className="body" style={{ padding: "24px 28px" }}>
                            <div className="cap2">Prilog · uz nalog {broj}</div>
                            <div className="bigttl">IZGLED KESE — PREDNJA STRANA (DIZAJN ŠTAMPE)</div>
                            <div className="bigsub">{proizvod} · flexo štampa</div>
                            <div style={{ marginTop: 14, display: "flex", justifyContent: "center" }}>
                                <KesaPrednja config={_cfg2} width="100%" style={{ maxWidth: 520, width: "100%" }} />
                            </div>
                        </div>
                        <div className="pp2">{broj}</div>
                        <div className="pp">Strana 5 · izgled kese — prednja strana (prilog)</div>
                    </div>
                );
            })()}
        </div>
    );
}
