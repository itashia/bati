import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { configuredOutput, loadConfig } from './config.js';
import { gitChurn, listFiles, writeOutput } from './files.js';
import { analyzeDeps } from './deps.js';
import type { TaskResult } from './types.js';

const xml = (value: string) => value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]!).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '\ufffd');
const protectedFile = /(?:^|\/)(?:\.env(?:$|\.(?!example$|sample$|template$))|\.npmrc$|\.netrc$|\.git-credentials$|\.ssh\/|\.aws\/|id_(?:rsa|ed25519)|[^/]+\.(?:pem|p12|pfx|key)$)/i;
const manifests = /(?:^|\/)(?:README(?:\.[^/]+)?|package\.json|composer\.json|[jt]sconfig\.json|Cargo\.toml|pyproject\.toml)$/i;
const sourceExtensions = /\.(?:[cm]?[jt]sx?|php|py|rb|go|rs|java|cs|json|ya?ml|toml|mdx?|vue|svelte|sql|prisma|css|scss|html|sh|graphql|gql|twig)$/i;
const weights: Record<string, number> = { route: 9, controller: 8, model: 7, service: 7, config: 6, component: 5, test: 2 };
const cost = (value: string) => Buffer.byteLength(value, 'utf8');

function block(file: string, source: string, format: string) {
  if (format === 'xml') return `<file path="${xml(file)}">\n${xml(source)}\n</file>\n`;
  let length = 2;
  for (const match of source.matchAll(/`+/g)) length = Math.max(length, match[0].length);
  const fence = '`'.repeat(length + 1);
  return `### ${JSON.stringify(file)}\n\n${fence}${path.extname(file).slice(1).replace(/[^a-z0-9]/gi, '')}\n${source}\n${fence}\n\n`;
}

export async function pack(options: { dir: string; budget?: number; format?: string; out?: string; guides?: boolean }): Promise<TaskResult> {
  const root = path.resolve(options.dir);
  const budget = options.budget ?? 48_000;
  const format = options.format ?? 'xml';
  if (!Number.isSafeInteger(budget) || budget <= 0) throw new Error('Budget must be a positive integer');
  if (format !== 'xml' && format !== 'markdown') throw new Error('Format must be xml or markdown');
  const { scanProject, roleStats } = await import('./scan.js');
  const [inventory, model, churn, config, graph] = await Promise.all([listFiles(root), scanProject(root), gitChurn(root), loadConfig(root), analyzeDeps(root)]);
  const output = configuredOutput(root, config, 'pack', format === 'xml' ? 'bati-pack.xml' : 'bati-pack.md', options.out);
  if (options.guides && ['CLAUDE.md', 'AGENTS.md'].some((file) => path.join(root, file) === output)) throw new Error('Pack output must differ from guide paths when generating guides');
  const incoming = new Map(graph.files.map((file) => [file.path, file.importedBy]));
  const roles = new Map(model.files.map((file) => [file.path, file.role]));
  const ranked = inventory.filter((file) => !protectedFile.test(file) && !/(?:^|\/)bati-pack\.(?:xml|md)$/.test(file) && path.resolve(root, file) !== output &&
    (manifests.test(file) || (sourceExtensions.test(file) && !/(?:lock\.json|\.min\.js|\.d\.ts)$/.test(file))))
    .map((file) => ({ file, score: (manifests.test(file) ? 15 : weights[roles.get(file) ?? ''] ?? (/(?:^|\/)(?:index|main|server)\./.test(file) ? 8 : 3)) + 4 * Math.log2(1 + (incoming.get(file) ?? 0)) + Math.log2(1 + (churn.get(file) ?? 0)) }))
    .sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
  const top = format === 'xml' ? '<repository>\n' : '# Repository context\n\n';
  const end = format === 'xml' ? '</repository>\n' : '';
  let tokens = cost(top + end);
  if (tokens > budget) throw new Error('Budget is too small for the output envelope');
  const parts = [top];
  const selected: string[] = [];
  for (const { file } of ranked) {
    const absolute = path.join(root, file);
    if ((await stat(absolute)).size > budget - tokens) continue;
    const source = await readFile(absolute, 'utf8');
    if (source.includes('\ufffd') || source.includes('\0')) continue;
    const entry = block(file, source, format);
    const count = cost(entry);
    if (tokens + count > budget) continue;
    tokens += count;
    parts.push(entry);
    selected.push(file);
  }
  const written = await writeOutput(output, parts.join('') + end);
  const guides: { file: string; created: boolean }[] = [];
  if (options.guides) {
    const guide = [
      '# Project guide',
      '',
      '## Architecture',
      '',
      ...roleStats(model).map(([role, count]) => `- ${count} ${role} files`),
      '',
      '## File roles',
      '',
      ...model.files.filter((file) => !protectedFile.test(file.path)).map((file) => `- ${JSON.stringify(file.path)} · ${file.role}${file.classes.length ? ' · ' + file.classes.join(', ') : ''}`),
      '',
      '## Conventions',
      '',
      ...[...new Set(model.files.map((file) => file.lang))].map((lang) => `- Preserve existing ${lang.toUpperCase()} naming and file organization.`),
      ...inventory.filter((file) => /(?:prettier|eslint|phpstan|pint|tsconfig)/i.test(file) && !protectedFile.test(file)).map((file) => `- Follow the configuration in ${JSON.stringify(file)}.`),
      ''
    ].join('\n');
    for (const file of ['CLAUDE.md', 'AGENTS.md']) {
      const target = path.join(root, file);
      try {
        await writeFile(target, guide, { flag: 'wx' });
        guides.push({ file: target, created: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        guides.push({ file: target, created: false });
      }
    }
  }
  return {
    title: 'Repository packed',
    output: written,
    lines: [`${selected.length} files · ${tokens}/${budget} tokens (conservative UTF-8 byte limit)`, written, ...guides.map((guide) => `${guide.created ? 'Created' : 'Kept existing'} ${guide.file}`)],
    data: { files: selected, budget, tokens, tokenCounting: 'utf8-upper-bound', guides }
  };
}
