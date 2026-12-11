// Scoring engine: marker matching, biomarker / health area / system scoring, the cancer
// composite, client CSV parsing and cohort stats. Pure functions with no React, shared by the
// workbench views (App.jsx, VersionCompare.jsx). Moved out of App.jsx unchanged (UNI-955).
import { MARKER_NAMES, MARKER_IDS } from "./data/markers.js";
import { C } from "./theme.js";

// ─── System / process / marker mapping ───────────────────────────────────────
// Biomarkers are matched by MYCO ID. Any known spelling of a marker (MYSCI database names,
// science-team synonyms, older lab-export short names) resolves to its ID, so an association and a client's measurement match
// whenever they name the same ID, however each is spelled. Names with no known ID fall back to a
// case/punctuation-insensitive name match.
export const normName = n => (n ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
// Spelling key for MARKER_IDS; keeps % and # so "Basophils" != "Basophils%".
// Must match spelling_key() in scripts/build_associations.py.
export const markerKey = n => (n ?? "").toLowerCase().replace(/[^a-z0-9%#]/g, "");
// MYCO ID for a marker name, or undefined when the name isn't in any MYCO ID list.
export const markerId = name => MARKER_IDS[markerKey(name)];
// Database spelling for a marker name (the name itself when it has no MYCO ID).
export const dbMarkerName = name => MARKER_NAMES[markerId(name)] ?? name;

export const markerIndexCache = new WeakMap();
// Resolve an association name to the key a client's measurement is stored under: exact name,
// then the same MYCO ID, then (only among names with no ID) a case/punctuation-insensitive match.
export function findMarkerKey(markers, name) {
    if (name in markers) return name;
    let idx = markerIndexCache.get(markers);
    if (!idx) {
        idx = { byId: new Map(), byName: new Map() };
        for (const k of Object.keys(markers)) {
            const id = markerId(k);
            if (id) { if (!idx.byId.has(id)) idx.byId.set(id, k); }
            else if (!idx.byName.has(normName(k))) idx.byName.set(normName(k), k);
        }
        markerIndexCache.set(markers, idx);
    }
    const id = markerId(name);
    return (id && idx.byId.get(id)) ?? idx.byName.get(normName(name));
}
export function findMarker(markers, name) {
    const k = findMarkerKey(markers, name);
    return k === undefined ? undefined : markers[k];
}
// True when two association/measure names refer to the same biomarker.
export function sameMarker(a, b) {
    const ia = markerId(a), ib = markerId(b);
    return ia && ib ? ia === ib : normName(a) === normName(b);
}
// Rename a system's biomarkers to their database spelling, carrying levels / PMIDs along.
// Keeps saved or imported associations (and weight keys built from them) on one spelling.
export function withDbMarkerNames(sys) {
    const rekey = obj => obj && Object.fromEntries(Object.entries(obj).map(([k, v]) => {
        const i = k.indexOf("::");
        return [i < 0 ? k : `${k.slice(0, i)}::${dbMarkerName(k.slice(i + 2))}`, v];
    }));
    return {
        ...sys,
        processes: Object.fromEntries(Object.entries(sys.processes).map(([p, bms]) => [p, [...new Set(bms.map(dbMarkerName))]])),
        ...(sys.levels ? { levels: rekey(sys.levels) } : {}),
        ...(sys.pmids ? { pmids: rekey(sys.pmids) } : {}),
    };
}

export const CANCER_HEALTH_SYSTEMS = [
    { id: "tier1", label: "Tier 1 — Systemic Environment",  shortLabel: "Tier 1", weight: 1,
      systems: ["cancer_metabolic_dysfunction", "cancer_inflammation", "cancer_oxidative_stress"] },
    { id: "tier2", label: "Tier 2 — Transitional Biology",        shortLabel: "Tier 2", weight: 2,
      systems: ["cancer_cell_proliferation", "cancer_immune_system_evasion"] },
    { id: "tier3", label: "Tier 3 — Tumour-Associated Biology",   shortLabel: "Tier 3", weight: 3,
      systems: ["cancer_angiogenesis", "cancer_matrix_remodelling", "cancer_metastasis"] },
];

// Cancer-specific Cancer Score cut-offs, approved 2026-07-27 (Executive Summary & Sign-Off:
// Cancer Scoring Model) — diverges from the general 91/70/69 scale used for tier/system
// display elsewhere in the app.
export const CANCER_CLASSIFICATIONS = [
    { min: 85, max: 100, label: "Green",  color: C.teal },
    { min: 70, max: 84,  label: "Yellow", color: C.fair },
    { min: 0,  max: 69,  label: "Red",    color: C.critical },
];


export const DEFAULT_BIO_ENTRY = { weight: 1, color: "red", ref: "" };
export const DEFAULT_PROC_ENTRY = { weight: 1, color: "red", ref: "" };

export const DEFAULT_PARAMS = { cutoff: 0.5, greenPct: 0.05, curve: "linear", yellowWeight: 2.0, redWeight: 4.0 };

// ─── Scoring ──────────────────────────────────────────────────────────────────
export function calcZone(v, lo, hi, gp = 0.05) {
    const rng = hi - lo, gL = lo + gp * rng, gH = hi - gp * rng;
    const yL = lo - gp * rng, yH = hi + gp * rng;
    if (v >= gL && v <= gH) return "green";
    if (v >= yL && v <= yH) return "yellow";
    return "red";
}


export function procZone(score) {
    if (score === null) return null;
    const f = Math.floor(score);
    if (f >= 91) return "green";
    if (f >= 70) return "yellow";
    return "red";
}

export function scoreBM(v, lo, hi, cutoff = 0.5, gp = 0.05, curve = "linear", level = "both") {
    const rng = hi - lo; if (rng <= 0) return null;
    const gL = lo + gp * rng, gH = hi - gp * rng;
    if (v >= gL && v <= gH) return 100;
    if (level === "high" && v < gL) return 100;  // only high impacts — being low has no association
    if (level === "low"  && v > gH) return 100;  // only low impacts — being high has no association
    const greenRng = gH - gL;
    const dist = v > gH ? (v - gH) / greenRng : (gL - v) / greenRng;
    const t = Math.max(0, Math.min(1, dist / cutoff));
    let s = curve === "linear" ? 100 * (1 - t)
        : Math.max(0, 100 * (1 - Math.log2(1 + t)));
    return Math.max(0, Math.min(100, s));
}


// Colour for process/system scores using the defined zone thresholds
export function procColour(s) {
    if (s == null) return C.textFaint;
    const f = Math.floor(s);
    if (f >= 91) return C.teal;
    if (f >= 70) return C.fair;
    return C.critical;
}

// Cancer Tier 1/2/3 scores use the same green/yellow/red cutoffs as every other score
export function cancerHealthSystemColour(s) {
    return procColour(s);
}

export function wavg(pairs) {
    const tw = pairs.reduce((s, [, w]) => s + w, 0);
    return tw ? pairs.reduce((s, [v, w]) => s + v * w, 0) / tw : 0;
}

// effectiveWeight: if the biomarker has an explicit entry and its colour/level
// conditions are met, apply the manual weight (overrides global colour multiplier).
// If no explicit entry exists, fall back to the global colour multiplier.
export function effectiveWeight(entry, hasEntry, zone, status, yellowW, redW, level = "both") {
    if (!hasEntry) {
        const zm = zone === "yellow" ? yellowW : zone === "red" ? redW : 1.0;
        return zm;
    }
    const w = typeof entry === "object" ? entry.weight : entry;
    const color = typeof entry === "object" ? (entry.color ?? "both") : "both";
    // "both" means red-or-yellow, never green — a manual weight override must never
    // apply to an in-range biomarker, or it can inflate a healthy patient's score.
    const colorMatch = zone !== "green" && (
        color === "both"
        || (color === "red" && zone === "red")
        || (color === "yellow" && zone === "yellow"));
    const levelMatch = level === "both"
        || (level === "high" && status === "HIGH")
        || (level === "low" && status === "LOW");
    if (colorMatch && levelMatch) return w; // manual override applies
    // Conditions not met — fall back to global colour multiplier
    const zm = zone === "yellow" ? yellowW : zone === "red" ? redW : 1.0;
    return zm;
}

export function computeSystem(sys, markers, bioW, procW, cutoff, gp, curve, yellowW, redW) {
    const procResults = Object.entries(sys.processes).map(([proc, bms]) => {
        const scored = bms.map(name => {
            const m = findMarker(markers, name);
            const nsKey = `${sys.id}::${name}`;
            const assocLevel = sys.levels?.[`${proc}::${name}`] ?? "both";
            if (!m) return { name, missing: true, weight: (bioW[nsKey]?.weight ?? 1), entry: bioW[nsKey] ?? { ...DEFAULT_BIO_ENTRY }, assocLevel, level: assocLevel };
            const hasEntry = nsKey in bioW;
            const entry = bioW[nsKey] ?? DEFAULT_BIO_ENTRY;
            // Profile entry.level overrides assoc level; assoc level is the canonical default
            const level = entry.level ?? assocLevel;
            const s = scoreBM(m.value, m.refLow, m.refHigh, cutoff, gp, curve, level);
            const zone = calcZone(m.value, m.refLow, m.refHigh, gp);
            const rng = m.refHigh - m.refLow, gL = m.refLow + gp * rng, gH = m.refHigh - gp * rng;
            const manualW = typeof entry === "object" ? entry.weight : entry;
            const status = m.value > gH ? "HIGH" : m.value < gL ? "LOW" : "NORMAL";
            // A biomarker gated to score=100 (its excursion is in the direction this
            // process doesn't care about) is functionally green for this process — it must
            // not carry a yellow/red weight (or a manual override) into the average, or a
            // real deficit elsewhere gets diluted by a phantom-100 with inflated weight.
            const gated = (level === "high" && status === "LOW") || (level === "low" && status === "HIGH");
            const weightZone = gated ? "green" : zone;
            const effW = effectiveWeight(entry, hasEntry, weightZone, status, yellowW, redW, level);
            return {
                name, value: m.value, refLow: m.refLow, refHigh: m.refHigh,
                score: s, zone, weight: manualW, effWeight: effW, missing: false,
                status, entry, assocLevel, level,
            };
        });
        const valid = scored.filter(b => !b.missing);
        // Health area score: weighted average of all biomarkers (green=100, yellow/red pull down proportionally)
        const score = valid.length === 0 ? null : wavg(valid.map(b => [b.score, b.effWeight]));
        return { process: proc, score, biomarkers: scored };
    });
    const valid = procResults.filter(p => p.score !== null);
    const sysScore = valid.length ? wavg(valid.map(p => {
        const hasProcEntry = p.process in procW;
        const pe = procW[p.process] ?? DEFAULT_PROC_ENTRY;
        const pw = typeof pe === "object" ? (pe.weight ?? 1) : pe;
        const pcolor = typeof pe === "object" ? (pe.color ?? "red") : "red";
        const pzone = procZone(p.score);
        // "both" means red-or-yellow, never green — mirrors effectiveWeight's biomarker-level
        // guard so a manual health area weight can never apply to an already-healthy health area.
        const colorMatch = pzone !== "green" && (
            pcolor === "both"
            || (pcolor === "red" && pzone === "red")
            || (pcolor === "yellow" && pzone === "yellow"));
        const effPw = hasProcEntry && colorMatch ? pw : 1;
        return [p.score, effPw];
    })) : null;
    return { procResults, sysScore };
}

export function computeCancerDomain(sysScores, cancerSysWeights = {}, cancerHealthSystemWeights = {}) {
    const healthSystemResults = CANCER_HEALTH_SYSTEMS.map(healthSystem => {
        const tw = cancerHealthSystemWeights[healthSystem.id] ?? healthSystem.weight;
        const entries = healthSystem.systems
            .map(id => ({ id, score: sysScores.find(s => s.id === id)?.score, w: cancerSysWeights[id] ?? 1 }))
            .filter(e => e.score != null);
        const totalW = entries.reduce((a, e) => a + e.w, 0);
        const score = entries.length ? entries.reduce((a, e) => a + e.score * e.w, 0) / totalW : null;
        return { ...healthSystem, score, healthSystemWeight: tw };
    });
    const validHealthSystems = healthSystemResults.filter(t => t.score != null);
    const totalWeight = validHealthSystems.reduce((a, t) => a + t.healthSystemWeight, 0);
    const domainScore = validHealthSystems.length && totalWeight > 0
        ? validHealthSystems.reduce((acc, t) => acc + t.healthSystemWeight * t.score, 0) / totalWeight
        : null;
    const classification = domainScore != null
        ? CANCER_CLASSIFICATIONS.find(c => domainScore >= c.min) ?? CANCER_CLASSIFICATIONS[CANCER_CLASSIFICATIONS.length - 1]
        : null;
    return { healthSystemResults, domainScore, classification };
}

// ─── CSV parsing ──────────────────────────────────────────────────────────────
export function parseCSV(text) {
    // Split on any line ending without regex backslash issues
    const lines = [];
    let cur = "";
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        const code = text.charCodeAt(i);
        if (code === 13) { // CR
            lines.push(cur); cur = "";
            if (text.charCodeAt(i + 1) === 10) i++; // skip following LF
        } else if (code === 10) { // LF
            lines.push(cur); cur = "";
        } else {
            cur += ch;
        }
    }
    if (cur.trim()) lines.push(cur);
    const nonEmpty = lines.filter(l => l.trim());

    function parseLine(line) {
        const vals = [];
        let field = "", inQ = false;
        for (let i = 0; i < line.length; i++) {
            const c = line[i];
            if (c === '"') { inQ = !inQ; }
            else if (c === "," && !inQ) { vals.push(field.trim()); field = ""; }
            else field += c;
        }
        vals.push(field.trim());
        return vals;
    }
    const headers = parseLine(nonEmpty[0]).map(h => h.replace(/^"|"$/g, "").trim().toLowerCase());
    return nonEmpty.slice(1).map(line => {
        const vals = parseLine(line);
        return Object.fromEntries(headers.map((h, i) => [h, (vals[i] ?? "").replace(/^"|"$/g, "").trim()]));
    });
}
// Demographics are optional on import: age/sex may be blank, "NaN", or absent
// entirely on older exports. Sex is normalized to a small M/F/Unknown set for
// summary stats — anything not recognized (blank, "NaN", "other", ...) becomes
// Unknown, with the original value kept around for display.
export function parseAge(raw) {
    if (!raw || /^nan$/i.test(raw)) return null;
    const n = parseInt(raw, 10);
    return Number.isFinite(n) && n > 0 ? n : null;
}
export function normalizeSex(raw) {
    const s = (raw || "").trim().toLowerCase();
    if (s === "male" || s === "m") return "M";
    if (s === "female" || s === "f") return "F";
    return "Unknown";
}

export function buildClients(rows) {
    if (!rows.length) return {};
    // Case/punctuation-insensitive column lookup
    const keys = Object.keys(rows[0]);
    function col(row, ...names) {
        for (const name of names) {
            const norm = name.toLowerCase().replace(/[^a-z0-9]/g, "");
            const k = keys.find(k => k.toLowerCase().replace(/[^a-z0-9]/g, "") === norm);
            if (k !== undefined) return (row[k] ?? "").trim();
        }
        return "";
    }

    const pts = {};
    for (const row of rows) {
        if (col(row, "is_reported").toLowerCase() !== "true") continue;

        const myId = col(row, "my_id", "myid");
        const barcode = col(row, "barcode");
        const testId = col(row, "test_id", "testid");

        // Key: barcode > test_id > my_id
        const pid = (barcode || testId || myId).trim();
        if (!pid) continue;

        const label = myId && pid !== myId ? `${myId} — ${pid}` : pid;
        if (!pts[pid]) {
            const sexRaw = col(row, "sex", "gender");
            pts[pid] = { id: pid, label, age: parseAge(col(row, "age")), sex: normalizeSex(sexRaw), sexRaw, markers: {} };
        }

        const name = col(row, "measure_name", "measurename");
        const concRaw = col(row, "concentration", "raw_concentration", "lab_concentration", "labconcentration");

        // Skip missing, BLQ, NR, ND
        if (!name || !concRaw) continue;
        if (/blq|<|>|^nr$|^nd$/i.test(concRaw)) continue;

        const conc = parseFloat(concRaw);
        const lo = parseFloat(col(row, "lower_reference_range", "lowerreferencerange"));
        const hi = parseFloat(col(row, "upper_reference_range", "upperreferencerange"));

        if (!isNaN(conc) && !isNaN(lo) && !isNaN(hi))
            pts[pid].markers[name] = { value: conc, refLow: lo, refHigh: hi };
    }
    return pts;
}

export function isAdminPortalFormat(cols) {
    const norm = c => c.toLowerCase().replace(/[^a-z0-9]/g, "");
    const normCols = cols.map(norm);
    const has = name => normCols.includes(norm(name));
    return has("measure_name") && (has("concentration") || has("lab_concentration")) &&
        has("lower_reference_range") && has("upper_reference_range") &&
        !has("is_reported");
}

export function buildClientFromAdminPortal(rows, clientName) {
    if (!rows.length) return {};
    const pid = clientName.trim() || "Client";

    const keys = Object.keys(rows[0]);
    function col(row, ...names) {
        for (const name of names) {
            const norm = name.toLowerCase().replace(/[^a-z0-9]/g, "");
            const k = keys.find(k => k.toLowerCase().replace(/[^a-z0-9]/g, "") === norm);
            if (k !== undefined) return (row[k] ?? "").trim();
        }
        return "";
    }
    const sexRaw = col(rows[0], "sex", "gender");
    const client = { id: pid, label: pid, age: parseAge(col(rows[0], "age")), sex: normalizeSex(sexRaw), sexRaw, markers: {} };

    for (const row of rows) {
        const name = col(row, "measure_name");
        const concRaw = col(row, "concentration", "raw_concentration", "lab_concentration");
        if (!name || !concRaw) continue;
        if (/^blq$|^nr$|^nd$/i.test(concRaw)) continue;

        const conc = parseFloat(concRaw);
        const lo = parseFloat(col(row, "lower_reference_range"));
        const hi = parseFloat(col(row, "upper_reference_range"));

        if (!isNaN(conc) && !isNaN(lo) && !isNaN(hi))
            client.markers[name] = { value: conc, refLow: lo, refHigh: hi };
    }

    return Object.keys(client.markers).length ? { [pid]: client } : {};
}

export function stats(arr) {
    const a = arr.filter(x => x != null).sort((a, b) => a - b);
    if (!a.length) return null;
    const n = a.length, mean = a.reduce((s, v) => s + v, 0) / n;
    const median = n % 2 === 0 ? (a[n / 2 - 1] + a[n / 2]) / 2 : a[Math.floor(n / 2)];
    const sd = Math.sqrt(a.reduce((s, v) => s + (v - mean) ** 2, 0) / n);
    return { n, mean, median, sd, min: a[0], max: a[n - 1] };
}

// Percentage of scores falling in the red / yellow / green zones (red < redCutoff <= yellow < greenCutoff <= green)
export function rygBreakdown(scores, redCutoff, greenCutoff) {
    if (!scores.length) return null;
    const nRed = scores.filter(s => Math.floor(s) < redCutoff).length;
    const nGreen = scores.filter(s => Math.floor(s) >= greenCutoff).length;
    const nYellow = scores.length - nRed - nGreen;
    return { red: (nRed / scores.length) * 100, yellow: (nYellow / scores.length) * 100, green: (nGreen / scores.length) * 100 };
}

// Weights CSV (the workbench's profile export) -> { bioWeights, procWeights }. Biomarker rows are
// keyed by MYCO ID when present; the name is only a fallback.
export function parseWeightRows(rows) {
    const bioWeights = {};
    const procWeights = {};
    rows.forEach(row => {
        const cat = (row["category"] ?? "").trim().toLowerCase();
        const itemName = (row["item_name"] ?? "").trim();
        const mycoId = (row["myco_id"] ?? "").trim();
        const name = cat === "biomarker_weight" ? (MARKER_NAMES[mycoId] ?? dbMarkerName(itemName)) : itemName;
        const color = (row["color"] ?? "red").trim().toLowerCase();
        const level = (row["level"] ?? "both").trim().toLowerCase();
        const val = parseFloat(row["value"] ?? "1");
        const ref = (row["references"] ?? "").trim();
        if (!name || isNaN(val)) return;
        if (cat === "biomarker_weight") {
            const sysId = (row["health_system_id"] ?? row["system_id"] ?? row["health_area_id"] ?? "").trim();
            const nsKey = sysId ? `${sysId}::${name}` : name;
            bioWeights[nsKey] = { weight: val, color, level, ref };
        } else if (cat === "health_area_weight" || cat === "process_weight") {
            // "process_weight" accepted for backward compatibility with exports from before the terminology update
            procWeights[name] = { weight: val, color: color || "red", ref };
        }
    });
    if (!Object.keys(bioWeights).length && !Object.keys(procWeights).length)
        throw new Error("No valid weight rows found.");
    return { bioWeights, procWeights };
}
