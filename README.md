# FTeX — Zero-Latency, Static-Hosted LaTeX IDE

A free, open-source, offline-first alternative to Overleaf running **100% as a static site on GitHub Pages** with **`$0/month` recurring server costs**.

## Dual-Tier Zero-Latency Architecture

1. **Tier 1 — Incremental Live Typesetter (`< 10 ms` p95 across 100–300+ pages)**
   - Content-hashed per-file & per-block incremental AST engine (`src/preview/incrementalEngine.ts`) with an $O(1)$ single-block fast path for body edits and incremental counter/reference propagation for mid-document structural edits.
   - Virtualized academic paper canvas with KaTeX math (including automatic user `\newcommand` / `\DeclareMathOperator` expansion), instant SVG `TikZ`/`PGFPlots` preview, syntax-highlighted `minted` & `listings` blocks, `booktabs` tables, bibliographies, and exact character-level click-to-source synchronization.
2. **Tier 2 — Browser-Native TeX Live 2026 WebAssembly PDF Compiler (`@siglum/engine`)**
   - Full `pdfLaTeX` & `XeLaTeX` + `BibTeX` + **native TypeScript BibLaTeX/Biber `.bbl` synthesis** (`src/compiler/biberGenerator.ts`, `< 2 ms`, zero Perl WASM overhead) + **zero-shell-escape `minted` preprocessor** (`src/compiler/mintedPreprocessor.ts`) + **SyncTeX** bidirectional sync (`src/compiler/synctexParser.ts`) + on-demand CTAN package fetching cached permanently in OPFS/IndexedDB.
   - Double-buffered offscreen native-DPI `PDF.js` canvas rendering (`0 ms` white-flash, `0 px` scroll jump).
3. **CodeMirror 6 High-Performance LaTeX Editor (Locked `60–120 fps` on `20,000+` line files)**
   - Incremental syntax highlighting, environment & section code folding, auto-closing `\begin{...}` environments, unmatched brace/environment/reference diagnostics, sub-5 ms context-aware autocomplete (`\cite`, `\ref`, `\eqref`, `\begin`, `\input`, `\usepackage`, custom macros) with live KaTeX/BibTeX hover previews and active-line inline math preview.
4. **Zero-Server Sync & Collaboration**
   - **Native GitHub Sync**: Connect directly from the browser to pull repositories, inspect line diffs, resolve 3-way merge conflicts, and push **atomic multi-file commits** via GitHub's Git Data API (`blobs` → `trees` → `commits` → `refs`).
   - **End-to-End Encrypted WebRTC Collaboration**: Real-time multi-user editing and colored live cursors via **Yjs CRDT + Trystero WebRTC** with zero backend server.
5. **Offline-First / Airplane Mode Resilience**
   - Service Worker precaches the app shell, KaTeX fonts, PDF.js worker, and immutable TeX Live WASM runtime bundles so editing, autocomplete, live preview, and full PDF export work completely offline.

## Local Development

```bash
npm install
npm run dev
```

## Testing & Verification

```bash
npm run typecheck
npm test
npm run build
```

## GitHub Pages Deployment

Push to `main` — `.github/workflows/deploy.yml` builds and publishes `./dist` automatically to GitHub Pages with `$0` infrastructure cost.
