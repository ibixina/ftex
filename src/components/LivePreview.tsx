import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { SourceLocation } from '../types/project';
import type { LivePreviewResult, RenderedBlock } from '../preview/incrementalEngine';

interface LivePreviewProps {
  result: LivePreviewResult;
  cursor: SourceLocation | null;
  zoom: number;
  onJumpToSource: (loc: SourceLocation) => void;
}

const VIRTUALIZE_THRESHOLD = 220;
const OVERSCAN_PX = 1400;

interface BlockRowProps {
  block: RenderedBlock;
  isActive: boolean;
  onMeasure?: (id: string, height: number, estimatedHeight: number) => void;
}

const PreviewBlockRow = React.memo(
  function PreviewBlockRow({ block, isActive, onMeasure }: BlockRowProps) {
    const elRef = useRef<HTMLDivElement | null>(null);

    useLayoutEffect(() => {
      if (!onMeasure || !elRef.current) return;
      const h = elRef.current.getBoundingClientRect().height;
      if (h > 0) onMeasure(block.id, h, block.estimatedHeight);
    }, [block.id, block.renderHash, block.estimatedHeight, onMeasure]);

    return (
      <div
        ref={elRef}
        className={`ftex-preview-block ftex-kind-${block.kind}${isActive ? ' ftex-block-active' : ''}`}
        data-block-id={block.id}
        data-src-file={block.file}
        data-src-line={block.startLine}
        data-src-end-line={block.endLine}
        dangerouslySetInnerHTML={{ __html: block.html }}
      />
    );
  },
  (prev, next) =>
    prev.block.renderHash === next.block.renderHash &&
    prev.block.startLine === next.block.startLine &&
    prev.isActive === next.isActive,
);

export const LivePreview: React.FC<LivePreviewProps> = ({
  result,
  cursor,
  zoom,
  onJumpToSource,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const measuredHeightsRef = useRef<Map<string, number>>(new Map());
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(900);
  const [containerW, setContainerW] = useState(760);
  const [measureVersion, setMeasureVersion] = useState(0);
  const lastTrackedBlockRef = useRef<string | null>(null);

  const shouldVirtualize = result.blocks.length > VIRTUALIZE_THRESHOLD;

  // Measure viewport dimensions so Live View matches A4 PDF page width proportionally!
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    setViewportH(el.clientHeight || 900);
    setContainerW(el.clientWidth || 760);
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect?.height && rect.height > 0) setViewportH(rect.height);
      if (rect?.width && rect.width > 120) setContainerW(rect.width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Exact A4 paper width (794px at 96dpi) scaled proportionally to fit pane width, matching PdfPreview!
  const A4_BASE_W = 794;
  const effectiveScale = useMemo(() => {
    const availW = Math.max(320, containerW - 40);
    const fitScale = Math.min(0.96, availW / A4_BASE_W);
    return +(fitScale * zoom).toFixed(4);
  }, [containerW, zoom]);

  const handleMeasure = useCallback(
    (id: string, height: number, estimatedHeight: number) => {
      const prev = measuredHeightsRef.current.get(id);
      const oldH = prev ?? estimatedHeight;
      if (prev === undefined || Math.abs(prev - height) > 12) {
        const delta = height - oldH;
        measuredHeightsRef.current.set(id, height);
        if (shouldVirtualize) {
          const container = scrollRef.current;
          if (container && Math.abs(delta) > 0.5) {
            const node = container.querySelector<HTMLElement>(
              `[data-block-id="${CSS.escape(id)}"]`,
            );
            if (node) {
              const cTop = container.getBoundingClientRect().top;
              const nBottom = node.getBoundingClientRect().bottom;
              if (nBottom < cTop) {
                container.scrollTop += delta * effectiveScale;
              }
            }
          }
          setMeasureVersion((v) => v + 1);
        }
      }
    },
    [shouldVirtualize, effectiveScale],
  );

  // Prefix sum of block offsets for O(log N) virtualization windowing
  const layout = useMemo(() => {
    const blocks = result.blocks;
    const offsets = new Float64Array(blocks.length + 1);
    const heights = measuredHeightsRef.current;
    let total = 0;
    for (let i = 0; i < blocks.length; i++) {
      offsets[i] = total;
      total += heights.get(blocks[i].id) ?? blocks[i].estimatedHeight;
    }
    offsets[blocks.length] = total;
    return { offsets, totalHeight: total };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result.blocks, measureVersion]);

  // Determine active block matching current editor cursor
  const activeBlockId = useMemo(() => {
    if (!cursor) return null;
    for (const blk of result.blocks) {
      if (blk.file === cursor.file && cursor.line >= blk.startLine && cursor.line <= blk.endLine) {
        return blk.id;
      }
    }
    // Nearest prior block in same file
    let best: RenderedBlock | null = null;
    for (const blk of result.blocks) {
      if (blk.file === cursor.file && blk.startLine <= cursor.line) {
        best = blk;
      }
    }
    return best?.id ?? null;
  }, [cursor, result.blocks]);

  // Smoothly scroll preview to follow cursor ONLY when active block leaves viewport (zero scroll jump!)
  useEffect(() => {
    if (!activeBlockId || activeBlockId === lastTrackedBlockRef.current) return;
    lastTrackedBlockRef.current = activeBlockId;
    const container = scrollRef.current;
    if (!container) return;

    const domNode = container.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(activeBlockId)}"]`);
    if (domNode) {
      const cRect = container.getBoundingClientRect();
      const bRect = domNode.getBoundingClientRect();
      const inView = bRect.top >= cRect.top + 24 && bRect.bottom <= cRect.bottom - 24;
      if (!inView) {
        domNode.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    } else if (shouldVirtualize) {
      const idx = result.blocks.findIndex((b) => b.id === activeBlockId);
      if (idx !== -1) {
        const y = layout.offsets[idx] * effectiveScale;
        if (y < container.scrollTop || y > container.scrollTop + container.clientHeight - 60) {
          const dist = Math.abs(y - container.scrollTop);
          container.scrollTo({
            top: Math.max(0, y - 120),
            behavior: dist > viewportH * 1.5 ? 'instant' : 'smooth',
          });
        }
      }
    }
  }, [activeBlockId, layout.offsets, result.blocks, shouldVirtualize, viewportH, effectiveScale]);

  const handleScroll = useCallback(() => {
    if (!shouldVirtualize || !scrollRef.current) return;
    setScrollTop(scrollRef.current.scrollTop);
  }, [shouldVirtualize]);

  // Compute visible slice for virtualized large manuscripts
  const visibleSlice = useMemo(() => {
    if (!shouldVirtualize) {
      return {
        start: 0,
        end: result.blocks.length,
        topPad: 0,
        bottomPad: 0,
      };
    }
    const blocks = result.blocks;
    const offsets = layout.offsets;
    const minY = Math.max(0, scrollTop / effectiveScale - OVERSCAN_PX);
    const maxY = (scrollTop + viewportH) / effectiveScale + OVERSCAN_PX;

    // Binary search start index
    let lo = 0;
    let hi = blocks.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (offsets[mid + 1] < minY) lo = mid + 1;
      else hi = mid;
    }
    const start = Math.max(0, lo);

    // Binary search end index
    lo = start;
    hi = blocks.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (offsets[mid] < maxY) lo = mid + 1;
      else hi = mid;
    }
    const end = Math.min(blocks.length, Math.max(start + 1, lo));
    const topPad = offsets[start];
    const bottomPad = Math.max(0, layout.totalHeight - offsets[end]);
    return { start, end, topPad, bottomPad };
  }, [layout, result.blocks, scrollTop, shouldVirtualize, viewportH, effectiveScale]);

  // Exact character-level inverse click-to-source handler + internal cross-ref/TOC/citation jumps!
  const handlePreviewClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      // 1. Internal jump to TOC / \ref / \eqref block
      const jumpRef = target.closest<HTMLElement>('[data-jump-block]');
      if (jumpRef && jumpRef.dataset.jumpBlock) {
        e.preventDefault();
        const bid = jumpRef.dataset.jumpBlock;
        const container = scrollRef.current;
        if (container) {
          const dest = container.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(bid)}"]`);
          if (dest) {
            dest.scrollIntoView({ behavior: 'smooth', block: 'center' });
          } else {
            const idx = result.blocks.findIndex((b) => b.id === bid);
            if (idx !== -1) {
              container.scrollTo({ top: Math.max(0, layout.offsets[idx] * effectiveScale - 80), behavior: 'smooth' });
            }
          }
        }
        return;
      }

      // 2. Internal jump to bibliography item
      const jumpBib = target.closest<HTMLElement>('[data-jump-bib]');
      if (jumpBib && jumpBib.dataset.jumpBib && !e.altKey) {
        const bibItem = scrollRef.current?.querySelector<HTMLElement>(
          `[data-bib-key="${CSS.escape(jumpBib.dataset.jumpBib)}"]`,
        );
        if (bibItem) {
          e.preventDefault();
          bibItem.scrollIntoView({ behavior: 'smooth', block: 'center' });
          return;
        }
      }

      // 3. Exact character-level jump to LaTeX source!
      const charEl = target.closest<HTMLElement>('[data-src-col]');
      if (charEl && charEl.dataset.srcFile && charEl.dataset.srcLine) {
        onJumpToSource({
          file: charEl.dataset.srcFile,
          line: parseInt(charEl.dataset.srcLine, 10),
          column: parseInt(charEl.dataset.srcCol || '1', 10),
        });
        return;
      }

      const blockEl = target.closest<HTMLElement>('[data-src-line]');
      if (blockEl && blockEl.dataset.srcFile && blockEl.dataset.srcLine) {
        onJumpToSource({
          file: blockEl.dataset.srcFile,
          line: parseInt(blockEl.dataset.srcLine, 10),
          column: 1,
        });
      }
    },
    [layout.offsets, onJumpToSource, result.blocks, effectiveScale],
  );

  const visibleBlocks = result.blocks.slice(visibleSlice.start, visibleSlice.end);

  return (
    <div
      ref={scrollRef}
      className="ftex-live-scroll"
      data-testid="live-preview"
      onScroll={handleScroll}
      onClick={handlePreviewClick}
    >
      <div
        className="ftex-paper-frame"
        style={{
          width: `${Math.round(A4_BASE_W * effectiveScale)}px`,
        }}
      >
        <div
          className="ftex-paper-sheet"
          style={{
            width: `${A4_BASE_W}px`,
            zoom: effectiveScale,
          }}
        >
          {visibleSlice.topPad > 0 && (
            <div style={{ height: `${visibleSlice.topPad}px` }} aria-hidden="true" />
          )}
          {visibleBlocks.map((blk) => (
            <PreviewBlockRow
              key={blk.id}
              block={blk}
              isActive={blk.id === activeBlockId}
              onMeasure={shouldVirtualize ? handleMeasure : undefined}
            />
          ))}
          {visibleSlice.bottomPad > 0 && (
            <div style={{ height: `${visibleSlice.bottomPad}px` }} aria-hidden="true" />
          )}
          {result.blocks.length === 0 && (
            <div className="ftex-empty-preview">
              Start writing LaTeX between <code>\begin&#123;document&#125;</code> and{' '}
              <code>\end&#123;document&#125;</code> for instant live preview.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
