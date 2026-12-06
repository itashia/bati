import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import path from 'node:path';
import { configuredOutput, loadConfig } from './config.js';
import { gitChurn, listFiles, writeOutput } from './files.js';
import { hotspots } from './dashboard.js';
import type { TaskResult } from './types.js';

type Severity = 'error' | 'warning' | 'notice';
export interface Finding {
  severity: Severity;
  rule: string;
  message: string;
  file?: string;
  line?: number;
}

const execute = promisify(execFile);
const signatures: [string, RegExp][] = [
  ['Private key', /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/],
  ['AWS access key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,255}|github_pat_[A-Za-z0-9_]{40,255})\b/],
  ['Slack token', /\bxox[baprs]-[A-Za-z0-9-]{15,}\b/],
  ['Stripe live key', /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/],
  ['Google API key', /\bAIza[A-Za-z0-9_-]{35}\b/],
  ['OpenAI API key', /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}\b/],
  ['Connection string with credentials', /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s:/]+:[^\s@]+@[^\s/'"]+/i]
];

export function scanSecrets(source: string, file: string): Finding[] {
  return source.split(/\r?\n/).flatMap((line, index) => {
    const matches = signatures.filter(([, pattern]) => pattern.test(line)).map(([rule]) => rule);
    const assignment = line.match(/\b([\w-]*(?:secret|token|password|api[_-]?key|private[_-]?key)[\w-]*)\s*['"]?\s*[:=]\s*(?:"([^"]+)"|'([^']+)'|([^\s,;]+))/i);
    const value = assignment && (assignment[2] ?? assignment[3] ?? assignment[4]);
    if (value && value.length >= 16 && /[a-z]/i.test(value) && /\d/.test(value) && new Set(value).size >= 9 &&
      !/^(?:test|sample|example|dummy|placeholder|your[_-]|process\.env|\$|\{|<)/i.test(value) && !matches.length) matches.push('Possible hardcoded credential');
    return matches.map((rule): Finding => ({ severity: rule.startsWith('Possible') ? 'warning' : 'error', rule, message: `${rule} detected`, file, line: index + 1 }));
  });
}

export function parseEnv(source: string) {
  const values = new Map<string, { value: string; line: number }>();
  const entries = /^(?:\s*export\s+|[ \t]*)([A-Za-z_][\w.]*)[ \t]*=[ \t]*(?:"((?:\\.|[^"\\])*)"|'([^']*)'|([^\r\n#]*))/gm;
  const lines = source.split(/\r?\n/);
  let index = 0;
  let offset = 0;
  for (const match of source.matchAll(entries)) {
    while (index < lines.length - 1 && offset + lines[index].length + 1 <= match.index!) {
      offset += lines[index].length + (source[offset + lines[index].length] === '\r' ? 2 : 1);
      index++;
    }
    values.set(match[1], { value: match[2] ?? match[3] ?? match[4]?.trim() ?? '', line: index + 1 });
  }
  return values;
}

export function typedEnv(keys: ReturnType<typeof parseEnv>) {
  const validators = [...keys].sort(([a], [b]) => a.localeCompare(b)).map(([key, { value }]) => {
    const type = /^(?:true|false)$/i.test(value)
      ? "z.enum(['true', 'false']).transform((value) => value === 'true')"
      : /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)
        ? "z.string().regex(/^-?(?:0|[1-9]\\d*)(?:\\.\\d+)?$/).transform(Number)"
        : /^https?:\/\//i.test(value) ? 'z.string().url()' : 'z.string().min(1)';
    return `  [${JSON.stringify(key)}]: ${type},`;
  });
  return ["import { z } from 'zod';", '', 'export const envSchema = z.object({', ...validators, '});',
    '', 'export type Env = z.infer<typeof envSchema>;', ''].join('\n');
}

interface DependencyReport {
  manager: string;
  operation: 'audit' | 'outdated';
  status: 'ok' | 'unavailable' | 'skipped';
  findings: Array<{ name: string; severity?: string; current?: string; latest?: string }>;
}

function dependencyResults(manager: string, operation: DependencyReport['operation'], json: Record<string, any>): DependencyReport['findings'] {
  if (manager === 'npm' && operation === 'audit') return Object.entries<any>(json.vulnerabilities ?? {}).map(([name, value]) => ({ name, severity: String(value.severity ?? 'unknown') }));
  if (manager === 'composer' && operation === 'audit') return Object.entries<any>(json.advisories ?? {}).flatMap(([name, values]) =>
    (Array.isArray(values) ? values : Object.values(values)).map((value: any) => ({ name, severity: String(value.severity ?? 'unknown') })));
  if (manager === 'composer') return (json.installed ?? []).map((value: any) => ({ name: String(value.name), current: value.version, latest: value.latest }));
  return Object.entries<any>(json).map(([name, value]) => ({ name, current: value.current, latest: value.latest ?? value.wanted }));
}

async function dependencyReport(root: string, manager: string, operation: DependencyReport['operation'], enabled: boolean): Promise<DependencyReport> {
  const empty = { manager, operation, status: 'skipped' as DependencyReport['status'], findings: [] };
  if (!enabled) return empty;
  let output: string;
  const args = manager === 'npm'
    ? [operation, '--json', '--ignore-scripts', '--no-fund', '--fetch-retries=0', '--fetch-timeout=10000']
    : [operation, '--format=json', '--no-interaction', '--no-plugins', '--no-scripts'];
  try {
    ({ stdout: output } = await execute(manager, args, { cwd: root, timeout: 20_000, maxBuffer: 8 * 1024 * 1024 }));
  } catch (error) {
    output = (error as { stdout?: string }).stdout ?? '';
  }
  try {
    const json = JSON.parse(output);
    if (!json || json.error || (operation === 'audit' && manager === 'npm' && !json.vulnerabilities)) return { ...empty, status: 'unavailable' };
    return { ...empty, status: 'ok', findings: dependencyResults(manager, operation, json) };
  } catch {
    return { ...empty, status: 'unavailable' };
  }
}

const optionalText = async (file: string) => {
  try { return await readFile(file, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
};

export async function doctor(options: { dir: string; out?: string; envSchema?: boolean; offline?: boolean; check?: boolean }): Promise<TaskResult> {
  const root = path.resolve(options.dir);
  const { analyzeDeps } = await import('./deps.js');
  const [inventory, graph, churn, config, envSource, sampleSource, manifests] = await Promise.all([
    listFiles(root), analyzeDeps(root), gitChurn(root), loadConfig(root), optionalText(path.join(root, '.env')), optionalText(path.join(root, '.env.example')),
    listFiles(root, ['package.json', 'composer.json'], true)
  ]);
  const knownText = /(?:\.(?:[cm]?[jt]sx?|php|py|rb|sh|ya?ml|toml|json|xml|md|ini|conf|properties|pem|key|sql)$|(?:^|\/)\.(?:env(?:\.[\w.-]+)?|npmrc|netrc)$)/i;
  const secrets: Finding[] = [];
  for (const file of inventory) {
    if (!knownText.test(file) || /(?:lock\.json|(?:^|\/)bati-pack\.)/.test(file)) continue;
    const target = path.join(root, file);
    if ((await stat(target)).size > 1024 * 1024) continue;
    const text = await readFile(target, 'utf8');
    if (!text.includes('\0')) secrets.push(...scanSecrets(text, file));
  }
  const actual = parseEnv(envSource ?? '');
  const sample = parseEnv(sampleSource ?? '');
  const missing = envSource === undefined ? [] : [...sample.keys()].filter((key) => !actual.has(key));
  const undocumented = [...actual.keys()].filter((key) => !sample.has(key));
  const env = { missing, undocumented, hasEnv: envSource !== undefined, hasExample: sampleSource !== undefined };
  const reports = await Promise.all(manifests.flatMap((file) => {
    const manager = file === 'package.json' ? 'npm' : 'composer';
    return [dependencyReport(root, manager, 'audit', !options.offline), dependencyReport(root, manager, 'outdated', !options.offline)];
  }));
  const hotspotRows = hotspots(graph, churn);
  const findings = [
    ...secrets,
    ...missing.map((name): Finding => ({ severity: 'warning', rule: 'env-missing', message: `Missing environment variable ${name}`, file: '.env.example', line: sample.get(name)?.line })),
    ...undocumented.map((name): Finding => ({ severity: 'notice', rule: 'env-undocumented', message: `Undocumented environment variable ${name}`, file: '.env', line: actual.get(name)?.line })),
    ...graph.cycles.map((group): Finding => ({ severity: 'warning', rule: 'dependency-cycle', message: `Circular imports among ${group.join(', ')}`, file: group[0] })),
    ...reports.flatMap((report) => report.findings.map((item): Finding => ({
      severity: report.operation === 'audit' && /^(critical|high)$/i.test(item.severity ?? '') ? 'error' : report.operation === 'audit' ? 'warning' : 'notice',
      rule: `${report.manager}-${report.operation}`, message: `${item.name} · ${item.severity ?? [item.current, item.latest].filter(Boolean).join(' → ')}`,
      file: report.manager === 'npm' ? 'package.json' : 'composer.json'
    })))
  ];
  const score = Math.max(0, 100 - findings.reduce((sum, item) => sum + (item.severity === 'error' ? 12 : item.severity === 'warning' ? 4 : 1), 0));
  const incomplete = reports.some((report) => report.status === 'unavailable');
  const output = options.envSchema || options.out ? await writeOutput(configuredOutput(root, config, 'env', 'bati-env.ts', options.out), typedEnv(sample)) : undefined;
  return { title: 'Project health', output, exitCode: options.check && findings.some((item) => item.severity === 'error') ? 1 : options.check && incomplete ? 2 : 0,
    lines: [`Health score ${score}/100${incomplete ? ' · dependency data incomplete' : ''}`, ...findings.map((finding) =>
      `${finding.severity.toUpperCase()} ${finding.file ?? ''}${finding.line ? ':' + finding.line : ''} ${finding.message}`),
      ...reports.map((report) => `${report.manager} ${report.operation} · ${report.status} · ${report.findings.length} findings`),
      ...hotspotRows.slice(0, 10).map((item) => `Hotspot ${item.score} · ${item.file} · ${item.churn} changes × ${item.complexity} complexity`),
      ...(output ? [output] : [])], data: { score, findings, env, dependencies: reports, hotspots: hotspotRows } };
}
