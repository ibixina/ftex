import type { DiagnosticItem } from '../types/project';

/**
 * Parses pdfLaTeX / XeLaTeX / BibTeX log output into structured clickable diagnostics
 * mapped to exact files and line numbers.
 */
export function parseTexLog(log: string, defaultFile: string): DiagnosticItem[] {
  const diagnostics: DiagnosticItem[] = [];
  const seen = new Set<string>();
  const lines = log.split(/\r?\n/);

  const fileStack: string[] = [defaultFile];
  const normalizeFile = (raw: string): string =>
    raw
      .trim()
      .replace(/^\.\//, '')
      .replace(/^\//, '');

  const pushDiag = (
    file: string,
    line: number,
    severity: DiagnosticItem['severity'],
    source: DiagnosticItem['source'],
    message: string,
    detail?: string,
  ) => {
    const cleanFile = normalizeFile(file) || defaultFile;
    // Ignore internal TeX Live system files when attributing errors unless no user file is open
    const mappedFile = cleanFile.startsWith('texlive/') ? defaultFile : cleanFile;
    const key = `${mappedFile}:${line}:${severity}:${message}`;
    if (seen.has(key)) return;
    seen.add(key);
    diagnostics.push({
      id: `tex-${diagnostics.length}-${line}`,
      file: mappedFile,
      line: Math.max(1, line),
      column: 1,
      severity,
      source,
      message: message.trim(),
      detail,
    });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Track current input file from TeX parentheses e.g. (./sections/methods.tex
    const openFileMatches = line.matchAll(/\(\.?\/?([^\s()]+\.(?:tex|sty|cls|bbl|bib))/g);
    for (const fm of openFileMatches) {
      const f = normalizeFile(fm[1]);
      if (!f.startsWith('texlive/')) {
        fileStack.push(f);
      }
    }

    // 1. --file-line-error style: ./sections/methods.tex:42: Undefined control sequence.
    const fleM = line.match(/^([^\s:()]+?\.(?:tex|sty|cls|bbl)):(\d+):\s*(.+)$/);
    if (fleM) {
      const nextCtx = lines[i + 1]?.trim();
      pushDiag(fleM[1], parseInt(fleM[2], 10), 'error', 'tex', fleM[3], nextCtx);
      continue;
    }

    // 2. Classic TeX error: ! Undefined control sequence. followed by l.42 ...
    if (line.startsWith('! ')) {
      const msg = line.slice(2).trim();
      let errLine = 1;
      let detail = '';
      for (let j = i + 1; j < Math.min(lines.length, i + 10); j++) {
        const lm = lines[j].match(/^l\.(\d+)\s*(.*)$/);
        if (lm) {
          errLine = parseInt(lm[1], 10);
          detail = lm[2].trim();
          break;
        }
      }
      const curFile = fileStack[fileStack.length - 1] ?? defaultFile;
      pushDiag(curFile, errLine, 'error', 'tex', msg, detail || undefined);
      continue;
    }

    // 3. LaTeX / Package Warning with input line number
    const warnM = line.match(/^(?:LaTeX|Package\s+[a-zA-Z0-9_-]+)\s+Warning:\s*(.+)$/);
    if (warnM) {
      let fullMsg = warnM[1];
      let j = i + 1;
      while (j < Math.min(lines.length, i + 4) && lines[j].startsWith('(')) {
        fullMsg += ' ' + lines[j].replace(/^\([^)]+\)\s*/, '').trim();
        j++;
      }
      const lnM = fullMsg.match(/on input line (\d+)/);
      const lineNum = lnM ? parseInt(lnM[1], 10) : 1;
      const curFile = fileStack[fileStack.length - 1] ?? defaultFile;
      // Suppress harmless rerun/font-shape noise unless meaningful
      if (!/Label\(s\) may have changed|Please \(re\)run Biber/.test(fullMsg)) {
        pushDiag(curFile, lineNum, 'warning', 'tex', fullMsg);
      }
      continue;
    }

    // 4. Overfull / Underfull hbox warnings (keep concise)
    const boxM = line.match(/^(Overfull \\hbox \([^)]+\)) in paragraph at lines (\d+)--(\d+)/);
    if (boxM && diagnostics.length < 60) {
      const curFile = fileStack[fileStack.length - 1] ?? defaultFile;
      pushDiag(curFile, parseInt(boxM[2], 10), 'info', 'tex', `${boxM[1]} (lines ${boxM[2]}–${boxM[3]})`);
    }
  }

  return diagnostics;
}
