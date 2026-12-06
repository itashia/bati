import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { gitChurn, listFiles, writeOutput } from './files.js';
import type { DependencyGraph } from './deps.js';
import type { TaskResult } from './types.js';

export interface SearchEntry {
  kind: 'file' | 'class' | 'route' | 'endpoint';
  label: string;
  file: string;
  detail?: string;
}

export function hotspots(graph: DependencyGraph, churn: Map<string, number>) {
  return graph.files.map((file) => ({ file: file.path, complexity: file.complexity, churn: churn.get(file.path) ?? 0,
    score: file.complexity * (churn.get(file.path) ?? 0) }))
    .filter((file) => file.score).sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
}

export function fuzzyScore(query: string, value: string) {
  const pattern = query.trim().toLowerCase();
  const text = value.toLowerCase();
  if (!pattern) return 0;
  const direct = text.indexOf(pattern);
  if (direct >= 0) return 1000 - Math.min(800, direct) - Math.min(80, text.length - pattern.length);
  let position = 0;
  let score = 0;
  for (const character of pattern) {
    const found = text.indexOf(character, position);
    if (found < 0) return -1;
    score += found === position ? 10 : 4;
    if (found === 0 || /[\s/_:.\-]/.test(text[found - 1])) score += 12;
    position = found + 1;
  }
  return score;
}

export function fuzzyFind<T>(query: string, entries: T[], label: (entry: T) => string, limit = 100) {
  return entries.map((entry, index) => ({ entry, index, score: fuzzyScore(query, label(entry)) }))
    .filter(({ score }) => score >= 0).sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit).map(({ entry }) => entry);
}

export async function inspectProject(dir: string) {
  const root = path.resolve(dir);
  const [{ scanProject, roleStats }, { analyzeDeps }, { collectRoutes }, { operationsOf }, { loadSpec }] = await Promise.all([
    import('./scan.js'), import('./deps.js'), import('./routes.js'), import('./api.js'), import('./openapi.js')
  ]);
  const [model, graph, routes, files, churn] = await Promise.all([
    scanProject(root), analyzeDeps(root), collectRoutes(root), listFiles(root), gitChurn(root)
  ]);
  const documents = files.filter((file) => /(?:^|\/)[^/]*(?:openapi|swagger)[^/]*\.(?:json|ya?ml)$/i.test(file));
  const endpoints = (await Promise.all(documents.map(async (file): Promise<SearchEntry[]> => {
    try {
      return [...operationsOf(await loadSpec(path.join(root, file))).keys()].map((label) => ({ kind: 'endpoint', label, file }));
    } catch { return []; }
  }))).flat();
  const roles = roleStats(model);
  const entries: SearchEntry[] = [
    ...model.classes.map((item): SearchEntry => ({ kind: 'class', label: item.name, file: item.file,
      detail: [...item.props.map((prop) => prop.name), ...item.methods.map((method) => method.name + '()')].join(' · ') })),
    ...routes.map((item): SearchEntry => ({ kind: 'route', label: `${item.method} ${item.path}`, file: item.controllerFile ?? item.file,
      detail: [item.framework, item.controller, ...item.middleware].filter(Boolean).join(' · ') })),
    ...endpoints,
    ...files.map((file): SearchEntry => ({ kind: 'file', label: file, file }))
  ];
  return { root, files: files.length, roles, classes: model.classes.length, cycles: graph.cycles.length, routes: routes.length,
    endpoints: endpoints.length, hotspots: hotspots(graph, churn), entries };
}

export async function projectDashboard(dir: string): Promise<TaskResult> {
  const { entries, ...data } = await inspectProject(dir);
  return { title: 'Project dashboard', lines: [`${data.files} files · ${data.classes} classes · ${data.cycles} circular groups · ${data.routes} routes`,
    ...data.roles.map(([role, count]) => `${role} ${count}`), ...data.hotspots.slice(0, 5).map((file) => `${file.score}  ${file.file}`)], data };
}

export async function projectSearch(query: string, dir: string): Promise<TaskResult> {
  const { entries } = await inspectProject(dir);
  const matches = fuzzyFind(query, entries, (entry) => `${entry.kind} ${entry.label} ${entry.file}`);
  return { title: 'Project search', lines: matches.map((entry) => `${entry.kind.padEnd(8)} ${entry.label} · ${entry.file}`), data: matches };
}

export const recentStorage = () => path.resolve(process.env.XDG_STATE_HOME || path.join(homedir(), '.local', 'state'), 'bati', 'projects.json');

export async function recentProjects(file = recentStorage()): Promise<string[]> {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'));
    if (Array.isArray(parsed)) return [...new Set(parsed.filter((value): value is string => typeof value === 'string' && path.isAbsolute(value)))].slice(0, 15);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  return [];
}

export async function rememberProject(dir: string, file = recentStorage()) {
  const absolute = path.resolve(dir);
  if (!(await stat(absolute)).isDirectory()) throw new Error(`Not a project directory: ${absolute}`);
  const projects = [absolute, ...(await recentProjects(file)).filter((item) => item !== absolute)].slice(0, 15);
  await writeOutput(file, JSON.stringify(projects, null, 2) + '\n');
  return projects;
}
