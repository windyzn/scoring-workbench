// Standalone Version Compare page, served at /scoring-workbench/compare/ (UNI-955). It's built
// from the same repo as the workbench and uses the same scoring engine and association files,
// so the two pages always score identically.
import { StrictMode, useState, useMemo } from "react";
import { createRoot } from "react-dom/client";
import VersionCompare, { makeVersion } from "../VersionCompare.jsx";
import { MY, FONT, PAGE } from "./design.js";
import logoUrl from "../../img/Molecular_You_Logo__White.svg";
import { withDbMarkerNames } from "../scoring.js";
import { SYSTEMS, DISEASE_SYSTEMS } from "../data/associations.js";
import { CANCER_SYSTEMS } from "../data/cancer.js";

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
        <div style={{ minHeight: "100vh", background: MY.lightBlue, fontFamily: FONT, color: MY.darkBlue }}>
            {/* Dark Blue bar against the Light Blue page: no rule or shadow needed. */}
            <nav style={{ background: MY.darkBlue, position: "sticky", top: 0, zIndex: 20 }}>
                <div style={{ ...PAGE, height: 56, display: "flex", alignItems: "center", gap: 24 }}>
                <img src={logoUrl} alt="Molecular You" style={{ height: 18, display: "block" }} />
                <span style={{ fontSize: 13, color: MY.serenity, letterSpacing: "0.04em" }}>Version Compare</span>
                <a href="../" style={{ marginLeft: "auto", fontSize: 13, color: MY.aquamarine, textUnderlineOffset: 3 }}>Open the Scoring Workbench</a>
                </div>
            </nav>
            <VersionCompare versions={versions} setVersions={setVersions} browserSystems={browserSystems}
                sysYellowCutoff={sysYellowCutoff} setSysYellowCutoff={setSysYellowCutoff} sysRedCutoff={sysRedCutoff} setSysRedCutoff={setSysRedCutoff}
                procYellowCutoff={91} procRedCutoff={70} />
        </div>
    );
}

createRoot(document.getElementById("root")).render(<StrictMode><CompareApp /></StrictMode>);
