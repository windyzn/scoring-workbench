// Version Compare: score the same cohort under several named versions and compare the
// colour/tier distributions side by side (UNI-955).
//
// A version is three things:
//   - a client data file uploaded by the user (it carries that version's reference ranges),
//   - an association version (frozen built-in versions in src/data/assoc-versions/, or this
//     browser's working copy from the Associations tab),
//   - weights: the default weights, or a weights CSV exported from the workbench.
// The first version is the baseline. Every other version is compared with it: change in each
// tier's share of the cohort, and tier flips for clients present in both files.
import { useState, useRef, useEffect } from "react";
import { MY, TIER_FILL, TIER_TINT, FONT, HEAD, NUM, PAGE } from "./compare/design.js";
import {
    parseCSV, buildClients, isAdminPortalFormat, buildClientFromAdminPortal,
    computeSystem, computeCancerDomain, withDbMarkerNames, parseWeightRows,
    CANCER_CLASSIFICATIONS, DEFAULT_PARAMS, markerId, normName,
} from "./scoring.js";

// Frozen association versions, newest first. Add one with scripts/freeze_assoc_version.mjs.
const FROZEN = Object.values(import.meta.glob("./data/assoc-versions/*.json", { eager: true, import: "default" }))
    .map(v => ({ ...v, systems: v.systems.map(withDbMarkerNames) }))
    .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
const BROWSER_ASSOC = "browser";
const assocNotes = assocId => assocId === BROWSER_ASSOC
    ? ["Your working copy from the workbench's Associations tab, including any edits you've made there."]
    : FROZEN.find(a => a.id === assocId)?.notes ?? [];

const GROUP_LABELS = { health: "Health Systems", disease: "Diseases", cancer: "Cancer" };
const COMPOSITE_ID = "__cancer_composite";
const TIERS = ["green", "yellow", "red"];
const TIER_RANK = { red: 0, yellow: 1, green: 2 };
const TIER_LABEL = { green: "Green", yellow: "Yellow", red: "Red" };

let uidCounter = 0;
const newUid = () => `v${Date.now()}_${uidCounter++}`;

export function makeVersion(n) {
    // weights: null = default weights, else { fileName, bioWeights, procWeights } from a weights CSV.
    return { uid: newUid(), name: `Version ${n}`, fileName: "", clients: null, error: "", assocId: FROZEN[0]?.id ?? BROWSER_ASSOC, weights: null, weightsError: "" };
}
const DEFAULT_WEIGHTS = { bioWeights: {}, procWeights: {} };
const weightsLabel = v => v.weights ? v.weights.fileName : "Default weights";

// Same tiering as rygBreakdown: red < redCutoff <= yellow < greenCutoff <= green, on the floored score.
const tierOf = (score, greenCutoff, redCutoff) => {
    if (score == null) return null;
    const f = Math.floor(score);
    return f >= greenCutoff ? "green" : f >= redCutoff ? "yellow" : "red";
};
const compositeTier = score => {
    if (score == null) return null;
    const c = CANCER_CLASSIFICATIONS.find(c => score >= c.min) ?? CANCER_CLASSIFICATIONS[CANCER_CLASSIFICATIONS.length - 1];
    return c.label.toLowerCase();
};

function readText(file) {
    return new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onerror = () => reject(new Error("Couldn't read the file."));
        r.onload = e => resolve(e.target.result);
        r.readAsText(file);
    });
}

async function readWeightsFile(file) {
    const { bioWeights, procWeights } = parseWeightRows(parseCSV(await readText(file)));
    return { fileName: file.name, bioWeights, procWeights };
}

function readClientFile(file) {
    return new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onerror = () => reject(new Error("Couldn't read the file."));
        r.onload = e => {
            try {
                const rows = parseCSV(e.target.result);
                if (!rows.length) throw new Error("The file has no rows.");
                const cols = Object.keys(rows[0]);
                const clients = isAdminPortalFormat(cols)
                    ? buildClientFromAdminPortal(rows, file.name.replace(/\.[^.]+$/, ""))
                    : buildClients(rows);
                if (!Object.keys(clients).length) throw new Error("No scoreable rows found. Check that is_reported = True for some rows and that concentrations are numeric.");
                resolve(clients);
            } catch (err) { reject(err); }
        };
        r.readAsText(file);
    });
}

// Score every client in a version: per system the system score and its health area scores,
// plus the cancer composite.
function scoreVersion(clients, systems, weights) {
    const p = { ...DEFAULT_PARAMS, ...weights };
    const bySys = new Map(systems.map(s => [s.id, new Map()]));
    const composite = new Map();
    for (const [pid, client] of Object.entries(clients)) {
        const sysScores = systems.map(s => {
            const res = computeSystem(s, client.markers, p.bioWeights ?? {}, p.procWeights ?? {}, p.cutoff, p.greenPct, p.curve, p.yellowWeight, p.redWeight);
            bySys.get(s.id).set(pid, { score: res.sysScore, procs: Object.fromEntries(res.procResults.map(pr => [pr.process, pr.score])) });
            return { id: s.id, score: res.sysScore };
        });
        composite.set(pid, { score: computeCancerDomain(sysScores, p.cancerSysWeights ?? {}, p.cancerHealthSystemWeights ?? {}).domainScore, procs: {} });
    }
    return { bySys, composite };
}

function distribution(scoreMap, classify) {
    const counts = { green: 0, yellow: 0, red: 0 };
    let n = 0;
    for (const { score } of scoreMap.values()) {
        const t = classify(score);
        if (t) { counts[t]++; n++; }
    }
    const pct = Object.fromEntries(TIERS.map(t => [t, n ? (counts[t] / n) * 100 : 0]));
    return { n, counts, pct };
}

// Tier transitions for clients scored in both versions.
function transitions(baseMap, candMap, classify) {
    const matrix = Object.fromEntries(TIERS.map(a => [a, Object.fromEntries(TIERS.map(b => [b, 0]))]));
    const flipped = [];
    let matched = 0, worse = 0, better = 0;
    for (const [pid, b] of baseMap) {
        const c = candMap.get(pid);
        const tb = classify(b.score), tc = classify(c?.score);
        if (!tb || !tc) continue;
        matched++;
        matrix[tb][tc]++;
        if (TIER_RANK[tc] < TIER_RANK[tb]) worse++;
        if (TIER_RANK[tc] > TIER_RANK[tb]) better++;
        if (tb !== tc) flipped.push({ pid, from: tb, to: tc, before: b.score, after: c.score });
    }
    flipped.sort((x, y) => Math.abs(y.after - y.before) - Math.abs(x.after - x.before));
    return { matrix, flipped, matched, worse, better };
}

const fmtPct = v => `${Math.round(v)}%`;
const fmtScore = v => v == null ? "n/a" : Math.floor(v);

function csvCell(v) {
    const s = v == null ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function downloadCSV(filename, rows) {
    const text = rows.map(r => r.map(csvCell).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url; a.download = filename; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}


// ─── Association differences ──────────────────────────────────────────────────
// What one association set adds, removes or changes compared with another. Biomarkers are
// matched by MYCO ID, so a spelling change doesn't show up as a removal plus an addition.
const bmKey = name => markerId(name) ?? normName(name);
function markerMap(sys) {
    const out = new Map();
    for (const [p, bms] of Object.entries(sys.processes)) for (const b of bms) {
        const k = bmKey(b);
        if (!out.has(k)) out.set(k, { name: b, dir: sys.levels?.[`${p}::${b}`] ?? "both" });
    }
    return out;
}
function diffSystem(a, b) {
    const ma = markerMap(a), mb = markerMap(b);
    const added = [...mb].filter(([k]) => !ma.has(k)).map(([, m]) => m.name);
    const removed = [...ma].filter(([k]) => !mb.has(k)).map(([, m]) => m.name);
    const dirs = [...mb].filter(([k, m]) => ma.has(k) && ma.get(k).dir !== m.dir).map(([k, m]) => ({ name: m.name, from: ma.get(k).dir, to: m.dir }));
    const areas = s => new Map(Object.keys(s.processes).map(p => [normName(p), p]));
    const aa = areas(a), ab = areas(b);
    const areasAdded = [...ab].filter(([k]) => !aa.has(k)).map(([, p]) => p);
    const areasRemoved = [...aa].filter(([k]) => !ab.has(k)).map(([, p]) => p);
    if (!added.length && !removed.length && !dirs.length && !areasAdded.length && !areasRemoved.length) return null;
    return { id: b.id, name: b.name, group: b.group ?? "health", added, removed, dirs, areasAdded, areasRemoved };
}
const diffCache = new WeakMap();
function diffAssociations(baseSystems, systems) {
    const hit = diffCache.get(baseSystems)?.get(systems);
    if (hit) return hit;
    const base = new Map(baseSystems.map(s => [s.id, s]));
    const ids = new Set(systems.map(s => s.id));
    const removedSystems = baseSystems.filter(s => !ids.has(s.id));
    const addedSystems = systems.filter(s => !base.has(s.id));
    const changed = systems.filter(s => base.has(s.id)).map(s => diffSystem(base.get(s.id), s)).filter(Boolean);
    const diff = { removedSystems, addedSystems, changed, bySys: new Map(changed.map(c => [c.id, c])) };
    if (!diffCache.has(baseSystems)) diffCache.set(baseSystems, new WeakMap());
    diffCache.get(baseSystems).set(systems, diff);
    return diff;
}
const plural = (n, word, many = word + "s") => `${n} ${n === 1 ? word : many}`;
function diffSummary(d) {
    return [
        d.added.length && `${plural(d.added.length, "biomarker")} added`,
        d.removed.length && `${plural(d.removed.length, "biomarker")} removed`,
        d.dirs.length && plural(d.dirs.length, "direction change"),
        d.areasAdded.length && `${plural(d.areasAdded.length, "health area")} added`,
        d.areasRemoved.length && `${plural(d.areasRemoved.length, "health area")} removed`,
    ].filter(Boolean).join(", ");
}

// ─── Styles ───────────────────────────────────────────────────────────────────
const muted = { color: MY.darkBlueGrey };
const eyebrow = { fontSize: 11, fontWeight: 500, color: MY.darkBlueGrey, textTransform: "uppercase", letterSpacing: "0.08em" };
const textButton = { background: "none", border: "none", padding: 0, color: MY.darkBlue, fontSize: 12, fontFamily: FONT, cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 2 };
const secondaryButton = { padding: "8px 12px", fontSize: 12, fontFamily: FONT, borderRadius: 8, border: "none", background: MY.serenity, color: MY.darkBlue, cursor: "pointer" };
const control = { padding: "4px 8px", fontSize: 12, fontFamily: FONT, border: "none", borderRadius: 8, background: MY.serenity, color: MY.darkBlue };

// ─── Small pieces ─────────────────────────────────────────────────────────────
function Dot({ tier, size = 8 }) {
    return <span aria-hidden style={{ display: "inline-block", width: size, height: size, borderRadius: "50%", background: TIER_FILL[tier], flexShrink: 0 }} />;
}

// Worse and better markers. Muted Rose and Blue Grey both pass 3:1 as icons.
const Worse = () => <span aria-hidden style={{ color: TIER_FILL.red }}>▼</span>;
const Better = () => <span aria-hidden style={{ color: MY.blueGrey }}>▲</span>;

// Share of matched clients who moved to a worse tier (left of centre) or a better one (right).
// Every row's bar shares the same centre, so big moves stand out when you scan down the page.
function FlipBar({ trans }) {
    // Widths are a share of the column, so every row in a column uses the same scale and centre.
    const w = n => trans.matched ? `max(${n ? 2 : 0}px, ${(n / trans.matched) * 50}%)` : 0;
    return (
        <div aria-hidden style={{ position: "relative", flex: "1 1 160px", minWidth: 160, height: 10 }}>
            <div style={{ position: "absolute", inset: "3px 0", background: MY.serenity, borderRadius: 2 }} />
            <div style={{ position: "absolute", top: 0, bottom: 0, right: "50%", width: w(trans.worse), background: TIER_FILL.red, borderRadius: "4px 0 0 4px" }} />
            <div style={{ position: "absolute", top: 0, bottom: 0, left: "50%", width: w(trans.better), background: TIER_FILL.green, borderRadius: "0 4px 4px 0" }} />
            <div style={{ position: "absolute", top: -2, bottom: -2, left: "calc(50% - 0.5px)", width: 1, background: MY.darkBlueGrey }} />
        </div>
    );
}

// The biomarker lists behind one system's association change.
function AssocChangeList({ d }) {
    const line = (label, items) => items.length > 0 && (
        <div><span style={{ color: MY.darkBlue, fontWeight: 500 }}>{label}:</span> {items.join(", ")}</div>
    );
    return (
        <div style={{ fontSize: 12, ...muted, lineHeight: 1.6, display: "flex", flexDirection: "column", gap: 4 }}>
            {line("Added", d.added)}
            {line("Removed", d.removed)}
            {line("Direction changed", d.dirs.map(x => `${x.name} (${x.from} to ${x.to})`))}
            {line("Health areas added", d.areasAdded)}
            {line("Health areas removed", d.areasRemoved)}
        </div>
    );
}

// "Green 42% → 8%", bold when the share moved.
function TierMove({ tier, from, to }) {
    const moved = Math.abs(to - from) >= 0.05;
    return (
        <span style={{ display: "inline-flex", gap: 4, alignItems: "center", ...NUM, color: moved ? MY.darkBlue : MY.darkBlueGrey, fontWeight: moved ? 500 : 400 }}>
            <Dot tier={tier} />{TIER_LABEL[tier]} {fmtPct(from)} → {fmtPct(to)}
        </span>
    );
}

// What changed for one score between the baseline and one other version.
function ChangeCell({ base, cell }) {
    if (cell.missing && base.missing) return <div style={{ fontSize: 12, ...muted }}>Not scored</div>;
    if (cell.missing) return <div style={{ fontSize: 13, fontWeight: 500, color: MY.darkBlue }}>Not in this association version</div>;
    if (base.missing) return <div style={{ fontSize: 13, fontWeight: 500, color: MY.darkBlue }}>New in this version</div>;
    if (!cell.dist.n || !base.dist.n) return <div style={{ fontSize: 12, ...muted }}>No scores</div>;
    const t = cell.trans;
    const flips = t.worse + t.better;
    const moved = Math.max(...["green", "red"].map(k => Math.abs(cell.dist.pct[k] - base.dist.pct[k])));
    if (flips === 0 && moved < 0.05) return <div style={{ fontSize: 12, ...muted }}>No change</div>;
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", gap: 12, alignItems: "center", fontSize: 13, color: MY.darkBlue }}>
                <FlipBar trans={t} />
                {t.matched === 0 ? <span style={{ ...muted, minWidth: 150 }}>No matched clients</span>
                    : flips === 0 ? <span style={{ ...muted, minWidth: 150 }}>No one changed tier</span>
                    : <span style={{ display: "flex", gap: 12, ...NUM, flex: "0 0 auto", minWidth: 150 }}>
                        {t.worse > 0 && <span style={{ fontWeight: 500 }}><Worse /> {t.worse} worse</span>}
                        {t.better > 0 && <span style={{ fontWeight: 500 }}><Better /> {t.better} better</span>}
                    </span>}
            </div>
            <div style={{ display: "flex", gap: 16, flexWrap: "wrap", fontSize: 12 }}>
                <TierMove tier="green" from={base.dist.pct.green} to={cell.dist.pct.green} />
                <TierMove tier="red" from={base.dist.pct.red} to={cell.dist.pct.red} />
            </div>
        </div>
    );
}
function TransitionMatrix({ matrix }) {
    const cell = { padding: "4px 12px", textAlign: "right", fontSize: 12, ...NUM };
    const tierHead = t => <span style={{ display: "inline-flex", gap: 4, alignItems: "center" }}><Dot tier={t} />{TIER_LABEL[t]}</span>;
    return (
        <table style={{ borderCollapse: "separate", borderSpacing: 2 }}>
            <thead>
                <tr>
                    <th style={{ ...cell, textAlign: "left", fontWeight: 400, ...muted, fontSize: 11 }}>Baseline ↓ · this version →</th>
                    {TIERS.map(t => <th key={t} style={{ ...cell, fontWeight: 500, color: MY.darkBlue }}>{tierHead(t)}</th>)}
                </tr>
            </thead>
            <tbody>
                {TIERS.map(a => (
                    <tr key={a}>
                        <td style={{ ...cell, textAlign: "left", fontWeight: 500, color: MY.darkBlue }}>{tierHead(a)}</td>
                        {TIERS.map(b => {
                            const v = matrix[a][b];
                            const moved = a !== b && v > 0;
                            const worse = TIER_RANK[b] < TIER_RANK[a];
                            return <td key={b} style={{ ...cell, borderRadius: 4, color: v ? MY.darkBlue : MY.darkBlueGrey, fontWeight: moved ? 500 : 400, background: moved ? (worse ? TIER_TINT.red : TIER_TINT.green) : "transparent" }}>{v}</td>;
                        })}
                    </tr>
                ))}
            </tbody>
        </table>
    );
}

function RowDetail({ row, versions, labelFor, diffFor }) {
    const [showAll, setShowAll] = useState(false);
    const candidates = row.cells.slice(1).map((c, i) => ({ c, v: versions[i + 1] })).filter(({ c }) => !c.missing && c.trans);
    // Association changes for this system, for each version on a different association set.
    const assoc = row.id === COMPOSITE_ID ? [] : row.cells.slice(1).map((c, i) => ({ c, v: versions[i + 1], d: diffFor(versions[i + 1]) }))
        .filter(({ c, d }) => d && !c.missing && !row.cells[0].missing);
    return (
        <div style={{ padding: "4px 12px 24px 32px", display: "flex", flexDirection: "column", gap: 24 }}>
            {assoc.map(({ v, d }) => {
                const s = d.bySys.get(row.id);
                return (
                    <div key={v.uid + "assoc"}>
                        <div style={{ fontSize: 12, ...muted, marginBottom: s ? 4 : 0 }}>
                            Associations, <strong style={{ color: MY.darkBlue }}>{versions[0].name}</strong> to <strong style={{ color: MY.darkBlue }}>{v.name}</strong>: {s ? `${diffSummary(s)}.` : "the same for this system."}
                        </div>
                        {s && <AssocChangeList d={s} />}
                    </div>
                );
            })}
            {candidates.length === 0 && <div style={{ fontSize: 12, ...muted }}>Add a second version with this {row.id === COMPOSITE_ID ? "score" : "system"} to see tier changes.</div>}
            {candidates.map(({ c, v }) => {
                const list = showAll ? c.trans.flipped : c.trans.flipped.slice(0, 15);
                if (c.trans.flipped.length === 0) return (
                    <div key={v.uid} style={{ fontSize: 12, ...muted }}>
                        <strong style={{ color: MY.darkBlue }}>{versions[0].name}</strong> to <strong style={{ color: MY.darkBlue }}>{v.name}</strong>: no clients changed tier.
                    </div>
                );
                return (
                    <div key={v.uid} style={{ display: "flex", gap: 48, flexWrap: "wrap", alignItems: "flex-start" }}>
                        <div>
                            <div style={{ fontSize: 12, ...muted, marginBottom: 8 }}>
                                <strong style={{ color: MY.darkBlue }}>{versions[0].name}</strong> to <strong style={{ color: MY.darkBlue }}>{v.name}</strong>, {c.trans.matched} matched clients
                            </div>
                            <TransitionMatrix matrix={c.trans.matrix} />
                        </div>
                        <div style={{ minWidth: 280 }}>
                            <div style={{ fontSize: 12, ...muted, marginBottom: 8 }}>Clients who changed tier ({c.trans.flipped.length})</div>
                            {c.trans.flipped.length === 0 ? <div style={{ fontSize: 12, ...muted }}>None</div> : (
                                <div style={{ display: "grid", gridTemplateColumns: "auto auto auto", columnGap: 20, rowGap: 4, fontSize: 12, ...NUM, alignItems: "center" }}>
                                    {list.map(f => [
                                        <span key={f.pid + "a"} style={{ color: MY.darkBlue }}>{labelFor(f.pid).replace(" — ", " · ")}</span>,
                                        <span key={f.pid + "b"} style={{ display: "inline-flex", gap: 4, alignItems: "center", color: MY.darkBlue }}>
                                            <Dot tier={f.from} />{fmtScore(f.before)}<span style={muted}>→</span><Dot tier={f.to} />{fmtScore(f.after)}
                                        </span>,
                                        <span key={f.pid + "c"} style={muted}>{TIER_RANK[f.to] < TIER_RANK[f.from] ? <Worse /> : <Better />} {TIER_LABEL[f.from]} to {TIER_LABEL[f.to]}</span>,
                                    ])}
                                </div>
                            )}
                            {c.trans.flipped.length > 15 && (
                                <button onClick={() => setShowAll(s => !s)} style={{ ...textButton, marginTop: 8 }}>
                                    {showAll ? "Show fewer" : `Show all ${c.trans.flipped.length}`}
                                </button>
                            )}
                        </div>
                    </div>
                );
            })}
            {row.procs.length > 0 && versions.length > 1 && (
                <div>
                    <div style={{ fontSize: 12, ...muted, marginBottom: 8 }}>Health areas, compared with {versions[0].name}</div>
                    <div style={{ display: "grid", gridTemplateColumns: `230px repeat(${versions.length - 1}, minmax(300px, 1fr))`, columnGap: 20, rowGap: 8, alignItems: "center" }}>
                        {versions.length > 2 && [<div key="h" />, ...versions.slice(1).map(v => <div key={v.uid} style={{ ...eyebrow }}>{v.name}</div>)]}
                        {row.procs.map(pr => {
                            const b = pr.cells[0];
                            return [
                                <div key={pr.name} style={{ fontSize: 12, color: MY.darkBlue }}>{pr.name}</div>,
                                ...pr.cells.slice(1).map((pc, i) => (
                                    <div key={pr.name + i} style={{ display: "flex", gap: 16, flexWrap: "wrap", fontSize: 12 }}>
                                        {pc.missing ? <span style={{ fontWeight: 500 }}>Not in this version</span>
                                            : b.missing ? <span style={{ fontWeight: 500 }}>New in this version</span>
                                            : !pc.dist.n || !b.dist.n ? <span style={muted}>No scores</span>
                                            : Math.max(...["green", "red"].map(k => Math.abs(pc.dist.pct[k] - b.dist.pct[k]))) < 0.05 ? <span style={muted}>No change</span>
                                            : <>
                                                <TierMove tier="green" from={b.dist.pct.green} to={pc.dist.pct.green} />
                                                <TierMove tier="red" from={b.dist.pct.red} to={pc.dist.pct.red} />
                                            </>}
                                    </div>
                                )),
                            ];
                        })}
                    </div>
                </div>
            )}
        </div>
    );
}

function VersionCard({ v, index, hasBrowserAssoc, onChange, onRemove, onMakeBaseline, canRemove }) {
    const fileRef = useRef(null);
    const weightsRef = useRef(null);
    const loadWeights = async file => {
        if (!file) return;
        try { onChange({ weights: await readWeightsFile(file), weightsError: "" }); }
        catch (err) { onChange({ weightsError: err.message }); }
    };
    const [loading, setLoading] = useState(false);
    const [dragOver, setDragOver] = useState(false);
    const load = async file => {
        if (!file) return;
        setLoading(true);
        try {
            const clients = await readClientFile(file);
            onChange({ clients, fileName: file.name, error: "" });
        } catch (err) {
            onChange({ error: err.message });
        } finally { setLoading(false); }
    };
    // Cards are Light Blue inside the Serenity panel. A fill on the fields would be a third level,
    // so they use the input exception instead: a 1px Blue Grey edge at 50% and no fill.
    const field = { width: "100%", boxSizing: "border-box", padding: "8px 12px", fontSize: 12, fontFamily: FONT, border: `1px solid ${MY.edge}`, borderRadius: 8, background: "transparent", color: MY.darkBlue };
    const nClients = v.clients ? Object.keys(v.clients).length : 0;
    const baseline = index === 0;
    const notes = assocNotes(v.assocId);
    return (
        <div style={{ background: MY.lightBlue, borderRadius: 12, padding: 16, flex: "1 1 264px", minWidth: 264, display: "flex", flexDirection: "column", gap: 16 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span style={{ ...eyebrow, color: baseline ? MY.darkBlue : MY.darkBlueGrey }}>{baseline ? "Baseline" : `Compare ${index}`}</span>
                <span style={{ display: "flex", gap: 12, alignItems: "center" }}>
                    {!baseline && <button onClick={onMakeBaseline} style={textButton}>Make baseline</button>}
                    {canRemove && <button onClick={onRemove} title="Remove this version" aria-label="Remove this version" style={{ ...textButton, textDecoration: "none", color: MY.darkBlueGrey, fontSize: 18, lineHeight: 1 }}>×</button>}
                </span>
            </div>
            <input className="vc-name" value={v.name} onChange={e => onChange({ name: e.target.value })} placeholder="Name this version" title="Rename this version"
                style={{ ...field, border: "none", ...HEAD, fontSize: 17, padding: "4px 8px", margin: "-4px -8px", width: "calc(100% + 16px)", background: "transparent" }} />
            <div>
                <div style={{ ...eyebrow, marginBottom: 4 }}>Client data</div>
                <div onClick={() => fileRef.current?.click()} role="button" tabIndex={0}
                    onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileRef.current?.click(); } }}
                    onDragOver={e => { e.preventDefault(); setDragOver(true); }}
                    onDragLeave={() => setDragOver(false)}
                    onDrop={e => { e.preventDefault(); setDragOver(false); load(e.dataTransfer.files[0]); }}
                    style={{ ...field, cursor: "pointer", padding: "12px", background: dragOver ? MY.aquamarine : v.error ? TIER_TINT.red : "transparent", color: v.clients ? MY.darkBlue : MY.darkBlueGrey }}>
                    {loading ? "Reading…" : v.clients ? <><span style={{ wordBreak: "break-all", fontWeight: 500 }}>{v.fileName}</span><span style={muted}><br />{nClients} client{nClients === 1 ? "" : "s"}</span></> : "Drop a CSV here or click to upload"}
                </div>
                <input ref={fileRef} type="file" accept=".csv,text/csv" style={{ display: "none" }} onChange={e => { load(e.target.files[0]); e.target.value = ""; }} />
                {v.error && <div style={{ fontSize: 12, color: MY.darkBlue, marginTop: 8, display: "flex", gap: 8, alignItems: "baseline" }}><Dot tier="red" />{v.error}</div>}
            </div>
            <div>
                <div style={{ ...eyebrow, marginBottom: 4 }}>Associations</div>
                <select value={v.assocId} onChange={e => onChange({ assocId: e.target.value })} style={field}>
                    {FROZEN.map(a => <option key={a.id} value={a.id}>{a.id} · {a.label}</option>)}
                    {(hasBrowserAssoc || v.assocId === BROWSER_ASSOC) && <option value={BROWSER_ASSOC}>This browser's associations (workbench Associations tab)</option>}
                </select>
                {notes.length > 0 && (
                    <details style={{ marginTop: 8, fontSize: 12 }}>
                        <summary style={{ cursor: "pointer", color: MY.darkBlue }}>About this version</summary>
                        <ul style={{ margin: "8px 0 0", paddingLeft: 16, ...muted, lineHeight: 1.5, display: "flex", flexDirection: "column", gap: 4 }}>
                            {notes.map(n => <li key={n}>{n}</li>)}
                        </ul>
                    </details>
                )}
            </div>
            <div>
                <div style={{ ...eyebrow, marginBottom: 4 }}>Weights</div>
                <div style={{ ...field, display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}>
                    <span style={{ wordBreak: "break-all" }}>{weightsLabel(v)}</span>
                    {v.weights
                        ? <button onClick={() => onChange({ weights: null, weightsError: "" })} title="Go back to default weights" aria-label="Go back to default weights" style={{ ...textButton, textDecoration: "none", color: MY.darkBlueGrey, fontSize: 16, lineHeight: 1 }}>×</button>
                        : <button onClick={() => weightsRef.current?.click()} style={{ ...textButton, whiteSpace: "nowrap" }}>Upload CSV</button>}
                </div>
                <input ref={weightsRef} type="file" accept=".csv,text/csv" style={{ display: "none" }} onChange={e => { loadWeights(e.target.files[0]); e.target.value = ""; }} />
                {v.weightsError && <div style={{ fontSize: 12, color: MY.darkBlue, marginTop: 8, display: "flex", gap: 8, alignItems: "baseline" }}><Dot tier="red" />{v.weightsError}</div>}
                {!v.weights && !v.weightsError && <div style={{ fontSize: 11, ...muted, marginTop: 4, lineHeight: 1.4 }}>Use a weights CSV from the workbench's profile export.</div>}
            </div>
        </div>
    );
}

// Popup listing one association version. A list of systems on the left; the selected system's
// health areas and biomarkers as a table on the right. Searching switches to one table of every
// match across all systems. Escape, the × button or a click outside closes it.
const GROUP_ORDER = ["health", "disease", "cancer"];
const ABOUT = "__about";
function AssocPreview({ title, date, notes, systems, onClose }) {
    const [q, setQ] = useState("");
    const [sel, setSel] = useState(() => systems[0]?.id ?? ABOUT);
    const panel = useRef(null);
    // Keep the latest onClose in a ref so the effect runs once and doesn't steal focus on re-render.
    const close = useRef(onClose);
    close.current = onClose;
    useEffect(() => {
        const onKey = e => { if (e.key === "Escape") close.current(); };
        window.addEventListener("keydown", onKey);
        const overflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        panel.current?.focus();
        return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = overflow; };
    }, []);

    const groupOf = s => s.group ?? "health";
    const ordered = GROUP_ORDER.flatMap(g => systems.filter(s => groupOf(s) === g));
    // One row per association: system, health area, biomarker, direction.
    const rowsOf = s => Object.entries(s.processes).flatMap(([area, bms]) =>
        bms.map(b => ({ sys: s, area, b, dir: s.levels?.[`${area}::${b}`] ?? "both" })));
    const needle = normName(q);
    const matches = needle ? ordered.flatMap(rowsOf).filter(r => normName(r.b).includes(needle)) : [];
    const current = ordered.find(s => s.id === sel);

    const th = { ...eyebrow, textAlign: "left", padding: "0 16px 8px 0", borderBottom: `1px solid ${MY.rule}`, position: "sticky", top: 0, background: MY.lightBlue };
    const td = { paddingTop: 4, paddingRight: 16, paddingBottom: 4, paddingLeft: 0, verticalAlign: "top" };
    const dirCell = (d, extra) => <td style={{ ...td, ...(d === "both" ? muted : { fontWeight: 500 }), ...extra }}>{d === "both" ? "Both" : d === "high" ? "High" : "Low"}</td>;
    const navItem = (id, label, sub) => (
        <button key={id} onClick={() => setSel(id)} aria-current={sel === id ? "true" : undefined}
            style={{ display: "block", width: "100%", textAlign: "left", border: "none", borderRadius: 8, padding: "6px 12px", cursor: "pointer", fontFamily: FONT, fontSize: 13,
                background: sel === id ? MY.serenity : "transparent", color: MY.darkBlue, fontWeight: sel === id ? 500 : 400 }}>
            {label}{sub != null && <span style={{ ...muted, fontWeight: 400, fontSize: 12, ...NUM }}> {sub}</span>}
        </button>
    );
    const legend = <p style={{ fontSize: 12, ...muted, margin: "4px 0 16px" }}>High or Low: the biomarker only counts when it's out of range on that side. Both: either side counts.</p>;

    return (
        <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(24, 55, 75, 0.5)", zIndex: 100, display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "64px 32px" }}>
            <div ref={panel} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} onClick={e => e.stopPropagation()}
                style={{ background: MY.lightBlue, borderRadius: 12, width: "100%", maxWidth: 1100, height: "calc(100vh - 128px)", display: "flex", flexDirection: "column", fontFamily: FONT, color: MY.darkBlue, outline: "none" }}>
                <div style={{ padding: "24px 32px 16px", display: "flex", flexDirection: "column", gap: 16 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 16 }}>
                        <div>
                            <h2 style={{ ...HEAD, fontSize: 22 }}>{title}</h2>
                            {date && <div style={{ fontSize: 13, ...muted, marginTop: 4 }}>Saved {date}</div>}
                        </div>
                        <button onClick={onClose} aria-label="Close" title="Close" style={{ ...textButton, textDecoration: "none", color: MY.darkBlueGrey, fontSize: 24, lineHeight: 1 }}>×</button>
                    </div>
                    <input value={q} onChange={e => setQ(e.target.value)} placeholder="Find a biomarker" aria-label="Find a biomarker"
                        style={{ ...control, padding: "8px 12px", fontSize: 13, width: "100%", boxSizing: "border-box" }} />
                </div>
                {needle ? (
                    <div style={{ overflowY: "auto", padding: "0 32px 32px", fontSize: 13, flex: 1 }}>
                        <div style={{ fontSize: 13, ...muted, ...NUM }}>{matches.length ? `${plural(matches.length, "match", "matches")} in ${plural(new Set(matches.map(r => r.sys.id)).size, "system")}` : `No biomarkers match “${q}”.`}</div>
                        {matches.length > 0 && <>
                            {legend}
                            <table style={{ borderCollapse: "collapse", width: "100%" }}>
                                <thead><tr><th style={th}>System</th><th style={th}>Health area</th><th style={th}>Biomarker</th><th style={th}>Direction</th></tr></thead>
                                <tbody>
                                    {matches.map((r, i) => (
                                        <tr key={i}>
                                            <td style={td}>{r.sys.name} <span style={{ ...muted, fontSize: 12 }}>· {GROUP_LABELS[groupOf(r.sys)]}</span></td>
                                            <td style={{ ...td, ...muted }}>{groupOf(r.sys) === "cancer" ? "" : r.area}</td>
                                            <td style={td}>{r.b}</td>
                                            {dirCell(r.dir)}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </>}
                    </div>
                ) : (
                    <div style={{ display: "grid", gridTemplateColumns: "240px 1fr", gap: 32, padding: "0 32px 32px", flex: 1, minHeight: 0 }}>
                        <nav aria-label="Systems" style={{ overflowY: "auto", display: "flex", flexDirection: "column", gap: 2 }}>
                            {notes.length > 0 && navItem(ABOUT, "About this version")}
                            {GROUP_ORDER.map(g => {
                                const list = ordered.filter(s => groupOf(s) === g);
                                return list.length > 0 && (
                                    <div key={g} style={{ marginTop: 16 }}>
                                        <div style={{ ...eyebrow, padding: "0 12px 4px" }}>{GROUP_LABELS[g]}</div>
                                        {list.map(s => navItem(s.id, s.name))}
                                    </div>
                                );
                            })}
                        </nav>
                        <div style={{ overflowY: "auto", fontSize: 13, minWidth: 0 }}>
                            {sel === ABOUT || !current ? (
                                <>
                                    <h3 style={{ ...HEAD, fontSize: 18, marginBottom: 12 }}>About this version</h3>
                                    <ul style={{ margin: 0, paddingLeft: 16, ...muted, lineHeight: 1.6, display: "flex", flexDirection: "column", gap: 4 }}>
                                        {notes.map(n => <li key={n}>{n}</li>)}
                                    </ul>
                                </>
                            ) : (() => {
                                const rows = rowsOf(current);
                                const cancer = groupOf(current) === "cancer";
                                const nAreas = Object.keys(current.processes).length;
                                return (
                                    <>
                                        <h3 style={{ ...HEAD, fontSize: 18 }}>{current.name}</h3>
                                        <div style={{ fontSize: 13, ...muted, marginTop: 4, ...NUM }}>
                                            {GROUP_LABELS[groupOf(current)]} · {plural(new Set(rows.map(r => bmKey(r.b))).size, "biomarker")}{cancer ? "" : ` · ${plural(nAreas, "health area")}`}
                                        </div>
                                        {legend}
                                        <table style={{ borderCollapse: "collapse", width: "100%" }}>
                                            <thead><tr>{!cancer && <th style={th}>Health area</th>}<th style={th}>Biomarker</th><th style={th}>Direction</th></tr></thead>
                                            <tbody>
                                                {rows.map((r, i) => {
                                                    // Show each health area once, with space above it, so its biomarkers read as a group.
                                                    const first = i === 0 || rows[i - 1].area !== r.area;
                                                    const gap = { paddingTop: first && i > 0 ? 16 : 4 };
                                                    return (
                                                        <tr key={i}>
                                                            {!cancer && <td style={{ ...td, ...gap, fontWeight: 500, width: "34%" }}>{first ? r.area : ""}</td>}
                                                            <td style={{ ...td, ...gap }}>{r.b}</td>
                                                            {dirCell(r.dir, { ...gap, width: 96 })}
                                                        </tr>
                                                    );
                                                })}
                                            </tbody>
                                        </table>
                                    </>
                                );
                            })()}
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}

function NumberInput({ value, onChange, label }) {
    return <input type="number" min={0} max={100} value={value} aria-label={label} onChange={e => onChange(Math.max(0, Math.min(100, Number(e.target.value) || 0)))}
        style={{ ...control, ...NUM, background: MY.lightBlue, width: 52, padding: "4px 8px" }} />;
}

// useMemo keyed on a variable-length list of values (compared item by item) plus fixed deps.
function useStable(items, deps, compute) {
    const ref = useRef(null);
    const key = [...items, ...deps];
    const prev = ref.current;
    if (!prev || prev.key.length !== key.length || prev.key.some((k, i) => k !== key[i])) {
        ref.current = { key, value: compute() };
    }
    return ref.current.value;
}

// ─── View ─────────────────────────────────────────────────────────────────────
const LEVELS = [
    { id: "changed", title: "Changed", empty: "No scores changed." },
    { id: "none", title: "No change", empty: "" },
];

export default function VersionCompare({ versions, setVersions, browserSystems, sysYellowCutoff, setSysYellowCutoff, sysRedCutoff, setSysRedCutoff, procYellowCutoff, procRedCutoff }) {
    const [groupFilter, setGroupFilter] = useState("all");
    const [expanded, setExpanded] = useState(() => new Set());
    // Association version open in the preview popup, or null.
    const [preview, setPreview] = useState(null);

    const update = (uid, patch) => setVersions(vs => vs.map(v => v.uid === uid ? { ...v, ...patch } : v));
    const remove = uid => setVersions(vs => vs.filter(v => v.uid !== uid));
    const makeBaseline = uid => setVersions(vs => [vs.find(v => v.uid === uid), ...vs.filter(v => v.uid !== uid)]);
    const addVersion = () => setVersions(vs => [...vs, makeVersion(vs.length + 1)]);

    const systemsFor = assocId => assocId === BROWSER_ASSOC ? (browserSystems ?? []) : (FROZEN.find(a => a.id === assocId)?.systems ?? []);
    // Association differences from the baseline; null when a version uses the baseline's associations.
    const diffFor = v => v.assocId === versions[0].assocId ? null : diffAssociations(systemsFor(versions[0].assocId), systemsFor(v.assocId));

    // Scoring is the expensive part; cache it per version so renaming or reordering doesn't rescore.
    const cache = useRef(new Map());
    // Results need the baseline's file; later versions join as their files arrive.
    const ready = versions[0]?.clients ? versions.filter(v => v.clients) : [];
    const scored = ready.map(v => {
        const systems = systemsFor(v.assocId);
        const weights = v.weights ?? DEFAULT_WEIGHTS;
        const hit = cache.current.get(v.uid);
        if (hit && hit.clients === v.clients && hit.systems === systems && hit.weights === weights) return hit;
        const entry = { clients: v.clients, systems, weights, result: scoreVersion(v.clients, systems, weights) };
        cache.current.set(v.uid, entry);
        return entry;
    });

    const labelFor = pid => {
        for (const v of ready) if (v.clients[pid]) return v.clients[pid].label ?? pid;
        return pid;
    };

    // One row per system across all versions (union, baseline order first), plus the cancer composite.
    const rows = useStable(scored.map(e => e.result), [sysYellowCutoff, sysRedCutoff, procYellowCutoff, procRedCutoff], () => {
        if (!ready.length) return [];
        const sysClassify = s => tierOf(s, sysYellowCutoff, sysRedCutoff);
        const procClassify = s => tierOf(s, procYellowCutoff, procRedCutoff);
        const meta = new Map();
        scored.forEach(e => e.systems.forEach(s => { if (!meta.has(s.id)) meta.set(s.id, { id: s.id, name: s.name, group: s.group ?? "health", procNames: [] }); }));
        scored.forEach(e => e.systems.forEach(s => {
            const m = meta.get(s.id);
            if (s.group === "cancer") return; // single health area per cancer process
            Object.keys(s.processes).forEach(p => { if (!m.procNames.includes(p)) m.procNames.push(p); });
        }));
        const buildRow = (m, mapFor, classify) => {
            const maps = scored.map(mapFor);
            const cells = maps.map((map, i) => {
                if (!map) return { missing: true };
                const dist = distribution(map, classify);
                const trans = i > 0 && maps[0] ? transitions(maps[0], map, classify) : null;
                return { dist, trans };
            });
            const procs = m.procNames.map(name => ({
                name,
                cells: maps.map(map => {
                    if (!map) return { missing: true };
                    const pm = new Map();
                    let present = false;
                    for (const [pid, r] of map) if (name in r.procs) { present = true; pm.set(pid, { score: r.procs[name] }); }
                    return present ? { dist: distribution(pm, procClassify) } : { missing: true };
                }),
            }));
            const base = cells[0];
            const others = cells.slice(1);
            const shift = Math.max(0, ...others.map(c => c.missing || base.missing ? 0
                : Math.max(Math.abs(c.dist.pct.green - base.dist.pct.green), Math.abs(c.dist.pct.red - base.dist.pct.red))));
            const flips = Math.max(0, ...others.map(c => c.trans ? c.trans.worse + c.trans.better : 0));
            const flipPct = Math.max(0, ...others.map(c => c.trans?.matched ? ((c.trans.worse + c.trans.better) / c.trans.matched) * 100 : 0));
            const missingDiff = others.some(c => c.missing !== base.missing);
            const changed = missingDiff || shift >= 0.05 || flips > 0;
            return { ...m, cells, procs, shift, flips, flipPct, size: Math.max(shift, flipPct), missingDiff, changed };
        };
        const out = [...meta.values()].map(m => buildRow(m, e => e.result.bySys.get(m.id), sysClassify));
        out.push(buildRow({ id: COMPOSITE_ID, name: "Cancer Score (composite)", group: "cancer", procNames: [] }, e => e.result.composite, compositeTier));
        return out;
    });

    const levelOf = r => r.changed ? "changed" : "none";
    const groups = [...new Set(rows.map(r => r.group))];
    const shown = rows.filter(r => groupFilter === "all" || r.group === groupFilter);
    const byLevel = Object.fromEntries(LEVELS.map(l => [l.id, shown.filter(r => levelOf(r) === l.id)
        .sort((a, b) => Number(b.missingDiff) - Number(a.missingDiff) || b.size - a.size)]));

    const toggle = id => setExpanded(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });

    // Summary facts for the tiles, over the scores shown by the group filter.
    // Clients: those in the baseline and at least one other version; a client counts as changed
    // when any shown score puts them in a different tier in any version.
    const matchedClients = ready.length > 1 ? (() => {
        const others = new Set(ready.slice(1).flatMap(v => Object.keys(v.clients)));
        return Object.keys(ready[0].clients).filter(id => others.has(id)).length;
    })() : 0;
    const flippedClients = new Set(shown.flatMap(r => r.cells.flatMap(c => c.trans ? c.trans.flipped.map(f => f.pid) : []))).size;
    // Largest move: the score where the most clients changed tier in one version.
    const flipsIn = c => c?.trans ? c.trans.worse + c.trans.better : 0;
    const largest = byLevel.changed.reduce((best, r) => {
        const cell = r.cells.slice(1).reduce((a, c) => flipsIn(c) > flipsIn(a) ? c : a, r.cells[1]);
        return !best || flipsIn(cell) > flipsIn(best.cell) ? { row: r, cell } : best;
    }, null);
    const openRow = id => {
        setExpanded(prev => new Set(prev).add(id));
        requestAnimationFrame(() => document.getElementById(`vc-row-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" }));
    };

    const assocLabel = v => v.assocId === BROWSER_ASSOC ? "This browser's associations" : `${v.assocId} · ${FROZEN.find(a => a.id === v.assocId)?.label ?? ""}`;

    const exportSummary = () => {
        const header = ["group", "system", "version", "client_file", "associations", "weights", "n", "green_n", "yellow_n", "red_n", "green_pct", "yellow_pct", "red_pct", "d_green_pp", "d_yellow_pp", "d_red_pp", "matched_n", "worse_n", "better_n"];
        const out = [header];
        rows.forEach(r => r.cells.forEach((c, i) => {
            const v = ready[i];
            if (c.missing) { out.push([GROUP_LABELS[r.group] ?? r.group, r.name, v.name, v.fileName, assocLabel(v), weightsLabel(v), "not in version"]); return; }
            const b = r.cells[0];
            const d = t => i > 0 && !b.missing && b.dist.n ? (c.dist.pct[t] - b.dist.pct[t]).toFixed(2) : "";
            out.push([GROUP_LABELS[r.group] ?? r.group, r.name, v.name, v.fileName, assocLabel(v), weightsLabel(v), c.dist.n,
                c.dist.counts.green, c.dist.counts.yellow, c.dist.counts.red,
                c.dist.pct.green.toFixed(2), c.dist.pct.yellow.toFixed(2), c.dist.pct.red.toFixed(2),
                d("green"), d("yellow"), d("red"),
                c.trans?.matched ?? "", c.trans?.worse ?? "", c.trans?.better ?? ""]);
        }));
        downloadCSV("version_compare_summary.csv", out);
    };

    const exportClients = () => {
        const header = ["client_id", "client", "group", "system", ...ready.flatMap(v => [`${v.name} score`, `${v.name} tier`])];
        const out = [header];
        const pids = [...new Set(ready.flatMap(v => Object.keys(v.clients)))];
        rows.forEach(r => {
            const classify = r.id === COMPOSITE_ID ? compositeTier : s => tierOf(s, sysYellowCutoff, sysRedCutoff);
            const maps = scored.map(e => r.id === COMPOSITE_ID ? e.result.composite : e.result.bySys.get(r.id));
            pids.forEach(pid => {
                out.push([pid, labelFor(pid), GROUP_LABELS[r.group] ?? r.group, r.name, ...maps.flatMap(m => {
                    const s = m?.get(pid)?.score;
                    return s == null ? ["", ""] : [s.toFixed(2), TIER_LABEL[classify(s)]];
                })]);
            });
        });
        downloadCSV("version_compare_clients.csv", out);
    };

    const matchNote = i => {
        if (i === 0 || !ready[0]) return null;
        const base = new Set(Object.keys(ready[0].clients));
        const ids = Object.keys(ready[i].clients);
        const matched = ids.filter(id => base.has(id)).length;
        return `${matched} of ${ids.length} clients match`;
    };

    // Group filter: plain text options; the active one is Dark Blue, since it sits on the Serenity controls panel.
    const segment = active => ({ padding: "4px 12px", fontSize: 12, borderRadius: 8, border: "none", cursor: "pointer", fontFamily: FONT, background: active ? MY.darkBlue : "transparent", color: active ? MY.white : MY.darkBlue, fontWeight: active ? 500 : 400 });
    const tile = { background: MY.serenity, color: MY.darkBlue, borderRadius: 12, padding: "16px 24px", textDecoration: "none", display: "block" };
    const tileNum = { ...HEAD, ...NUM, fontSize: 32, lineHeight: 1 };
    const tileOf = { fontFamily: FONT, fontWeight: 400, fontSize: 15, color: MY.darkBlueGrey };
    const tileLabel = { fontSize: 13, marginTop: 8, color: MY.darkBlue, ...NUM };
    const compare = ready.slice(1);
    const colTemplate = `260px repeat(${compare.length}, minmax(320px, 1fr))`;

    const renderRow = r => {
        const open = expanded.has(r.id);
        return (
            <div key={r.id} id={`vc-row-${r.id}`} style={{ background: open ? MY.tint : "transparent", borderRadius: 8, scrollMarginTop: 72 }}>
                <div onClick={() => toggle(r.id)} role="button" tabIndex={0} aria-expanded={open}
                    onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(r.id); } }}
                    className="vc-row"
                    style={{ display: "grid", gridTemplateColumns: colTemplate, columnGap: 24, padding: "12px", cursor: "pointer", alignItems: "center", borderRadius: 8 }}>
                    <div style={{ display: "flex", gap: 8, alignItems: "baseline" }}>
                        <span aria-hidden style={{ color: MY.blueGrey, width: 10 }}>{open ? "▾" : "▸"}</span>
                        <span>
                            <span style={{ fontSize: 14, color: MY.darkBlue, fontWeight: r.id === COMPOSITE_ID ? 500 : 400 }}>{r.name}</span>
                            {groupFilter === "all" && <span style={{ display: "block", fontSize: 11, ...muted, marginTop: 4 }}>{GROUP_LABELS[r.group] ?? r.group}</span>}
                        </span>
                    </div>
                    {r.cells.slice(1).map((c, i) => <ChangeCell key={i} base={r.cells[0]} cell={c} />)}
                </div>
                {open && <RowDetail row={r} versions={ready} labelFor={labelFor} diffFor={diffFor} />}
            </div>
        );
    };

    return (
        // One page wrapper sets the width for every block below it.
        <div style={{ ...PAGE, fontFamily: FONT, color: MY.darkBlue, paddingTop: 48, paddingBottom: 96 }}>
            <header style={{ marginBottom: 48 }}>
                <h1 style={{ ...HEAD, fontSize: 28 }}>Version Compare</h1>
                <p style={{ fontSize: 14, ...muted, marginTop: 8, lineHeight: 1.6 }}>
                    Score the same cohort under different versions and see which scores move clients between colour tiers.
                    Each version takes its own client file (that's where reference ranges come from), an association version and a set of weights.
                    Every version is compared with the baseline. Clients are matched across files by barcode, then test ID, then MY ID.
                </p>
            </header>

            {/* The one section panel on the page (Serenity), holding Light Blue version cards. Two levels, no outlines. */}
            <section style={{ background: MY.serenity, borderRadius: 12, padding: 32 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 24 }}>
                    <h2 style={{ ...HEAD, fontSize: 22 }}>Versions</h2>
                    {/* On a Serenity panel, buttons are Dark Blue with a white label. */}
                    <button onClick={addVersion} style={{ ...secondaryButton, background: MY.darkBlue, color: MY.white, fontWeight: 500 }}>+ Add version</button>
                </div>
                <div style={{ display: "flex", gap: 24, flexWrap: "wrap", alignItems: "stretch" }}>
                    {versions.map((v, i) => (
                        <VersionCard key={v.uid} v={v} index={i} hasBrowserAssoc={!!browserSystems}
                            onChange={patch => update(v.uid, patch)} onRemove={() => remove(v.uid)} onMakeBaseline={() => makeBaseline(v.uid)}
                            canRemove={versions.length > 1} />
                    ))}
                </div>
            </section>

            <section style={{ marginTop: 64 }}>
                <h2 style={{ ...HEAD, fontSize: 22, marginBottom: 8 }}>What changed</h2>
                {ready.length === 0 ? (
                    <p style={{ fontSize: 14, ...muted }}>Upload a client file for the baseline to get started.</p>
                ) : compare.length === 0 ? (
                    <p style={{ fontSize: 14, ...muted }}>Upload a client file for a second version to see what changes.</p>
                ) : (
                    <>
                        <p style={{ fontSize: 13, ...muted, marginBottom: 20, lineHeight: 1.6 }}>
                            The bar shows the share of clients who moved to a worse tier (left) or a better tier (right) compared with {ready[0].name}.
                        </p>

                        {/* Summary tiles: the one place cards are used for results. Plain facts, no thresholds. */}
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 24, marginBottom: 32 }}>
                            <a href="#vc-changed" style={tile}>
                                <div style={tileNum}>{byLevel.changed.length} <span style={tileOf}>of {shown.length}</span></div>
                                <div style={tileLabel}>Scores that changed</div>
                            </a>
                            <div style={tile}>
                                <div style={tileNum}>{flippedClients} <span style={tileOf}>of {matchedClients}</span></div>
                                <div style={tileLabel}>Clients who changed tier in at least one score</div>
                            </div>
                            {largest && flipsIn(largest.cell) > 0 ? (
                                <button onClick={() => openRow(largest.row.id)} title="Show this score" style={{ ...tile, border: "none", textAlign: "left", cursor: "pointer", fontFamily: FONT }}>
                                    <div style={{ ...HEAD, fontSize: 20, lineHeight: 1.2 }}>{largest.row.name}</div>
                                    <div style={tileLabel}>
                                        Largest move: {largest.cell.trans.worse > 0 && <><Worse /> {largest.cell.trans.worse} worse</>}
                                        {largest.cell.trans.worse > 0 && largest.cell.trans.better > 0 && ", "}
                                        {largest.cell.trans.better > 0 && <><Better /> {largest.cell.trans.better} better</>}
                                    </div>
                                </button>
                            ) : (
                                <div style={tile}>
                                    <div style={{ ...HEAD, fontSize: 20, lineHeight: 1.2 }}>None</div>
                                    <div style={tileLabel}>Largest move: no clients changed tier</div>
                                </div>
                            )}
                        </div>

                        {/* Controls panel (Serenity, like the Versions panel). Inside it, fills step to Light Blue
                            or Dark Blue, and one rule separates the filter row from the settings. */}
                        <div style={{ background: MY.serenity, borderRadius: 12, padding: "16px 24px", marginBottom: 32 }}>
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 24, alignItems: "center", paddingBottom: 16 }}>
                                <div role="group" aria-label="Filter by group" style={{ display: "flex", gap: 4 }}>
                                    <button onClick={() => setGroupFilter("all")} style={segment(groupFilter === "all")}>All</button>
                                    {groups.map(g => <button key={g} onClick={() => setGroupFilter(g)} style={segment(groupFilter === g)}>{GROUP_LABELS[g] ?? g}</button>)}
                                </div>
                                <span style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
                                    <button onClick={exportSummary} style={{ ...secondaryButton, background: MY.lightBlue }}>Export summary CSV</button>
                                    <button onClick={exportClients} style={{ ...secondaryButton, background: MY.lightBlue }}>Export client scores CSV</button>
                                </span>
                            </div>
                            <div style={{ fontSize: 12, ...muted, display: "flex", flexDirection: "column", gap: 8, paddingTop: 16, borderTop: `1px solid ${MY.rule}` }}>
                                <span style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                                    System tiers: green from <NumberInput value={sysYellowCutoff} onChange={setSysYellowCutoff} label="Green from" />
                                    red below <NumberInput value={sysRedCutoff} onChange={setSysRedCutoff} label="Red below" />
                                    Cancer Score uses its own {CANCER_CLASSIFICATIONS.map(c => c.min).filter(Boolean).join("/")} scale.
                                </span>
                            </div>
                        </div>

                        <div style={{ overflowX: "auto" }}>
                            <div style={{ minWidth: 260 + compare.length * 344 }}>
                                {/* Column headers: the one rule on the page sits under this row. */}
                                <div style={{ display: "grid", gridTemplateColumns: colTemplate, columnGap: 24, padding: "0 12px 12px", borderBottom: `1px solid ${MY.rule}` }}>
                                    <div style={{ ...eyebrow, alignSelf: "end" }}>Score</div>
                                    {compare.map((v, i) => (
                                        <div key={v.uid}>
                                            <div style={{ fontSize: 15, fontWeight: 500, color: MY.darkBlue }}>{v.name || `Version ${i + 2}`} <span style={{ fontSize: 12, fontWeight: 400, ...muted }}>vs {ready[0].name}</span></div>
                                            <div style={{ fontSize: 11, ...muted, marginTop: 4, lineHeight: 1.4 }}>{assocLabel(v)} · {weightsLabel(v)} · {matchNote(i + 1)}</div>
                                        </div>
                                    ))}
                                </div>

                                {LEVELS.map(l => (
                                    <div key={l.id} id={`vc-${l.id}`} style={{ scrollMarginTop: 72 }}>
                                        <h3 style={{ ...HEAD, fontSize: 18, padding: "48px 12px 8px", display: "flex", gap: 8, alignItems: "baseline" }}>
                                            {l.title} <span style={{ fontFamily: FONT, fontSize: 13, fontWeight: 400, ...muted, ...NUM }}>{byLevel[l.id].length}</span>
                                        </h3>
                                        {byLevel[l.id].length === 0 ? <p style={{ fontSize: 13, ...muted, padding: "0 12px" }}>{l.empty}</p>
                                            : l.id === "none"
                                                ? <p style={{ fontSize: 13, ...muted, padding: "0 12px", lineHeight: 1.7 }}>{byLevel.none.map(r => r.name).join(", ")}</p>
                                                : byLevel[l.id].map(renderRow)}
                                    </div>
                                ))}
                            </div>
                        </div>
                    </>
                )}
            </section>

            {/* Reference: open any association version to see what's in it. */}
            <section style={{ marginTop: 64 }}>
                <h2 style={{ ...HEAD, fontSize: 22, marginBottom: 8 }}>Association versions</h2>
                <p style={{ fontSize: 13, ...muted, lineHeight: 1.6, marginBottom: 12 }}>
                    Open a version to see its health systems, diseases and Cancer Processes, with each biomarker and its direction.
                </p>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "8px 24px" }}>
                    {FROZEN.map(a => <button key={a.id} onClick={() => setPreview(a.id)} style={{ ...textButton, fontSize: 14 }}>{a.id} · {a.label}</button>)}
                    {browserSystems && <button onClick={() => setPreview(BROWSER_ASSOC)} style={{ ...textButton, fontSize: 14 }}>This browser's associations</button>}
                </div>
            </section>
            {preview && (
                <AssocPreview
                    title={preview === BROWSER_ASSOC ? "This browser's associations" : `${preview} · ${FROZEN.find(a => a.id === preview)?.label ?? ""}`}
                    date={FROZEN.find(a => a.id === preview)?.date}
                    notes={assocNotes(preview)}
                    systems={systemsFor(preview)}
                    onClose={() => setPreview(null)} />
            )}
        </div>
    );
}
