// Design tokens for the Version Compare page (MY palette and type). The workbench keeps its own
// tokens in src/theme.js; this page doesn't use them.
export const MY = {
    darkBlue: "#18374B",      // headings, nav, primary text
    darkBlueGrey: "#3B5464",  // body and muted text (passes 4.5:1 on Light Blue and Serenity)
    blueGrey: "#61859D",      // icons, focus rings, large text only
    aquamarine: "#8CCFCF",    // accent fill, never text on light backgrounds
    serenity: "#D5E6EE",      // card and control fills
    lightBlue: "#F6FCFF",     // page background
    white: "#FFFFFF",
    rule: "rgba(97,133,157,0.35)",   // the one rule under the results header
    tint: "rgba(213,230,238,0.45)",  // open row / selected fill on the page background
    edge: "rgba(97,133,157,0.5)",    // input edge, only where a fill would add a third level
};

// MY health status scale for the three score tiers. These are fills and marks; text next to
// them stays Dark Blue or Dark Blue Grey.
export const TIER_FILL = { green: "#8CCFCF", yellow: "#D8C5AB", red: "#B97070" };
// Lighter versions for cell backgrounds behind Dark Blue numbers.
export const TIER_TINT = { green: "rgba(140,207,207,0.45)", yellow: "rgba(216,197,171,0.5)", red: "rgba(185,112,112,0.28)" };

// One content width for the whole page, set once on the page wrapper (and matched by the nav's
// inner row), so every block shares the same left and right edges.
export const PAGE = { width: "100%", maxWidth: 1200, margin: "0 auto", padding: "0 32px", boxSizing: "border-box" };

// Headings: Poppins 700. Body and UI: DM Sans (300, 400, 500). Numbers use tabular figures.
export const FONT = "'DM Sans', system-ui, sans-serif";
export const HEAD = { fontFamily: "'Poppins', system-ui, sans-serif", fontWeight: 700 };
export const NUM = { fontVariantNumeric: "tabular-nums" };
