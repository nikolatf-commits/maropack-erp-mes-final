import React, { useState } from "react";

// Geometrija trake (web) — ista kao u potvrđenom prototipu
const WEBX0 = 145, WEBX1 = 540, WEBY0 = 258, WEBY1 = 718;

function svgWrap(inner, maxW, vb) {
    return `<svg viewBox="${vb || '0 0 600 760'}" width="100%" style="max-width:${maxW || 560}px;display:block;margin:0 auto;background:#fff">` + inner + `</svg>`;
}

// Rolna (zaobljen desni kraj) + traka pune širine + čeona elipsa + strelica odmotavanja
function rollParts() {
    const fillc = "#e7f0fb", line = "#9db6dd";
    let s = ``;
    s += `<path d="M 85 42 L 462 42 A 78 108 0 0 1 540 150 L 540 718 L 145 718 L 145 258 L 85 258 Z" fill="${fillc}"/>`;
    s += `<path d="M 85 42 L 462 42 A 78 108 0 0 1 540 150 L 540 718 L 145 718 L 145 258" fill="none" stroke="${line}" stroke-width="1.4"/>`;
    s += `<ellipse cx="85" cy="150" rx="60" ry="108" fill="#f2f7fd" stroke="#2b4a80" stroke-width="2"/>`;
    s += `<ellipse cx="85" cy="150" rx="23" ry="40" fill="#fbfdff" stroke="#9db6dd" stroke-width="1.4"/>`;
    s += `<path d="M 145 150 L 188 214 L 145 258 Z" fill="#eef4fc"/>`;
    s += `<line x1="145" y1="118" x2="145" y2="714" stroke="#2b4a80" stroke-width="2"/>`;
    s += `<line x1="92" y1="278" x2="92" y2="548" stroke="#475569" stroke-width="3"/><path d="M 92 562 l -8 -18 l 16 0 z" fill="#475569"/>`;
    return s;
}

// Kote sa BELIM OREOLOM (casing) iza linija i uokvirenim belim okvirom iza broja —
// da ostanu jasno čitljive i kad je preko rolne ubačena šarena slika dizajna.
const DIMC = "#1e3a8a";          // tamnoplava = jači kontrast
const HALO = "#ffffff";
function dimH(x1, x2, y, txt, color) {
    if (Math.abs(x2 - x1) < 2) return '';
    const C = color || DIMC;
    const mx = (x1 + x2) / 2, w = Math.max(30, String(txt).length * 7 + 12);
    const seg = (a, b, cc, dd) => `<line x1="${a}" y1="${b}" x2="${cc}" y2="${dd}" stroke="${HALO}" stroke-width="3.6" stroke-linecap="round" opacity="0.92"/><line x1="${a}" y1="${b}" x2="${cc}" y2="${dd}" stroke="${C}" stroke-width="1.5"/>`;
    return seg(x1, y, x2, y) + seg(x1, y - 5, x1, y + 5) + seg(x2, y - 5, x2, y + 5) +
        `<rect x="${mx - w / 2}" y="${y - 18}" width="${w}" height="15" rx="3.5" fill="#fff" stroke="${C}" stroke-width="0.9" opacity="0.98"/>` +
        `<text x="${mx}" y="${y - 7}" text-anchor="middle" font-size="10.5" font-weight="900" fill="${C}">${txt}</text>`;
}
function dimV(x, y1, y2, txt) {
    if (Math.abs(y2 - y1) < 2) return '';
    const my = (y1 + y2) / 2, w = Math.max(30, String(txt).length * 7 + 12);
    const seg = (a, b, cc, dd) => `<line x1="${a}" y1="${b}" x2="${cc}" y2="${dd}" stroke="${HALO}" stroke-width="3.6" stroke-linecap="round" opacity="0.92"/><line x1="${a}" y1="${b}" x2="${cc}" y2="${dd}" stroke="${DIMC}" stroke-width="1.5"/>`;
    return seg(x, y1, x, y2) + seg(x - 5, y1, x + 5, y1) + seg(x - 5, y2, x + 5, y2) +
        `<rect x="${x + 3}" y="${my - 8}" width="${w}" height="15" rx="3.5" fill="#fff" stroke="${DIMC}" stroke-width="0.9" opacity="0.98"/>` +
        `<text x="${x + 3 + w / 2}" y="${my + 3}" text-anchor="middle" font-size="10.5" font-weight="900" fill="${DIMC}">${txt}</text>`;
}

const num = (v, d) => { const n = Number(String(v ?? '').toString().replace(',', '.')); return isNaN(n) ? (d ?? 0) : n; };
function _perfRupe(t){ var s=String(t==null?"":t); return s==="rupe"||s==="laserska"; }
let _PID = 0; // jedinstven id za SVG pattern (mikro perforacija)

// Prikaz finalne rolne sa dizajnom (slika/URL). PDF zahteva pdf.js (kasnije).
export function RolnaDizajn({ dizajnUrl, rotacija = 0, zrcalo = 1, w, h, sirinaPct = 100, visinaPct = 100, perfXmm = [], perfLinije = null, perfSirinaMm = 0, perfTip = "linija", perfOdVrha = 0, perfOdDna = 0, perfRazmak = 5, perfVisina = 0, perfRaspored = "poravnato", perfOdLeveIvice = 0, perfOdDesneIvice = 0, perfGustina = "standardna", perfVelicinaRupe = 0, perfZone = [], maxWidth = 430 }) {
    const webW = WEBX1 - WEBX0, webH = WEBY1 - WEBY0, cx = (WEBX0 + WEBX1) / 2;
    const uid = "wc" + Math.random().toString(36).slice(2, 8);
    let o = ``;
    if (dizajnUrl) {
        const aspect = (num(w) > 0 && num(h) > 0) ? num(w) / num(h) : 1.4;
        const r = ((Math.round(num(rotacija)) % 360) + 360) % 360;
        const sW = (num(sirinaPct, 100) || 100) / 100, sH = (num(visinaPct, 100) || 100) / 100;
        let IW, IH;
        if (r === 90 || r === 270) { IH = webW * sW; IW = (webW / aspect) * sH; }  // ekran-širina = IH
        else { IW = webW * sW; IH = (webW / aspect) * sH; }                        // ekran-širina = IW
        const onH = (r === 90 || r === 270) ? IW : IH;                 // visina jedne pločice na ekranu
        const slot = Math.max(20, onH);
        const n = Math.max(1, Math.round(webH / slot));
        let tiles = ``;
        for (let i = 0; i < n; i++) {
            const cyT = WEBY0 + slot * (i + 0.5);
            tiles += `<g transform="translate(${cx},${cyT}) rotate(${r}) scale(${num(zrcalo, 1) || 1},1)"><image href="${dizajnUrl}" x="${-IW / 2}" y="${-IH / 2}" width="${IW}" height="${IH}" preserveAspectRatio="none"/></g>`;
        }
        o += `<clipPath id="${uid}"><rect x="${WEBX0}" y="${WEBY0}" width="${webW}" height="${webH}"/></clipPath>`;
        o += `<g clip-path="url(#${uid})">${tiles}</g>`;
    } else {
        o += `<text x="${cx}" y="${(WEBY0 + WEBY1) / 2}" text-anchor="middle" fill="#94a3b8" font-size="14" font-weight="800">nema dizajna</text>`;
    }
    // Perforacija preko dizajna — crta se ISTO kao na levoj skici (PERFORACIJA kotirano):
    // „rupe" = tačke po koloni (razmak PO LINIJI, pada na globalni), „linija" = isprekidana linija.
    // Vertikalni opseg poštuje OD VRHA / OD DNA i VISINU PRIKAZA.
    // Linije dolaze kao perfLinije=[{mm,razmak}], ili fallback na stari perfXmm (jedan razmak).
    const linijeDraw = (Array.isArray(perfLinije) && perfLinije.length)
        ? perfLinije
        : (Array.isArray(perfXmm) ? perfXmm.map((mm) => ({ mm, razmak: perfRazmak })) : []);
    if (linijeDraw.length && num(perfSirinaMm) > 0) {
        const sxp = (WEBX1 - WEBX0) / num(perfSirinaMm);
        const BOJE = ["#8b5cf6", "#2563eb", "#dc2626", "#059669", "#d97706", "#7c3aed"];
        const Hmm = num(perfVisina);
        const syp = Hmm > 0 ? (WEBY1 - WEBY0) / Hmm : 0;
        const yTop = Hmm > 0 ? WEBY0 + num(perfOdVrha) * syp : WEBY0;
        const yBot = Hmm > 0 ? WEBY1 - num(perfOdDna) * syp : WEBY1;
        const rupe = _perfRupe(perfTip);
        // Raspored rupa: smaknute_kolone = svaka druga linija pomerena naniže za pola razmaka;
        // cik_cak = svaki drugi red pomeren ustranu za pola razmaka između linija.
        const smakKol = perfRaspored === 'smaknute_kolone' && rupe;
        const cikCak = perfRaspored === 'cik_cak' && rupe;
        const xsD = linijeDraw.map((L) => WEBX0 + num(L.mm) * sxp).filter((x) => x >= WEBX0 && x <= WEBX1).sort((a, b) => a - b);
        const colStepD = xsD.length > 1 ? (xsD[xsD.length - 1] - xsD[0]) / (xsD.length - 1) : 0;
        const hxD = cikCak ? colStepD / 2 : 0;
        linijeDraw.forEach((L, i) => {
            const x = WEBX0 + num(L.mm) * sxp;
            if (x < WEBX0 || x > WEBX1) return;
            const c = BOJE[i % BOJE.length];
            const gapPx = Hmm > 0 ? Math.max(4, (num(L.razmak) || num(perfRazmak, 5)) * syp) : 10;
            if (rupe) {
                const yoff = (smakKol && (i % 2 === 1)) ? gapPx / 2 : 0;
                let k = 0;
                for (let y = yTop + yoff; y <= yBot + 0.5; y += gapPx) { const cxh = x + ((cikCak && (k % 2 === 1)) ? hxD : 0); o += `<circle cx="${cxh}" cy="${y}" r="2" fill="${c}"/>`; k++; }
                o += `<circle cx="${x}" cy="${yTop + yoff}" r="3" fill="${c}"/>`;
            } else {
                o += `<line x1="${x}" y1="${yTop}" x2="${x}" y2="${yBot}" stroke="${c}" stroke-width="2.5" stroke-dasharray="8 5" opacity="0.95"/>`;
            }
        });
    }
    // MIKRO PERFORACIJA (ZONA) preko dizajna — ista rešetka tačkica kao na levoj skici; podržava VIŠE zona.
    if (String(perfTip) === 'mikro_zona' && num(perfSirinaMm) > 0) {
        const Wz = num(perfSirinaMm);
        const sxz = (WEBX1 - WEBX0) / Wz, syz = (WEBY1 - WEBY0) / (num(perfVisina, 600) || 600);
        const c = "#8b5cf6";
        const gp = perfGustinaParams(perfGustina);
        const step = gp.step;
        const vr = num(perfVelicinaRupe, 0), baseR = step * 0.2;
        const rr = Math.max(0.8, Math.min(vr > 0 ? baseR * (vr / 0.3) : baseR, step * 0.42));
        const zoneD = normZone({ zone: perfZone, odLeveIvice: perfOdLeveIvice, odDesneIvice: perfOdDesneIvice, odVrha: perfOdVrha, odDna: perfOdDna }, Wz);
        zoneD.forEach((z) => {
            const xL = WEBX0 + z.odLeve * sxz, xR = WEBX0 + (z.odLeve + z.sirina) * sxz;
            const yT = WEBY0 + z.odVrha * syz, yB = WEBY1 - z.odDna * syz;
            if (xR > xL + 2 && yB > yT + 2) {
                const pid = 'mpzd' + (_PID++);
                o += `<rect x="${xL}" y="${yT}" width="${xR - xL}" height="${yB - yT}" fill="${c}10" stroke="${c}" stroke-width="1.6" stroke-dasharray="7 4"/>`;
                o += `<defs><pattern id="${pid}" width="${step}" height="${step * 2}" patternUnits="userSpaceOnUse">`
                    + `<circle cx="${step / 2}" cy="${step / 2}" r="${rr}" fill="${c}"/>`
                    + `<circle cx="0" cy="${step * 1.5}" r="${rr}" fill="${c}"/>`
                    + `<circle cx="${step}" cy="${step * 1.5}" r="${rr}" fill="${c}"/>`
                    + `</pattern></defs>`;
                o += `<rect x="${xL}" y="${yT}" width="${xR - xL}" height="${yB - yT}" fill="url(#${pid})"/>`;
            }
        });
    }
    // Puna visina (viewBox 0 0 600 760) — isti prikaz kao perforacijska rolna, da sva tri budu identična.
    return <div dangerouslySetInnerHTML={{ __html: svgWrap(rollParts() + o, maxWidth) }} />;
}

/* ============================ TABAK — raspored tabaka iz matične rolne ============================
   Zajednička SVG-string funkcija koju koriste I templejt (TabakSkica) I nalog
   (NalogLayoutPRO.tabakCrtez) — da crtež bude IDENTIČAN na oba mesta:
   matična rolna → ban tabaka popreko (+ bočni otpad), rez po dužini (korak),
   dizajn (skica štampe) ubačen u svaki tabak (okretanje + zrcalo) i perforacija preko tabaka. */

// Perforacija unutar JEDNOG tabaka (ćelije). Koordinate: (cx0,cy0) gornji-levi ugao, cW×cH px,
// mere u mm: Wmm (širina tabaka) × Lmm (dužina tabaka). Vraća SVG string (sa inline <defs> za zonu).
function perfInCell(P, cx0, cy0, cW, cH, Wmm, Lmm) {
    if (!P || typeof P !== "object") return "";
    const c = "#8b5cf6";
    const sx = cW / Math.max(Wmm, 1), sy = cH / Math.max(Lmm, 1);
    const clampV = (mm) => Math.max(0, Math.min(cH * 0.45, num(mm) * sy));
    const yT = cy0 + clampV(P.odVrha), yB = cy0 + cH - clampV(P.odDna);
    if (yB <= yT + 1) return "";
    if (String(P.tip) === "mikro_zona") {
        const gp = perfGustinaParams(P.gustina), step = gp.step;
        const vr = num(P.velicinaRupe, 0), baseR = step * 0.2;
        const rr = Math.max(0.7, Math.min(vr > 0 ? baseR * (vr / 0.3) : baseR, step * 0.42));
        const zones = normZone(P, Wmm);
        let o = "";
        zones.forEach((z) => {
            const xL = cx0 + z.odLeve * sx, xR = cx0 + (z.odLeve + z.sirina) * sx;
            const zt = cy0 + Math.min(cH * 0.45, z.odVrha * sy), zb = cy0 + cH - Math.min(cH * 0.45, z.odDna * sy);
            if (xR > xL + 1.5 && zb > zt + 1.5) {
                const pid = "tmz" + (_PID++);
                o += `<rect x="${xL}" y="${zt}" width="${xR - xL}" height="${zb - zt}" fill="${c}18" stroke="${c}" stroke-width="1.1" stroke-dasharray="5 3"/>`;
                o += `<defs><pattern id="${pid}" width="${step}" height="${step * 2}" patternUnits="userSpaceOnUse"><circle cx="${step / 2}" cy="${step / 2}" r="${rr}" fill="${c}"/><circle cx="0" cy="${step * 1.5}" r="${rr}" fill="${c}"/><circle cx="${step}" cy="${step * 1.5}" r="${rr}" fill="${c}"/></pattern></defs>`;
                o += `<rect x="${xL}" y="${zt}" width="${xR - xL}" height="${zb - zt}" fill="url(#${pid})"/>`;
            }
        });
        return o;
    }
    const rupe = _perfRupe(P.tip);
    const rupaR = num(P.velicinaRupe) > 0 ? Math.max(1, Math.min((num(P.velicinaRupe) / 2) * sx, 4)) : 1.5;
    const lin = Array.isArray(P.linije) ? P.linije : [];
    let o = "";
    lin.forEach((Lm) => {
        if (Lm == null || String(Lm.poz) === "" || isNaN(parseFloat(Lm.poz))) return;
        const poz = parseFloat(Lm.poz);
        const xmm = Lm.strana === "desna" ? (Wmm - poz) : poz;
        const xx = cx0 + xmm * sx;
        if (xx < cx0 - 0.5 || xx > cx0 + cW + 0.5) return;
        if (rupe) {
            const gap = Math.max(3, (num(Lm.razmak) || num(P.razmakRupa) || 5) * sy);
            for (let y = yT; y <= yB + 0.5; y += gap) o += `<circle cx="${xx}" cy="${y}" r="${rupaR}" fill="${c}"/>`;
        } else {
            o += `<line x1="${xx}" y1="${yT}" x2="${xx}" y2="${yB}" stroke="${c}" stroke-width="1.8" stroke-dasharray="6 4" opacity=".95"/>`;
        }
    });
    if (!lin.length && num(P.kolone || P.brojKolona) > 1) {
        const N = Math.max(2, num(P.kolone || P.brojKolona));
        const oL = num(P.odLeve) || num(P.odLeveIvice) || 10, oR = num(P.odDesne) || num(P.odDesneIvice) || 10;
        const xF = cx0 + oL * sx, xLst = cx0 + cW - oR * sx, st = N > 1 ? (xLst - xF) / (N - 1) : 0;
        for (let i = 0; i < N; i++) { const xx = xF + st * i; o += `<line x1="${xx}" y1="${yT}" x2="${xx}" y2="${yB}" stroke="${c}" stroke-width="1.6" stroke-dasharray="6 4"/>`; }
    }
    return o;
}

// Čista SVG-string funkcija: raspored tabaka + dizajn + perforacija. Vraća ceo <svg>.
export function tabakSkicaSVG(opts) {
    opts = opts || {};
    const W = num(opts.W) || 1, L = num(opts.L) || 1, WM = num(opts.WM) || W;
    const ban = Math.max(1, Math.floor(opts.ban != null ? num(opts.ban) : (WM > 0 && W > 0 ? Math.floor(WM / W) : 1)));
    const otpad = Math.max(0, opts.otpad != null ? num(opts.otpad) : Math.round(WM - ban * W));
    const redova = (opts.redova != null && opts.redova !== "") ? opts.redova : null;
    const dz = opts.dizajn && typeof opts.dizajn === "object" ? opts.dizajn : {};
    const dzUrl = dz.url || dz.slika || "";
    const imaStampu = !!opts.imaStampu && !!dzUrl;
    const perf = opts.perforacija && typeof opts.perforacija === "object" ? opts.perforacija : null;
    const maxWidth = num(opts.maxWidth) || 640;

    const X0 = 60, topY = 64;
    const AVAIL_W = 600, AVAIL_H = 430;
    // JEDNA razmera (mm→px) za OBE ose → crtež je u PRAVOJ razmeri:
    // širina i dužina tabaka su proporcionalne stvarnim dimenzijama (W × L),
    // a širina tabaka je proporcionalna širini matične rolne (WM).
    let sx = AVAIL_W / WM;
    let rowH = L * sx;                      // visina jednog tabaka = dužina × razmera
    let nRows = Math.floor(AVAIL_H / rowH);
    if (nRows < 1) {                        // jedan tabak viši od okvira → smanji razmeru da stane (obe ose ostaju u razmeri)
        sx = Math.min(AVAIL_W / WM, AVAIL_H / L);
        rowH = L * sx;
        nRows = 1;
    }
    nRows = Math.min(6, Math.max(1, nRows));
    const drawW = WM * sx;
    const X1 = X0 + drawW;
    const colW = W * sx, otW = otpad * sx;
    const botY = topY + nRows * rowH;

    const rot = ((Math.round(num(dz.rotacija)) % 360) + 360) % 360;
    const mir = num(dz.zrcalo, 1) === -1 ? -1 : 1;
    const sWp = (num(dz.sirinaPct, 100) || 100) / 100, sHp = (num(dz.visinaPct, 100) || 100) / 100;

    let s = `<rect x="${X0}" y="${topY}" width="${X1 - X0}" height="${nRows * rowH}" fill="#ecfeff" stroke="#0e7490" stroke-width="1.4"/>`;
    let x = X0;
    for (let c2 = 0; c2 < ban; c2++) {
        for (let r = 0; r < nRows; r++) {
            const cy0 = topY + r * rowH;
            s += `<rect x="${x}" y="${cy0}" width="${colW}" height="${rowH}" fill="#cffafe" fill-opacity=".4" stroke="#0891b2" stroke-width="1"/>`;
            if (imaStampu && colW > 10) {
                const cid = "tc" + (_PID++);
                // POPUNI CEO TABAK: na 100% dizajn prekrije punu širinu i visinu tabaka
                // (colW × rowH), proporcije se zadrže, a višak se odseče ("cover" / slice).
                // sWp/sHp < 100% smanjuju dizajn unutar tabaka (centriran).
                const availW = Math.max(2, colW * sWp), availH = Math.max(2, rowH * sHp);
                const IW = (rot === 90 || rot === 270) ? availH : availW;
                const IH = (rot === 90 || rot === 270) ? availW : availH;
                const ccx = x + colW / 2, ccy = cy0 + rowH / 2;
                s += `<clipPath id="${cid}"><rect x="${x}" y="${cy0}" width="${colW}" height="${rowH}"/></clipPath>`;
                s += `<g clip-path="url(#${cid})"><g transform="translate(${ccx},${ccy}) rotate(${rot}) scale(${mir},1)"><image href="${dzUrl}" x="${-IW / 2}" y="${-IH / 2}" width="${IW}" height="${IH}" preserveAspectRatio="xMidYMid slice"/></g></g>`;
            }
            if (perf) s += perfInCell(perf, x, cy0, colW, rowH, W, L);
            // oznaka tabaka: centar ako nema dizajna, u ugao sa belim okvirom ako ima
            if (colW > 18) {
                if (imaStampu) s += `<rect x="${x + 2}" y="${cy0 + 2}" width="22" height="15" rx="3" fill="#fff" opacity=".82"/><text x="${x + 13}" y="${cy0 + 13}" text-anchor="middle" font-size="10" font-weight="900" fill="#0e7490">T${c2 + 1}</text>`;
                else if (r === 1) s += `<text x="${x + colW / 2}" y="${cy0 + rowH / 2 + 4}" text-anchor="middle" font-size="12" font-weight="900" fill="#0e7490">T${c2 + 1}</text>`;
            }
        }
        x += colW;
    }
    if (otW > 1) {
        s += `<rect x="${x}" y="${topY}" width="${otW}" height="${nRows * rowH}" fill="#fee2e2" stroke="#dc2626" stroke-width="1"/>`;
        if (otW > 14) s += `<text x="${x + otW / 2}" y="${topY + nRows * rowH / 2}" text-anchor="middle" font-size="9" font-weight="800" fill="#b91c1c" transform="rotate(-90 ${x + otW / 2} ${topY + nRows * rowH / 2})">OTPAD ${otpad}</text>`;
    }
    for (let r = 1; r < nRows; r++) { const y = topY + r * rowH; s += `<line x1="${X0}" y1="${y}" x2="${X1}" y2="${y}" stroke="#dc2626" stroke-width="1.1" stroke-dasharray="7 4"/>`; }
    const cap = `… rez na svakih ${L} mm (korak)` + (redova != null ? ` · redova ukupno: ${redova}` : "") + (imaStampu ? " · dizajn na tabaku" : "") + (perf ? " · perforacija" : "");
    s += `<text x="${(X0 + X1) / 2}" y="${botY + 24}" text-anchor="middle" font-size="10.5" font-weight="800" fill="#64748b">${cap}</text>`;
    s += dimH(X0, X1, topY - 16, WM + " mm (matična)", "#0e7490");
    if (colW > 24) s += dimH(X0, X0 + colW, topY - 36, W + " mm", "#0891b2");
    s += dimV(X0 - 2, topY, topY + rowH, L + "");
    return `<svg viewBox="0 0 ${Math.round(X1 + 60)} ${Math.round(botY + 40)}" width="100%" style="max-width:${maxWidth}px;display:block;margin:0 auto;background:#fff">${s}</svg>`;
}

// React wrapper za templejt — isti crtež kao na nalogu.
export function TabakSkica(props) {
    return <div dangerouslySetInnerHTML={{ __html: tabakSkicaSVG(props || {}) }} />;
}

/* ============================ POLUCREVO — raspored traka + presek creva ============================
   Zajednička SVG-string funkcija: matična → N ravnih traka (2×širina + falta), svaka traka ima
   centralnu liniju PRESAVIJANJA, spoljne ivice = VAR ili OTVOR, perforacija ogledalo oko presavijanja,
   + presek polucreva ispod. Koristi je i templejt (PolucrevoSkica) i nalog (NalogLayoutPRO). */
export function polucrevoSkicaSVG(opts) {
    opts = opts || {};
    const sir = num(opts.sirina) || 1;
    const falta = opts.imaFalta ? num(opts.falta) : 0;
    const klapna = opts.imaKlapna ? num(opts.klapna) : 0;
    const flat = num(opts.flat) || (2 * sir + falta + klapna);
    const WM = num(opts.WM) || flat;
    const N = Math.max(1, Math.floor(opts.N != null ? num(opts.N) : (WM > 0 && flat > 0 ? Math.floor(WM / flat) : 1)));
    const otpad = Math.max(0, opts.otpad != null ? num(opts.otpad) : Math.round(WM - N * flat));
    const dz = opts.dizajn && typeof opts.dizajn === "object" ? opts.dizajn : {};
    const dzUrl = dz.url || dz.slika || "";
    const imaStampu = !!opts.imaStampu && !!dzUrl;
    const perf = opts.perforacija && typeof opts.perforacija === "object" ? opts.perforacija : null;
    const jeVar = String(opts.suprotnaIvica) === "var" || !!opts.imaVar;
    const maxWidth = num(opts.maxWidth) || 680;

    const X0 = 70, X1 = 690, topY = 58, colsH = 236;
    const sx = (X1 - X0) / WM, colW = flat * sx, otW = otpad * sx;
    const rot = ((Math.round(num(dz.rotacija)) % 360) + 360) % 360;
    const mir = num(dz.zrcalo, 1) === -1 ? -1 : 1;
    const sWp = (num(dz.sirinaPct, 100) || 100) / 100, sHp = (num(dz.visinaPct, 100) || 100) / 100;
    const edgeC = jeVar ? "#dc2626" : "#059669", edgeLbl = jeVar ? "VAR" : "OTVOR";

    let s = `<rect x="${X0}" y="${topY}" width="${X1 - X0}" height="${colsH}" fill="#eff6ff" stroke="#2446b8" stroke-width="1.4"/>`;
    let x = X0;
    for (let c = 0; c < N; c++) {
        s += `<rect x="${x}" y="${topY}" width="${colW}" height="${colsH}" fill="#dbeafe" fill-opacity=".45" stroke="#2446b8" stroke-width="1"/>`;
        // dizajn — ponovljen niz kolone (traku), isečen na kolonu
        if (imaStampu && colW > 10) {
            const cid = "pcd" + (_PID++);
            const baseAR = (num(dz.w) > 0 && num(dz.h) > 0) ? num(dz.w) / num(dz.h) : (colW / 70);
            const IW0 = colW * 0.88 * sWp, IH0 = (IW0 / baseAR) * sHp;
            const IW = (rot === 90 || rot === 270) ? IH0 : IW0, IH = (rot === 90 || rot === 270) ? IW0 : IH0;
            const slot = Math.max(22, (rot === 90 || rot === 270) ? IW0 : IH0);
            const n = Math.max(1, Math.round(colsH / slot));
            s += `<clipPath id="${cid}"><rect x="${x}" y="${topY}" width="${colW}" height="${colsH}"/></clipPath><g clip-path="url(#${cid})">`;
            for (let i = 0; i < n; i++) { const cyT = topY + slot * (i + 0.5); s += `<g transform="translate(${x + colW / 2},${cyT}) rotate(${rot}) scale(${mir},1)"><image href="${dzUrl}" x="${-IW / 2}" y="${-IH / 2}" width="${IW}" height="${IH}" preserveAspectRatio="xMidYMid meet"/></g>`; }
            s += `</g>`;
        }
        // perforacija — ogledalo oko presavijanja (centar trake)
        const foldX = x + colW / 2;
        if (perf) s += _pcPerfCol(perf, x, colW, topY, colsH, flat, foldX);
        // linija presavijanja (centar)
        s += `<line x1="${foldX}" y1="${topY}" x2="${foldX}" y2="${topY + colsH}" stroke="#0e7490" stroke-width="1.8" stroke-dasharray="2 3"/>`;
        // spoljne ivice = var/otvor
        s += `<line x1="${x}" y1="${topY}" x2="${x}" y2="${topY + colsH}" stroke="${edgeC}" stroke-width="2.6"/>`;
        s += `<line x1="${x + colW}" y1="${topY}" x2="${x + colW}" y2="${topY + colsH}" stroke="${edgeC}" stroke-width="2.6"/>`;
        s += `<rect x="${x + 2}" y="${topY + 2}" width="20" height="14" rx="3" fill="#fff" opacity=".82"/><text x="${x + 12}" y="${topY + 12}" text-anchor="middle" font-size="9.5" font-weight="900" fill="#2446b8">T${c + 1}</text>`;
        x += colW;
    }
    if (otW > 1) {
        s += `<rect x="${x}" y="${topY}" width="${otW}" height="${colsH}" fill="#fee2e2" stroke="#dc2626" stroke-width="1"/>`;
        if (otW > 14) s += `<text x="${x + otW / 2}" y="${topY + colsH / 2}" text-anchor="middle" font-size="9" font-weight="800" fill="#b91c1c" transform="rotate(-90 ${x + otW / 2} ${topY + colsH / 2})">OTPAD ${otpad}</text>`;
    }
    // FALTA i KLAPNA kao zasebni (obojeni) pojasevi na PRVOJ ravnoj traci, uz desnu ivicu.
    if ((falta > 0 || klapna > 0) && colW > 8) {
        let zx = X0 + colW;                         // desna ivica prve trake
        if (klapna > 0) {
            const kw = klapna * sx;
            s += `<rect x="${zx - kw}" y="${topY}" width="${kw}" height="${colsH}" fill="#f59e0b" fill-opacity=".40" stroke="#b45309" stroke-width="1"/>`;
            if (kw > 11) s += `<text x="${zx - kw / 2}" y="${topY + colsH / 2}" text-anchor="middle" font-size="9" font-weight="800" fill="#b45309" transform="rotate(-90 ${zx - kw / 2} ${topY + colsH / 2})">KLAPNA ${klapna}</text>`;
            zx -= kw;
        }
        if (falta > 0) {
            const fw = falta * sx;
            s += `<rect x="${zx - fw}" y="${topY}" width="${fw}" height="${colsH}" fill="#10b981" fill-opacity=".34" stroke="#047857" stroke-width="1"/>`;
            if (fw > 11) s += `<text x="${zx - fw / 2}" y="${topY + colsH / 2}" text-anchor="middle" font-size="9" font-weight="800" fill="#047857" transform="rotate(-90 ${zx - fw / 2} ${topY + colsH / 2})">FALTA ${falta}</text>`;
        }
    }
    s += dimH(X0, X1, topY - 16, WM + " mm (matična)", "#2446b8");
    if (colW > 26) s += dimH(X0, X0 + colW, topY - 34, flat + " mm (ravna traka)", "#0891b2");
    // legenda
    const ly = topY + colsH + 18;
    s += `<line x1="${X0}" y1="${ly}" x2="${X0 + 22}" y2="${ly}" stroke="#0e7490" stroke-width="1.8" stroke-dasharray="2 3"/><text x="${X0 + 28}" y="${ly + 4}" font-size="11" font-weight="700" fill="#334155">presavijanje (centar)</text>`;
    s += `<line x1="${X0 + 190}" y1="${ly}" x2="${X0 + 212}" y2="${ly}" stroke="${edgeC}" stroke-width="2.6"/><text x="${X0 + 218}" y="${ly + 4}" font-size="11" font-weight="700" fill="#334155">ivica: ${edgeLbl.toLowerCase()}</text>` + (perf ? `<line x1="${X0 + 330}" y1="${ly}" x2="${X0 + 352}" y2="${ly}" stroke="#8b5cf6" stroke-width="2" stroke-dasharray="6 4"/><text x="${X0 + 358}" y="${ly + 4}" font-size="11" font-weight="700" fill="#334155">perforacija</text>` : "");

    // --- Presek creva (kompaktno, ispod) ---
    const pY = ly + 60, pX0 = 150, pX1 = 610, yT = pY, yB = pY + 56, r = (yB - yT) / 2, midY = (yT + yB) / 2;
    s += `<text x="${(X0 + X1) / 2}" y="${pY - 32}" text-anchor="middle" font-size="11" font-weight="800" fill="#64748b">Presek polucreva (s kraja) — presavijeno u ${sir} mm</text>`;
    s += `<path d="M ${pX0} ${yT} L ${pX1} ${yT} L ${pX1} ${yB} L ${pX0} ${yB} A ${r} ${r} 0 0 1 ${pX0} ${yT} Z" fill="#dbeafe" stroke="#2446b8" stroke-width="2"/>`;
    s += `<line x1="${pX0 + 2}" y1="${midY}" x2="${pX1 - 2}" y2="${midY}" stroke="#60a5fa" stroke-width="1" stroke-dasharray="4 4"/>`;
    s += `<text x="${pX0 - 6}" y="${midY + 3}" text-anchor="middle" font-size="9.5" font-weight="900" fill="#0e7490" transform="rotate(-90 ${pX0 - 6} ${midY})">PRESAVIJANJE</text>`;
    if (jeVar) {
        s += `<rect x="${pX1 - 4}" y="${yT}" width="8" height="${yB - yT}" fill="#dc2626"/>`;
        for (let yy = yT + 6; yy < yB; yy += 10) s += `<line x1="${pX1 - 4}" y1="${yy}" x2="${pX1 + 4}" y2="${yy - 6}" stroke="#fff" stroke-width="1.1"/>`;
        s += `<text x="${pX1 + 12}" y="${midY + 3}" font-size="10.5" font-weight="900" fill="#dc2626" transform="rotate(-90 ${pX1 + 12} ${midY})">VAR</text>`;
    } else {
        s += `<line x1="${pX1}" y1="${yT}" x2="${pX1 + 14}" y2="${yT}" stroke="#059669" stroke-width="2"/><line x1="${pX1}" y1="${yB}" x2="${pX1 + 14}" y2="${yB}" stroke="#059669" stroke-width="2"/>`;
        s += `<text x="${pX1 + 12}" y="${midY + 3}" font-size="10.5" font-weight="900" fill="#059669" transform="rotate(-90 ${pX1 + 12} ${midY})">OTVOR</text>`;
    }
    if (opts.imaFalta && falta > 0) {
        const fx = (pX0 + pX1) / 2;
        s += `<path d="M ${fx - 24} ${yB} L ${fx} ${yB - 18} L ${fx + 24} ${yB}" fill="none" stroke="#b45309" stroke-width="2" stroke-dasharray="5 3"/><text x="${fx}" y="${yB + 16}" text-anchor="middle" font-size="10" font-weight="800" fill="#b45309">FALTA ${falta} mm</text>`;
    }
    s += dimH(pX0, pX1, yT - 12, sir + " mm (polucrevo)", "#2446b8");
    const vbH = pY + 56 + (opts.imaFalta && falta > 0 ? 40 : 24);
    return `<svg viewBox="0 0 760 ${vbH}" width="100%" style="max-width:${maxWidth}px;display:block;margin:0 auto;background:#fff">${s}</svg>`;
}

// Perforacija na jednoj ravnoj traci — ogledalo oko presavijanja (centar). Pozicije "od leve"
// se tumače kao RASTOJANJE OD PRESAVIJANJA (obe polovine se perforiraju zajedno).
function _pcPerfCol(P, cx0, cW, cy0, cH, flatMm, foldX) {
    if (!P || typeof P !== "object") return "";
    const c = "#8b5cf6";
    const sx = cW / Math.max(flatMm, 1);
    const yT = cy0 + Math.min(cH * 0.4, num(P.odVrha) * (cH / Math.max(num(P.visina) || flatMm, 1)));
    const yB = cy0 + cH - Math.min(cH * 0.4, num(P.odDna) * (cH / Math.max(num(P.visina) || flatMm, 1)));
    const yTop = isFinite(yT) ? yT : cy0 + 8, yBot = isFinite(yB) ? yB : cy0 + cH - 8;
    const rupe = _perfRupe(P.tip);
    const rupaR = num(P.velicinaRupe) > 0 ? Math.max(1, Math.min((num(P.velicinaRupe) / 2) * sx, 4)) : 1.5;
    const lin = Array.isArray(P.linije) ? P.linije : [];
    let o = "";
    const drawAt = (xx) => {
        if (xx < cx0 - 0.5 || xx > cx0 + cW + 0.5) return;
        if (rupe) { const gap = Math.max(4, (num(P.razmakRupa) || 5) * (cH / 200)); for (let y = yTop; y <= yBot + 0.5; y += gap) o += `<circle cx="${xx}" cy="${y}" r="${rupaR}" fill="${c}"/>`; }
        else o += `<line x1="${xx}" y1="${yTop}" x2="${xx}" y2="${yBot}" stroke="${c}" stroke-width="1.6" stroke-dasharray="6 4"/>`;
    };
    lin.forEach((L) => {
        if (L == null || String(L.poz) === "" || isNaN(parseFloat(L.poz))) return;
        const poz = parseFloat(L.poz);
        drawAt(foldX - poz * sx);   // leva polovina
        drawAt(foldX + poz * sx);   // desna polovina (ogledalo)
    });
    return o;
}

export function PolucrevoSkica(props) {
    return <div dangerouslySetInnerHTML={{ __html: polucrevoSkicaSVG(props || {}) }} />;
}

// Kotirani prikaz perforacije — iz LISTE LINIJA (svaka: pozicija + strana + opcioni razmak).
// linije = [{ mm (od leve ivice), poz (uneta vrednost), strana ("leva"|"desna"), razmak }]
// Parametri gustine mikro-perforacije (korak rešetke + labela). 3 nivoa + kompatibilnost sa starim.
function perfGustinaParams(gustina) {
    const g = String(gustina || "standardna").toLowerCase();
    if (g === "najgusca" || g === "gusca") return { step: 5, label: "NAJGUŠĆA" };
    if (g === "najredja" || g === "redja") return { step: 13, label: "NAJREĐA" };
    return { step: 8, label: "STANDARDNA" };
}
// Normalizuje mikro-zone u niz {odLeve, sirina, odVrha, odDna}.
// Novi format: cfg.zone = [{odLeve, sirina, odVrha, odDna}] (od vrha/dna po zoni; prazno → globalno).
// Stari (jedna zona): izvedeno iz odLeveIvice/odDesneIvice + globalni odVrha/odDna.
export function normZone(cfg, Wmm) {
    cfg = cfg || {};
    const nz = (v) => { const n = Number(String(v == null ? "" : v).replace(",", ".")); return Number.isFinite(n) ? n : 0; };
    const gv = nz(cfg.odVrha), gd = nz(cfg.odDna);
    if (Array.isArray(cfg.zone) && cfg.zone.length) {
        return cfg.zone.map((z) => {
            z = z || {};
            const ov = (z.odVrha === "" || z.odVrha == null) ? gv : nz(z.odVrha);
            const od = (z.odDna === "" || z.odDna == null) ? gd : nz(z.odDna);
            return { odLeve: nz(z.odLeve), sirina: nz(z.sirina), odVrha: ov, odDna: od };
        });
    }
    const oL = nz(cfg.odLeveIvice), oR = nz(cfg.odDesneIvice);
    return [{ odLeve: oL, sirina: Math.max(0, (Number(Wmm) || 0) - oL - oR), odVrha: gv, odDna: gd }];
}
export function PerforacijaCrtez({ tip = "linija", odVrha = 50, odDna = 50, sirina = 270, visina = 600, razmakRupa = 5, linije = [], odLeveIvice = 0, odDesneIvice = 0, gustina = "standardna", velicinaRupe = 0, raspored = "poravnato", zone = [], maxWidth = 430 }) {
    const odV = num(odVrha), odD = num(odDna);
    const Wmm = num(sirina, 270) || 270, Hmm = num(visina, 600) || 600, gGlob = num(razmakRupa, 5) || 5;
    const sx = (WEBX1 - WEBX0) / Wmm, sy = (WEBY1 - WEBY0) / Hmm;
    const yTop = WEBY0 + odV * sy, yBot = WEBY1 - odD * sy;

    // ── MIKRO PERFORACIJA (ZONA): popuni traku između leve i desne ivice
    //    tačkicama u SMAKNUTIM redovima (drugi red pomeren za pola koraka).
    //    Gustina „gušća" = sitnije/gušće, „ređa" = krupnije/ređe.
    if (tip === 'mikro_zona') {
        const c = "#8b5cf6";
        const gp = perfGustinaParams(gustina);
        const step = gp.step;             // korak rešetke (px) — gušće/ređe po izboru gustine
        // Veličina tačkice prati „Veličinu rupe" (mm): veća rupa → krupnija tačkica.
        const vr = num(velicinaRupe, 0);
        const baseR = step * 0.2;
        const r = Math.max(0.8, Math.min(vr > 0 ? baseR * (vr / 0.3) : baseR, step * 0.42));
        // VIŠE ZONA: zone = [{odLeve, sirina, odVrha, odDna}]. Fallback: jedna zona iz odLeveIvice/odDesneIvice.
        const zone_ = normZone({ zone, odLeveIvice, odDesneIvice, odVrha: odV, odDna: odD }, Wmm);
        let s = rollParts();
        const rupaTxt = vr > 0 ? ` · Ø ${vr} mm` : '';
        s += `<text x="${(WEBX0 + WEBX1) / 2}" y="${WEBY0 - (zone_.length > 1 ? 54 : 24)}" text-anchor="middle" font-size="12" font-weight="900" fill="${c}" stroke="#fff" stroke-width="3" paint-order="stroke">MIKRO PERFORACIJA · ${gp.label}${rupaTxt}${zone_.length > 1 ? ' · ' + zone_.length + ' zone' : ''}</text>`;
        zone_.forEach((z, i) => {
            const xL = WEBX0 + z.odLeve * sx, xR = WEBX0 + (z.odLeve + z.sirina) * sx;
            const yT = WEBY0 + z.odVrha * sy, yB = WEBY1 - z.odDna * sy;
            if (xR > xL + 2 && yB > yT + 2) {
                const pid = 'mpz' + (_PID++);
                s += `<rect x="${xL}" y="${yT}" width="${xR - xL}" height="${yB - yT}" fill="${c}10" stroke="${c}" stroke-width="1.6" stroke-dasharray="7 4"/>`;
                s += `<defs><pattern id="${pid}" width="${step}" height="${step * 2}" patternUnits="userSpaceOnUse">`
                    + `<circle cx="${step / 2}" cy="${step / 2}" r="${r}" fill="${c}"/>`
                    + `<circle cx="0" cy="${step * 1.5}" r="${r}" fill="${c}"/>`
                    + `<circle cx="${step}" cy="${step * 1.5}" r="${r}" fill="${c}"/>`
                    + `</pattern></defs>`;
                s += `<rect x="${xL}" y="${yT}" width="${xR - xL}" height="${yB - yT}" fill="url(#${pid})"/>`;
                if (zone_.length > 1) s += `<text x="${(xL + xR) / 2}" y="${yT + 14}" text-anchor="middle" font-size="11" font-weight="900" fill="${c}" stroke="#fff" stroke-width="3" paint-order="stroke">Z${i + 1}</text>`;
                // kote: od leve + OD DESNE (gore, do ivica trake), širina zone (ispod), od vrha/od dna (bočno)
                const lane = WEBY0 - 8 - (i % 3) * 14;
                if (z.odLeve > 0) s += dimH(WEBX0, xL, lane, z.odLeve + ' mm', c);
                const odDesneZ = Math.max(0, Wmm - z.odLeve - z.sirina);     // od desne ivice = traka − od leve − zona
                if (odDesneZ > 0) s += dimH(xR, WEBX1, lane, Math.round(odDesneZ) + ' mm', c);
                s += dimH(xL, xR, WEBY1 + 20 + (i % 3) * 16, 'zona ' + Math.round(z.sirina) + ' mm', c);
                if (z.odVrha > 0) s += dimV(xL - 10, WEBY0, yT, z.odVrha + '');
                if (z.odDna > 0) s += dimV(xL - 10, yB, WEBY1, z.odDna + '');
                // ŠIRINA TRAKE — jednom, ispod svih zona (puna širina od ivice do ivice)
                if (i === 0) s += dimH(WEBX0, WEBX1, WEBY1 + 20 + (Math.min(zone_.length, 3)) * 16 + 10, 'širina trake ' + Math.round(Wmm) + ' mm', '#334155');
            } else {
                s += `<text x="${(WEBX0 + WEBX1) / 2}" y="${WEBY0 + 20 + i * 18}" text-anchor="middle" font-size="11.5" font-weight="800" fill="#b91c1c" stroke="#fff" stroke-width="3" paint-order="stroke">Z${i + 1}: zona van rolne — proveri mere</text>`;
            }
        });
        return <div dangerouslySetInnerHTML={{ __html: svgWrap(s, maxWidth, '0 0 600 760') }} />;
    }
    const BOJE = ["#8b5cf6", "#2563eb", "#dc2626", "#059669", "#d97706", "#7c3aed"];
    const lin = (Array.isArray(linije) ? linije : []).filter((L) => L && !isNaN(parseFloat(L.mm)));
    let o = ``, brL = 0, brD = 0;
    // 1) Pripremi sve linije (x, strana, boja, pozicija, ID) — ID po redosledu unosa (L1,L2,… / D1,D2,…)
    const items = lin.map((L, i) => {
        const x = WEBX0 + num(L.mm) * sx;
        const gore = L.strana !== "desna";
        const poz = (L.poz != null && L.poz !== "") ? L.poz : Math.round(gore ? num(L.mm) : (Wmm - num(L.mm)));
        return { x, gore, c: BOJE[i % BOJE.length], poz, razmak: num(L.razmak), id: (gore ? 'L' + (++brL) : 'D' + (++brD)) };
    }).filter((it) => it.x >= WEBX0 && it.x <= WEBX1);

    // Raspored rupa: „smaknute_kolone" = svaka druga linija pomerena naniže za pola razmaka;
    // „cik_cak" = svaki drugi red pomeren ustranu za pola razmaka između linija.
    const smakKol = raspored === 'smaknute_kolone' && _perfRupe(tip);
    const cikCak = raspored === 'cik_cak' && _perfRupe(tip);
    // Prečnik rupe (mm) → poluprečnik u px (vodoravna razmera), ograničen da ostane vidljiv i da se ne spoji.
    const _vrMm = num(velicinaRupe, 0);
    const rupaR = _vrMm > 0 ? Math.max(1.3, Math.min((_vrMm / 2) * sx, 7)) : 2;
    const xsAll = items.map((it) => it.x).sort((a, b) => a - b);
    const colStep = xsAll.length > 1 ? (xsAll[xsAll.length - 1] - xsAll[0]) / (xsAll.length - 1) : 0;
    const hx = cikCak ? colStep / 2 : 0;
    const yoffOf = (idx, gap) => (smakKol && (idx % 2 === 1)) ? (gap * sy / 2) : 0;

    // 2) Perforacija (tačke za „rupe", isprekidana linija za mikroperforaciju) + tačka na kraju
    items.forEach((it, idx) => {
        const gap = it.razmak || gGlob;
        const yoff = yoffOf(idx, gap);
        if (_perfRupe(tip)) { let k = 0; for (let y = yTop + yoff; y <= yBot + 0.5; y += gap * sy) { const cx = it.x + ((cikCak && (k % 2 === 1)) ? hx : 0); o += `<circle cx="${cx}" cy="${y}" r="${rupaR}" fill="${it.c}"/>`; k++; } }
        else { o += `<line x1="${it.x}" y1="${yTop}" x2="${it.x}" y2="${yBot}" stroke="${it.c}" stroke-width="2.5" stroke-dasharray="8 5"/>`; }
        o += `<circle cx="${it.x}" cy="${it.gore ? (yTop + yoff) : yBot}" r="3.2" fill="${it.c}"/>`;
    });

    // 2b) RAZMAK IZMEĐU RUPA — kotiran: mala vertikalna kota između prve dve rupe svake linije.
    if (_perfRupe(tip)) {
        const xs = items.map((it) => it.x).sort((a, b) => a - b);
        const nearRight = (x) => xs.some((o2) => o2 > x + 0.5 && o2 - x < 44);
        items.forEach((it, idx) => {
            const gap = it.razmak || gGlob;
            const yoff = yoffOf(idx, gap);
            const yA = yTop + yoff, yB = yTop + yoff + gap * sy;
            const side = nearRight(it.x) ? -1 : 1, lx = it.x + 12 * side;
            o += `<line x1="${it.x}" y1="${yA}" x2="${lx}" y2="${yA}" stroke="${it.c}" stroke-width="0.9"/>`;
            o += `<line x1="${it.x}" y1="${yB}" x2="${lx}" y2="${yB}" stroke="${it.c}" stroke-width="0.9"/>`;
            o += `<line x1="${lx}" y1="${yA}" x2="${lx}" y2="${yB}" stroke="${it.c}" stroke-width="1.2"/>`;
            const tx = lx + 4 * side, anc = side > 0 ? 'start' : 'end';
            o += `<text x="${tx}" y="${(yA + yB) / 2 + 3}" text-anchor="${anc}" font-size="9" font-weight="800" fill="${it.c}" stroke="#fff" stroke-width="2.4" paint-order="stroke">${gap} mm</text>`;
        });
    }

    // 3) Oznake L1/L2… uz tačku — RAZMAKNUTE po visini kad su rupe blizu (bez horizontalnog preklapanja)
    const MINX = 30, TSTEP = 12;
    const tops = items.filter((it) => it.gore).sort((a, b) => a.x - b.x);
    const bots = items.filter((it) => !it.gore).sort((a, b) => a.x - b.x);
    const stag = (arr) => { let lastX = -1e9, lvl = 0; arr.forEach((it) => { lvl = (it.x - lastX < MINX) ? lvl + 1 : 0; it.lvl = lvl; lastX = it.x; }); };
    stag(tops); stag(bots);
    tops.forEach((it) => { o += `<text x="${it.x}" y="${yTop - 7 - it.lvl * TSTEP}" text-anchor="middle" font-size="10.5" font-weight="900" fill="${it.c}" stroke="#fff" stroke-width="2.6" paint-order="stroke">${it.id}</text>`; });
    bots.forEach((it) => { o += `<text x="${it.x}" y="${yBot + 16 + it.lvl * TSTEP}" text-anchor="middle" font-size="10.5" font-weight="900" fill="${it.c}" stroke="#fff" stroke-width="2.6" paint-order="stroke">${it.id}</text>`; });

    // 4) Kote pozicija — svaka na SVOJOJ „lestvici": gornje iznad trake, donje ispod. Nema preklapanja.
    const LANE = 17;
    const laneTopY = (k) => WEBY0 - 16 - k * LANE;
    const laneBotY = (k) => WEBY1 + 16 + k * LANE;
    const conn = (x, ya, yb, c) => `<line x1="${x}" y1="${ya}" x2="${x}" y2="${yb}" stroke="${HALO}" stroke-width="3" opacity="0.9"/><line x1="${x}" y1="${ya}" x2="${x}" y2="${yb}" stroke="${c}" stroke-width="0.9" stroke-dasharray="3 3"/>`;
    tops.forEach((it, k) => {
        const ly = laneTopY(k);
        o += conn(it.x, ly, yTop, it.c);
        o += dimH(WEBX0, it.x, ly, it.poz + ' mm', it.c);
    });
    bots.forEach((it, k) => {
        const ly = laneBotY(k);
        o += conn(it.x, yBot, ly, it.c);
        o += dimH(it.x, WEBX1, ly, it.poz + ' mm', it.c);
    });

    o += dimV(WEBX0 + 14, WEBY0, yTop, odV + ' mm');
    o += dimV(WEBX0 + 14, yBot, WEBY1, odD + ' mm');

    // 5) Dinamički viewBox — da se lestvice kota uvek vide (crtež se proširi gore/dole po potrebi)
    const minY = tops.length ? (laneTopY(tops.length - 1) - 20) : 0;
    const maxY = bots.length ? (laneBotY(bots.length - 1) + 12) : 760;
    const vbY = Math.min(0, minY), vbH = Math.max(760, maxY) - vbY;
    return <div dangerouslySetInnerHTML={{ __html: svgWrap(rollParts() + o, maxWidth, `0 ${vbY} 600 ${vbH}`) }} />;
}

export default { RolnaDizajn, PerforacijaCrtez };

// ---- Upload dizajna: JPEG / PNG / PDF -> slika (data URL) ----
function ensurePdfJs() {
    if (typeof window !== "undefined" && window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    return new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";
        s.onload = () => {
            try { window.pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js"; } catch (e) { }
            resolve(window.pdfjsLib);
        };
        s.onerror = () => reject(new Error("pdf.js nije mogao da se učita"));
        document.head.appendChild(s);
    });
}

// Pretvori uploadovani fajl u sliku (data URL). PDF -> prva strana; slika -> downscale JPEG.
export async function fileToDizajnDataURL(file) {
    const isPdf = (file.type && file.type.includes("pdf")) || /\.pdf$/i.test(file.name || "");
    if (isPdf) {
        const pdfjs = await ensurePdfJs();
        const buf = await file.arrayBuffer();
        const pdf = await pdfjs.getDocument({ data: buf }).promise;
        const page = await pdf.getPage(1);
        const base = page.getViewport({ scale: 1 });
        const scale = Math.min(2, 1400 / base.width);
        const vp = page.getViewport({ scale });
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(vp.width); canvas.height = Math.round(vp.height);
        await page.render({ canvasContext: canvas.getContext("2d"), viewport: vp }).promise;
        return { url: canvas.toDataURL("image/png"), w: canvas.width, h: canvas.height };
    }
    const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
    const img = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = dataUrl; });
    const maxW = 1400, sc = Math.min(1, maxW / (img.width || maxW));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round((img.width || maxW) * sc); canvas.height = Math.round((img.height || maxW) * sc);
    canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
    return { url: canvas.toDataURL("image/jpeg", 0.85), w: canvas.width, h: canvas.height };
}

const _ebtn = { border: "1px solid #cbd5e1", background: "#fff", borderRadius: 8, padding: "6px 10px", fontWeight: 800, cursor: "pointer", fontSize: 13 };
const _lab = { display: "block", fontSize: 11, fontWeight: 900, color: "#64748b", textTransform: "uppercase", letterSpacing: ".4px", margin: "0 0 4px" };
const _inp = { width: "100%", padding: 7, border: "1px solid #cbd5e1", borderRadius: 8, fontSize: 14, fontWeight: 700 };

// Editor za templejt: upload dizajna + rotacija/zrcalo + živi prikaz rolne
export function RolnaDizajnEditor({ value = {}, onChange, hidePreview = false, faze = [], perfRot = null, perfMir = null }) {
    const [busy, setBusy] = useState(false);
    const v = value || {};
    const set = (patch) => onChange && onChange({ ...v, ...patch });
    // Orijentacija NA ŠTAMPI = FINALNA ROLNA (koju korisnik podešava — ovde ili u perforaciji)
    // OKRENUTA po fazama (svaki prolaz posle štampe = 180°). Prikaz je automatski.
    const _flip = flipInfoIzFaza(faze);
    const _baseRot = (perfRot != null && perfRot !== "") ? Number(perfRot) : (Number(v.rotacija) || 0);
    const _baseMir = (perfMir != null && perfMir !== "") ? Number(perfMir) : (Number(v.zrcalo) || 1);
    const _manDeg = (v.stampaManualDeg === 0 || v.stampaManualDeg) ? Number(v.stampaManualDeg) : null;
    const _effDeg = _manDeg != null ? _manDeg : _flip.deg;
    const _mirFlag = v.stampaManualMir != null ? v.stampaManualMir : false;
    const _rucno = _manDeg != null || v.stampaManualMir != null;
    const _sDeg = (((_baseRot + _effDeg) % 360) + 360) % 360;
    const _sMir = _baseMir * (_mirFlag ? -1 : 1);
    const _tgl = (on) => ({ ..._ebtn, background: on ? "#1d4ed8" : "#fff", color: on ? "#fff" : "#334155", borderColor: on ? "#1d4ed8" : "#cbd5e1" });
    const onFile = async (e) => {
        const f = e.target.files && e.target.files[0]; if (!f) return;
        setBusy(true);
        try { const d = await fileToDizajnDataURL(f); set({ url: d.url, naziv: f.name, w: d.w, h: d.h }); }
        catch (err) { alert("Greška pri učitavanju dizajna: " + (err && err.message || err)); }
        setBusy(false);
    };
    return (
        <div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 10 }}>
                <input type="file" accept="image/jpeg,image/png,application/pdf" onChange={onFile} />
                <button type="button" style={_ebtn} onClick={() => set({ rotacija: (((v.rotacija || 0) + 270) % 360) })}>↺ −90°</button>
                <button type="button" style={_ebtn} onClick={() => set({ rotacija: (((v.rotacija || 0) + 90) % 360) })}>↻ +90°</button>
                <button type="button" style={_ebtn} onClick={() => set({ zrcalo: (v.zrcalo === -1 ? 1 : -1) })}>⇆ Zrcalo</button>
                {v.url && <button type="button" style={{ ..._ebtn, color: "#b91c1c" }} onClick={() => set({ url: "", naziv: "" })}>Ukloni</button>}
                {busy && <span style={{ fontSize: 12, color: "#64748b" }}>Učitavam…</span>}
                {v.naziv && !busy && <span style={{ fontSize: 12, color: "#64748b" }}>{v.naziv}</span>}
            </div>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 10 }}>
                <div style={{ minWidth: 110 }}><label style={_lab}>Širina (%)</label><input style={_inp} type="number" value={v.sirinaPct ?? 100} onChange={(e) => set({ sirinaPct: e.target.value })} /></div>
                <div style={{ minWidth: 110 }}><label style={_lab}>Visina (%)</label><input style={_inp} type="number" value={v.visinaPct ?? 100} onChange={(e) => set({ visinaPct: e.target.value })} /></div>
                <div style={{ alignSelf: "end" }}><button type="button" style={_ebtn} onClick={() => set({ sirinaPct: 100, visinaPct: 100 })}>Puna širina</button></div>
            </div>
            {!hidePreview && (
                <div style={{ fontSize: 11, fontWeight: 900, color: "#7c3aed", letterSpacing: ".3px", marginBottom: 4 }}>
                    🖨️ DIZAJN NA ŠTAMPI (automatski){_flip.imaStampa ? (_effDeg % 360 === 0 ? " — isto kao finalna" : " — okrenuto 180°") : ""}{_sMir < 0 ? " · ogledalo" : ""}{_flip.imaStampa ? " · " + _flip.flips + (_flip.flips === 1 ? " okret" : " okreta") + " posle štampe" : ""}
                </div>
            )}
            {!hidePreview && <RolnaDizajn dizajnUrl={v.url} w={v.w} h={v.h} rotacija={_sDeg} zrcalo={_sMir} sirinaPct={v.sirinaPct ?? 100} visinaPct={v.visinaPct ?? 100} maxWidth={676} />}
            {!hidePreview && v.url && _flip.imaStampa && (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8, alignItems: "center" }}>
                    <span style={{ fontSize: 11, fontWeight: 800, color: "#64748b" }}>Ručna korekcija štampe:</span>
                    <button type="button" style={_tgl(!_rucno)} onClick={() => set({ stampaManualDeg: null, stampaManualMir: null })}>Auto</button>
                    <button type="button" style={_ebtn} onClick={() => set({ stampaManualDeg: (_effDeg % 360 === 0 ? 180 : 0) })}>↻ 180°</button>
                    <button type="button" style={_tgl(_sMir < 0)} onClick={() => set({ stampaManualMir: !_mirFlag })}>⇆ Ogledalo</button>
                    {_rucno && <span style={{ fontSize: 10.5, fontWeight: 800, color: "#b45309" }}>✎ ručno</span>}
                </div>
            )}
            {!hidePreview && v.url && (
                <div style={{ marginTop: 12 }}>
                    <div style={{ fontSize: 11, fontWeight: 900, color: "#1d4ed8", letterSpacing: ".3px", marginBottom: 4 }}>ORIGINALNA SLIKA — PUNA VELIČINA (kote sa slike)</div>
                    <img src={v.url} alt="originalni dizajn" style={{ display: "block", width: "100%", maxHeight: 560, objectFit: "contain", border: "1px solid #e2e8f0", borderRadius: 8, background: "#fff" }} />
                    <div style={{ fontSize: 11, color: "#94a3b8", marginTop: 4 }}>Ovo je tvoja slika u originalnoj razmeri — sve crvene kote/oznake sa nje se vide jasno. Ide i kao poseban prilog na nalogu.</div>
                </div>
            )}
        </div>
    );
}

// Editor za templejt: parametri perforacije + živi kotirani crtež
// nema=true -> perforacije nema: sakriva se crtež perforacije i njegova polja,
// ostaje SAMO prikaz "Dizajn na finalnoj rolni".
// Okreti dizajna između FINALNE ROLNE i ŠTAMPE: svaki prolaz (faza) POSLE štampe okrene
// web 180°. Paran zbir → na štampi isto kao finalna rolna; neparan → 180°.
export function flipInfoIzFaza(faze) {
    const F = Array.isArray(faze) ? faze : [];
    const norm = (s) => String(s || "").toLowerCase();
    const idx = F.findIndex((f) => /\u0161tamp|stamp/.test(norm(f)));
    let flips = 0;
    if (idx >= 0) flips = F.slice(idx + 1).filter((f) => !/materijal/.test(norm(f))).length;
    return { flips, deg: (flips % 2) * 180, imaStampa: idx >= 0 };
}

export function PerforacijaEditor({ value = {}, onChange, dizajn, nema = false, faze = [] }) {
    const v = { tip: "linija", odVrha: 50, odDna: 50, sirina: 270, visina: 600, razmakRupa: 5, linije: null, pozLeve: "", pozDesne: "", odLeveIvice: 20, odDesneIvice: 20, gustina: "standardna", velicinaRupe: "", raspored: "poravnato", ...(value || {}) };
    const jeZona = v.tip === "mikro_zona";
    const sirinaN = Number(v.sirina) || 0;

    // LINIJE perforacije — nov model. Ako nema `linije`, konvertuj stari format (pozLeve/pozDesne).
    let linije = Array.isArray(v.linije) ? v.linije : null;
    if (!linije) {
        const pL = String(v.pozLeve || "").split(/[,;\s]+/).map((x) => parseFloat(x)).filter((x) => !isNaN(x));
        const pR = String(v.pozDesne || "").split(/[,;\s]+/).map((x) => parseFloat(x)).filter((x) => !isNaN(x));
        linije = [...pL.map((p) => ({ poz: p, strana: "leva", razmak: "" })), ...pR.map((p) => ({ poz: p, strana: "desna", razmak: "" }))];
        if (!linije.length) linije = [{ poz: "", strana: "leva", razmak: "" }];
    }

    const set = (k, val) => onChange && onChange({ ...v, [k]: val });
    // Upis linija + izvedeni stari formati (pozLeve/pozDesne/kolone) radi kompatibilnosti (nalog i sl.)
    const commit = (next) => {
        const pL = next.filter((l) => l.strana !== "desna" && String(l.poz) !== "").map((l) => l.poz);
        const pR = next.filter((l) => l.strana === "desna" && String(l.poz) !== "").map((l) => l.poz);
        onChange && onChange({ ...v, linije: next, pozLeve: pL.join(","), pozDesne: pR.join(","), kolone: next.length });
    };
    const setLinija = (i, patch) => commit(linije.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
    const addLinija = () => commit([...linije, { poz: "", strana: "leva", razmak: "" }]);
    const delLinija = (i) => commit(linije.length > 1 ? linije.filter((_, idx) => idx !== i) : [{ poz: "", strana: "leva", razmak: "" }]);

    // ── MIKRO ZONE (više zona) — svaka: od leve ivice + širina zone + (od vrha/od dna po zoni).
    // Gustina i veličina rupe su zajedničke (globalne). Fallback na staru jednu zonu (odLeveIvice/odDesneIvice).
    const zonaDefault = () => ({ odLeve: "", sirina: "", odVrha: v.odVrha ?? 50, odDna: v.odDna ?? 50 });
    const zoneArr = (Array.isArray(v.zone) && v.zone.length)
        ? v.zone
        : [{ odLeve: (v.odLeveIvice ?? 20), sirina: (Math.max(0, (num(sirinaN) || 0) - num(v.odLeveIvice) - num(v.odDesneIvice)) || ""), odVrha: (v.odVrha ?? 50), odDna: (v.odDna ?? 50) }];
    const setZona = (i, patch) => set("zone", zoneArr.map((z, idx) => (idx === i ? { ...z, ...patch } : z)));
    const addZona = () => set("zone", [...zoneArr, zonaDefault()]);
    const delZona = (i) => set("zone", zoneArr.length > 1 ? zoneArr.filter((_, idx) => idx !== i) : zoneArr);

    // perfLinije za crtanje: {mm (od leve ivice), poz, strana, razmak(efektivni)}
    const perfLinije = linije
        .filter((l) => String(l.poz) !== "" && !isNaN(parseFloat(l.poz)))
        .map((l) => {
            const poz = parseFloat(l.poz);
            const mm = l.strana === "desna" ? (sirinaN - poz) : poz;
            const razmak = (String(l.razmak) === "" || l.razmak == null) ? "" : Number(l.razmak);
            return { mm, poz, strana: l.strana, razmak };
        });
    const imaPoz = perfLinije.length > 0;

    const F = (label, key, type) => (
        <div><label style={_lab}>{label}</label>
            {type === "select"
                ? <select style={_inp} value={v.tip} onChange={(e) => set("tip", e.target.value)}><option value="linija">Mikroperforacija (linija)</option><option value="rupe">Pojedinačne rupe</option><option value="mikro_zona">Mikro perforacija (zona)</option><option value="laserska">Laserska perforacija</option></select>
                : <input style={_inp} type="number" value={v[key]} onChange={(e) => set(key, e.target.value)} />}
        </div>
    );

    // Orijentacija FINALNE ROLNE (ručno) + izvedena orijentacija NA ŠTAMPI (automatski iz faza).
    const finalDeg = v.dizajnRotacija ?? (dizajn && dizajn.rotacija) ?? 0;
    const finalMir = v.dizajnZrcalo ?? (dizajn && dizajn.zrcalo) ?? 1;
    const flipInfo = flipInfoIzFaza(faze);
    const manualDeg = (v.stampaManualDeg === 0 || v.stampaManualDeg) ? Number(v.stampaManualDeg) : null;
    const stampaRucno = manualDeg != null || v.stampaManualMir != null;
    const effDeg = manualDeg != null ? manualDeg : flipInfo.deg;
    const stampaMirFlag = v.stampaManualMir != null ? v.stampaManualMir : false;
    const stampaDeg = (finalDeg + effDeg) % 360;
    const stampaMir = finalMir * (stampaMirFlag ? -1 : 1);
    const imaDizajn = !!(dizajn && dizajn.url);
    const _tglBtn = (on) => ({ ..._ebtn, padding: "3px 8px", background: on ? "#1d4ed8" : "#fff", color: on ? "#fff" : "#334155", borderColor: on ? "#1d4ed8" : "#cbd5e1" });

    // Prikaz "Dizajn na finalnoj rolni" — deljen (bez perforacije kada je nema=true)
    const dizajnBlok = (
        <div style={{ flex: nema ? "1 1 280px" : "1 1 280px", minWidth: 260 }}>
            <div style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 4, flexWrap: "wrap" }}>
                <span style={{ fontSize: 11, fontWeight: 900, color: "#1d4ed8" }}>DIZAJN NA FINALNOJ ROLNI</span>
                <button type="button" style={{ ..._ebtn, padding: "3px 8px" }} onClick={() => set("dizajnRotacija", ((finalDeg + 270) % 360))}>↺</button>
                <button type="button" style={{ ..._ebtn, padding: "3px 8px" }} onClick={() => set("dizajnRotacija", ((finalDeg + 90) % 360))}>↻</button>
                <button type="button" title="Ogledalo (levo-desno)" style={_tglBtn(finalMir < 0)} onClick={() => set("dizajnZrcalo", (finalMir < 0 ? 1 : -1))}>⇆ Ogledalo</button>
            </div>
            <RolnaDizajn dizajnUrl={dizajn && dizajn.url} w={dizajn && dizajn.w} h={dizajn && dizajn.h}
                rotacija={finalDeg} zrcalo={finalMir}
                sirinaPct={(dizajn && dizajn.sirinaPct) ?? 100} visinaPct={(dizajn && dizajn.visinaPct) ?? 100}
                perfSirinaMm={(!nema && (imaPoz || v.tip === 'mikro_zona')) ? sirinaN : 0}
                perfLinije={(!nema && imaPoz) ? perfLinije : []}
                perfTip={v.tip} perfOdVrha={v.odVrha} perfOdDna={v.odDna} perfRazmak={v.razmakRupa} perfVisina={v.visina}
                perfRaspored={v.raspored}
                perfOdLeveIvice={v.odLeveIvice} perfOdDesneIvice={v.odDesneIvice} perfGustina={v.gustina} perfVelicinaRupe={v.velicinaRupe}
                perfZone={jeZona ? zoneArr : []}
                maxWidth={676} />
            {!(dizajn && dizajn.url) && <div style={{ fontSize: 11, color: "#94a3b8", marginTop: 4 }}>Dizajn se učitava u sekciji Štampa.</div>}
        </div>
    );

    const stampaBlok = null;   // v: bez zasebne „treće rolne" — okretanje se primenjuje na samom nalogu za štampu

    // Nema perforacije -> prikaži samo dizajn na finalnoj rolni
    if (nema) {
        return (
            <div>
                <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "flex-start" }}>
                    {dizajnBlok}
                    {stampaBlok}
                </div>
            </div>
        );
    }

    return (
        <div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(130px,1fr))", gap: 10, marginBottom: 12 }}>
                {F("Tip", "tip", "select")}
                {jeZona ? <>
                    <div><label style={_lab}>Gustina</label>
                        <select style={_inp} value={["najgusca", "standardna", "najredja"].includes(v.gustina) ? v.gustina : (v.gustina === "gusca" ? "najgusca" : (v.gustina === "redja" ? "najredja" : "standardna"))} onChange={(e) => set("gustina", e.target.value)}>
                            <option value="standardna">Standardna</option>
                            <option value="najredja">Najređa</option>
                            <option value="najgusca">Najgušća</option>
                        </select>
                    </div>
                    {F("Veličina rupe (mm)", "velicinaRupe")}
                    {F("Širina trake (mm)", "sirina")}
                    {F("Visina prikaza (mm)", "visina")}
                </> : <>
                    {F("Od vrha (mm)", "odVrha")}
                    {F("Od dna (mm)", "odDna")}
                    {F("Širina trake (mm)", "sirina")}
                    {F("Visina prikaza (mm)", "visina")}
                    {F("Razmak rupa — podrazumevano (mm)", "razmakRupa")}
                    {_perfRupe(v.tip) && F("Veličina rupe Ø (mm)", "velicinaRupe")}
                    {_perfRupe(v.tip) && <div><label style={_lab}>Raspored rupa</label>
                        <select style={_inp} value={v.raspored || "poravnato"} onChange={(e) => set("raspored", e.target.value)}>
                            <option value="poravnato">Poravnato</option>
                            <option value="smaknute_kolone">Smaknute kolone</option>
                            <option value="cik_cak">Cik-cak redovi</option>
                        </select>
                    </div>}
                </>}
            </div>

            {/* ZONE MIKRO PERFORACIJE — svaka zona: od leve ivice + širina + (od vrha/od dna po zoni).
                Gustina i veličina rupe su zajedničke za sve zone (gore u gridu). */}
            {jeZona && <div style={{ border: "1px solid #e2e8f0", borderRadius: 10, padding: 10, marginBottom: 12, background: "#faf5ff" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                    <span style={{ fontSize: 11, fontWeight: 900, color: "#8b5cf6", letterSpacing: ".3px" }}>ZONE PERFORACIJE ({zoneArr.length})</span>
                    <button type="button" style={{ ..._ebtn, background: "#8b5cf6", color: "#fff", borderColor: "#8b5cf6" }} onClick={addZona}>+ Dodaj zonu</button>
                    <span style={{ fontSize: 11, color: "#94a3b8" }}>Od vrha/od dna ostavi prazno = cela visina rolne</span>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "28px 1fr 1fr 1fr 1fr 1fr 34px", gap: 6, alignItems: "center", fontSize: 9.5, fontWeight: 800, color: "#64748b", textTransform: "uppercase", marginBottom: 4 }}>
                    <div>#</div><div>Od leve (mm)</div><div>Širina zone (mm)</div><div>Od desne (mm)</div><div>Od vrha (mm)</div><div>Od dna (mm)</div><div></div>
                </div>
                {zoneArr.map((z, i) => {
                    // „Od desne" se izvodi iz širine trake: traka − od leve − širina zone.
                    // Kad korisnik upiše „od desne", širina zone se sama preračuna (traka − od leve − od desne).
                    const trakaW = num(v.sirina);
                    const odDesneVal = trakaW > 0 ? Math.max(0, trakaW - num(z.odLeve) - num(z.sirina)) : 0;
                    return (
                    <div key={i} style={{ display: "grid", gridTemplateColumns: "28px 1fr 1fr 1fr 1fr 1fr 34px", gap: 6, alignItems: "center", marginBottom: 6 }}>
                        <div style={{ fontSize: 12, fontWeight: 900, color: "#8b5cf6", textAlign: "center" }}>Z{i + 1}</div>
                        <input style={_inp} type="number" value={z.odLeve} placeholder="npr. 40" onChange={(e) => setZona(i, { odLeve: e.target.value })} />
                        <input style={_inp} type="number" value={z.sirina} placeholder="npr. 260" onChange={(e) => setZona(i, { sirina: e.target.value })} />
                        <input style={_inp} type="number" value={trakaW > 0 ? (odDesneVal || "") : ""} placeholder={trakaW > 0 ? "npr. 40" : "unesi širinu trake"} disabled={trakaW <= 0} onChange={(e) => setZona(i, { sirina: Math.max(0, trakaW - num(z.odLeve) - num(e.target.value)) })} />
                        <input style={_inp} type="number" value={z.odVrha} placeholder="npr. 50" onChange={(e) => setZona(i, { odVrha: e.target.value })} />
                        <input style={_inp} type="number" value={z.odDna} placeholder="npr. 50" onChange={(e) => setZona(i, { odDna: e.target.value })} />
                        <button type="button" title="Obriši zonu" style={{ ..._ebtn, color: "#b91c1c", borderColor: "#fecaca", padding: "7px 0" }} onClick={() => delZona(i)}>✕</button>
                    </div>
                    );
                })}
            </div>}

            {/* LINIJE PERFORACIJE — svaka linija: pozicija + strana + (opcioni) razmak.
                Ne prikazuje se za zonsku mikro perforaciju (ona popunjava celu zonu). */}
            {!jeZona && <div style={{ border: "1px solid #e2e8f0", borderRadius: 10, padding: 10, marginBottom: 12, background: "#faf5ff" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                    <span style={{ fontSize: 11, fontWeight: 900, color: "#8b5cf6", letterSpacing: ".3px" }}>LINIJE PERFORACIJE ({linije.length})</span>
                    <button type="button" style={{ ..._ebtn, background: "#8b5cf6", color: "#fff", borderColor: "#8b5cf6" }} onClick={addLinija}>+ Dodaj liniju</button>
                    <span style={{ fontSize: 11, color: "#94a3b8" }}>Razmak ostavi prazan = koristi podrazumevani ({num(v.razmakRupa, 5)} mm)</span>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "28px 1.2fr 1fr 1fr 34px", gap: 6, alignItems: "center", fontSize: 9.5, fontWeight: 800, color: "#64748b", textTransform: "uppercase", marginBottom: 4 }}>
                    <div>#</div><div>Pozicija (mm)</div><div>Od ivice</div><div>Razmak rupa (mm)</div><div></div>
                </div>
                {linije.map((l, i) => (
                    <div key={i} style={{ display: "grid", gridTemplateColumns: "28px 1.2fr 1fr 1fr 34px", gap: 6, alignItems: "center", marginBottom: 6 }}>
                        <div style={{ fontSize: 12, fontWeight: 900, color: "#8b5cf6", textAlign: "center" }}>{i + 1}</div>
                        <input style={_inp} type="number" value={l.poz} placeholder="npr. 50" onChange={(e) => setLinija(i, { poz: e.target.value })} />
                        <select style={_inp} value={l.strana || "leva"} onChange={(e) => setLinija(i, { strana: e.target.value })}>
                            <option value="leva">od leve</option>
                            <option value="desna">od desne</option>
                        </select>
                        <input style={_inp} type="number" value={l.razmak} placeholder={"podr. " + num(v.razmakRupa, 5)} onChange={(e) => setLinija(i, { razmak: e.target.value })} />
                        <button type="button" title="Obriši liniju" style={{ ..._ebtn, color: "#b91c1c", borderColor: "#fecaca", padding: "7px 0" }} onClick={() => delLinija(i)}>✕</button>
                    </div>
                ))}
            </div>}

            <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "flex-start" }}>
                <div style={{ flex: "1 1 280px", minWidth: 260 }}>
                    <div style={{ fontSize: 11, fontWeight: 900, color: "#8b5cf6", marginBottom: 4 }}>{jeZona ? "MIKRO PERFORACIJA (zona)" : "PERFORACIJA (kotirano)" + (imaPoz ? " — " + perfLinije.length + " linija" : " — unesi bar jednu liniju")}</div>
                    <PerforacijaCrtez tip={v.tip} odVrha={v.odVrha} odDna={v.odDna} sirina={v.sirina} visina={v.visina} razmakRupa={v.razmakRupa} linije={perfLinije} odLeveIvice={v.odLeveIvice} odDesneIvice={v.odDesneIvice} gustina={v.gustina} velicinaRupe={v.velicinaRupe} raspored={v.raspored} zone={jeZona ? zoneArr : []} maxWidth={676} />
                </div>
                {dizajnBlok}
                {stampaBlok}
            </div>
        </div>
    );
}

/* ============================================================================
   MONTAŽA — više dizajna na jednoj rolni (folija)
   trake (s leva na desno) = [{ sirina, dizajnIdx }], dizajni = [{ url, naziv, w, h }]
   Fotomarker i QR su DEO slike dizajna — ne crtaju se posebno.
   ========================================================================== */
let _MID = 0;
function escM(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
function svgWrapM(inner, maxW, vw, vh) {
    return `<svg viewBox="0 0 ${vw} ${vh}" width="100%" style="max-width:${maxW || 760}px;display:block;margin:0 auto;background:#fff">` + inner + `</svg>`;
}
export function montazaSvgStr(dizajni, trake, maxWidth) {
    dizajni = Array.isArray(dizajni) ? dizajni : [];
    const lanes = (Array.isArray(trake) ? trake : []).filter((t) => t && num(t.sirina) > 0);
    const VW = 840, VH = 300, X0 = 40, X1 = 740, topY = 54, botY = 232, H = 232 - 54;
    if (!lanes.length) {
        return svgWrapM(`<rect x="${X0}" y="${topY}" width="${X1 - X0}" height="${H}" fill="#f8fafc" stroke="#cbd5e1" stroke-dasharray="6 4"/><text x="${(X0 + X1) / 2}" y="${(topY + botY) / 2}" text-anchor="middle" font-size="14" font-weight="800" fill="#94a3b8">Dodaj trake (širina + dizajn)</text>`, maxWidth, VW, VH);
    }
    const totalMm = lanes.reduce((s, t) => s + num(t.sirina), 0) || 1;
    const scale = (X1 - X0) / totalMm;
    let o = `<rect x="${X0}" y="${topY}" width="${X1 - X0}" height="${H}" fill="#f8fafc" stroke="#1e3a8a" stroke-width="1.3"/>`;
    let x = X0;
    lanes.forEach((ln, i) => {
        const wPx = num(ln.sirina) * scale;
        const d = dizajni[num(ln.dizajnIdx)] || dizajni[0] || null;
        const uid = "mz" + (_MID++);
        o += `<rect x="${x}" y="${topY}" width="${wPx}" height="${H}" fill="#ffffff"/>`;
        if (d && d.url) {
            const aspect = (num(d.w) > 0 && num(d.h) > 0) ? (num(d.w) / num(d.h)) : 1.6;
            const tileH = Math.max(16, wPx / aspect);
            o += `<clipPath id="${uid}"><rect x="${x}" y="${topY}" width="${wPx}" height="${H}"/></clipPath>`;
            o += `<g clip-path="url(#${uid})">`;
            for (let ty = topY; ty < botY - 1; ty += tileH) o += `<image href="${d.url}" x="${x}" y="${ty}" width="${wPx}" height="${tileH}" preserveAspectRatio="xMidYMid meet"/>`;
            o += `</g>`;
        } else {
            o += `<text x="${x + wPx / 2}" y="${(topY + botY) / 2}" text-anchor="middle" font-size="10" font-weight="800" fill="#94a3b8">(bez slike)</text>`;
        }
        const naz = (d && d.naziv) ? d.naziv : ("Traka " + (i + 1));
        o += `<text x="${x + wPx / 2}" y="${topY + 14}" text-anchor="middle" font-size="10.5" font-weight="900" fill="#0f172a" stroke="#fff" stroke-width="2.8" paint-order="stroke">${escM(naz)}</text>`;
        if (i < lanes.length - 1) o += `<line x1="${x + wPx}" y1="${topY - 6}" x2="${x + wPx}" y2="${botY + 6}" stroke="#dc2626" stroke-width="1.4" stroke-dasharray="5 4"/>`;
        o += `<line x1="${x}" y1="${botY + 16}" x2="${x + wPx}" y2="${botY + 16}" stroke="#334155"/><line x1="${x}" y1="${botY + 12}" x2="${x}" y2="${botY + 20}" stroke="#334155"/><line x1="${x + wPx}" y1="${botY + 12}" x2="${x + wPx}" y2="${botY + 20}" stroke="#334155"/>`;
        o += `<text x="${x + wPx / 2}" y="${botY + 30}" text-anchor="middle" font-size="10" font-weight="800" fill="#334155">${num(ln.sirina)} mm</text>`;
        x += wPx;
    });
    o += `<line x1="${X0}" y1="${topY - 18}" x2="${X1}" y2="${topY - 18}" stroke="#1d4ed8"/><line x1="${X0}" y1="${topY - 22}" x2="${X0}" y2="${topY - 14}" stroke="#1d4ed8"/><line x1="${X1}" y1="${topY - 22}" x2="${X1}" y2="${topY - 14}" stroke="#1d4ed8"/>`;
    o += `<rect x="${(X0 + X1) / 2 - 92}" y="${topY - 28}" width="184" height="16" rx="4" fill="#fff" stroke="#1d4ed8"/><text x="${(X0 + X1) / 2}" y="${topY - 16}" text-anchor="middle" font-size="10.5" font-weight="900" fill="#1d4ed8">Širina materijala ${Math.round(totalMm)} mm</text>`;
    o += `<line x1="${X1 + 18}" y1="${topY}" x2="${X1 + 18}" y2="${botY - 10}" stroke="#7c3aed" stroke-width="2"/><path d="M${X1 + 18} ${botY} l-6 -12 h12 Z" fill="#7c3aed"/>`;
    o += `<text x="${X1 + 32}" y="${(topY + botY) / 2}" font-size="9" font-weight="800" fill="#7c3aed" transform="rotate(90 ${X1 + 32} ${(topY + botY) / 2})" text-anchor="middle">SMER ODMOTAVANJA</text>`;
    return svgWrapM(o, maxWidth, VW, VH);
}

export function MontazaCrtez({ dizajni = [], trake = [], maxWidth = 760 }) {
    return <div dangerouslySetInnerHTML={{ __html: montazaSvgStr(dizajni, trake, maxWidth) }} />;
}

export function ViseDizajnaEditor({ value = {}, onChange }) {
    const v = { enabled: false, dizajni: [], trake: [], ...(value || {}) };
    const [busy, setBusy] = useState(-1);
    const set = (patch) => onChange && onChange({ ...v, ...patch });
    const dizajni = Array.isArray(v.dizajni) ? v.dizajni : [];
    const trake = Array.isArray(v.trake) ? v.trake : [];

    const setDizajn = (i, patch) => set({ dizajni: dizajni.map((d, idx) => (idx === i ? { ...d, ...patch } : d)) });
    const addDizajn = () => { if (dizajni.length >= 4) return; set({ dizajni: [...dizajni, { url: "", naziv: "" }] }); };
    const delDizajn = (i) => {
        const nd = dizajni.filter((_, idx) => idx !== i);
        const nt = trake.map((t) => { let di = num(t.dizajnIdx); if (di === i) di = 0; else if (di > i) di = di - 1; return { ...t, dizajnIdx: di }; });
        set({ dizajni: nd, trake: nt });
    };
    const onFileDiz = async (i, e) => {
        const f = e.target.files && e.target.files[0]; if (!f) return;
        setBusy(i);
        try { const d = await fileToDizajnDataURL(f); setDizajn(i, { url: d.url, w: d.w, h: d.h, naziv: (dizajni[i] && dizajni[i].naziv) || f.name }); }
        catch (err) { alert("Greška pri učitavanju dizajna: " + (err && err.message || err)); }
        setBusy(-1);
    };

    const setTraka = (i, patch) => set({ trake: trake.map((t, idx) => (idx === i ? { ...t, ...patch } : t)) });
    const addTraka = () => set({ trake: [...trake, { sirina: "", dizajnIdx: 0 }] });
    const delTraka = (i) => set({ trake: trake.filter((_, idx) => idx !== i) });
    const ukupno = trake.reduce((s, t) => s + num(t.sirina), 0);

    return (
        <div style={{ border: "1px solid #e2e8f0", borderRadius: 10, padding: 12, background: "#f8fafc", marginTop: 12 }}>
            <label style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 900, fontSize: 13, color: "#1d4ed8", cursor: "pointer", marginBottom: v.enabled ? 12 : 0 }}>
                <input type="checkbox" checked={!!v.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
                Više dizajna na rolni (montaža)
            </label>
            {v.enabled && <>
                <div style={{ marginBottom: 12 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                        <span style={{ fontSize: 11, fontWeight: 900, color: "#1d4ed8" }}>DIZAJNI ({dizajni.length}/4)</span>
                        <button type="button" style={{ ..._ebtn, background: "#1d4ed8", color: "#fff", borderColor: "#1d4ed8", opacity: dizajni.length >= 4 ? 0.5 : 1 }} disabled={dizajni.length >= 4} onClick={addDizajn}>+ Dodaj dizajn</button>
                    </div>
                    {dizajni.map((d, i) => (
                        <div key={i} style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 6, flexWrap: "wrap", background: "#fff", border: "1px solid #e2e8f0", borderRadius: 8, padding: 6 }}>
                            <span style={{ fontWeight: 900, color: "#1d4ed8", minWidth: 18, textAlign: "center" }}>{i + 1}</span>
                            <input style={{ ..._inp, maxWidth: 160 }} placeholder="naziv (npr. Santis)" value={d.naziv || ""} onChange={(e) => setDizajn(i, { naziv: e.target.value })} />
                            <input type="file" accept="image/jpeg,image/png,application/pdf" onChange={(e) => onFileDiz(i, e)} />
                            {busy === i && <span style={{ fontSize: 12, color: "#64748b" }}>Učitavam…</span>}
                            {d.url && <img src={d.url} alt="" style={{ height: 30, border: "1px solid #e2e8f0", borderRadius: 4 }} />}
                            <button type="button" title="Obriši dizajn" style={{ ..._ebtn, color: "#b91c1c", marginLeft: "auto" }} onClick={() => delDizajn(i)}>✕</button>
                        </div>
                    ))}
                    {!dizajni.length && <div style={{ fontSize: 12, color: "#94a3b8" }}>Dodaj bar jedan dizajn (slika već sadrži fotomarker i QR).</div>}
                </div>

                <div style={{ marginBottom: 12 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                        <span style={{ fontSize: 11, fontWeight: 900, color: "#7c3aed" }}>RASPORED TRAKA ({trake.length}) — s leva na desno</span>
                        <button type="button" style={{ ..._ebtn, background: "#7c3aed", color: "#fff", borderColor: "#7c3aed" }} onClick={addTraka}>+ Dodaj traku</button>
                    </div>
                    {trake.map((t, i) => (
                        <div key={i} style={{ display: "grid", gridTemplateColumns: "28px 1fr 1.5fr 34px", gap: 6, alignItems: "center", marginBottom: 6 }}>
                            <div style={{ fontWeight: 900, color: "#7c3aed", textAlign: "center" }}>{i + 1}</div>
                            <input style={_inp} type="number" placeholder="širina mm" value={t.sirina} onChange={(e) => setTraka(i, { sirina: e.target.value })} />
                            <select style={_inp} value={num(t.dizajnIdx)} onChange={(e) => setTraka(i, { dizajnIdx: Number(e.target.value) })}>
                                {dizajni.length ? dizajni.map((d, di) => <option key={di} value={di}>{d.naziv || ("Dizajn " + (di + 1))}</option>) : <option value={0}>(prvo dodaj dizajn)</option>}
                            </select>
                            <button type="button" title="Obriši traku" style={{ ..._ebtn, color: "#b91c1c", padding: "7px 0" }} onClick={() => delTraka(i)}>✕</button>
                        </div>
                    ))}
                    {!trake.length && <div style={{ fontSize: 12, color: "#94a3b8" }}>Dodaj trake s leva na desno (širina + koji dizajn).</div>}
                    <div style={{ fontSize: 12, fontWeight: 800, marginTop: 4, color: ukupno ? "#0f766e" : "#94a3b8" }}>Ukupna širina traka: {ukupno || 0} mm</div>
                </div>

                <div style={{ fontSize: 11, fontWeight: 900, color: "#1d4ed8", marginBottom: 4 }}>MONTAŽA (pregled)</div>
                <MontazaCrtez dizajni={dizajni} trake={trake} maxWidth={760} />
            </>}
        </div>
    );
}
