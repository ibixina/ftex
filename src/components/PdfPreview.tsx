import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/types/src/display/api';
import type { SourceLocation } from '../types/project';
import type { SyncTexIndex, SyncTexRecord } from '../compiler/synctexParser';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfPreviewProps {
  pdfBytes: Uint8Array | null;
  zoom: number;
  syncTex: SyncTexIndex | null;
  cursor: SourceLocation | null;
  isCompiling: boolean;
  onJumpToSource: (loc: SourceLocation) => void;
  onPageCount?: (count: number) => void;
}

interface PageMetrics {
  ptW: number;
  ptH: number;
}

// Lightweight render concurrency limiter so fast trackpad scrolling never stalls main thread
const MAX_CONCURRENT_RENDERS = 2;
let activeRenders = 0;
const renderWaiters: Array<() => void> = [];

function acquireRenderSlot(): Promise<void> {
  if (activeRenders < MAX_CONCURRENT_RENDERS) {
    activeRenders++;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    renderWaiters.push(() => {
      activeRenders++;
      resolve();
    });
  });
}

function releaseRenderSlot(): void {
  activeRenders = Math.max(0, activeRenders - 1);
  const next = renderWaiters.shift();
  if (next) next();
}

interface PdfPageCanvasProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  metrics: PageMetrics;
  highlightRect: SyncTexRecord | null;
  onClickPage: (pageNum: number, pdfXPt: number, pdfYPt: number) => void;
}

/**
 * Double-Buffered Native-DPI Canvas Page with zero layout shift during scroll.
 * Dimensions are precomputed before mount, canvas renders offscreen and swaps atomically
 * on requestAnimationFrame, and unrelated pages never re-render when cursor moves.
 */
const PdfPageCanvas: React.FC<PdfPageCanvasProps> = React.memo(
  function PdfPageCanvas({ pdfDoc, pageNumber, scale, metrics, highlightRect, onClickPage }) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const wrapRef = useRef<HTMLDivElement | null>(null);
    const [shouldRender, setShouldRender] = useState(pageNumber <= 4);

    const cssW = Math.round(metrics.ptW * scale);
    const cssH = Math.round(metrics.ptH * scale);

    useEffect(() => {
      const el = wrapRef.current;
      if (!el) return;
      const io = new IntersectionObserver(
        (entries) => {
          if (entries[0]?.isIntersecting) {
            setShouldRender(true);
          }
        },
        { rootMargin: '1200px 0px' },
      );
      io.observe(el);
      return () => io.disconnect();
    }, []);

    useEffect(() => {
      if (!shouldRender) return;
      let cancelled = false;
      let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;
      let heldSlot = false;

      (async () => {
        try {
          await acquireRenderSlot();
          if (cancelled) {
            releaseRenderSlot();
            return;
          }
          heldSlot = true;

          const page: PDFPageProxy = await pdfDoc.getPage(pageNumber);
          if (cancelled) return;

          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          const hiViewport = page.getViewport({ scale: scale * dpr });

          const offscreen = document.createElement('canvas');
          offscreen.width = Math.ceil(hiViewport.width);
          offscreen.height = Math.ceil(hiViewport.height);
          const offCtx = offscreen.getContext('2d', { alpha: false });
          if (!offCtx) return;

          offCtx.fillStyle = '#ffffff';
          offCtx.fillRect(0, 0, offscreen.width, offscreen.height);

          const task = page.render({
            canvas: offscreen,
            canvasContext: offCtx,
            viewport: hiViewport,
          });
          renderTask = task;
          await task.promise;
          if (cancelled) return;

          requestAnimationFrame(() => {
            if (cancelled) return;
            const target = canvasRef.current;
            if (!target) return;
            if (target.width !== offscreen.width || target.height !== offscreen.height) {
              target.width = offscreen.width;
              target.height = offscreen.height;
            }
            const tCtx = target.getContext('2d', { alpha: false });
            if (tCtx) {
              tCtx.drawImage(offscreen, 0, 0);
            }
          });
        } catch {
          // Render cancelled on fast zoom/recompile
        } finally {
          if (heldSlot) {
            heldSlot = false;
            releaseRenderSlot();
          }
        }
      })();

      return () => {
        cancelled = true;
        renderTask?.cancel();
      };
    }, [pdfDoc, pageNumber, scale, shouldRender]);

    const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const pdfXPt = ((e.clientX - rect.left) / rect.width) * metrics.ptW;
      const pdfYPt = ((e.clientY - rect.top) / rect.height) * metrics.ptH;
      onClickPage(pageNumber, pdfXPt, pdfYPt);
    };

    return (
      <div
        ref={wrapRef}
        className="ftex-pdf-page-card"
        data-pdf-page={pageNumber}
        style={{ width: `${cssW}px`, height: `${cssH}px` }}
        onClick={handleClick}
        title="Click anywhere to jump to exact LaTeX source (SyncTeX)"
      >
        <canvas
          ref={canvasRef}
          className="ftex-pdf-canvas"
          style={{ width: `${cssW}px`, height: `${cssH}px` }}
        />
        {highlightRect && (
          <div
            className="ftex-synctex-highlight"
            style={{
              left: `${(highlightRect.x / metrics.ptW) * 100}%`,
              top: `${Math.max(0, ((highlightRect.y - highlightRect.h) / metrics.ptH) * 100)}%`,
              width: `${Math.max(8, Math.min(85, (highlightRect.w / metrics.ptW) * 100))}%`,
              height: `${Math.max(1.8, (highlightRect.h / metrics.ptH) * 100)}%`,
            }}
          />
        )}
        <span className="ftex-pdf-page-badge">{pageNumber}</span>
      </div>
    );
  },
  (prev, next) =>
    prev.pdfDoc === next.pdfDoc &&
    prev.pageNumber === next.pageNumber &&
    prev.scale === next.scale &&
    prev.metrics.ptW === next.metrics.ptW &&
    prev.metrics.ptH === next.metrics.ptH &&
    prev.highlightRect === next.highlightRect,
);

export const PdfPreview: React.FC<PdfPreviewProps> = ({
  pdfBytes,
  zoom,
  syncTex,
  cursor,
  isCompiling,
  onJumpToSource,
  onPageCount,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const onPageCountRef = useRef(onPageCount);
  onPageCountRef.current = onPageCount;
  const onJumpRef = useRef(onJumpToSource);
  onJumpRef.current = onJumpToSource;

  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [pageMetrics, setPageMetrics] = useState<PageMetrics>({ ptW: 595.28, ptH: 841.89 });
  const [containerWidth, setContainerWidth] = useState(760);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<SyncTexRecord | null>(null);

  // Track container width smoothly so PDF pages auto-fit the preview pane cleanly
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const updateWidth = () => {
      const w = el.clientWidth;
      if (w > 120) setContainerWidth(w);
    };
    updateWidth();
    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Load PDF ONLY when pdfBytes identity actually changes (never on parent FPS/state ticks!)
  useEffect(() => {
    if (!pdfBytes) return;
    let cancelled = false;
    const savedScrollTop = scrollRef.current?.scrollTop ?? 0;

    const cloned = new Uint8Array(pdfBytes.byteLength);
    cloned.set(pdfBytes);

    const loadingTask = pdfjsLib.getDocument({ data: cloned });
    loadingTask.promise
      .then(async (doc) => {
        if (cancelled) {
          void doc.destroy();
          return;
        }
        // Pre-measure exact page 1 size in PDF points BEFORE mounting cards -> 0 layout shift!
        let metrics: PageMetrics = { ptW: 595.28, ptH: 841.89 };
        try {
          const p1 = await doc.getPage(1);
          const vp = p1.getViewport({ scale: 1 });
          metrics = { ptW: vp.width, ptH: vp.height };
        } catch {
          // keep A4 default
        }
        if (cancelled) {
          void doc.destroy();
          return;
        }
        setLoadError(null);
        setPageMetrics(metrics);
        setPdfDoc((prev) => {
          if (prev && prev !== doc) void prev.destroy();
          return doc;
        });
        setPageCount(doc.numPages);
        onPageCountRef.current?.(doc.numPages);
        if (savedScrollTop > 0) {
          requestAnimationFrame(() => {
            if (scrollRef.current) {
              scrollRef.current.scrollTop = savedScrollTop;
            }
          });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : String(err));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [pdfBytes]);

  // Cleanup PDF document on unmount
  useEffect(() => {
    return () => {
      setPdfDoc((prev) => {
        if (prev) void prev.destroy();
        return null;
      });
    };
  }, []);

  // Forward SyncTeX: highlight cursor location in PDF without triggering full rerenders
  useEffect(() => {
    if (!syncTex || !cursor) {
      setHighlight(null);
      return;
    }
    const rec = syncTex.sourceToPdf(cursor.file, cursor.line);
    setHighlight((prev) => {
      if (
        prev &&
        rec &&
        prev.page === rec.page &&
        Math.abs(prev.x - rec.x) < 1 &&
        Math.abs(prev.y - rec.y) < 1
      ) {
        return prev;
      }
      return rec;
    });
  }, [syncTex, cursor]);

  const handleClickPage = useCallback(
    (pageNum: number, pdfXPt: number, pdfYPt: number) => {
      if (!syncTex) return;
      const loc = syncTex.pdfToSource(pageNum, pdfXPt, pdfYPt);
      if (loc) onJumpRef.current(loc);
    },
    [syncTex],
  );

  // Match A4 page width cleanly to pane width (capped to natural 96dpi/1.28x scale) multiplied by zoom
  const effectiveScale = useMemo(() => {
    const availW = Math.max(320, containerWidth - 40);
    const fitScale = Math.min(1.28, availW / pageMetrics.ptW);
    return +(fitScale * zoom).toFixed(4);
  }, [containerWidth, pageMetrics.ptW, zoom]);

  const pageNumbers = useMemo(
    () => Array.from({ length: pageCount }, (_, i) => i + 1),
    [pageCount],
  );

  return (
    <div ref={scrollRef} className="ftex-pdf-scroll" data-testid="pdf-preview">
      {isCompiling && (
        <div className="ftex-pdf-compiling-pill">
          <span className="ftex-spinner" /> Compiling publication PDF via TeX Live WASM…
        </div>
      )}
      {loadError && (
        <div className="ftex-pdf-empty">Failed to display PDF: {loadError}</div>
      )}
      {!pdfDoc && !loadError && (
        <div className="ftex-pdf-empty">
          <h3>TeX Live 2026 WebAssembly PDF</h3>
          <p>
            Click <strong>Compile PDF</strong> (or press <kbd>⌘/Ctrl + S</kbd>) to build a
            bit-exact publication-ready PDF with full <code>TikZ</code>,{' '}
            <code>BibLaTeX/Biber</code>, syntax-highlighted listings, and{' '}
            <code>SyncTeX</code> directly in your browser.
          </p>
        </div>
      )}
      {pdfDoc && (
        <div className="ftex-pdf-pages">
          {pageNumbers.map((num) => (
            <PdfPageCanvas
              key={num}
              pdfDoc={pdfDoc}
              pageNumber={num}
              scale={effectiveScale}
              metrics={pageMetrics}
              highlightRect={highlight && highlight.page === num ? highlight : null}
              onClickPage={handleClickPage}
            />
          ))}
        </div>
      )}
    </div>
  );
};
