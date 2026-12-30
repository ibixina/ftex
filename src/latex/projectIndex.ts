import type { DiagnosticItem, ProjectFile } from '../types/project';
import { parseBibFile, type BibEntry } from './bibParser';

export interface MacroDef {
  name: string; // e.g. "\\R"
  args: number;
  optionalDefault?: string;
  body: string;
  file: string;
  line: number;
  isMathOperator?: boolean;
}

export interface LabelDef {
  key: string;
  kind: 'section' | 'equation' | 'figure' | 'table' | 'theorem' | 'listing' | 'other';
  context: string; // heading text, equation latex, or caption
  number: string; // computed number like "2.1" or "1"
  file: string;
  line: number;
  offset: number;
}

export interface OutlineNode {
  level: number; // 0=part, 1=chapter, 2=section, 3=subsection, 4=subsubsection
  command: string;
  title: string;
  number: string;
  file: string;
  line: number;
  offset: number;
  label?: string;
}

export interface FileIndex {
  path: string;
  contentHash: number;
  macros: MacroDef[];
  labels: LabelDef[];
  outline: OutlineNode[];
  inputs: Array<{ raw: string; resolved: string; line: number; col: number }>;
  packages: string[];
  bibResources: string[];
  citations: Array<{ key: string; line: number; col: number }>;
  refs: Array<{ key: string; cmd: string; line: number; col: number }>;
  bibEntries: BibEntry[];
  syntaxDiagnostics: DiagnosticItem[];
}

export interface ProjectSymbolIndex {
  files: Map<string, FileIndex>;
  macros: Map<string, MacroDef>;
  labels: Map<string, LabelDef>;
  bibEntries: Map<string, BibEntry>;
  outline: OutlineNode[];
  packages: Set<string>;
  allFilePaths: string[];
  diagnostics: DiagnosticItem[];
  indexDurationMs: number;
}

export function fastHash(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Strip LaTeX comments on a line while respecting escaped `\%`.
 */
export function stripLineComment(line: string): string {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '%') {
      let bs = 0;
      for (let j = i - 1; j >= 0 && line[j] === '\\'; j--) bs++;
      if (bs % 2 === 0) return line.slice(0, i);
    }
  }
  return line;
}

/**
 * Read balanced `{...}` starting at `startIdx` where `text[startIdx] === '{'`.
 */
export function readBraceGroup(text: string, startIdx: number): { value: string; end: number } | null {
  if (text[startIdx] !== '{') return null;
  let depth = 0;
  for (let i = startIdx; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return { value: text.slice(startIdx + 1, i), end: i + 1 };
      }
    }
  }
  return null;
}

const VERBATIM_ENVS = new Set(['verbatim', 'Verbatim', 'lstlisting', 'minted', 'comment']);

export function resolveTexInputPath(raw: string, allPaths: Set<string>): string {
  const cleaned = raw.trim().replace(/^\.\//, '');
  if (allPaths.has(cleaned)) return cleaned;
  if (!cleaned.endsWith('.tex') && allPaths.has(cleaned + '.tex')) {
    return cleaned + '.tex';
  }
  return cleaned.endsWith('.tex') ? cleaned : cleaned + '.tex';
}

export function indexSingleFile(
  path: string,
  content: string,
  allPaths: Set<string>,
): FileIndex {
  const contentHash = fastHash(content);
  if (path.endsWith('.bib')) {
    return {
      path,
      contentHash,
      macros: [],
      labels: [],
      outline: [],
      inputs: [],
      packages: [],
      bibResources: [],
      citations: [],
      refs: [],
      bibEntries: parseBibFile(content, path),
      syntaxDiagnostics: [],
    };
  }

  const macros: MacroDef[] = [];
  const labels: LabelDef[] = [];
  const outline: OutlineNode[] = [];
  const inputs: FileIndex['inputs'] = [];
  const packages: string[] = [];
  const bibResources: string[] = [];
  const citations: FileIndex['citations'] = [];
  const refs: FileIndex['refs'] = [];
  const syntaxDiagnostics: DiagnosticItem[] = [];

  if (!path.endsWith('.tex') && !path.endsWith('.sty') && !path.endsWith('.cls')) {
    return {
      path,
      contentHash,
      macros,
      labels,
      outline,
      inputs,
      packages,
      bibResources,
      citations,
      refs,
      bibEntries: [],
      syntaxDiagnostics,
    };
  }

  const lines = content.split('\n');
  let offset = 0;
  let inVerbatim: string | null = null;
  let lastHeading = '';
  let lastCaption = '';
  let inEquation = false;
  let equationBuf: string[] = [];
  let inFigure = false;
  let inTable = false;
  let inTheorem = false;

  const envStack: Array<{ name: string; line: number; col: number }> = [];
  const braceStack: Array<{ line: number; col: number }> = [];

  const sectionRe = /\\(part|chapter|section|subsection|subsubsection|paragraph)(\*?)\s*(?:\[[^\]]*\])?\s*\{/;
  const macroRe = /\\(?:re|provide)?newcommand\*?\s*\{?(\\[a-zA-Z@]+)\}?\s*(?:\[(\d+)\])?\s*(?:\[([^\]]*)\])?\s*\{/g;
  const mathOpRe = /\\DeclareMathOperator(\*?)\s*\{(\\[a-zA-Z@]+)\}\s*\{/g;
  const defRe = /\\def\s*(\\[a-zA-Z@]+)\s*\{/g;
  const labelRe = /\\label\{([^}]+)\}/g;
  const inputRe = /\\(?:input|include)\{([^}]+)\}/g;
  const pkgRe = /\\usepackage(?:\[[^\]]*\])?\{([^}]+)\}/g;
  const bibResRe = /\\(?:addbibresource|bibliography)\{([^}]+)\}/g;
  const citeRe = /\\(?:cite|parencite|textcite|autocite|footcite|fullcite|citep|citet|citeauthor|citeyear)\*?(?:\[[^\]]*\])*\{([^}]+)\}/g;
  const refRe = /\\(ref|eqref|autoref|cref|Cref|pageref|nameref)\{([^}]+)\}/g;
  const captionRe = /\\caption(?:\[[^\]]*\])?\{/;
  const beginEndRe = /\\(begin|end)\{([^}]+)\}/g;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const rawLine = lines[lineIdx];
    const lineNum = lineIdx + 1;
    const lineStartOffset = offset;
    offset += rawLine.length + 1;

    if (inVerbatim) {
      const endMatch = rawLine.match(new RegExp(`\\\\end\\{${inVerbatim}\\}`));
      if (endMatch) {
        inVerbatim = null;
        // Pop verbatim from envStack
        for (let k = envStack.length - 1; k >= 0; k--) {
          if (envStack[k].name === endMatch[0].slice(5, -1)) {
            envStack.splice(k, 1);
            break;
          }
        }
      }
      continue;
    }

    const code = stripLineComment(rawLine);
    if (!code.trim()) continue;

    // Brace balance check (fast scan, skip huge generated comment/data noise gracefully)
    for (let c = 0; c < code.length; c++) {
      const ch = code[c];
      if (ch === '\\') {
        c++;
        continue;
      }
      if (ch === '{') {
        braceStack.push({ line: lineNum, col: c + 1 });
      } else if (ch === '}') {
        if (braceStack.length === 0) {
          if (syntaxDiagnostics.length < 40) {
            syntaxDiagnostics.push({
              id: `unmatched-close-brace-${path}-${lineNum}-${c}`,
              file: path,
              line: lineNum,
              column: c + 1,
              severity: 'error',
              source: 'linter',
              message: 'Unmatched closing brace `}`',
            });
          }
        } else {
          braceStack.pop();
        }
      }
    }

    // Track \begin / \end
    beginEndRe.lastIndex = 0;
    let beMatch: RegExpExecArray | null;
    while ((beMatch = beginEndRe.exec(code)) !== null) {
      const kind = beMatch[1];
      const envName = beMatch[2].trim();
      const col = beMatch.index + 1;
      if (kind === 'begin') {
        envStack.push({ name: envName, line: lineNum, col });
        if (VERBATIM_ENVS.has(envName)) {
          // Check if \end{env} is on the same line
          if (!code.includes(`\\end{${envName}}`)) {
            inVerbatim = envName;
          } else {
            envStack.pop();
          }
          break;
        }
        if (/^(equation|align|gather|multline|flalign|eqnarray)\*?$/.test(envName)) {
          inEquation = true;
          equationBuf = [];
        } else if (envName === 'figure' || envName === 'figure*') {
          inFigure = true;
          lastCaption = '';
        } else if (envName === 'table' || envName === 'table*') {
          inTable = true;
          lastCaption = '';
        } else if (/^(theorem|lemma|proposition|corollary|definition|remark)$/.test(envName)) {
          inTheorem = true;
        }
      } else {
        if (/^(equation|align|gather|multline|flalign|eqnarray)\*?$/.test(envName)) {
          inEquation = false;
        } else if (envName === 'figure' || envName === 'figure*') {
          inFigure = false;
        } else if (envName === 'table' || envName === 'table*') {
          inTable = false;
        } else if (/^(theorem|lemma|proposition|corollary|definition|remark)$/.test(envName)) {
          inTheorem = false;
        }

        const top = envStack[envStack.length - 1];
        if (!top) {
          if (syntaxDiagnostics.length < 40) {
            syntaxDiagnostics.push({
              id: `extra-end-${path}-${lineNum}-${col}`,
              file: path,
              line: lineNum,
              column: col,
              severity: 'error',
              source: 'linter',
              message: `Unexpected \\end{${envName}} without matching \\begin{${envName}}`,
            });
          }
        } else if (top.name === envName) {
          envStack.pop();
        } else {
          // Search stack for matching open
          const matchIdx = envStack.map((e) => e.name).lastIndexOf(envName);
          if (matchIdx !== -1) {
            const unclosed = envStack.pop()!;
            if (syntaxDiagnostics.length < 40) {
              syntaxDiagnostics.push({
                id: `mismatch-env-${path}-${lineNum}-${col}`,
                file: path,
                line: lineNum,
                column: col,
                severity: 'error',
                source: 'linter',
                message: `Environment mismatch: found \\end{${envName}} while \\begin{${unclosed.name}} (line ${unclosed.line}) is still open`,
              });
            }
            envStack.splice(matchIdx, 1);
          } else if (syntaxDiagnostics.length < 40) {
            syntaxDiagnostics.push({
              id: `mismatch-end-${path}-${lineNum}-${col}`,
              file: path,
              line: lineNum,
              column: col,
              severity: 'error',
              source: 'linter',
              message: `Unexpected \\end{${envName}}; expected \\end{${top.name}}`,
            });
          }
        }
      }
    }

    if (inEquation && !code.includes('\\begin{') && !code.includes('\\end{') && !code.includes('\\label{')) {
      equationBuf.push(code.trim());
    }

    // Sections / Outline
    const secM = sectionRe.exec(code);
    if (secM) {
      const braceIdx = secM.index + secM[0].length - 1;
      const grp = readBraceGroup(code, braceIdx);
      if (grp) {
        const cmd = secM[1];
        const levelMap: Record<string, number> = {
          part: 0,
          chapter: 1,
          section: 2,
          subsection: 3,
          subsubsection: 4,
          paragraph: 5,
        };
        const title = grp.value.replace(/\\(textbf|textit|emph|texttt)\{([^}]*)\}/g, '$2').trim();
        lastHeading = title;
        outline.push({
          level: levelMap[cmd] ?? 2,
          command: cmd + (secM[2] || ''),
          title,
          number: '',
          file: path,
          line: lineNum,
          offset: lineStartOffset + secM.index,
        });
      }
    }

    // Caption
    const capM = captionRe.exec(code);
    if (capM) {
      const grp = readBraceGroup(code, capM.index + capM[0].length - 1);
      if (grp) lastCaption = grp.value.trim();
    }

    // Macros: \newcommand, \renewcommand, \providecommand
    macroRe.lastIndex = 0;
    let mMatch: RegExpExecArray | null;
    while ((mMatch = macroRe.exec(code)) !== null) {
      const grp = readBraceGroup(code, mMatch.index + mMatch[0].length - 1);
      if (grp) {
        macros.push({
          name: mMatch[1],
          args: mMatch[2] ? parseInt(mMatch[2], 10) : 0,
          optionalDefault: mMatch[3],
          body: grp.value,
          file: path,
          line: lineNum,
        });
      }
    }

    // \DeclareMathOperator
    mathOpRe.lastIndex = 0;
    while ((mMatch = mathOpRe.exec(code)) !== null) {
      const grp = readBraceGroup(code, mMatch.index + mMatch[0].length - 1);
      if (grp) {
        macros.push({
          name: mMatch[2],
          args: 0,
          body: `\\operatorname${mMatch[1]}{${grp.value}}`,
          file: path,
          line: lineNum,
          isMathOperator: true,
        });
      }
    }

    // \def
    defRe.lastIndex = 0;
    while ((mMatch = defRe.exec(code)) !== null) {
      const grp = readBraceGroup(code, mMatch.index + mMatch[0].length - 1);
      if (grp) {
        macros.push({
          name: mMatch[1],
          args: 0,
          body: grp.value,
          file: path,
          line: lineNum,
        });
      }
    }

    // Labels
    labelRe.lastIndex = 0;
    let lMatch: RegExpExecArray | null;
    while ((lMatch = labelRe.exec(code)) !== null) {
      const key = lMatch[1].trim();
      let kind: LabelDef['kind'] = 'other';
      let ctx = lastHeading;
      if (inEquation || key.startsWith('eq:')) {
        kind = 'equation';
        ctx = equationBuf.join(' ').trim() || rawLine.trim();
      } else if (inFigure || key.startsWith('fig:')) {
        kind = 'figure';
        ctx = lastCaption || key;
      } else if (inTable || key.startsWith('tab:')) {
        kind = 'table';
        ctx = lastCaption || key;
      } else if (inTheorem || /^(thm|lem|def|prop|cor):/.test(key)) {
        kind = 'theorem';
        ctx = lastHeading || key;
      } else if (key.startsWith('lst:')) {
        kind = 'listing';
        ctx = lastCaption || 'Code Listing';
      } else if (/^(sec|subsec|ch|app):/.test(key) || lastHeading) {
        kind = 'section';
        ctx = lastHeading || key;
      }
      labels.push({
        key,
        kind,
        context: ctx,
        number: '',
        file: path,
        line: lineNum,
        offset: lineStartOffset + lMatch.index,
      });
      if (outline.length > 0 && !outline[outline.length - 1].label && lineNum - outline[outline.length - 1].line <= 3) {
        outline[outline.length - 1].label = key;
      }
    }

    // \input / \include
    inputRe.lastIndex = 0;
    let iMatch: RegExpExecArray | null;
    while ((iMatch = inputRe.exec(code)) !== null) {
      const raw = iMatch[1].trim();
      inputs.push({
        raw,
        resolved: resolveTexInputPath(raw, allPaths),
        line: lineNum,
        col: iMatch.index + 1,
      });
    }

    // \usepackage
    pkgRe.lastIndex = 0;
    let pMatch: RegExpExecArray | null;
    while ((pMatch = pkgRe.exec(code)) !== null) {
      for (const pkg of pMatch[1].split(',')) {
        const t = pkg.trim();
        if (t) packages.push(t);
      }
    }

    // \addbibresource / \bibliography
    bibResRe.lastIndex = 0;
    let bMatch: RegExpExecArray | null;
    while ((bMatch = bibResRe.exec(code)) !== null) {
      for (const res of bMatch[1].split(',')) {
        const t = res.trim();
        if (t) bibResources.push(t.endsWith('.bib') ? t : t + '.bib');
      }
    }

    // Citations
    citeRe.lastIndex = 0;
    let cMatch: RegExpExecArray | null;
    while ((cMatch = citeRe.exec(code)) !== null) {
      for (const k of cMatch[1].split(',')) {
        const key = k.trim();
        if (key) {
          citations.push({ key, line: lineNum, col: cMatch.index + 1 });
        }
      }
    }

    // Refs
    refRe.lastIndex = 0;
    let rMatch: RegExpExecArray | null;
    while ((rMatch = refRe.exec(code)) !== null) {
      const key = rMatch[2].trim();
      if (key) {
        refs.push({ key, cmd: rMatch[1], line: lineNum, col: rMatch.index + 1 });
      }
    }
  }

  // Report unclosed environments
  for (const openEnv of envStack.slice(-5)) {
    syntaxDiagnostics.push({
      id: `unclosed-env-${path}-${openEnv.line}-${openEnv.col}`,
      file: path,
      line: openEnv.line,
      column: openEnv.col,
      severity: 'error',
      source: 'linter',
      message: `Unclosed environment \\begin{${openEnv.name}}`,
    });
  }

  // Report unclosed braces
  if (braceStack.length > 0 && syntaxDiagnostics.length < 40) {
    const lastOpen = braceStack[braceStack.length - 1];
    syntaxDiagnostics.push({
      id: `unclosed-brace-${path}-${lastOpen.line}-${lastOpen.col}`,
      file: path,
      line: lastOpen.line,
      column: lastOpen.col,
      severity: 'error',
      source: 'linter',
      message: `Unclosed opening brace \`{\` (${braceStack.length} unclosed)`,
    });
  }

  return {
    path,
    contentHash,
    macros,
    labels,
    outline,
    inputs,
    packages,
    bibResources,
    citations,
    refs,
    bibEntries: [],
    syntaxDiagnostics,
  };
}

/**
 * Incrementally maintains the multi-file project symbol index.
 * Unchanged files reuse their cached FileIndex (O(1) hash check),
 * keeping re-indexing under ~2-4 ms on single-file edits!
 */
export class IncrementalProjectIndexer {
  private fileCache = new Map<string, FileIndex>();

  update(
    files: Record<string, ProjectFile>,
    mainFile: string,
  ): ProjectSymbolIndex {
    const t0 = performance.now();
    const allPaths = new Set(Object.keys(files));
    const currentPaths = new Set<string>();

    for (const [path, pf] of Object.entries(files)) {
      if (pf.kind !== 'text') continue;
      currentPaths.add(path);
      const h = fastHash(pf.content);
      const cached = this.fileCache.get(path);
      if (!cached || cached.contentHash !== h) {
        this.fileCache.set(path, indexSingleFile(path, pf.content, allPaths));
      }
    }

    for (const p of this.fileCache.keys()) {
      if (!currentPaths.has(p)) this.fileCache.delete(p);
    }

    // Traverse in document order starting from mainFile so numbering & outline follow \input order
    const orderedFiles: string[] = [];
    const visited = new Set<string>();
    const visit = (p: string) => {
      if (visited.has(p)) return;
      visited.add(p);
      const idx = this.fileCache.get(p);
      if (!idx) return;
      orderedFiles.push(p);
      for (const inp of idx.inputs) {
        if (this.fileCache.has(inp.resolved)) {
          visit(inp.resolved);
        }
      }
    };
    visit(mainFile);
    for (const p of currentPaths) {
      if (!visited.has(p)) orderedFiles.push(p);
    }

    const macros = new Map<string, MacroDef>();
    const labels = new Map<string, LabelDef>();
    const bibEntries = new Map<string, BibEntry>();
    const outline: OutlineNode[] = [];
    const packages = new Set<string>();
    const diagnostics: DiagnosticItem[] = [];

    let sec = 0;
    let subsec = 0;
    let subsubsec = 0;
    let eqNum = 0;
    let figNum = 0;
    let tabNum = 0;
    let thmNum = 0;
    let lstNum = 0;

    // Pass 1: collect bib entries, macros, packages, outline, labels, syntax diagnostics
    for (const p of orderedFiles) {
      const idx = this.fileCache.get(p);
      if (!idx) continue;

      for (const b of idx.bibEntries) bibEntries.set(b.key, b);
      for (const m of idx.macros) macros.set(m.name, m);
      for (const pkg of idx.packages) packages.add(pkg);
      for (const d of idx.syntaxDiagnostics) diagnostics.push(d);

      for (const o of idx.outline) {
        const starred = o.command.endsWith('*');
        let numStr = '';
        if (!starred) {
          if (o.level <= 2) {
            sec++;
            subsec = 0;
            subsubsec = 0;
            numStr = `${sec}`;
          } else if (o.level === 3) {
            subsec++;
            subsubsec = 0;
            numStr = `${sec}.${subsec}`;
          } else if (o.level === 4) {
            subsubsec++;
            numStr = `${sec}.${subsec}.${subsubsec}`;
          }
        }
        outline.push({ ...o, number: numStr });
      }

      for (const l of idx.labels) {
        let num = '';
        if (l.kind === 'section') {
          num = subsubsec > 0 ? `${sec}.${subsec}.${subsubsec}` : subsec > 0 ? `${sec}.${subsec}` : `${sec || 1}`;
        } else if (l.kind === 'equation') {
          eqNum++;
          num = `${eqNum}`;
        } else if (l.kind === 'figure') {
          figNum++;
          num = `${figNum}`;
        } else if (l.kind === 'table') {
          tabNum++;
          num = `${tabNum}`;
        } else if (l.kind === 'theorem') {
          thmNum++;
          num = `${sec || 1}.${thmNum}`;
        } else if (l.kind === 'listing') {
          lstNum++;
          num = `${lstNum}`;
        }

        if (labels.has(l.key)) {
          const prev = labels.get(l.key)!;
          diagnostics.push({
            id: `dup-label-${l.file}-${l.line}-${l.key}`,
            file: l.file,
            line: l.line,
            column: 1,
            severity: 'warning',
            source: 'linter',
            message: `Duplicate \\label{${l.key}} (already defined in ${prev.file}:${prev.line})`,
          });
        } else {
          labels.set(l.key, { ...l, number: num });
        }
      }
    }

    // Pass 2: cross-file reference, citation, and \input checks
    for (const p of orderedFiles) {
      const idx = this.fileCache.get(p);
      if (!idx) continue;

      for (const inp of idx.inputs) {
        if (!allPaths.has(inp.resolved) && !allPaths.has(inp.raw)) {
          diagnostics.push({
            id: `missing-input-${p}-${inp.line}-${inp.raw}`,
            file: p,
            line: inp.line,
            column: inp.col,
            severity: 'error',
            source: 'linter',
            message: `Included file not found: "${inp.raw}"`,
          });
        }
      }

      for (const r of idx.refs) {
        if (!labels.has(r.key) && diagnostics.length < 80) {
          diagnostics.push({
            id: `undef-ref-${p}-${r.line}-${r.col}-${r.key}`,
            file: p,
            line: r.line,
            column: r.col,
            severity: 'warning',
            source: 'linter',
            message: `Undefined reference \\${r.cmd}{${r.key}}`,
          });
        }
      }

      if (bibEntries.size > 0) {
        for (const c of idx.citations) {
          if (!bibEntries.has(c.key) && diagnostics.length < 80) {
            diagnostics.push({
              id: `undef-cite-${p}-${c.line}-${c.col}-${c.key}`,
              file: p,
              line: c.line,
              column: c.col,
              severity: 'warning',
              source: 'linter',
              message: `Undefined citation key "${c.key}"`,
            });
          }
        }
      }
    }

    return {
      files: new Map(this.fileCache),
      macros,
      labels,
      bibEntries,
      outline,
      packages,
      allFilePaths: Array.from(allPaths).sort(),
      diagnostics,
      indexDurationMs: performance.now() - t0,
    };
  }
}
