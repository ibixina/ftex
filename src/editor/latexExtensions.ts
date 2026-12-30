import {
  autocompletion,
  snippetCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  hoverTooltip,
  type DecorationSet,
  type Tooltip,
  type ViewUpdate,
} from '@codemirror/view';
import { StateEffect, StateField, type Extension } from '@codemirror/state';
import katex from 'katex';
import type { ProjectSymbolIndex } from '../latex/projectIndex';
import { formatBibReference } from '../latex/bibParser';
import {
  COMMON_PACKAGES,
  LATEX_COMMANDS,
  LATEX_ENVIRONMENTS,
} from './latexCatalog';

export interface IntelligenceCallbacks {
  getIndex: () => ProjectSymbolIndex;
  onAutocompleteTiming?: (ms: number) => void;
}

/**
 * Build KaTeX macro map from user's \newcommand / \DeclareMathOperator definitions.
 */
export function buildKatexMacros(index: ProjectSymbolIndex): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, def] of index.macros) {
    if (def.args <= 9 && !def.optionalDefault) {
      out[name] = def.body;
    }
  }
  return out;
}

function renderKatexSafe(tex: string, displayMode: boolean, macros: Record<string, string>): string {
  try {
    return katex.renderToString(tex, {
      displayMode,
      throwOnError: false,
      strict: false,
      trust: false,
      macros: { ...macros },
    });
  } catch {
    return `<code>${tex.replace(/</g, '&lt;')}</code>`;
  }
}

/**
 * Context-aware sub-5ms LaTeX Autocompletion with live formatted hover/info cards
 * for citations, labels (including KaTeX math preview!), macros, environments, files & packages.
 */
export function createLatexAutocomplete(cb: IntelligenceCallbacks): Extension {
  const source = (context: CompletionContext): CompletionResult | null => {
    const t0 = performance.now();
    const index = cb.getIndex();
    const line = context.state.doc.lineAt(context.pos);
    const before = line.text.slice(0, context.pos - line.from);

    // 1. Inside \cite{...} / \parencite{...} / \textcite{...}
    const citeMatch = before.match(
      /\\(?:cite|parencite|textcite|autocite|footcite|fullcite|citep|citet)\*?(?:\[[^\]]*\])*\{([^}]*)$/,
    );
    if (citeMatch) {
      const lastComma = citeMatch[1].lastIndexOf(',');
      const typed = (lastComma >= 0 ? citeMatch[1].slice(lastComma + 1) : citeMatch[1]).trimStart();
      const from = context.pos - typed.length;
      const options: Completion[] = [];
      for (const entry of index.bibEntries.values()) {
        options.push({
          label: entry.key,
          type: 'constant',
          detail: entry.fields.year || entry.type,
          boost: 10,
          info: () => {
            const el = document.createElement('div');
            el.className = 'cm-latex-info';
            el.innerHTML = `<div class="cm-info-badge">@${entry.type} · ${entry.file}:${entry.line}</div><div class="cm-info-body">${formatBibReference(entry)}</div>`;
            return el;
          },
        });
      }
      cb.onAutocompleteTiming?.(performance.now() - t0);
      return { from, options, validFor: /^[^},]*$/ };
    }

    // 2. Inside \ref{...} / \eqref{...} / \autoref{...} / \cref{...}
    const refMatch = before.match(/\\(?:ref|eqref|autoref|cref|Cref|pageref|nameref)\{([^}]*)$/);
    if (refMatch) {
      const typed = refMatch[1];
      const from = context.pos - typed.length;
      const macros = buildKatexMacros(index);
      const options: Completion[] = [];
      for (const lbl of index.labels.values()) {
        options.push({
          label: lbl.key,
          type: 'variable',
          detail: `${lbl.kind} ${lbl.number || ''}`.trim(),
          boost: 10,
          info: () => {
            const el = document.createElement('div');
            el.className = 'cm-latex-info';
            const badge = `<div class="cm-info-badge">${lbl.kind} ${lbl.number} · ${lbl.file}:${lbl.line}</div>`;
            if (lbl.kind === 'equation' && lbl.context) {
              el.innerHTML = `${badge}<div class="cm-info-math">${renderKatexSafe(lbl.context, false, macros)}</div>`;
            } else {
              const safe = lbl.context.replace(/</g, '&lt;');
              el.innerHTML = `${badge}<div class="cm-info-body">${safe || lbl.key}</div>`;
            }
            return el;
          },
        });
      }
      cb.onAutocompleteTiming?.(performance.now() - t0);
      return { from, options, validFor: /^[^}]*$/ };
    }

    // 3. Inside \begin{...} or \end{...}
    const envMatch = before.match(/\\(begin|end)\{([^}]*)$/);
    if (envMatch) {
      const isBegin = envMatch[1] === 'begin';
      const typed = envMatch[2];
      const from = context.pos - typed.length;
      const options: Completion[] = LATEX_ENVIRONMENTS.map((e) =>
        isBegin
          ? snippetCompletion(`${e.name}}\n  \${1}\n\\end{${e.name}`, {
              label: e.name,
              type: 'keyword',
              detail: e.detail,
            })
          : {
              label: e.name,
              type: 'keyword',
              detail: e.detail,
            },
      );
      cb.onAutocompleteTiming?.(performance.now() - t0);
      return { from, options, validFor: /^[a-zA-Z0-9*]*$/ };
    }

    // 4. Inside \input{...} / \include{...} / \addbibresource{...} / \includegraphics{...}
    const fileMatch = before.match(/\\(input|include|addbibresource|bibliography|includegraphics)(?:\[[^\]]*\])?\{([^}]*)$/);
    if (fileMatch) {
      const cmd = fileMatch[1];
      const typed = fileMatch[2];
      const from = context.pos - typed.length;
      const candidates = index.allFilePaths.filter((p) => {
        if (cmd === 'addbibresource' || cmd === 'bibliography') return p.endsWith('.bib');
        if (cmd === 'includegraphics') return /\.(png|jpe?g|pdf|svg|webp|eps)$/i.test(p);
        return p.endsWith('.tex');
      });
      const options: Completion[] = candidates.map((p) => ({
        label: cmd === 'bibliography' ? p.replace(/\.bib$/, '') : p,
        type: 'text',
        detail: 'project file',
      }));
      cb.onAutocompleteTiming?.(performance.now() - t0);
      return { from, options, validFor: /^[^}]*$/ };
    }

    // 5. Inside \usepackage{...}
    const pkgMatch = before.match(/\\usepackage(?:\[[^\]]*\])?\{([^}]*)$/);
    if (pkgMatch) {
      const lastComma = pkgMatch[1].lastIndexOf(',');
      const typed = (lastComma >= 0 ? pkgMatch[1].slice(lastComma + 1) : pkgMatch[1]).trimStart();
      const from = context.pos - typed.length;
      const options: Completion[] = COMMON_PACKAGES.map((p) => ({
        label: p.name,
        type: 'namespace',
        detail: p.detail,
      }));
      cb.onAutocompleteTiming?.(performance.now() - t0);
      return { from, options, validFor: /^[a-zA-Z0-9_-]*$/ };
    }

    // 6. Backslash command or user macro completion
    const cmdMatch = before.match(/\\[a-zA-Z@*]*$/);
    if (cmdMatch && (cmdMatch[0].length >= 2 || context.explicit)) {
      const from = context.pos - cmdMatch[0].length;
      const options: Completion[] = [];

      // Local user macros boosted to top
      const macros = buildKatexMacros(index);
      for (const m of index.macros.values()) {
        const snippetArgs =
          m.args > 0
            ? Array.from({ length: m.args }, (_, i) => `{\${${i + 1}:arg${i + 1}}}`).join('')
            : '';
        options.push(
          snippetCompletion(`${m.name}${snippetArgs}`, {
            label: m.name,
            type: 'function',
            detail: `macro (${m.file}:${m.line})`,
            boost: 25,
            info: () => {
              const el = document.createElement('div');
              el.className = 'cm-latex-info';
              const safeBody = m.body.replace(/</g, '&lt;');
              el.innerHTML = `<div class="cm-info-badge">Custom Macro · ${m.args} arg(s)</div><code>${safeBody}</code>${
                m.args === 0 ? `<div class="cm-info-math">${renderKatexSafe(m.body, false, macros)}</div>` : ''
              }`;
              return el;
            },
          }),
        );
      }

      for (const cmd of LATEX_COMMANDS) {
        options.push(
          snippetCompletion(cmd.insert, {
            label: cmd.label,
            type: cmd.kind === 'math' ? 'operator' : cmd.kind === 'structure' ? 'keyword' : 'function',
            detail: cmd.detail,
          }),
        );
      }

      cb.onAutocompleteTiming?.(performance.now() - t0);
      return { from, options, validFor: /^\\[a-zA-Z@*]*$/ };
    }

    return null;
  };

  return autocompletion({
    override: [source],
    activateOnTyping: true,
    maxRenderedOptions: 40,
    icons: true,
  });
}

/**
 * Live hover tooltips for \cite{...}, \ref{...}, user macros, and inline/display math!
 */
export function createLatexHover(cb: IntelligenceCallbacks): Extension {
  return hoverTooltip((view, pos): Tooltip | null => {
    const line = view.state.doc.lineAt(pos);
    const col = pos - line.from;
    const text = line.text;
    const index = cb.getIndex();
    const macros = buildKatexMacros(index);

    // 1. Hover over \cite{...}
    const citeRe = /\\(?:cite|parencite|textcite|autocite|footcite|fullcite|citep|citet)\*?(?:\[[^\]]*\])*\{([^}]+)\}/g;
    let m: RegExpExecArray | null;
    while ((m = citeRe.exec(text)) !== null) {
      if (col >= m.index && col <= m.index + m[0].length) {
        const keys = m[1].split(',').map((k) => k.trim()).filter(Boolean);
        const found = keys.map((k) => index.bibEntries.get(k)).filter(Boolean);
        if (found.length === 0) return null;
        return {
          pos: line.from + m.index,
          end: line.from + m.index + m[0].length,
          above: true,
          create() {
            const dom = document.createElement('div');
            dom.className = 'cm-latex-hover';
            dom.innerHTML = found
              .map(
                (entry) =>
                  `<div class="cm-hover-card"><div class="cm-info-badge">@${entry!.type} · ${entry!.key}</div><div class="cm-info-body">${formatBibReference(entry!)}</div></div>`,
              )
              .join('');
            return { dom };
          },
        };
      }
    }

    // 2. Hover over \ref / \eqref / \autoref
    const refRe = /\\(?:ref|eqref|autoref|cref|Cref|pageref|nameref)\{([^}]+)\}/g;
    while ((m = refRe.exec(text)) !== null) {
      if (col >= m.index && col <= m.index + m[0].length) {
        const lbl = index.labels.get(m[1].trim());
        if (!lbl) return null;
        return {
          pos: line.from + m.index,
          end: line.from + m.index + m[0].length,
          above: true,
          create() {
            const dom = document.createElement('div');
            dom.className = 'cm-latex-hover';
            const header = `<div class="cm-info-badge">${lbl.kind} ${lbl.number} · ${lbl.file}:${lbl.line}</div>`;
            if (lbl.kind === 'equation' && lbl.context) {
              dom.innerHTML = `<div class="cm-hover-card">${header}<div class="cm-info-math">${renderKatexSafe(lbl.context, true, macros)}</div></div>`;
            } else {
              dom.innerHTML = `<div class="cm-hover-card">${header}<div class="cm-info-body">${lbl.context.replace(/</g, '&lt;')}</div></div>`;
            }
            return { dom };
          },
        };
      }
    }

    // 3. Hover over inline math $...$ or \(...\)
    const mathRe = /\\\((.+?)\\\)|\$([^$]+)\$/g;
    while ((m = mathRe.exec(text)) !== null) {
      if (col >= m.index && col <= m.index + m[0].length) {
        const expr = (m[1] ?? m[2] ?? '').trim();
        if (!expr) return null;
        return {
          pos: line.from + m.index,
          end: line.from + m.index + m[0].length,
          above: true,
          create() {
            const dom = document.createElement('div');
            dom.className = 'cm-latex-hover cm-latex-math-hover';
            dom.innerHTML = renderKatexSafe(expr, false, macros);
            return { dom };
          },
        };
      }
    }

    // 4. Hover over user macro
    const cmdRe = /\\[a-zA-Z@]+/g;
    while ((m = cmdRe.exec(text)) !== null) {
      if (col >= m.index && col <= m.index + m[0].length) {
        const macro = index.macros.get(m[0]);
        if (!macro) return null;
        return {
          pos: line.from + m.index,
          end: line.from + m.index + m[0].length,
          above: true,
          create() {
            const dom = document.createElement('div');
            dom.className = 'cm-latex-hover';
            dom.innerHTML = `<div class="cm-hover-card"><div class="cm-info-badge">Macro ${macro.name} · ${macro.file}:${macro.line}</div><code>${macro.body.replace(/</g, '&lt;')}</code>${
              macro.args === 0 ? `<div class="cm-info-math">${renderKatexSafe(macro.body, false, macros)}</div>` : ''
            }</div>`;
            return { dom };
          },
        };
      }
    }

    return null;
  });
}

class InlineMathWidget extends WidgetType {
  constructor(
    readonly html: string,
    readonly raw: string,
  ) {
    super();
  }
  eq(other: InlineMathWidget) {
    return other.raw === this.raw;
  }
  toDOM() {
    const wrap = document.createElement('div');
    wrap.className = 'cm-inline-math-preview';
    wrap.innerHTML = `<span class="cm-inline-math-label">Math Preview</span><span class="cm-inline-math-body">${this.html}</span>`;
    return wrap;
  }
  ignoreEvent() {
    return true;
  }
}

/**
 * Instant inline KaTeX math preview widget shown right below the active line
 * whenever the cursor rests inside an inline ($...$, \(...\)) or display (\[...\], equation) expression.
 * Zero-cost on lines without math (only inspects cursor line).
 */
export function createActiveLineMathPreview(cb: IntelligenceCallbacks): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet = Decoration.none;

      constructor(view: EditorView) {
        this.decorations = this.compute(view);
      }

      update(update: ViewUpdate) {
        if (update.docChanged || update.selectionSet) {
          this.decorations = this.compute(update.view);
        }
      }

      compute(view: EditorView): DecorationSet {
        const pos = view.state.selection.main.head;
        const line = view.state.doc.lineAt(pos);
        const col = pos - line.from;
        const text = line.text;

        let expr: string | null = null;
        let displayMode = false;

        // Check inline math on cursor line
        const inlineRe = /\\\((.+?)\\\)|\$([^$\n]+)\$/g;
        let m: RegExpExecArray | null;
        while ((m = inlineRe.exec(text)) !== null) {
          if (col >= m.index && col <= m.index + m[0].length) {
            expr = (m[1] ?? m[2] ?? '').trim();
            displayMode = false;
            break;
          }
        }

        // Check if cursor is inside a display math environment (\begin{equation}...\end{equation} or \[...\])
        if (!expr) {
          const doc = view.state.doc;
          const startSearch = Math.max(1, line.number - 12);
          const endSearch = Math.min(doc.lines, line.number + 12);
          let openLn = -1;
          let closeLn = -1;
          let envName = '';
          for (let ln = line.number; ln >= startSearch; ln--) {
            const t = doc.line(ln).text;
            const bm = t.match(/\\begin\{(equation|align|gather|multline)\*?\}/);
            if (bm) {
              openLn = ln;
              envName = bm[1];
              break;
            }
            if (t.includes('\\[')) {
              openLn = ln;
              envName = '[';
              break;
            }
            if (ln < line.number && (/\\end\{(equation|align|gather|multline)\*?\}/.test(t) || t.includes('\\]'))) {
              break;
            }
          }
          if (openLn !== -1) {
            for (let ln = line.number; ln <= endSearch; ln++) {
              const t = doc.line(ln).text;
              if (
                (envName === '[' && t.includes('\\]')) ||
                (envName !== '[' && t.includes(`\\end{${envName}`))
              ) {
                closeLn = ln;
                break;
              }
            }
          }
          if (openLn !== -1 && closeLn !== -1 && closeLn >= openLn) {
            const lines: string[] = [];
            for (let ln = openLn; ln <= closeLn; ln++) {
              let t = doc.line(ln).text;
              t = t
                .replace(/\\begin\{(equation|align|gather|multline)\*?\}/g, '')
                .replace(/\\end\{(equation|align|gather|multline)\*?\}/g, '')
                .replace(/\\label\{[^}]+\}/g, '')
                .replace(/\\\[|\\\]/g, '');
              if (t.trim()) lines.push(t.trim());
            }
            const joined = lines.join(' ');
            if (joined) {
              expr = envName === 'align' ? `\\begin{aligned}${joined}\\end{aligned}` : joined;
              displayMode = true;
            }
          }
        }

        if (!expr) return Decoration.none;
        const macros = buildKatexMacros(cb.getIndex());
        const html = renderKatexSafe(expr, displayMode, macros);
        const widget = Decoration.widget({
          widget: new InlineMathWidget(html, expr),
          block: false,
          side: 1,
        });
        return Decoration.set([widget.range(line.to)]);
      }
    },
    { decorations: (v) => v.decorations },
  );
}

/**
 * Flash highlight effect when jumping from preview / diagnostics / outline to a line.
 */
export const setFlashLineEffect = StateEffect.define<number | null>();

export const flashLineField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(decos, tr) {
    decos = decos.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setFlashLineEffect)) {
        if (e.value == null) return Decoration.none;
        const clamped = Math.max(1, Math.min(tr.state.doc.lines, e.value));
        const line = tr.state.doc.line(clamped);
        return Decoration.set([
          Decoration.line({ class: 'cm-sync-flash-line' }).range(line.from),
        ]);
      }
    }
    return decos;
  },
  provide: (f) => EditorView.decorations.from(f),
});
