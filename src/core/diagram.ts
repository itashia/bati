import dagre from '@dagrejs/dagre';
import { Resvg } from '@resvg/resvg-js';
import type { ClassInfo, Member, ProjectModel } from './types.js';

const KIND_COLOR: Record<string, [string, string]> = {
  class: ['#7C5CFF', '#4F3BD1'],
  interface: ['#00E5C7', '#00A58F'],
  trait: ['#FFB547', '#D98616'],
  enum: ['#FF5CAA', '#C93A80']
};

const CHAR = 7.3;
const HEAD = 44;
const ROW = 19;
const MAX_ROWS = 7;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const sym = (v: string) => (v === 'private' ? '-' : v === 'protected' ? '#' : '+');

const propLine = (p: Member) => `${sym(p.visibility)} ${p.name}${p.type ? ': ' + p.type : ''}`;
const methLine = (m: Member) => `${sym(m.visibility)} ${m.name}(${m.params ?? ''})${m.returns ? ': ' + m.returns : ''}`;

const clip = (s: string, n = 46) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

interface Box {
  c: ClassInfo;
  props: string[];
  methods: string[];
  w: number;
  h: number;
}

const prepare = (c: ClassInfo): Box => {
  const take = (arr: string[]) =>
    arr.length > MAX_ROWS ? [...arr.slice(0, MAX_ROWS), `… +${arr.length - MAX_ROWS} more`] : arr;
  const props = take(c.props.map((p) => clip(propLine(p))));
  const methods = take(c.methods.map((m) => clip(methLine(m))));
  const longest = Math.max(c.name.length + 6, ...props.map((s) => s.length), ...methods.map((s) => s.length));
  const w = Math.max(190, Math.ceil(longest * CHAR + 36));
  const sections = (props.length ? props.length * ROW + 14 : 8) + (methods.length ? methods.length * ROW + 14 : 8);
  return { c, props, methods, w, h: HEAD + sections };
};

const smooth = (pts: Array<{ x: number; y: number }>) => {
  if (pts.length < 2) return '';
  const mid = (a: any, b: any) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  let d = `M${pts[0].x},${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const m = mid(pts[i], pts[i + 1]);
    d += ` L${mid(pts[i - 1], pts[i]).x},${mid(pts[i - 1], pts[i]).y} Q${pts[i].x},${pts[i].y} ${m.x},${m.y}`;
  }
  const last = pts[pts.length - 1];
  return d + ` L${last.x},${last.y}`;
};

export const renderSvg = (model: ProjectModel, maxNodes = 150, label?: string, nodeLabel = 'types'): string => {
  const classes = model.classes.slice(0, maxNodes);
  const ids = new Set(classes.map((c) => c.id));
  const boxes = new Map(classes.map((c) => [c.id, prepare(c)]));
  const g = new dagre.graphlib.Graph({ multigraph: true });
  g.setGraph({ rankdir: 'BT', nodesep: 56, ranksep: 90, marginx: 60, marginy: 90 });
  g.setDefaultEdgeLabel(() => ({}));
  boxes.forEach((b, id) => g.setNode(id, { width: b.w, height: b.h }));
  const edges = model.edges.filter((e) => ids.has(e.from) && ids.has(e.to));
  edges.forEach((e, i) => g.setEdge(e.from, e.to, {}, String(i)));
  dagre.layout(g);
  const graph = g.graph() as any;
  const W = Math.max(640, Math.ceil(graph.width ?? 640));
  const H = Math.max(360, Math.ceil(graph.height ?? 360)) + 40;

  const defs = `
<defs>
<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#090912"/><stop offset="0.6" stop-color="#110d26"/><stop offset="1" stop-color="#0a1620"/></linearGradient>
<radialGradient id="glow1" cx="0.15" cy="0.1" r="0.6"><stop offset="0" stop-color="#7C5CFF" stop-opacity="0.22"/><stop offset="1" stop-color="#7C5CFF" stop-opacity="0"/></radialGradient>
<radialGradient id="glow2" cx="0.9" cy="0.95" r="0.6"><stop offset="0" stop-color="#00E5C7" stop-opacity="0.16"/><stop offset="1" stop-color="#00E5C7" stop-opacity="0"/></radialGradient>
<pattern id="dots" width="26" height="26" patternUnits="userSpaceOnUse"><circle cx="1.5" cy="1.5" r="1.1" fill="#ffffff" fill-opacity="0.07"/></pattern>
<filter id="shadow" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="8" stdDeviation="9" flood-color="#000" flood-opacity="0.55"/></filter>
${Object.entries(KIND_COLOR)
  .map(
    ([k, [a, b]]) =>
      `<linearGradient id="h-${k}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>`
  )
  .join('')}
<marker id="m-extends" viewBox="0 0 14 14" refX="13" refY="7" markerWidth="14" markerHeight="14" orient="auto"><path d="M1 1.5 L13 7 L1 12.5 Z" fill="#0b0b18" stroke="#B9AEFF" stroke-width="1.5" stroke-linejoin="round"/></marker>
<marker id="m-implements" viewBox="0 0 14 14" refX="13" refY="7" markerWidth="14" markerHeight="14" orient="auto"><path d="M1 1.5 L13 7 L1 12.5 Z" fill="#0b0b18" stroke="#5CF2DC" stroke-width="1.5" stroke-linejoin="round"/></marker>
<marker id="m-uses" viewBox="0 0 12 12" refX="11" refY="6" markerWidth="11" markerHeight="11" orient="auto"><path d="M1 1 L11 6 L1 11" fill="none" stroke="#8A93A6" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></marker>
</defs>`;

  const edgeSvg = edges
    .map((e, i) => {
      const pts = (g.edge({ v: e.from, w: e.to, name: String(i) }) as any).points as Array<{ x: number; y: number }>;
      const color = e.kind === 'extends' ? '#B9AEFF' : e.kind === 'implements' ? '#5CF2DC' : '#8A93A6';
      const dash = e.kind === 'extends' ? '' : e.kind === 'implements' ? ' stroke-dasharray="7 5"' : ' stroke-dasharray="2 5"';
      return `<path d="${smooth(pts)}" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round"${dash} marker-end="url(#m-${e.kind})" opacity="0.9"/>`;
    })
    .join('\n');

  const nodeSvg = [...boxes.entries()]
    .map(([id, b]) => {
      const n = g.node(id) as any;
      const x = n.x - b.w / 2;
      const y = n.y - b.h / 2;
      const [accent] = KIND_COLOR[b.c.kind] ?? KIND_COLOR.class;
      let cy = HEAD;
      const propRows = b.props
        .map((t, i) => `<text x="${x + 16}" y="${y + cy + 22 + i * ROW - 6}" class="m">${esc(t)}</text>`)
        .join('');
      cy += b.props.length ? b.props.length * ROW + 14 : 8;
      const sepY = y + cy - 2;
      const methRows = b.methods
        .map((t, i) => `<text x="${x + 16}" y="${y + cy + 22 + i * ROW - 6}" class="m">${esc(t)}</text>`)
        .join('');
      return `<g filter="url(#shadow)">
<rect x="${x}" y="${y}" width="${b.w}" height="${b.h}" rx="14" fill="#13131f" stroke="${accent}" stroke-opacity="0.55" stroke-width="1.4"/>
<path d="M${x},${y + 14} a14,14 0 0 1 14,-14 h${b.w - 28} a14,14 0 0 1 14,14 v${HEAD - 14} h-${b.w} z" fill="url(#h-${b.c.kind})"/>
<text x="${x + 16}" y="${y + 19}" class="k">${esc(label ?? b.c.kind.toUpperCase())}</text>
<text x="${x + 16}" y="${y + 37}" class="t">${esc(b.c.name)}</text>
<line x1="${x + 10}" y1="${sepY}" x2="${x + b.w - 10}" y2="${sepY}" stroke="#ffffff" stroke-opacity="0.09"/>
${propRows}${methRows}
</g>`;
    })
    .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<style>
.t{font:700 15px 'JetBrains Mono','DejaVu Sans Mono',Menlo,Consolas,monospace;fill:#fff}
.k{font:600 9px 'JetBrains Mono','DejaVu Sans Mono',Menlo,Consolas,monospace;fill:#fff;fill-opacity:.7;letter-spacing:1.6px}
.m{font:400 12px 'JetBrains Mono','DejaVu Sans Mono',Menlo,Consolas,monospace;fill:#C9CEDB}
.h{font:700 22px 'JetBrains Mono','DejaVu Sans Mono',Menlo,Consolas,monospace;fill:#fff}
.s{font:400 11px 'JetBrains Mono','DejaVu Sans Mono',Menlo,Consolas,monospace;fill:#8A93A6}
</style>
${defs}
<rect width="100%" height="100%" fill="url(#bg)"/>
<rect width="100%" height="100%" fill="url(#glow1)"/>
<rect width="100%" height="100%" fill="url(#glow2)"/>
<rect width="100%" height="100%" fill="url(#dots)"/>
<text x="40" y="52" class="h">bati</text>
<text x="104" y="52" class="s">${classes.length} ${esc(nodeLabel)} · ${edges.length} relations</text>
${edgeSvg}
${nodeSvg}
</svg>`;
};

export const toPng = (svg: string, scale = 2): Buffer => {
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'zoom', value: scale },
    font: { loadSystemFonts: true, defaultFontFamily: 'DejaVu Sans Mono' }
  });
  return Buffer.from(resvg.render().asPng());
};

const mid = (s: string) => s.replace(/[^A-Za-z0-9_]/g, '_');

export const toMermaid = (model: ProjectModel): string => {
  const idOf = new Map(model.classes.map((c) => [c.id, mid(c.name)]));
  const lines = ['classDiagram'];
  for (const c of model.classes) {
    lines.push(`  class ${mid(c.name)} {`);
    if (c.kind !== 'class') lines.push(`    <<${c.kind}>>`);
    c.props.slice(0, 10).forEach((p) => lines.push(`    ${sym(p.visibility)}${p.name}${p.type ? ' ' + mid(p.type) : ''}`));
    c.methods.slice(0, 10).forEach((m) => lines.push(`    ${sym(m.visibility)}${m.name}()`));
    lines.push('  }');
  }
  for (const e of model.edges) {
    const a = idOf.get(e.from);
    const b = idOf.get(e.to);
    if (!a || !b) continue;
    if (e.kind === 'extends') lines.push(`  ${b} <|-- ${a}`);
    else if (e.kind === 'implements') lines.push(`  ${b} <|.. ${a}`);
    else lines.push(`  ${a} --> ${b}`);
  }
  return lines.join('\n');
};
