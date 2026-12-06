import fg from 'fast-glob';
import * as prettier from 'prettier';
import { createRequire } from 'node:module';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from './config.js';
import { IGNORE } from './scan.js';

const require = createRequire(import.meta.url);
const phpPlugin = require.resolve('@prettier/plugin-php');

const GLOB = '**/*.{ts,tsx,js,jsx,mjs,cjs,json,css,scss,less,md,yml,yaml,html,vue,php}';

export interface FormatReport {
  changed: string[];
  unchanged: number;
  failed: Array<{ file: string; error: string }>;
}

export const formatSource = async (code: string, filepath: string): Promise<string> => {
  const config = (await prettier.resolveConfig(filepath)) ?? {};
  const isPhp = filepath.endsWith('.php');
  return prettier.format(code, {
    singleQuote: true,
    printWidth: 100,
    ...config,
    filepath,
    plugins: isPhp ? [phpPlugin] : (config.plugins as any)
  });
};

export const formatPaths = async (
  targets: string[],
  opts: { check?: boolean; onFile?: (file: string, changed: boolean) => void } = {}
): Promise<FormatReport> => {
  const report: FormatReport = { changed: [], unchanged: 0, failed: [] };
  const files: string[] = [];
  for (const t of targets.length ? targets : ['.']) {
    const abs = path.resolve(t);
    if (statSync(abs).isFile()) files.push(abs);
    else {
      const config = await loadConfig(abs);
      const found = await fg(GLOB, { cwd: abs, followSymbolicLinks: false, ignore: [...IGNORE, ...config.ignore, '**/package-lock.json', '**/composer.lock'], absolute: true });
      files.push(...found);
    }
  }
  for (const file of files) {
    try {
      const src = readFileSync(file, 'utf8');
      const out = await formatSource(src, file);
      const changed = out !== src;
      if (changed) {
        report.changed.push(file);
        if (!opts.check) writeFileSync(file, out);
      } else report.unchanged++;
      opts.onFile?.(file, changed);
    } catch (e: any) {
      report.failed.push({ file, error: String(e?.message ?? e).split('\n')[0] });
    }
  }
  return report;
};
