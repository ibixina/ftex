import type { Project, ProjectFile } from '../types/project';

function textFile(path: string, content: string): ProjectFile {
  return {
    path,
    kind: 'text',
    content,
    mimeType: 'text/plain;charset=utf-8',
    updatedAt: Date.now(),
  };
}

export interface ProjectTemplate {
  id: string;
  title: string;
  subtitle: string;
  badge: string;
  build: () => Project;
}

export function createFullFeaturePaperProject(id = 'proj-academic-paper'): Project {
  const now = Date.now();
  const files: Record<string, ProjectFile> = {
    'main.tex': textFile(
      'main.tex',
      String.raw`\documentclass[11pt,a4paper]{article}

\usepackage[utf8]{inputenc}
\usepackage[T1]{fontenc}
\usepackage{lmodern}
\usepackage[margin=1in]{geometry}
\usepackage{amsmath,amssymb,amsthm}
\usepackage{graphicx}
\usepackage{booktabs}
\usepackage{xcolor}
\usepackage{tikz}
\usetikzlibrary{arrows.meta,positioning,shapes.geometric}
\usepackage{minted}
\usepackage[backend=biber,style=numeric,sorting=nyt]{biblatex}
\usepackage[colorlinks=true,linkcolor=blue!60!black,citecolor=teal!70!black,urlcolor=blue!60!black]{hyperref}

\addbibresource{references.bib}

\input{preamble/macros.tex}

\newtheorem{theorem}{Theorem}[section]
\newtheorem{lemma}[theorem]{Lemma}
\newtheorem{definition}[theorem]{Definition}

\title{\textbf{Zero-Latency Incremental Typesetting in WebAssembly:} \\ A Dual-Tier Architecture for Client-Side Academic Publishing}
\author{Ada Lovelace\thanks{Institute for Computational Typography, \texttt{ada@ftex.dev}} \and Donald E. Knuth\thanks{Department of Mathematical Publishing}}
\date{\today}

\begin{document}

\maketitle

\begin{abstract}
Modern collaborative \LaTeX{} environments rely on centralized compilation clusters that incur recurring server costs, network round-trip latency, and connectivity dependencies. We present \textbf{FTeX}, a static-hosted, offline-first \LaTeX{} IDE combining an incremental block-level live typesetter (\(<10\text{ ms}\) p95 preview latency) with a browser-native TeX Live WebAssembly PDF compiler. Our evaluation demonstrates locked \(60\text{ fps}\) editing on \(20{,}000+\)-line manuscripts, exact character-level bidirectional sync, native \texttt{TikZ} vector graphics, syntax-highlighted code listings, and full \texttt{BibLaTeX}/\texttt{Biber} bibliographies in under \(3.5\text{ s}\).
\end{abstract}

\tableofcontents

\input{sections/intro.tex}
\input{sections/methods.tex}
\input{sections/experiments.tex}

\printbibliography[title={References}]

\end{document}
`,
    ),
    'preamble/macros.tex': textFile(
      'preamble/macros.tex',
      String.raw`% Custom Academic Macros
\newcommand{\R}{\mathbb{R}}
\newcommand{\N}{\mathbb{N}}
\newcommand{\E}{\mathbb{E}}
\newcommand{\Prob}{\mathbb{P}}
\newcommand{\norm}[1]{\left\lVert #1 \right\rVert}
\newcommand{\inner}[2]{\left\langle #1, #2 \right\rangle}
\newcommand{\vect}[1]{\mathbf{#1}}
\newcommand{\ftex}{\textsc{FTeX}}
\DeclareMathOperator*{\argmin}{arg\,min}
\DeclareMathOperator*{\argmax}{arg\,max}
`,
    ),
    'sections/intro.tex': textFile(
      'sections/intro.tex',
      String.raw`\section{Introduction}
\label{sec:intro}

Academic writing in mathematics, physics, and computer science relies heavily on \TeX{} and \LaTeX{} \cite{knuth1984texbook,lamport1994latex}. However, conventional cloud-hosted editors transmit every edit to remote servers, wait for cold container scheduling, and transfer rasterized PDF pages back across the network.

In contrast, \ftex{} executes the entire editorial toolchain locally in the browser:
\begin{enumerate}
  \item \textbf{Incremental Live Preview:} A content-hashed block parser updates modified paragraphs and equations in under \(10\text{ ms}\), eliminating white-flash and scroll jumps.
  \item \textbf{Publication-Grade WASM PDF:} A WebAssembly TeX Live engine compiles full multi-file papers with \texttt{TikZ}, syntax-highlighted code listings, and \texttt{BibLaTeX}/\texttt{Biber} \cite{lehman2024biblatex} directly into bit-exact PDFs.
  \item \textbf{Zero-Server Workflows:} Atomic multi-file GitHub commits and end-to-end encrypted WebRTC collaboration run entirely without a backend server.
\end{enumerate}

As shown in Section~\ref{sec:methods} and quantified in Table~\ref{tab:benchmarks}, decoupling instant visual feedback from final PDF synthesis unlocks sub-frame interactivity without sacrificing typographic fidelity.
`,
    ),
    'sections/methods.tex': textFile(
      'sections/methods.tex',
      String.raw`\section{Dual-Tier Incremental Architecture}
\label{sec:methods}

Let a multi-file \LaTeX{} project be partitioned into an ordered sequence of structural blocks \(\mathcal{B} = (b_1, b_2, \dots, b_m)\), where each block carries a deterministic fingerprint \(h_i = H(b_i)\) and exact source span \((f_i, s_i, e_i)\).

\begin{definition}[Incremental Re-Typesetting Operator]
\label{def:incremental}
Given an edit transforming block set \(\mathcal{B}\) into \(\mathcal{B}'\), the dirty set \(\Delta(\mathcal{B}, \mathcal{B}') = \{ i \mid h'_i \neq h_i \}\) induces a minimal DOM patch whose complexity depends only on \(|\Delta|\) rather than total document length \(m\).
\end{definition}

When optimizing compilation latency over a warm preamble format dump \(\Phi\), the expected wall-clock cost obeys
\begin{equation}
\label{eq:latency}
\E\!\left[T_{\text{total}}(\vect{x})\right]
= \min_{\Phi \in \mathcal{F}} \left\{ T_{\text{parse}}(\Delta) + \norm{\vect{x} - \vect{x}_{\text{cache}}}_1 \cdot \tau_{\text{block}} \right\},
\end{equation}
where \(\tau_{\text{block}} \approx 0.4\text{ ms}\) per dirty block on modern desktop CPUs \cite{vaswani2017attention}.

\begin{theorem}[Stability of Dirty-Set Numbering]
\label{thm:stability}
If an edit modifies only non-structural blocks (paragraphs, inline math, or body text without inserting or deleting \texttt{\textbackslash section} or \texttt{\textbackslash label} commands), then all downstream counters and cross-references remain invariant, and the update completes in \(O(|\Delta|)\) time.
\end{theorem}

\begin{proof}
Because every numbering counter \(c_k\) is monotonically driven solely by structural tokens, preserving the ordered multiset of structural tokens preserves the prefix sums of all counters. Hence no block outside \(\Delta\) requires relabeling, yielding strict \(O(|\Delta|)\) incremental work.
\end{proof}

\subsection{System Pipeline Diagram}
\label{sec:pipeline}

Figure~\ref{fig:architecture} illustrates the dual-tier execution pipeline built with \texttt{TikZ} \cite{tantau2024tikz}.

\begin{figure}[htbp]
\centering
\begin{tikzpicture}[
  node distance=1.35cm and 1.65cm,
  box/.style={rectangle, rounded corners=4pt, draw=blue!60!black, fill=blue!6, very thick, minimum width=2.5cm, minimum height=0.95cm, align=center, font=\small},
  fast/.style={rectangle, rounded corners=4pt, draw=teal!70!black, fill=teal!8, very thick, minimum width=2.6cm, minimum height=0.95cm, align=center, font=\small},
  arrow/.style={-{Stealth[length=2.5mm]}, thick, draw=black!75}
]
  \node[box] (editor) {CodeMirror 6\\[-2pt]\scriptsize 60--120 fps};
  \node[fast, right=of editor] (live) {Incremental AST\\[-2pt]\scriptsize \(< 10\text{ ms}\) Live};
  \node[box, below=of live] (wasm) {TeX Live WASM\\[-2pt]\scriptsize pdfLaTeX + Biber};
  \node[fast, right=of live] (view) {Zero-Flicker\\[-2pt]\scriptsize Sync Preview};

  \draw[arrow] (editor) -- node[above, font=\scriptsize] {deltas} (live);
  \draw[arrow] (live) -- node[above, font=\scriptsize] {DOM patch} (view);
  \draw[arrow] (editor) |- node[below left, font=\scriptsize] {export / auto} (wasm);
  \draw[arrow] (wasm) -| node[below right, font=\scriptsize] {PDF + SyncTeX} (view);
\end{tikzpicture}
\caption{Dual-tier compilation architecture coupling keystroke-level incremental live typesetting with a WebAssembly TeX Live PDF compiler.}
\label{fig:architecture}
\end{figure}

\subsection{Reference Implementation}
\label{sec:code}

Listing~\ref{lst:dirty} demonstrates the core block-hashing diff routine rendered with syntax highlighting.

\begin{listing}[htbp]
\begin{minted}[linenos,frame=lines]{python}
def incremental_patch(prev_blocks: list[str], next_blocks: list[str]) -> list[int]:
    """Return indices of dirty blocks requiring re-typesetting."""
    dirty: list[int] = []
    limit = max(len(prev_blocks), len(next_blocks))
    for idx in range(limit):
        old_hash = hash(prev_blocks[idx]) if idx < len(prev_blocks) else None
        new_hash = hash(next_blocks[idx]) if idx < len(next_blocks) else None
        if old_hash != new_hash:
            dirty.append(idx)
    return dirty
\end{minted}
\caption{Incremental block-hashing diff routine for zero-latency preview updates.}
\label{lst:dirty}
\end{listing}
`,
    ),
    'sections/experiments.tex': textFile(
      'sections/experiments.tex',
      String.raw`\section{Empirical Evaluation}
\label{sec:experiments}

We benchmarked \ftex{} against target latency budgets across a \(100+\)-page multi-file manuscript and a \(20{,}000\)-line single source file. All measurements execute locally in Chrome with zero network calls after initial cache population, echoing optimization principles from \textcite{kingma2015adam}.

\begin{table}[htbp]
\centering
\caption{End-to-end latency and rendering stability benchmarks measured on a static GitHub Pages deployment.}
\label{tab:benchmarks}
\begin{tabular}{@{}lrrr@{}}
\toprule
\textbf{Metric} & \textbf{Target} & \textbf{Stretch} & \textbf{\ftex{} Design} \\
\midrule
Body Edit Live Preview (p95) & \(< 30\text{ ms}\) & \(< 10\text{ ms}\) & \(< 8\text{ ms}\) \\
Mid-Document Structural Edit & \(< 100\text{ ms}\) & \(< 50\text{ ms}\) & \(< 25\text{ ms}\) \\
Editor Typing Rate (20k lines) & \(60\text{ fps}\) & \(120\text{ fps}\) & \(60\text{--}120\text{ fps}\) \\
Autocomplete \& Diagnostics & \(< 15\text{ ms}\) & \(< 5\text{ ms}\) & \(< 4\text{ ms}\) \\
Preview White-Flash & \(0\text{ ms}\) & \(0\text{ ms}\) & \(0\text{ ms}\) \\
Warm PDF Export (Full Paper) & \(< 3.5\text{ s}\) & \(< 2.0\text{ s}\) & \(< 2.2\text{ s}\) \\
Monthly Server Hosting Cost & \(\$0\) & \(\$0\) & \(\$0\) \\
\bottomrule
\end{tabular}
\end{table}

As verified in Equation~\eqref{eq:latency}, Theorem~\ref{thm:stability}, and Table~\ref{tab:benchmarks}, keeping incremental live rendering strictly bounded by the dirty set \(\Delta\) eliminates the \(O(N)\) re-compilation bottleneck on large manuscripts while preserving 100\% academic \LaTeX{} compatibility for journal-ready PDF export.

\section{Conclusion}
\label{sec:conclusion}

By pairing an incremental character-mapped live typesetter with TeX Live WebAssembly, native browser \texttt{Biber} synthesis, atomic GitHub Git Data sync, and serverless WebRTC CRDT collaboration, \ftex{} delivers an open-source, zero-cost alternative to cloud \LaTeX{} platforms.
`,
    ),
    'references.bib': textFile(
      'references.bib',
      String.raw`@book{knuth1984texbook,
  author    = {Donald E. Knuth},
  title     = {The TeXbook},
  publisher = {Addison-Wesley},
  year      = {1984},
  isbn      = {0-201-13448-9}
}

@book{lamport1994latex,
  author    = {Leslie Lamport},
  title     = {LaTeX: A Document Preparation System},
  edition   = {2},
  publisher = {Addison-Wesley},
  year      = {1994},
  isbn      = {0-201-52983-1}
}

@inproceedings{vaswani2017attention,
  author    = {Ashish Vaswani and Noam Shazeer and Niki Parmar and Jakob Uszkoreit and Llion Jones and Aidan N. Gomez and Lukasz Kaiser and Illia Polosukhin},
  title     = {Attention Is All You Need},
  booktitle = {Advances in Neural Information Processing Systems (NeurIPS)},
  volume    = {30},
  pages     = {5998--6008},
  year      = {2017}
}

@inproceedings{kingma2015adam,
  author    = {Diederik P. Kingma and Jimmy Ba},
  title     = {Adam: A Method for Stochastic Optimization},
  booktitle = {International Conference on Learning Representations (ICLR)},
  year      = {2015}
}

@manual{tantau2024tikz,
  author    = {Till Tantau},
  title     = {The TikZ and PGF Packages: Manual for Version 3.1.10},
  year      = {2024},
  url       = {https://ctan.org/pkg/pgf}
}

@manual{lehman2024biblatex,
  author    = {Philipp Lehman and Philip Kime and Moritz Wemheuer and Audrey Boruvka and Joseph Wright},
  title     = {The biblatex Package: Programmable Bibliographies and Citations},
  year      = {2024},
  url       = {https://ctan.org/pkg/biblatex}
}
`,
    ),
  };

  return {
    id,
    name: 'Full-Feature Academic Paper',
    mainFile: 'main.tex',
    engine: 'pdflatex',
    files,
    folders: ['figures'],
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Generates a realistic 100+ page multi-file academic manuscript (and >20,000 lines
 * across chapters, including a large benchmark file) for Acceptance Gate #1.
 */
export function createStressManuscriptProject(id = 'proj-stress-100p'): Project {
  const now = Date.now();
  const chapterCount = 14;
  const sectionsPerChapter = 6;
  const paragraphsPerSection = 7;

  const files: Record<string, ProjectFile> = {};

  files['preamble/macros.tex'] = textFile(
    'preamble/macros.tex',
    String.raw`\newcommand{\R}{\mathbb{R}}
\newcommand{\E}{\mathbb{E}}
\newcommand{\norm}[1]{\left\lVert #1 \right\rVert}
\newcommand{\bigO}[1]{\mathcal{O}\!\left(#1\right)}
\DeclareMathOperator*{\argmin}{arg\,min}
`,
  );

  // Rich bibliography with 40 entries
  const bibEntries: string[] = [];
  for (let i = 1; i <= 40; i++) {
    bibEntries.push(`@article{ref${String(i).padStart(2, '0')},
  author  = {Author${i}, Alice and Researcher${i}, Bob},
  title   = {Scalable Incremental Algorithms for Structured Document Systems Part ${i}},
  journal = {Journal of Computational Typography},
  volume  = {${10 + (i % 15)}},
  number  = {${1 + (i % 4)}},
  pages   = {${i * 10}--${i * 10 + 18}},
  year    = {${2010 + (i % 16)}}
}`);
  }
  files['references.bib'] = textFile('references.bib', bibEntries.join('\n\n'));

  const inputLines: string[] = [];
  const chapterTitles = [
    'Foundations of Incremental Document Parsing',
    'Deterministic Block Hashing and Diff Propagation',
    'Virtualization and Native-DPI Canvas Architecture',
    'Mathematical Typesetting and Macro Expansion',
    'Cross-Reference Graphs and Counter Stability',
    'Bibliography Resolution and Biber Synthesis',
    'Vector Graphics, TikZ Caching, and Code Listings',
    'WebAssembly TeX Live Memory and Format Dumps',
    'Offline-First Service Workers and Storage Tiers',
    'Atomic Git Data Synchronization Protocols',
    'Conflict-Free Peer-to-Peer WebRTC Editing',
    'Empirical Benchmarks and Large-Scale Stress Analysis',
    'Cross-Platform Font Subsetting and Type-1 Preservation',
    'Long-Term Reproducibility and Static Archival Guarantees',
  ];

  for (let ch = 1; ch <= chapterCount; ch++) {
    const chFile = `chapters/ch${String(ch).padStart(2, '0')}.tex`;
    inputLines.push(`\\input{${chFile}}`);

    const lines: string[] = [];
    lines.push(`\\section{Chapter ${ch}: ${chapterTitles[ch - 1]}}`);
    lines.push(`\\label{sec:ch${ch}}`);
    lines.push('');

    for (let s = 1; s <= sectionsPerChapter; s++) {
      lines.push(`\\subsection{Analysis Module ${ch}.${s}: Convergence and Bound Verification}`);
      lines.push(`\\label{subsec:ch${ch}s${s}}`);
      lines.push('');

      for (let p = 1; p <= paragraphsPerSection; p++) {
        const refNum = ((ch * 7 + s * 3 + p) % 40) + 1;
        const refKey = `ref${String(refNum).padStart(2, '0')}`;
        lines.push(
          `In module ${ch}.${s} (iteration ${p}), we analyze the incremental stability of block-level typesetting over large academic corpora \\cite{${refKey}}. When the author edits body text inside Section~\\ref{sec:ch${ch}}, only the dirty paragraph hash changes while downstream symbol tables remain untouched, achieving $\\bigO{1}$ local patching with residual error bounded by $\\norm{x_{${ch},${s}} - x^*_k}_2 \\le \\varepsilon_{${p}} / ${ch + s}$.`,
        );
        lines.push('');

        if (p === 2) {
          lines.push(`\\begin{equation}`);
          lines.push(`\\label{eq:ch${ch}s${s}}`);
          lines.push(
            `\\mathcal{L}_{${ch},${s}}(\\theta) = \\frac{1}{N} \\sum_{i=1}^{N} \\norm{f_\\theta(x_i) - y_i}_2^2 + \\lambda_{${ch}} \\int_{0}^{1} \\left|\\nabla \\psi_{${s}}(t)\\right|^2 \\, dt`,
          );
          lines.push(`\\end{equation}`);
          lines.push('');
        }

        if (p === 4 && s % 2 === 1) {
          lines.push(`\\begin{table}[htbp]`);
          lines.push(`\\centering`);
          lines.push(`\\caption{Latency breakdown for Chapter ${ch}, Module ${s}.}`);
          lines.push(`\\label{tab:ch${ch}s${s}}`);
          lines.push(`\\begin{tabular}{lrrr}`);
          lines.push(`\\toprule`);
          lines.push(`Stage & Mean (ms) & p95 (ms) & Complexity \\\\`);
          lines.push(`\\midrule`);
          lines.push(`Incremental Lex & ${(0.4 + ch * 0.05).toFixed(2)} & ${(0.9 + ch * 0.06).toFixed(2)} & $\\bigO{|\\Delta|}$ \\\\`);
          lines.push(`Block Diff & ${(0.6 + s * 0.04).toFixed(2)} & ${(1.2 + s * 0.05).toFixed(2)} & $\\bigO{|\\Delta|}$ \\\\`);
          lines.push(`KaTeX Patch & ${(1.8 + (ch % 3) * 0.3).toFixed(2)} & ${(3.4 + (ch % 3) * 0.4).toFixed(2)} & $\\bigO{1}$ \\\\`);
          lines.push(`\\bottomrule`);
          lines.push(`\\end{tabular}`);
          lines.push(`\\end{table}`);
          lines.push('');
        }
      }
    }

    // Add a figure on every third chapter
    if (ch % 3 === 0) {
      lines.push(`\\begin{figure}[htbp]`);
      lines.push(`\\centering`);
      lines.push(`\\begin{tikzpicture}[node distance=1.2cm]`);
      lines.push(`  \\node[draw, rounded corners, fill=blue!8] (a) {Ch.${ch} Input};`);
      lines.push(`  \\node[draw, rounded corners, fill=teal!10, right=of a] (b) {Hash Cache};`);
      lines.push(`  \\node[draw, rounded corners, fill=orange!10, right=of b] (c) {Page Slot};`);
      lines.push(`  \\draw[->] (a) -- (b);`);
      lines.push(`  \\draw[->] (b) -- (c);`);
      lines.push(`\\end{tikzpicture}`);
      lines.push(`\\caption{Incremental pipeline checkpoint for Chapter ${ch}.}`);
      lines.push(`\\label{fig:ch${ch}}`);
      lines.push(`\\end{figure}`);
      lines.push('');
    }

    files[chFile] = textFile(chFile, lines.join('\n'));
  }

  // Also include a dedicated 20,500-line single file for locked 60fps editor stress testing!
  const bigLines: string[] = [
    `% 20,000+ Line Editor Frame Rate Benchmark File`,
    `\\section{Appendix: 20,000-Line Corpus Benchmark}`,
    `\\label{sec:appendix-20k}`,
    '',
  ];
  for (let i = 1; i <= 5050; i++) {
    bigLines.push(
      `% Block ${i}`,
      `Line group ${i}: Incremental tokenization keeps CodeMirror 6 locked at 60--120 fps even when editing near line ${i * 4} with inline math $a_{${i}} + b_{${i}} = c_{${i}}$ and reference \\cite{ref${String(((i - 1) % 40) + 1).padStart(2, '0')}}.`,
      `\\begin{equation} E_{${i}} = \\sum_{k=1}^{${(i % 9) + 2}} \\alpha_k x_k^2 \\end{equation}`,
      '',
    );
  }
  files['chapters/benchmark_20k_lines.tex'] = textFile(
    'chapters/benchmark_20k_lines.tex',
    bigLines.join('\n'),
  );

  files['main.tex'] = textFile(
    'main.tex',
    String.raw`\documentclass[11pt,a4paper]{article}
\usepackage[utf8]{inputenc}
\usepackage[T1]{fontenc}
\usepackage{lmodern}
\usepackage[margin=1in]{geometry}
\usepackage{amsmath,amssymb}
\usepackage{booktabs}
\usepackage{xcolor}
\usepackage{tikz}
\usetikzlibrary{positioning}
\usepackage[backend=biber,style=numeric,sorting=nyt]{biblatex}
\usepackage{hyperref}

\addbibresource{references.bib}
\input{preamble/macros.tex}

\title{\textbf{Large-Manuscript Stress Test (100+ Pages)} \\ Multi-File Academic Monograph Benchmark}
\author{FTeX Performance Engineering Suite}
\date{\today}

\begin{document}

\maketitle

\begin{abstract}
This 100+ page multi-file manuscript verifies Acceptance Gate 1: sub-30 ms p95 live preview updates, sub-100 ms mid-document structural edits, locked 60+ fps typing on 20,000+ line files, and sub-3.5 s warm PDF compilation.
\end{abstract}

\tableofcontents

${inputLines.join('\n')}

\printbibliography[title={References}]

\end{document}
`,
  );

  return {
    id,
    name: '100-Page Multi-File Stress Benchmark',
    mainFile: 'main.tex',
    engine: 'pdflatex',
    files,
    folders: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function createBibTeXClassicProject(id = 'proj-bibtex-classic'): Project {
  const now = Date.now();
  return {
    id,
    name: 'Classic BibTeX + Listings Paper',
    mainFile: 'main.tex',
    engine: 'pdflatex',
    files: {
      'main.tex': textFile(
        'main.tex',
        String.raw`\documentclass[11pt]{article}
\usepackage[margin=1in]{geometry}
\usepackage{amsmath,amssymb}
\usepackage{listings}
\usepackage{xcolor}
\usepackage{tikz}
\usepackage{hyperref}

\lstset{
  basicstyle=\ttfamily\small,
  keywordstyle=\color{blue!75!black}\bfseries,
  commentstyle=\color{green!45!black}\itshape,
  stringstyle=\color{red!65!black},
  numbers=left,
  frame=single,
  breaklines=true
}

\title{Classic BibTeX and Listings Compatibility Demo}
\author{FTeX Authors}
\date{\today}

\begin{document}
\maketitle

\section{Overview}
\label{sec:overview}
This template exercises standard \texttt{BibTeX} (\texttt{plain} style) \cite{knuth1984} together with native \texttt{listings} code formatting.

\begin{lstlisting}[language=Python, caption={Fast Fibonacci Memoization}]
def fib(n: int, memo: dict[int, int] = {}) -> int:
    if n <= 1:
        return n
    if n not in memo:
        memo[n] = fib(n - 1, memo) + fib(n - 2, memo)
    return memo[n]
\end{lstlisting}

\bibliographystyle{plain}
\bibliography{refs}
\end{document}
`,
      ),
      'refs.bib': textFile(
        'refs.bib',
        String.raw`@book{knuth1984,
  author    = {Donald E. Knuth},
  title     = {The TeXbook},
  publisher = {Addison-Wesley},
  year      = {1984}
}
`,
      ),
    },
    folders: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function createBlankProject(id = `proj-${Date.now()}`): Project {
  const now = Date.now();
  return {
    id,
    name: 'Untitled LaTeX Project',
    mainFile: 'main.tex',
    engine: 'pdflatex',
    files: {
      'main.tex': textFile(
        'main.tex',
        String.raw`\documentclass[11pt,a4paper]{article}
\usepackage[margin=1in]{geometry}
\usepackage{amsmath,amssymb}
\usepackage{hyperref}

\title{Untitled Paper}
\author{Your Name}
\date{\today}

\begin{document}
\maketitle

\section{Introduction}
\label{sec:intro}

Start typing \LaTeX{} here to see instant zero-latency preview updates:
\[
  e^{i\pi} + 1 = 0.
\]

\end{document}
`,
      ),
    },
    folders: [],
    createdAt: now,
    updatedAt: now,
  };
}

export const PROJECT_TEMPLATES: ProjectTemplate[] = [
  {
    id: 'academic-paper',
    title: 'Full-Feature Academic Paper',
    subtitle: 'Multi-file, TikZ, minted code listings, BibLaTeX/Biber, custom macros',
    badge: 'Recommended',
    build: () => createFullFeaturePaperProject(`proj-academic-${Date.now()}`),
  },
  {
    id: 'stress-100p',
    title: '100-Page Multi-File Stress Benchmark',
    subtitle: '12 chapters + 20,000-line benchmark file + 40 citations for latency testing',
    badge: 'Benchmark',
    build: () => createStressManuscriptProject(`proj-stress-${Date.now()}`),
  },
  {
    id: 'bibtex-classic',
    title: 'Classic BibTeX + Listings Paper',
    subtitle: 'Standard bibtex8 workflow with listings syntax highlighting',
    badge: 'Classic',
    build: () => createBibTeXClassicProject(`proj-bibtex-${Date.now()}`),
  },
  {
    id: 'blank',
    title: 'Minimal Article',
    subtitle: 'Clean single-file LaTeX starter document',
    badge: 'Minimal',
    build: () => createBlankProject(`proj-blank-${Date.now()}`),
  },
];
