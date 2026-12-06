import { readFile } from 'node:fs/promises';
import { zodSource, querySource } from './api-generate.js';
import YAML from 'yaml';
import { formatSource } from './format.js';

type S = any;

const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace'];

const words = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[^A-Za-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
const pascal = (s: string) => {
  const r = words(s).map((w) => w[0].toUpperCase() + w.slice(1)).join('');
  return /^\d/.test(r) ? '_' + r : r || 'Unnamed';
};
const camel = (s: string) => {
  const p = pascal(s);
  return p[0].toLowerCase() + p.slice(1);
};
const isIdent = (s: string) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(s);
const key = (s: string) => (isIdent(s) ? s : JSON.stringify(s));

export const loadSpec = async (src: string): Promise<S> => {
  const remote = /^https?:\/\//i.test(src);
  const response = remote ? await fetch(src, { signal: AbortSignal.timeout(15000) }) : undefined;
  if (response && !response.ok) throw new Error(`OpenAPI request failed with HTTP ${response.status}`);
  const text = response ? await response.text() : await readFile(src, 'utf8');
  const spec = YAML.parse(text);
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new Error('Expected an OpenAPI document');
  if (spec.swagger) throw new Error('Swagger 2.0 is not supported, convert the document to OpenAPI 3.x');
  if (typeof spec.openapi !== 'string' || !/^3\.\d+\.\d+(?:[-+].*)?$/.test(spec.openapi)) throw new Error('Expected an OpenAPI 3.x document');
  return spec;
};

export interface GenOptions {
  typesOnly?: boolean;
  baseUrl?: string;
  zod?: boolean;
  query?: boolean;
}

export interface GenResult {
  code: string;
  parts: Record<string, string>;
  operations: number;
  schemas: number;
}

export const generate = async (spec: S, opts: GenOptions = {}): Promise<GenResult> => {
  if (spec.swagger) throw new Error('Swagger 2.0 is not supported, convert the document to OpenAPI 3.x');
  const deref = (o: S): S => {
    let cur = o;
    let guard = 0;
    while (cur && cur.$ref && guard++ < 20) {
      const parts = String(cur.$ref).replace(/^#\//, '').split('/').map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
      cur = parts.reduce((acc: S, p) => acc?.[p], spec);
    }
    return cur;
  };

  const schemas = spec.components?.schemas ?? {};
  const declared = new Set(['Client', 'ClientOptions', 'CallArgs', 'ApiError', 'AbortSignal', 'Blob', 'RequestInit', 'Response', 'BodyInit', 'FormData', 'URLSearchParams', 'URL', 'Array', 'Record']);
  const schemaNames = new Map<string, string>();
  for (const name of Object.keys(schemas)) {
    const base = pascal(name);
    let unique = base;
    let suffix = 2;
    while (declared.has(unique)) unique = base + suffix++;
    declared.add(unique);
    schemaNames.set(name, unique);
  }
  const ts = (s: S, indent = 0): string => {
    if (!s) return 'unknown';
    if (s.$ref) {
      const match = String(s.$ref).match(/^#\/components\/schemas\/([^/]+)$/);
      const name = match && decodeURIComponent(match[1]).replace(/~1/g, '/').replace(/~0/g, '~');
      return (name ? schemaNames.get(name) ?? 'unknown' : 'unknown') + (s.nullable ? ' | null' : '');
    }
    const nullable = s.nullable === true ? ' | null' : '';
    const pad = '  '.repeat(indent + 1);
    const end = '  '.repeat(indent);
    if (s.allOf) return s.allOf.map((x: S) => wrapU(ts(x, indent))).join(' & ') + nullable;
    if (s.oneOf || s.anyOf) return (s.oneOf || s.anyOf).map((x: S) => ts(x, indent)).join(' | ') + nullable;
    if (s.enum) return s.enum.map((v: any) => JSON.stringify(v)).join(' | ') + nullable;
    if (s.const !== undefined) return JSON.stringify(s.const) + nullable;
    if (Array.isArray(s.type)) return s.type.map((t: string) => ts({ ...s, type: t }, indent)).join(' | ');
    switch (s.type) {
      case 'string':
        return (s.format === 'binary' ? 'Blob' : 'string') + nullable;
      case 'integer':
      case 'number':
        return 'number' + nullable;
      case 'boolean':
        return 'boolean' + nullable;
      case 'null':
        return 'null';
      case 'array':
        return `Array<${ts(s.items, indent)}>${nullable}`;
    }
    if (s.properties || s.additionalProperties || s.type === 'object') {
      const req = new Set<string>(s.required || []);
      const props = Object.entries<S>(s.properties || {}).map(
        ([k, v]) => `${pad}${key(k)}${req.has(k) ? '' : '?'}: ${ts(v, indent + 1)};`
      );
      if (s.additionalProperties) {
        const ap = s.additionalProperties === true ? 'unknown' : ts(s.additionalProperties, indent + 1);
        if (!props.length) return `Record<string, ${ap}>${nullable}`;
        props.push(`${pad}[key: string]: ${ap} | undefined;`);
      }
      if (!props.length) return `Record<string, unknown>${nullable}`;
      return `{\n${props.join('\n')}\n${end}}${nullable}`;
    }
    return 'unknown' + nullable;
  };
  const wrapU = (t: string) => (t.includes(' | ') && !t.startsWith('{') ? `(${t})` : t);

  const out: string[] = [];
  for (const [name, schema] of Object.entries<S>(schemas)) {
    const t = ts(schema);
    out.push(`export type ${schemaNames.get(name)} = ${t};`);
  }

  const used = new Set<string>(['constructor', 'defaultBaseUrl', 'createClient']);
  if (opts.query && opts.typesOnly) throw new Error('Query hooks require the generated client');
  const unique = (n: string) => {
    let c = n;
    let i = 2;
    while (used.has(c) || declared.has(pascal(c) + 'Args') || declared.has(pascal(c) + 'Response')) c = n + i++;
    used.add(c);
    declared.add(pascal(c) + 'Args');
    declared.add(pascal(c) + 'Response');
    return c;
  };

  const ops: Array<{ name: string; method: string; path: string; hasArgs: boolean; argsOptional: boolean }> = [];
  for (const [p, item] of Object.entries<S>(spec.paths ?? {})) {
    for (const method of METHODS) {
      const op = item?.[method];
      if (!op) continue;
      const base = op.operationId
        ? camel(op.operationId)
        : camel(
            method +
              ' ' +
              p
                .split('/')
                .filter(Boolean)
                .map((seg) => (seg.startsWith('{') ? 'by ' + seg.slice(1, -1) : seg))
                .join(' ')
          );
      const name = unique(base);
      const P = pascal(name);
      const params = [...(item.parameters ?? []), ...(op.parameters ?? [])].map(deref).filter(Boolean);
      const group = (where: string) => params.filter((x) => x.in === where);
      const objOf = (list: S[]) =>
        `{\n${list
          .map((x) => `    ${key(x.name)}${x.required || x.in === 'path' ? '' : '?'}: ${ts(x.schema ?? {}, 1)};`)
          .join('\n')}\n  }`;
      const fields: string[] = [];
      const pathP = group('path');
      const queryP = group('query');
      const headerP = group('header');
      if (pathP.length) fields.push(`  path: ${objOf(pathP)};`);
      if (queryP.length) fields.push(`  query${queryP.some((x) => x.required) ? '' : '?'}: ${objOf(queryP)};`);
      if (headerP.length) fields.push(`  headers${headerP.some((x) => x.required) ? '' : '?'}: ${objOf(headerP)};`);
      const rb = deref(op.requestBody);
      let bodyRequired = false;
      if (rb?.content) {
        const ct = rb.content['application/json'] ? 'application/json' : Object.keys(rb.content)[0];
        const bs = rb.content[ct]?.schema;
        bodyRequired = !!rb.required;
        fields.push(`  body${bodyRequired ? '' : '?'}: ${bs ? ts(bs, 1) : 'unknown'};`);
      }
      fields.push('  signal?: AbortSignal;');
      const required = pathP.length > 0 || queryP.some((x) => x.required) || headerP.some((x) => x.required) || bodyRequired;
      out.push(`export interface ${P}Args {\n${fields.join('\n')}\n}`);
      const responses = op.responses ?? {};
      const okKey = Object.keys(responses).sort().find((k) => /^2/.test(k)) ?? (responses.default ? 'default' : undefined);
      const rs = okKey ? deref(responses[okKey]) : undefined;
      const rcontent = rs?.content;
      const rschema = rcontent ? (rcontent['application/json'] ?? rcontent[Object.keys(rcontent)[0]])?.schema : undefined;
      out.push(`export type ${P}Response = ${rschema ? ts(rschema) : okKey && !rcontent ? 'void' : 'unknown'};`);
      ops.push({ name, method: method.toUpperCase(), path: p, hasArgs: true, argsOptional: !required });
    }
  }

  const types = out.splice(0).join('\n\n');
  const typeImports = ops.flatMap((op) => [pascal(op.name) + 'Args', pascal(op.name) + 'Response']);
  if (!opts.typesOnly && ops.length) {
    const baseUrl = opts.baseUrl ?? spec.servers?.[0]?.url ?? '';
    out.push(`export const defaultBaseUrl = ${JSON.stringify(baseUrl)};

export class ApiError<T = unknown> extends Error {
  constructor(
    public status: number,
    public statusText: string,
    public data: T,
    public url: string
  ) {
    super(\`\${status} \${statusText}\`);
    this.name = 'ApiError';
  }
}

export interface ClientOptions {
  baseUrl?: string;
  headers?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>);
  fetch?: typeof fetch;
}

interface CallArgs {
  path?: Record<string, unknown>;
  query?: Record<string, unknown>;
  headers?: Record<string, unknown>;
  body?: unknown;
  signal?: AbortSignal;
}

export function createClient(options: ClientOptions = {}) {
  const doFetch = options.fetch ?? fetch;
  const base = (options.baseUrl ?? defaultBaseUrl).replace(/\\/$/, '');

  const call = async <R>(method: string, template: string, args: CallArgs = {}): Promise<R> => {
    const resolved = template.replace(/\\{([^}]+)\\}/g, (_, k: string) => encodeURIComponent(String(args.path?.[k])));
    const browserOrigin = typeof location === 'object' ? location.origin : undefined;
    const url = new URL(base + resolved, browserOrigin);
    for (const [k, v] of Object.entries(args.query ?? {})) {
      if (v === undefined || v === null) continue;
      if (Array.isArray(v)) v.forEach((x) => url.searchParams.append(k, String(x)));
      else url.searchParams.set(k, String(v));
    }
    const base_headers = typeof options.headers === 'function' ? await options.headers() : (options.headers ?? {});
    const headers: Record<string, string> = { Accept: 'application/json', ...base_headers };
    for (const [k, v] of Object.entries(args.headers ?? {})) if (v !== undefined) headers[k] = String(v);
    let body: BodyInit | undefined;
    if (args.body !== undefined) {
      const b = args.body;
      if (b instanceof FormData || b instanceof Blob || b instanceof URLSearchParams || typeof b === 'string') body = b as BodyInit;
      else {
        body = JSON.stringify(b);
        headers['Content-Type'] = 'application/json';
      }
    }
    const res = await doFetch(url.toString(), { method, headers, body, signal: args.signal });
    const ct = res.headers.get('content-type') ?? '';
    const data = res.status === 204 ? undefined : ct.includes('json') ? await res.json().catch(() => undefined) : await res.text();
    if (!res.ok) throw new ApiError(res.status, res.statusText, data, url.toString());
    return data as R;
  };

  return {
${ops
  .map((o) => {
    const P = pascal(o.name);
    return `    ${o.name}: (args${o.argsOptional ? '?' : ''}: ${P}Args) => call<${P}Response>(${JSON.stringify(o.method)}, ${JSON.stringify(o.path)}, args as CallArgs),`;
  })
  .join('\n')}
  };
}

export type Client = ReturnType<typeof createClient>;`);
  }

  const client = out.join('\n\n');
  const zod = opts.zod ? zodSource(spec) : '';
  const queries = opts.query && ops.length ? querySource(ops.map((op) => ({ ...op, argsType: pascal(op.name) + 'Args' }))) : '';
  const zodImport = "import { z } from 'zod';";
  const queryImport = "import { useQuery, useMutation } from '@tanstack/react-query';";
  const files: Record<string, string> = { 'types.ts': types };
  if (client) files['client.ts'] = `import type { ${typeImports.join(', ')} } from './types.js';\n\n${client}`;
  if (zod) files['schemas.ts'] = zodImport + '\n\n' + zod;
  if (queries) files['query.ts'] = `${queryImport}\nimport type { Client } from './client.js';\nimport type { ${ops.map((op) => pascal(op.name) + 'Args').join(', ')} } from './types.js';\n\n${queries}`;
  files['index.ts'] = Object.keys(files).map((file) => `export * from './${file.replace(/\.ts$/, '.js')}';`).join('\n');
  const [code, ...parts] = await Promise.all([
    formatSource([zod && zodImport, queries && queryImport, types, client, zod, queries].filter(Boolean).join('\n\n') + '\n', 'api.ts'),
    ...Object.entries(files).map(async ([name, text]) => [name, await formatSource(text, name)] as const)
  ]);
  return { code, parts: Object.fromEntries(parts), operations: ops.length, schemas: Object.keys(schemas).length };
};
