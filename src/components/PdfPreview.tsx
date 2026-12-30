import React, { useCallback, useEffect, useRef, useState } from 'react';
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

interface PdfPageCanvasProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  zoom: number;
  highlightRect: SyncTexRecord | null;
  onClickPage: (pageNum: number, pdfXPt: number, pdfYPt: number) => void;
}

/**
 * Double-Buffered Native-DPI Canvas Page.
 * Renders the next frame onto an offscreen canvas FIRST and swaps pixels atomically
 * inside requestAnimationFrame -> strictly 0 ms white-flash and 0 px scroll jump!
 */
const PdfPageCanvas: React.FC<PdfPageCanvasProps> = React.memo(
  function PdfPageCanvas({ pdfDoc, pageNumber, zoom, highlightRect, onClickPage }) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const wrapRef = useRef<HTMLDivElement | null>(null);
    const [dims, setDims] = useState<{ w: number; h: number; ptW: number; ptH: number }>({
      w: Math.round(595 * zoom * 1.25),
      h: Math.round(842 * zoom * 1.25),
      ptW: 595,
      ptH: 842,
    });
    const [isVisible, setIsVisible] = useState(pageNumber <= 4);

    useEffect(() => {
      const el = wrapRef.current;
      if (!el) return;
      const io = new IntersectionObserver(
        (entries) => {
          if (entries[0]?.isIntersecting) setIsVisible(true);
        },
        { rootMargin: '900px 0px' },
      );
      io.observe(el);
      return () => io.disconnect();
    }, []);

    useEffect(() => {
      if (!isVisible) return;
      let cancelled = false;
      let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;

      (async () => {
        try {
          const page: PDFPageProxy = await pdfDoc.getPage(pageNumber);
          if (cancelled) return;

          const baseScale = 1.25 * zoom;
          const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
          const cssViewport = page.getViewport({ scale: baseScale });
          const hiViewport = page.getViewport({ scale: baseScale * dpr });
          const ptViewport = page.getViewport({ scale: 1 });

          setDims({
            w: Math.round(cssViewport.width),
            h: Math.round(cssViewport.height),
            ptW: ptViewport.width,
            ptH: ptViewport.height,
          });

          // Offscreen double-buffer canvas (never clears visible canvas before ready!)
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

          // Atomic pixel swap on next animation frame -> 0 ms white-flash!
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
          // Render cancelled on fast update/zoom
        }
      })();

      return () => {
        cancelled = true;
        renderTask?.cancel();
      };
    }, [pdfDoc, pageNumber, zoom, isVisible]);

    const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const pdfXPt = ((e.clientX - rect.left) / rect.width) * dims.ptW;
      const pdfYPt = ((e.clientY - rect.top) / rect.height) * dims.ptH;
      onClickPage(pageNumber, pdfXPt, pdfYPt);
    };

    return (
      <div
        ref={wrapRef}
        className="ftex-pdf-page-card"
        data-pdf-page={pageNumber}
        style={{ width: `${dims.w}px`, height: `${dims.h}px` }}
        onClick={handleClick}
        title="Click anywhere to jump to exact LaTeX source (SyncTeX)"
      >
        <canvas
          ref={canvasRef}
          className="ftex-pdf-canvas"
          style={{ width: `${dims.w}px`, height: `${dims.h}px` }}
        />
        {highlightRect && highlightRect.page === pageNumber && (
          <div
            className="ftex-synctex-highlight"
            style={{
              left: `${(highlightRect.x / dims.ptW) * 100}%`,
              top: `${Math.max(0, ((highlightRect.y - highlightRect.h) / dims.ptH) * 100)}%`,
              width: `${Math.max(8, Math.min(85, (highlightRect.w / dims.ptW) * 100))}%`,
              height: `${Math.max(1.8, (highlightRect.h / dims.ptH) * 100)}%`,
            }}
          />
        )}
        <span className="ftex-pdf-page-badge">{pageNumber}</span>
      </div>
    );
  },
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
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<SyncTexRecord | null>(null);

  useEffect(() => {
    if (!pdfBytes) return;
    let cancelled = false;
    const savedScrollTop = scrollRef.current?.scrollTop ?? 0;

    // Copy bytes so PDF.js worker transfer never detaches our downloadable buffer
    const cloned = new Uint8Array(pdfBytes.byteLength);
    cloned.set(pdfBytes);

    const loadingTask = pdfjsLib.getDocument({ data: cloned });
    loadingTask.promise
      .then((doc) => {
        if (cancelled) {
          void doc.destroy();
          return;
        }
        setLoadError(null);
        setPdfDoc((prev) => {
          if (prev) void prev.destroy();
          return doc;
        });
        setPageCount(doc.numPages);
        onPageCount?.(doc.numPages);
        // Preserve scroll position atomically across PDF updates (0 px scroll jump)
        requestAnimationFrame(() => {
          if (scrollRef.current && savedScrollTop > 0) {
            scrollRef.current.scrollTop = savedScrollTop;
          }
        });
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : String(err));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [pdfBytes, onPageCount]);

  // Forward SyncTeX: smoothly highlight cursor location in PDF
  useEffect(() => {
    if (!syncTex || !cursor) {
      setHighlight(null);
      return;
    }
    const rec = syncTex.sourceToPdf(cursor.file, cursor.line);
    setHighlight(rec);
  }, [syncTex, cursor]);

  const handleClickPage = useCallback(
    (pageNum: number, pdfXPt: number, pdfYPt: number) => {
      if (!syncTex) return;
      const loc = syncTex.pdfToSource(pageNum, pdfXPt, pdfYPt);
      if (loc) onJumpToSource(loc);
    },
    [syncTex, onJumpToSource],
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
          {Array.from({ length: pageCount }, (_, i) => i + 1).map((num) => (
            <PdfPageCanvas
              key={num}
              pdfDoc={pdfDoc}
              pageNumber={num}
              zoom={zoom}
              highlightRect={highlight}
              onClickPage={handleClickPage}
            />
          ))}
        </div>
      )}
    </div>
  );
};
