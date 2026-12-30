import {
  SiglumCompiler,
  createBatchedLogger,
  listAllCachedPackages,
  resolveRuntime,
} from '@siglum/engine';
import workerUrl from '@siglum/engine/worker?url';
import {
  base64ToUint8Array,
  type DiagnosticItem,
  type Project,
} from '../types/project';
import {
  detectBiblatexUsage,
  generateBiblatexBbl,
} from './biberGenerator';
import {
  FTEX_MINTED_STY,
  preprocessMintedSource,
  usesMinted,
} from './mintedPreprocessor';
import { parseTexLog } from './texLogParser';
import { parseSyncTex, type SyncTexIndex } from './synctexParser';

export type EngineStage =
  | 'idle'
  | 'resolving'
  | 'loading-wasm'
  | 'ready'
  | 'compiling'
  | 'error';

export interface WasmCompileOutput {
  success: boolean;
  pdf: Uint8Array | null;
  log: string;
  error?: string;
  diagnostics: DiagnosticItem[];
  syncTex: SyncTexIndex | null;
  compileMs: number;
  cached: boolean;
  usedBiberShim: boolean;
  usedMintedShim: boolean;
}

export interface EngineStatus {
  stage: EngineStage;
  detail: string;
  ready: boolean;
  offlineCached: boolean;
  cachedPackageCount: number;
  releaseId: string | null;
}

type StatusListener = (status: EngineStatus) => void;
type LogListener = (lines: string[]) => void;

class WasmTexService {
  private compiler: SiglumCompiler | null = null;
  private initPromise: Promise<SiglumCompiler> | null = null;
  private detectedBblVersion = '3.3';
  private statusListeners = new Set<StatusListener>();
  private logListeners = new Set<LogListener>();
  private status: EngineStatus = {
    stage: 'idle',
    detail: 'Not initialized',
    ready: false,
    offlineCached: false,
    cachedPackageCount: 0,
    releaseId: null,
  };

  getStatus(): EngineStatus {
    return this.status;
  }

  subscribeStatus(fn: StatusListener): () => void {
    this.statusListeners.add(fn);
    fn(this.status);
    return () => this.statusListeners.delete(fn);
  }

  subscribeLogs(fn: LogListener): () => void {
    this.logListeners.add(fn);
    return () => this.logListeners.delete(fn);
  }

  private emitStatus(patch: Partial<EngineStatus>) {
    this.status = { ...this.status, ...patch };
    for (const fn of this.statusListeners) fn(this.status);
  }

  private emitLogLines(lines: string[]) {
    for (const fn of this.logListeners) fn(lines);
  }

  async refreshCacheStats(): Promise<number> {
    try {
      const pkgs = await listAllCachedPackages();
      const count = Array.isArray(pkgs) ? pkgs.length : 0;
      const offlineCached = this.status.ready || count > 0;
      this.emitStatus({ cachedPackageCount: count, offlineCached });
      return count;
    } catch {
      return 0;
    }
  }

  async ensureInitialized(): Promise<SiglumCompiler> {
    if (this.compiler && this.compiler.isReady()) {
      return this.compiler;
    }
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        this.emitStatus({
          stage: 'resolving',
          detail: 'Resolving TeX Live 2026 WASM runtime…',
        });

        const runtime = await resolveRuntime();
        this.emitStatus({
          stage: 'loading-wasm',
          detail: `Loading TeX Live WASM (${runtime.releaseId})…`,
          releaseId: runtime.releaseId,
        });

        const batchedLog = createBatchedLogger((messages: string[]) => {
          this.emitLogLines(messages);
        });

        const compiler = new SiglumCompiler({
          ...runtime,
          workerUrl,
          enableLazyFS: true,
          enableDocCache: true,
          maxRetries: 15,
          verbose: false,
          onLog: batchedLog,
          onProgress: (stage: string, detail: string) => {
            this.emitStatus({
              stage: this.status.ready ? 'compiling' : 'loading-wasm',
              detail: detail || stage,
            });
          },
        });

        await compiler.init();
        this.compiler = compiler;
        const pkgCount = await this.refreshCacheStats();
        this.emitStatus({
          stage: 'ready',
          detail: 'TeX Live 2026 WASM Ready (Offline Cached)',
          ready: true,
          offlineCached: true,
          cachedPackageCount: pkgCount,
        });
        return compiler;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.initPromise = null;
        this.emitStatus({
          stage: 'error',
          detail: `Engine init failed: ${msg}`,
          ready: false,
        });
        throw err;
      }
    })();

    return this.initPromise;
  }

  /**
   * Fire-and-forget pre-warming right on page load so First-Visit Time-to-First-Compile
   * stays under 6 seconds on 50 Mbps connections.
   */
  prewarm(): void {
    void this.ensureInitialized().catch(() => {
      // Handled via status listeners
    });
  }

  async compileProject(project: Project): Promise<WasmCompileOutput> {
    const t0 = performance.now();
    const compiler = await this.ensureInitialized();

    this.emitStatus({
      stage: 'compiling',
      detail: `Compiling ${project.mainFile}…`,
    });

    const mainEntry = project.files[project.mainFile];
    if (!mainEntry || mainEntry.kind !== 'text') {
      const err = `Main file "${project.mainFile}" not found or is binary.`;
      this.emitStatus({ stage: 'ready', detail: err });
      return {
        success: false,
        pdf: null,
        log: err,
        error: err,
        diagnostics: [],
        syncTex: null,
        compileMs: performance.now() - t0,
        cached: false,
        usedBiberShim: false,
        usedMintedShim: false,
      };
    }

    // Prepare project text map for preprocessing
    const textFiles: Record<string, string> = {};
    for (const [p, pf] of Object.entries(project.files)) {
      if (pf.kind === 'text') textFiles[p] = pf.content;
    }

    const mintedDetected = usesMinted(textFiles);
    const additionalFiles: Record<string, string | Uint8Array> = {};

    let mainSource = mainEntry.content;
    if (mintedDetected) {
      mainSource = preprocessMintedSource(mainSource);
      additionalFiles['minted.sty'] = FTEX_MINTED_STY;
    }

    for (const [p, pf] of Object.entries(project.files)) {
      if (p === project.mainFile) continue;
      if (pf.kind === 'binary') {
        additionalFiles[p] = base64ToUint8Array(pf.content);
      } else if (mintedDetected && p.endsWith('.tex')) {
        additionalFiles[p] = preprocessMintedSource(pf.content);
      } else {
        additionalFiles[p] = pf.content;
      }
    }

    // Native Browser BibLaTeX / Biber synthesis (< 2 ms!)
    const bibDetect = detectBiblatexUsage(mainEntry.content, project.files);
    let usedBiberShim = false;
    const jobBase = project.mainFile.replace(/\.tex$/i, '');
    const bblPath = `${jobBase}.bbl`;

    if (bibDetect.usesBiblatex && bibDetect.usesBiber && !additionalFiles[bblPath]) {
      const bbl = generateBiblatexBbl(
        project.mainFile,
        project.files,
        bibDetect,
        this.detectedBblVersion,
      );
      additionalFiles[bblPath] = bbl;
      usedBiberShim = true;
    }

    const runCompile = async () =>
      compiler.compile(mainSource, {
        engine: project.engine || 'pdflatex',
        mainFile: project.mainFile,
        additionalFiles: Object.keys(additionalFiles).length > 0 ? additionalFiles : undefined,
        useCache: true,
      });

    let result = await runCompile();

    // Auto-adapt biblatex BBL format version if TeX Live expects a different version (e.g. 3.2 vs 3.3)
    if (usedBiberShim && result.log) {
      const verMismatch = result.log.match(
        /wrong format version\s*-\s*expected\s*([0-9.]+)/i,
      );
      if (verMismatch && verMismatch[1] !== this.detectedBblVersion) {
        this.detectedBblVersion = verMismatch[1];
        additionalFiles[bblPath] = generateBiblatexBbl(
          project.mainFile,
          project.files,
          bibDetect,
          this.detectedBblVersion,
        );
        result = await runCompile();
      }
    }

    // Automatic PK bitmap font fallback: if a user's document triggers missing cm-super/TS1
    // PK bitmap fonts (ec*, tc*, sf*), automatically inject lmodern Type-1 vector fonts!
    if (
      !result.success &&
      /Font (?:ec|tc|sf)[a-z0-9]+ at \d+ not found/i.test(`${result.error || ''} ${result.log || ''}`) &&
      !/\\usepackage(?:\[[^\]]*\])?\{lmodern\}/.test(mainSource)
    ) {
      if (/\\usepackage(?:\[[^\]]*\])?\{fontenc\}/.test(mainSource)) {
        mainSource = mainSource.replace(
          /(\\usepackage(?:\[[^\]]*\])?\{fontenc\})/,
          '$1\n\\usepackage{lmodern}',
        );
      } else {
        mainSource = mainSource.replace(
          /(\\documentclass(?:\[[^\]]*\])?\{[^}]+\})/,
          '$1\n\\usepackage{lmodern}',
        );
      }
      result = await runCompile();
    }

    const compileMs = performance.now() - t0;
    const log = result.log || '';
    const diagnostics = parseTexLog(log, project.mainFile);
    const syncTex = result.success ? parseSyncTex(result.syncTexData) : null;

    await this.refreshCacheStats();

    if (result.success && result.pdf) {
      this.emitStatus({
        stage: 'ready',
        detail: `Compiled in ${(compileMs / 1000).toFixed(2)}s`,
        ready: true,
        offlineCached: true,
      });
      return {
        success: true,
        pdf: result.pdf,
        log,
        diagnostics,
        syncTex,
        compileMs,
        cached: Boolean(result.cached),
        usedBiberShim,
        usedMintedShim: mintedDetected,
      };
    }

    const errMsg = !result.success ? result.error : 'Compilation failed';
    this.emitStatus({
      stage: 'ready',
      detail: 'Compilation failed — see Diagnostics',
      ready: true,
    });
    if (diagnostics.filter((d) => d.severity === 'error').length === 0 && errMsg) {
      diagnostics.unshift({
        id: 'tex-fatal-0',
        file: project.mainFile,
        line: 1,
        column: 1,
        severity: 'error',
        source: 'tex',
        message: errMsg,
      });
    }
    return {
      success: false,
      pdf: null,
      log,
      error: errMsg,
      diagnostics,
      syncTex: null,
      compileMs,
      cached: false,
      usedBiberShim,
      usedMintedShim: mintedDetected,
    };
  }

  /**
   * Proactively warms the offline cache (runtime + core compilation test)
   * so Airplane Mode compiles instantaneously with zero network.
   */
  async warmOfflineBundle(project: Project): Promise<WasmCompileOutput> {
    await this.ensureInitialized();
    return this.compileProject(project);
  }

  async clearCache(): Promise<void> {
    if (this.compiler) {
      await this.compiler.clearCache();
      await this.refreshCacheStats();
    }
  }
}

export const wasmTexService = new WasmTexService();
