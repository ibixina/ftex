import { gunzipSync, strFromU8 } from 'fflate';
import type { SourceLocation } from '../types/project';

export interface SyncTexRecord {
  page: number; // 1-indexed
  file: string;
  line: number; // 1-indexed
  col: number;
  x: number; // PDF points (72 pt/in) from left
  y: number; // PDF points from top
  w: number;
  h: number;
}

export interface SyncTexIndex {
  recordsByPage: Map<number, SyncTexRecord[]>;
  recordsByFileLine: Map<string, SyncTexRecord[]>;
  pdfToSource: (page: number, pdfXPt: number, pdfYPt: number) => SourceLocation | null;
  sourceToPdf: (file: string, line: number) => SyncTexRecord | null;
}

function normalizeSyncPath(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/^\.\//, '');
}

/**
 * Parses uncompressed `.synctex` (or gzipped `.synctex.gz`) output from pdfLaTeX / XeLaTeX
 * for exact bidirectional PDF <-> Source synchronization.
 */
export function parseSyncTex(rawInput: string | Uint8Array | null | undefined): SyncTexIndex | null {
  if (!rawInput) return null;

  let text: string;
  if (rawInput instanceof Uint8Array) {
    if (rawInput.length >= 2 && rawInput[0] === 0x1f && rawInput[1] === 0x8b) {
      text = strFromU8(gunzipSync(rawInput));
    } else {
      text = strFromU8(rawInput);
    }
  } else {
    text = rawInput;
  }

  if (!text.includes('SyncTeX Version')) return null;

  const inputs = new Map<number, string>();
  const recordsByPage = new Map<number, SyncTexRecord[]>();
  const recordsByFileLine = new Map<string, SyncTexRecord[]>();

  // SyncTeX coordinates are in scaled points (sp): 65536 sp = 1 TeX pt; 72.27 TeX pt = 72 PDF bp
  const SP_TO_BP = 72 / (72.27 * 65536);

  let currentPage = 0;
  let unit = 1;
  let magnification = 1000;
  let xOffset = 0;
  let yOffset = 0;

  const lines = text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (!ln) continue;

    if (ln.startsWith('Input:')) {
      const firstColon = ln.indexOf(':');
      const secondColon = ln.indexOf(':', firstColon + 1);
      if (secondColon !== -1) {
        const tag = parseInt(ln.slice(firstColon + 1, secondColon), 10);
        const path = normalizeSyncPath(ln.slice(secondColon + 1));
        if (!Number.isNaN(tag) && path) {
          inputs.set(tag, path);
        }
      }
      continue;
    }

    if (ln.startsWith('Magnification:')) {
      magnification = parseFloat(ln.slice(14)) || 1000;
      continue;
    }
    if (ln.startsWith('Unit:')) {
      unit = parseFloat(ln.slice(5)) || 1;
      continue;
    }
    if (ln.startsWith('X Offset:')) {
      xOffset = parseFloat(ln.slice(9)) || 0;
      continue;
    }
    if (ln.startsWith('Y Offset:')) {
      yOffset = parseFloat(ln.slice(9)) || 0;
      continue;
    }

    // Begin page: {1
    if (ln[0] === '{') {
      const p = parseInt(ln.slice(1), 10);
      if (!Number.isNaN(p)) {
        currentPage = p;
        if (!recordsByPage.has(currentPage)) {
          recordsByPage.set(currentPage, []);
        }
      }
      continue;
    }

    if (ln[0] === '}') {
      continue;
    }

    if (currentPage <= 0) continue;

    // Box/node records: h, v, x, k, g, $, [, (
    const code = ln[0];
    if (code === 'h' || code === 'v' || code === 'x' || code === 'k' || code === 'g' || code === '$' || code === '(' || code === '[') {
      // Format: <type><tag>,<line>[,<col>]:<h>,<v>[:<W>,<H>,<D>]
      const colon1 = ln.indexOf(':');
      if (colon1 === -1) continue;
      const headParts = ln.slice(1, colon1).split(',');
      if (headParts.length < 2) continue;
      const tag = parseInt(headParts[0], 10);
      const lineNum = parseInt(headParts[1], 10);
      const colNum = headParts[2] ? parseInt(headParts[2], 10) : 1;
      const file = inputs.get(tag);
      if (!file || Number.isNaN(lineNum) || lineNum <= 0) continue;
      // Skip system TeX Live files
      if (file.startsWith('texlive/')) continue;

      const rest = ln.slice(colon1 + 1);
      const colon2 = rest.indexOf(':');
      const posStr = colon2 === -1 ? rest : rest.slice(0, colon2);
      const sizeStr = colon2 === -1 ? '' : rest.slice(colon2 + 1);

      const posParts = posStr.split(',');
      if (posParts.length < 2) continue;
      const scale = unit * (magnification / 1000) * SP_TO_BP;
      const x = (parseFloat(posParts[0]) + xOffset) * scale;
      const y = (parseFloat(posParts[1]) + yOffset) * scale;
      if (Number.isNaN(x) || Number.isNaN(y)) continue;

      let w = 120;
      let h = 14;
      if (sizeStr) {
        const sp = sizeStr.split(',');
        const pw = parseFloat(sp[0]) * scale;
        const ph = parseFloat(sp[1]) * scale;
        if (!Number.isNaN(pw) && pw > 0) w = pw;
        if (!Number.isNaN(ph) && ph > 0) h = Math.max(8, ph);
      }

      const rec: SyncTexRecord = {
        page: currentPage,
        file,
        line: lineNum,
        col: Number.isNaN(colNum) || colNum <= 0 ? 1 : colNum,
        x,
        y,
        w,
        h,
      };
      recordsByPage.get(currentPage)!.push(rec);
      const flKey = `${file}:${lineNum}`;
      const bucket = recordsByFileLine.get(flKey);
      if (bucket) bucket.push(rec);
      else recordsByFileLine.set(flKey, [rec]);
    }
  }

  return {
    recordsByPage,
    recordsByFileLine,
    pdfToSource(page: number, pdfXPt: number, pdfYPt: number): SourceLocation | null {
      const list = recordsByPage.get(page);
      if (!list || list.length === 0) return null;
      let best: SyncTexRecord | null = null;
      let bestDist = Infinity;

      for (const r of list) {
        // Vertical distance weighted strongly so clicking a line hits that exact line
        const dy = Math.abs(pdfYPt - (r.y - r.h * 0.4));
        const dx =
          pdfXPt < r.x
            ? r.x - pdfXPt
            : pdfXPt > r.x + r.w
              ? pdfXPt - (r.x + r.w)
              : 0;
        const dist = dy * 4 + dx;
        if (dist < bestDist) {
          bestDist = dist;
          best = r;
        }
      }
      if (!best) return null;
      return { file: best.file, line: best.line, column: best.col };
    },
    sourceToPdf(file: string, line: number): SyncTexRecord | null {
      const norm = normalizeSyncPath(file);
      const exact = recordsByFileLine.get(`${norm}:${line}`);
      if (exact && exact.length > 0) return exact[0];

      // Search nearby lines within +-12 lines in same file
      for (let delta = 1; delta <= 12; delta++) {
        const up = recordsByFileLine.get(`${norm}:${line - delta}`);
        if (up && up.length > 0) return up[0];
        const dn = recordsByFileLine.get(`${norm}:${line + delta}`);
        if (dn && dn.length > 0) return dn[0];
      }
      return null;
    },
  };
}
