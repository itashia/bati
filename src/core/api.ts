import http from 'node:http';
import path from 'node:path';
import { watchFile, unwatchFile } from 'node:fs';
import { configuredOutput, loadConfig } from './config.js';
import { writeOutput } from './files.js';
import { loadSpec } from './openapi.js';
import type { TaskResult } from './types.js';

type Spec = Record<string, any>;
const methods = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace'];
const owns = (object: Spec, key: string) => Object.prototype.hasOwnProperty.call(object, key);

export const operationsOf = (spec: Spec) => new Map(
  Object.entries<Spec>(spec.paths ?? {}).flatMap(([route, item]) =>
    methods.filter((method) => item?.[method]).map((method) =>
      [`${method.toUpperCase()} ${route}`, { route, method, operation: item[method] as Spec, item }] as const))
);

export function resolveRef(value: any, spec: Spec) {
  const visited = new Set<string>();
  while (typeof value?.$ref === 'string') {
    const ref: string = value.$ref;
    if (!ref.startsWith('#/') || visited.has(ref)) return {};
    visited.add(ref);
    value = ref.slice(2).split('/').reduce((entry, segment) => {
      const key = decodeURIComponent(segment).replace(/~1/g, '/').replace(/~0/g, '~');
      return entry && owns(entry, key) ? entry[key] : undefined;
    }, spec);
  }
  return value ?? {};
}

export interface ApiChange {
  operation: string;
  breaking: boolean;
  message: string;
}

export function compareSpecs(previous: Spec, next: Spec): ApiChange[] {
  const oldOps = operationsOf(previous);
  const newOps = operationsOf(next);
  const changes: ApiChange[] = [];
  for (const [operation, oldItem] of oldOps) {
    const add = (breaking: boolean, message: string) => changes.push({ operation, breaking, message });
    const newItem = newOps.get(operation);
    if (!newItem) {
      add(true, 'Operation removed');
      continue;
    }
    const seen = new WeakMap<object, WeakSet<object>>();
    const compareSchema = (oldValue: unknown, newValue: unknown, label: string, input: boolean) => {
      const a = resolveRef(oldValue, previous);
      const b = resolveRef(newValue, next);
      if (typeof a !== 'object' || typeof b !== 'object') {
        if (a !== b) add(input ? b === false : a === false, `${label} changed boolean schema`);
        return;
      }
      const visited = seen.get(a) ?? new WeakSet<object>();
      if (visited.has(b)) return;
      visited.add(b);
      seen.set(a, visited);
      const oldTypes = new Set([a.type].flat().filter(Boolean));
      const newTypes = new Set([b.type].flat().filter(Boolean));
      if (a.nullable) oldTypes.add('null');
      if (b.nullable) newTypes.add('null');
      const subset = (left: Set<unknown>, right: Set<unknown>) => !right.size || (left.size > 0 && [...left].every((type) => right.has(type) || type === 'integer' && right.has('number')));
      if (!(subset(oldTypes, newTypes) && subset(newTypes, oldTypes))) add(input ? !subset(oldTypes, newTypes) : !subset(newTypes, oldTypes), `${label} changed type`);
      const allowed = (schema: Spec): string[] | undefined => schema.enum?.map((value: unknown) => JSON.stringify(value)) ?? (owns(schema, 'const') ? [JSON.stringify(schema.const)] : undefined);
      const oldValues = allowed(a);
      const newValues = allowed(b);
      const fits = (x?: string[], y?: string[]) => !y || !!x?.every((entry) => y.includes(entry));
      if (!(fits(oldValues, newValues) && fits(newValues, oldValues))) add(input ? !fits(oldValues, newValues) : !fits(newValues, oldValues), `${label} changed allowed values`);
      for (const [field, direction] of Object.entries({ minimum: 1, maximum: -1, minLength: 1, maxLength: -1, minItems: 1, maxItems: -1 })) {
        if (a[field] === b[field]) continue;
        const oldBound = a[field] ?? (direction === 1 ? -Infinity : Infinity);
        const newBound = b[field] ?? (direction === 1 ? -Infinity : Infinity);
        const narrowed = (newBound - oldBound) * direction > 0;
        add(input ? narrowed : !narrowed, `${label} changed ${field}`);
      }
      for (const field of ['pattern', 'format', 'oneOf', 'allOf', 'anyOf', 'additionalProperties']) {
        if (JSON.stringify(a[field]) !== JSON.stringify(b[field])) add(true, `${label} changed ${field}`);
      }
      if (a.items && b.items) compareSchema(a.items, b.items, `${label} items`, input);
      const oldProperties = a.properties ?? {};
      const newProperties = b.properties ?? {};
      const oldRequired = new Set(a.required ?? []);
      const newRequired = new Set(b.required ?? []);
      for (const key of new Set([...Object.keys(oldProperties), ...Object.keys(newProperties)])) {
        const name = `${label}.${key}`;
        if (!owns(newProperties, key)) add(!input || b.additionalProperties === false, `${name} removed`);
        else if (!owns(oldProperties, key)) add(input && newRequired.has(key), `${name} added`);
        else {
          if (oldRequired.has(key) !== newRequired.has(key)) add(input ? newRequired.has(key) : oldRequired.has(key), `${name} changed required status`);
          compareSchema(oldProperties[key], newProperties[key], name, input);
        }
      }
    };
    const params = (entry: typeof oldItem, spec: Spec) => new Map(
      [...(entry.item.parameters ?? []), ...(entry.operation.parameters ?? [])].map((param) => {
        const value = resolveRef(param, spec);
        return [`${value.in} ${value.name}`, value] as const;
      }));
    const oldParams = params(oldItem, previous);
    const newParams = params(newItem, next);
    for (const [key, param] of newParams) {
      const oldParam = oldParams.get(key);
      if (!oldParam) add(!!param.required, `Parameter ${key} added`);
      else {
        if (!!oldParam.required !== !!param.required) add(!!param.required, `Parameter ${key} changed required status`);
        compareSchema(oldParam.schema, param.schema, `Parameter ${key}`, true);
      }
    }
    for (const key of oldParams.keys()) if (!newParams.has(key)) add(key.startsWith('path '), `Parameter ${key} removed`);
    const content = (a: Spec, b: Spec, label: string, input: boolean) => {
      const oldContent = a.content ?? {};
      const newContent = b.content ?? {};
      for (const mime of new Set([...Object.keys(oldContent), ...Object.keys(newContent)])) {
        if (!owns(newContent, mime)) add(true, `${label} removed media type ${mime}`);
        else if (!owns(oldContent, mime)) add(false, `${label} added media type ${mime}`);
        else compareSchema(oldContent[mime].schema, newContent[mime].schema, `${label} ${mime}`, input);
      }
    };
    const oldBody = resolveRef(oldItem.operation.requestBody, previous);
    const newBody = resolveRef(newItem.operation.requestBody, next);
    if (!!oldBody.required !== !!newBody.required) add(!!newBody.required, 'Request body changed required status');
    content(oldBody, newBody, 'Request body', true);
    const oldResponses = oldItem.operation.responses ?? {};
    const newResponses = newItem.operation.responses ?? {};
    for (const status of new Set([...Object.keys(oldResponses), ...Object.keys(newResponses)])) {
      if (!owns(newResponses, status)) add(status.startsWith('2') || status === 'default', `Response ${status} removed`);
      else if (!owns(oldResponses, status)) add(false, `Response ${status} added`);
      else content(resolveRef(oldResponses[status], previous), resolveRef(newResponses[status], next), `Response ${status}`, false);
    }
    const oldSecurity = oldItem.operation.security ?? previous.security ?? [];
    const newSecurity = newItem.operation.security ?? next.security ?? [];
    const alternatives = (security: Spec[]) => security.length ? security : [{}];
    const canUse = (before: Spec, after: Spec) => Object.entries(after).every(([scheme, scopes]) => owns(before, scheme) && scopes.every((scope: string) => before[scheme].includes(scope)));
    if (JSON.stringify(oldSecurity) !== JSON.stringify(newSecurity)) add(
      alternatives(oldSecurity).some((before) => !alternatives(newSecurity).some((after) => canUse(before, after))), 'Security requirements changed');
  }
  for (const operation of newOps.keys()) if (!oldOps.has(operation)) changes.push({ operation, breaking: false, message: 'Operation added' });
  return changes;
}

export async function apiDiff(options: { old: string; next: string; out?: string; format?: string }): Promise<TaskResult> {
  const [old, next] = await Promise.all([loadSpec(options.old), loadSpec(options.next)]);
  const changes = compareSpecs(old, next);
  const breaking = changes.filter((change) => change.breaking).length;
  const format = options.format ?? (options.out?.endsWith('.json') ? 'json' : 'markdown');
  if (format !== 'markdown' && format !== 'json') throw new Error('Report format must be markdown or json');
  const summary = `${breaking} breaking · ${changes.length - breaking} non-breaking`;
  const lines = changes.map((item) => `- **${item.breaking ? 'Breaking' : 'Non-breaking'}** ${item.operation.replace(/[\x00-\x1f<>]/g, '')} · ${item.message.replace(/[\x00-\x1f<>]/g, '')}`);
  const data = { breaking, nonBreaking: changes.length - breaking, changes };
  const report = format === 'json' ? JSON.stringify(data, null, 2) : ['# OpenAPI diff', '', summary, '', ...lines].join('\n');
  const config = await loadConfig();
  const output = options.out || config.outputs['api-diff'] ? await writeOutput(configuredOutput('.', config, 'api-diff', 'bati-api-diff.md', options.out), report + '\n') : undefined;
  return { title: 'OpenAPI diff', lines: [summary, ...(format === 'json' ? [report] : lines), ...(output ? [output] : [])], data, output, exitCode: breaking ? 1 : 0 };
}

export function exampleValue(schema: any, spec: Spec, field = '', depth = 0): unknown {
  if (depth > 8) return null;
  const value = resolveRef(schema, spec);
  if (owns(value, 'example')) return value.example;
  if (value.examples?.length) return value.examples[0];
  if (owns(value, 'default')) return value.default;
  if (owns(value, 'const')) return value.const;
  if (value.enum?.length) return value.enum[0];
  if (value.oneOf?.length || value.anyOf?.length) return exampleValue((value.oneOf ?? value.anyOf)[0], spec, field, depth + 1);
  if (value.allOf?.length) return Object.assign({}, ...value.allOf.map((item: unknown) => exampleValue(item, spec, field, depth + 1)));
  const type = Array.isArray(value.type) ? value.type.find((type: string) => type !== 'null') : value.type;
  if (type === 'object' || value.properties) return Object.fromEntries(Object.entries(value.properties ?? {}).map(([key, child]) => [key, exampleValue(child, spec, key, depth + 1)]));
  if (type === 'array') return Array.from({ length: Math.min(20, value.maxItems ?? Infinity, Math.max(1, value.minItems ?? 0)) }, () => exampleValue(value.items, spec, field, depth + 1));
  if (type === 'integer' || type === 'number') return Math.min(value.maximum ?? Infinity, Math.max(value.minimum ?? -Infinity, 42));
  if (type === 'boolean') return true;
  if (type === 'null') return null;
  const known: Record<string, string> = {
    email: 'alex.rivera@example.test', uuid: 'b6f424fd-1214-4f82-83f9-d7af25a0415a', date: '2025-03-14',
    'date-time': '2025-03-14T10:00:00Z', uri: 'https://example.test/profile', url: 'https://example.test/profile',
    name: 'Alex Rivera', firstname: 'Alex', lastname: 'Rivera', city: 'Portland', phone: '+1-202-555-0142', id: 'user_42'
  };
  const sample = known[value.format] ?? known[field.toLowerCase().replace(/_/g, '')] ?? (field ? `Example ${field}` : 'Example value');
  return sample.padEnd(Math.min(1000, value.minLength ?? 0), 'x').slice(0, value.maxLength);
}

const regexEscape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function mockResponses(spec: Spec) {
  const routes = [...operationsOf(spec).values()].sort((a, b) => Number(a.route.includes('{')) - Number(b.route.includes('{')) || b.route.length - a.route.length).map((route) => ({
    ...route, pattern: new RegExp('^' + route.route.split(/(\{[^}]+\})/).map((part) => part.startsWith('{') ? '[^/]+' : regexEscape(part)).join('') + '/?$')
  }));
  return { count: routes.length, respond(method: string | undefined, target: string, requested = '') {
    try {
      const url = new URL(target, 'http://localhost');
      const route = routes.find((entry) => entry.method.toUpperCase() === method && entry.pattern.test(url.pathname));
      if (!route) {
        return { status: 404, mime: 'application/json', payload: JSON.stringify({ error: 'Route not found' }) };
      }
      const responses = route.operation.responses ?? {};
      const key = owns(responses, requested) && /^\d{3}$/.test(requested) ? requested : Object.keys(responses).sort().find((status) => /^2/.test(status)) ?? 'default';
      const status = /^\d{3}$/.test(key) ? Number(key) : 200;
      const body = resolveRef(responses[key], spec).content ?? {};
      const mime = Object.keys(body).find((type) => type.includes('json')) ?? Object.keys(body)[0];
      if (!mime || status === 204 || status === 304 || method === 'HEAD') return { status };
      const media = body[mime];
      const example = Object.values<Spec>(media.examples ?? {})[0];
      const value = media.example ?? (example ? resolveRef(example, spec).value : undefined) ?? exampleValue(media.schema, spec);
      return { status, mime, payload: mime.includes('json') || typeof value !== 'string' ? JSON.stringify(value) : value };
    } catch {
      return { status: 500 };
    }
  } };
}

export async function startMock(options: { spec: string; port?: number; signal?: AbortSignal }): Promise<{ result: TaskResult; close: () => void }> {
  const spec = await loadSpec(options.spec);
  const port = options.port ?? 4010;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Port must be an integer from 0 to 65535');
  const mock = mockResponses(spec);
  const server = http.createServer((request, response) => {
    const status = request.headers['x-mock-status'];
    const { status: code, mime, payload } = mock.respond(request.method, request.url ?? '/', typeof status === 'string' ? status : undefined);
    response.writeHead(code, mime ? { 'content-type': mime } : {}).end(payload);
  });
  const close = () => { server.close(); server.closeAllConnections(); };
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  if (options.signal?.aborted) close();
  else if (options.signal) {
    options.signal.addEventListener('abort', close, { once: true });
    server.once('close', () => options.signal?.removeEventListener('abort', close));
  }
  const address = server.address();
  const url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : port}`;
  return { result: { title: 'Mock server running', lines: [url, `${mock.count} operations`], data: { url, operations: mock.count } }, close };
}

export function watchSpec(file: string, run: () => Promise<TaskResult>, onResult: (result: TaskResult) => void, signal?: AbortSignal) {
  if (/^https?:\/\//i.test(file)) throw new Error('Watch mode requires a local specification');
  const absolute = path.resolve(file);
  let running = false;
  let pending = false;
  const update = async () => {
    pending = true;
    if (running) return;
    running = true;
    try {
      while (pending && !signal?.aborted) {
        pending = false;
        try { onResult(await run()); }
        catch (error) { onResult({ title: 'Regeneration failed', lines: [String(error)], exitCode: 1 }); }
      }
    } finally { running = false; }
  };
  const close = () => unwatchFile(absolute, update);
  if (!signal?.aborted) {
    watchFile(absolute, { interval: 400 }, update);
    signal?.addEventListener('abort', close, { once: true });
  }
  return close;
}
