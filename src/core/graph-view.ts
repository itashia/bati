import dagre from '@dagrejs/dagre';
import { gradient } from '../theme.js';
import type { DependencyGraph } from './deps.js';

const escape = (text: string) => text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

export async function dependencyGraphic(graph: DependencyGraph, format: string): Promise<string | Buffer> {
  const layout = new dagre.graphlib.Graph();
  layout.setGraph({ rankdir: 'LR', nodesep: 20, ranksep: 100, marginx: 32, marginy: 52 });
  layout.setDefaultEdgeLabel(() => ({}));
  const ids = new Map(graph.files.map((file, index) => [file.path, String(index)]));
  for (const file of graph.files) layout.setNode(ids.get(file.path)!, { width: Math.min(440, Math.max(130, file.path.length * 8 + 30)), height: 38 });
  for (const edge of graph.edges) layout.setEdge(ids.get(edge.from)!, ids.get(edge.to)!);
  dagre.layout(layout);
  const { width, height } = layout.graph();
  const w = Math.max(480, width || 0);
  const h = Math.max(200, height || 0);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="File dependency graph">
<defs><linearGradient id="background"><stop stop-color="#101022"/><stop offset="1" stop-color="#081b21"/></linearGradient><linearGradient id="outline"><stop stop-color="${gradient[0]}"/><stop offset="1" stop-color="${gradient[2]}"/></linearGradient><marker id="arrow" markerWidth="7" markerHeight="7" refX="6" refY="3" orient="auto"><path d="M0 0L6 3L0 6Z" fill="#8098af"/></marker></defs>
<rect width="100%" height="100%" fill="url(#background)"/>
<text x="32" y="30" fill="#eef2ff" font-family="monospace" font-size="16">bati · ${graph.files.length} files · ${graph.edges.length} imports</text>
${graph.edges.map(({ from, to }) => {
    const a = ids.get(from)!;
    const b = ids.get(to)!;
    const points = layout.edge(a, b).points.map(({ x, y }: { x: number; y: number }) => `${x},${y}`).join(' ');
    return `<polyline data-from="${a}" data-to="${b}" points="${points}" fill="none" stroke="#71819c" stroke-width="1.5" marker-end="url(#arrow)"/>`;
  }).join('')}
${graph.files.map((file) => {
    const id = ids.get(file.path)!;
    const { x, y, width, height } = layout.node(id);
    return `<g data-node="${id}" data-label="${escape(file.path)}" tabindex="0" role="button" aria-label="${escape(file.path)}"><title>${escape(file.path)}</title><rect x="${x - width / 2}" y="${y - height / 2}" width="${width}" height="${height}" rx="10" fill="#171c34" stroke="url(#outline)"/><text x="${x}" y="${y + 4}" fill="#f3f5ff" text-anchor="middle" font-family="monospace" font-size="12">${escape(file.path.length > 54 ? '…' + file.path.slice(-53) : file.path)}</text></g>`;
  }).join('')}
</svg>`;
  if (format === 'svg') return svg;
  if (format === 'png') return (await import('./diagram.js')).toPng(svg, Math.min(2, 8192 / Math.max(w, h)));
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>bati · File dependencies</title>
<style>body{margin:0;color:#e5e7eb;background:#090913;font:15px system-ui}header{display:flex;align-items:center;gap:12px;padding:12px}input,button{background:#191930;color:inherit;border:1px solid #7c5cff;border-radius:8px;padding:8px}main{overflow:hidden;height:calc(100vh - 60px);touch-action:none}svg{width:100%;height:100%;cursor:grab}g[data-node]{cursor:pointer;transition:opacity .15s}.dim{opacity:.13}</style>
<header><strong>File dependencies</strong><input aria-label="Search files" placeholder="Search files"><button type="button">Reset view</button></header><main>${svg}</main>
<script>
const svg=document.querySelector('svg'), search=document.querySelector('input');
const nodes=[...svg.querySelectorAll('[data-node]')], edges=[...svg.querySelectorAll('[data-from]')];
const original=svg.getAttribute('viewBox').split(' ').map(Number);
let view=[...original], selected, drag, moved=false;
const update=()=>svg.setAttribute('viewBox',view.join(' '));
function highlight(){
 const query=search.value.toLowerCase(), near=new Set([selected]);
 for(const edge of edges){const {from,to}=edge.dataset;if(from===selected)near.add(to);if(to===selected)near.add(from);}
 const active=new Set(nodes.filter(n=>(!selected||near.has(n.dataset.node))&&n.dataset.label.toLowerCase().includes(query)).map(n=>n.dataset.node));
 for(const n of nodes)n.classList.toggle('dim',!active.has(n.dataset.node));
 for(const e of edges)e.classList.toggle('dim',!active.has(e.dataset.from)||!active.has(e.dataset.to));
}
search.addEventListener('input',()=>{selected=undefined;highlight();});
function select(event){if(moved)return;const node=event.target.closest('[data-node]');selected=node&&node.dataset.node!==selected?node.dataset.node:undefined;highlight();}
svg.addEventListener('click',select);
svg.addEventListener('keydown',event=>{if(['Enter',' '].includes(event.key)){event.preventDefault();moved=false;select(event);}});
function point(event){return new DOMPoint(event.clientX,event.clientY).matrixTransform(svg.getScreenCTM().inverse());}
svg.addEventListener('wheel',event=>{event.preventDefault();const p=point(event),scale=Math.exp(Math.max(-500,Math.min(500,event.deltaY))*.001);if(view[2]*scale<20||view[2]*scale>original[2]*40)return;view=[p.x+(view[0]-p.x)*scale,p.y+(view[1]-p.y)*scale,view[2]*scale,view[3]*scale];update();},{passive:false});
svg.addEventListener('pointerdown',event=>{drag={x:event.clientX,y:event.clientY};moved=false;});
svg.addEventListener('pointermove',event=>{if(!drag||!event.buttons)return;const dx=event.clientX-drag.x,dy=event.clientY-drag.y;if(!moved&&Math.hypot(dx,dy)<4)return;moved=true;svg.setPointerCapture(event.pointerId);const scale=svg.getScreenCTM().a;view[0]-=dx/scale;view[1]-=dy/scale;drag={x:event.clientX,y:event.clientY};update();});
svg.addEventListener('pointerup',()=>{drag=undefined;});
svg.addEventListener('pointercancel',()=>{drag=undefined;});
document.querySelector('button').addEventListener('click',()=>{view=[...original];selected=undefined;search.value='';update();highlight();});
</script></html>`;
}
