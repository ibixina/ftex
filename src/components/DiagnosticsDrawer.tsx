import React, { useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  HardDriveDownload,
  Info,
  Terminal,
} from 'lucide-react';
import type { DiagnosticItem, PerfMetrics, SourceLocation } from '../types/project';
import type { EngineStatus } from '../compiler/wasmTexService';

interface DiagnosticsDrawerProps {
  diagnostics: DiagnosticItem[];
  texLog: string;
  metrics: PerfMetrics;
  engineStatus: EngineStatus;
  isOnline: boolean;
  onJumpToLocation: (loc: SourceLocation) => void;
  onWarmOfflineCache: () => void;
}

export const DiagnosticsDrawer: React.FC<DiagnosticsDrawerProps> = ({
  diagnostics,
  texLog,
  metrics,
  engineStatus,
  isOnline,
  onJumpToLocation,
  onWarmOfflineCache,
}) => {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'problems' | 'log' | 'perf'>('problems');

  const errorCount = diagnostics.filter((d) => d.severity === 'error').length;
  const warnCount = diagnostics.filter((d) => d.severity === 'warning').length;

  return (
    <section className={`ftex-drawer${open ? ' open' : ''}`} data-testid="diagnostics-drawer">
      <div className="ftex-drawer-bar" onClick={() => setOpen((v) => !v)}>
        <div className="ftex-drawer-tabs" onClick={(e) => e.stopPropagation()}>
          <button
            className={open && tab === 'problems' ? 'active' : ''}
            onClick={() => {
              setTab('problems');
              setOpen(true);
            }}
          >
            <AlertCircle size={13} className={errorCount > 0 ? 'ftex-err-txt' : ''} />
            <span>Problems</span>
            <span className={`ftex-count-pill${errorCount > 0 ? ' error' : ''}`}>
              {errorCount}
            </span>
            {warnCount > 0 && (
              <span className="ftex-count-pill warn">{warnCount}</span>
            )}
          </button>
          <button
            className={open && tab === 'log' ? 'active' : ''}
            onClick={() => {
              setTab('log');
              setOpen(true);
            }}
          >
            <Terminal size={13} /> TeX Log
          </button>
          <button
            className={open && tab === 'perf' ? 'active' : ''}
            onClick={() => {
              setTab('perf');
              setOpen(true);
            }}
            data-testid="perf-tab-btn"
          >
            <Activity size={13} /> Benchmarks & Offline
          </button>
        </div>

        <div className="ftex-drawer-summary">
          <span className="ftex-metric-chip" data-testid="metric-live-p95">
            Live p95: <strong>{metrics.livePreviewP95Ms.toFixed(1)} ms</strong>
          </span>
          <span className="ftex-metric-chip" data-testid="metric-fps">
            <strong>{metrics.editorFps} fps</strong>
          </span>
          <span className="ftex-metric-chip" data-testid="metric-autocomplete">
            AC: <strong>{metrics.autocompleteLastMs.toFixed(1)} ms</strong>
          </span>
          {metrics.pdfCompileLastMs != null && (
            <span className="ftex-metric-chip" data-testid="metric-pdf-ms">
              PDF: <strong>{(metrics.pdfCompileLastMs / 1000).toFixed(2)} s</strong>
            </span>
          )}
          <button className="ftex-icon-btn" aria-label="Toggle drawer">
            {open ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          </button>
        </div>
      </div>

      {open && (
        <div className="ftex-drawer-content">
          {tab === 'problems' && (
            <div className="ftex-problems-list">
              {diagnostics.length === 0 ? (
                <div className="ftex-empty-drawer">
                  No errors or warnings detected across project files.
                </div>
              ) : (
                diagnostics.map((d) => (
                  <button
                    key={d.id}
                    className={`ftex-diag-row ftex-diag-${d.severity}`}
                    onClick={() =>
                      onJumpToLocation({
                        file: d.file,
                        line: d.line,
                        column: d.column,
                      })
                    }
                  >
                    {d.severity === 'error' ? (
                      <AlertCircle size={14} className="ftex-err-txt" />
                    ) : d.severity === 'warning' ? (
                      <AlertTriangle size={14} className="ftex-warn-txt" />
                    ) : (
                      <Info size={14} className="ftex-info-txt" />
                    )}
                    <span className="ftex-diag-msg">{d.message}</span>
                    <span className="ftex-diag-src">{d.source}</span>
                    <span className="ftex-diag-loc">
                      {d.file}:{d.line}:{d.column}
                    </span>
                  </button>
                ))
              )}
            </div>
          )}

          {tab === 'log' && (
            <pre className="ftex-tex-log" data-testid="tex-log-output">
              {texLog || 'No WASM TeX compilation log yet. Click "Compile PDF" to run TeX Live 2026.'}
            </pre>
          )}

          {tab === 'perf' && (
            <div className="ftex-perf-grid">
              <div className="ftex-perf-card">
                <div className="ftex-perf-label">Live Preview (Body Edit p95)</div>
                <div className="ftex-perf-val">
                  {metrics.livePreviewP95Ms.toFixed(1)} ms
                  <span className="ftex-perf-target">target &lt; 30 ms · stretch &lt; 10 ms</span>
                </div>
              </div>
              <div className="ftex-perf-card">
                <div className="ftex-perf-label">Mid-Document Structural Edit</div>
                <div className="ftex-perf-val">
                  {metrics.structuralEditLastMs.toFixed(1)} ms
                  <span className="ftex-perf-target">target &lt; 100 ms · stretch &lt; 50 ms</span>
                </div>
              </div>
              <div className="ftex-perf-card">
                <div className="ftex-perf-label">Editor Frame Rate</div>
                <div className="ftex-perf-val">
                  {metrics.editorFps} fps
                  <span className="ftex-perf-target">target 60 fps · stretch 120 fps</span>
                </div>
              </div>
              <div className="ftex-perf-card">
                <div className="ftex-perf-label">Autocomplete & Diagnostics</div>
                <div className="ftex-perf-val">
                  {metrics.autocompleteLastMs.toFixed(1)} ms / {metrics.diagnosticsLastMs.toFixed(1)} ms
                  <span className="ftex-perf-target">target &lt; 15 ms · stretch &lt; 5 ms</span>
                </div>
              </div>
              <div className="ftex-perf-card">
                <div className="ftex-perf-label">WASM PDF Export (TeX Live 2026)</div>
                <div className="ftex-perf-val">
                  {metrics.pdfCompileLastMs != null
                    ? `${(metrics.pdfCompileLastMs / 1000).toFixed(2)} s (${metrics.pdfPageCount}p)`
                    : 'Ready'}
                  <span className="ftex-perf-target">target &lt; 3.5 s warm · $0/mo static</span>
                </div>
              </div>
              <div className="ftex-perf-card">
                <div className="ftex-perf-label">Offline / Airplane Mode Cache</div>
                <div className="ftex-perf-val">
                  {engineStatus.offlineCached ? 'Cached & Ready' : 'Warming…'} ({engineStatus.cachedPackageCount} pkgs)
                  <span className="ftex-perf-target">
                    Network: {isOnline ? 'Online' : 'OFFLINE (Airplane Mode)'}
                  </span>
                </div>
                <button
                  className="ftex-btn ftex-btn-secondary ftex-btn-xs"
                  style={{ marginTop: '6px' }}
                  onClick={onWarmOfflineCache}
                  disabled={!isOnline}
                >
                  <HardDriveDownload size={13} /> Pre-cache Project for Airplane Mode
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
