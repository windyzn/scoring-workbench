// Standalone Version Compare page, served at /scoring-workbench/compare/ (UNI-955). It's built
// from the same repo as the workbench and uses the same scoring engine and association files,
// so the two pages always score identically.
import { StrictMode, useState, useMemo } from "react";
import { createRoot } from "react-dom/client";
import VersionCompare, { makeVersion } from "../VersionCompare.jsx";
import { C, T } from "../theme.js";
import { withDbMarkerNames } from "../scoring.js";
import { SYSTEMS, DISEASE_SYSTEMS } from "../data/associations.js";
import { CANCER_SYSTEMS } from "../data/cancer.js";

const card = { background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: 20, boxShadow: "0 1px 4px rgba(24,55,75,0.04)" };

// The workbench saves its working copy of the associations to localStorage. Both pages share an
// origin, so read it the same way the workbench does: database spellings, with built-in levels
// as the base for any per-biomarker overrides. null when this browser has no saved copy.
function loadBrowserAssociations() {
    try {
        const saved = localStorage.getItem("myco_assoc_systems");
        if (!saved) return null;
        const defaults = new Map([...SYSTEMS, ...DISEASE_SYSTEMS, ...CANCER_SYSTEMS].map(s => [s.id, withDbMarkerNames(s)]));
        return JSON.parse(saved).map(withDbMarkerNames).map(s => {
            const def = defaults.get(s.id);
            return def?.levels ? { ...s, levels: { ...def.levels, ...(s.levels ?? {}) } } : s;
        });
    } catch { return null; }
}

function CompareApp() {
    const [versions, setVersions] = useState(() => [makeVersion(1), makeVersion(2)]);
    const [sysYellowCutoff, setSysYellowCutoff] = useState(91);
    const [sysRedCutoff, setSysRedCutoff] = useState(70);
    const browserSystems = useMemo(loadBrowserAssociations, []);
    return (
        <div style={{ minHeight: "100vh", background: C.white, fontFamily: T.body, color: C.textPrimary }}>
            <div style={{ background: C.navy, height: 50, display: "flex", alignItems: "center", gap: 14, padding: "0 22px", position: "sticky", top: 0, zIndex: 20, boxShadow: "0 2px 10px rgba(24,55,75,0.2)" }}>
                <span style={{ fontSize: 20, color: C.teal, fontFamily: T.display, fontStyle: "italic" }}>my</span>
                <div style={{ width: 1, height: 20, background: "#ffffff22" }} />
                <span style={{ fontSize: 10, color: C.iceLight, letterSpacing: "0.18em", textTransform: "uppercase" }}>Version Compare</span>
                <a href="../" style={{ marginLeft: "auto", fontSize: 11, color: C.iceMid, textDecoration: "none", border: "1px solid #2d607e", padding: "4px 10px", borderRadius: 6 }}>Scoring Workbench</a>
            </div>
            <VersionCompare versions={versions} setVersions={setVersions} browserSystems={browserSystems} card={card}
                sysYellowCutoff={sysYellowCutoff} setSysYellowCutoff={setSysYellowCutoff} sysRedCutoff={sysRedCutoff} setSysRedCutoff={setSysRedCutoff}
                procYellowCutoff={91} procRedCutoff={70} />
        </div>
    );
}

createRoot(document.getElementById("root")).render(<StrictMode><CompareApp /></StrictMode>);
