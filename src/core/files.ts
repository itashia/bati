import { execFile } from 'node:child_process';
import { readFile, stat, mkdir, rename, writeFile, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import fg from 'fast-glob';
import { loadConfig } from './config.js';

const makeIgnore = createRequire(import.meta.url)('ignore') as typeof import('ignore').default;
export const runGit = promisify(execFile);

export async function listFiles(dir: string, patterns: string | string[] = '**/*', includeIgnored = false) {
  const root = path.resolve(dir);
  if (!(await stat(root)).isDirectory()) throw new Error(`Not a directory: ${root}`);
  const config = await loadConfig(root);
  const excludes = ['**/node_modules/**', '**/vendor/**', '**/.git/**', '**/.next/**', '**/dist/**', '**/coverage/**', '**/build/**', '**/storage/**', ...config.ignore];
  const options = { cwd: root, dot: true, followSymbolicLinks: false, ignore: excludes };
  const entries = (await fg(patterns, options)).sort();
  if (includeIgnored) return entries;
  const rules = new Map<string, ReturnType<typeof makeIgnore>>();
  for (const file of await fg('**/.gitignore', options)) {
    const parent = path.posix.dirname(file);
    rules.set(parent === '.' ? '' : parent, makeIgnore().add(await readFile(path.join(root, file), 'utf8')));
  }
  return entries.filter((file) => {
    const parts = file.split('/');
    for (let depth = 1; depth <= parts.length; depth++) {
      let ignored = false;
      for (let parent = 0; parent < depth; parent++) {
        const match = rules.get(parts.slice(0, parent).join('/'))?.test(
          parts.slice(parent, depth).join('/') + (depth === parts.length ? '' : '/')
        );
        if (match?.ignored || match?.unignored) ignored = match.ignored;
      }
      if (ignored) return false;
    }
    return true;
  });
}

export async function gitChurn(root: string) {
  const counts = new Map<string, number>();
  try {
    const { stdout } = await runGit('git', ['log', '-n', '500', '--format=', '--name-only', '-z', '--relative', '--', '.'], { cwd: root, maxBuffer: 32 * 1024 * 1024 });
    for (const item of stdout.split('\0')) {
      const file = item.replace(/^\n+/, '');
      if (file) counts.set(file, (counts.get(file) ?? 0) + 1);
    }
  } catch (error) {
    if (!(error as Error).message.includes('not a git repository') && !(error as Error).message.includes('does not have any commits') && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return counts;
}

export async function writeOutput(file: string, data: string | Buffer, mode?: number) {
  const target = path.resolve(file);
  await mkdir(path.dirname(target), { recursive: true });
  const temp = path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.tmp`);
  try {
    await writeFile(temp, data, { flag: 'wx', mode });
    await rename(temp, target);
  } finally {
    await rm(temp, { force: true });
  }
  return target;
}
