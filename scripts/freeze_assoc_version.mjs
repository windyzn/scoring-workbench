// Freeze the built-in associations (health systems, diseases, cancer) as a named version, so
// Version Compare can keep scoring against it after the associations change.
//
// Usage: node scripts/freeze_assoc_version.mjs <id> "<label>" [YYYY-MM-DD] --note "<what changed>" [--note ...]
//   e.g. node scripts/freeze_assoc_version.mjs v4 "MYMet 2.1" 2027-01-15 --note "Adds Panel C biomarkers."
//
// Each --note is one line in the version's "About this version" notes on the Version Compare page.
// Write them for someone choosing between versions: what changed since the last version and why.
// The page lists the exact biomarker differences itself, so the notes don't need to.
//
// Run it whenever you bump ASSOC_VERSION in src/App.jsx: it writes
// src/data/assoc-versions/<id>.json, which the Version Compare view picks up automatically.
import { writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SYSTEMS, DISEASE_SYSTEMS } from "../src/data/associations.js";
import { CANCER_SYSTEMS } from "../src/data/cancer.js";

const args = process.argv.slice(2);
const notes = [];
const positional = [];
for (let i = 0; i < args.length; i++) {
    if (args[i] === "--note") notes.push(args[++i]);
    else if (args[i] !== "--force") positional.push(args[i]);
}
const [id, label, date = new Date().toISOString().slice(0, 10)] = positional;
if (!id || !label || !/^[a-z0-9_-]+$/i.test(id)) {
    console.error('Usage: node scripts/freeze_assoc_version.mjs <id> "<label>" [YYYY-MM-DD] --note "<what changed>" [--note ...]');
    process.exit(1);
}
const out = fileURLToPath(new URL(`../src/data/assoc-versions/${id}.json`, import.meta.url));
if (existsSync(out) && !process.argv.includes("--force")) {
    console.error(`${out} already exists. Frozen versions shouldn't change; pass --force to overwrite.`);
    process.exit(1);
}
const systems = [
    ...SYSTEMS.map(s => ({ ...s, group: "health" })),
    ...DISEASE_SYSTEMS.map(s => ({ ...s, group: "disease" })),
    ...CANCER_SYSTEMS.map(s => ({ ...s, group: "cancer" })),
];
if (!notes.length || notes.some(n => !n)) {
    console.error('Add at least one --note "<what changed>" so people comparing versions know what this one is.');
    process.exit(1);
}
writeFileSync(out, JSON.stringify({ id, label, date, notes, systems }, null, 1) + "\n");
console.log(`Froze ${systems.length} systems as ${id} (${label}) -> ${out}`);
