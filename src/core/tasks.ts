import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { configuredOutput, loadConfig } from './config.js';
import { writeOutput } from './files.js';
import type { TaskResult } from './types.js';

const write = (file: string, data: string | Buffer) => {
  const abs = path.resolve(file);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, data);
  return abs;
};

export const apiGen = async (o: { spec: string; root?: string; out?: string; typesOnly?: boolean; baseUrl?: string; zod?: boolean; query?: boolean; split?: boolean }): Promise<TaskResult> => {
  const { generate, loadSpec } = await import('./openapi.js');
  const spec = await loadSpec(o.spec);
  const r = await generate(spec, { ...o, baseUrl: o.baseUrl || undefined });
  const target = configuredOutput(o.root ?? '.', await loadConfig(o.root), 'api', o.split ? 'api' : 'api.ts', o.out);
  if (o.split && /\.[cm]?tsx?$/.test(target)) throw new Error('Split output requires a directory');
  const files = o.split
    ? await Promise.all(Object.entries(r.parts).filter(([name]) => name !== 'index.ts')
        .map(([name, code]) => writeOutput(path.join(target, name), code)))
    : [];
  const file = o.split
    ? await writeOutput(path.join(target, 'index.ts'), r.parts['index.ts'])
    : await writeOutput(target, r.code);
  files.push(file);
  return {
    title: 'API generated',
    output: file,
    data: { files, schemas: r.schemas, operations: r.operations },
    lines: [`${r.schemas} schemas`, `${r.operations} operations`, `${(r.code.length / 1024).toFixed(1)} KB`, `→ ${file}`]
  };
};

export const apiProbe = async (o: { base: string; routes: string; root?: string; out?: string; headers?: string[]; offline?: boolean; typesOnly?: boolean }): Promise<TaskResult> => {
  const [{ probe }, { generate }] = await Promise.all([import('./probe.js'), import('./openapi.js')]);
  const { spec, results } = await probe({ base: o.base, routes: o.routes, headers: o.headers, offline: o.offline });
  const r = await generate(spec, { typesOnly: o.typesOnly, baseUrl: o.base });
  const file = write(configuredOutput(o.root ?? '.', await loadConfig(o.root), 'api', 'api.ts', o.out), r.code);
  return {
    title: 'API probed',
    output: file,
    lines: [...results.map((x) => `${x.status.padEnd(8)}${x.route}`), `→ ${file}`]
  };
};

export const fmt = async (o: { paths: string[]; check?: boolean }): Promise<TaskResult> => {
  const { formatPaths } = await import('./format.js');
  const r = await formatPaths(o.paths, { check: o.check });
  const rel = (f: string) => path.relative(process.cwd(), f);
  return {
    exitCode: r.failed.length || (o.check && r.changed.length) ? 1 : 0,
    data: r,
    title: o.check ? 'Format check' : 'Formatted',
    lines: [
      `${r.changed.length} ${o.check ? 'need formatting' : 'rewritten'} · ${r.unchanged} already clean · ${r.failed.length} failed`,
      ...r.changed.slice(0, 40).map((f) => `✎ ${rel(f)}`),
      ...r.failed.slice(0, 10).map((f) => `✗ ${rel(f.file)} — ${f.error}`)
    ]
  };
};

export const classes = async (o: { dir: string; format: string; out?: string; filter?: string }): Promise<TaskResult> => {
  const [{ filterModel, scanProject }, { renderSvg, toMermaid, toPng }] = await Promise.all([import('./scan.js'), import('./diagram.js')]);
  const model = filterModel(await scanProject(o.dir), o.filter);
  const fmtName = o.format.toLowerCase();
  if (!['png', 'svg', 'mermaid', 'json'].includes(fmtName)) throw new Error(`Unknown diagram format: ${fmtName}`);
  if (!model.classes.length) return { title: 'Classes', lines: ['No classes found'], data: { classes: [], edges: [] } };
  const out = configuredOutput(o.dir, await loadConfig(o.dir), 'classes', `bati-classes.${fmtName === 'mermaid' ? 'mmd' : fmtName}`, o.out);
  let file: string;
  if (fmtName === 'mermaid') file = write(out, toMermaid(model));
  else if (fmtName === 'json') file = write(out, JSON.stringify({ classes: model.classes, edges: model.edges }, null, 2));
  else {
    const svg = renderSvg(model);
    file = write(out, fmtName === 'png' ? toPng(svg) : svg);
  }
  return {
    title: 'Class map',
    output: file,
    data: { classes: model.classes, edges: model.edges },
    lines: [`${model.classes.length} types · ${model.edges.length} relations`, `→ ${file}`]
  };
};

export const projectSummary = async (dir: string) => {
  const { scanProject, roleStats } = await import('./scan.js');
  const model = await scanProject(dir);
  return { model, roles: roleStats(model) };
};
