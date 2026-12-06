import { readFileSync } from 'node:fs';

type S = any;

export interface RouteDef {
  method: string;
  path: string;
}

const normalize = (p: string) => '/' + p.replace(/^https?:\/\/[^/]+/, '').replace(/[?#].*$/, '').replace(/:(\w+)/g, '{$1}').replace(/^\/+/, '');

export const parseRoutes = (text: string, base?: string): RouteDef[] => {
  const out: RouteDef[] = [];
  const push = (method: string, p: string) => {
    let path = p;
    if (base && path.startsWith(base)) path = path.slice(base.length);
    out.push({ method: method.toUpperCase(), path: normalize(path) });
  };
  try {
    const j = JSON.parse(text);
    const list = Array.isArray(j) ? j : Array.isArray(j.routes) ? j.routes : j.paths ? Object.keys(j.paths) : [];
    for (const r of list) {
      if (typeof r === 'string') {
        const m = r.match(/^(GET|POST|PUT|PATCH|DELETE)\s+(.+)$/i);
        m ? push(m[1], m[2]) : push('GET', r);
      } else if (r?.path || r?.url || r?.uri) push(r.method ?? (Array.isArray(r.methods) ? r.methods[0] : 'GET'), r.path ?? r.url ?? r.uri);
    }
    return dedupe(out);
  } catch {}
  if (/<loc>/i.test(text)) {
    for (const m of text.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)) push('GET', m[1]);
    return dedupe(out);
  }
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const m = t.match(/^(GET|POST|PUT|PATCH|DELETE)\s+(\S+)/i);
    m ? push(m[1], m[2]) : push('GET', t.split(/\s+/)[0]);
  }
  return dedupe(out);
};

const dedupe = (r: RouteDef[]) => [...new Map(r.map((x) => [x.method + x.path, x])).values()];

const merge = (a: S, b: S): S => {
  if (!a) return b;
  if (!b) return a;
  if (a.type === 'null' && b.type !== 'null') return { ...b, nullable: true };
  if (b.type === 'null' && a.type !== 'null') return { ...a, nullable: true };
  if (a.type === 'object' && b.type === 'object') {
    const props: Record<string, S> = { ...a.properties };
    for (const k of Object.keys(b.properties)) props[k] = props[k] ? merge(props[k], b.properties[k]) : b.properties[k];
    const ra = new Set<string>(a.required);
    return { type: 'object', properties: props, required: (b.required as string[]).filter((k) => ra.has(k)) };
  }
  if (a.type === 'array' && b.type === 'array') return { type: 'array', items: merge(a.items, b.items) };
  if (a.type === b.type) return a;
  if ((a.type === 'integer' && b.type === 'number') || (a.type === 'number' && b.type === 'integer')) return { type: 'number' };
  return { oneOf: [a, b] };
};

export const infer = (v: any): S => {
  if (v === null) return { type: 'null' };
  if (Array.isArray(v)) return { type: 'array', items: v.length ? v.map(infer).reduce(merge) : {} };
  switch (typeof v) {
    case 'string':
      return { type: 'string' };
    case 'number':
      return { type: Number.isInteger(v) ? 'integer' : 'number' };
    case 'boolean':
      return { type: 'boolean' };
    case 'object':
      return { type: 'object', properties: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, infer(x)])), required: Object.keys(v) };
  }
  return {};
};

export interface ProbeResult {
  spec: S;
  results: Array<{ route: string; status: string }>;
}

export const probe = async (opts: { base: string; routes: string; headers?: string[]; offline?: boolean }): Promise<ProbeResult> => {
  const base = opts.base.replace(/\/$/, '');
  const defs = parseRoutes(readFileSync(opts.routes, 'utf8'), base);
  const headers: Record<string, string> = { Accept: 'application/json' };
  for (const h of opts.headers ?? []) {
    const i = h.indexOf(':');
    if (i > 0) headers[h.slice(0, i).trim()] = h.slice(i + 1).trim();
  }
  const paths: Record<string, S> = {};
  const results: ProbeResult['results'] = [];
  for (const d of defs) {
    const paramNames = [...d.path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
    const op: S = {
      responses: { '200': { description: 'OK' } },
      parameters: paramNames.map((name) => ({ name, in: 'path', required: true, schema: { type: 'string' } }))
    };
    let status = 'skipped';
    if (d.method === 'GET' && !opts.offline) {
      try {
        const url = base + d.path.replace(/\{[^}]+\}/g, '1');
        const res = await fetch(url, { headers, signal: AbortSignal.timeout(12000) });
        status = String(res.status);
        if (res.ok && (res.headers.get('content-type') ?? '').includes('json')) {
          op.responses['200'].content = { 'application/json': { schema: infer(await res.json()) } };
        }
      } catch (e: any) {
        status = 'error';
      }
    } else if (d.method !== 'GET') {
      op.requestBody = { content: { 'application/json': { schema: {} } } };
    }
    (paths[d.path] ??= {})[d.method.toLowerCase()] = op;
    results.push({ route: `${d.method} ${d.path}`, status });
  }
  return { spec: { openapi: '3.0.3', info: { title: 'bati-probe', version: '0.0.0' }, servers: [{ url: base }], paths }, results };
};
