export type TokenKind =
  | 'plain'
  | 'keyword'
  | 'type'
  | 'string'
  | 'comment'
  | 'number'
  | 'func'
  | 'op'
  | 'decorator';

export interface CodeToken {
  kind: TokenKind;
  text: string;
}

const KEYWORDS_BY_LANG: Record<string, Set<string>> = {
  python: new Set([
    'def', 'class', 'return', 'if', 'elif', 'else', 'for', 'while', 'in', 'not',
    'and', 'or', 'is', 'None', 'True', 'False', 'import', 'from', 'as', 'with',
    'try', 'except', 'finally', 'raise', 'yield', 'lambda', 'pass', 'break',
    'continue', 'async', 'await', 'assert', 'del', 'global', 'nonlocal', 'match', 'case',
  ]),
  javascript: new Set([
    'function', 'const', 'let', 'var', 'return', 'if', 'else', 'for', 'while',
    'do', 'switch', 'case', 'break', 'continue', 'new', 'class', 'extends',
    'import', 'export', 'from', 'default', 'async', 'await', 'try', 'catch',
    'finally', 'throw', 'typeof', 'instanceof', 'in', 'of', 'true', 'false',
    'null', 'undefined', 'this', 'super', 'interface', 'type', 'enum', 'readonly',
  ]),
  rust: new Set([
    'fn', 'let', 'mut', 'pub', 'struct', 'enum', 'impl', 'trait', 'for', 'while',
    'loop', 'if', 'else', 'match', 'return', 'use', 'mod', 'crate', 'where',
    'async', 'await', 'move', 'ref', 'const', 'static', 'unsafe', 'extern',
    'true', 'false', 'self', 'Self', 'as', 'in', 'break', 'continue',
  ]),
  c: new Set([
    'int', 'long', 'short', 'char', 'float', 'double', 'void', 'const', 'static',
    'struct', 'union', 'enum', 'typedef', 'return', 'if', 'else', 'for', 'while',
    'do', 'switch', 'case', 'break', 'continue', 'sizeof', 'include', 'define',
    'class', 'public', 'private', 'protected', 'template', 'typename', 'auto',
    'nullptr', 'true', 'false', 'namespace', 'using', 'virtual', 'override', 'new', 'delete',
  ]),
  latex: new Set([
    'documentclass', 'usepackage', 'begin', 'end', 'section', 'subsection',
    'newcommand', 'renewcommand', 'input', 'include', 'label', 'ref', 'cite',
  ]),
  bash: new Set([
    'if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while',
    'case', 'esac', 'function', 'return', 'export', 'local', 'echo', 'exit', 'set',
  ]),
};

const TYPES_SET = new Set([
  'int', 'str', 'float', 'bool', 'list', 'dict', 'tuple', 'set', 'bytes', 'any',
  'void', 'number', 'string', 'boolean', 'Promise', 'Map', 'Set', 'Array', 'Uint8Array',
  'Vec', 'Option', 'Result', 'String', 'usize', 'i32', 'i64', 'u32', 'u64', 'f64', 'size_t',
]);

function normalizeLang(lang: string): string {
  const l = lang.toLowerCase().trim();
  if (l === 'py' || l === 'python3') return 'python';
  if (l === 'ts' || l === 'tsx' || l === 'typescript' || l === 'js' || l === 'jsx') return 'javascript';
  if (l === 'rs') return 'rust';
  if (l === 'cpp' || l === 'c++' || l === 'cxx' || l === 'cc' || l === 'h' || l === 'hpp' || l === 'java' || l === 'go') return 'c';
  if (l === 'tex') return 'latex';
  if (l === 'sh' || l === 'shell' || l === 'zsh') return 'bash';
  return l;
}

export function tokenizeCodeLine(line: string, rawLang = 'python'): CodeToken[] {
  const lang = normalizeLang(rawLang);
  const kw = KEYWORDS_BY_LANG[lang] ?? KEYWORDS_BY_LANG.python;
  const tokens: CodeToken[] = [];
  let i = 0;
  const n = line.length;

  const push = (kind: TokenKind, text: string) => {
    if (!text) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.kind === kind) prev.text += text;
    else tokens.push({ kind, text });
  };

  while (i < n) {
    const ch = line[i];

    // Comments
    if ((lang === 'python' || lang === 'bash') && ch === '#') {
      push('comment', line.slice(i));
      break;
    }
    if (lang === 'latex' && ch === '%') {
      push('comment', line.slice(i));
      break;
    }
    if ((lang === 'javascript' || lang === 'rust' || lang === 'c') && ch === '/' && line[i + 1] === '/') {
      push('comment', line.slice(i));
      break;
    }

    // Triple-quoted strings / docstrings
    if ((ch === '"' && line.slice(i, i + 3) === '"""') || (ch === "'" && line.slice(i, i + 3) === "'''")) {
      const q = line.slice(i, i + 3);
      const end = line.indexOf(q, i + 3);
      if (end !== -1) {
        push('string', line.slice(i, end + 3));
        i = end + 3;
      } else {
        push('string', line.slice(i));
        break;
      }
      continue;
    }

    // Strings
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < n) {
        if (line[j] === '\\') {
          j += 2;
          continue;
        }
        if (line[j] === ch) {
          j++;
          break;
        }
        j++;
      }
      push('string', line.slice(i, j));
      i = j;
      continue;
    }

    // Decorators / macros
    if (ch === '@' && /[a-zA-Z_]/.test(line[i + 1] ?? '')) {
      let j = i + 1;
      while (j < n && /[a-zA-Z0-9_.]/.test(line[j])) j++;
      push('decorator', line.slice(i, j));
      i = j;
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch) && (i === 0 || !/[a-zA-Z_]/.test(line[i - 1]))) {
      let j = i;
      while (j < n && /[0-9a-fA-FxXoObB._]/.test(line[j])) j++;
      push('number', line.slice(i, j));
      i = j;
      continue;
    }

    // Identifiers / keywords / types / function calls
    if (/[a-zA-Z_]/.test(ch)) {
      let j = i;
      while (j < n && /[a-zA-Z0-9_]/.test(line[j])) j++;
      const word = line.slice(i, j);
      if (kw.has(word)) {
        push('keyword', word);
      } else if (TYPES_SET.has(word)) {
        push('type', word);
      } else if (line[j] === '(') {
        push('func', word);
      } else {
        push('plain', word);
      }
      i = j;
      continue;
    }

    // Operators
    if (/[=+\-*/<>!&|^~?:]/.test(ch)) {
      push('op', ch);
      i++;
      continue;
    }

    push('plain', ch);
    i++;
  }

  return tokens;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function highlightCodeToHtml(
  code: string,
  lang: string,
  showLineNumbers = true,
): string {
  const lines = code.replace(/^\n/, '').replace(/\n$/, '').split('\n');
  const rows = lines.map((line, idx) => {
    const tokens = tokenizeCodeLine(line, lang);
    const body = tokens
      .map((t) =>
        t.kind === 'plain'
          ? escapeHtml(t.text)
          : `<span class="tok-${t.kind}">${escapeHtml(t.text)}</span>`,
      )
      .join('');
    const num = showLineNumbers
      ? `<span class="ftex-code-ln">${idx + 1}</span>`
      : '';
    return `<div class="ftex-code-line">${num}<span class="ftex-code-text">${body || ' '}</span></div>`;
  });
  return `<div class="ftex-code-block" data-lang="${escapeHtml(lang)}">${rows.join('')}</div>`;
}

function escapeLatexFancyvrb(s: string): string {
  // With commandchars=\\\{\}, escape \, {, } using \textbackslash, \{, \}
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') out += '\\FTEXBS{}';
    else if (c === '{') out += '\\FTEXLB{}';
    else if (c === '}') out += '\\FTEXRB{}';
    else out += c;
  }
  return out;
}

const TEX_TOKEN_MACRO: Record<TokenKind, string | null> = {
  plain: null,
  keyword: 'FTEXKW',
  type: 'FTEXTY',
  string: 'FTEXST',
  comment: 'FTEXCM',
  number: 'FTEXNM',
  func: 'FTEXFN',
  op: 'FTEXOP',
  decorator: 'FTEXDC',
};

/**
 * Converts a source code block into colorized fancyvrb Verbatim TeX macros
 * so \begin{minted}{lang} compiles into publication-grade syntax-highlighted PDFs
 * inside WebAssembly pdfLaTeX with ZERO Python or -shell-escape required!
 */
export function highlightCodeToLatexVerbatim(
  code: string,
  lang: string,
  optionsRaw = '',
): string {
  const hasLineNos = /\blinenos\b/.test(optionsRaw);
  const frameMatch = optionsRaw.match(/\bframe\s*=\s*([a-zA-Z]+)/);
  const frameOpt = frameMatch ? frameMatch[1] : 'lines';

  const verbOpts = ['commandchars=\\\\\\{\\}', 'fontsize=\\small', `frame=${frameOpt}`, 'framesep=6pt'];
  if (hasLineNos) {
    verbOpts.push('numbers=left', 'numbersep=8pt');
  }

  const lines = code.replace(/^\r?\n/, '').replace(/\r?\n$/, '').split(/\r?\n/);
  const renderedLines = lines.map((line) => {
    const tokens = tokenizeCodeLine(line, lang);
    return tokens
      .map((t) => {
        const escaped = escapeLatexFancyvrb(t.text);
        const macro = TEX_TOKEN_MACRO[t.kind];
        return macro ? `\\${macro}{${escaped}}` : escaped;
      })
      .join('');
  });

  return `\\begin{Verbatim}[${verbOpts.join(',')}]\n${renderedLines.join('\n')}\n\\end{Verbatim}`;
}
