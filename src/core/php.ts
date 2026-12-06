import { readFile } from 'node:fs/promises';
import path from 'node:path';
import PhpParser from 'php-parser';

export type PhpNode = Record<string, any>;
const parser = new (PhpParser as any)({ parser: { suppressErrors: true }, ast: { withPositions: true } });

export const parsePhpSource = (source: string, file: string): PhpNode => parser.parseCode(source, file);

export function* walkPhp(node: unknown): Generator<PhpNode> {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) yield* walkPhp(child);
    return;
  }
  const value = node as PhpNode;
  if (typeof value.kind !== 'string') return;
  yield value;
  for (const [key, child] of Object.entries(value)) if (key !== 'loc') yield* walkPhp(child);
}

export const phpName = (node: any): string => typeof node === 'string' ? node : node?.name ? phpName(node.name) : '';
export const phpString = (node: PhpNode | undefined): string | undefined => node?.kind === 'string' ? node.value : undefined;

export async function phpResolver(root: string, files: Set<string>) {
  let manifest: Record<string, any> = {};
  try {
    manifest = JSON.parse(await readFile(path.join(root, 'composer.json'), 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const mappings = Object.entries<string | string[]>({
    'App\\': 'app',
    ...manifest.autoload?.['psr-4'],
    ...manifest['autoload-dev']?.['psr-4']
  }).sort(([a], [b]) => b.length - a.length);
  return (name: string) => {
    const qualified = name.replace(/^\\/, '');
    for (const [prefix, targets] of mappings) {
      if (!qualified.startsWith(prefix)) continue;
      for (const target of Array.isArray(targets) ? targets : [targets]) {
        const candidate = path.posix.normalize(path.posix.join(target, qualified.slice(prefix.length).replaceAll('\\', '/') + '.php'));
        if (files.has(candidate)) return candidate;
      }
    }
  };
}
