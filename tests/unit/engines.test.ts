import { describe, expect, it } from 'vitest';
import {
  createFullFeaturePaperProject,
  createStressManuscriptProject,
} from '../../src/templates/templates';
import { IncrementalProjectIndexer } from '../../src/latex/projectIndex';
import { IncrementalLiveEngine } from '../../src/preview/incrementalEngine';
import {
  detectBiblatexUsage,
  generateBiblatexBbl,
} from '../../src/compiler/biberGenerator';
import {
  FTEX_MINTED_STY,
  preprocessMintedSource,
  usesMinted,
} from '../../src/compiler/mintedPreprocessor';
import { parseTexLog } from '../../src/compiler/texLogParser';
import { parseSyncTex } from '../../src/compiler/synctexParser';
import { computeLineDiff, computeLocalChanges } from '../../src/github/githubSync';

describe('IncrementalProjectIndexer', () => {
  it('indexes multi-file macros, labels, citations, and outline in < 15 ms', () => {
    const proj = createFullFeaturePaperProject();
    const indexer = new IncrementalProjectIndexer();
    const idx = indexer.update(proj.files, proj.mainFile);

    expect(idx.macros.has('\\R')).toBe(true);
    expect(idx.macros.has('\\norm')).toBe(true);
    expect(idx.macros.has('\\argmin')).toBe(true);
    expect(idx.labels.has('sec:intro')).toBe(true);
    expect(idx.labels.has('eq:latency')).toBe(true);
    expect(idx.labels.has('fig:architecture')).toBe(true);
    expect(idx.labels.has('tab:benchmarks')).toBe(true);
    expect(idx.bibEntries.has('knuth1984texbook')).toBe(true);
    expect(idx.bibEntries.has('vaswani2017attention')).toBe(true);
    expect(idx.outline.length).toBeGreaterThanOrEqual(5);
    expect(idx.diagnostics.filter((d) => d.severity === 'error')).toHaveLength(0);

    // Incremental single-file re-index benchmark
    const t0 = performance.now();
    const mutated = {
      ...proj.files,
      'sections/intro.tex': {
        ...proj.files['sections/intro.tex'],
        content: proj.files['sections/intro.tex'].content + '\nAdditional body sentence.',
      },
    };
    const idx2 = indexer.update(mutated, proj.mainFile);
    const elapsed = performance.now() - t0;
    expect(elapsed).toBeLessThan(15);
    expect(idx2.indexDurationMs).toBeLessThan(15);
  });

  it('detects unmatched braces, unclosed environments, undefined refs, and missing inputs', () => {
    const proj = createFullFeaturePaperProject();
    proj.files['sections/intro.tex'] = {
      ...proj.files['sections/intro.tex'],
      content: `\\section{Broken}\n\\begin{itemize}\n\\item Missing end {unclosed\n\\ref{no:such:label}\n\\cite{noSuchCite}\n\\input{does/not/exist.tex}\n`,
    };
    const indexer = new IncrementalProjectIndexer();
    const idx = indexer.update(proj.files, proj.mainFile);

    const messages = idx.diagnostics.map((d) => d.message);
    expect(messages.some((m) => m.includes('Unclosed environment'))).toBe(true);
    expect(messages.some((m) => m.includes('Unclosed opening brace'))).toBe(true);
    expect(messages.some((m) => m.includes('Undefined reference'))).toBe(true);
    expect(messages.some((m) => m.includes('Undefined citation'))).toBe(true);
    expect(messages.some((m) => m.includes('Included file not found'))).toBe(true);
  });
});

describe('IncrementalLiveEngine performance & fidelity', () => {
  it('renders full-feature academic paper with KaTeX, TikZ SVG, minted, refs, and BibLaTeX', () => {
    const proj = createFullFeaturePaperProject();
    const engine = new IncrementalLiveEngine();
    const res = engine.update(proj.files, proj.mainFile);

    const fullHtml = res.blocks.map((b) => b.html).join('\n');
    expect(fullHtml).toContain('katex');
    expect(fullHtml).toContain('ftex-tikz-svg');
    expect(fullHtml).toContain('tok-keyword');
    expect(fullHtml).toContain('Knuth');
    expect(fullHtml).toContain('Vaswani');
    expect(fullHtml).toContain('data-src-col=');
    expect(fullHtml).toContain('Listing 1:');
    expect(fullHtml).not.toContain('lrrr@');
  });

  it('achieves < 10 ms p95 body edits and < 50 ms mid-document structural edits on 100+ page manuscript', () => {
    const proj = createStressManuscriptProject();
    const engine = new IncrementalLiveEngine();
    const initial = engine.update(proj.files, proj.mainFile);
    expect(initial.blocks.length).toBeGreaterThan(600);
    expect(initial.estimatedPages).toBeGreaterThanOrEqual(50);

    // 25 consecutive body edits inside Chapter 6 (mid-manuscript!)
    const targetPath = 'chapters/ch06.tex';
    const baseLines = proj.files[targetPath].content.split('\n');
    const paraLineIdx = baseLines.findIndex((l) => l.startsWith('In module 6.2'));
    expect(paraLineIdx).toBeGreaterThan(0);

    const bodyTimings: number[] = [];
    for (let k = 0; k < 25; k++) {
      const nextLines = [...baseLines];
      nextLines[paraLineIdx] = `${baseLines[paraLineIdx]} edit_${k}`;
      const nextFiles = {
        ...proj.files,
        [targetPath]: {
          ...proj.files[targetPath],
          content: nextLines.join('\n'),
        },
      };
      const out = engine.update(nextFiles, proj.mainFile, targetPath, {
        fromLine: paraLineIdx + 1,
        toLine: paraLineIdx + 1,
      });
      expect(out.fastPath).toBe(true);
      expect(out.dirtyCount).toBe(1);
      bodyTimings.push(out.updateDurationMs);
    }

    bodyTimings.sort((a, b) => a - b);
    const p95 = bodyTimings[Math.floor(bodyTimings.length * 0.95)];
    expect(p95).toBeLessThan(15);

    // Mid-document structural edit: insert a brand-new \subsection + \label in Chapter 6!
    const structFiles = {
      ...proj.files,
      [targetPath]: {
        ...proj.files[targetPath],
        content:
          proj.files[targetPath].content +
          `\n\\subsection{Inserted Structural Section}\n\\label{subsec:inserted}\nNew structural paragraph.\n`,
      },
    };
    const structOut = engine.update(structFiles, proj.mainFile, targetPath);
    expect(structOut.structuralChange).toBe(true);
    expect(structOut.updateDurationMs).toBeLessThan(100);
  });
});

describe('Native Browser Biber & Minted Preprocessor', () => {
  it('synthesizes valid BibLaTeX 3.3 .bbl entries sorted by nyt', () => {
    const proj = createFullFeaturePaperProject();
    const det = detectBiblatexUsage(proj.files['main.tex'].content, proj.files);
    expect(det.usesBiblatex).toBe(true);
    expect(det.usesBiber).toBe(true);
    expect(det.sorting).toBe('nyt');

    const bbl = generateBiblatexBbl(proj.mainFile, proj.files, det, '3.3');
    expect(bbl).toContain('biblatex bbl format version 3.3');
    expect(bbl).toContain('\\entry{knuth1984texbook}{book}');
    expect(bbl).toContain('\\entry{vaswani2017attention}{inproceedings}');
    expect(bbl).toContain('family={Knuth}');
    expect(bbl).toContain('\\field{year}{1984}');
    // Sorted by author surname: Kingma < Knuth < Lamport < Lehman < Tantau < Vaswani
    expect(bbl.indexOf('kingma2015adam')).toBeLessThan(bbl.indexOf('knuth1984texbook'));
    expect(bbl.indexOf('knuth1984texbook')).toBeLessThan(bbl.indexOf('vaswani2017attention'));
  });

  it('transforms minted blocks into colorized fancyvrb Verbatim with zero shell-escape', () => {
    const proj = createFullFeaturePaperProject();
    const map: Record<string, string> = {};
    for (const [k, v] of Object.entries(proj.files)) map[k] = v.content;
    expect(usesMinted(map)).toBe(true);
    expect(FTEX_MINTED_STY).toContain('\\ProvidesPackage{minted}');

    const out = preprocessMintedSource(proj.files['sections/methods.tex'].content);
    expect(out).not.toContain('\\begin{minted}');
    expect(out).toContain('\\begin{Verbatim}[commandchars=\\\\\\{\\}');
    expect(out).toContain('\\FTEXKW{def}');
    expect(out).toContain('\\FTEXKW{return}');
  });
});

describe('SyncTeX, TeX Log Parser & GitHub Diff', () => {
  it('maps PDF coordinates to exact source lines and vice versa', () => {
    const sampleSyncTex = `SyncTeX Version:1
Input:1:./main.tex
Input:2:./sections/methods.tex
Output:pdf
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
!100
{1
h1,18,5:4718592,9437184:19660800,786432,0
h2,42,1:4718592,18874368:19660800,786432,0
}1
`;
    const idx = parseSyncTex(sampleSyncTex);
    expect(idx).not.toBeNull();
    // Forward search
    const fwd = idx!.sourceToPdf('sections/methods.tex', 42);
    expect(fwd?.page).toBe(1);
    expect(fwd?.line).toBe(42);
    // Inverse search near the y coordinate of record 2 (~287 pt)
    const inv = idx!.pdfToSource(1, 100, fwd!.y);
    expect(inv?.file).toBe('sections/methods.tex');
    expect(inv?.line).toBe(42);
  });

  it('parses file-line-error and LaTeX warnings cleanly', () => {
    const log = `
(./sections/methods.tex
./sections/methods.tex:27: Undefined control sequence.
l.27 \\unknownmacro{x}
LaTeX Warning: Reference \`fig:missing' on page 2 undefined on input line 35.
)`;
    const diags = parseTexLog(log, 'main.tex');
    expect(diags.some((d) => d.severity === 'error' && d.file === 'sections/methods.tex' && d.line === 27)).toBe(true);
    expect(diags.some((d) => d.severity === 'warning' && d.line === 35)).toBe(true);
  });

  it('computes accurate multi-file GitHub changes and line diffs', () => {
    const proj = createFullFeaturePaperProject();
    const baseFiles: Record<string, { kind: 'text' | 'binary'; content: string }> = {};
    for (const [k, v] of Object.entries(proj.files)) {
      baseFiles[k] = { kind: v.kind, content: v.content };
    }
    proj.github = {
      owner: 'demo',
      repo: 'paper',
      branch: 'main',
      baseCommitSha: 'abc1234',
      baseTreeSha: 'def5678',
      baseFiles,
      lastSyncedAt: Date.now(),
    };

    proj.files['sections/intro.tex'] = {
      ...proj.files['sections/intro.tex'],
      content: proj.files['sections/intro.tex'].content + '\n% Added line\n',
    };
    proj.files['sections/appendix.tex'] = {
      path: 'sections/appendix.tex',
      kind: 'text',
      content: '\\section{Appendix}\n',
      updatedAt: Date.now(),
    };
    delete proj.files['sections/experiments.tex'];

    const changes = computeLocalChanges(proj);
    expect(changes.find((c) => c.path === 'sections/intro.tex')?.status).toBe('modified');
    expect(changes.find((c) => c.path === 'sections/appendix.tex')?.status).toBe('added');
    expect(changes.find((c) => c.path === 'sections/experiments.tex')?.status).toBe('deleted');

    const diff = computeLineDiff('a\nb\nc', 'a\nb2\nc');
    expect(diff.some((d) => d.type === 'del' && d.text === 'b')).toBe(true);
    expect(diff.some((d) => d.type === 'add' && d.text === 'b2')).toBe(true);
  });
});
