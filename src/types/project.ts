export type FileKind = 'text' | 'binary';

export interface ProjectFile {
  path: string; // normalized POSIX relative path, e.g. "sections/intro.tex"
  kind: FileKind;
  content: string; // UTF-8 string for text files; base64 string for binary files
  mimeType?: string;
  updatedAt: number;
}

export interface GitHubLink {
  owner: string;
  repo: string;
  branch: string;
  baseCommitSha: string;
  baseTreeSha: string;
  /** Snapshot of file contents at last pull/push for 3-way merge & local diff */
  baseFiles: Record<string, { kind: FileKind; content: string; sha?: string }>;
  lastSyncedAt: number;
}

export interface Project {
  id: string;
  name: string;
  mainFile: string;
  engine: 'pdflatex' | 'xelatex' | 'auto';
  files: Record<string, ProjectFile>;
  folders: string[]; // explicit empty folders
  createdAt: number;
  updatedAt: number;
  github?: GitHubLink;
}

export type PreviewMode = 'live' | 'pdf' | 'split';

export interface DiagnosticItem {
  id: string;
  file: string;
  line: number; // 1-indexed
  column: number; // 1-indexed
  endLine?: number;
  endColumn?: number;
  severity: 'error' | 'warning' | 'info';
  source: 'linter' | 'tex' | 'bibtex' | 'biber';
  message: string;
  detail?: string;
}

export interface SourceLocation {
  file: string;
  line: number; // 1-indexed
  column: number; // 1-indexed
  offset?: number;
}

export interface PerfMetrics {
  livePreviewLastMs: number;
  livePreviewP95Ms: number;
  livePreviewSamples: number[];
  structuralEditLastMs: number;
  editorFps: number;
  autocompleteLastMs: number;
  diagnosticsLastMs: number;
  pdfCompileLastMs: number | null;
  pdfPageCount: number;
  firstCompileMs: number | null;
}

export function isBinaryPath(path: string): boolean {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  return [
    'png',
    'jpg',
    'jpeg',
    'gif',
    'webp',
    'bmp',
    'ico',
    'pdf',
    'eps',
    'ttf',
    'otf',
    'woff',
    'woff2',
    'zip',
    'gz',
  ].includes(ext);
}

export function guessMimeType(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  switch (ext) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'gif':
      return 'image/gif';
    case 'webp':
      return 'image/webp';
    case 'svg':
      return 'image/svg+xml';
    case 'pdf':
      return 'application/pdf';
    case 'tex':
    case 'sty':
    case 'cls':
    case 'bib':
    case 'bst':
      return 'text/plain;charset=utf-8';
    case 'ttf':
      return 'font/ttf';
    case 'otf':
      return 'font/otf';
    case 'woff2':
      return 'font/woff2';
    default:
      return 'application/octet-stream';
  }
}

export function normalizePath(p: string): string {
  return p
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+/g, '/')
    .replace(/\/$/, '');
}

export function base64ToUint8Array(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
