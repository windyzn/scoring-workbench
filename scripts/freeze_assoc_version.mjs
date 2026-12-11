// Freeze the built-in associations (health systems, diseases, cancer) as a named version, so
// Version Compare can keep scoring against it after the associations change.
//
// Usage: node scripts/freeze_assoc_version.mjs <id> "<label>" [YYYY-MM-DD]
//   e.g. node scripts/freeze_assoc_version.mjs v4 "MYMet 2.1" 2027-01-15
//
// Run it whenever you bump ASSOC_VERSION in src/App.jsx: it writes
// src/data/assoc-versions/<id>.json, which the Version Compare view picks up automatically.
import { writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SYSTEMS, DISEASE_SYSTEMS } from "../src/data/associations.js";
import { CANCER_SYSTEMS } from "../src/data/cancer.js";

const [id, label, date = new Date().toISOString().slice(0, 10)] = process.argv.slice(2);
if (!id || !label || !/^[a-z0-9_-]+$/i.test(id)) {
    console.error('Usage: node scripts/freeze_assoc_version.mjs <id> "<label>" [YYYY-MM-DD]');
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
writeFileSync(out, JSON.stringify({ id, label, date, systems }, null, 1) + "\n");
console.log(`Froze ${systems.length} systems as ${id} (${label}) -> ${out}`);
