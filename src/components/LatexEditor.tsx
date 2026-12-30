import React, { useEffect, useImperativeHandle, useRef } from 'react';
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  dropCursor,
  rectangularSelection,
  crosshairCursor,
} from '@codemirror/view';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from '@codemirror/commands';
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
  syntaxHighlighting,
  HighlightStyle,
} from '@codemirror/language';
import {
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from '@codemirror/autocomplete';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { lintGutter, setDiagnostics, type Diagnostic } from '@codemirror/lint';
import { tags } from '@lezer/highlight';
import type { DiagnosticItem, SourceLocation } from '../types/project';
import type { ProjectSymbolIndex } from '../latex/projectIndex';
import {
  autoCloseLatexEnv,
  latexFoldService,
  latexLanguage,
} from '../editor/latexLanguage';
import {
  createActiveLineMathPreview,
  createLatexAutocomplete,
  createLatexHover,
  flashLineField,
  setFlashLineEffect,
} from '../editor/latexExtensions';

export interface LatexEditorHandle {
  jumpTo: (line: number, column?: number) => void;
  focus: () => void;
  getView: () => EditorView | null;
  insertText: (text: string) => void;
}

export interface EditorChangeMeta {
  fromLine: number;
  toLine: number;
  insertedLength: number;
  deletedLength: number;
}

interface LatexEditorProps {
  filePath: string;
  content: string;
  theme: 'dark' | 'light';
  symbolIndexRef: React.MutableRefObject<ProjectSymbolIndex>;
  diagnostics: DiagnosticItem[];
  collabExtension?: Extension | null;
  onChange: (filePath: string, nextContent: string, meta?: EditorChangeMeta) => void;
  onCursorMove?: (loc: SourceLocation) => void;
  onAutocompleteTiming?: (ms: number) => void;
  onFpsSample?: (fps: number) => void;
  onCompileShortcut?: () => void;
}

const darkHighlight = HighlightStyle.define([
  { tag: tags.keyword, color: '#c084fc', fontWeight: '600' },
  { tag: tags.heading, color: '#38bdf8', fontWeight: '600' },
  { tag: tags.tagName, color: '#818cf8' },
  { tag: tags.link, color: '#34d399' },
  { tag: tags.macroName, color: '#f472b6', fontWeight: '600' },
  { tag: tags.comment, color: '#64748b', fontStyle: 'italic' },
  { tag: tags.string, color: '#fbbf24' },
  { tag: tags.special(tags.string), color: '#f59e0b', fontWeight: '600' },
  { tag: tags.variableName, color: '#fde68a' },
  { tag: tags.operator, color: '#67e8f9' },
  { tag: tags.number, color: '#fb923c' },
  { tag: tags.bracket, color: '#94a3b8' },
  { tag: tags.escape, color: '#f87171' },
  { tag: tags.monospace, color: '#a5f3fc' },
]);

const lightHighlight = HighlightStyle.define([
  { tag: tags.keyword, color: '#7c3aed', fontWeight: '600' },
  { tag: tags.heading, color: '#0369a1', fontWeight: '600' },
  { tag: tags.tagName, color: '#4338ca' },
  { tag: tags.link, color: '#047857' },
  { tag: tags.macroName, color: '#be185d', fontWeight: '600' },
  { tag: tags.comment, color: '#64748b', fontStyle: 'italic' },
  { tag: tags.string, color: '#b45309' },
  { tag: tags.special(tags.string), color: '#d97706', fontWeight: '600' },
  { tag: tags.variableName, color: '#92400e' },
  { tag: tags.operator, color: '#0e7490' },
  { tag: tags.number, color: '#c2410c' },
  { tag: tags.bracket, color: '#64748b' },
  { tag: tags.escape, color: '#dc2626' },
  { tag: tags.monospace, color: '#0f766e' },
]);

function makeEditorTheme(mode: 'dark' | 'light'): Extension {
  const isDark = mode === 'dark';
  return [
    EditorView.theme(
      {
        '&': {
          height: '100%',
          fontSize: '13.5px',
          backgroundColor: isDark ? '#0e1117' : '#ffffff',
          color: isDark ? '#e2e8f0' : '#1e293b',
          fontFamily: "'JetBrains Mono', 'Fira Code', ui-monospace, SFMono-Regular, Menlo, monospace",
        },
        '.cm-scroller': {
          overflow: 'auto',
          lineHeight: '1.62',
        },
        '.cm-content': {
          caretColor: '#38bdf8',
          padding: '12px 0 40vh 0',
        },
        '.cm-gutters': {
          backgroundColor: isDark ? '#0b0e14' : '#f8fafc',
          color: isDark ? '#475569' : '#94a3b8',
          borderRight: `1px solid ${isDark ? '#1e2533' : '#e2e8f0'}`,
          minWidth: '48px',
        },
        '.cm-activeLine': {
          backgroundColor: isDark ? 'rgba(56, 189, 248, 0.06)' : 'rgba(14, 165, 233, 0.06)',
        },
        '.cm-activeLineGutter': {
          backgroundColor: isDark ? 'rgba(56, 189, 248, 0.12)' : 'rgba(14, 165, 233, 0.1)',
          color: isDark ? '#94a3b8' : '#334155',
        },
        '&.cm-focused .cm-selectionBackground, ::selection': {
          backgroundColor: isDark ? 'rgba(99, 102, 241, 0.32)' : 'rgba(99, 102, 241, 0.2)',
        },
        '.cm-cursor': {
          borderLeftColor: '#38bdf8',
          borderLeftWidth: '2px',
        },
        '.cm-tooltip': {
          backgroundColor: isDark ? '#161b26' : '#ffffff',
          border: `1px solid ${isDark ? '#2a3347' : '#cbd5e1'}`,
          borderRadius: '8px',
          boxShadow: '0 10px 28px rgba(0, 0, 0, 0.35)',
          color: isDark ? '#e2e8f0' : '#0f172a',
        },
        '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
          backgroundColor: isDark ? 'rgba(99, 102, 241, 0.28)' : 'rgba(99, 102, 241, 0.15)',
          color: isDark ? '#f8fafc' : '#1e1b4b',
        },
      },
      { dark: isDark },
    ),
    syntaxHighlighting(isDark ? darkHighlight : lightHighlight),
  ];
}

export const LatexEditor = React.forwardRef<LatexEditorHandle, LatexEditorProps>(
  function LatexEditor(
    {
      filePath,
      content,
      theme,
      symbolIndexRef,
      diagnostics,
      collabExtension,
      onChange,
      onCursorMove,
      onAutocompleteTiming,
      onFpsSample,
      onCompileShortcut,
    },
    ref,
  ) {
    const hostRef = useRef<HTMLDivElement | null>(null);
    const viewRef = useRef<EditorView | null>(null);
    const themeCompRef = useRef(new Compartment());
    const collabCompRef = useRef(new Compartment());
    const filePathRef = useRef(filePath);
    const onChangeRef = useRef(onChange);
    const onCursorMoveRef = useRef(onCursorMove);
    const onAutoTimingRef = useRef(onAutocompleteTiming);
    const onCompileRef = useRef(onCompileShortcut);
    const flashTimerRef = useRef<number | null>(null);
    const suppressExternalSyncRef = useRef(false);
    const lastEmittedRef = useRef<{ path: string; content: string }>({
      path: filePath,
      content,
    });
    const prevFileRef = useRef(filePath);

    filePathRef.current = filePath;
    onChangeRef.current = onChange;
    onCursorMoveRef.current = onCursorMove;
    onAutoTimingRef.current = onAutocompleteTiming;
    onCompileRef.current = onCompileShortcut;

    useImperativeHandle(ref, () => ({
      jumpTo(line: number, column = 1) {
        const view = viewRef.current;
        if (!view) return;
        const clampedLine = Math.max(1, Math.min(view.state.doc.lines, line));
        const lineObj = view.state.doc.line(clampedLine);
        const pos = Math.min(lineObj.to, lineObj.from + Math.max(0, column - 1));
        view.dispatch({
          selection: { anchor: pos },
          effects: [
            EditorView.scrollIntoView(pos, { y: 'center' }),
            setFlashLineEffect.of(clampedLine),
          ],
        });
        view.focus();
        if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
        flashTimerRef.current = window.setTimeout(() => {
          viewRef.current?.dispatch({ effects: setFlashLineEffect.of(null) });
        }, 1200);
      },
      focus() {
        viewRef.current?.focus();
      },
      getView() {
        return viewRef.current;
      },
      insertText(text: string) {
        const view = viewRef.current;
        if (!view) return;
        const { from, to } = view.state.selection.main;
        view.dispatch({
          changes: { from, to, insert: text },
          selection: { anchor: from + text.length },
          scrollIntoView: true,
        });
        view.focus();
      },
    }));

    // Mount CodeMirror 6 once
    useEffect(() => {
      if (!hostRef.current) return;

      const callbacks = {
        getIndex: () => symbolIndexRef.current,
        onAutocompleteTiming: (ms: number) => onAutoTimingRef.current?.(ms),
      };

      const startState = EditorState.create({
        doc: content,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          history(),
          foldGutter(),
          drawSelection(),
          dropCursor(),
          EditorState.allowMultipleSelections.of(true),
          indentOnInput(),
          bracketMatching(),
          closeBrackets(),
          rectangularSelection(),
          crosshairCursor(),
          highlightSelectionMatches(),
          lintGutter(),
          latexLanguage,
          latexFoldService,
          autoCloseLatexEnv,
          createLatexAutocomplete(callbacks),
          createLatexHover(callbacks),
          createActiveLineMathPreview(callbacks),
          flashLineField,
          EditorView.lineWrapping,
          themeCompRef.current.of(makeEditorTheme(theme)),
          collabCompRef.current.of(collabExtension ? [collabExtension] : []),
          keymap.of([
            {
              key: 'Mod-s',
              run: () => {
                onCompileRef.current?.();
                return true;
              },
            },
            {
              key: 'Mod-Enter',
              run: () => {
                onCompileRef.current?.();
                return true;
              },
            },
            ...closeBracketsKeymap,
            ...defaultKeymap,
            ...searchKeymap,
            ...historyKeymap,
            ...foldKeymap,
            ...completionKeymap,
            indentWithTab,
          ]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !suppressExternalSyncRef.current) {
              let minLine = Number.MAX_SAFE_INTEGER;
              let maxLine = 1;
              let insertedLength = 0;
              let deletedLength = 0;
              update.changes.iterChanges((fromA, toA, fromB, toB) => {
                deletedLength += toA - fromA;
                insertedLength += toB - fromB;
                const l1 = update.state.doc.lineAt(Math.min(fromB, update.state.doc.length)).number;
                const l2 = update.state.doc.lineAt(Math.min(toB, update.state.doc.length)).number;
                if (l1 < minLine) minLine = l1;
                if (l2 > maxLine) maxLine = l2;
              });
              const next = update.state.doc.toString();
              lastEmittedRef.current = { path: filePathRef.current, content: next };
              onChangeRef.current(filePathRef.current, next, {
                fromLine: minLine === Number.MAX_SAFE_INTEGER ? 1 : minLine,
                toLine: maxLine,
                insertedLength,
                deletedLength,
              });
            }
            if (update.selectionSet || update.docChanged) {
              const pos = update.state.selection.main.head;
              const ln = update.state.doc.lineAt(pos);
              onCursorMoveRef.current?.({
                file: filePathRef.current,
                line: ln.number,
                column: pos - ln.from + 1,
                offset: pos,
              });
            }
          }),
        ],
      });

      const view = new EditorView({
        state: startState,
        parent: hostRef.current,
      });
      viewRef.current = view;

      // Measure live frame rate smoothly while editing
      let rafId = 0;
      let frames = 0;
      let lastTime = performance.now();
      const tick = (now: number) => {
        frames++;
        if (now - lastTime >= 1000) {
          const fps = Math.round((frames * 1000) / (now - lastTime));
          onFpsSample?.(fps);
          frames = 0;
          lastTime = now;
        }
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);

      return () => {
        cancelAnimationFrame(rafId);
        if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
        view.destroy();
        viewRef.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Switch theme dynamically without rebuilding editor
    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        effects: themeCompRef.current.reconfigure(makeEditorTheme(theme)),
      });
    }, [theme]);

    // Update collaborative Yjs extension dynamically
    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        effects: collabCompRef.current.reconfigure(
          collabExtension ? [collabExtension] : [],
        ),
      });
    }, [collabExtension]);

    // Sync external content changes (file switch, GitHub pull, template switch)
    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      const sameFile = prevFileRef.current === filePath;
      prevFileRef.current = filePath;

      // Fast O(1) skip when this content came from our own local keystroke!
      if (
        sameFile &&
        lastEmittedRef.current.path === filePath &&
        lastEmittedRef.current.content === content
      ) {
        return;
      }

      const current = view.state.doc.toString();
      if (current === content) return;
      lastEmittedRef.current = { path: filePath, content };
      suppressExternalSyncRef.current = true;
      try {
        view.dispatch({
          changes: { from: 0, to: current.length, insert: content },
          selection: sameFile ? undefined : { anchor: 0 },
          scrollIntoView: !sameFile,
        });
      } finally {
        suppressExternalSyncRef.current = false;
      }
    }, [filePath, content]);

    // Push live + TeX diagnostics into CodeMirror lint layer
    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      const doc = view.state.doc;
      const fileDiags = diagnostics.filter((d) => d.file === filePath);
      const cmDiags: Diagnostic[] = [];
      for (const d of fileDiags) {
        const lnNum = Math.max(1, Math.min(doc.lines, d.line));
        const line = doc.line(lnNum);
        const from = Math.min(line.to, line.from + Math.max(0, d.column - 1));
        const to = Math.min(line.to, Math.max(from + 1, line.to));
        cmDiags.push({
          from,
          to: Math.max(from, to),
          severity: d.severity,
          source: d.source,
          message: d.message,
        });
      }
      view.dispatch(setDiagnostics(view.state, cmDiags));
    }, [diagnostics, filePath]);

    return (
      <div
        ref={hostRef}
        className="ftex-editor-host"
        data-testid="latex-editor"
        style={{ height: '100%', width: '100%', overflow: 'hidden' }}
      />
    );
  },
);
