import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { pack } from '../src/core/pack.js';

test('packs valid XML within the budget and omits ignored files', async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'bati-pack-'));
  try {
    const result = await pack({ dir: 'test/fixtures/express', budget: 1200, out: path.join(temp, 'pack.xml') });
    const output = await readFile(result.output!, 'utf8');
    expect(Buffer.byteLength(output)).toBeLessThanOrEqual(1200);
    expect(output).toContain('<file path="index.ts">');
    expect(output).not.toContain('private.ts');
    expect(output).toContain('=&gt;');
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
