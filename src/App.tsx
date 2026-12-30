import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  CheckCircle2,
  Columns2,
  Download,
  FileText,
  FolderKanban,
  GitBranch,
  Moon,
  Play,
  Plus,
  Sparkles,
  Sun,
  Trash2,
  Users,
  Wifi,
  WifiOff,
  X,
  Zap,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  type DiagnosticItem,
  type GitHubLink,
  type PerfMetrics,
  type PreviewMode,
  type Project,
  type ProjectFile,
  type SourceLocation,
  normalizePath,
} from './types/project';
import {
  deleteProject,
  getMeta,
  listProjects,
  saveProject,
  setMeta,
} from './storage/projectStore';
import { exportProjectToZip, importProjectFromZip } from './storage/zipIO';
import {
  PROJECT_TEMPLATES,
  createFullFeaturePaperProject,
  createStressManuscriptProject,
} from './templates/templates';
import {
  IncrementalProjectIndexer,
  type ProjectSymbolIndex,
} from './latex/projectIndex';
import {
  IncrementalLiveEngine,
  type LivePreviewResult,
} from './preview/incrementalEngine';
import {
  wasmTexService,
  type EngineStatus,
  type WasmCompileOutput,
} from './compiler/wasmTexService';
import type { SyncTexIndex } from './compiler/synctexParser';
import { computeLocalChanges } from './github/githubSync';
import { collabSession, type CollabState } from './collab/p2pCollab';
import {
  LatexEditor,
  type EditorChangeMeta,
  type LatexEditorHandle,
} from './components/LatexEditor';
import { LivePreview } from './components/LivePreview';
import { PdfPreview } from './components/PdfPreview';
import { FileSidebar } from './components/FileSidebar';
import { DiagnosticsDrawer } from './components/DiagnosticsDrawer';
import { GitHubModal } from './components/GitHubModal';
import { CollabModal } from './components/CollabModal';

function computeP95(samples: number[]): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
  return sorted[idx];
}

declare global {
  interface Window {
    __FTEX_APP__?: {
      getMetrics: () => PerfMetrics;
      getProject: () => Project;
      getEngineStatus: () => EngineStatus;
      getDiagnostics: () => DiagnosticItem[];
      getLastPdfBytes: () => Uint8Array | null;
      loadTemplate: (templateId: string) => void;
      selectFile: (path: string) => void;
      compilePdf: () => Promise<WasmCompileOutput>;
      setPreviewMode: (mode: PreviewMode) => void;
      openGitHubModal: () => void;
    };
  }
}

export const App: React.FC = () => {
  const [projects, setProjects] = useState<Project[]>([]);
  const [project, setProject] = useState<Project>(() => createFullFeaturePaperProject());
  const [activeFile, setActiveFile] = useState<string>('main.tex');
  const [openTabs, setOpenTabs] = useState<string[]>(['main.tex']);
  const [theme, setTheme] = useState<'dark' | 'light'>(
    () => (localStorage.getItem('ftex-theme') as 'dark' | 'light') || 'dark',
  );
  const [previewMode, setPreviewMode] = useState<PreviewMode>('live');
  const [zoom, setZoom] = useState<number>(1);
  const [cursor, setCursor] = useState<SourceLocation | null>({
    file: 'main.tex',
    line: 1,
    column: 1,
  });

  // Layout split sizes
  const [sidebarWidth, setSidebarWidth] = useState(236);
  const [editorRatio, setEditorRatio] = useState(0.49);

  // Modals
  const [showProjectsModal, setShowProjectsModal] = useState(false);
  const [showGitHubModal, setShowGitHubModal] = useState(false);
  const [showCollabModal, setShowCollabModal] = useState(false);

  // Engines & live outputs
  const indexerRef = useRef<IncrementalProjectIndexer>(new IncrementalProjectIndexer());
  const liveEngineRef = useRef<IncrementalLiveEngine>(new IncrementalLiveEngine());
  const editorRef = useRef<LatexEditorHandle | null>(null);
  const projectRef = useRef<Project>(project);
  projectRef.current = project;

  const [symbolIndex, setSymbolIndex] = useState<ProjectSymbolIndex>(() =>
    indexerRef.current.update(project.files, project.mainFile),
  );
  const symbolIndexRef = useRef<ProjectSymbolIndex>(symbolIndex);
  symbolIndexRef.current = symbolIndex;

  const [liveResult, setLiveResult] = useState<LivePreviewResult>(() =>
    liveEngineRef.current.update(project.files, project.mainFile),
  );

  // WASM PDF state
  const [engineStatus, setEngineStatus] = useState<EngineStatus>(() =>
    wasmTexService.getStatus(),
  );
  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const pdfBytesRef = useRef<Uint8Array | null>(null);
  pdfBytesRef.current = pdfBytes;
  const [syncTex, setSyncTex] = useState<SyncTexIndex | null>(null);
  const [texLog, setTexLog] = useState<string>('');
  const [texDiagnostics, setTexDiagnostics] = useState<DiagnosticItem[]>([]);
  const [isCompilingPdf, setIsCompilingPdf] = useState(false);
  const [isOnline, setIsOnline] = useState<boolean>(() => navigator.onLine);
  const [toast, setToast] = useState<string | null>(null);

  // Collaboration state
  const [collabState, setCollabState] = useState<CollabState>(() =>
    collabSession.getState(),
  );

  // Performance metrics
  const [metrics, setMetrics] = useState<PerfMetrics>({
    livePreviewLastMs: liveResult.updateDurationMs,
    livePreviewP95Ms: liveResult.updateDurationMs,
    livePreviewSamples: [liveResult.updateDurationMs],
    structuralEditLastMs: liveResult.updateDurationMs,
    editorFps: 60,
    autocompleteLastMs: 0.8,
    diagnosticsLastMs: symbolIndex.indexDurationMs,
    pdfCompileLastMs: null,
    pdfPageCount: 0,
    firstCompileMs: null,
  });
  const metricsRef = useRef(metrics);
  metricsRef.current = metrics;

  const saveTimerRef = useRef<number | null>(null);
  const indexTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  // Theme attribute on root
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('ftex-theme', theme);
  }, [theme]);

  // Online / Offline (Airplane Mode) detector
  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      showToast('Back online');
    };
    const onOffline = () => {
      setIsOnline(false);
      showToast('Offline (Airplane Mode) — editing, live preview & cached PDF compilation stay active');
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [showToast]);

  // Subscribe to WASM TeX engine status & logs and pre-warm on first boot
  useEffect(() => {
    const unsubStatus = wasmTexService.subscribeStatus(setEngineStatus);
    const unsubLogs = wasmTexService.subscribeLogs((lines) => {
      setTexLog((prev) => (prev ? `${prev}\n${lines.join('\n')}` : lines.join('\n')).slice(-80_000));
    });
    // Pre-warm TeX Live WASM engine immediately on mount for sub-6s First-Visit compile
    if (navigator.onLine) {
      wasmTexService.prewarm();
    } else {
      void wasmTexService.refreshCacheStats();
    }
    return () => {
      unsubStatus();
      unsubLogs();
    };
  }, []);

  // Load persisted projects from IndexedDB on boot
  useEffect(() => {
    let mounted = true;
    (async () => {
      const saved = await listProjects();
      if (!mounted) return;
      if (saved.length === 0) {
        const initial = createFullFeaturePaperProject();
        await saveProject(initial);
        await setMeta('activeProjectId', initial.id);
        setProjects([initial]);
        setProject(initial);
        setActiveFile(initial.mainFile);
        setOpenTabs([initial.mainFile]);
      } else {
        const lastId = await getMeta<string>('activeProjectId');
        const chosen = saved.find((p) => p.id === lastId) || saved[0];
        setProjects(saved);
        switchProjectState(chosen);
      }

      // Auto-join WebRTC collab room if URL hash contains #collab=...&key=...
      const hash = window.location.hash;
      if (hash.includes('collab=')) {
        const params = new URLSearchParams(hash.slice(1));
        const room = params.get('collab');
        const key = params.get('key');
        if (room) {
          collabSession.connect(projectRef.current.files, room, key || undefined);
          showToast(`Joined encrypted P2P room ${room}`);
        }
      }
    })();
    return () => {
      mounted = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Subscribe to P2P collaboration state & incoming remote CRDT file updates
  useEffect(() => {
    const unsubState = collabSession.subscribe(setCollabState);
    const unsubFile = collabSession.onRemoteFileChange((path, nextContent) => {
      setProject((prev) => {
        const existing = prev.files[path];
        if (existing && existing.content === nextContent) return prev;
        const nextFiles: Record<string, ProjectFile> = {
          ...prev.files,
          [path]: {
            path,
            kind: 'text',
            content: nextContent,
            mimeType: 'text/plain;charset=utf-8',
            updatedAt: Date.now(),
          },
        };
        const updated = { ...prev, files: nextFiles, updatedAt: Date.now() };
        const live = liveEngineRef.current.update(nextFiles, updated.mainFile, path);
        setLiveResult(live);
        return updated;
      });
    });
    return () => {
      unsubState();
      unsubFile();
    };
  }, []);

  const persistProjectDebounced = useCallback((next: Project) => {
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      void saveProject(next);
      setProjects((prev) => {
        const exists = prev.some((p) => p.id === next.id);
        return exists
          ? prev.map((p) => (p.id === next.id ? next : p))
          : [next, ...prev];
      });
    }, 350);
  }, []);

  const switchProjectState = useCallback((nextProj: Project) => {
    indexerRef.current = new IncrementalProjectIndexer();
    liveEngineRef.current = new IncrementalLiveEngine();
    setProject(nextProj);
    const main = nextProj.files[nextProj.mainFile]
      ? nextProj.mainFile
      : Object.keys(nextProj.files)[0] || 'main.tex';
    setActiveFile(main);
    setOpenTabs([main]);
    setPdfBytes(null);
    setSyncTex(null);
    setTexDiagnostics([]);
    setTexLog('');
    const idx = indexerRef.current.update(nextProj.files, nextProj.mainFile);
    symbolIndexRef.current = idx;
    setSymbolIndex(idx);
    const live = liveEngineRef.current.update(nextProj.files, nextProj.mainFile);
    setLiveResult(live);
    void setMeta('activeProjectId', nextProj.id);
  }, []);

  // Keystroke-level edit handler -> < 10ms incremental live preview!
  const handleFileContentChange = useCallback(
    (filePath: string, nextContent: string, meta?: EditorChangeMeta) => {
      const curProj = projectRef.current;
      const existing = curProj.files[filePath];
      if (!existing || existing.content === nextContent) return;

      const updatedFile: ProjectFile = {
        ...existing,
        content: nextContent,
        updatedAt: Date.now(),
      };
      const nextFiles = { ...curProj.files, [filePath]: updatedFile };
      const nextProj: Project = {
        ...curProj,
        files: nextFiles,
        updatedAt: Date.now(),
      };
      projectRef.current = nextProj;

      // 1. Run incremental live preview synchronously (< 5-10 ms!)
      const live = liveEngineRef.current.update(
        nextFiles,
        nextProj.mainFile,
        filePath,
        meta ? { fromLine: meta.fromLine, toLine: meta.toLine } : undefined,
      );
      if (!(live.fastPath && live.dirtyCount === 0)) {
        setLiveResult(live);
      }
      setProject(nextProj);

      // Update latency telemetry
      setMetrics((prev) => {
        const samples = [...prev.livePreviewSamples.slice(-49), live.updateDurationMs];
        return {
          ...prev,
          livePreviewLastMs: live.updateDurationMs,
          livePreviewP95Ms: computeP95(samples),
          livePreviewSamples: samples,
          structuralEditLastMs: live.structuralChange
            ? live.updateDurationMs
            : prev.structuralEditLastMs,
        };
      });

      // 2. Re-index symbols & diagnostics lightly debounced on huge files (> 8000 lines)
      //    and instant (< 5 ms) on normal files!
      if (indexTimerRef.current) window.clearTimeout(indexTimerRef.current);
      const isHugeFile = nextContent.length > 300_000;
      const runIndex = () => {
        const idx = indexerRef.current.update(
          projectRef.current.files,
          projectRef.current.mainFile,
        );
        symbolIndexRef.current = idx;
        setSymbolIndex(idx);
        setMetrics((prev) => ({
          ...prev,
          diagnosticsLastMs: idx.indexDurationMs,
        }));
      };
      if (isHugeFile) {
        indexTimerRef.current = window.setTimeout(runIndex, 180);
      } else {
        runIndex();
      }

      persistProjectDebounced(nextProj);
    },
    [persistProjectDebounced],
  );

  // Real WASM TeX Live 2026 PDF compilation
  const handleCompilePdf = useCallback(async (): Promise<WasmCompileOutput> => {
    setIsCompilingPdf(true);
    setTexLog('');
    try {
      const output = await wasmTexService.compileProject(projectRef.current);
      setTexLog(output.log);
      setTexDiagnostics(output.diagnostics);
      if (output.success && output.pdf) {
        setPdfBytes(output.pdf);
        setSyncTex(output.syncTex);
        setMetrics((prev) => ({
          ...prev,
          pdfCompileLastMs: output.compileMs,
          firstCompileMs: prev.firstCompileMs ?? output.compileMs,
        }));
        if (previewMode === 'live') {
          setPreviewMode('pdf');
        }
        showToast(
          `Compiled PDF in ${(output.compileMs / 1000).toFixed(2)}s${output.usedBiberShim ? ' (BibLaTeX/Biber)' : ''}${output.usedMintedShim ? ' (minted)' : ''}`,
        );
      } else {
        showToast(`TeX compilation error: ${output.error || 'See Problems drawer'}`);
      }
      return output;
    } finally {
      setIsCompilingPdf(false);
    }
  }, [previewMode, showToast]);

  const handleDownloadPdf = useCallback(async () => {
    let bytes = pdfBytesRef.current;
    if (!bytes) {
      const res = await handleCompilePdf();
      bytes = res.pdf;
    }
    if (!bytes) return;
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${projectRef.current.name.replace(/[^a-zA-Z0-9_-]+/g, '_')}.pdf`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }, [handleCompilePdf]);

  // Select / open file tab
  const handleSelectFile = useCallback((path: string) => {
    setActiveFile(path);
    setOpenTabs((prev) => (prev.includes(path) ? prev : [...prev, path]));
    collabSession.setUserProfile(
      localStorage.getItem('ftex-collab-name') || 'Researcher',
      path,
    );
  }, []);

  const handleCloseTab = useCallback(
    (path: string, e: React.MouseEvent) => {
      e.stopPropagation();
      setOpenTabs((prev) => {
        const next = prev.filter((p) => p !== path);
        if (path === activeFile) {
          setActiveFile(next[next.length - 1] || projectRef.current.mainFile);
        }
        return next.length > 0 ? next : [projectRef.current.mainFile];
      });
    },
    [activeFile],
  );

  const handleJumpToLocation = useCallback(
    (loc: SourceLocation) => {
      const target = projectRef.current.files[loc.file]
        ? loc.file
        : projectRef.current.mainFile;
      if (target !== activeFile) {
        handleSelectFile(target);
        window.setTimeout(() => {
          editorRef.current?.jumpTo(loc.line, loc.column);
        }, 40);
      } else {
        editorRef.current?.jumpTo(loc.line, loc.column);
      }
    },
    [activeFile, handleSelectFile],
  );

  // File tree mutations
  const mutateProjectFiles = useCallback(
    (updater: (prev: Project) => Project) => {
      const next = updater(projectRef.current);
      projectRef.current = next;
      setProject(next);
      const idx = indexerRef.current.update(next.files, next.mainFile);
      symbolIndexRef.current = idx;
      setSymbolIndex(idx);
      const live = liveEngineRef.current.update(next.files, next.mainFile);
      setLiveResult(live);
      void saveProject(next);
      setProjects((prev) =>
        prev.some((p) => p.id === next.id)
          ? prev.map((p) => (p.id === next.id ? next : p))
          : [next, ...prev],
      );
    },
    [],
  );

  const handleCreateFile = useCallback(
    (path: string) => {
      const norm = normalizePath(path);
      if (!norm) return;
      mutateProjectFiles((prev) => {
        if (prev.files[norm]) return prev;
        return {
          ...prev,
          updatedAt: Date.now(),
          files: {
            ...prev.files,
            [norm]: {
              path: norm,
              kind: 'text',
              content: norm.endsWith('.tex')
                ? `% ${norm}\n\\section{New Section}\n\n`
                : '',
              mimeType: 'text/plain;charset=utf-8',
              updatedAt: Date.now(),
            },
          },
        };
      });
      handleSelectFile(norm);
    },
    [handleSelectFile, mutateProjectFiles],
  );

  const handleCreateFolder = useCallback(
    (folderPath: string) => {
      const norm = normalizePath(folderPath);
      if (!norm) return;
      mutateProjectFiles((prev) => ({
        ...prev,
        folders: Array.from(new Set([...(prev.folders || []), norm])),
        updatedAt: Date.now(),
      }));
    },
    [mutateProjectFiles],
  );

  const handleRenameFile = useCallback(
    (oldPath: string, newPath: string) => {
      const norm = normalizePath(newPath);
      if (!norm || norm === oldPath) return;
      mutateProjectFiles((prev) => {
        const entry = prev.files[oldPath];
        if (!entry) return prev;
        const copy = { ...prev.files };
        delete copy[oldPath];
        copy[norm] = { ...entry, path: norm, updatedAt: Date.now() };
        return {
          ...prev,
          mainFile: prev.mainFile === oldPath ? norm : prev.mainFile,
          files: copy,
          updatedAt: Date.now(),
        };
      });
      setOpenTabs((prev) => prev.map((p) => (p === oldPath ? norm : p)));
      if (activeFile === oldPath) setActiveFile(norm);
    },
    [activeFile, mutateProjectFiles],
  );

  const handleDeleteFile = useCallback(
    (path: string) => {
      mutateProjectFiles((prev) => {
        const copy = { ...prev.files };
        delete copy[path];
        const remaining = Object.keys(copy);
        const nextMain =
          prev.mainFile === path
            ? remaining.find((p) => p.endsWith('.tex')) || remaining[0] || 'main.tex'
            : prev.mainFile;
        return {
          ...prev,
          mainFile: nextMain,
          files: copy,
          updatedAt: Date.now(),
        };
      });
      setOpenTabs((prev) => {
        const next = prev.filter((p) => p !== path);
        if (activeFile === path) {
          setActiveFile(next[0] || projectRef.current.mainFile);
        }
        return next;
      });
    },
    [activeFile, mutateProjectFiles],
  );

  const handleUploadFiles = useCallback(
    (uploaded: ProjectFile[]) => {
      mutateProjectFiles((prev) => {
        const nextFiles = { ...prev.files };
        for (const f of uploaded) nextFiles[f.path] = f;
        return { ...prev, files: nextFiles, updatedAt: Date.now() };
      });
      showToast(`Added ${uploaded.length} file${uploaded.length === 1 ? '' : 's'} to workspace`);
    },
    [mutateProjectFiles, showToast],
  );

  const handleExportZip = useCallback(() => {
    const blob = exportProjectToZip(projectRef.current);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${projectRef.current.name.replace(/[^a-zA-Z0-9_-]+/g, '_')}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }, []);

  const handleImportZip = useCallback(
    async (file: File) => {
      try {
        const parsed = await importProjectFromZip(file);
        const now = Date.now();
        const nextProj: Project = {
          id: `proj-zip-${now}`,
          ...parsed,
          createdAt: now,
          updatedAt: now,
        };
        await saveProject(nextProj);
        setProjects((prev) => [nextProj, ...prev]);
        switchProjectState(nextProj);
        showToast(`Imported "${nextProj.name}" (${Object.keys(nextProj.files).length} files)`);
      } catch (e) {
        showToast(`ZIP import failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
    [showToast, switchProjectState],
  );

  const handleCreateFromTemplate = useCallback(
    async (templateId: string) => {
      const tpl = PROJECT_TEMPLATES.find((t) => t.id === templateId);
      const next = tpl ? tpl.build() : createStressManuscriptProject(`proj-stress-${Date.now()}`);
      await saveProject(next);
      setProjects((prev) => [next, ...prev]);
      switchProjectState(next);
      setShowProjectsModal(false);
      showToast(`Opened "${next.name}"`);
    },
    [showToast, switchProjectState],
  );

  const handleDeleteProject = useCallback(
    async (id: string) => {
      await deleteProject(id);
      setProjects((prev) => {
        const remaining = prev.filter((p) => p.id !== id);
        if (projectRef.current.id === id) {
          const fallback = remaining[0] || createFullFeaturePaperProject();
          if (remaining.length === 0) void saveProject(fallback);
          switchProjectState(fallback);
          return remaining.length > 0 ? remaining : [fallback];
        }
        return remaining;
      });
    },
    [switchProjectState],
  );

  const handleImportPulledRepo = useCallback(
    async (
      name: string,
      mainFile: string,
      files: Record<string, ProjectFile>,
      github: GitHubLink,
    ) => {
      const now = Date.now();
      const nextProj: Project = {
        id: `proj-gh-${github.owner}-${github.repo}-${now}`,
        name,
        mainFile,
        engine: 'pdflatex',
        files,
        folders: [],
        github,
        createdAt: now,
        updatedAt: now,
      };
      await saveProject(nextProj);
      setProjects((prev) => [nextProj, ...prev]);
      switchProjectState(nextProj);
      showToast(`Pulled ${github.owner}/${github.repo}@${github.branch}`);
    },
    [showToast, switchProjectState],
  );

  const handleUpdateProjectLink = useCallback(
    (github: GitHubLink, updatedFiles?: Record<string, ProjectFile>) => {
      mutateProjectFiles((prev) => ({
        ...prev,
        github,
        files: updatedFiles ?? prev.files,
        updatedAt: Date.now(),
      }));
    },
    [mutateProjectFiles],
  );

  // Merge live linter + TeX compiler diagnostics
  const allDiagnostics = useMemo(
    () => [...texDiagnostics, ...symbolIndex.diagnostics],
    [texDiagnostics, symbolIndex.diagnostics],
  );

  // Count pending local GitHub changes
  const gitChangeCount = useMemo(
    () => (project.github ? computeLocalChanges(project).length : 0),
    [project],
  );

  // Collaborative CodeMirror extension for active file when in P2P session
  const activeFileEntry = project.files[activeFile];
  const collabExtension = useMemo(() => {
    if (!collabState.connected || !activeFileEntry || activeFileEntry.kind !== 'text') {
      return null;
    }
    return collabSession.getEditorExtensionForFile(activeFile, activeFileEntry.content);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collabState.connected, activeFile]);

  // Expose benchmark & testing bridge on window
  useEffect(() => {
    window.__FTEX_APP__ = {
      getMetrics: () => metricsRef.current,
      getProject: () => projectRef.current,
      getEngineStatus: () => wasmTexService.getStatus(),
      getDiagnostics: () => [...texDiagnostics, ...symbolIndexRef.current.diagnostics],
      getLastPdfBytes: () => pdfBytesRef.current,
      loadTemplate: (id: string) => void handleCreateFromTemplate(id),
      selectFile: (path: string) => handleSelectFile(path),
      compilePdf: () => handleCompilePdf(),
      setPreviewMode: (mode: PreviewMode) => setPreviewMode(mode),
      openGitHubModal: () => setShowGitHubModal(true),
    };
  }, [handleCompilePdf, handleCreateFromTemplate, handleSelectFile, texDiagnostics]);

  // Drag resize handlers
  const startSidebarResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = sidebarWidth;
    const onMove = (ev: MouseEvent) => {
      setSidebarWidth(Math.max(170, Math.min(400, startW + (ev.clientX - startX))));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const startPaneResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const mainArea = document.querySelector('.ftex-main-split') as HTMLElement | null;
    if (!mainArea) return;
    const rect = mainArea.getBoundingClientRect();
    const onMove = (ev: MouseEvent) => {
      const ratio = (ev.clientX - rect.left) / Math.max(1, rect.width);
      setEditorRatio(Math.max(0.24, Math.min(0.76, ratio)));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div className="ftex-shell">
      {/* Top IDE Header */}
      <header className="ftex-topbar">
        <div className="ftex-topbar-left">
          <div className="ftex-brand" title="FTeX — Zero-Latency Static-Hosted LaTeX IDE">
            <span className="ftex-brand-logo">fT<sub>E</sub>X</span>
          </div>

          <button
            className="ftex-project-btn"
            onClick={() => setShowProjectsModal(true)}
            data-testid="projects-btn"
            title="Switch Project or Load Template"
          >
            <FolderKanban size={14} />
            <span className="ftex-truncate">{project.name}</span>
          </button>

          <select
            className="ftex-select"
            value={project.engine}
            onChange={(e) =>
              mutateProjectFiles((prev) => ({
                ...prev,
                engine: e.target.value as Project['engine'],
              }))
            }
            title="WebAssembly TeX Live 2026 Engine"
            aria-label="TeX Engine"
          >
            <option value="pdflatex">pdfLaTeX</option>
            <option value="xelatex">XeLaTeX</option>
            <option value="auto">Auto</option>
          </select>
        </div>

        <div className="ftex-topbar-center">
          <div className="ftex-segmented" role="tablist" aria-label="Preview Mode">
            <button
              className={previewMode === 'live' ? 'active' : ''}
              onClick={() => setPreviewMode('live')}
              data-testid="mode-live-btn"
              title="Instant Incremental Live Preview (< 10 ms)"
            >
              <Zap size={13} /> Instant Live
            </button>
            <button
              className={previewMode === 'split' ? 'active' : ''}
              onClick={() => setPreviewMode('split')}
              data-testid="mode-split-btn"
              title="Show Instant Live alongside WASM PDF"
            >
              <Columns2 size={13} /> Split
            </button>
            <button
              className={previewMode === 'pdf' ? 'active' : ''}
              onClick={() => setPreviewMode('pdf')}
              data-testid="mode-pdf-btn"
              title="Publication-Ready WASM TeX Live PDF with SyncTeX"
            >
              <FileText size={13} /> WASM PDF
            </button>
          </div>
        </div>

        <div className="ftex-topbar-right">
          <button
            className="ftex-btn ftex-btn-primary"
            onClick={() => void handleCompilePdf()}
            disabled={isCompilingPdf}
            data-testid="compile-pdf-btn"
            title="Compile full publication PDF via TeX Live 2026 WASM (Cmd/Ctrl+S)"
          >
            <Play size={13} />
            <span>{isCompilingPdf ? 'Compiling…' : 'Compile PDF'}</span>
          </button>

          <button
            className="ftex-btn ftex-btn-secondary"
            onClick={() => void handleDownloadPdf()}
            disabled={isCompilingPdf}
            data-testid="export-pdf-btn"
            title="Export Publication-Ready PDF"
          >
            <Download size={13} />
            <span>PDF</span>
          </button>

          <button
            className="ftex-btn ftex-btn-secondary"
            onClick={() => setShowGitHubModal(true)}
            data-testid="github-sync-btn"
            title="Pull, Diff, Merge & Push Atomic Commits to GitHub"
          >
            <GitBranch size={13} />
            <span>GitHub</span>
            {gitChangeCount > 0 && (
              <span className="ftex-badge-dot">{gitChangeCount}</span>
            )}
          </button>

          <button
            className={`ftex-btn ${collabState.connected ? 'ftex-btn-accent' : 'ftex-btn-secondary'}`}
            onClick={() => setShowCollabModal(true)}
            data-testid="collab-btn"
            title="Zero-Server End-to-End Encrypted WebRTC Collaboration"
          >
            <Users size={13} />
            <span>{collabState.connected ? `Live (${collabState.peers.length})` : 'Share'}</span>
          </button>

          <div
            className={`ftex-status-pill ${
              !isOnline
                ? 'offline'
                : engineStatus.ready
                  ? 'ready'
                  : 'warming'
            }`}
            title={engineStatus.detail}
            data-testid="offline-status-pill"
          >
            {isOnline ? <Wifi size={12} /> : <WifiOff size={12} />}
            <span>
              {!isOnline
                ? 'Offline'
                : engineStatus.ready
                  ? 'Offline Ready'
                  : 'Warming WASM…'}
            </span>
          </div>

          <button
            className="ftex-icon-btn"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            title="Toggle Dark / Light Theme"
            aria-label="Toggle theme"
          >
            {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
          </button>
        </div>
      </header>

      {/* Main Workspace Area */}
      <div className="ftex-workspace">
        <div style={{ width: `${sidebarWidth}px`, flexShrink: 0, height: '100%' }}>
          <FileSidebar
            project={project}
            activeFile={activeFile}
            outline={symbolIndex.outline}
            onSelectFile={handleSelectFile}
            onCreateFile={handleCreateFile}
            onCreateFolder={handleCreateFolder}
            onRenameFile={handleRenameFile}
            onDeleteFile={handleDeleteFile}
            onUploadFiles={handleUploadFiles}
            onSetMainFile={(p) =>
              mutateProjectFiles((prev) => ({ ...prev, mainFile: p, updatedAt: Date.now() }))
            }
            onExportZip={handleExportZip}
            onImportZip={(f) => void handleImportZip(f)}
            onJumpToLocation={handleJumpToLocation}
          />
        </div>

        <div className="ftex-resizer" onMouseDown={startSidebarResize} />

        <div className="ftex-main-split">
          {/* Editor Pane */}
          <div className="ftex-editor-pane" style={{ width: `${editorRatio * 100}%` }}>
            <div className="ftex-tabs-bar">
              <div className="ftex-tabs-scroll">
                {openTabs.map((tabPath) => (
                  <div
                    key={tabPath}
                    className={`ftex-tab${tabPath === activeFile ? ' active' : ''}`}
                    onClick={() => setActiveFile(tabPath)}
                  >
                    <span className="ftex-truncate">{tabPath.split('/').pop()}</span>
                    {openTabs.length > 1 && (
                      <button
                        className="ftex-tab-close"
                        onClick={(e) => handleCloseTab(tabPath, e)}
                        aria-label={`Close ${tabPath}`}
                      >
                        <X size={12} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
              <div className="ftex-editor-meta">
                {cursor && (
                  <span>
                    Ln {cursor.line}, Col {cursor.column}
                  </span>
                )}
              </div>
            </div>

            <div className="ftex-editor-surface">
              {activeFileEntry && activeFileEntry.kind === 'binary' ? (
                <div className="ftex-binary-viewer">
                  {activeFileEntry.mimeType?.startsWith('image/') ? (
                    <img
                      src={`data:${activeFileEntry.mimeType};base64,${activeFileEntry.content}`}
                      alt={activeFileEntry.path}
                    />
                  ) : (
                    <div>Binary asset: {activeFileEntry.path}</div>
                  )}
                </div>
              ) : (
                <LatexEditor
                  ref={editorRef}
                  filePath={activeFile}
                  content={activeFileEntry?.content ?? ''}
                  theme={theme}
                  symbolIndexRef={symbolIndexRef}
                  diagnostics={allDiagnostics}
                  collabExtension={collabExtension}
                  onChange={handleFileContentChange}
                  onCursorMove={setCursor}
                  onAutocompleteTiming={(ms) =>
                    setMetrics((prev) => ({ ...prev, autocompleteLastMs: ms }))
                  }
                  onFpsSample={(fps) =>
                    setMetrics((prev) =>
                      prev.editorFps === fps ? prev : { ...prev, editorFps: fps },
                    )
                  }
                  onCompileShortcut={() => void handleCompilePdf()}
                />
              )}
            </div>
          </div>

          <div className="ftex-resizer" onMouseDown={startPaneResize} />

          {/* Preview Pane */}
          <div className="ftex-preview-pane" style={{ width: `${(1 - editorRatio) * 100}%` }}>
            <div className="ftex-preview-bar">
              <div className="ftex-preview-bar-left">
                <span className="ftex-live-badge" data-testid="live-latency-badge">
                  <Sparkles size={12} />
                  {liveResult.updateDurationMs.toFixed(1)} ms
                  {liveResult.fastPath ? ' · O(1)' : ''}
                </span>
                <span className="ftex-preview-meta">
                  {previewMode === 'pdf' && metrics.pdfPageCount > 0
                    ? `${metrics.pdfPageCount} PDF page${metrics.pdfPageCount === 1 ? '' : 's'} · SyncTeX`
                    : `~${liveResult.estimatedPages} page${liveResult.estimatedPages === 1 ? '' : 's'} · Click-to-Source`}
                </span>
              </div>

              <div className="ftex-preview-bar-right">
                <button
                  className="ftex-icon-btn"
                  onClick={() => setZoom((z) => Math.max(0.6, +(z - 0.1).toFixed(2)))}
                  title="Zoom Out"
                >
                  <ZoomOut size={14} />
                </button>
                <span className="ftex-zoom-val">{Math.round(zoom * 100)}%</span>
                <button
                  className="ftex-icon-btn"
                  onClick={() => setZoom((z) => Math.min(2.0, +(z + 0.1).toFixed(2)))}
                  title="Zoom In"
                >
                  <ZoomIn size={14} />
                </button>
              </div>
            </div>

            <div className={`ftex-preview-stage ftex-stage-${previewMode}`}>
              {(previewMode === 'live' || previewMode === 'split') && (
                <LivePreview
                  result={liveResult}
                  cursor={cursor}
                  zoom={zoom}
                  onJumpToSource={handleJumpToLocation}
                />
              )}
              {(previewMode === 'pdf' || previewMode === 'split') && (
                <PdfPreview
                  pdfBytes={pdfBytes}
                  zoom={zoom}
                  syncTex={syncTex}
                  cursor={cursor}
                  isCompiling={isCompilingPdf}
                  onJumpToSource={handleJumpToLocation}
                  onPageCount={(count) =>
                    setMetrics((prev) =>
                      prev.pdfPageCount === count ? prev : { ...prev, pdfPageCount: count },
                    )
                  }
                />
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Diagnostics, Log & Performance Telemetry Drawer */}
      <DiagnosticsDrawer
        diagnostics={allDiagnostics}
        texLog={texLog}
        metrics={metrics}
        engineStatus={engineStatus}
        isOnline={isOnline}
        onJumpToLocation={handleJumpToLocation}
        onWarmOfflineCache={() => {
          showToast('Warming offline TeX Live bundle…');
          void wasmTexService.warmOfflineBundle(projectRef.current).then((res) => {
            if (res.success && res.pdf) {
              setPdfBytes(res.pdf);
              setSyncTex(res.syncTex);
              showToast('Offline bundle cached! Ready for Airplane Mode.');
            }
          });
        }}
      />

      {/* Toast Notification */}
      {toast && (
        <div className="ftex-toast" role="status">
          <CheckCircle2 size={14} />
          <span>{toast}</span>
        </div>
      )}

      {/* Projects & Templates Modal */}
      {showProjectsModal && (
        <div className="ftex-modal-backdrop" onClick={() => setShowProjectsModal(false)}>
          <div
            className="ftex-modal ftex-modal-wide"
            data-testid="projects-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="ftex-modal-header">
              <div className="ftex-modal-title">
                <FolderKanban size={18} />
                <span>Projects & Academic Templates</span>
              </div>
              <button
                className="ftex-icon-btn"
                onClick={() => setShowProjectsModal(false)}
                aria-label="Close"
              >
                <X size={16} />
              </button>
            </div>
            <div className="ftex-modal-body">
              <div className="ftex-section-label">Create from Template</div>
              <div className="ftex-template-grid">
                {PROJECT_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.id}
                    className="ftex-template-card"
                    data-testid={`template-${tpl.id}`}
                    onClick={() => void handleCreateFromTemplate(tpl.id)}
                  >
                    <div className="ftex-tpl-head">
                      <strong>{tpl.title}</strong>
                      <span className="ftex-pill ftex-pill-accent">{tpl.badge}</span>
                    </div>
                    <p>{tpl.subtitle}</p>
                    <span className="ftex-tpl-cta">
                      <Plus size={13} /> Open Template
                    </span>
                  </button>
                ))}
              </div>

              <div className="ftex-section-label" style={{ marginTop: '18px' }}>
                Saved Local Projects (IndexedDB — 100% Offline)
              </div>
              <div className="ftex-saved-list">
                {projects.map((p) => (
                  <div
                    key={p.id}
                    className={`ftex-saved-row${p.id === project.id ? ' active' : ''}`}
                  >
                    <button
                      className="ftex-saved-open"
                      onClick={() => {
                        switchProjectState(p);
                        setShowProjectsModal(false);
                      }}
                    >
                      <strong>{p.name}</strong>
                      <span>
                        {Object.keys(p.files).length} files · {p.mainFile}
                        {p.github ? ` · GitHub ${p.github.owner}/${p.github.repo}` : ''}
                      </span>
                    </button>
                    {projects.length > 1 && (
                      <button
                        className="ftex-icon-btn"
                        onClick={() => void handleDeleteProject(p.id)}
                        title="Delete project"
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* GitHub Sync Modal */}
      {showGitHubModal && (
        <GitHubModal
          project={project}
          onClose={() => setShowGitHubModal(false)}
          onImportPulledRepo={handleImportPulledRepo}
          onUpdateProjectLink={handleUpdateProjectLink}
        />
      )}

      {/* Zero-Server P2P Collaboration Modal */}
      {showCollabModal && (
        <CollabModal
          collabState={collabState}
          files={project.files}
          onClose={() => setShowCollabModal(false)}
        />
      )}
    </div>
  );
};
