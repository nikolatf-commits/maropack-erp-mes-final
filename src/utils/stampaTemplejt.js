// ───────────────────────────────────────────────────────────────────────────
//  MAROPACK — Štampa templejta na A4 (tehnički list)
//  Radi za sve tipove: folija, kesa, spulna, tabak, polucrevo.
//  Generički ispisuje SVA popunjena polja + slojeve, štampu (boje), rezanje,
//  KPDF/perforaciju, kaширanje, lakiranje i napomene. Otvara prozor i šalje na štampu.
// ───────────────────────────────────────────────────────────────────────────

const TIP_LABEL = { folija: "FOLIJA", kesa: "KESA", spulna: "ŠPULNA", tabak: "TABAK", polucrevo: "POLUCREVO" };
const TIP_BOJA = { folija: "#0d9488", kesa: "#b45309", spulna: "#7c3aed", tabak: "#1d4ed8", polucrevo: "#0891b2" };
const TIP_BADGE_BG = { folija: "#ccfbf1", kesa: "#fde68a", spulna: "#ede9fe", tabak: "#dbeafe", polucrevo: "#cffafe" };

const LABELE = {
    sirina: "Širina (mm)", duzina: "Dužina (mm)", klapna: "Klapna (mm)", falta: "Falta (mm)",
    takt: "Takt (/min)", ban: "Ban", tipKese: "Tip kese", sirinaMaterijala: "Širina materijala (mm)",
    kolicina: "Količina", skart: "Škart (%)", pakovanje: "Pakovanje", tolerancija: "Tolerancija",
    grafika: "Grafika", transportKg: "Transport (kg)", maxMetara: "Maks. metara", sirinaHilzne: "Širina hilzne (mm)",
    smer: "Smer", rolniPoPaleti: "Rolni po paleti", kutija: "Kutija",
    W: "W (mm)", Da: "Da (mm)", Di: "Di (mm)", C: "C (mm)", G: "G (mm)", T: "T (mm)", D: "D (mm)",
    precnikRolne: "Prečnik rolne (mm)", duzinaRolne: "Dužina rolne (m)", sirinaTrake: "Širina trake (mm)",
    brojTraka: "Broj traka", smerGP: "Smer G/P", dorada: "Dorada", nacinPakovanja: "Način pakovanja",
    rasporedOtpada: "Raspored otpada", imaVar: "Uzdužni var", imaFalta: "Falta / dno", imaKlapna: "Klapna",
    jedinicaUnosa: "Jedinica unosa", stamparija: "Štamparija", masina: "Mašina", strana: "Strana",
    brojBoja: "Broj boja", obimValjka: "Obim valjka (mm)", klise: "Kliše", precnikHilzne: "Prečnik hilzne (mm)",
    smerOdmotavanja: "Smer odmotavanja", tip: "Tip", odnos: "Odnos", razmak: "Razmak (mm)", pozicija: "Pozicija",
    nanos: "Nanos", pokrivenost: "Pokrivenost", susenje: "Sušenje", tipLepka: "Tip lepka", odnosLepka: "Odnos lepka",
    nanosLepka: "Nanos lepka", brojKasiranja: "Broj kaширanja", materijalABC: "Materijal ABC",
    hilzna: "Hilzna (mm)", precnik: "Prečnik (mm)", oznaka: "Oznaka", stampaStrana: "Strana štampe",
    sideA: "Strana A", sideB: "Strana B", materijal: "Materijal", formiranjePreKese: "Formiranje pre kese",
    perforacijaPreKese: "Perforacija pre kese", presavijanje: "Presavijanje", pakovanjeHrana: "Pakovanje za hranu",
    stampaSe: "Štampa se",
};

// Polja koja NE idemo u generički ispis (objekti/nizovi/UI ili se renderuju posebno)
const SKIP = new Set([
    "layers", "stampa", "kasiranje", "lakiranje", "options", "positions", "dizajn", "skicaDizajn",
    "perforacija", "viewMode", "zoomLevel", "formati", "finalRoll", "kpdf", "rezanje", "formatiranje",
    "viseDizajna", "rupe", "naziv", "datum", "datumProizvodnje", "rokIsporuke", "status", "dimenzija",
    "koef_isk", "cena_mas_sat", "marza", "materijalNapomena", "izradaNapomena", "formiranjeNapomena",
    "napomena", "napomene", "faze", "formatiRezim", "formatiStampa", "cena",
]);

function esc(v) { return String(v == null ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
function N(v) { const x = Number(String(v == null ? "" : v).replace(/\s/g, "").replace(",", ".")); return Number.isFinite(x) ? x : null; }
function prazno(v) { return v == null || v === "" || (Array.isArray(v) && !v.length); }
function humanize(k) { return String(k).replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase()); }
function labelOf(k) { return LABELE[k] || humanize(k); }
function fmtVal(v) {
    if (typeof v === "boolean") return v ? "Da" : "Ne";
    const n = N(v);
    if (n != null && String(v).trim() !== "" && !isNaN(n) && /^[\d.,\s]+$/.test(String(v))) return n.toLocaleString("sr-RS");
    return esc(v);
}

function kvGrid(pairs) {
    const items = pairs.filter((p) => !prazno(p[1])).map((p) => `<div class="kv"><div class="k">${esc(p[0])}</div><div class="v">${fmtVal(p[1])}</div></div>`);
    return items.length ? `<div class="grid">${items.join("")}</div>` : "";
}

// generički: sva skalarna, popunjena polja objekta (sem onih u SKIP)
function dumpObjekat(obj) {
    if (!obj || typeof obj !== "object") return [];
    const out = [];
    Object.keys(obj).forEach((k) => {
        if (SKIP.has(k)) return;
        const v = obj[k];
        if (v == null || v === "" || typeof v === "object") return;
        out.push([labelOf(k), v]);
    });
    return out;
}

function sekcija(naslov, sadrzaj) { return sadrzaj ? `<div class="sech">${esc(naslov)}</div>${sadrzaj}` : ""; }

// ── Slojevi / laminat ──
function slojeviTabela(layers) {
    const L = (layers || []).filter((l) => l && (l.vrsta || l.oznaka || l.material || l.debljina));
    if (!L.length) return "";
    let totalG = 0;
    const redovi = L.map((l, i) => {
        const g = N(l.gm2) || N(l.tezina) || N(l.tezinaGm2) || (N(l.debljina) && N(l.koeficijent) ? N(l.debljina) * N(l.koeficijent) : null);
        if (g) totalG += g;
        const vrsta = [l.vrsta || l.material, l.oznaka || l.oznaka_materijala].filter(Boolean).join(" · ") || ("Sloj " + (i + 1));
        return `<tr><td>${i + 1}</td><td><b>${esc(vrsta)}</b></td><td>${esc(l.pod_vrsta || l.podvrsta || "—")}</td><td>${esc(l.proizvodjac || "—")}</td><td class="r">${l.debljina ? esc(l.debljina) : "—"}</td><td class="r">${g ? g.toLocaleString("sr-RS", { maximumFractionDigits: 1 }) : "—"}</td><td class="r">${l.sirina ? esc(l.sirina) : "—"}</td></tr>`;
    }).join("");
    const foot = totalG ? `<tr><td></td><td colspan="4" style="text-align:right;color:#64748b;font-weight:700">Ukupno g/m²</td><td class="r"><b>${totalG.toLocaleString("sr-RS", { maximumFractionDigits: 1 })}</b></td><td></td></tr>` : "";
    return `<table><thead><tr><th>#</th><th>Vrsta · oznaka</th><th>Pod-vrsta</th><th>Proizvođač</th><th class="r">Debljina (µ)</th><th class="r">g/m²</th><th class="r">Širina (mm)</th></tr></thead><tbody>${redovi}${foot}</tbody></table>`;
}

// ── Štampa (parametri + boje) ──
function stampaSekcija(st) {
    if (!st || typeof st !== "object") return "";
    const boje = Array.isArray(st.boje) ? st.boje : [];
    const imaParam = st.brojBoja || st.masina || st.strana || st.stamparija || st.obimValjka || st.klise || st.smerOdmotavanja;
    if (!imaParam && !boje.length && !st.stampaSe) return "";
    const grid = kvGrid([
        ["Broj boja", st.brojBoja], ["Mašina", st.masina], ["Strana štampe", st.strana],
        ["Štamparija", st.stamparija], ["Obim valjka (mm)", st.obimValjka], ["Kliše", st.klise],
        ["Prečnik hilzne (mm)", st.precnikHilzne], ["Smer odmotavanja", st.smerOdmotavanja],
    ]);
    let chips = "";
    if (boje.length) {
        chips = `<div class="boje">${boje.map((b) => {
            const ime = b.naziv || b.ime || b.boja || b.color || b.pantone || "Boja";
            const hex = b.hex || b.rgb || b.color || (/^#/.test(String(b.boja)) ? b.boja : "") || "#cbd5e1";
            const pok = (b.pokrivenost != null && b.pokrivenost !== "") ? (" · " + b.pokrivenost + (/%$/.test(String(b.pokrivenost)) ? "" : "%")) : "";
            return `<span class="chip"><span class="dot" style="background:${esc(hex)}"></span>${esc(ime)}${esc(pok)}</span>`;
        }).join("")}</div>`;
    }
    const nap = st.napomena ? `<div class="note" style="margin-top:7px">${esc(st.napomena)}</div>` : "";
    return grid + chips + nap;
}

// ── Tok proizvodnje: koristi upisane faze, a ako ih nema — izvede redosled iz templejta ──
function izvediFaze(form, tip, d) {
    const faze = ["Materijal"];
    const st = d.stampa || {};
    const imaStampu = !!st.stampaSe || (Array.isArray(st.boje) && st.boje.length > 0) || (N(st.brojBoja) || 0) > 0;
    const layers = (d.layers || []).filter((l) => l && (l.vrsta || l.material || l.oznaka));
    const lak = d.lakiranje || {};
    const imaLak = !!(lak.tip || lak.pokrivenost || lak.nanos || lak.masina);
    if (imaStampu) faze.push("Štampa");
    if (layers.length > 1) faze.push("Kaширanje");
    if (imaLak) faze.push("Lakiranje");
    if (tip === "folija") { if (d.kpdf && d.kpdf.enabled) faze.push("Perforacija"); if (form.formatnaSirina) faze.push("Formiranje"); faze.push("Rezanje"); }
    else if (tip === "kesa") { if (d.formiranjePreKese) faze.push("Formiranje"); if (d.perforacijaPreKese) faze.push("Perforacija"); faze.push("Izrada kese"); }
    else if (tip === "spulna") { faze.push("Rezanje"); faze.push("Izrada špulne"); }
    else if (tip === "tabak") { faze.push("Rezanje na tabake"); }
    else if (tip === "polucrevo") { if (d.perforacija) faze.push("Perforacija"); faze.push("Rezanje"); faze.push("Izrada polucreva"); }
    return faze;
}

// ── jedan A4 list ──
function listHtml(form) {
    const tip = form.type || "folija";
    const d = form[tip] || {};
    const naziv = form.naziv || d.naziv || "(bez naziva)";
    const sifra = form.product_master_id || form.template_id || form.sku || "—";
    const ver = form.template_version || "—";
    const danas = new Date().toLocaleDateString("sr-RS");

    // Osnovni (top-level) podaci
    const rolnasti = (tip === "folija" || tip === "spulna" || tip === "polucrevo"); // kontinualna traka — nema fiksnu dužinu proizvoda
    const osnovniPairs = [["Dimenzija širina (mm)", form.dimenzijaSirina]];
    if (!rolnasti) osnovniPairs.push(["Dimenzija dužina (mm)", form.dimenzijaDuzina]); // dužina ima smisla samo za kesu/tabak
    osnovniPairs.push(
        ["Idealna širina materijala (mm)", form.idealnaSirinaMaterijala],
        ["Formatna širina (mm)", form.formatnaSirina],
        ["Poručena količina", prazno(form.porucenaKolicina) ? "" : (form.porucenaKolicina + " " + (form.jedinicaUnosa || ""))],
        ["Rok isporuke", form.datumIsporuke],
        ["Nedelja isporuke", form.nedeljaIsporuke],
    );
    if (tip === "folija" || tip === "polucrevo") osnovniPairs.push(["Škart matične (%)", form.folijaSkart]);
    const osnovni = kvGrid(osnovniPairs);

    // Specifikacija po tipu (generički, sva popunjena polja)
    const spec = kvGrid(dumpObjekat(d));

    // Rezanje (folija/tabak) — samo jasna polja, bez internih/računatih (rolnaUnosPom, predlogValjkaKasiranja…)
    const rezObj = d.rezanje || {};
    const REZ_FIELDS = [
        ["sirinaTrake", "Širina trake (mm)"], ["sirineTraka", "Širine traka (mm)"], ["brojTraka", "Broj traka"],
        ["precnikRolne", "Prečnik rolne (mm)"], ["precnikHilzne", "Prečnik hilzne (mm)"], ["duzinaRolne", "Dužina rolne (m)"],
        ["kgRolne", "Kg po rolni"], ["palete", "Broj paleta"], ["kolNaPaleti", "Na paleti"],
        ["smerGP", "Smer G/P"], ["dorada", "Dorada"], ["nacinPakovanja", "Način pakovanja"], ["rasporedOtpada", "Raspored otpada"],
    ];
    const rez = kvGrid(REZ_FIELDS.map(([k, l]) => [l, rezObj[k]]));
    // KPDF (folija)
    const kpdf = (d.kpdf && d.kpdf.enabled) ? kvGrid([["Tip", d.kpdf.tip], ["Odnos", d.kpdf.odnos], ["Razmak (mm)", d.kpdf.razmak], ["Širina (mm)", d.kpdf.sirina], ["Pozicija", d.kpdf.pozicija], ["Smer", d.kpdf.smer], ["Napomena", d.kpdf.napomena]]) : "";
    // Finalna rolna (folija)
    const fr = (d.finalRoll && d.finalRoll.enabled) ? kvGrid([["Smer odmotavanja", d.finalRoll.smerOdmotavanja], ["Strana štampe", d.finalRoll.stampaStrana], ["Hilzna (mm)", d.finalRoll.hilzna], ["Prečnik (mm)", d.finalRoll.precnik], ["Dužina (m)", d.finalRoll.duzina], ["Oznaka", d.finalRoll.oznaka]]) : "";
    // Kaширanje
    const kas = kvGrid(dumpObjekat(d.kasiranje));
    // Lakiranje
    const lak = kvGrid(dumpObjekat(d.lakiranje));
    // Opcije (dorada) — kesa.options sa true vrednostima
    let opcije = "";
    if (d.options && typeof d.options === "object") {
        const on = Object.keys(d.options).filter((k) => d.options[k] === true || (d.options[k] && d.options[k] !== "false"));
        if (on.length) opcije = `<div class="boje">${on.map((k) => `<span class="chip">✓ ${esc(humanize(k))}</span>`).join("")}</div>`;
    }

    // Napomene
    const napOp = form.napomene && typeof form.napomene === "object"
        ? Object.keys(form.napomene).filter((k) => form.napomene[k]).map((k) => `<div class="kv"><div class="k">${esc(humanize(k))}</div><div class="v" style="font-weight:500">${esc(form.napomene[k])}</div></div>`).join("")
        : "";
    const napomene = (form.napomena || napOp)
        ? (form.napomena ? `<div class="note">${esc(form.napomena)}</div>` : "") + (napOp ? `<div class="grid" style="margin-top:7px">${napOp}</div>` : "")
        : "";

    // Faze (tok proizvodnje) — upisane ako postoje, inače izvedene iz templejta (uvek se prikazuje)
    const fazeList = (Array.isArray(form.faze) && form.faze.length)
        ? form.faze.map((f) => (typeof f === "string" ? f : (f.naziv || f.tip || ""))).filter(Boolean)
        : izvediFaze(form, tip, d);
    const faze = fazeList.length
        ? `<div class="boje">${fazeList.map((f, i) => `<span class="chip" style="background:#f0fdfa;border-color:#99f6e4">${i + 1}. ${esc(f)}</span>`).join('<span style="align-self:center;color:#94a3b8;font-weight:900;padding:0 1px">→</span>')}</div>`
        : "";

    const boja = TIP_BOJA[tip] || "#0d9488";
    const badgeBg = TIP_BADGE_BG[tip] || "#ccfbf1";

    return `
    <div class="sheet">
      <div class="head" style="border-bottom-color:${boja}">
        <div class="logo">MP</div>
        <div><div class="brand">MAROPACK<small>Tehnički list — templejt</small></div></div>
        <div class="meta">Šifra: <b>${esc(sifra)}</b><br>Verzija: <b>${esc(ver)}</b><br>Datum štampe: <b>${esc(danas)}</b></div>
      </div>
      <div class="title">${esc(naziv)} <span class="badge" style="background:${badgeBg}">${esc(TIP_LABEL[tip] || tip)}</span></div>
      <div class="sub">${form.kupac ? "Kupac: <b>" + esc(form.kupac) + "</b>" : ""}${form.svrha ? (form.kupac ? " · " : "") + "Svrha: " + esc(form.svrha) : ""}</div>
      ${sekcija("Osnovni podaci", osnovni)}
      ${sekcija("Specifikacija — " + (TIP_LABEL[tip] || tip), spec)}
      ${sekcija("Slojevi / struktura (laminat)", slojeviTabela(d.layers))}
      ${sekcija("Štampa", stampaSekcija(d.stampa))}
      ${sekcija("Rezanje / dorada", rez)}
      ${sekcija("KPDF / perforacija", kpdf)}
      ${sekcija("Finalna rolna", fr)}
      ${sekcija("Kaширanje (laminiranje)", kas)}
      ${sekcija("Lakiranje", lak)}
      ${sekcija("Opcije / dorada", opcije)}
      ${sekcija("Tok proizvodnje", faze)}
      ${sekcija("Napomene", napomene)}
      <div class="foot">
        <div class="sign">Pripremio</div>
        <div class="sign">Datum</div>
        <div class="sign">Potpis / overa</div>
      </div>
    </div>`;
}

const CSS = `
  :root{ --ink:#0f172a; --mut:#64748b; --line:#e2e8f0; }
  *{ box-sizing:border-box; }
  body{ margin:0; background:#f1f5f9; font-family:"Segoe UI",system-ui,-apple-system,sans-serif; color:var(--ink); }
  .sheet{ background:#fff; width:210mm; min-height:297mm; margin:0 auto 10mm; padding:12mm 12mm 10mm; box-shadow:0 2px 10px rgba(0,0,0,.08); }
  .head{ display:flex; align-items:flex-start; gap:12px; border-bottom:3px solid #0d9488; padding-bottom:10px; }
  .logo{ width:46px; height:46px; border-radius:11px; background:linear-gradient(135deg,#0d9488,#059669); color:#fff; display:flex; align-items:center; justify-content:center; font-weight:900; font-size:17px; }
  .brand{ font-weight:900; font-size:17px; line-height:1; }
  .brand small{ display:block; font-weight:700; font-size:11px; color:var(--mut); margin-top:3px; letter-spacing:.5px; text-transform:uppercase; }
  .meta{ margin-left:auto; text-align:right; font-size:11px; color:var(--mut); line-height:1.6; }
  .meta b{ color:var(--ink); }
  .title{ margin:9px 0 2px; font-size:18px; font-weight:900; line-height:1.15; }
  .sub{ font-size:12px; color:var(--mut); margin-bottom:4px; }
  .badge{ display:inline-block; border-radius:999px; padding:2px 10px; font-size:11px; font-weight:800; color:#0f172a; vertical-align:middle; margin-left:6px; }
  .sech{ font-size:11.5px; font-weight:900; letter-spacing:.4px; text-transform:uppercase; color:#0f766e; margin:11px 0 5px; border-bottom:1px solid var(--line); padding-bottom:3px; }
  .grid{ display:grid; grid-template-columns:1fr 1fr 1fr 1fr; gap:5px 14px; }
  .kv{ font-size:11.5px; }
  .kv .k{ color:var(--mut); font-size:9.5px; text-transform:uppercase; letter-spacing:.2px; }
  .kv .v{ font-weight:700; }
  table{ width:100%; border-collapse:collapse; font-size:11px; }
  th{ text-align:left; background:#f8fafc; color:var(--mut); font-size:9.5px; text-transform:uppercase; letter-spacing:.2px; padding:4px 7px; border-bottom:1px solid var(--line); }
  td{ padding:4px 7px; border-bottom:1px solid #f1f5f9; }
  td.r,th.r{ text-align:right; }
  .boje{ display:flex; flex-wrap:wrap; gap:6px; margin-top:4px; }
  .chip{ font-size:11.5px; font-weight:700; border:1px solid var(--line); border-radius:7px; padding:3px 9px; display:flex; align-items:center; gap:6px; }
  .dot{ width:11px; height:11px; border-radius:3px; border:1px solid rgba(0,0,0,.15); }
  .note{ font-size:12px; background:#fffbeb; border:1px solid #fde68a; border-radius:8px; padding:9px 11px; color:#78350f; }
  .foot{ margin-top:16px; display:flex; gap:24px; }
  .sign{ flex:1; border-top:1px solid #94a3b8; padding-top:5px; font-size:11px; color:var(--mut); text-align:center; }
  @media print{ body{ background:#fff; } .sheet{ box-shadow:none; margin:0; } @page{ size:A4; margin:0; } }
`;

/**
 * Otvara prozor sa A4 tehničkim listom templejta i šalje na štampu.
 * @param {object} form - ceo objekat templejta (form) iz Template Engine-a
 */
export function stampajTemplejtA4(form) {
    try {
        if (!form || !form.type) { alert("Nema otvorenog templejta za štampu."); return; }
        const html = `<!DOCTYPE html><html lang="sr"><head><meta charset="utf-8"><title>${esc(form.naziv || "Templejt")} — tehnički list</title><style>${CSS}</style></head><body>${listHtml(form)}<script>window.onload=function(){try{var sheet=document.querySelector('.sheet');var pageH=1114;sheet.style.minHeight='0';var h=sheet.scrollHeight;if(h>pageH){document.body.style.zoom=(pageH/h);}else{sheet.style.minHeight='297mm';}}catch(e){}setTimeout(function(){try{window.print();}catch(e){}},300);};<\/script></body></html>`;
        const w = window.open("", "_blank");
        if (!w) { alert("Dozvoli pop-up prozore da bi štampa radila."); return; }
        w.document.open(); w.document.write(html); w.document.close(); w.focus();
    } catch (e) {
        alert("Štampa nije uspela: " + (e && e.message ? e.message : e));
    }
}

export default stampajTemplejtA4;
