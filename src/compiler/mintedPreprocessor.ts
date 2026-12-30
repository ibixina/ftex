import { highlightCodeToLatexVerbatim, tokenizeCodeLine } from './codeHighlighter';

/**
 * Browser-native `minted.sty` shim requiring ZERO Python and ZERO `-shell-escape`.
 * Works seamlessly inside WebAssembly TeX Live (`pdflatex` / `xelatex`).
 */
export const FTEX_MINTED_STY = String.raw`\NeedsTeXFormat{LaTeX2e}
\ProvidesPackage{minted}[2026/01/01 v1.0 FTeX Zero-Shell-Escape Minted Shim]
\RequirePackage{fancyvrb}
\RequirePackage{xcolor}

% Syntax highlight color palette (publication-ready light theme)
\definecolor{ftexkw}{HTML}{4F46E5}
\definecolor{ftexty}{HTML}{0F766E}
\definecolor{ftexst}{HTML}{B45309}
\definecolor{ftexcm}{HTML}{64748B}
\definecolor{ftexnm}{HTML}{C2410C}
\definecolor{ftexfn}{HTML}{1D4ED8}
\definecolor{ftexop}{HTML}{334155}
\definecolor{ftexdc}{HTML}{7C3AED}

\newcommand{\FTEXKW}[1]{\textcolor{ftexkw}{\textbf{#1}}}
\newcommand{\FTEXTY}[1]{\textcolor{ftexty}{#1}}
\newcommand{\FTEXST}[1]{\textcolor{ftexst}{#1}}
\newcommand{\FTEXCM}[1]{\textcolor{ftexcm}{\textit{#1}}}
\newcommand{\FTEXNM}[1]{\textcolor{ftexnm}{#1}}
\newcommand{\FTEXFN}[1]{\textcolor{ftexfn}{#1}}
\newcommand{\FTEXOP}[1]{\textcolor{ftexop}{#1}}
\newcommand{\FTEXDC}[1]{\textcolor{ftexdc}{#1}}
\newcommand{\FTEXBS}{\textbackslash}
\newcommand{\FTEXLB}{\{}
\newcommand{\FTEXRB}{\}}

\newcommand{\usemintedstyle}[2][]{}
\newcommand{\setminted}[2][]{}
\newcommand{\setmintedinline}[2][]{}
\newcommand{\newminted}[3][]{}
\newcommand{\newmintinline}[3][]{}
\newcommand{\mintinline}[3][]{\texttt{#3}}

% Lightweight listing float environment matching minted's \begin{listing}
\newcounter{listing}
\renewcommand{\thelisting}{\arabic{listing}}
\newcommand{\listingname}{Listing}
\newcommand{\fnum@listing}{\listingname\nobreakspace\thelisting}
\newcommand{\ext@listing}{lol}
\newcommand{\fps@listing}{htbp}
\newcommand{\ftype@listing}{4}
\providecommand{\theHlisting}{\arabic{listing}}
\newenvironment{listing}[1][htbp]{%
  \@float{listing}[#1]%
}{\end@float}
\endinput
`;

function escapeInlineTex(s: string): string {
  return s
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/#/g, '\\#')
    .replace(/\$/g, '\\$')
    .replace(/%/g, '\\%')
    .replace(/&/g, '\\&')
    .replace(/_/g, '\\_')
    .replace(/\^/g, '\\textasciicircum{}')
    .replace(/~/g, '\\textasciitilde{}');
}

function renderMintInline(lang: string, code: string): string {
  const tokens = tokenizeCodeLine(code, lang);
  const macroMap: Record<string, string | null> = {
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
  const inner = tokens
    .map((t) => {
      const esc = escapeInlineTex(t.text);
      const m = macroMap[t.kind];
      return m ? `\\${m}{${esc}}` : esc;
    })
    .join('');
  return `\\texttt{${inner}}`;
}

export function usesMinted(filesMap: Record<string, string>): boolean {
  for (const content of Object.values(filesMap)) {
    if (/\\usepackage(?:\[[^\]]*\])?\{minted\}|\\begin\{minted\}|\\mintinline/.test(content)) {
      return true;
    }
  }
  return false;
}

/**
 * Rewrites `\begin{minted}[opts]{lang}...\end{minted}` and `\mintinline{lang}|...|`
 * into syntax-highlighted `fancyvrb` TeX blocks so pdfLaTeX WASM compiles them cleanly
 * with full syntax coloring and zero `-shell-escape`.
 */
export function preprocessMintedSource(tex: string): string {
  // 1. Replace \begin{minted}[opts]{lang} ... \end{minted}
  let out = tex.replace(
    /\\begin\{minted\}(?:\[([^\]]*)\])?\{([^}]+)\}([\s\S]*?)\\end\{minted\}/g,
    (_full, opts: string | undefined, lang: string, body: string) =>
      highlightCodeToLatexVerbatim(body, lang, opts ?? ''),
  );

  // 2. Replace \mintinline[opts]{lang}|code| or {code}
  out = out.replace(
    /\\mintinline(?:\[[^\]]*\])?\{([^}]+)\}(.)([\s\S]*?)\2/g,
    (_full, lang: string, _delim: string, code: string) =>
      renderMintInline(lang, code),
  );

  return out;
}
