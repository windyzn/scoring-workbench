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
import { useState, useRef } from "react";
import { C, T } from "./theme.js";
import {
    parseCSV, buildClients, isAdminPortalFormat, buildClientFromAdminPortal,
    computeSystem, computeCancerDomain, withDbMarkerNames, parseWeightRows,
    CANCER_CLASSIFICATIONS, DEFAULT_PARAMS,
} from "./scoring.js";

// Frozen association versions, newest first. Add one with scripts/freeze_assoc_version.mjs.
const FROZEN = Object.values(import.meta.glob("./data/assoc-versions/*.json", { eager: true, import: "default" }))
    .map(v => ({ ...v, systems: v.systems.map(withDbMarkerNames) }))
    .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
const BROWSER_ASSOC = "browser";

const GROUP_LABELS = { health: "Health Systems", disease: "Diseases", cancer: "Cancer" };
const COMPOSITE_ID = "__cancer_composite";
const TIERS = ["green", "yellow", "red"];
const TIER_RANK = { red: 0, yellow: 1, green: 2 };
const TIER_COLOUR = { green: C.teal, yellow: C.fair, red: C.critical };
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
const fmtPp = v => `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(1)}pp`;
const fmtScore = v => v == null ? "—" : Math.floor(v);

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

// ─── Small pieces ─────────────────────────────────────────────────────────────
function DistBar({ pct, height = 10 }) {
    return (
        <div style={{ display: "flex", height, borderRadius: 3, overflow: "hidden", background: C.iceLight }}>
            {TIERS.map(t => pct[t] > 0 && <div key={t} style={{ width: `${pct[t]}%`, background: TIER_COLOUR[t] }} title={`${TIER_LABEL[t]} ${fmtPct(pct[t])}`} />)}
        </div>
    );
}

function DistCell({ dist, base, trans, missing }) {
    if (missing) return <div style={{ fontSize: 11, color: C.textFaint, fontStyle: "italic" }}>Not in this association version</div>;
    if (!dist.n) return <div style={{ fontSize: 11, color: C.textFaint }}>No scores</div>;
    return (
        <div>
            <DistBar pct={dist.pct} />
            <div style={{ display: "flex", gap: 8, marginTop: 4, fontSize: 11, fontFamily: T.mono, color: C.textSecond }}>
                {TIERS.map(t => <span key={t}><span style={{ color: TIER_COLOUR[t], fontWeight: 700 }}>{t[0].toUpperCase()}</span> {fmtPct(dist.pct[t])}</span>)}
                <span style={{ color: C.textFaint }}>n={dist.n}</span>
            </div>
            {base && base.n > 0 && (
                <div style={{ display: "flex", gap: 8, marginTop: 2, fontSize: 11, fontFamily: T.mono }}>
                    {["green", "red"].map(t => {
                        const d = dist.pct[t] - base.pct[t];
                        // More green is good, more red is bad.
                        const good = t === "green" ? d > 0 : d < 0;
                        return <span key={t} style={{ color: Math.abs(d) < 0.05 ? C.textFaint : good ? C.green : C.critical }}>{t[0].toUpperCase()} {fmtPp(d)}</span>;
                    })}
                </div>
            )}
            {trans && (
                <div style={{ marginTop: 2, fontSize: 11, color: C.textMuted }}>
                    {trans.matched === 0 ? "No matched clients"
                        : trans.worse + trans.better === 0 ? "No tier flips"
                        : <><span style={{ color: trans.worse ? C.critical : C.textFaint }}>▼ {trans.worse} worse</span>{"  "}<span style={{ color: trans.better ? C.green : C.textFaint }}>▲ {trans.better} better</span></>}
                </div>
            )}
        </div>
    );
}

function TransitionMatrix({ matrix, baseName, candName }) {
    const cell = { padding: "3px 8px", textAlign: "right", fontFamily: T.mono, fontSize: 11 };
    return (
        <table style={{ borderCollapse: "collapse" }}>
            <thead>
                <tr>
                    <th style={{ ...cell, textAlign: "left", color: C.textFaint, fontWeight: 400 }}>{baseName} ↓ / {candName} →</th>
                    {TIERS.map(t => <th key={t} style={{ ...cell, color: TIER_COLOUR[t] }}>{TIER_LABEL[t]}</th>)}
                </tr>
            </thead>
            <tbody>
                {TIERS.map(a => (
                    <tr key={a}>
                        <td style={{ ...cell, textAlign: "left", color: TIER_COLOUR[a], fontWeight: 700 }}>{TIER_LABEL[a]}</td>
                        {TIERS.map(b => {
                            const v = matrix[a][b];
                            const moved = a !== b && v > 0;
                            const worse = TIER_RANK[b] < TIER_RANK[a];
                            return <td key={b} style={{ ...cell, color: !v ? C.textFaint : moved ? (worse ? C.critical : C.green) : C.textPrimary, fontWeight: moved ? 700 : 400, background: a === b ? C.white : "transparent" }}>{v}</td>;
                        })}
                    </tr>
                ))}
            </tbody>
        </table>
    );
}

function RowDetail({ row, versions, labelFor }) {
    const [showAll, setShowAll] = useState(false);
    const base = row.cells[0];
    const candidates = row.cells.slice(1).map((c, i) => ({ c, v: versions[i + 1] })).filter(({ c }) => !c.missing && c.trans);
    return (
        <div style={{ padding: "12px 0 16px 16px", display: "flex", flexDirection: "column", gap: 18 }}>
            {candidates.length === 0 && <div style={{ fontSize: 12, color: C.textMuted }}>Add a second version with this {row.id === COMPOSITE_ID ? "score" : "system"} to see tier changes.</div>}
            {candidates.map(({ c, v }) => {
                const list = showAll ? c.trans.flipped : c.trans.flipped.slice(0, 15);
                return (
                    <div key={v.uid} style={{ display: "flex", gap: 32, flexWrap: "wrap", alignItems: "flex-start" }}>
                        <div>
                            <div style={{ fontSize: 11, color: C.textMuted, marginBottom: 6 }}>
                                <strong style={{ color: C.textPrimary }}>{versions[0].name}</strong> → <strong style={{ color: C.textPrimary }}>{v.name}</strong> · {c.trans.matched} matched clients
                            </div>
                            <TransitionMatrix matrix={c.trans.matrix} baseName={versions[0].name} candName={v.name} />
                        </div>
                        <div style={{ minWidth: 260 }}>
                            <div style={{ fontSize: 11, color: C.textMuted, marginBottom: 6 }}>Clients who changed tier ({c.trans.flipped.length})</div>
                            {c.trans.flipped.length === 0 ? <div style={{ fontSize: 11, color: C.textFaint }}>None</div> : (
                                <div style={{ display: "grid", gridTemplateColumns: "auto auto auto", columnGap: 14, rowGap: 2, fontSize: 11, fontFamily: T.mono }}>
                                    {list.map(f => [
                                        <span key={f.pid + "a"} style={{ color: C.textSecond }}>{labelFor(f.pid)}</span>,
                                        <span key={f.pid + "b"}><span style={{ color: TIER_COLOUR[f.from] }}>{fmtScore(f.before)}</span> → <span style={{ color: TIER_COLOUR[f.to] }}>{fmtScore(f.after)}</span></span>,
                                        <span key={f.pid + "c"} style={{ color: TIER_RANK[f.to] < TIER_RANK[f.from] ? C.critical : C.green }}>{TIER_LABEL[f.from]} → {TIER_LABEL[f.to]}</span>,
                                    ])}
                                </div>
                            )}
                            {c.trans.flipped.length > 15 && (
                                <button onClick={() => setShowAll(s => !s)} style={{ marginTop: 6, background: "none", border: "none", padding: 0, color: C.steel, fontSize: 11, cursor: "pointer", textDecoration: "underline" }}>
                                    {showAll ? "Show fewer" : `Show all ${c.trans.flipped.length}`}
                                </button>
                            )}
                        </div>
                    </div>
                );
            })}
            {row.procs.length > 0 && (
                <div>
                    <div style={{ fontSize: 11, color: C.textMuted, marginBottom: 6 }}>Health areas</div>
                    <div style={{ display: "grid", gridTemplateColumns: `220px repeat(${versions.length}, minmax(150px, 1fr))`, columnGap: 16, rowGap: 6, alignItems: "center" }}>
                        {row.procs.map(pr => [
                            <div key={pr.name} style={{ fontSize: 11, color: C.textSecond }}>{pr.name}</div>,
                            ...pr.cells.map((pc, i) => (
                                <div key={pr.name + i}>
                                    {pc.missing ? <span style={{ fontSize: 10, color: C.textFaint, fontStyle: "italic" }}>Not in this version</span> : pc.dist.n === 0 ? <span style={{ fontSize: 10, color: C.textFaint }}>No scores</span> : (
                                        <>
                                            <DistBar pct={pc.dist.pct} height={6} />
                                            <div style={{ fontSize: 10, fontFamily: T.mono, color: C.textMuted, marginTop: 2 }}>
                                                {TIERS.map(t => `${t[0].toUpperCase()} ${fmtPct(pc.dist.pct[t])}`).join("  ")}
                                                {i > 0 && pr.cells[0].dist?.n > 0 && <span style={{ color: C.textFaint }}>{`  (G ${fmtPp(pc.dist.pct.green - pr.cells[0].dist.pct.green)})`}</span>}
                                            </div>
                                        </>
                                    )}
                                </div>
                            )),
                        ])}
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
    const input = { width: "100%", boxSizing: "border-box", padding: "5px 8px", fontSize: 12, border: `1px solid ${C.border}`, borderRadius: 6, background: C.surface, color: C.textPrimary, fontFamily: T.body };
    const label = { fontSize: 10, color: C.textFaint, textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: 3 };
    const nClients = v.clients ? Object.keys(v.clients).length : 0;
    return (
        <div style={{ background: index === 0 ? C.white : C.surface, borderRadius: 10, padding: 14, width: 250, flexShrink: 0, display: "flex", flexDirection: "column", gap: 10, boxShadow: "0 1px 4px rgba(24,55,75,0.06)" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span style={{ fontSize: 10, color: index === 0 ? C.steel : C.textFaint, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.1em" }}>
                    {index === 0 ? "Baseline" : `Compare ${index}`}
                </span>
                <span style={{ display: "flex", gap: 10 }}>
                    {index > 0 && <button onClick={onMakeBaseline} style={{ background: "none", border: "none", padding: 0, color: C.steel, fontSize: 11, cursor: "pointer" }}>Make baseline</button>}
                    {canRemove && <button onClick={onRemove} title="Remove this version" style={{ background: "none", border: "none", padding: 0, color: C.textFaint, fontSize: 14, cursor: "pointer", lineHeight: 1 }}>×</button>}
                </span>
            </div>
            <input value={v.name} onChange={e => onChange({ name: e.target.value })} placeholder="Name this version"
                style={{ ...input, fontSize: 14, fontFamily: T.display, fontWeight: 700, border: "none", padding: "2px 0", background: "transparent" }} />
            <div>
                <div style={label}>Client data</div>
                <div onClick={() => fileRef.current?.click()}
                    onDragOver={e => { e.preventDefault(); setDragOver(true); }}
                    onDragLeave={() => setDragOver(false)}
                    onDrop={e => { e.preventDefault(); setDragOver(false); load(e.dataTransfer.files[0]); }}
                    style={{ ...input, cursor: "pointer", background: dragOver ? C.iceLight : C.white, border: `1px dashed ${v.error ? C.critical : C.iceMid}`, color: v.clients ? C.textPrimary : C.textMuted }}>
                    {loading ? "Reading…" : v.clients ? <><span style={{ wordBreak: "break-all" }}>{v.fileName}</span><span style={{ color: C.textFaint }}> · {nClients} client{nClients === 1 ? "" : "s"}</span></> : "Drop a CSV or click to upload"}
                </div>
                <input ref={fileRef} type="file" accept=".csv,text/csv" style={{ display: "none" }} onChange={e => { load(e.target.files[0]); e.target.value = ""; }} />
                {v.error && <div style={{ fontSize: 11, color: C.critical, marginTop: 4 }}>{v.error}</div>}
            </div>
            <div>
                <div style={label}>Associations</div>
                <select value={v.assocId} onChange={e => onChange({ assocId: e.target.value })} style={input}>
                    {FROZEN.map(a => <option key={a.id} value={a.id}>{a.id} · {a.label}</option>)}
                    {(hasBrowserAssoc || v.assocId === BROWSER_ASSOC) && <option value={BROWSER_ASSOC}>This browser's associations (workbench Associations tab)</option>}
                </select>
            </div>
            <div>
                <div style={label}>Weights</div>
                <div style={{ ...input, display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}>
                    <span style={{ wordBreak: "break-all" }}>{weightsLabel(v)}</span>
                    {v.weights
                        ? <button onClick={() => onChange({ weights: null, weightsError: "" })} title="Go back to default weights" style={{ background: "none", border: "none", padding: 0, color: C.textFaint, fontSize: 13, cursor: "pointer", lineHeight: 1 }}>×</button>
                        : <button onClick={() => weightsRef.current?.click()} style={{ background: "none", border: "none", padding: 0, color: C.steel, fontSize: 11, cursor: "pointer", whiteSpace: "nowrap" }}>Upload CSV</button>}
                </div>
                <input ref={weightsRef} type="file" accept=".csv,text/csv" style={{ display: "none" }} onChange={e => { loadWeights(e.target.files[0]); e.target.value = ""; }} />
                {v.weightsError && <div style={{ fontSize: 11, color: C.critical, marginTop: 4 }}>{v.weightsError}</div>}
                {!v.weights && !v.weightsError && <div style={{ fontSize: 10, color: C.textFaint, marginTop: 3 }}>Use a weights CSV from the workbench's profile export.</div>}
            </div>
        </div>
    );
}

function NumberInput({ value, onChange }) {
    return <input type="number" min={0} max={100} value={value} onChange={e => onChange(Math.max(0, Math.min(100, Number(e.target.value) || 0)))}
        style={{ width: 46, padding: "2px 4px", fontSize: 11, fontFamily: T.mono, border: `1px solid ${C.border}`, borderRadius: 4, color: C.textPrimary }} />;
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
export default function VersionCompare({ versions, setVersions, browserSystems, card, sysYellowCutoff, setSysYellowCutoff, sysRedCutoff, setSysRedCutoff, procYellowCutoff, procRedCutoff }) {
    const [groupFilter, setGroupFilter] = useState("all");
    const [sortBy, setSortBy] = useState("default");
    const [changedOnly, setChangedOnly] = useState(false);
    const [expanded, setExpanded] = useState(() => new Set());

    const update = (uid, patch) => setVersions(vs => vs.map(v => v.uid === uid ? { ...v, ...patch } : v));
    const remove = uid => setVersions(vs => vs.filter(v => v.uid !== uid));
    const makeBaseline = uid => setVersions(vs => [vs.find(v => v.uid === uid), ...vs.filter(v => v.uid !== uid)]);
    const addVersion = () => setVersions(vs => [...vs, makeVersion(vs.length + 1)]);

    const systemsFor = assocId => assocId === BROWSER_ASSOC ? (browserSystems ?? []) : (FROZEN.find(a => a.id === assocId)?.systems ?? []);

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
            const shift = Math.max(0, ...cells.slice(1).map(c => c.missing || base.missing ? 0
                : Math.max(Math.abs(c.dist.pct.green - base.dist.pct.green), Math.abs(c.dist.pct.red - base.dist.pct.red))));
            const flips = Math.max(0, ...cells.slice(1).map(c => c.trans ? c.trans.worse + c.trans.better : 0));
            const changed = cells.some(c => c.missing !== cells[0].missing) || shift >= 0.05 || flips > 0;
            return { ...m, cells, procs, shift, flips, changed };
        };
        const out = [...meta.values()].map(m => buildRow(m, e => e.result.bySys.get(m.id), sysClassify));
        out.push(buildRow({ id: COMPOSITE_ID, name: "Cancer Score (composite)", group: "cancer", procNames: [] }, e => e.result.composite, compositeTier));
        return out;
    });

    const groups = [...new Set(rows.map(r => r.group))];
    let shown = rows.filter(r => (groupFilter === "all" || r.group === groupFilter) && (!changedOnly || r.changed));
    if (sortBy === "shift") shown = [...shown].sort((a, b) => b.shift - a.shift || b.flips - a.flips);
    if (sortBy === "flips") shown = [...shown].sort((a, b) => b.flips - a.flips || b.shift - a.shift);

    const toggle = id => setExpanded(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });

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
        return `${matched} of ${ids.length} clients match ${ready[0].name}`;
    };

    const pill = active => ({ padding: "4px 10px", fontSize: 11, borderRadius: 6, border: "none", cursor: "pointer", fontFamily: T.body, background: active ? C.navy : "transparent", color: active ? C.white : C.textSecond });
    const colTemplate = `240px repeat(${ready.length}, minmax(190px, 1fr))`;

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 18, padding: "28px 32px 32px", boxSizing: "border-box" }}>
            <div>
                <div style={{ fontFamily: T.display, fontSize: 22, color: C.textPrimary }}>Version Compare</div>
                <div style={{ fontSize: 12, color: C.textMuted, marginTop: 4, maxWidth: 760, lineHeight: 1.5 }}>
                    Score the same cohort under different versions and compare how clients spread across the colour tiers.
                    Each version takes its own client file (that's where reference ranges come from), an association version and a set of weights.
                    The first version is the baseline. Clients are matched across files by barcode, then test ID, then MY ID.
                </div>
            </div>

            <div style={{ display: "flex", gap: 12, overflowX: "auto", paddingBottom: 4, alignItems: "stretch" }}>
                {versions.map((v, i) => (
                    <VersionCard key={v.uid} v={v} index={i} hasBrowserAssoc={!!browserSystems}
                        onChange={patch => update(v.uid, patch)} onRemove={() => remove(v.uid)} onMakeBaseline={() => makeBaseline(v.uid)}
                        canRemove={versions.length > 1} />
                ))}
                <button onClick={addVersion} style={{ width: 120, flexShrink: 0, borderRadius: 10, border: `1px dashed ${C.iceMid}`, background: "transparent", color: C.steel, fontSize: 12, cursor: "pointer", fontFamily: T.body }}>
                    + Add version
                </button>
            </div>

            {ready.length === 0 ? (
                <div style={{ ...card, color: C.textMuted, fontSize: 13 }}>Upload a client file for the baseline to see results.</div>
            ) : (
                <div style={card}>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 14, alignItems: "center", marginBottom: 14 }}>
                        <div style={{ display: "flex", background: C.white, borderRadius: 7, padding: 2 }}>
                            <button onClick={() => setGroupFilter("all")} style={pill(groupFilter === "all")}>All</button>
                            {groups.map(g => <button key={g} onClick={() => setGroupFilter(g)} style={pill(groupFilter === g)}>{GROUP_LABELS[g] ?? g}</button>)}
                        </div>
                        <label style={{ fontSize: 11, color: C.textSecond, display: "flex", gap: 6, alignItems: "center" }}>
                            Sort
                            <select value={sortBy} onChange={e => setSortBy(e.target.value)} style={{ fontSize: 11, padding: "3px 6px", borderRadius: 5, border: `1px solid ${C.border}` }}>
                                <option value="default">Association order</option>
                                <option value="shift">Biggest tier shift</option>
                                <option value="flips">Most clients changing tier</option>
                            </select>
                        </label>
                        <label style={{ fontSize: 11, color: C.textSecond, display: "flex", gap: 5, alignItems: "center", cursor: "pointer" }}>
                            <input type="checkbox" checked={changedOnly} onChange={e => setChangedOnly(e.target.checked)} /> Only rows that changed
                        </label>
                        <span style={{ fontSize: 11, color: C.textMuted, display: "flex", gap: 6, alignItems: "center" }}>
                            System tiers: green ≥ <NumberInput value={sysYellowCutoff} onChange={setSysYellowCutoff} /> red &lt; <NumberInput value={sysRedCutoff} onChange={setSysRedCutoff} />
                            <span style={{ color: C.textFaint }}>· Cancer Score uses its own {CANCER_CLASSIFICATIONS.map(c => c.min).filter(Boolean).join("/")} scale</span>
                        </span>
                        <span style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
                            <button onClick={exportSummary} style={{ padding: "5px 10px", fontSize: 11, borderRadius: 6, border: `1px solid ${C.border}`, background: C.surface, color: C.textSecond, cursor: "pointer" }}>Export summary CSV</button>
                            <button onClick={exportClients} style={{ padding: "5px 10px", fontSize: 11, borderRadius: 6, border: `1px solid ${C.border}`, background: C.surface, color: C.textSecond, cursor: "pointer" }}>Export client scores CSV</button>
                        </span>
                    </div>

                    <div style={{ overflowX: "auto" }}>
                        <div style={{ minWidth: 240 + ready.length * 200 }}>
                            {/* Column headers */}
                            <div style={{ display: "grid", gridTemplateColumns: colTemplate, columnGap: 16, padding: "0 0 8px", borderBottom: `1px solid ${C.border}` }}>
                                <div />
                                {ready.map((v, i) => (
                                    <div key={v.uid}>
                                        <div style={{ fontSize: 13, fontWeight: 700, color: C.textPrimary }}>{v.name || `Version ${i + 1}`}{i === 0 && <span style={{ fontSize: 10, color: C.steel, fontWeight: 400 }}> · baseline</span>}</div>
                                        <div style={{ fontSize: 10, color: C.textFaint, marginTop: 2 }}>{assocLabel(v)} · {weightsLabel(v)}</div>
                                        {i > 0 && <div style={{ fontSize: 10, color: C.textFaint }}>{matchNote(i)}</div>}
                                    </div>
                                ))}
                            </div>

                            {shown.length === 0 && <div style={{ fontSize: 12, color: C.textMuted, padding: "14px 0" }}>No rows changed between these versions.</div>}
                            {shown.map((r, idx) => {
                                const prev = shown[idx - 1];
                                const groupHeader = sortBy === "default" && groupFilter === "all" && (!prev || prev.group !== r.group);
                                const open = expanded.has(r.id);
                                return (
                                    <div key={r.id}>
                                        {groupHeader && <div style={{ fontSize: 10, color: C.textFaint, textTransform: "uppercase", letterSpacing: "0.12em", padding: "16px 0 4px" }}>{GROUP_LABELS[r.group] ?? r.group}</div>}
                                        <div onClick={() => toggle(r.id)} style={{ display: "grid", gridTemplateColumns: colTemplate, columnGap: 16, padding: "10px 0", cursor: "pointer", alignItems: "start", background: open ? C.white : "transparent" }}>
                                            <div style={{ fontSize: 12, color: C.textPrimary, display: "flex", gap: 6 }}>
                                                <span style={{ color: C.textFaint, width: 10 }}>{open ? "▾" : "▸"}</span>
                                                <span style={{ fontWeight: r.id === COMPOSITE_ID ? 700 : 400 }}>{r.name}</span>
                                            </div>
                                            {r.cells.map((c, i) => <DistCell key={i} dist={c.dist} missing={c.missing} base={i > 0 && !r.cells[0].missing ? r.cells[0].dist : null} trans={c.trans} />)}
                                        </div>
                                        {open && <RowDetail row={r} versions={ready} labelFor={labelFor} />}
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
