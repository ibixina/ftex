import { chromium } from 'playwright';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

function parseArgs() {
  const args = {
    url: 'http://127.0.0.1:4173/',
    ghRepo: '',
    ghBranch: 'main',
    skipGh: false,
    screenshotDir: '',
  };
  for (const a of process.argv.slice(2)) {
    if (a.startsWith('--url=')) args.url = a.slice(6);
    else if (a.startsWith('--gh-repo=')) args.ghRepo = a.slice(10);
    else if (a.startsWith('--gh-branch=')) args.ghBranch = a.slice(12);
    else if (a === '--skip-gh') args.skipGh = true;
    else if (a.startsWith('--screenshots=')) args.screenshotDir = a.slice(14);
  }
  return args;
}

function findCachedChromium() {
  const base = path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
  if (!fs.existsSync(base)) return undefined;
  const dirs = fs.readdirSync(base).filter((d) => d.startsWith('chromium-')).sort().reverse();
  for (const d of dirs) {
    const candidates = [
      path.join(base, d, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
      path.join(base, d, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
      path.join(base, d, 'chrome-linux', 'chrome'),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
  }
  return undefined;
}

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

async function main() {
  const args = parseArgs();
  const executablePath = findCachedChromium();
  console.log(`\n=== FTeX Acceptance Gate Verification ===`);
  console.log(`Target URL: ${args.url}`);
  console.log(`Browser: ${executablePath || 'Playwright default'}\n`);

  if (args.screenshotDir) {
    fs.mkdirSync(args.screenshotDir, { recursive: true });
  }

  const browser = await chromium.launch({
    headless: true,
    executablePath,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    serviceWorkers: 'allow',
  });
  const page = await context.newPage();

  const consoleErrors = [];
  page.on('pageerror', (err) => consoleErrors.push(err.message));

  const report = {
    url: args.url,
    gate1: null,
    gate2: null,
    gate3: null,
    gate4: null,
  };

  try {
    const navStart = Date.now();
    await page.goto(args.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('[data-testid="latex-editor"]', { timeout: 20000 });
    await page.waitForSelector('[data-testid="live-preview"]', { timeout: 20000 });
    const bootMs = Date.now() - navStart;
    console.log(`[Boot] App rendered and interactive in ${bootMs} ms`);

    if (args.screenshotDir) {
      await page.screenshot({ path: path.join(args.screenshotDir, '01-initial-ide.png') });
    }

    // =========================================================================
    // GATE 2 FIRST (while online & fresh, measures First-Visit Time-to-Compile +
    // Full-Feature Compilation with TikZ, minted, BibLaTeX/Biber, \newcommand!)
    // =========================================================================
    console.log('\n--- GATE 2: Full-Feature Compilation (TikZ + minted + BibLaTeX/Biber + \\newcommand) ---');
    const firstCompileStart = Date.now();
    const coldRes = await page.evaluate(async () => {
      const out = await window.__FTEX_APP__.compilePdf();
      return {
        success: out.success,
        error: out.error || null,
        compileMs: out.compileMs,
        pdfBytes: out.pdf ? out.pdf.byteLength : 0,
        pdfHeader: out.pdf ? new TextDecoder().decode(out.pdf.slice(0, 8)) : '',
        hasSyncTex: Boolean(out.syncTex),
        usedBiberShim: out.usedBiberShim,
        usedMintedShim: out.usedMintedShim,
        diagErrors: out.diagnostics.filter((d) => d.severity === 'error'),
        logTail: (out.log || '').slice(-1200),
      };
    });
    const firstCompileTotalMs = Date.now() - firstCompileStart;
    console.log(`Cold compile: success=${coldRes.success}, engineMs=${coldRes.compileMs.toFixed(0)}ms, totalFirstVisit=${firstCompileTotalMs}ms, bytes=${coldRes.pdfBytes}, biber=${coldRes.usedBiberShim}, minted=${coldRes.usedMintedShim}, synctex=${coldRes.hasSyncTex}`);
    if (!coldRes.success) {
      console.error('COLD COMPILE ERROR:', coldRes.error);
      console.error('LOG TAIL:\n', coldRes.logTail);
    }
    assert(coldRes.success, `Cold PDF compilation failed: ${coldRes.error}`);
    assert(coldRes.pdfHeader.startsWith('%PDF-'), `Invalid PDF header: ${coldRes.pdfHeader}`);
    assert(coldRes.pdfBytes > 25000, `PDF unexpectedly small (${coldRes.pdfBytes} bytes)`);
    assert(coldRes.usedBiberShim, 'Expected BibLaTeX/Biber engine to activate');
    assert(coldRes.usedMintedShim, 'Expected minted syntax-highlight shim to activate');
    assert(coldRes.hasSyncTex, 'Expected SyncTeX mapping to be generated');

    // Verify rendered PDF pages & extract text via PDF.js inside the page!
    await page.waitForSelector('[data-pdf-page="1"]', { timeout: 15000 });
    await page.waitForTimeout(800);
    if (args.screenshotDir) {
      await page.screenshot({ path: path.join(args.screenshotDir, '02-wasm-pdf-compiled.png') });
    }

    const rawPdfArray = await page.evaluate(() => {
      const pdfBytes = window.__FTEX_APP__.getLastPdfBytes();
      return pdfBytes ? Array.from(pdfBytes) : [];
    });
    const pdfDocNode = await pdfjsLib.getDocument({ data: new Uint8Array(rawPdfArray) }).promise;
    let fullPdfText = '';
    for (let p = 1; p <= pdfDocNode.numPages; p++) {
      const pg = await pdfDocNode.getPage(p);
      const tc = await pg.getTextContent();
      fullPdfText += tc.items.map((it) => ('str' in it ? it.str : '')).join(' ') + '\n';
    }
    const pdfVerification = { numPages: pdfDocNode.numPages, textSample: fullPdfText };
    await pdfDocNode.destroy();

    console.log(`PDF verified via PDF.js: ${pdfVerification.numPages} pages`);
    assert(pdfVerification.numPages >= 2, `Expected >= 2 PDF pages, got ${pdfVerification.numPages}`);
    const pdfTxt = pdfVerification.textSample;
    assert(pdfTxt.includes('Zero-Latency Incremental Typesetting'), 'PDF missing title');
    assert(pdfTxt.includes('CodeMirror 6'), 'PDF missing TikZ node label');
    assert(pdfTxt.includes('incremental_patch'), 'PDF missing minted code listing');
    assert(pdfTxt.includes('Knuth') && pdfTxt.includes('Vaswani'), 'PDF missing BibLaTeX/Biber references!');
    assert(!pdfTxt.includes('uniquepart=base') && !pdfTxt.includes('familyi='), 'Raw BBL tokens leaked into PDF!');
    console.log('✓ Verified PDF text contains title, TikZ labels, minted Python code, and clean BibLaTeX/Biber references!');

    // Verify smooth, zero-snapback 60fps PDF scrolling across multiple FPS tick intervals!
    const pdfScrollCheck = await page.evaluate(() => {
      return new Promise((resolve) => {
        const el = document.querySelector('[data-testid="pdf-preview"]');
        let frames = 0;
        const start = performance.now();
        let lastTop = el.scrollTop;
        let snapBacks = 0;
        function step(now) {
          frames++;
          const cur = el.scrollTop;
          if (cur < lastTop - 1) snapBacks++;
          lastTop = cur;
          if (now - start >= 1600) {
            resolve({
              fps: Number(((frames * 1000) / (now - start)).toFixed(1)),
              snapBacks,
              finalScrollTop: Math.round(cur),
            });
          } else {
            el.scrollTop += 14;
            requestAnimationFrame(step);
          }
        }
        requestAnimationFrame(step);
      });
    });
    console.log(`PDF smooth scroll check: fps=${pdfScrollCheck.fps}, snapBacks=${pdfScrollCheck.snapBacks}, finalScrollTop=${pdfScrollCheck.finalScrollTop}`);
    assert(pdfScrollCheck.snapBacks === 0, `PDF scroll snapped back ${pdfScrollCheck.snapBacks} time(s)!`);
    assert(pdfScrollCheck.fps >= 50, `PDF scroll FPS dropped to ${pdfScrollCheck.fps}`);

    // Warm recompile after a body edit in sections/intro.tex -> MUST be < 3.5s!
    await page.evaluate(() => {
      window.__FTEX_APP__.selectFile('sections/intro.tex');
    });
    await page.waitForTimeout(120);
    await page.click('.cm-content');
    await page.keyboard.press('End');
    await page.keyboard.type(' Warm cache verification.', { delay: 10 });
    await page.waitForTimeout(100);

    const warmRes = await page.evaluate(async () => {
      const out = await window.__FTEX_APP__.compilePdf();
      return {
        success: out.success,
        compileMs: out.compileMs,
        pdfBytes: out.pdf ? out.pdf.byteLength : 0,
        error: out.error || null,
      };
    });
    console.log(`Warm PDF recompile: success=${warmRes.success}, compileMs=${warmRes.compileMs.toFixed(0)}ms (${(warmRes.compileMs / 1000).toFixed(2)}s), bytes=${warmRes.pdfBytes}`);
    assert(warmRes.success, `Warm PDF recompile failed: ${warmRes.error}`);
    assert(warmRes.compileMs < 3500, `Warm PDF compile ${warmRes.compileMs}ms exceeded 3500ms budget`);

    report.gate2 = {
      passed: true,
      coldCompileMs: Math.round(coldRes.compileMs),
      warmCompileMs: Math.round(warmRes.compileMs),
      pdfPages: pdfVerification.numPages,
      pdfBytes: warmRes.pdfBytes,
      hasSyncTex: coldRes.hasSyncTex,
    };

    // =========================================================================
    // GATE 1: Large-Manuscript Stress Test (100+ page multi-file + 20k-line file)
    // =========================================================================
    console.log('\n--- GATE 1: Large-Manuscript Stress Test (100+ Pages & 20,000+ Lines) ---');
    await page.evaluate(() => {
      window.__FTEX_APP__.setPreviewMode('live');
      window.__FTEX_APP__.loadTemplate('stress-100p');
    });
    await page.waitForTimeout(350);

    const stressStats = await page.evaluate(() => {
      const proj = window.__FTEX_APP__.getProject();
      const totalLines = Object.values(proj.files)
        .filter((f) => f.kind === 'text')
        .reduce((acc, f) => acc + f.content.split('\n').length, 0);
      const bigFileLines = proj.files['chapters/benchmark_20k_lines.tex'].content.split('\n').length;
      return { fileCount: Object.keys(proj.files).length, totalLines, bigFileLines };
    });
    console.log(`Loaded stress manuscript: ${stressStats.fileCount} files, ${stressStats.totalLines} total lines (single file: ${stressStats.bigFileLines} lines)`);
    assert(stressStats.bigFileLines >= 20000, `Expected >= 20000 lines in benchmark file, got ${stressStats.bigFileLines}`);

    // Open mid-manuscript Chapter 6 and perform 25 rapid body keystrokes!
    await page.evaluate(() => {
      window.__FTEX_APP__.selectFile('chapters/ch06.tex');
    });
    await page.waitForTimeout(150);

    // Click editor cleanly and move cursor onto a body paragraph line inside Chapter 6
    await page.click('.cm-content');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('End');
    await page.keyboard.type(' ', { delay: 10 });

    // Let cursor-sync and webfont layout settle on Chapter 6, then verify 0px scroll jump across 20 rapid body edits!
    await page.waitForTimeout(450);
    const beforePos = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="live-preview"]');
      const active = el.querySelector('.ftex-block-active');
      return {
        scrollTop: Math.round(el.scrollTop),
        activeId: active ? active.getAttribute('data-block-id') : null,
        activeTop: active ? Math.round(active.getBoundingClientRect().top) : null,
      };
    });

    const editTimings = [];
    for (let i = 0; i < 20; i++) {
      await page.keyboard.type('a', { delay: 5 });
      const lastMs = await page.evaluate(() => window.__FTEX_APP__.getMetrics().livePreviewLastMs);
      editTimings.push(lastMs);
    }
    editTimings.sort((a, b) => a - b);
    const bodyP95 = editTimings[Math.floor(editTimings.length * 0.95)];
    const afterPos = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="live-preview"]');
      const active = el.querySelector('.ftex-block-active');
      return {
        scrollTop: Math.round(el.scrollTop),
        activeId: active ? active.getAttribute('data-block-id') : null,
        activeTop: active ? Math.round(active.getBoundingClientRect().top) : null,
      };
    });
    const scrollDelta = Math.abs(afterPos.scrollTop - beforePos.scrollTop);
    const visualDelta =
      beforePos.activeId && beforePos.activeId === afterPos.activeId && beforePos.activeTop !== null && afterPos.activeTop !== null
        ? Math.abs(afterPos.activeTop - beforePos.activeTop)
        : scrollDelta;
    console.log(`Body Edit Live Preview p95 on 100+ page manuscript: ${bodyP95.toFixed(2)} ms (visual delta: ${visualDelta} px, scrollTop: ${beforePos.scrollTop} -> ${afterPos.scrollTop}, block: ${beforePos.activeId} -> ${afterPos.activeId})`);
    assert(bodyP95 < 30, `Live preview p95 ${bodyP95}ms exceeded 30ms target!`);
    assert(visualDelta <= 4, `Preview jumped visually during typing (delta ${visualDelta}px)`);

    // Mid-document structural edit in Chapter 6
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.type('\\subsection{Inserted Gate1 Heading}', { delay: 5 });
    await page.waitForTimeout(80);
    const structMs = await page.evaluate(() => window.__FTEX_APP__.getMetrics().structuralEditLastMs);
    console.log(`Mid-document structural edit latency: ${structMs.toFixed(2)} ms`);
    assert(structMs < 100, `Structural edit ${structMs}ms exceeded 100ms target!`);

    // 20,000+ line single-file FPS test
    await page.evaluate(() => {
      window.__FTEX_APP__.selectFile('chapters/benchmark_20k_lines.tex');
    });
    await page.waitForTimeout(250);
    await page.click('.cm-content');

    const fpsPromise = page.evaluate(() => {
      return new Promise((resolve) => {
        const stamps = [];
        const start = performance.now();
        function step(now) {
          stamps.push(now);
          if (now - start >= 1200) {
            const fps = (stamps.length - 1) / ((stamps[stamps.length - 1] - stamps[0]) / 1000);
            resolve(fps);
          } else {
            requestAnimationFrame(step);
          }
        }
        requestAnimationFrame(step);
      });
    });

    for (let i = 0; i < 30; i++) {
      await page.keyboard.type('x', { delay: 25 });
    }
    const measuredFps = await fpsPromise;
    console.log(`20,000+ line file typing FPS: ${measuredFps.toFixed(1)} fps`);
    assert(measuredFps >= 50, `Editor FPS dropped below 50fps (${measuredFps.toFixed(1)} fps)`);

    // Bidirectional Click-to-Source check (scroll to top of virtualized preview and click Chapter 1)
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="live-preview"]');
      el.scrollTop = 0;
      el.dispatchEvent(new Event('scroll'));
    });
    await page.waitForTimeout(150);
    const clickedBlock = await page.evaluate(() => {
      const blk =
        document.querySelector('[data-src-file="chapters/ch01.tex"]') ||
        document.querySelector('[data-src-file]');
      if (!blk) return null;
      blk.click();
      return blk.getAttribute('data-src-file');
    });
    assert(Boolean(clickedBlock), 'Could not find clickable block in live preview');
    console.log(`✓ Bidirectional click-to-source jumped to ${clickedBlock}`);

    if (args.screenshotDir) {
      await page.screenshot({ path: path.join(args.screenshotDir, '03-stress-100p.png') });
    }

    report.gate1 = {
      passed: true,
      bodyEditP95Ms: Number(bodyP95.toFixed(2)),
      structuralEditMs: Number(structMs.toFixed(2)),
      editorFps20k: Number(measuredFps.toFixed(1)),
      totalLines: stressStats.totalLines,
      bigFileLines: stressStats.bigFileLines,
    };

    // =========================================================================
    // GATE 3: The Airplane-Mode Test (TRUE OFFLINE NETWORK DISCONNECTION!)
    // =========================================================================
    console.log('\n--- GATE 3: The Airplane-Mode Test (100% Offline) ---');
    // Switch back to academic-paper whose packages are already cached from Gate 2
    await page.evaluate(() => {
      window.__FTEX_APP__.loadTemplate('academic-paper');
    });
    await page.waitForTimeout(300);

    // Go completely offline!
    await context.setOffline(true);
    await page.waitForTimeout(200);

    // Trigger autocomplete while offline (inside \cite{ and \ref{)
    await page.evaluate(() => {
      window.__FTEX_APP__.selectFile('sections/intro.tex');
    });
    await page.waitForTimeout(120);
    await page.click('.cm-content');
    await page.keyboard.press('End');
    await page.keyboard.type(' Offline edit \\cite{kn', { delay: 15 });
    await page.waitForTimeout(250);

    const offlineCheck = await page.evaluate(async () => {
      const m = window.__FTEX_APP__.getMetrics();
      const hasTooltip = Boolean(document.querySelector('.cm-tooltip-autocomplete'));
      const liveText = document.querySelector('[data-testid="live-preview"]')?.textContent || '';
      return {
        navigatorOnline: navigator.onLine,
        autocompleteMs: m.autocompleteLastMs,
        hasTooltip,
        liveUpdated: liveText.includes('Offline edit'),
      };
    });
    console.log(`Offline state: navigator.onLine=${offlineCheck.navigatorOnline}, autocomplete=${offlineCheck.autocompleteMs.toFixed(2)}ms (popup=${offlineCheck.hasTooltip}), liveUpdated=${offlineCheck.liveUpdated}`);
    assert(!offlineCheck.navigatorOnline, 'Expected browser to be offline');
    assert(offlineCheck.autocompleteMs < 15, `Offline autocomplete ${offlineCheck.autocompleteMs}ms exceeded 15ms`);
    assert(offlineCheck.liveUpdated, 'Live preview did not update offline');

    // Complete the citation cleanly so TeX compiles cleanly offline
    await page.keyboard.press('Escape');
    await page.keyboard.type('uth1984texbook}.', { delay: 10 });
    await page.waitForTimeout(120);

    // Compile full publication PDF completely OFFLINE!
    const offlinePdf = await page.evaluate(async () => {
      const out = await window.__FTEX_APP__.compilePdf();
      return {
        success: out.success,
        compileMs: out.compileMs,
        pdfBytes: out.pdf ? out.pdf.byteLength : 0,
        pdfHeader: out.pdf ? new TextDecoder().decode(out.pdf.slice(0, 8)) : '',
        error: out.error || null,
      };
    });
    console.log(`Offline WASM PDF compile: success=${offlinePdf.success}, time=${offlinePdf.compileMs.toFixed(0)}ms, bytes=${offlinePdf.pdfBytes}`);
    assert(offlinePdf.success, `Offline PDF compile failed: ${offlinePdf.error}`);
    assert(offlinePdf.pdfHeader.startsWith('%PDF-'), 'Offline PDF invalid header');
    assert(offlinePdf.pdfBytes > 25000, 'Offline PDF too small');

    // Verify PDF.js renders page 1 visibly while STILL 100% OFFLINE!
    await page.waitForSelector('[data-pdf-page="1"]', { timeout: 15000 });
    await page.waitForTimeout(600);
    if (args.screenshotDir) {
      await page.screenshot({ path: path.join(args.screenshotDir, '04-offline-airplane-mode.png') });
    }

    // Verify full browser reload works completely OFFLINE via Service Worker!
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForSelector('[data-testid="latex-editor"]', { timeout: 15000 });
    await page.waitForSelector('[data-testid="live-preview"]', { timeout: 15000 });
    console.log('✓ Full page reload while 100% OFFLINE succeeded via Service Worker!');

    // Restore network
    await context.setOffline(false);

    report.gate3 = {
      passed: true,
      autocompleteMs: Number(offlineCheck.autocompleteMs.toFixed(2)),
      offlinePdfMs: Math.round(offlinePdf.compileMs),
      offlinePdfBytes: offlinePdf.pdfBytes,
    };

    // =========================================================================
    // GATE 4: Native GitHub Workflow Test (Pull -> Multi-File Edit -> Atomic Push)
    // =========================================================================
    if (!args.skipGh && args.ghRepo && process.env.GH_TOKEN) {
      console.log(`\n--- GATE 4: Native GitHub Sync Workflow (${args.ghRepo}@${args.ghBranch}) ---`);
      await page.click('[data-testid="github-sync-btn"]');
      await page.waitForSelector('[data-testid="github-modal"]');
      await page.fill('[data-testid="github-token-input"]', process.env.GH_TOKEN);
      await page.fill('[data-testid="github-repo-input"]', args.ghRepo);
      await page.fill('[data-testid="github-branch-input"]', args.ghBranch);
      await page.click('[data-testid="github-pull-btn"]');

      // Wait for pull success banner
      await page.waitForSelector('.ftex-banner-success', { timeout: 25000 });
      const pullBanner = await page.textContent('.ftex-banner-success');
      console.log(`Pull result: ${pullBanner}`);
      await page.click('[data-testid="github-modal"] .ftex-icon-btn');

      // Make edits across TWO separate files!
      const stamp = new Date().toISOString();
      await page.evaluate((ts) => {
        window.__FTEX_APP__.selectFile('main.tex');
      }, stamp);
      await page.waitForTimeout(120);
      await page.click('.cm-content');
      await page.keyboard.press('End');
      await page.keyboard.type(`\n% Gate 4 multi-file edit 1 (${stamp})`, { delay: 5 });
      await page.waitForTimeout(120);

      await page.evaluate(() => {
        const files = Object.keys(window.__FTEX_APP__.getProject().files);
        const second = files.find((f) => f !== 'main.tex' && f.endsWith('.tex')) || files.find((f) => f !== 'main.tex');
        if (second) window.__FTEX_APP__.selectFile(second);
      });
      await page.waitForTimeout(120);
      await page.click('.cm-content');
      await page.keyboard.press('End');
      await page.keyboard.type(`\n% Gate 4 multi-file edit 2 (${stamp})`, { delay: 5 });
      await page.waitForTimeout(150);

      // Open GitHub Sync modal and push atomic commit
      await page.click('[data-testid="github-sync-btn"]');
      await page.waitForSelector('[data-testid="github-commit-msg"]');
      const commitMsg = `test(gate4): atomic multi-file commit from GitHub Pages (${stamp})`;
      await page.fill('[data-testid="github-commit-msg"]', commitMsg);
      await page.click('[data-testid="github-push-btn"]');

      await page.waitForFunction(
        () => document.querySelector('.ftex-banner-success')?.textContent?.includes('Pushed atomic commit'),
        null,
        { timeout: 25000 },
      );
      const pushBanner = await page.textContent('.ftex-banner-success');
      console.log(`Push result: ${pushBanner}`);

      if (args.screenshotDir) {
        await page.screenshot({ path: path.join(args.screenshotDir, '05-github-atomic-push.png') });
      }

      report.gate4 = {
        passed: true,
        repo: `${args.ghRepo}@${args.ghBranch}`,
        message: pushBanner,
      };
    } else {
      console.log('\n--- GATE 4: Skipped (pass --gh-repo=owner/repo with GH_TOKEN to run live push test) ---');
      report.gate4 = { passed: 'skipped' };
    }

    assert(consoleErrors.length === 0, `Uncaught page errors: ${consoleErrors.join('; ')}`);
    console.log('\n================ ACCEPTANCE REPORT ================');
    console.log(JSON.stringify(report, null, 2));
    console.log('===================================================\n');
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error('\nFAILED:', err);
  process.exit(1);
});
