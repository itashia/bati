import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { readFileSync, watch } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { filterModel, roleStats, scanProject } from './scan.js';
import { toMermaid } from './diagram.js';
import { loadSpec } from './openapi.js';
import { loadConfig } from './config.js';
import { listFiles, runGit } from './files.js';
import type { DependencyGraph } from './deps.js';
import type { ClassInfo, ProjectModel } from './types.js';

const packageVersion = () => {
  for (const relative of ['../package.json', '../../package.json']) {
    try {
      const file = new URL(relative, import.meta.url);
      const manifest = JSON.parse(readFileSync(file, 'utf8'));
      if (manifest.name === 'bati' && typeof manifest.version === 'string') return manifest.version;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  throw new Error('Unable to locate the bati package version');
};

const text = (v: unknown) => ({ content: [{ type: 'text' as const, text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }] });

const brief = (c: ClassInfo) => ({
  name: c.name,
  kind: c.kind,
  file: c.file,
  extends: c.extends,
  implements: c.implements,
  traits: c.traits
});

const full = (c: ClassInfo) => ({
  ...brief(c),
  props: c.props.map((p) => `${p.visibility}${p.static ? ' static' : ''} ${p.name}${p.type ? ': ' + p.type : ''}`),
  methods: c.methods.map((m) => `${m.visibility}${m.static ? ' static' : ''} ${m.name}(${m.params ?? ''})${m.returns ? ': ' + m.returns : ''}`)
});

function cached<T>(load: () => Promise<T>) {
  let pending: Promise<T> | undefined;
  return {
    clear() { pending = undefined; },
    get() {
      if (!pending) {
        const current = load().catch((error) => { if (pending === current) pending = undefined; throw error; });
        pending = current;
      }
      return pending;
    }
  };
}

export function changeImpact(graph: DependencyGraph, files: string[]) {
  const reverse = new Map<string, string[]>();
  for (const edge of graph.edges) {
    const source = reverse.get(edge.to) ?? [];
    source.push(edge.from);
    reverse.set(edge.to, source);
  }
  const queue = files.map((file) => ({ file, distance: 0 }));
  const seen = new Set(files);
  for (let index = 0; index < queue.length; index++) {
    const from = queue[index];
    for (const file of reverse.get(from.file) ?? []) if (!seen.has(file)) {
      seen.add(file);
      queue.push({ file, distance: from.distance + 1 });
    }
  }
  return queue.slice(files.length);
}

export async function createMcp(dir: string) {
  const root = path.resolve(dir);
  const scan = cached<ProjectModel>(() => scanProject(root));
  const dependencies = cached(async () => (await import('./deps.js')).analyzeDeps(root));
  const routes = cached(async () => (await import('./routes.js')).collectRoutes(root));
  const schema = cached(async () => (await import('./db.js')).collectSchema(root));
  const inventory = cached(() => listFiles(root));
  const model = (refresh = false) => {
    if (refresh) scan.clear();
    return scan.get();
  };
  const server = new McpServer({ name: 'bati', version: packageVersion() });

  server.tool('project_overview', 'High level overview of the project: languages, file roles, counts and top level folders', { refresh: z.boolean().optional() }, async ({ refresh }) => {
    const m = await model(refresh);
    const dirs = new Map<string, number>();
    for (const f of m.files) {
      const top = f.path.includes('/') ? f.path.split('/')[0] : '.';
      dirs.set(top, (dirs.get(top) ?? 0) + 1);
    }
    return text({
      root: m.root,
      files: m.files.length,
      classes: m.classes.length,
      lines: m.files.reduce((a, f) => a + f.lines, 0),
      roles: Object.fromEntries(roleStats(m)),
      folders: Object.fromEntries([...dirs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25))
    });
  });

  server.tool(
    'list_files',
    'List project files with their inferred role (controller, model, service, component...) and the classes they define',
    { role: z.string().optional(), language: z.enum(['ts', 'js', 'php']).optional(), query: z.string().optional(), limit: z.number().int().positive().optional() },
    async ({ role, language, query, limit }) => {
      const m = await model();
      const q = query?.toLowerCase();
      const rows = m.files
        .filter((f) => (!role || f.role === role) && (!language || f.lang === language) && (!q || f.path.toLowerCase().includes(q) || f.classes.some((c) => c.toLowerCase().includes(q))))
        .slice(0, limit ?? 100)
        .map((f) => ({ path: f.path, role: f.role, lines: f.lines, classes: f.classes }));
      return text(rows);
    }
  );

  server.tool('get_class', 'Full structure of a class, interface, trait or enum: members, parents, children and dependencies', { name: z.string() }, async ({ name }) => {
    const m = await model();
    const c = m.classes.find((x) => x.name === name) ?? m.classes.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!c) return text(`No class named ${name}`);
    const byId = new Map(m.classes.map((x) => [x.id, x]));
    const out = m.edges.filter((e) => e.from === c.id).map((e) => ({ kind: e.kind, target: byId.get(e.to)?.name }));
    const inc = m.edges.filter((e) => e.to === c.id).map((e) => ({ kind: e.kind, source: byId.get(e.from)?.name }));
    return text({ ...full(c), dependsOn: out, usedBy: inc });
  });

  server.tool('find_related', 'Neighbourhood of a class in the dependency graph up to a given depth', { name: z.string(), depth: z.number().int().min(1).max(4).optional() }, async ({ name, depth }) => {
    const m = await model();
    const start = m.classes.find((x) => x.name === name);
    if (!start) return text(`No class named ${name}`);
    const seen = new Set([start.id]);
    let frontier = [start.id];
    for (let i = 0; i < (depth ?? 1); i++) {
      const next: string[] = [];
      for (const e of m.edges) {
        if (frontier.includes(e.from) && !seen.has(e.to)) (seen.add(e.to), next.push(e.to));
        if (frontier.includes(e.to) && !seen.has(e.from)) (seen.add(e.from), next.push(e.from));
      }
      frontier = next;
    }
    return text(m.classes.filter((c) => seen.has(c.id)).map(brief));
  });

  server.tool('class_diagram', 'Mermaid class diagram for the whole project or for classes matching a query and their direct neighbours', { query: z.string().optional() }, async ({ query }) => {
    const m = await model();
    return text(toMermaid(filterModel(m, query)));
  });

  server.tool('file_outline', 'Role, size and class outline of a single file, optionally with its source', { path: z.string(), include_source: z.boolean().optional() }, async ({ path: p, include_source }) => {
    const m = await model();
    const f = m.files.find((x) => x.path === p);
    if (!f) return text(`Unknown file ${p}`);
    const cs = m.classes.filter((c) => c.file === p).map(full);
    return text({ ...f, outline: cs, source: include_source ? readFileSync(path.join(root, p), 'utf8') : undefined });
  });

  server.tool('api_endpoints', 'Summarise the endpoints of an OpenAPI document (path or URL)', { spec: z.string() }, async ({ spec }) => {
    const s = await loadSpec(spec);
    const rows: string[] = [];
    for (const [p, item] of Object.entries<any>(s.paths ?? {})) {
      for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
        if (item[method]) rows.push(`${method.toUpperCase()} ${p}${item[method].summary ? ' — ' + item[method].summary : ''}`);
      }
    }
    return text(rows);
  });

  const targets = async (target: string) => {
    const relative = path.relative(root, path.resolve(root, target)).split(path.sep).join('/');
    const graph = await dependencies.get();
    if (graph.files.some((file) => file.path === relative)) return [relative];
    return [...new Set((await model()).classes.filter((info) => info.name.toLowerCase() === target.toLowerCase()).map((info) => info.file))];
  };
  server.tool('find_usages', 'Find file imports and class references for a file or class', { target: z.string().min(1) }, async ({ target }) => {
    const files = await targets(target);
    const graph = await dependencies.get();
    const m = await model();
    const classes = new Map(m.classes.map((item) => [item.id, item]));
    const references = m.edges.filter((edge) => files.includes(classes.get(edge.to)!.file) &&
      (target.toLowerCase() === classes.get(edge.to)!.name.toLowerCase() || files.includes(target)))
      .map((edge) => ({ from: brief(classes.get(edge.from)!), target: brief(classes.get(edge.to)!), kind: edge.kind }));
    return text({ files, imports: graph.edges.filter((edge) => files.includes(edge.to)), references });
  });
  server.tool('impact_of_change', 'Find all direct and transitive dependents of a file or class', { target: z.string().min(1) }, async ({ target }) => {
    const files = await targets(target);
    return text({ files, dependents: changeImpact(await dependencies.get(), files) });
  });
  server.tool('list_routes', 'List supported framework routes', { query: z.string().optional(), limit: z.number().int().min(1).max(1000).optional() }, async ({ query, limit }) => {
    const q = query?.toLowerCase();
    return text((await routes.get()).filter((route) => !q || `${route.method} ${route.path} ${route.framework} ${route.controller ?? ''}`.toLowerCase().includes(q)).slice(0, limit ?? 100));
  });
  server.tool('explain_route', 'Get a route, middleware, controller location and inferred request and response shapes', { path: z.string(), method: z.string().optional() }, async (input) =>
    text((await routes.get()).filter((route) => route.path === input.path && (!input.method || route.method === input.method.toUpperCase()))));
  server.tool('db_schema', 'Get inferred database tables, columns and keys', { table: z.string().optional() }, async ({ table }) => {
    const data = await schema.get();
    return text({ ...data, tables: data.tables.filter((item) => !table || item.name.toLowerCase() === table.toLowerCase()) });
  });
  server.tool('diff_summary', 'Summarize unstaged and staged Git changes by file', { staged: z.boolean().optional() }, async ({ staged }) => {
    const status = await runGit('git', ['status', '--short', '--untracked-files=normal', '--', '.'], { cwd: root });
    const diff = await runGit('git', ['diff', ...(staged ? ['--cached'] : []), '--stat', '--', '.'], { cwd: root, maxBuffer: 8 * 1024 * 1024 });
    return text({ staged: !!staged, status: status.stdout.trimEnd(), summary: diff.stdout.trimEnd() });
  });
  const resourceUri = (file: string) => `bati://outline/${Buffer.from(file, 'utf8').toString('base64url')}`;
  server.registerResource('file-outline', new ResourceTemplate('bati://outline/{id}', {
    list: async () => ({ resources: (await inventory.get()).map((file) => ({ uri: resourceUri(file), name: file, mimeType: 'application/json' })) })
  }), { mimeType: 'application/json', description: 'File metadata and declared class members' }, async (uri, { id }) => {
    if (typeof id !== 'string') throw new Error('Invalid outline URI');
    const file = Buffer.from(id, 'base64url').toString('utf8');
    if (uri.href !== resourceUri(file) || !(await inventory.get()).includes(file)) throw new Error('Unknown file outline');
    const m = await model();
    const record = m.files.find((item) => item.path === file);
    const metadata = await stat(path.join(root, file));
    return { contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify({
      path: file, size: metadata.size, ...record, classes: m.classes.filter((item) => item.file === file).map(full)
    }) }] };
  });

  const config = await loadConfig(root);
  for (const tool of config.plugins.flatMap((plugin) => plugin.mcpTools ?? [])) {
    server.tool(tool.name, tool.description, tool.input, async (args) => text(await tool.run({ root }, args)));
  }

  return { server, invalidate() {
    for (const cache of [scan, dependencies, routes, schema, inventory]) cache.clear();
    server.sendResourceListChanged();
  } };
}

export const startMcp = async (dir: string, watchChanges = false) => {
  const { server, invalidate } = await createMcp(dir);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  if (!watchChanges) return;
  let timer: NodeJS.Timeout | undefined;
  const watcher = watch(path.resolve(dir), { recursive: true, persistent: false }, (_, file) => {
    if (file && /(?:^|[\\/])(?:node_modules|vendor|\.git|dist|\.next|storage|coverage)(?:[\\/]|$)/.test(file)) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(invalidate, 120);
    timer.unref();
  });
  watcher.on('error', (error) => process.stderr.write(`bati MCP watch: ${error.message}\n`));
  process.stdin.once('end', () => { watcher.close(); if (timer) clearTimeout(timer); });
};

export { mcpConfig } from './mcp-install.js';
