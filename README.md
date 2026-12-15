# Molecular You — Biomarker Scoring Workbench

An internal tool for scientists to score and explore client biomarker lab data across seven health systems.

## What it does

- Loads client biomarker data via CSV upload or built-in demo personas
- Scores each biomarker (0–100) based on distance from reference range
- Aggregates scores up through processes and health systems
- Lets scientists apply manual weights per biomarker or process, conditional on colour (red/yellow) and direction (high/low)
- Supports multiple scoring profiles for side-by-side comparison
- Exports non-default weight configurations as CSV

## Version Compare

A separate page at [/scoring-workbench/compare/](https://windyzn.github.io/scoring-workbench/compare/), built from this repo with the same scoring engine. It scores one cohort under several named versions (client file, association version, weights) and shows what changed against a baseline: a summary shows how many scores changed, how many clients changed colour, and the largest move, then every changed score is listed largest first with the share of clients moving to a worse or better colour. Tabs filter the list to Health Systems, Diseases or Cancer, and the colour key above the list matches the tab (the Cancer tab shows the cancer processes and the Cancer Score separately). The colour cut-offs are shown but fixed on this page. Each association version carries short notes on what changed, and expanding a score shows how its associations differ from the baseline's (matched by MYCO ID). Any association version can be opened in a popup to browse its systems, health areas, biomarkers and directions.

## Tech stack

- React 18 + Vite
- No backend or database. Two pages from one Vite build (`vite.config.js`): the workbench (`index.html` → `src/App.jsx`) and Version Compare (`compare/index.html` → `src/compare/main.jsx` → `src/VersionCompare.jsx`). Both use `src/scoring.js` (scoring engine).
- Deployed via GitHub Actions → GitHub Pages

## Local development

```bash
npm install
npm run dev
```

## Deployment

Pushes to `main` automatically deploy to GitHub Pages via the workflow in `.github/workflows/deploy.yml`.

Live URL: https://windyzn.github.io/scoring-workbench/

## Documentation

See [scoring_documentation](https://molecularyou.atlassian.net/wiki/spaces/MY/pages/1263239169/System+Score+Algorithm) for the full specification of the scoring model, including biomarker colour classification, distance-based decay, weight override logic, and worked examples.
