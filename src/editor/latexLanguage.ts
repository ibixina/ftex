import {
  StreamLanguage,
  foldService,
  type StreamParser,
} from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { EditorSelection, type Extension } from '@codemirror/state';

interface TexState {
  inMath: null | '$' | '$$' | '\\(' | '\\[';
  inVerbatim: string | null;
}

const VERBATIM_ENVS = new Set(['verbatim', 'Verbatim', 'lstlisting', 'minted']);
const STRUCTURE_CMDS = new Set([
  '\\documentclass',
  '\\usepackage',
  '\\part',
  '\\chapter',
  '\\section',
  '\\subsection',
  '\\subsubsection',
  '\\paragraph',
  '\\subparagraph',
  '\\title',
  '\\author',
  '\\date',
  '\\maketitle',
  '\\tableofcontents',
  '\\input',
  '\\include',
  '\\addbibresource',
  '\\bibliography',
  '\\bibliographystyle',
  '\\printbibliography',
]);

const latexStreamParser: StreamParser<TexState> = {
  startState(): TexState {
    return { inMath: null, inVerbatim: null };
  },
  copyState(s: TexState): TexState {
    return { inMath: s.inMath, inVerbatim: s.inVerbatim };
  },
  token(stream, state) {
    // Inside verbatim/minted/lstlisting block
    if (state.inVerbatim) {
      const endPat = `\\end{${state.inVerbatim}}`;
      if (stream.match(endPat)) {
        state.inVerbatim = null;
        return 'keyword';
      }
      stream.next();
      return 'monospace';
    }

    // Comments
    if (stream.peek() === '%') {
      stream.skipToEnd();
      return 'comment';
    }

    // Display math $$
    if (stream.match('$$')) {
      if (state.inMath === '$$') {
        state.inMath = null;
      } else if (!state.inMath) {
        state.inMath = '$$';
      }
      return 'string.special';
    }

    // Inline math $
    if (stream.peek() === '$') {
      stream.next();
      if (state.inMath === '$') {
        state.inMath = null;
      } else if (!state.inMath) {
        state.inMath = '$';
      }
      return 'string.special';
    }

    // Escaped commands & math delimiters
    if (stream.peek() === '\\') {
      if (stream.match('\\(')) {
        if (!state.inMath) state.inMath = '\\(';
        return 'string.special';
      }
      if (stream.match('\\)')) {
        if (state.inMath === '\\(') state.inMath = null;
        return 'string.special';
      }
      if (stream.match('\\[')) {
        if (!state.inMath) state.inMath = '\\[';
        return 'string.special';
      }
      if (stream.match('\\]')) {
        if (state.inMath === '\\[') state.inMath = null;
        return 'string.special';
      }

      // \begin{env} / \end{env}
      const beginMatch = stream.match(/^\\begin\{([^}]+)\}/);
      if (beginMatch && Array.isArray(beginMatch)) {
        const env = beginMatch[1].trim();
        if (VERBATIM_ENVS.has(env)) {
          state.inVerbatim = env;
        }
        return 'keyword';
      }
      if (stream.match(/^\\end\{[^}]+\}/)) {
        return 'keyword';
      }

      // Regular control sequence
      const cmdMatch = stream.match(/^\\[a-zA-Z@]+\*?/);
      if (cmdMatch && Array.isArray(cmdMatch)) {
        const cmd = cmdMatch[0];
        if (STRUCTURE_CMDS.has(cmd.replace(/\*$/, ''))) {
          return 'heading';
        }
        if (/^\\(cite|parencite|textcite|autocite|ref|eqref|autoref|label)/.test(cmd)) {
          return 'link';
        }
        if (/^\\(newcommand|renewcommand|providecommand|DeclareMathOperator|def)$/.test(cmd)) {
          return 'macroName';
        }
        return state.inMath ? 'operator' : 'tagName';
      }

      // Single-char escaped symbol (\%, \{, \\, etc.)
      stream.next();
      if (!stream.eol()) stream.next();
      return 'escape';
    }

    // Braces & brackets
    const ch = stream.peek();
    if (ch === '{' || ch === '}' || ch === '[' || ch === ']') {
      stream.next();
      return 'bracket';
    }

    // Numbers in math mode
    if (state.inMath) {
      if (stream.match(/^[0-9]+(\.[0-9]+)?/)) return 'number';
      if (ch === '^' || ch === '_' || ch === '&' || ch === '=') {
        stream.next();
        return 'operator';
      }
      stream.next();
      return 'variableName';
    }

    // Fast-consume plain prose until special char
    stream.eatWhile(/[^\\$%{}\[\]]/);
    if (stream.current().length === 0) stream.next();
    return null;
  },
};

export const latexLanguage = StreamLanguage.define(latexStreamParser);

const SECTION_LEVELS: Record<string, number> = {
  part: 0,
  chapter: 1,
  section: 2,
  subsection: 3,
  subsubsection: 4,
  paragraph: 5,
};

/**
 * Code folding for \begin{env}...\end{env} and hierarchical \section blocks.
 * Runs in O(lines-in-fold) on demand only when rendering fold gutter or folding.
 */
export const latexFoldService = foldService.of((state, lineStart, lineEnd) => {
  const lineText = state.sliceDoc(lineStart, lineEnd);

  // 1. Fold \begin{env} ... \end{env}
  const beginM = lineText.match(/\\begin\{([^}]+)\}/);
  if (beginM && !lineText.includes(`\\end{${beginM[1]}}`)) {
    const env = beginM[1];
    const doc = state.doc;
    const startLineNum = doc.lineAt(lineStart).number;
    let depth = 1;
    const maxScan = Math.min(doc.lines, startLineNum + 4000);
    for (let ln = startLineNum + 1; ln <= maxScan; ln++) {
      const l = doc.line(ln);
      if (l.text.includes(`\\begin{${env}}`)) depth++;
      if (l.text.includes(`\\end{${env}}`)) {
        depth--;
        if (depth === 0) {
          return { from: lineEnd, to: l.from - 1 };
        }
      }
    }
  }

  // 2. Fold \section / \subsection / \chapter until next same-or-higher heading or \end{document}
  const secM = lineText.match(/^\s*\\(part|chapter|section|subsection|subsubsection|paragraph)\*?\s*(?:\[[^\]]*\])?\s*\{/);
  if (secM) {
    const level = SECTION_LEVELS[secM[1]] ?? 2;
    const doc = state.doc;
    const startLineNum = doc.lineAt(lineStart).number;
    const maxScan = Math.min(doc.lines, startLineNum + 6000);
    let endLine = startLineNum;
    for (let ln = startLineNum + 1; ln <= maxScan; ln++) {
      const l = doc.line(ln);
      if (/^\s*\\(end\{document\}|printbibliography|bibliography\b|appendix\b)/.test(l.text)) {
        break;
      }
      const nextSec = l.text.match(/^\s*\\(part|chapter|section|subsection|subsubsection|paragraph)\*?\s*(?:\[[^\]]*\])?\s*\{/);
      if (nextSec && (SECTION_LEVELS[nextSec[1]] ?? 2) <= level) {
        break;
      }
      endLine = ln;
    }
    if (endLine > startLineNum) {
      return { from: lineEnd, to: doc.line(endLine).to };
    }
  }

  return null;
});

/**
 * Auto-close \begin{env} when typing the closing `}` of `\begin{env}`.
 */
export const autoCloseLatexEnv: Extension = EditorView.inputHandler.of(
  (view, from, to, text) => {
    if (text !== '}') return false;
    const line = view.state.doc.lineAt(from);
    const before = view.state.sliceDoc(line.from, from);
    const m = before.match(/\\begin\{([a-zA-Z0-9*]+)$/);
    if (!m) return false;

    const envName = m[1];
    const afterRest = view.state.sliceDoc(to, Math.min(view.state.doc.length, to + 600));
    // Skip if already closed immediately below
    if (new RegExp(`^\\}?\\s*(?:\\n\\s*)?\\\\end\\{${envName.replace('*', '\\*')}\\}`).test(afterRest)) {
      return false;
    }

    const indentMatch = line.text.match(/^(\s*)/);
    const indent = indentMatch ? indentMatch[1] : '';
    const innerIndent = indent + '  ';
    const insertion = `}\n${innerIndent}\n${indent}\\end{${envName}}`;
    const cursorPos = from + 2 + innerIndent.length;

    view.dispatch({
      changes: { from, to, insert: insertion },
      selection: EditorSelection.cursor(cursorPos),
      scrollIntoView: true,
    });
    return true;
  },
);
