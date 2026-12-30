import { fastHash } from '../latex/projectIndex';

interface TikzNode {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  fill: string;
  stroke: string;
  rounded: boolean;
  shape: 'rect' | 'circle' | 'ellipse' | 'plain';
}

interface TikzEdge {
  from: string;
  to: string;
  mode: '--' | '|-' | '-|' | 'to';
  label?: string;
  labelPos?: 'above' | 'below' | 'left' | 'right';
  arrowEnd: boolean;
  arrowStart: boolean;
  dashed: boolean;
  stroke: string;
}

const svgCache = new Map<number, string>();

const TIKZ_COLORS: Record<string, string> = {
  blue: '#2563eb',
  teal: '#0d9488',
  red: '#dc2626',
  green: '#16a34a',
  orange: '#ea580c',
  amber: '#d97706',
  purple: '#7c3aed',
  violet: '#7c3aed',
  indigo: '#4f46e5',
  cyan: '#0891b2',
  gray: '#64748b',
  black: '#1e293b',
  white: '#ffffff',
  yellow: '#ca8a04',
  pink: '#db2777',
};

function resolveTikzColor(spec: string | undefined, fallback: string): string {
  if (!spec) return fallback;
  const parts = spec.trim().split('!');
  const baseHex = TIKZ_COLORS[parts[0].toLowerCase()];
  if (!baseHex) return fallback;
  if (parts.length === 1) return baseHex;
  const pct = parseFloat(parts[1]);
  if (Number.isNaN(pct)) return baseHex;
  const mixTarget = parts[2] ? TIKZ_COLORS[parts[2].toLowerCase()] ?? '#ffffff' : '#ffffff';
  const ratio = Math.max(0, Math.min(1, pct / 100));
  const parseHex = (h: string) => [
    parseInt(h.slice(1, 3), 16),
    parseInt(h.slice(3, 5), 16),
    parseInt(h.slice(5, 7), 16),
  ];
  const [r1, g1, b1] = parseHex(baseHex);
  const [r2, g2, b2] = parseHex(mixTarget);
  const r = Math.round(r1 * ratio + r2 * (1 - ratio));
  const g = Math.round(g1 * ratio + g2 * (1 - ratio));
  const b = Math.round(b1 * ratio + b2 * (1 - ratio));
  return `rgb(${r},${g},${b})`;
}

function cleanNodeLabel(raw: string): string[] {
  return raw
    .replace(/\\\\\s*(?:\[[^\]]*\])?/g, '\n')
    .replace(/\\(scriptsize|footnotesize|small|normalsize|large|bfseries|itshape|ttfamily)\b/g, '')
    .replace(/\\text\{([^}]*)\}/g, '$1')
    .replace(/\\textbf\{([^}]*)\}/g, '$1')
    .replace(/\\texttt\{([^}]*)\}/g, '$1')
    .replace(/\\textit\{([^}]*)\}/g, '$1')
    .replace(/\\\(([^)]*)\\\)/g, '$1')
    .replace(/\$([^$]*)\$/g, '$1')
    .replace(/--/g, '–')
    .replace(/[{}]/g, '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

function escXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderPgfPlotsAxis(body: string): string {
  const titleM = body.match(/title\s*=\s*\{([^}]+)\}/);
  const xlabelM = body.match(/xlabel\s*=\s*\{([^}]+)\}/);
  const ylabelM = body.match(/ylabel\s*=\s*\{([^}]+)\}/);

  const series: Array<{ points: Array<[number, number]>; color: string }> = [];
  const palette = ['#2563eb', '#0d9488', '#ea580c', '#7c3aed', '#dc2626'];
  const plotRe = /\\addplot(?:\[([^\]]*)\])?\s*coordinates\s*\{([^}]+)\}/g;
  let m: RegExpExecArray | null;
  let idx = 0;
  while ((m = plotRe.exec(body)) !== null) {
    const pts: Array<[number, number]> = [];
    const ptRe = /\(\s*([-+]?\d*\.?\d+)\s*,\s*([-+]?\d*\.?\d+)\s*\)/g;
    let pm: RegExpExecArray | null;
    while ((pm = ptRe.exec(m[2])) !== null) {
      pts.push([parseFloat(pm[1]), parseFloat(pm[2])]);
    }
    if (pts.length > 0) {
      series.push({ points: pts, color: palette[idx % palette.length] });
      idx++;
    }
  }

  const W = 440;
  const H = 240;
  const pad = { l: 52, r: 24, t: 30, b: 40 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  const allX = series.flatMap((s) => s.points.map((p) => p[0]));
  const allY = series.flatMap((s) => s.points.map((p) => p[1]));
  const minX = allX.length ? Math.min(...allX) : 0;
  const maxX = allX.length ? Math.max(...allX) : 10;
  const minY = allY.length ? Math.min(0, ...allY) : 0;
  const maxY = allY.length ? Math.max(...allY) * 1.1 : 10;
  const spanX = maxX - minX || 1;
  const spanY = maxY - minY || 1;

  const mapX = (x: number) => pad.l + ((x - minX) / spanX) * plotW;
  const mapY = (y: number) => pad.t + plotH - ((y - minY) / spanY) * plotH;

  const gridLines: string[] = [];
  for (let i = 0; i <= 4; i++) {
    const gy = pad.t + (plotH * i) / 4;
    const val = (maxY - (spanY * i) / 4).toFixed(1);
    gridLines.push(`<line x1="${pad.l}" y1="${gy}" x2="${W - pad.r}" y2="${gy}" stroke="#e2e8f0" stroke-dasharray="3 3"/>`);
    gridLines.push(`<text x="${pad.l - 8}" y="${gy + 4}" text-anchor="end" font-size="10" fill="#64748b">${val}</text>`);
  }

  const paths = series
    .map((s) => {
      const d = s.points
        .map(([x, y], i) => `${i === 0 ? 'M' : 'L'} ${mapX(x).toFixed(1)} ${mapY(y).toFixed(1)}`)
        .join(' ');
      const dots = s.points
        .map(([x, y]) => `<circle cx="${mapX(x).toFixed(1)}" cy="${mapY(y).toFixed(1)}" r="3.2" fill="${s.color}"/>`)
        .join('');
      return `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2.2"/>${dots}`;
    })
    .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" class="ftex-tikz-svg" style="max-width:100%;height:auto;">
    <rect width="${W}" height="${H}" rx="6" fill="#ffffff" stroke="#e2e8f0"/>
    ${titleM ? `<text x="${W / 2}" y="19" text-anchor="middle" font-size="12" font-weight="600" fill="#0f172a">${escXml(titleM[1])}</text>` : ''}
    ${gridLines.join('')}
    <line x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${H - pad.b}" stroke="#475569" stroke-width="1.3"/>
    <line x1="${pad.l}" y1="${H - pad.b}" x2="${W - pad.r}" y2="${H - pad.b}" stroke="#475569" stroke-width="1.3"/>
    ${paths}
    ${xlabelM ? `<text x="${pad.l + plotW / 2}" y="${H - 10}" text-anchor="middle" font-size="11" fill="#334155">${escXml(xlabelM[1])}</text>` : ''}
    ${ylabelM ? `<text x="15" y="${pad.t + plotH / 2}" text-anchor="middle" font-size="11" fill="#334155" transform="rotate(-90 15 ${pad.t + plotH / 2})">${escXml(ylabelM[1])}</text>` : ''}
  </svg>`;
}

/**
 * Ultra-fast (< 1ms) TikZ & PGFPlots SVG live previewer with content-hash caching.
 * Full TeX Live WASM renders the bit-exact TikZ vector graphics in PDF export.
 */
export function renderTikzPreviewSvg(rawTikzBody: string): string {
  const hash = fastHash(rawTikzBody);
  const cached = svgCache.get(hash);
  if (cached) return cached;

  if (/\\begin\{axis\}/.test(rawTikzBody)) {
    const svg = renderPgfPlotsAxis(rawTikzBody);
    svgCache.set(hash, svg);
    return svg;
  }

  // Extract style definitions from optional [...] header
  const styleDefs = new Map<string, string>();
  const styleRe = /([a-zA-Z0-9_-]+)\/\.style\s*=\s*\{([^}]+)\}/g;
  let sm: RegExpExecArray | null;
  while ((sm = styleRe.exec(rawTikzBody)) !== null) {
    styleDefs.set(sm[1], sm[2]);
  }

  // Strip comments
  const cleaned = rawTikzBody
    .split('\n')
    .map((l) => l.replace(/(^|[^\\])%.*/, '$1'))
    .join('\n');

  const nodes = new Map<string, TikzNode>();
  const nodeOrder: string[] = [];
  const edges: TikzEdge[] = [];

  const SCALE = 58;
  const GAP_X = 200;
  const GAP_Y = 98;

  // Parse \node[opts] (id) at (x,y) {label};
  const nodeRe = /\\node\s*(?:\[([^\]]*)\])?\s*(?:\(([^)]+)\))?\s*(?:at\s*\(\s*([-+]?\d*\.?\d+)\s*,\s*([-+]?\d*\.?\d+)\s*\))?\s*\{([\s\S]*?)\}\s*;/g;
  let nm: RegExpExecArray | null;
  let autoId = 0;

  while ((nm = nodeRe.exec(cleaned)) !== null) {
    const rawOpts = nm[1] ?? '';
    const id = (nm[2] ?? `n${++autoId}`).trim();
    const rawLabel = nm[5] ?? '';

    // Expand referenced styles
    let expandedOpts = rawOpts;
    for (const [sName, sBody] of styleDefs) {
      if (new RegExp(`\\b${sName}\\b`).test(rawOpts)) {
        expandedOpts += ',' + sBody;
      }
    }

    const lines = cleanNodeLabel(rawLabel);
    const maxChars = Math.max(8, ...lines.map((l) => l.length));
    const w = Math.max(108, Math.min(200, maxChars * 7.5 + 24));
    const h = Math.max(44, lines.length * 17 + 18);

    let x = 0;
    let y = 0;
    if (nm[3] !== undefined && nm[4] !== undefined) {
      x = parseFloat(nm[3]) * SCALE;
      y = -parseFloat(nm[4]) * SCALE;
    } else {
      const relMatch = expandedOpts.match(/(right|left|above|below)\s*=\s*(?:[^,]*?of\s+)?([a-zA-Z0-9_-]+)/);
      if (relMatch && nodes.has(relMatch[2])) {
        const anchor = nodes.get(relMatch[2])!;
        const dir = relMatch[1];
        if (dir === 'right') {
          x = anchor.x + GAP_X;
          y = anchor.y;
        } else if (dir === 'left') {
          x = anchor.x - GAP_X;
          y = anchor.y;
        } else if (dir === 'below') {
          x = anchor.x;
          y = anchor.y + GAP_Y;
        } else if (dir === 'above') {
          x = anchor.x;
          y = anchor.y - GAP_Y;
        }
      } else if (nodeOrder.length > 0) {
        const prev = nodes.get(nodeOrder[nodeOrder.length - 1])!;
        x = prev.x + GAP_X;
        y = prev.y;
      }
    }

    const fillM = expandedOpts.match(/fill\s*=\s*([^,\]]+)/);
    const drawM = expandedOpts.match(/draw\s*=\s*([^,\]]+)/);
    const hasDraw = /\bdraw\b/.test(expandedOpts) || Boolean(drawM);
    const rounded = /rounded corners/.test(expandedOpts);
    const isCircle = /\bcircle\b/.test(expandedOpts);

    nodes.set(id, {
      id,
      x,
      y,
      w,
      h,
      label: lines.join('\n'),
      fill: resolveTikzColor(fillM?.[1], hasDraw ? '#f8fafc' : 'transparent'),
      stroke: resolveTikzColor(drawM?.[1], hasDraw ? '#334155' : 'none'),
      rounded,
      shape: isCircle ? 'circle' : hasDraw ? 'rect' : 'plain',
    });
    nodeOrder.push(id);
  }

  // Parse \draw[opts] (a) -- (b);  |  (a) |- (b);  |  (a) -| (b);
  const drawRe = /\\draw\s*(?:\[([^\]]*)\])?\s*\(([^)]+)\)\s*(--|\|-|-\||to(?:\[[^\]]*\])?)\s*(?:node\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}\s*)?\(([^)]+)\)\s*;/g;
  let dm: RegExpExecArray | null;
  while ((dm = drawRe.exec(cleaned)) !== null) {
    let opts = dm[1] ?? '';
    for (const [sName, sBody] of styleDefs) {
      if (new RegExp(`\\b${sName}\\b`).test(opts)) opts += ',' + sBody;
    }
    const from = dm[2].trim();
    const rawMode = dm[3].startsWith('to') ? 'to' : (dm[3] as '--' | '|-' | '-|');
    const nodeOpts = dm[4] ?? '';
    const label = dm[5] ? cleanNodeLabel(dm[5]).join(' ') : undefined;
    const to = dm[6].trim();

    let labelPos: TikzEdge['labelPos'] = 'above';
    if (/below/.test(nodeOpts)) labelPos = 'below';
    else if (/left/.test(nodeOpts)) labelPos = 'left';
    else if (/right/.test(nodeOpts)) labelPos = 'right';

    const drawM = opts.match(/draw\s*=\s*([^,\]]+)/);
    edges.push({
      from,
      to,
      mode: rawMode,
      label,
      labelPos,
      arrowEnd: /->|-\{|Stealth|latex/.test(opts),
      arrowStart: /<-|<->/.test(opts),
      dashed: /dashed|dotted/.test(opts),
      stroke: resolveTikzColor(drawM?.[1], '#334155'),
    });
  }

  if (nodes.size === 0) {
    const fallback = `<div class="ftex-tikz-fallback"><strong>TikZ Vector Graphic</strong><span>Rendered bit-exact in WASM PDF compilation</span></div>`;
    svgCache.set(hash, fallback);
    return fallback;
  }

  // Compute bounding box
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const nd of nodes.values()) {
    minX = Math.min(minX, nd.x - nd.w / 2);
    maxX = Math.max(maxX, nd.x + nd.w / 2);
    minY = Math.min(minY, nd.y - nd.h / 2);
    maxY = Math.max(maxY, nd.y + nd.h / 2);
  }
  const pad = 28;
  const vbX = minX - pad;
  const vbY = minY - pad;
  const vbW = Math.max(240, maxX - minX + pad * 2);
  const vbH = Math.max(100, maxY - minY + pad * 2);

  const markerId = `tikz-arrow-${hash}`;
  const svgParts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vbX.toFixed(1)} ${vbY.toFixed(1)} ${vbW.toFixed(1)} ${vbH.toFixed(1)}" class="ftex-tikz-svg" style="max-width:${Math.min(620, Math.round(vbW * 1.05))}px;width:100%;height:auto;">`,
    `<defs><marker id="${markerId}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M 0 1.2 L 9 5 L 0 8.8 z" fill="#334155"/></marker></defs>`,
  ];

  // Draw edges first (behind nodes)
  for (const e of edges) {
    const a = nodes.get(e.from);
    const b = nodes.get(e.to);
    if (!a || !b) continue;

    let d = '';
    let lx = (a.x + b.x) / 2;
    let ly = (a.y + b.y) / 2;

    if (e.mode === '|-') {
      const startY = b.y > a.y ? a.y + a.h / 2 : a.y - a.h / 2;
      const endX = b.x > a.x ? b.x - b.w / 2 : b.x + b.w / 2;
      d = `M ${a.x} ${startY} L ${a.x} ${b.y} L ${endX} ${b.y}`;
      lx = a.x + (endX - a.x) * 0.45;
      ly = b.y;
    } else if (e.mode === '-|') {
      const startX = b.x > a.x ? a.x + a.w / 2 : a.x - a.w / 2;
      const endY = b.y > a.y ? b.y - b.h / 2 : b.y + b.h / 2;
      d = `M ${startX} ${a.y} L ${b.x} ${a.y} L ${b.x} ${endY}`;
      lx = b.x + (startX - b.x) * 0.35;
      ly = a.y;
    } else {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      let sx = a.x;
      let sy = a.y;
      let ex = b.x;
      let ey = b.y;
      if (Math.abs(dx) >= Math.abs(dy)) {
        sx = dx >= 0 ? a.x + a.w / 2 : a.x - a.w / 2;
        ex = dx >= 0 ? b.x - b.w / 2 : b.x + b.w / 2;
      } else {
        sy = dy >= 0 ? a.y + a.h / 2 : a.y - a.h / 2;
        ey = dy >= 0 ? b.y - b.h / 2 : b.y + b.h / 2;
      }
      d = `M ${sx.toFixed(1)} ${sy.toFixed(1)} L ${ex.toFixed(1)} ${ey.toFixed(1)}`;
      lx = (sx + ex) / 2;
      ly = (sy + ey) / 2;
    }

    const attrs = [
      `d="${d}"`,
      `fill="none"`,
      `stroke="${e.stroke}"`,
      `stroke-width="1.6"`,
      e.dashed ? `stroke-dasharray="4 3"` : '',
      e.arrowEnd ? `marker-end="url(#${markerId})"` : '',
      e.arrowStart ? `marker-start="url(#${markerId})"` : '',
    ]
      .filter(Boolean)
      .join(' ');
    svgParts.push(`<path ${attrs}/>`);

    if (e.label) {
      const dy = e.labelPos === 'below' ? 14 : -7;
      svgParts.push(
        `<text x="${lx.toFixed(1)}" y="${(ly + dy).toFixed(1)}" text-anchor="middle" font-size="10.5" fill="#475569" font-family="ui-sans-serif, system-ui, sans-serif">${escXml(e.label)}</text>`,
      );
    }
  }

  // Draw nodes
  for (const nd of nodes.values()) {
    const x0 = nd.x - nd.w / 2;
    const y0 = nd.y - nd.h / 2;
    if (nd.shape === 'circle') {
      const r = Math.max(nd.w, nd.h) / 2;
      svgParts.push(
        `<circle cx="${nd.x}" cy="${nd.y}" r="${r}" fill="${nd.fill}" stroke="${nd.stroke}" stroke-width="1.6"/>`,
      );
    } else if (nd.shape === 'rect') {
      svgParts.push(
        `<rect x="${x0.toFixed(1)}" y="${y0.toFixed(1)}" width="${nd.w.toFixed(1)}" height="${nd.h.toFixed(1)}" rx="${nd.rounded ? 6 : 2}" fill="${nd.fill}" stroke="${nd.stroke}" stroke-width="1.6"/>`,
      );
    }
    const lines = nd.label.split('\n');
    const startY = nd.y - ((lines.length - 1) * 15) / 2 + 4;
    lines.forEach((line, i) => {
      const isSub = i > 0;
      svgParts.push(
        `<text x="${nd.x.toFixed(1)}" y="${(startY + i * 15).toFixed(1)}" text-anchor="middle" font-size="${isSub ? 10 : 11.5}" font-weight="${isSub ? 400 : 600}" fill="${isSub ? '#475569' : '#0f172a'}" font-family="ui-sans-serif, system-ui, sans-serif">${escXml(line)}</text>`,
      );
    });
  }

  svgParts.push('</svg>');
  const out = svgParts.join('');
  svgCache.set(hash, out);
  return out;
}
